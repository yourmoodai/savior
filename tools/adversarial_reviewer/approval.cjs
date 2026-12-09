const {execFileSync} = require('node:child_process');
const path = require('node:path');
const author_gate = require('./author_gate.cjs');
const {usd} = require('./status.cjs');

async function spending_approval({github,context}) {
  const inputs=context.payload.inputs;
  if (context.eventName!=='workflow_dispatch' || context.ref!=='refs/heads/main' ||
      process.env.GITHUB_RUN_ATTEMPT!=='1' || context.actor!==process.env.GITHUB_TRIGGERING_ACTOR ||
      !/^[1-9]\d*$/.test(inputs?.pr_number) || !/^\d{1,2}(?:\.\d{1,2})?$/.test(inputs?.pr_budget_usd))
    throw Error('invalid PR spending approval');
  const [dollars,cents='']=inputs.pr_budget_usd.split('.');
  const cap=(Number(dollars)*100+Number(cents.padEnd(2,'0')))*10_000_000;
  if (cap<=2e9 || cap>11e9) throw Error('approved PR cap must be above $2 and within the $11 pilot');
  const {data:pr}=await github.rest.pulls.get({...context.repo,pull_number:Number(inputs.pr_number)});
  ready(pr,context);
  if (pr.head.sha!==inputs.head_sha || pr.base.sha!==inputs.base_sha || pr.base.sha!==context.sha)
    throw Error('quote_stale');
  const {data:user}=await github.rest.users.getByUsername({username:context.actor});
  if (!await require('../ci/review_policy.cjs').maintainer({github,context},user))
    throw Error('current maintainer approval required for PR spending');
  return {repository:pr.base.repo.full_name.toLowerCase(),pr:pr.number,head:pr.head.sha,base:pr.base.sha,
    run:String(context.runId),attempt:'1',actor:user.login,actor_id:user.id,cap_nanodollars:cap};
}

function parse(body) {
  if (typeof body !== 'string' || body.length > 100) throw Error('invalid_approval_command');
  const match = /^\/savior review skip ([a-f0-9]{40})$/.exec(body.trim());
  if (!match) throw Error('invalid_approval_command');
  return {head:match[1]};
}

function trusted_run(run, repository, branch) {
  return run.repository?.full_name === repository && ['.github/workflows/adversarial-review.yml','.github/workflows/pr-validation.yml'].includes(run.path) &&
    (run.event === 'pull_request_target' ||
      (['push','workflow_dispatch','issue_comment'].includes(run.event) && [branch,'develop'].includes(run.head_branch)));
}

async function comment_authority({github,context,pr}) {
  const original = context.payload.comment;
  if (context.eventName !== 'issue_comment' || context.payload.action !== 'created' ||
      !context.payload.issue?.pull_request || context.payload.issue.number !== pr.number ||
      !original || original.user?.type !== 'User') throw Error('invalid_approval_event');
  let comment;
  try { comment = (await github.rest.issues.getComment({...context.repo,comment_id:original.id})).data; }
  catch (error) { if (error.status === 404) throw Error('approval_deleted'); throw error; }
  if (comment.body !== original.body || comment.updated_at !== comment.created_at ||
      comment.user?.id !== original.user.id || comment.user?.type !== 'User' ||
      comment.user.login !== original.user.login) throw Error('approval_edited');
  const {data} = await github.rest.repos.getCollaboratorPermissionLevel({...context.repo,username:comment.user.login});
  if (data.permission !== 'admin') throw Error('approval_unauthorized');
  if (parse(comment.body).head !== pr.head.sha) throw Error('quote_stale');
  return comment;
}

function ready(pr, context) {
  if (pr.state !== 'open' || pr.draft || pr.base.repo.full_name !== `${context.repo.owner}/${context.repo.repo}` ||
      pr.base.ref !== context.payload.repository.default_branch) throw Error('pr_not_ready');
}

