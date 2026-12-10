const {createHash} = require('node:crypto');
const {trusted_run,verify_archive,latest_reviews} = require('../adversarial_reviewer/approval.cjs');

const repository = 'yourmoodai/savior';
const repo_id = 1418413891;
const app_id = 5910949;
const bot_id = 360859138;
const check_name = 'Savior local code review';
class InvalidReviewReceipt extends Error {}
const sha256 = text => createHash('sha256').update(text).digest('hex');

function is_review_bot(user) {
  return user?.type === 'Bot' && user.id === bot_id;
}

function run_base(artifact,run,pr) {
  if (artifact.workflow_run?.repository_id!==repo_id || run.id!==artifact.workflow_run.id ||
      !trusted_run(run,repository,'main') || !['workflow_dispatch','pull_request_target'].includes(run.event) ||
      run.path!=='.github/workflows/pr-validation.yml') return null;
  const titleMatches = base => run.display_title === 'pr validation #'+pr.number ||
    run.display_title === `pr validation #${pr.number} ${pr.head.sha} ${base}`;
  if (run.event==='workflow_dispatch')
    return run.head_branch==='main' && titleMatches(run.head_sha) ? run.head_sha : null;
  const target=run.pull_requests?.find(p=>p.number===pr.number && p.base.ref==='main' &&
    p.base.repo.id===repo_id && p.head.repo?.id===repo_id && p.head.sha===pr.head.sha);
  return target && titleMatches(target.base.sha) && [target.base.sha,target.head.sha].includes(run.head_sha) ? target.base.sha : null;
}

function cost_run(artifact,run,pr) {
  const base=run_base(artifact,run,pr);
  if (!base || artifact.expired || artifact.size_in_bytes>1_000_000) throw new InvalidReviewReceipt('trusted cost stop required');
  return base;
}

function receipt_id(pr,artifact,config) {
  return ['v1',pr.number,pr.base.sha,pr.head.sha,artifact,config].join('/');
}

function maintainer_receipt_id(pr,user,config) {
  return ['v2',pr.number,pr.base.sha,pr.head.sha,user.id,user.login,config].join('/');
}

function maintainer_session(pr, user, permission) {
  return pr.head.repo?.id===repo_id && pr.base.repo?.id===repo_id && user?.type==='User' &&
    Number.isSafeInteger(user.id) && user.id>0 && permission.user?.id===user.id &&
    ['admin','maintain'].includes(permission.role_name || permission.permission);
}

function receipt_binding(value) {
  const direct=/^v2\/([1-9]\d*)\/([a-f0-9]{40})\/([a-f0-9]{40})\/([1-9]\d*)\/([a-zA-Z0-9_-]+)\/([a-f0-9]{64})$/.exec(value);
  if (direct) return {pr:Number(direct[1]),base:direct[2],head:direct[3],user_id:Number(direct[4]),login:direct[5]};
  const match=/^v1\/([1-9]\d*)\/([a-f0-9]{40})\/([a-f0-9]{40})\/([1-9]\d*)\/([a-f0-9]{64})$/.exec(value);
  if (!match) throw new InvalidReviewReceipt('invalid local review receipt');
  return {pr:Number(match[1]),base:match[2],head:match[3],artifact_id:Number(match[4])};
}

function marker(check) {
  return '<!-- savior-local-review:'+check.id+':'+sha256(check.output.text)+' -->';
}

function assert_no_conflict(checks,reviews,pr) {
  const revision=[pr.number,pr.base.sha,pr.head.sha,''].join('/');
  for (const check of checks) {
    if (check.app?.id!==app_id || check.name!==check_name || check.head_sha!==pr.head.sha ||
        check.conclusion!=='failure' || !['v1/','v2/'].some(v=>check.external_id?.startsWith(v+revision))) continue;
    const dismissed=reviews.some(r=>r.state==='DISMISSED' && is_review_bot(r.user) &&
      r.commit_id===pr.head.sha && r.body?.startsWith(marker(check)));
    if (!dismissed) throw Error('conflicting local review requires resolution');
  }
}

async function validate_check({github,context,pr,id}) {
  if (context.eventName !== 'workflow_dispatch' || context.ref !== 'refs/heads/main' ||
      context.payload.repository.id !== repo_id || !/^[1-9]\d*$/.test(id)) throw Error('invalid local dispatch');
  return validate_receipt({github,context,pr,id});
}

