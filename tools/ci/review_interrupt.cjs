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
  const group = `hosted-code-review-${run.id}-${cancelled.run_attempt ?? run.run_attempt}`;
  const cancelled_check = /\/check-runs\/([1-9]\d*)$/.exec(cancelled.check_run_url || '');
  if (!cancelled_check) return false;
  const annotations = await github.paginate(github.rest.checks.listAnnotations,
    {...context.repo,check_run_id:Number(cancelled_check[1]),per_page:100});
  const reason = 'Canceling since a higher priority waiting request for '+group+' exists';
  if (!annotations.some(row=>row.path === '.github' && row.annotation_level === 'failure' && row.message === reason)) return false;
  const name = 'interrupt '+group;
  const checks = await github.paginate(github.rest.checks.listForRef,{...context.repo,ref:pr.base.sha,
    check_name:name,filter:'all',per_page:100});
  for (const check of checks) {
    if (check.app?.slug !== 'github-actions' || check.name !== name || check.head_sha !== pr.base.sha ||
        !check.started_at || check.conclusion === 'skipped') continue;
    const run_prefix = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/`;
    if (!check.details_url?.startsWith(run_prefix)) continue;
    const route = /^([1-9]\d*)\/(?:attempts\/[1-9]\d*\/)?job\/([1-9]\d*)$/.exec(check.details_url.slice(run_prefix.length));
    if (!route) continue;
    const {data:job} = await github.rest.actions.getJobForWorkflowRun({...context.repo,job_id:Number(route[2])});
    if (job.check_run_url !== check.url || job.run_id !== Number(route[1])) continue;
    // Acquiring the concurrency group can cancel its previous occupant before a runner starts.
    if (!(Date.parse(job.created_at) <= Date.parse(cancelled.completed_at))) continue;
    const {data:owner} = await github.rest.actions.getWorkflowRun({...context.repo,run_id:job.run_id});
    if (job.name === name && owner.repository?.id === repo_id && owner.head_repository?.id === repo_id &&
        owner.path === '.github/workflows/pr-controller.yml' && owner.event === 'workflow_dispatch' &&
        owner.head_branch === 'main' && owner.head_sha === pr.base.sha) return true;
  }
  return false;
}

function stale_attempt(newer_attempt) {
  return Object.assign(Error('native checks belong to a superseded validation attempt'),{code:'stale_validation_attempt',newer_attempt});
}

// Selectively rerun jobs inherit earlier dependencies within the same workflow run.
async function validation_jobs({github,context,run}) {
  const args={...context.repo,run_id:run.id,per_page:100};
  if (run.status!=='completed' || !(run.run_attempt>1))
    return github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt,{...args,attempt_number:run.run_attempt});
  const history=await github.paginate(github.rest.actions.listJobsForWorkflowRun,{...args,filter:'all'});
  const jobs=history.filter(job=>job.run_id===run.id && job.head_sha===run.head_sha &&
    Number.isSafeInteger(job.run_attempt) && job.run_attempt>0)
    .sort((a,b)=>b.run_attempt-a.run_attempt);
  if (jobs[0]?.run_attempt>run.run_attempt) throw stale_attempt(jobs[0].run_attempt);
  if (jobs[0]?.run_attempt!==run.run_attempt) return [];
  const latest=new Map();
  let review_attempt, checks_attempt=0;
  for (const job of jobs) {
    if (job.name==='review' || job.name.startsWith('review / ')) {
      review_attempt ??= job.run_attempt;
      if (job.run_attempt!==review_attempt) continue;
    } else if (job.name!=='readiness' && job.name!=='required_checks') {
      // Only review and readiness can rerun independently of the native gate.
      checks_attempt=Math.max(checks_attempt,job.run_attempt);
    }
    if (!latest.has(job.name)) latest.set(job.name,job);
  }
  if (latest.get('required_checks')?.run_attempt<checks_attempt) latest.delete('required_checks');
  return [...latest.values()];
}

async function current_attempt({github,context,run}) {
  const {data:current}=await github.rest.actions.getWorkflowRun({...context.repo,run_id:run.id});
  const same_revision=current.id===run.id && current.head_sha===run.head_sha && current.display_title===run.display_title;
  if (!same_revision || current.run_attempt!==run.run_attempt) {
    const newer_attempt=same_revision && Number.isSafeInteger(current.run_attempt) && current.run_attempt>run.run_attempt
      ? current.run_attempt : undefined;
    throw stale_attempt(newer_attempt);
  }
  return current;
}

async function lost_handoff({github,context,pr,run}) {
  if (pr.head.repo?.id !== repo_id || pr.base.repo?.id !== repo_id || run.status !== 'completed') return false;
  const jobs = await validation_jobs({github,context,run});
  const cancelled = jobs.find(job=>['review','review / scope','review / code review'].includes(job.name) && job.conclusion === 'cancelled');
  if (!jobs.some(job=>job.name === 'required_checks' && job.conclusion === 'success')) return false;
  const admitted = jobs.some(job=>job.name === 'admission' && job.conclusion === 'success' &&
    job.steps?.some(step=>step.name === 'Record verified local review handoff' && step.conclusion === 'success'));
  const skipped = admitted && jobs.some(job=>job.name === 'review' && job.conclusion === 'skipped');
  if (!skipped && !(cancelled && await interrupted_by_controller({github,context,pr,run,cancelled}))) return false;
  const {data:fresh} = await github.rest.pulls.get({...context.repo,pull_number:pr.number});
  if (fresh.head.sha !== pr.head.sha || fresh.base.sha !== pr.base.sha ||
      !(await authorization({github,context},fresh)).authorized || await current_verdict({github,context,pr:fresh})) return false;
  return (await current_attempt({github,context,run})).status === 'completed';
}

module.exports = {verify,update_notice,lost_handoff,validation_jobs,current_attempt};
