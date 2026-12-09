const {authorization} = require('./review_policy.cjs');

const receipt = require('../local_review/receipt.cjs');

async function continuation({github, context, pr, reviews, runs, title, retry}) {
  const review = reviews.find(row=>receipt.is_review_bot(row.user));
  if (review?.state!=='APPROVED' || review.commit_id!==pr.head.sha) return;
  const id = /^<!-- savior-local-review:([1-9]\d*):/.exec(review.body || '')?.[1];
  if (!id || (!retry && runs.some(run=>run.display_title===title+' local '+id))) return;
  const marker = await receipt.validate_receipt({github,context,pr,id});
  if (!review.body.startsWith(marker)) throw Error('local approval does not match its receipt');
  const checks = await github.paginate(github.rest.checks.listForRef, {...context.repo,ref:pr.head.sha,
    check_name:receipt.check_name,filter:'all',per_page:100});
  const history = await github.paginate(github.rest.pulls.listReviews,{...context.repo,pull_number:pr.number,per_page:100});
  receipt.assert_no_conflict(checks,history,pr);
  const latest = receipt.latest_reviews(history);
  if (latest.some(row=>row.state==='CHANGES_REQUESTED') || !latest.some(row=>row.id===review.id && row.state==='APPROVED'))
    throw Error('local approval superseded');
  return id;
}

