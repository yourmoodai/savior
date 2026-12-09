const {authorization, request_pages} = require('./review_policy.cjs');
const {publish_local_readiness} = require('./pr_validation.cjs');

const receipt = require('../local_review/receipt.cjs');
const authorization_unavailable = 'unable to verify current review authorization';

function is_dependabot(pr) {
  return pr.user?.type === 'Bot' && pr.user.login === 'dependabot[bot]';
}

const cursor_prefix = 'next dependabot discovery page ';

async function discovery_page({github, context}, request) {
  const {data:{workflow_runs}} = await github.rest.actions.listWorkflowRuns({...context.repo,
    workflow_id:'pr-controller.yml', branch:'main', event:context.eventName, status:'success', per_page:1, request});
  const previous = workflow_runs[0];
  if (!previous) return 2;
  const {data:{jobs}} = await github.rest.actions.listJobsForWorkflowRunAttempt({...context.repo,
    run_id:previous.id, attempt_number:previous.run_attempt, per_page:100, request});
  const job = jobs.find(job=>job.name === 'reconcile');
  if (job) {
    for await (const annotations of request_pages(github.rest.checks.listAnnotations,
      {...context.repo, check_run_id:job.id}, request)) {
      for (const row of annotations) {
        if (row.annotation_level !== 'notice' || !row.message?.startsWith(cursor_prefix)) continue;
        const next = Number(row.message.slice(cursor_prefix.length));
        if (Number.isSafeInteger(next) && next >= 2) return next;
      }
    }
  }
  return 2;
}

