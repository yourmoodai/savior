const context_name = 'pr readiness';
const receipt = require('../local_review/receipt.cjs');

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
      !r.body?.startsWith(marker)) throw Error('current code review approval required');
}

const tooling_paths = new Set([
  '.github/workflows/dependabot-notice.yml', '.github/workflows/dependabot-pr-signal.yml',
  '.github/workflows/pr-controller.yml', '.github/workflows/pr-review-signal.yml', '.github/workflows/pr-validation.yml',
  'tests/dependabot-notice.spec.mjs', 'tests/pr-controller.spec.mjs', 'tests/pr-validation.spec.mjs', 'tests/workflow-policy.spec.mjs',
]);

function native_suite(files, count) {
  if (!files.length || files.length!==count || files.length>=3000) return 'workspace';
  const paths=files.flatMap(file=>[file.filename,...(file.previous_filename ? [file.previous_filename] : [])]);
  const native=paths.filter(path=>!tooling_paths.has(path) && !(/^(?:docs\/.*\.md$|(?:README|CONTRIBUTING|SECURITY)\.md$|site\/|tools\/(?:adversarial_reviewer|review_routing_research|local_review|ci)\/)/.test(path)));
  if (!native.length) return 'none';
  return native.every(path=>path.startsWith('crates/network/') || path.startsWith('fixtures/network/')) ? 'network' : 'workspace';
}

// Call only after the native checks for this exact validation attempt passed.
async function publish_local_readiness({github,context,pr,target,url,expected_url=url,run}) {
  if (pr.head.repo?.id!==receipt.repo_id || pr.base.repo?.id!==receipt.repo_id) return false;
  const args={...context.repo,pull_number:pr.number};
  const history=()=>github.paginate(github.rest.pulls.listReviews,{...args,per_page:100});
  const id=receipt.approval_id(await history(),pr);
  if (!id) return false;
  const stamp=await receipt.validate_receipt({github,context,pr,id});
  const checks=await github.paginate(github.rest.checks.listForRef,{...context.repo,ref:target.head,
    check_name:receipt.check_name,filter:'all',per_page:100});
  const fresh=(await github.rest.pulls.get(args)).data;
  assert_target(fresh,target);
  if (!(await require('./review_policy.cjs').authorization({github,context},fresh)).authorized)
    throw Error('current maintainer authorization required');
  const reviews=await history();
  receipt.assert_no_conflict(checks,reviews,fresh);
  assert_approval(reviews,target,stamp);
  if (run) {
    const {data:current}=await github.rest.actions.getWorkflowRun({...context.repo,run_id:run.id});
    const same_revision=current.id===run.id && current.head_sha===target.base && current.display_title===run.display_title;
    if (!same_revision || current.run_attempt!==run.run_attempt) {
      const newer_attempt=same_revision && Number.isSafeInteger(current.run_attempt) && current.run_attempt>run.run_attempt && current.run_attempt;
      throw Object.assign(Error('native checks belong to a superseded validation attempt'),{code:'stale_validation_attempt',newer_attempt});
    }
  }
  const {data}=await github.rest.repos.getCombinedStatusForRef({...context.repo,ref:target.head,per_page:100});
  const status=data.statuses.find(row=>row.context===context_name);
  if (status?.target_url!==expected_url) throw Error('local review validation superseded');
  const description='required checks passed with local review '+id;
  if (status.state!=='success' || status.description!==description || status.target_url!==url) {
    await github.rest.repos.createCommitStatus({...context.repo,sha:target.head,context:context_name,
      state:'success',description,target_url:url});
  }
  return true;
}

function changed_files(base,merge) {
  const {execFileSync}=require('node:child_process');
  const output=execFileSync('git',['diff','--no-renames','--name-status','-z',base,merge,'--'],
    {encoding:'utf8',maxBuffer:64*1024*1024}); // 64 MiB for large path lists.
  const entries=output.split('\0');
  const files=[];
  for (let i=0;i<entries.length-1;i+=2) {
    files.push({filename:entries[i+1],status:entries[i]==='M'?'modified':'changed'});
  }
  return files;
}

