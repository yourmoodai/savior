const context_name = 'pr readiness';

function assert_target(pr, binding) {
  if (pr.state !== 'open' || pr.draft || pr.head.sha !== binding.head ||
      pr.base.sha !== binding.base || pr.base.ref !== 'main') throw Error('approved revision changed');
}

function assert_approval(reviews, binding, local_marker) {
  const {is_review_bot,latest_reviews} = require('../local_review/receipt.cjs');
  const latest = latest_reviews(reviews);
  if (latest.some(r=>r.state==='CHANGES_REQUESTED')) throw Error('changes requested');
  const r=latest.find(r=>local_marker ? is_review_bot(r.user) : r.user?.login==='github-actions[bot]');
  const marker=local_marker || `<!-- savior-assessment:${binding.head}:${binding.base}:${binding.run}:${binding.attempt} -->`;
  if (r?.user.type !== 'Bot' || r.state !== 'APPROVED' || r.commit_id !== binding.head ||
      !r.body?.startsWith(marker)) throw Error('current adversarial approval required');
}

function native_suite(files, count) {
  if (!files.length || files.length!==count || files.length>=3000) return 'workspace';
  const paths=files.flatMap(file=>[file.filename,...(file.previous_filename ? [file.previous_filename] : [])]);
  const native=paths.filter(path=>!(/^(?:docs\/.*\.md$|(?:README|CONTRIBUTING|SECURITY)\.md$|site\/|tools\/(?:adversarial_reviewer|review_routing_research|local_review|ci)\/)/.test(path)));
  if (!native.length) return 'none';
  return native.every(path=>path.startsWith('crates/network/') || path.startsWith('fixtures/network/')) ? 'network' : 'workspace';
}