function handoff_block(quote, pr, repository) {
  const p = quote.policy;
  const grant=p?.spending_approval;
  const cap=p?.pr_limit_nanodollars;
  const valid_cap=grant ? Number.isSafeInteger(cap) && cap>2e9 && cap<=11e9 && cap%1e7===0 &&
    grant.cap_nanodollars===cap && grant.pr===pr.number && grant.repository===repository.toLowerCase() &&
    grant.head===pr.head.sha && grant.base===pr.base.sha && grant.attempt==='1' && /^[1-9]\d*$/.test(grant.run) &&
    Number.isSafeInteger(grant.actor_id) && grant.actor_id>0 && typeof grant.actor==='string' && grant.actor.length>0 : cap===2e9;
  const remaining = [p?.pr_remaining_nanodollars, p?.daily_remaining_nanodollars];
  if (p && Object.hasOwn(p,'pilot_remaining_nanodollars')) remaining.push(p.pilot_remaining_nanodollars);
  const valid_reason = (quote.blocked_reason === 'cost_limit' && quote.next_call_reserved_nanodollars > Math.min(...remaining)) ||
    (quote.blocked_reason === 'qualification_required' && quote.phase === 'qualification_required' &&
      quote.qualify_inline === false && quote.next_call_reserved_nanodollars === 0);
  if (quote.schema !== 3 || quote.projection_informational !== true ||
      !valid_reason || quote.binding?.repository !== repository ||
      quote.binding.pr !== pr.number || quote.binding.head !== pr.head.sha || quote.binding.base !== pr.base.sha ||
      !p || p.repository !== repository.toLowerCase() || p.pr !== pr.number ||
      !valid_cap || p.daily_limit_nanodollars !== 5e9 ||
      ![quote.next_call_reserved_nanodollars,quote.projected_nanodollars,...remaining].every(n=>Number.isSafeInteger(n) && n>=0) ||
      p.pr_remaining_nanodollars > cap || p.daily_remaining_nanodollars > 5e9) throw Error('quote_stale');
}

function cost_block(quote, pr, repository) {
  handoff_block(quote, pr, repository);
  if (quote.blocked_reason !== 'cost_limit') throw Error('quote_stale');
}

function verify_archive(archive,artifact,pr,repository,decode) {
  let quote;
  try {
    quote = decode ? decode(archive) : JSON.parse(execFileSync('python3',
      [path.join(__dirname,'quote.py')],{input:archive,maxBuffer:1000000,stdio:['pipe','pipe','pipe']}).toString());
  } catch { throw Error('quote_expired_or_invalid'); }
  handoff_block(quote,pr,repository);
  if (artifact.name !== `review-cost-block-${pr.number}-${pr.head.sha}-${quote.id}`) throw Error('quote_stale');
  return quote;
}