async function validate_receipt({github,context,pr,id}, conclusion='success') {
  if (context.ref!=='refs/heads/main' || context.payload.repository?.id!==repo_id ||
      pr.head.repo?.id!==repo_id || pr.base.repo?.id!==repo_id || !/^[1-9]\d*$/.test(id))
    throw Error('invalid local review target');
  const {data:check} = await github.rest.checks.get({...context.repo,check_run_id:Number(id)});
  const binding=receipt_binding(check.external_id);
  const artifact_id=binding.artifact_id;
  if (binding.pr!==pr.number || binding.base!==pr.base.sha || binding.head!==pr.head.sha || check.id!==Number(id) ||
      check.app?.id !== app_id || check.name !== check_name || check.head_sha !== pr.head.sha ||
      check.status !== 'completed' || check.conclusion !== conclusion || !check.output?.text)
    throw new InvalidReviewReceipt('current matching local App check required');
  if (binding.login) {
    const {data:permission}=await github.rest.repos.getCollaboratorPermissionLevel({...context.repo,username:binding.login});
    if (binding.user_id!==permission.user?.id || !maintainer_session(pr,permission.user,permission))
      throw new InvalidReviewReceipt('current same-repository maintainer review required');
    return marker(check);
  }
  const {data:artifact} = await github.rest.actions.getArtifact({...context.repo,artifact_id:Number(artifact_id)});
  if (artifact.expired) throw new InvalidReviewReceipt('trusted cost stop required');
  const {data:run} = await github.rest.actions.getWorkflowRun({...context.repo,run_id:artifact.workflow_run.id});
  if (cost_run(artifact,run,pr)!==pr.base.sha) throw new InvalidReviewReceipt('stale budget-stop workflow');
  const archive = await github.rest.actions.downloadArtifact({...context.repo,artifact_id:artifact.id,archive_format:'zip'});
  verify_archive(Buffer.from(archive.data),artifact,pr,repository);
  return marker(check);
}

function approval_id(reviews,pr) {
  const review=latest_reviews(reviews).find(row=>is_review_bot(row.user));
  return review?.state==='APPROVED' && review.commit_id===pr.head.sha
    ? /^<!-- savior-local-review:([1-9]\d*):/.exec(review.body || '')?.[1] : undefined;
}

async function current_verdict({github,context,pr,id}) {
  if (pr.state !== 'open' || pr.draft || pr.base.ref !== 'main' ||
      pr.head.repo?.id !== repo_id || pr.base.repo?.id !== repo_id) return;
  const args = {...context.repo,pull_number:pr.number};
  const history = ()=>github.paginate(github.rest.pulls.listReviews,{...args,per_page:100});
  const own = reviews=>latest_reviews(reviews).find(row=>is_review_bot(row.user));
  const review = own(await history());
  if (review?.commit_id !== pr.head.sha || !['APPROVED','CHANGES_REQUESTED'].includes(review.state)) return;
  const check = /^<!-- savior-local-review:([1-9]\d*):/.exec(review.body || '')?.[1];
  if (!check || (id && check !== String(id))) return;
  let stamp;
  try {
    stamp = await validate_receipt({github,context,pr,id:check},review.state === 'APPROVED' ? 'success' : 'failure');
  } catch (error) {
    // A deleted issuer, check, run or artifact can no longer attest to this verdict.
    if (error instanceof InvalidReviewReceipt || error.status === 404 || error.status === 410) return;
    throw error;
  }
  const fresh = (await github.rest.pulls.get(args)).data;
  const reviews = await history();
  const final = own(reviews);
  if (fresh.state !== 'open' || fresh.draft || fresh.base.ref !== 'main' || fresh.base.sha !== pr.base.sha ||
      fresh.head.sha !== pr.head.sha || final?.id !== review.id || final.state !== review.state || !final.body?.startsWith(stamp)) return;
  if (final.state === 'APPROVED') {
    if (latest_reviews(reviews).some(row=>row.state === 'CHANGES_REQUESTED')) return;
    const checks = await github.paginate(github.rest.checks.listForRef,{...context.repo,ref:pr.head.sha,
      check_name,filter:'all',per_page:100});
    assert_no_conflict(checks,reviews,fresh);
  }
  return {id:check, state:review.state, url:review.html_url};
}

function handoff_marker(pr) {
  return `<!-- code-review-handoff:${repo_id}:${pr.number}:${pr.base.sha}:${pr.head.sha} -->`;
}

module.exports = {repository,repo_id,app_id,is_review_bot,latest_reviews,check_name,sha256,run_base,cost_run,receipt_id,maintainer_receipt_id,maintainer_session,approval_id,receipt_binding,marker,handoff_marker,current_verdict,assert_no_conflict,validate_receipt,validate_check};
