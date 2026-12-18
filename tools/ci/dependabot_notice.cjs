const {authorization, request_pages} = require('./review_policy.cjs');
const {latest_reviews} = require('../local_review/receipt.cjs');
const marker = '<!-- savior-dependabot-approval -->';

function is_dependabot(pr) {
  return pr.user?.type === 'Bot' && pr.user.login === 'dependabot[bot]';
}

async function find_notice(github, thread, request) {
  for await (const rows of request_pages(github.rest.issues.listComments, thread, request)) {
    const comment = rows.find(row=>row.user?.type === 'Bot' && row.user.login === 'github-actions[bot]' && row.body?.startsWith(marker));
    if (comment) return comment;
  }
}

async function effective_reviews(github, pull, request) {
  const history = [];
  for await (const rows of request_pages(github.rest.pulls.listReviews, pull, request)) history.push(...rows);
  return latest_reviews(history);
}

function review_state(reviews) {
  return JSON.stringify(reviews.map(({id, state, commit_id, user})=>[id,state,commit_id,user?.id,user?.login,user?.type]));
}

async function notice_message({github, context}, pr, request) {
  const url = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pr.number}`;
  const revision = `\`${pr.head.sha.slice(0,12)}\``;
  if (pr.state === 'closed' || pr.draft || pr.base.ref !== 'main')
    return {text:'Hosted review is inactive for this pull request. See the [pull request conversation]('+url+').'};

  const reviews = await effective_reviews(github, {...context.repo, pull_number:pr.number}, request);
  const policy = await authorization({github, context, options:{request}}, pr, reviews);
  const message = approval_message(policy, revision, url);
  if (reviews.some(review=>review.state === 'CHANGES_REQUESTED'))
    message.text += `\n\n**Changes requested.** Address the findings in the [pull request conversation](${url}).`;
  return {...message, reviews:review_state(reviews)};
}

function approval_message(policy, revision, url) {
  if (policy.authorized)
    return {text:`**Maintainer approval received for ${revision}.** Follow progress in [Checks](${url}/checks).`};
  if (!policy.approval_needed) return {text:`Hosted validation is on hold for ${revision} (${policy.reason}).`};
  const approval = policy.approval_needed === 'codeowner'
    ? 'A maintainer who owns the remaining changed paths must also approve.'
    : 'A maintainer must approve this commit. Where CODEOWNERS applies, maintainer approvals must cover the changed paths.';
  return {waiting:true, text:`**Hosted review is waiting for approval of ${revision} into \`main\`.**\n\n` +
    `${approval} In [Files changed](${url}/files), select **Review changes → Approve**. ` +
    `Approval authorizes hosted validation. Follow progress in [Checks](${url}/checks).`};
}