function latest_reviews(reviews) {
  const latest = new Map();
  for (const review of [...reviews].sort((a,b)=>a.id-b.id)) {
    if (['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state)) {
      const actor = review.user?.id ?? review.user?.login ?? `deleted reviewer on review ${review.id}`;
      latest.set(actor, review);
    }
  }
  return [...latest.values()];
}

async function from_comment({github,context,core,pr,decode}) {
  ready(pr,context);
  const comment = await comment_authority({github,context,pr});
  const repository = `${context.repo.owner}/${context.repo.repo}`;
  const artifacts = await github.paginate(github.rest.actions.listArtifactsForRepo,{...context.repo,per_page:100});
  const artifact = artifacts.filter(a=>a.name.startsWith(`review-cost-block-${pr.number}-${pr.head.sha}-`) && !a.expired)
    .sort((a,b)=>b.id-a.id)[0];
  if (!artifact || artifact.size_in_bytes > 1000000) throw Error('quote_unavailable');
  const run = (await github.rest.actions.getWorkflowRun({...context.repo,run_id:artifact.workflow_run.id})).data;
  if (!trusted_run(run,repository,context.payload.repository.default_branch)) throw Error('untrusted_quote');
  const archive = await github.rest.actions.downloadArtifact({...context.repo,artifact_id:artifact.id,archive_format:'zip'});
  const quote = verify_archive(Buffer.from(archive.data),artifact,pr,repository,decode);
  cost_block(quote,pr,repository);
  const args = {...context.repo,pull_number:pr.number};
  async function recheck() {
    const pull = (await github.rest.pulls.get(args)).data;
    ready(pull,context);
    if (pull.head.sha !== pr.head.sha || pull.base.sha !== pr.base.sha) throw Error('quote_stale');
    await comment_authority({github,context,pr:pull});
    const reviews = await github.paginate(github.rest.pulls.listReviews,{...args,per_page:100});
    const latest = latest_reviews(reviews);
    // Requests on earlier revisions remain binding until superseded or dismissed.
    if (latest.some(r=>r.state === 'CHANGES_REQUESTED')) throw Error('changes_requested');
    const final_pull = (await github.rest.pulls.get(args)).data;
    ready(final_pull,context);
    if (final_pull.head.sha !== pr.head.sha || final_pull.base.sha !== pr.base.sha) throw Error('quote_stale');
    return latest.find(r=>r.user?.login === 'github-actions[bot]');
  }
  await recheck();
  const existing = await recheck();
  const marker = `<!-- savior-cost-waiver:${pr.head.sha}:${pr.base.sha} -->`;
  const body = `${marker}\nLGTM — automated review waived by @${comment.user.login} because the next-call reservation exceeds the remaining allowance. No automated code-review pass is asserted.\n\n`+
    `Authorization: ${context.serverUrl || 'https://github.com'}/${repository}/pull/${pr.number}#issuecomment-${comment.id}\n`+
    `Head: \`${pr.head.sha}\`; base: \`${pr.base.sha}\`; cost evidence: \`${quote.id}\`.\n`+
    `Next-call reservation: ${usd(quote.next_call_reserved_nanodollars,Math.ceil)}. `+
    `Whole-plan worst-case projection (informational): ${usd(quote.projected_nanodollars,Math.ceil)}. `+
    `PR remaining: ${usd(quote.policy.pr_remaining_nanodollars)} of $2.00; `+
    `daily remaining: ${usd(quote.policy.daily_remaining_nanodollars)} of $5.00 (${quote.policy.utc_day} UTC).\n`+
    `Actor ID: ${comment.user.id}. Other reviews and required checks still apply.`;
  if (!(existing?.state === 'APPROVED' && existing.user.type === 'Bot' && existing.commit_id === pr.head.sha && existing.body?.startsWith(marker))) {
    await github.rest.pulls.createReview({...args,commit_id:pr.head.sha,event:'APPROVE',body});
  }
  await core.summary.addRaw(body).write();
  return {quote,comment_id:comment.id};
}

async function revalidate({github,context,head,base,number,bootstrap=''}) {
  const pr = (await github.rest.pulls.get({...context.repo,pull_number:Number(number)})).data;
  ready(pr,context);
  if (pr.head.sha !== head || pr.base.sha !== base) throw Error('quote_stale');
  if (!await author_gate({github,context,pr,bootstrap})) throw Error('author_unauthorized');
}

async function record_failure(action) {
  try { return await action(); }
  catch (error) {
    const fs = require('node:fs');
    fs.mkdirSync('review-result',{recursive:true});
    const reason = Object.hasOwn(require('./status.cjs').reasons,error.message) ? error.message : 'infrastructure_failed';
    fs.writeFileSync('review-result/failure.json',JSON.stringify({reason}));
    throw error;
  }
}

module.exports = {parse,from_comment,trusted_run,revalidate,record_failure,cost_block,handoff_block,verify_archive,latest_reviews,spending_approval};