module.exports = async function reconcile({github, context, core}) {
  const requested = context.payload.inputs?.pr_number;
  if (requested && !/^[1-9]\d*$/.test(requested)) throw Error('invalid pr');
  const signal = context.payload.inputs?.local_check_id;
  if (signal && (!requested || !/^[1-9]\d*$/.test(signal))) throw Error('invalid local review signal');
  const pulls = requested ? [(await github.rest.pulls.get({...context.repo, pull_number:Number(requested)})).data] :
    await github.paginate(github.rest.pulls.list, {...context.repo, state:'open', base:'main', per_page:100});
  for (const hint of context.payload.workflow_run?.pull_requests || []) {
    if (Number.isSafeInteger(hint.number) && hint.number > 0 && !pulls.some(pr=>pr.number === hint.number))
      pulls.push({number:hint.number});
  }
  const runs = await github.paginate(github.rest.actions.listWorkflowRuns,
    {...context.repo, workflow_id:'pr-validation.yml', event:'workflow_dispatch', branch:'main', per_page:100});
  let dispatched = false;
  for (const candidate of pulls) {
    const pr = (await github.rest.pulls.get({...context.repo, pull_number:candidate.number})).data;
    if (pr.base.repo?.full_name !== `${context.repo.owner}/${context.repo.repo}` || pr.base.ref !== 'main') continue;
    const prefix = `pr validation #${pr.number} `;
    const title = `${prefix}${pr.head.sha} ${pr.base.sha}`;
    const related = runs.filter(run=>run.display_title?.startsWith(prefix));
    const current = run=>run.head_sha === pr.base.sha &&
      (run.display_title === title || new RegExp(`^${title} local [1-9]\\d*$`).test(run.display_title));
    let policy, reviews = [];
    try {
      policy = await authorization({github, context}, pr);
      reviews = receipt.latest_reviews(await github.paginate(
        github.rest.pulls.listReviews, {...context.repo, pull_number:pr.number, per_page:100}));
    } catch {
      policy = {authorized:false, reason:'unable to verify current review authorization'};
    }
    const changes_requested = reviews.some(review=>review.state === 'CHANGES_REQUESTED');
    for (const run of related) {
      if (run.status !== 'completed' && (!policy.authorized || !current(run)))
        await github.rest.actions.cancelWorkflowRun({...context.repo, run_id:run.id});
    }
    const {data} = await github.rest.repos.getCombinedStatusForRef({...context.repo, ref:pr.head.sha, per_page:100});
    const status = data.statuses.find(row=>row.context === 'pr readiness');
    const latest = related.filter(current).sort((a,b)=>b.id-a.id)[0];
    const url = latest && `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${latest.id}/attempts/${latest.run_attempt}`;
    const local_id = latest && / local ([1-9]\d*)$/.exec(latest.display_title)?.[1];
    const bot = reviews.find(review=>local_id ? receipt.is_review_bot(review.user) :
      review.user?.login === 'github-actions[bot]' && review.user.type === 'Bot');
    const marker = local_id ? `<!-- savior-local-review:${local_id}:` :
      `<!-- savior-assessment:${pr.head.sha}:${pr.base.sha}:${latest?.id}:${latest?.run_attempt} -->`;
    const bot_missing = status?.state === 'success' && (bot?.state !== 'APPROVED' ||
      bot.commit_id !== pr.head.sha || !bot.body?.startsWith(marker));
    const failed = local_id && latest.status==='completed' && latest.conclusion!=='success';
    const reservation = policy.authorized && !changes_requested && status?.target_url===url && status?.state==='pending' &&
      /^dispatching validation for local review ([1-9]\d*)$/.exec(status.description);
    const expired = reservation && Date.now()-Date.parse(status.created_at)>120_000;
    if (reservation && !(expired && signal===reservation[1])) {
      if (expired) await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
        state:'error',description:'local validation dispatch failed; retry from the local reviewer',target_url:url});
      continue;
    }
    if (failed && policy.authorized && !changes_requested && (status?.state!=='failure' || status.target_url!==url)) {
      const jobs=await github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt,
        {...context.repo,run_id:latest.id,attempt_number:latest.run_attempt,per_page:100});
      const job=jobs.find(j=>['failure','timed_out','cancelled'].includes(j.conclusion));
      await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
        state:'failure',description:('validation failed: '+(job?.name || latest.conclusion)).slice(0,140),target_url:url});
    } else if (!policy.authorized || changes_requested || bot_missing || !latest || status?.target_url !== url) {
      const description = !policy.authorized ? policy.reason : changes_requested ? 'outstanding request for changes' :
        bot_missing ? 'current bot approval dismissed or missing' : 'revision needs current validation';
      const target_url = policy.authorized && latest && latest.status !== 'completed' ? url :
        `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pr.number}`;
      if (status?.state !== 'pending' || status.description !== description || status.target_url !== target_url)
        await github.rest.repos.createCommitStatus({...context.repo, sha:pr.head.sha, context:'pr readiness',
          state:'pending', description, target_url});
    }
    if (!policy.authorized || dispatched) continue;
    let check;
    const retry = failed && signal===local_id;
    const waiting = latest?.status==='completed' && !local_id && status?.target_url===url &&
        ((expired && signal===reservation[1]) || (status.state==='pending' && ['awaiting local review before starting validation','local review required'].includes(status.description)) ||
         (signal && status.state==='error' && status.description.startsWith('local validation dispatch failed')));
    if (!changes_requested && (waiting || retry)) {
      try {
        check = await continuation({github,context,pr,reviews,runs:related,title,retry});
      } catch (error) {
        core.warning('local continuation unavailable: '+error.message);
        continue;
      }
    }
    if (signal && signal!==check) continue;
    // A new human approval can authorize one retry; polling cannot spend in a loop.
    const fresh_approval = latest && policy.reviewed_at > Date.parse(latest.created_at) && status?.state !== 'success';
    if (latest && ((!check && !requested && !fresh_approval) || latest.status !== 'completed')) continue;
    const fresh = (await github.rest.pulls.get({...context.repo, pull_number:pr.number})).data;
    if (fresh.head.sha !== pr.head.sha || fresh.base.sha !== pr.base.sha ||
        !(await authorization({github, context}, fresh)).authorized) continue;
    if (check) {
      // The controller is serialized; reserve the receipt before the run appears in the list API.
      await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
        state:'pending',description:'dispatching validation for local review '+check,target_url:url});
    }
    try {
      await github.rest.actions.createWorkflowDispatch({...context.repo, workflow_id:'pr-validation.yml', ref:'main',
        inputs:{pr_number:String(pr.number), head_sha:pr.head.sha, base_sha:pr.base.sha,...(check ? {local_check_id:check} : {})}});
    } catch (error) {
      if (check) await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
        state:'error',description:'local validation dispatch failed; retry from the local reviewer',target_url:url});
      throw error;
    }
    dispatched = true;
    core.notice(`requested validation for pr #${pr.number}`);
  }
};