async function publish({github, context}, number) {
  if (!/^[1-9]\d*$/.test(String(number)) || !Number.isSafeInteger(Number(number))) throw Error('invalid pr number');
  const discovery = {signal:AbortSignal.timeout(60_000)};
  const pull = {...context.repo, pull_number:Number(number)};
  const read = async request=>(await github.rest.pulls.get({...pull, request})).data;
  const eligible = pr=>is_dependabot(pr) && pr.base.repo?.full_name === `${context.repo.owner}/${context.repo.repo}`;
  const thread = {...context.repo, issue_number:pull.pull_number};
  const existing = await find_notice(github, thread, discovery);
  const verification = {signal:AbortSignal.timeout(60_000)};
  let message;
  try {
    let current = await read(verification);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!eligible(current)) return;
      const candidate = await notice_message({github, context}, current, verification);
      const same_reviews = candidate.reviews === undefined ||
        candidate.reviews === review_state(await effective_reviews(github, pull, verification));
      const fresh = await read(verification);
      const stable = fresh.head.sha === current.head.sha && fresh.base.sha === current.base.sha &&
        fresh.base.ref === current.base.ref && fresh.state === current.state && fresh.draft === current.draft;
      current = fresh;
      if (stable && eligible(fresh) && same_reviews) {
        message = candidate;
        break;
      }
    }
    if (!message) throw Error('pr or reviews changed repeatedly while preparing approval notice');
  } catch (error) {
    const url = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pull.pull_number}/checks`;
    const body = marker+`\nSavior could not verify approval. See [Checks](${url}).`;
    if (existing && existing.body !== body)
      await github.rest.issues.updateComment({...context.repo, comment_id:existing.id, body, request:{signal:AbortSignal.timeout(30_000)}});
    throw error;
  }
  const body = marker + '\n' + message.text;
  const publication = {signal:AbortSignal.timeout(30_000)};
  if (existing && existing.body !== body)
    await github.rest.issues.updateComment({...context.repo, comment_id:existing.id, body, request:publication});
  if (!existing && message.waiting) await create_notice(github, thread, body, publication);
}

async function create_notice(github, thread, body, request) {
  try {
    await github.rest.issues.createComment({...thread, body, request});
  } catch (error) {
    // GitHub may have committed the POST before a gateway lost the response.
    if ((await find_notice(github, thread, {signal:AbortSignal.timeout(10_000)}))?.body !== body) throw error;
  }
}

async function main_pr_for_review(github, context, run) {
  const repo = run.head_repository;
  if (!repo?.id || !repo.owner?.login || !run.head_branch) return;
  // GitHub permits one open PR per head repository, head branch and base branch.
  const query = {...context.repo, state:'open', base:'main', head:`${repo.owner.login}:${run.head_branch}`, per_page:100};
  for await (const {data} of github.paginate.iterator(github.rest.pulls.list, query)) {
    for (const pr of data) {
      if (is_dependabot(pr) && pr.base.ref === 'main' && pr.head.repo?.id === repo.id && pr.head.ref === run.head_branch)
        return pr.number;
    }
  }
}

async function enqueue({github, context}) {
  const dispatch = number=>github.rest.actions.createWorkflowDispatch({...context.repo, workflow_id:'pr-controller.yml',
    ref:'main', inputs:{notice_pr:String(number)}});
  if (context.eventName === 'workflow_run') {
    const run = context.payload.workflow_run;
    if (!['pull_request','pull_request_review'].includes(run.event)) return;
    const associations = run.pull_requests || [];
    let hint;
    if (run.event === 'pull_request') {
      // A contributor controls the run title. Require a GitHub association and a matching live bot PR.
      if (run.head_repository?.full_name !== context.repo.owner+'/'+context.repo.repo ||
          !run.head_repository.id || !run.head_branch || associations.length !== 1) return;
      hint = associations[0].number;
      if (!Number.isSafeInteger(hint) || hint < 1) return;
      const {data:pr} = await github.rest.pulls.get({...context.repo, pull_number:hint});
      if (!is_dependabot(pr) || pr.head.repo?.id !== run.head_repository.id ||
          pr.head.ref !== run.head_branch || pr.head.sha !== run.head_sha) return;
    } else if (associations.length === 1) hint = associations[0].number;
    else {
      hint = await main_pr_for_review(github, context, run);
      if (associations.length && !associations.some(pr=>pr.number === hint)) return;
    }
    if (!Number.isSafeInteger(hint) || hint < 1) return;
    await dispatch(hint);
    return;
  }
  const seen = new Set();
  const failures = new Map();
  const states = [{state:'open'}];
  if (context.eventName === 'schedule')
    states.push({state:'closed', since:new Date(Date.now() - 7*24*60*60*1000).toISOString()});
  for (const filters of states) {
    const query = {...context.repo, creator:'dependabot[bot]', per_page:100, ...filters};
    try {
      for await (const {data} of github.paginate.iterator(github.rest.issues.listForRepo, query)) {
        for (const issue of data) {
          if (!issue.pull_request || !is_dependabot(issue) || seen.has(issue.number)) continue;
          try {
            await dispatch(issue.number);
            seen.add(issue.number);
            failures.delete('#'+issue.number);
          } catch (error) {
            failures.set('#'+issue.number, error.message);
          }
        }
      }
    } catch (error) {
      failures.set(filters.state+' PR listing', error.message);
    }
  }
  if (failures.size) throw Error('notice backfill failed for ' +
    [...failures].map(([target,reason])=>target+' ('+reason+')').join(', '));
}

module.exports = {publish, enqueue};
