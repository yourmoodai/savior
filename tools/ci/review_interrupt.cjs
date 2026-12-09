const {current_verdict,repo_id} = require('../local_review/receipt.cjs');
const {authorization} = require('./review_policy.cjs');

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
  const resolved = `<!-- savior-local-review-notice:${pr.base.sha}:${pr.head.sha} -->`;
  const message = resolved+`\nLocal code review [${state}](${verdict.url}) against base \`${pr.base.sha.slice(0,12)}\`. See the required checks for merge readiness.`;
  for (const comment of comments) {
    if (comment.user?.type === 'Bot' && comment.user.login === 'github-actions[bot]' &&
        (comment.body?.startsWith(marker) || comment.body?.startsWith(resolved)) && comment.body !== message)
      await github.rest.issues.updateComment({...context.repo,comment_id:comment.id,body:message});
  }
  core.notice('hosted code review superseded by local review '+verdict.id);
}

async function interrupted_by_controller({github,context,pr,run,cancelled}) {
  const group = `hosted-code-review-${run.id}-${run.run_attempt}`;
  const annotations = await github.paginate(github.rest.checks.listAnnotations,
    {...context.repo,check_run_id:cancelled.id,per_page:100});
  const reason = 'Canceling since a higher priority waiting request for '+group+' exists';
  if (!annotations.some(row=>row.path === '.github' && row.annotation_level === 'failure' && row.message === reason)) return false;
  const name = 'interrupt '+group;
  const checks = await github.paginate(github.rest.checks.listForRef,{...context.repo,ref:pr.base.sha,
    check_name:name,filter:'all',per_page:100});
  for (const check of checks) {
    if (check.app?.slug !== 'github-actions' || check.name !== name || check.head_sha !== pr.base.sha ||
        !check.started_at || check.conclusion === 'skipped') continue;
    const {data:job} = await github.rest.actions.getJobForWorkflowRun({...context.repo,job_id:check.id});
    // Acquiring the concurrency group can cancel its previous occupant before a runner starts.
    if (!(Date.parse(job.created_at) <= Date.parse(cancelled.completed_at))) continue;
    const {data:owner} = await github.rest.actions.getWorkflowRun({...context.repo,run_id:job.run_id});
    if (job.name === name && owner.repository?.id === repo_id && owner.head_repository?.id === repo_id &&
        owner.path === '.github/workflows/pr-controller.yml' && owner.event === 'workflow_dispatch' &&
        owner.head_branch === 'main' && owner.head_sha === pr.base.sha) return true;
  }
  return false;
}

async function validation_jobs({github,context,run}) {
  const args = {...context.repo,run_id:run.id,per_page:100};
  const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt,{...args,attempt_number:run.run_attempt});
  const review = job=>job.name === 'review' || job.name.startsWith('review / ');
  const native = job=>!review(job) && job.name !== 'readiness';
  if (run.run_attempt === 1 || !jobs.some(review) || jobs.some(native)) return jobs;
  // Selective review reruns inherit their native checks. A later native attempt supersedes the earlier gate.
  const history = await github.paginate(github.rest.actions.listJobsForWorkflowRun,{...args,filter:'all'});
  const prior = history.filter(job=>job.run_id === run.id && job.run_attempt < run.run_attempt && native(job));
  const last = Math.max(0,...prior.map(job=>job.run_attempt));
  return jobs.concat(prior.filter(job=>(job.run_attempt === last && job.name === 'required_checks') ||
    (job.run_attempt === 1 && job.name === 'start')));
}

async function restore_hosted_review({github,context,pr,run,url}) {
  if (pr.head.repo?.id !== repo_id || pr.base.repo?.id !== repo_id || run.status !== 'completed') return false;
  const args = {...context.repo,run_id:run.id};
  const jobs = await validation_jobs({github,context,run});
  const scope = jobs.find(job=>job.name === 'review / scope') || jobs.find(job=>job.name === 'review');
  const cancelled = jobs.find(job=>['review','review / scope','review / code review'].includes(job.name) && job.conclusion === 'cancelled');
  if (!scope || !cancelled || !jobs.some(job=>job.name === 'required_checks' && job.conclusion === 'success')) return false;
  if (!await interrupted_by_controller({github,context,pr,run,cancelled})) return false;
  const {data:fresh} = await github.rest.pulls.get({...context.repo,pull_number:pr.number});
  if (fresh.head.sha !== pr.head.sha || fresh.base.sha !== pr.base.sha ||
      !(await authorization({github,context},fresh)).authorized || await current_verdict({github,context,pr:fresh})) return false;
  const {data:current} = await github.rest.actions.getWorkflowRun(args);
  if (current.status !== 'completed' || current.run_attempt !== run.run_attempt) return false;
  const base_url = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}`;
  const next_url = `${base_url}/actions/runs/${run.id}/attempts/${run.run_attempt+1}`;
  const {data:combined} = await github.rest.repos.getCombinedStatusForRef({...context.repo,ref:pr.head.sha,per_page:100});
  const status = combined.statuses.find(row=>row.context === 'pr readiness');
  if (status?.target_url !== url && !(status?.state === 'pending' && status.target_url === base_url+'/pull/'+pr.number)) return false;
  // An explicit spending approval is valid only on the first attempt of its dispatch.
  const start = jobs.find(job=>job.name === 'start');
  if (!start?.steps?.some(step=>step.name === 'Authorize validation with default spending' && step.conclusion === 'success')) {
    const description = 'new validation dispatch required to authorize hosted review';
    if (status.state !== 'error' || status.description !== description)
      await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',state:'error',description,target_url:url});
    return false;
  }
  // GitHub reruns scope and its dependent verdict and readiness jobs. Native jobs are siblings.
  await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',state:'pending',
    description:'restoring hosted code review after local handoff',target_url:next_url});
  await github.request('POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun',{...context.repo,job_id:scope.id});
  return true;
}

module.exports = {verify,update_notice,validation_jobs,restore_hosted_review};