async function execute({github,context,core,phase,binding,results,read_changes=changed_files}) {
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
    await github.rest.repos.createCommitStatus({...context.repo,sha:target.head,context:context_name,state,description,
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
      const checks=(local || pr.head.repo?.id===receipt.repo_id) && await github.paginate(
        github.rest.checks.listForRef,{...context.repo,ref:target.head,check_name:receipt.check_name,filter:'all',per_page:100});
      const reviews=await github.paginate(github.rest.pulls.listReviews,{...args,per_page:100});
      if (checks) receipt.assert_no_conflict(checks,reviews,pr);
      assert_approval(reviews,target,local_marker);
    }
    if (phase==='finish' || phase==='checks') {
      const metadata_only=results?.admission?.outputs?.metadata_only==='true';
      const required=['commits','admission'];
      const failed=required.filter(name=>results?.[name]?.result!=='success');
      if (results?.unit_tests?.result!==(metadata_only ? 'skipped' : 'success')) {
        let detail='unit tests';
        if (phase==='finish') {
          try {
            const jobs=await github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt,
              {...context.repo,run_id:context.runId,attempt_number:Number(target.attempt),per_page:100});
            const problems=jobs.filter(j=>j.name.startsWith('unit_tests / ') &&
              ['failure','cancelled','timed_out','startup_failure','action_required'].includes(j.conclusion));
            if (problems.length) detail+=': '+problems.map(job=>{
              const unassigned=job.conclusion==='cancelled' && !job.runner_name && !job.runner_id && !job.steps?.length;
              return job.name.slice('unit_tests / '.length)+' '+job.conclusion+(unassigned?' before runner assignment':'');
            }).join(', ');
          } catch {
            core.warning?.('unable to load unit test job details');
          }
        }
        failed.push(detail);
      }
      if (failed.length) throw Error('required checks failed: '+failed.join(', '));
      if (!local) {
        try {
          if (await publish_local_readiness({github,context,pr,target,url:run_url})) return;
        } catch (error) {
          core.warning('local approval unavailable: '+error.message);
        }
      }
      // A dismissal or an incomplete review cannot change the result of the native checks.
      if (phase==='checks') return;
      if (!local && results?.review?.outputs?.approved !== 'true') {
        let verdict;
        try { verdict = await receipt.current_verdict({github,context,pr}); }
        catch (error) { core.warning('local review unavailable: '+error.message); }
        if (verdict?.state === 'CHANGES_REQUESTED') throw Error('local code review requested changes');
      }
      if (!local && results?.review?.result==='success' && results.review.outputs?.awaiting_local_review==='true') {
        assert_target((await github.rest.pulls.get(args)).data,target);
        await status('pending','local review required');
        return;
      }
      if (local ? results?.review?.result!=='skipped' :
          results?.review?.result!=='success' || results.review.outputs?.approved!=='true')
        throw Error('code review approval required');
      assert_target((await github.rest.pulls.get(args)).data,target);
      await approval();
      const description=local ? 'required checks passed with local review '+local :
        metadata_only ? 'approved manifest metadata; builds skipped' : 'lint, unit tests and code review passed';
      await status('success',description);
      return;
    }
    const merge=(await github.rest.git.getCommit({...context.repo,commit_sha:pr.merge_commit_sha})).data;
    if (merge.parents.length!==2 || merge.parents[0].sha!==target.base || merge.parents[1].sha!==target.head)
      throw Error('merge revision does not match approval');
    assert_target((await github.rest.pulls.get(args)).data,target);
    const files=read_changes(target.base,merge.sha);
    const {classifyChangedFiles}=await import('../../scripts/ci/check-deploy-boundary.mjs');
    const paths=files.flatMap(file=>file.previous_filename ? [file.previous_filename,file.filename] : [file.filename]);
    const {mode}=classifyChangedFiles(paths);
    if (mode==='mixed') throw Error('split infrastructure and application changes into separate pull requests');
    core.setOutput('native_suite',mode==='deploy-only' ? 'deploy' : native_suite(files,files.length));
    core.setOutput('manifest_candidate',String(mode!=='deploy-only' && files.length>0 && files.length<3000 &&
      files.every(f=>f.status==='modified' && /\.(json|toml)$/.test(f.filename))));
    assert_target((await github.rest.pulls.get(args)).data,target);
    if (!local) {
      try {
        const verdict=await receipt.current_verdict({github,context,pr});
        if (verdict) core.setOutput('local_verdict',verdict.state);
      } catch (error) { core.warning('local review unavailable: '+error.message); }
    }
    core.setOutput('test_sha',merge.sha);
  } catch(error) {
    if (phase==='finish') await status('failure',String(error.message).slice(0,140));
    throw error;
  }
}
module.exports={changed_files,native_suite,execute,assert_target,assert_approval,publish_local_readiness};