async function update_dependabot_notice({github, context}, {pr, policy, changes_requested}, request) {
  const inactive = pr.state !== 'open' || pr.draft || pr.base.ref !== 'main';
  const waiting = !inactive && policy.approval_needed && !changes_requested;
  if (!waiting && pr.comments === 0) return;
  const marker = '<!-- savior-dependabot-approval -->';
  const thread = {...context.repo, issue_number:pr.number};
  let existing;
  for await (const comments of request_pages(github.rest.issues.listComments, thread, request)) {
    existing = comments.find(comment => comment.user?.type === 'Bot' &&
      comment.user.login === 'github-actions[bot]' && comment.body?.startsWith(marker));
    if (existing) break;
  }
  if (!waiting && !existing) return;

  const url = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pr.number}`;
  const revision = `\`${pr.head.sha.slice(0,12)}\``;
  let message;
  if (waiting) {
    const approval = policy.approval_needed === 'codeowner'
      ? 'A maintainer who owns the remaining paths must also approve.'
      : 'A maintainer must approve this commit. Where CODEOWNERS applies, maintainer approvals must cover the changed paths.';
    message = `**Hosted review is waiting for approval of ${revision}.**\n\n` +
      `${approval} In [Files changed](${url}/files), select **Review changes → Approve**. ` +
      `Approval authorizes hosted validation. Follow progress in [Checks](${url}/checks).`;
  } else if (pr.base.ref !== 'main') {
    message = 'Hosted review is inactive because this pull request no longer targets `main`.';
  } else if (inactive) {
    message = `This pull request is ${pr.state === 'closed' ? 'closed' : 'a draft'}. Hosted review is inactive.`;
  } else if (changes_requested) {
    message = `**Changes requested.** Address the findings in the [pull request conversation](${url}).`;
  } else if (policy.authorized) {
    message = `**Maintainer approval received for ${revision}.** Follow progress in [Checks](${url}/checks).`;
  } else {
    message = `Hosted review is on hold for ${revision} (${policy.reason}). See [Checks](${url}/checks).`;
  }
  const body = marker + '\n' + message;
  if (existing?.body === body) return;
  const pull = {...context.repo, pull_number:pr.number};
  if (!inactive) {
    try {
      const history = [];
      for await (const page of request_pages(github.rest.pulls.listReviews, pull, request)) history.push(...page);
      const latest = receipt.latest_reviews(history);
      if (changes_requested !== latest.some(review=>review.state === 'CHANGES_REQUESTED')) return;
      const fresh = await authorization({github, context, options:{request}}, pr, latest);
      if (fresh.authorized !== policy.authorized || fresh.approval_needed !== policy.approval_needed || fresh.reason !== policy.reason) return;
    } catch (error) {
      if (request.signal.aborted || policy.reason !== authorization_unavailable) throw error;
    }
  }
  const {data:current} = await github.rest.pulls.get({...pull, request});
  if (current.head.sha !== pr.head.sha || current.base.sha !== pr.base.sha || current.base.ref !== pr.base.ref ||
      current.state !== pr.state || current.draft !== pr.draft) return;
  if (existing) await github.rest.issues.updateComment({...context.repo, comment_id:existing.id, body, request});
  else await github.rest.issues.createComment({...thread, body, request});
}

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
  const notices = [];
  for (const candidate of pulls) {
    const pr = (await github.rest.pulls.get({...context.repo, pull_number:candidate.number})).data;
    if (pr.base.repo?.full_name !== `${context.repo.owner}/${context.repo.repo}`) continue;
    if (pr.base.ref !== 'main') {
      if (is_dependabot(pr)) notices.push({pr});
      continue;
    }
    const prefix = `pr validation #${pr.number} `;
    const title = `${prefix}${pr.head.sha} ${pr.base.sha}`;
    const related = runs.filter(run=>run.display_title?.startsWith(prefix));
    const current = run=>run.head_sha === pr.base.sha &&
      (run.display_title === title || new RegExp(`^${title} local [1-9]\\d*$`).test(run.display_title));
    let policy, reviews = [];
    try {
      reviews = receipt.latest_reviews(await github.paginate(
        github.rest.pulls.listReviews, {...context.repo, pull_number:pr.number, per_page:100}));
      policy = await authorization({github, context}, pr, reviews);
    } catch {
      policy = {authorized:false, reason:authorization_unavailable};
    }
    const changes_requested = reviews.some(review=>review.state === 'CHANGES_REQUESTED');
    if (is_dependabot(pr))
      notices.push({pr, policy, changes_requested});
    for (const run of related) {
      if (run.status !== 'completed' && (!policy.authorized || !current(run)))
        await github.rest.actions.cancelWorkflowRun({...context.repo, run_id:run.id});
    }
    const {data} = await github.rest.repos.getCombinedStatusForRef({...context.repo, ref:pr.head.sha, per_page:100});
    const status = data.statuses.find(row=>row.context === 'pr readiness');
    const latest = related.filter(current).sort((a,b)=>b.id-a.id)[0];
    const url = latest && `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${latest.id}/attempts/${latest.run_attempt}`;
    const pr_url=`${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pr.number}`;
    const reservation_url=url || pr_url;
    const local_id = latest && / local ([1-9]\d*)$/.exec(latest.display_title)?.[1];
    const accepted_id=local_id || /^required checks passed with local review ([1-9]\d*)$/.exec(status?.description)?.[1];
    const bot = reviews.find(review=>accepted_id ? receipt.is_review_bot(review.user) :
      review.user?.login === 'github-actions[bot]' && review.user.type === 'Bot');
    const marker = accepted_id ? `<!-- savior-local-review:${accepted_id}:` :
      `<!-- savior-assessment:${pr.head.sha}:${pr.base.sha}:${latest?.id}:${latest?.run_attempt} -->`;
    const bot_missing = status?.state === 'success' && (bot?.state !== 'APPROVED' ||
      bot.commit_id !== pr.head.sha || !bot.body?.startsWith(marker));
    const failed = local_id && latest.status==='completed' && latest.conclusion!=='success';
    const reservation = policy.authorized && !changes_requested && status?.target_url===reservation_url && status?.state==='pending' &&
      /^dispatching validation for local review ([1-9]\d*)$/.exec(status.description);
    const expired = reservation && Date.now()-Date.parse(status.created_at)>120_000;
    if (reservation && !(expired && signal===reservation[1])) {
      if (expired) await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
        state:'error',description:'local validation dispatch failed; retry from the local reviewer',target_url:reservation_url});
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
    const approval_id=receipt.approval_id(reviews,pr);
    if (latest && !local_id && !changes_requested && approval_id && (!signal || signal===approval_id) &&
        pr.head.repo?.id===receipt.repo_id && pr.base.repo?.id===receipt.repo_id) {
      const jobs=await github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt,
        {...context.repo,run_id:latest.id,attempt_number:latest.run_attempt,per_page:100});
      const gate=jobs.find(job=>job.name==='required_checks');
      if (gate?.conclusion==='success' && (status?.target_url===url ||
          (status?.target_url===pr_url && status.state==='pending'))) {
        try {
          if (await publish_local_readiness({github,context,pr,target:{head:pr.head.sha,base:pr.base.sha},url,
            expected_url:status.target_url})) continue;
        } catch (error) {
          core.warning('local approval unavailable: '+error.message);
          if (status.state==='success' && accepted_id) await github.rest.repos.createCommitStatus({...context.repo,
            sha:pr.head.sha,context:'pr readiness',state:'pending',description:'local approval requires verification',target_url:url});
        }
      }
      // An explicit retry of failed native checks remains available through the controller.
      if (latest.status!=='completed' || (gate && (!requested || signal))) continue;
    }
    let check;
    const retry = failed && signal===local_id;
    const budget_stop = status?.state==='pending' && status.target_url===url &&
      ['awaiting local review before starting validation','local review required'].includes(status.description);
    // The receipt proves the budget stop even if concurrent unit tests reported a failure.
    const hosted = !latest || (latest.status==='completed' && !local_id && (signal || budget_stop));
    if (!changes_requested && (hosted || retry)) {
      try {
        check = await continuation({github,context,pr,reviews,runs:related,title,retry});
      } catch (error) {
        core.warning('local continuation unavailable: '+error.message);
        if (signal || latest) continue;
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
        state:'pending',description:'dispatching validation for local review '+check,target_url:reservation_url});
    }
    try {
      await github.rest.actions.createWorkflowDispatch({...context.repo, workflow_id:'pr-validation.yml', ref:'main',
        inputs:{pr_number:String(pr.number), head_sha:pr.head.sha, base_sha:pr.base.sha,...(check ? {local_check_id:check} : {})}});
    } catch (error) {
      if (check) await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
        state:'error',description:'local validation dispatch failed; retry from the local reviewer',target_url:reservation_url});
      throw error;
    }
    dispatched = true;
    core.notice(`requested validation for pr #${pr.number}`);
  }
  // Comments share a deadline after readiness, cancellations and dispatch have been reconciled.
  const request = {signal:AbortSignal.timeout(15_000)};
  const retired = [];
  const pass = context.runNumber || 0;
  if (context.eventName === 'schedule' || context.eventName === 'push') {
    const known = new Set(notices.map(notice=>notice.pr.number));
    const discovery = {signal:AbortSignal.any([request.signal, AbortSignal.timeout(5_000)])};
    const args = {...context.repo, state:'open', creator:'dependabot[bot]', per_page:100, request:discovery};
    const rows = [];
    try {
      const first = await github.rest.issues.listForRepo({...args, page:1});
      rows.push(...first.data);
      const last = first.headers.link?.match(/<([^>]+)>;\s*rel="last"/)?.[1];
      const pages = last ? Number(new URL(last).searchParams.get('page')) : 1;
      if (pages > 1) {
        const saved = await discovery_page({github, context}, discovery);
        let page = saved <= pages ? saved : 2;
        try {
          rows.push(...(await github.rest.issues.listForRepo({...args, page})).data);
          page = page < pages ? page+1 : 2;
        } finally {
          core.notice(cursor_prefix + page);
        }
      }
    } catch (error) {
      core.warning(`unable to check retargeted dependabot notices: ${error.message}`);
    }
    for (const issue of rows) {
      if (issue.pull_request && is_dependabot(issue) && !known.has(issue.number)) {
        known.add(issue.number);
        retired.push({number:issue.number});
      }
    }
  }
  function* candidates() {
    for (let i=0; i<Math.max(notices.length, retired.length); i++) {
      if (i < notices.length) yield notices[(pass+i) % notices.length];
      if (i < retired.length) yield retired[(pass+i) % retired.length];
    }
  }
  const queue = candidates();
  async function publish_notices() {
    for (const notice of queue) {
      if (request.signal.aborted) return;
      try {
        if (!notice.pr) {
          const {data:pr} = await github.rest.pulls.get({...context.repo, pull_number:notice.number, request});
          if (pr.base.ref === 'main' || !is_dependabot(pr) || pr.base.repo?.full_name !== `${context.repo.owner}/${context.repo.repo}`) continue;
          notice.pr = pr;
        }
        await update_dependabot_notice({github, context}, notice, request);
      } catch (error) {
        core.warning(`unable to update approval notice for pr #${notice.pr?.number || notice.number}: ${error.message}`);
      }
    }
  }
  await Promise.all(Array.from({length:4}, publish_notices));
};