async function execute({github,context,core,phase,binding,results}) {
  const number=Number(binding?.pr || context.payload.pull_request?.number || context.payload.issue?.number || context.payload.inputs?.pr_number);
  if (!Number.isSafeInteger(number) || number<=0) throw Error('invalid pr');
  const args={...context.repo,pull_number:number};
  const pr=(await github.rest.pulls.get(args)).data;
  if (pr.state === 'closed' && (phase === 'start' || phase === 'finish')) {
    core.notice('validation ended because the pull request closed');
    return;
  }
  const target=binding || {pr:String(number),head:pr.head.sha,base:pr.base.sha};
  const run_url=`${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}/attempts/${target.attempt || process.env.GITHUB_RUN_ATTEMPT}`;
  async function status(state,description) {
    if (phase==='finish') {
      const {data}=await github.rest.repos.getCombinedStatusForRef({...context.repo,ref:target.head,per_page:100});
      const current=data.statuses.find(s=>s.context===context_name);
      if (current?.target_url!==run_url)
        throw Error(`validation status superseded: expected ${run_url}; current ${current?.target_url || 'missing'}`);
    }
    for (const name of ['pr verification','pr qualification','pr site','pr commits',context_name])
      await github.rest.repos.createCommitStatus({...context.repo,sha:target.head,context:name,state,description,
        target_url:run_url});
  }
  if (phase==='start') {
    if (context.eventName !== 'workflow_dispatch' || context.ref !== 'refs/heads/main' ||
        context.payload.inputs.head_sha !== pr.head.sha || context.payload.inputs.base_sha !== pr.base.sha)
      throw Error('validation dispatch is stale or untrusted');
    const id = context.payload.inputs?.local_check_id;
    if (id) {
      if (context.eventName !== 'workflow_dispatch' || context.ref !== 'refs/heads/main' || !/^[1-9]\d*$/.test(id))
        throw Error('invalid local review dispatch');
      core.setOutput('local_check',id);
    }
    for (const [key,value] of Object.entries(target)) core.setOutput(key,value);
    await status('pending','checking current maintainer authorization');
    const policy = await require('./review_policy.cjs').authorization({github,context},pr);
    core.setOutput('authorized',String(policy.authorized));
    await status('pending',policy.authorized ? 'authorized; awaiting bot approval and validation' : policy.reason);
    if (policy.authorized) {
      const {data:merge} = await github.rest.git.getCommit({...context.repo,commit_sha:pr.merge_commit_sha});
      if (merge.parents.length !== 2 || merge.parents[0].sha !== pr.base.sha || merge.parents[1].sha !== pr.head.sha)
        throw Error('preflight merge revision changed');
      core.setOutput('cheap_sha',merge.sha);
    }
    return;
  }
  try {
    assert_target(pr,target);
    if (!(await require('./review_policy.cjs').authorization({github,context},pr)).authorized)
      throw Error('current maintainer authorization required');
    const local = target.local_check;
    const local_marker = local && await require('../local_review/receipt.cjs').validate_check({github,context,pr,id:local});
    async function approval() {
      const checks=local && await github.paginate(github.rest.checks.listForRef,{...context.repo,ref:target.head,
        check_name:require('../local_review/receipt.cjs').check_name,filter:'all',per_page:100});
      const reviews=await github.paginate(github.rest.pulls.listReviews,{...args,per_page:100});
      if (local) require('../local_review/receipt.cjs').assert_no_conflict(checks,reviews,pr);
      assert_approval(reviews,target,local_marker);
    }
    if (phase==='finish') {
      if (!local && results?.review?.result==='success' && results.review.outputs?.awaiting_local_review==='true' &&
          ['admission','commits'].every(k=>results[k]?.result==='success') &&
          ['verify','qualification','site'].every(k=>results[k]?.result==='skipped')) {
        assert_target((await github.rest.pulls.get(args)).data,target);
        await status('pending','local review required');
        return;
      }
      const metadata_only=results?.admission?.outputs?.metadata_only==='true';
      if (!results || results.review?.result !== (local ? 'skipped' : 'success') ||
          (metadata_only && !local && results.review.outputs?.approved!=='true') ||
          !['admission','commits'].every(k=>results[k]?.result==='success') ||
          results.verify?.result !== (metadata_only ? 'skipped' : 'success') ||
          results.qualification?.result !== (metadata_only || results.admission.outputs.native_suite==='none' ? 'skipped' : 'success') ||
          results.site?.result !== (!metadata_only && results.admission.outputs.site_required==='true' ? 'success' : 'skipped'))
        throw Error('validation failed: '+(Object.entries(results || {}).filter(([,job])=>['failure','cancelled'].includes(job.result)).map(([name])=>name).join(', ') || 'required job incomplete'));
      assert_target((await github.rest.pulls.get(args)).data,target);
      await approval();
      await status('success',metadata_only ? 'approved manifest metadata; builds skipped' : 'approved revision passed all applicable validation');
      return;
    }
    const merge=(await github.rest.git.getCommit({...context.repo,commit_sha:pr.merge_commit_sha})).data;
    if (merge.parents.length!==2 || merge.parents[0].sha!==target.base || merge.parents[1].sha!==target.head)
      throw Error('merge revision does not match approval');
    assert_target((await github.rest.pulls.get(args)).data,target);
    const files=await github.paginate(github.rest.pulls.listFiles,{...args,per_page:100});
    core.setOutput('native_suite',native_suite(files,pr.changed_files));
    core.setOutput('manifest_candidate',String(files.length>0 && files.length<3000 &&
      files.every(f=>f.status==='modified' && /\.(json|toml)$/.test(f.filename))));
    const site_path=p=>p.startsWith('site/') || /^package.*\.json$/.test(p) ||
      ['scripts/site.py','scripts/test-site.mjs','docs/assets/savior.svg','docs/assets/social-preview.png',
       '.github/workflows/site.yml','.github/actions/ensure-apt-sources/action.yml'].includes(p);
    core.setOutput('site_required',String(files.length>=3000 || files.some(f=>site_path(f.filename) || (f.previous_filename && site_path(f.previous_filename)))));
    assert_target((await github.rest.pulls.get(args)).data,target);
    core.setOutput('test_sha',merge.sha);
  } catch(error) {
    if (phase==='finish') await status('failure',String(error.message).slice(0,140));
    throw error;
  }
}
module.exports={native_suite,execute,assert_target,assert_approval};
