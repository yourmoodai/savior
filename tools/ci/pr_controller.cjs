const {authorization} = require('./review_policy.cjs');

module.exports = async function reconcile({github, context, core}) {
  const requested = context.payload.inputs?.pr_number;
  if (requested && !/^[1-9]\d*$/.test(requested)) throw Error('invalid pr');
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
      reviews = require('../local_review/receipt.cjs').latest_reviews(await github.paginate(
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
    const bot = reviews.find(review=>local_id ? require('../local_review/receipt.cjs').is_review_bot(review.user) :
      review.user?.login === 'github-actions[bot]' && review.user.type === 'Bot');
    const marker = local_id ? `<!-- savior-local-review:${local_id}:` :
      `<!-- savior-assessment:${pr.head.sha}:${pr.base.sha}:${latest?.id}:${latest?.run_attempt} -->`;
    const bot_missing = status?.state === 'success' && (bot?.state !== 'APPROVED' ||
      bot.commit_id !== pr.head.sha || !bot.body?.startsWith(marker));
    if (!policy.authorized || changes_requested || bot_missing || !latest || status?.target_url !== url) {
      const description = !policy.authorized ? policy.reason : changes_requested ? 'outstanding request for changes' :
        bot_missing ? 'current bot approval dismissed or missing' : 'revision needs current validation';
      const target_url = policy.authorized && latest && latest.status !== 'completed' ? url :
        `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pr.number}`;
      if (status?.state !== 'pending' || status.description !== description || status.target_url !== target_url)
        await github.rest.repos.createCommitStatus({...context.repo, sha:pr.head.sha, context:'pr readiness',
          state:'pending', description, target_url});
    }
    if (!policy.authorized || dispatched) continue;
    // A new human approval can authorize one retry; polling cannot spend in a loop.
    const fresh_approval = latest && policy.reviewed_at > Date.parse(latest.created_at) && status?.state !== 'success';
    if (latest && ((!requested && !fresh_approval) || latest.status !== 'completed')) continue;
    const fresh = (await github.rest.pulls.get({...context.repo, pull_number:pr.number})).data;
    if (fresh.head.sha !== pr.head.sha || fresh.base.sha !== pr.base.sha ||
        !(await authorization({github, context}, fresh)).authorized) continue;
    await github.rest.actions.createWorkflowDispatch({...context.repo, workflow_id:'pr-validation.yml', ref:'main',
      inputs:{pr_number:String(pr.number), head_sha:pr.head.sha, base_sha:pr.base.sha}});
    dispatched = true;
    core.notice(`requested validation for pr #${pr.number}`);
  }
};
