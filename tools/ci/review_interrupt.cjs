const {current_verdict} = require('../local_review/receipt.cjs');

async function local_review({github,context}) {
  if (context.eventName !== 'workflow_dispatch' || context.ref !== 'refs/heads/main') return;
  const {pr_number,local_check_id} = context.payload.inputs;
  if (![pr_number,local_check_id].every(value=>/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)))) return;
  const {data:pr} = await github.rest.pulls.get({...context.repo,pull_number:Number(pr_number)});
  const verdict = await current_verdict({github,context,pr,id:local_check_id});
  if (verdict) return {pr,verdict};
}

async function verify(args) {
  const result = await local_review(args);
  if (!result) return;
  const {pr} = result;
  const {github,context,core} = args;
  const title = `pr validation #${pr.number} ${pr.head.sha} ${pr.base.sha}`;
  const query = {...context.repo,workflow_id:'pr-validation.yml',branch:'main',event:'workflow_dispatch',head_sha:pr.base.sha,per_page:100};
  const runs = await github.paginate(github.rest.actions.listWorkflowRuns,query);
  const active = runs.filter(run=>run.status !== 'completed' && run.display_title === title && run.head_sha === pr.base.sha)
    .sort((left,right)=>right.id-left.id)[0];
  // A delayed signal for a completed attempt must never cancel a later retry.
  const group = active ? `hosted-code-review-${active.id}-${active.run_attempt}` : `local-review-notice-${pr.number}`;
  core.setOutput('group',group);
}

async function update_notice({github,context,core}) {
  const {pr_number} = context.payload.inputs;
  const comments = await github.paginate(github.rest.issues.listComments,{...context.repo,issue_number:Number(pr_number),per_page:100});
  const result = await local_review({github,context});
  if (!result) return;
  const {pr,verdict} = result;
  const marker = `<!-- savior-cost-notification:${pr.head.sha} -->`;
  const state = verdict.state === 'APPROVED' ? 'approved this commit' : 'requested changes';
  const message = marker+`\nLocal code review [${state}](${verdict.url}). See the required checks for merge readiness.`;
  for (const comment of comments) {
    if (comment.user?.type === 'Bot' && comment.user.login === 'github-actions[bot]' &&
        comment.body?.startsWith(marker) && comment.body !== message)
      await github.rest.issues.updateComment({...context.repo,comment_id:comment.id,body:message});
  }
  core.notice('hosted code review superseded by local review '+verdict.id);
}

module.exports = {verify,update_notice};
