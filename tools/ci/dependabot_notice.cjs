const {authorization, request_pages} = require('./review_policy.cjs');
const {latest_reviews} = require('../local_review/receipt.cjs');
const authorization_unavailable = 'unable to verify current review authorization';

function is_dependabot(pr) {
  return pr.user?.type === 'Bot' && pr.user.login === 'dependabot[bot]';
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
      const latest = latest_reviews(history);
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

async function retire_dependabot_notice({github, context}) {
  const request = {signal:AbortSignal.timeout(15_000)};
  const {data:pr} = await github.rest.pulls.get({...context.repo, pull_number:context.payload.pull_request.number, request});
  if (!is_dependabot(pr) || pr.base.repo?.full_name !== `${context.repo.owner}/${context.repo.repo}` ||
      (pr.state === 'open' && pr.base.ref === 'main')) return;
  await update_dependabot_notice({github, context}, {pr}, request);
}

module.exports = {is_dependabot, update_dependabot_notice, retire_dependabot_notice, authorization_unavailable};
