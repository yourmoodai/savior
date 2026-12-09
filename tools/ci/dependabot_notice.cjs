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

async function notice_message({github, context}, pr, request) {
  const url = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pr.number}`;
  const revision = `\`${pr.head.sha.slice(0,12)}\``;
  if (pr.state === 'closed' || pr.draft || pr.base.ref !== 'main')
    return {text:'Hosted review is inactive for this pull request. See the [pull request conversation]('+url+').'};

  const history = [];
  try {
    for await (const rows of request_pages(github.rest.pulls.listReviews, {...context.repo, pull_number:pr.number}, request))
      history.push(...rows);
    const reviews = latest_reviews(history);
    const policy = await authorization({github, context, options:{request}}, pr, reviews);
    const message = approval_message(policy, revision, url);
    if (reviews.some(review=>review.state === 'CHANGES_REQUESTED'))
      message.text += `\n\n**Changes requested.** Address the findings in the [pull request conversation](${url}).`;
    return message;
  } catch (error) {
    return {error, text:`Savior could not verify approval for ${revision}. See [Checks](${url}/checks).`};
  }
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
  const pr = await read(discovery);
  if (!eligible(pr)) return;
  const thread = {...context.repo, issue_number:pr.number};
  const existing = await find_notice(github, thread, discovery);
  const verification = {signal:AbortSignal.timeout(60_000)};
  const current = await read(verification);
  if (!eligible(current)) return;
  const message = await notice_message({github, context}, current, verification);
  const body = marker + '\n' + message.text;
  if ((existing || message.waiting) && existing?.body !== body) {
    const publication = {signal:AbortSignal.timeout(30_000)};
    const fresh = await read(publication);
    if (fresh.head.sha !== current.head.sha || fresh.base.sha !== current.base.sha || fresh.base.ref !== current.base.ref ||
        fresh.state !== current.state || fresh.draft !== current.draft) throw Error('pr changed while preparing approval notice');
    if (existing) await github.rest.issues.updateComment({...context.repo, comment_id:existing.id, body, request:publication});
    else await create_notice(github, thread, body, publication);
  }
  if (message.error) throw message.error;
}

async function create_notice(github, thread, body, request) {
  try {
    await github.rest.issues.createComment({...thread, body, request});
  } catch (error) {
    // GitHub may have committed the POST before a gateway lost the response.
    if ((await find_notice(github, thread, {signal:AbortSignal.timeout(10_000)}))?.body !== body) throw error;
  }
}

async function legacy_review_pr(github, context, run) {
  const repo = run.head_repository;
  if (!repo?.id || !repo.owner?.login || !run.head_branch?.startsWith('dependabot/')) return;
  const query = {...context.repo, state:'open', head:`${repo.owner.login}:${run.head_branch}`, per_page:100};
  let match;
  for await (const {data} of github.paginate.iterator(github.rest.pulls.list, query)) {
    for (const pr of data) {
      if (!is_dependabot(pr) || pr.head.repo?.id !== repo.id || pr.head.ref !== run.head_branch) continue;
      if (match) return;
      match = pr.number;
    }
  }
  return match;
}

async function enqueue({github, context}) {
  const dispatch = number=>github.rest.actions.createWorkflowDispatch({...context.repo, workflow_id:'dependabot-notice.yml',
    ref:'main', inputs:{pr_number:String(number)}});
  if (context.eventName === 'workflow_run') {
    const run = context.payload.workflow_run;
    const titles = {pull_request_target:/^dependabot pr signal #([1-9]\d*)$/, pull_request_review:/^dependabot review signal #([1-9]\d*)$/};
    const pattern = titles[run.event];
    if (!pattern) return;
    const from_title = pattern.exec(run.display_title || '');
    const associations = run.pull_requests || [];
    let hint = associations.length === 1 ? associations[0].number : Number(from_title?.[1]);
    if (associations.length !== 1 && run.event === 'pull_request_review' && run.head_branch?.startsWith('dependabot/'))
      hint = await legacy_review_pr(github, context, run);
    if (!Number.isSafeInteger(hint) || hint < 1) return;
    if (associations.length && !associations.some(pr=>pr.number === hint)) return;
    const {data:pr} = await github.rest.pulls.get({...context.repo, pull_number:hint});
    if (!associations.length && run.event === 'pull_request_review' &&
        (!run.head_repository?.id || run.head_repository.id !== pr.head.repo?.id || run.head_branch !== pr.head.ref)) return;
    if (is_dependabot(pr)) await dispatch(pr.number);
    return;
  }
  const seen = new Set();
  const failures = new Map();
  const since = new Date(Date.now() - 7*24*60*60*1000).toISOString();
  for (const filters of [{state:'open'}, {state:'closed', since}]) {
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
