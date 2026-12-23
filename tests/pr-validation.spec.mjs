import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const require=createRequire(import.meta.url);
const {assert_approval,assert_target,execute:validate}=require('../tools/ci/pr_validation.cjs');
const yaml=require('js-yaml');
const context={repo:{owner:'owner',repo:'repo'},payload:{},serverUrl:'https://github.com',runId:42};
const binding={pr:'21',head:'head',base:'base',run:42,attempt:'1'};
const approval={id:1,user:{login:'github-actions[bot]',type:'Bot'},state:'APPROVED',commit_id:'head',body:'<!-- savior-assessment:head:base:42:1 -->'};
const pr={state:'open',draft:false,user:{type:'User',login:'maintainer'},head:{sha:'head'},base:{sha:'base',ref:'main',repo:{full_name:'owner/repo'}},merge_commit_sha:'merge'};
async function execute(args) {
  args.github.rest.repos ||= {};
  args.github.rest.repos.getCollaboratorPermissionLevel ||= async()=>({data:{role_name:'maintain'}});
  args.github.paginate ||= async()=>[];
  return validate(args);
}
test('a queued run for a closed PR leaves its last readiness status intact',async()=>{
  const github={rest:{pulls:{get:async()=>({data:{...pr,state:'closed'}})}}};
  for (const phase of ['start','finish']) {
    await execute({github,context,core:{notice(){}},phase,binding,results:{}});
  }
});
test('an obsolete run cannot replace a newer run or invalidation status',async()=>{
  for(const url of [undefined,'https://github.com/owner/repo/actions/runs/43/attempts/1']) {
    const writes=[];
    const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},
      repos:{getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',target_url:url}]}}),createCommitStatus:async s=>writes.push(s)}},
      paginate:async()=>[approval]};
    await assert.rejects(execute({github,context,core:{},phase:'finish',binding,results:{}}),/superseded/);
    assert.deepEqual(writes,[]);
  }
});
test('only the exact current adversarial assessment satisfies readiness',()=>{
  assert_approval([approval],binding);
  for(const patch of [{state:'DISMISSED'},{state:'CHANGES_REQUESTED'},{commit_id:'old'},{body:'cost waiver'},
    {body:'<!-- savior-assessment:head:base:42:2 -->'},{user:{login:'someone',type:'User'}}])
    assert.throws(()=>assert_approval([{...approval,...patch}],binding));
  assert.throws(()=>assert_approval([approval,{...approval,id:2,state:'DISMISSED'}],binding));
  for(const patch of [{draft:true},{state:'closed'},{head:{sha:'new'}},{base:{sha:'new',ref:'main'}}])
    assert.throws(()=>assert_target({...pr,...patch},binding));
});
test('a hosted budget stop leaves validation pending without starting builds',async()=>{
  const statuses=[];
  const results={review:{result:'success',outputs:{awaiting_local_review:'true'}},
    admission:{result:'success'},commits:{result:'success'},
    unit_tests:{result:'success'}};
  const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},
    repos:{getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',
      target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}]}}),
    createCommitStatus:async s=>statuses.push(s)}},paginate:async()=>[]};
  await execute({github,context,core:{},phase:'finish',binding,results});
  assert.equal(statuses.at(-1).state,'pending');
  results.unit_tests.result='failure';
  await assert.rejects(execute({github,context,core:{},phase:'finish',binding,results}));
  assert.equal(statuses.at(-1).state,'failure');
});
test('the PR readiness row identifies a matrix job cancelled before runner assignment',async()=>{
  const statuses=[];
  const job={name:'unit_tests / rust (macos-15)',conclusion:'cancelled',runner_id:0,steps:[]};
  const github={rest:{pulls:{get:async()=>({data:pr})},actions:{listJobsForWorkflowRunAttempt:'jobs'},
    repos:{getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}]}}),
      createCommitStatus:async row=>statuses.push(row)}},
    paginate:async()=>[job]};
  const finish=()=>execute({github,context,core:{},phase:'finish',binding,
    results:{admission:{result:'success'},commits:{result:'success'},unit_tests:{result:'cancelled'}}});
  for (const runner of [undefined,null,'']) {
    job.runner_name=runner;
    await assert.rejects(finish(),/macos-15/);
    assert.match(statuses.at(-1).description,/rust \(macos-15\) cancelled before runner assignment/);
    assert.equal(statuses.at(-1).state,'failure');
  }
  delete job.steps;
  await assert.rejects(finish(),/macos-15/);
  assert.match(statuses.at(-1).description,/before runner assignment/);
  job.steps=[{name:'checkout'}];
  await assert.rejects(finish(),/macos-15/);
  assert.doesNotMatch(statuses.at(-1).description,/before runner assignment/);
  delete job.steps;
  job.runner_id=123;
  await assert.rejects(finish(),/macos-15/);
  assert.doesNotMatch(statuses.at(-1).description,/before runner assignment/);
});

test('failed and skipped required validation never establish readiness',async()=>{
  for(const failure of ['review','admission','commits','unit_tests']) {
    for(const state of ['failure','cancelled','skipped']) {
      const statuses=[];
      const results=Object.fromEntries(['review','admission','commits','unit_tests'].map(k=>[k,{result:'success',outputs:{approved:'true'}}]));
      results[failure].result=state;
      const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},repos:{getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}]}}),createCommitStatus:async s=>statuses.push(s)}},paginate:async()=>[approval]};
      await assert.rejects(execute({github,context,core:{},phase:'finish',binding,results}));
      assert.equal(statuses.at(-1).state,'failure');
    }
  }
});

test('native checks accept an independently published local verdict while hosted review runs',async()=>{
  const receipt=require('../tools/local_review/receipt.cjs');
  const user={id:7,type:'User',login:'maintainer'};
  const repo={id:receipt.repo_id,full_name:'owner/repo'};
  const pull={...pr,number:21,base:{...pr.base,repo,sha:'b'.repeat(40)},head:{repo,sha:'a'.repeat(40)}};
  const target={...binding,head:pull.head.sha,base:pull.base.sha};
  const check={id:19,app:{id:receipt.app_id},name:receipt.check_name,head_sha:target.head,status:'completed',conclusion:'success',
    external_id:receipt.maintainer_receipt_id(pull,user,'c'.repeat(64)),output:{text:'verified report'}};
  const review={id:3,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:target.head,body:receipt.marker(check)};
  const reviews=[review];
  const statuses=[{context:'pr readiness',state:'pending',target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}];
  const github={rest:{pulls:{get:async()=>({data:pull}),listReviews:'reviews'},actions:{listJobsForWorkflowRunAttempt:'jobs'},checks:{get:async()=>({data:check}),listForRef:'checks'},
    repos:{getCollaboratorPermissionLevel:async()=>({data:{role_name:'admin',user}}),
      getCombinedStatusForRef:async()=>({data:{statuses:[statuses.at(-1)]}}),createCommitStatus:async s=>statuses.push(s)}},
    paginate:async api=>api==='reviews'?reviews:api==='jobs'?[]:[check]};
  const results={commits:{result:'success'},admission:{result:'success'},unit_tests:{result:'success'}};
  const args={github,context:{...context,ref:'refs/heads/main',payload:{repository:repo}},core:{warning:assert.fail},binding:target,results};
  await execute({...args,phase:'checks'});
  assert.equal(statuses.at(-1).state,'success');
  assert.match(statuses.at(-1).description,/local review 19$/);
  for (const result of ['cancelled','skipped','failure']) {
    results.review={result};
    await execute({...args,phase:'finish'});
  }
  assert.equal(statuses.length,2);
  const interrupt=require('../tools/ci/review_interrupt.cjs');
  const control={...args,context:{...args.context,eventName:'workflow_dispatch',
    payload:{...args.context.payload,inputs:{pr_number:'21',local_check_id:'19'}}}};
  const outputs={};
  control.core={setOutput:(key,value)=>outputs[key]=value, notice(){}};
  github.rest.actions.listWorkflowRuns='runs';
  const pages=github.paginate;
  const runs=[{id:42,run_attempt:2,status:'in_progress',display_title:`pr validation #21 ${target.head} ${target.base}`,head_sha:target.base}];
  const prompt={id:90,user:{type:'Bot',login:'github-actions[bot]'},body:`<!-- savior-cost-notification:${target.head} -->\nplease review`};
  const comments=[prompt,{...prompt,id:91,user:{type:'User',login:'reader'}}];
  const edits=[];
  github.rest.issues={listComments:'comments',updateComment:async({comment_id,body})=>{edits.push(comment_id);prompt.body=body;}};
  github.paginate=async(api,params)=>api==='runs'?runs:api==='comments'?comments:pages(api,params);
  await interrupt.verify(control);
  assert.equal(outputs.group,'hosted-code-review-42-2');
  const permission=github.rest.repos.getCollaboratorPermissionLevel;
  github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'read',user}});
  assert.equal(await receipt.current_verdict({...control,pr:pull}),undefined);
  const missing=async()=>{throw Object.assign(Error('not found'),{status:404});};
  github.rest.repos.getCollaboratorPermissionLevel=missing;
  assert.equal(await receipt.current_verdict({...control,pr:pull}),undefined);
  github.rest.repos.getCollaboratorPermissionLevel=permission;
  const direct_id=check.external_id;
  check.external_id=receipt.receipt_id(pull,7,'c'.repeat(64));
  github.rest.actions.getArtifact=async()=>({data:{expired:true}});
  assert.equal(await receipt.current_verdict({...control,pr:pull}),undefined);
  github.rest.actions.getArtifact=missing;
  assert.equal(await receipt.current_verdict({...control,pr:pull}),undefined);
  github.rest.actions.getArtifact=async()=>{throw Object.assign(Error('gateway unavailable'),{status:503});};
  await assert.rejects(receipt.current_verdict({...control,pr:pull}),/gateway unavailable/);
  check.external_id=direct_id;
  const hosted={id:4,user:{id:11,type:'Bot',login:'github-actions[bot]'},state:'CHANGES_REQUESTED',commit_id:target.head};
  reviews.push(hosted);
  delete outputs.group;
  await interrupt.verify(control);
  assert.equal(outputs.group,undefined);
  assert.equal(await receipt.current_verdict({...control,pr:pull}),undefined);
  reviews.push({...hosted,id:5,state:'APPROVED'});
  assert.equal((await receipt.current_verdict({...control,pr:pull})).state,'APPROVED');
  review.html_url='https://example.test/review/3';
  await interrupt.update_notice(control);
  await interrupt.update_notice(control);
  assert.deepEqual(edits,[90]);
  assert.match(prompt.body,/approved this commit/);
  assert.ok(prompt.body.startsWith(`<!-- savior-local-review-notice:${target.base}:${target.head} -->`));
  assert.ok(!comments.some(c=>c.user.type === 'Bot' && c.body.startsWith(`<!-- savior-cost-notification:${target.head} -->`)));
  review.state='CHANGES_REQUESTED';
  check.conclusion='failure';
  await interrupt.verify(control);
  assert.equal(outputs.group,'hosted-code-review-42-2');
  runs[0].status='completed';
  await interrupt.verify(control);
  assert.equal(outputs.group,'local-review-notice-21');
  await interrupt.update_notice(control);
  assert.match(prompt.body,/requested changes/);
  await assert.rejects(execute({...args,phase:'finish'}),/local code review requested changes/);
  review.state='DISMISSED';
  delete outputs.group;
  await interrupt.verify(control);
  assert.equal(outputs.group,undefined);
  review.state='APPROVED';
  check.conclusion='success';
  results.unit_tests.result='failure';
  await assert.rejects(execute({...args,phase:'finish'}),/unit tests/);
  assert.equal(statuses.at(-1).state,'failure');
});
test('readiness waits for lint, unit tests and review without dispatching a product build',()=>{
  const workflow=yaml.load(readFileSync('.github/workflows/pr-validation.yml','utf8'));
  assert.deepEqual(workflow.jobs.review.needs,['start','admission']);
  const controller=yaml.load(readFileSync('.github/workflows/pr-controller.yml','utf8'));
  assert.match(workflow.jobs.review.concurrency.group,/github.run_id.*github.run_attempt/);
  assert.deepEqual(controller.jobs.interrupt_hosted_review.concurrency,
    {group:'${{ needs.verify_local_review.outputs.group }}','cancel-in-progress':true});
  assert.match(workflow.jobs.review.if,/needs.admission.outputs.local_verdict/);
  assert.equal(workflow.jobs.unit_tests.concurrency,undefined);
  assert.deepEqual(workflow.jobs.unit_tests.needs,['start','admission']);
  assert.ok(workflow.jobs.admission.needs.includes('preflight'));
  assert.ok(workflow.jobs.admission.needs.includes('commits'));
  assert.deepEqual(workflow.jobs.readiness.needs,['start','review','admission','commits','unit_tests']);
  assert.deepEqual(workflow.jobs.required_checks.needs,['start','admission','commits','unit_tests']);
  assert.match(workflow.jobs.required_checks.steps.at(-1).with.script,/phase:'checks'/);
  for (const job of Object.values(workflow.jobs)) {
    assert.doesNotMatch(job.uses || '',/\/(qualification|verify|site|native-stage)\.yml$/);
  }
  const units=yaml.load(readFileSync('.github/workflows/pr-unit-tests.yml','utf8'));
  assert.equal(units.jobs.deploy.if,"inputs.suite == 'deploy'");
  assert.equal(units.jobs.deploy.uses,'./.github/workflows/deploy-check.yml');
  assert.equal(units.jobs.deploy.with.revision,'${{ inputs.revision }}');
  for (const job of [units.jobs.rust,units.jobs.tooling]) {
    assert.match(job.if,/inputs.suite != 'deploy'/);
    for (const step of job.steps) {
      assert.doesNotMatch(step.run || '',/npm run build|cargo build|docker build|--release/);
    }
  }
});

test('every main push supersedes its previous build, and closing a PR retires its runs', () => {
  for (const file of ['verify', 'qualification', 'site-publish']) {
    const workflow = yaml.load(readFileSync(`.github/workflows/${file}.yml`, 'utf8'));
    assert.deepEqual(workflow.on.push, {branches:['main']});
    assert.equal(workflow.concurrency['cancel-in-progress'], true);
    assert.doesNotMatch(workflow.concurrency.group, /github\.sha/);
  }
  const workflow=yaml.load(readFileSync('.github/workflows/pr-preflight.yml','utf8'));
  assert.ok(workflow.on.pull_request.types.includes('closed'));
  assert.equal(workflow.concurrency['cancel-in-progress'],true);
  assert.match(workflow.concurrency.group,/pull_request.number/);
  assert.match(workflow.jobs.preflight.if,/event.action != 'closed'/);
  const validation=yaml.load(readFileSync('.github/workflows/pr-validation.yml','utf8'));
  assert.deepEqual(Object.keys(validation.on),['workflow_dispatch']);
});

test('admission verifies merge parents and detects a concurrent head change',async()=>{
  for(const scenario of ['valid','deploy','wrong_parent','head_changed','mixed_rename','large']) {
    let reads=0; const outputs={};
    const pull={...pr,changed_files:scenario==='large' ? 3001 : 1};
    const github={rest:{pulls:{get:async()=>({data:scenario==='head_changed' && reads++>0 ? {...pull,head:{sha:'new'}} : pull}),listReviews:'reviews',listFiles:'files'},
      git:{getCommit:async()=>({data:{sha:'merge',parents:[{sha:'base'},{sha:scenario==='wrong_parent'?'other':'head'}]}})}},
      paginate:async api=>api==='reviews'?[approval]:[{filename:scenario==='deploy'?'deploy/main.tf.json':'crates/core/src/lib.rs',status:'modified',previous_filename:scenario==='mixed_rename'?'deploy/base.tf':undefined}]};
    const read_changes=(base,merge)=>{
      assert.equal(base,'base'); assert.equal(merge,'merge');
      if(scenario==='large') return Array.from({length:3001},(_,i)=>({filename:'site/'+i}));
      if(scenario==='mixed_rename') return [{filename:'deploy/base.tf'},{filename:'app/base.tf'}];
      return [{filename:scenario==='deploy'?'deploy/main.tf.json':'crates/core/src/lib.rs',status:'modified'}];
    };
    const call=execute({github,context,core:{setOutput:(k,v)=>outputs[k]=v},phase:'admit',binding,read_changes});
    if(scenario==='valid'||scenario==='large') {await call;assert.equal(outputs.test_sha,'merge');assert.equal(outputs.deploy_only,'false');}
    else if(scenario==='deploy') {await call;assert.equal(outputs.deploy_only,'true');assert.equal(outputs.manifest_candidate,'false');}
    else {await assert.rejects(call);assert.equal(outputs.test_sha,undefined);}
  }
});

test('failed release jobs cannot turn a passing unit and review gate yellow',async()=>{
  const statuses=[];
  const results={review:{result:'success',outputs:{approved:'true'}},commits:{result:'success'},
    admission:{result:'success',outputs:{}},unit_tests:{result:'success'},
    qualification:{result:'failure'},site:{result:'cancelled'}};
  const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},repos:{
    getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}]}}),
    createCommitStatus:async s=>statuses.push(s)}},paginate:async()=>[approval]};
  await execute({github,context,core:{},phase:'finish',binding,results});
  assert.deepEqual(statuses.map(s=>[s.context,s.state]),[['pr readiness','success']]);
});

test('metadata-only readiness requires passing preflight and current approval',async()=>{
  const statuses=[];
  const results={review:{result:'success',outputs:{approved:'true'}},commits:{result:'success'},
    admission:{result:'success',outputs:{metadata_only:'true'}},
    unit_tests:{result:'skipped'}};
  const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},repos:{
    getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',
      target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}]}}),
    createCommitStatus:async s=>statuses.push(s)}},paginate:async()=>[approval]};
  const finish=()=>execute({github,context,core:{},phase:'finish',binding,results});
  await finish();
  assert.equal(statuses.at(-1).state,'success');
  results.review.outputs.approved='false';
  await assert.rejects(finish());
  results.review.outputs.approved='true';
  results.unit_tests.result='failure';
  await assert.rejects(finish());
  results.unit_tests.result='skipped';
  delete results.admission.outputs.metadata_only;
  await assert.rejects(finish());
});

test('native PR checks use a trusted path policy with a conservative default',()=>{
  const policy = require('../tools/ci/native-suites.json');
  assert.equal(policy.default, 'workspace');
  assert.deepEqual(policy.suites.network, ['crates/network/*','fixtures/network/*']);
  assert.ok(policy.neutral.includes('.github/workflows/qualification.yml'));
  assert.ok(!policy.neutral.includes('.github/actions/release-build/action.yml'));
});

test('site checks run inside required validation with read-only access to the authorized revision',()=>{
  const jobs=name=>yaml.load(readFileSync('.github/workflows/'+name+'.yml','utf8')).jobs;
  const {admission,unit_tests}=jobs('pr-validation');
  const impact=admission.steps.find(step=>step.id==='site');
  assert.equal(impact.env.BASE_SHA,'${{ needs.start.outputs.base }}');
  assert.equal(impact.env.TEST_SHA,'${{ steps.control.outputs.test_sha }}');
  assert.match(impact.run,/ci_impact.py site-review/);
  assert.equal(unit_tests.with.site_check,'${{ needs.admission.outputs.site_check }}');
  const {browser}=jobs('pr-unit-tests');
  assert.equal(browser.if,"inputs.revision != '' && inputs.site_check != 'none'");
  assert.deepEqual(browser.permissions,{contents:'read','pull-requests':'read'});
  assert.equal(browser.uses,'./.github/workflows/site.yml');
  assert.deepEqual(browser.with,{pr_number:'${{ inputs.pr_number }}',test_sha:'${{ inputs.revision }}'});
  const upload=jobs('site').build.steps.find(step=>step.uses?.includes('upload-pages-artifact'));
  assert.match(upload.if,/github.workflow == 'publish site'/);
  const policy=require('../tools/ci/native-suites.json');
  for (const path of ['scripts/test-site.mjs','docs/assets/social-preview.svg','scripts/site.py'])
    assert.ok(policy.neutral.includes(path));
  assert.ok(!policy.neutral.includes('scripts/release/ci_impact.py'));
});

test('isolated mac capacity requires a local receipt and is scoped to one attempt',()=>{
  const read=name=>yaml.load(readFileSync('.github/workflows/'+name+'.yml','utf8'));
  const validation=read('pr-validation');
  const units=read('pr-unit-tests');
  assert.equal(validation.on.workflow_dispatch.inputs.mac_capacity.default,'hosted');
  assert.equal(units.on.workflow_call.inputs.mac_capacity.default,'hosted');
  assert.deepEqual(validation.jobs.unit_tests.needs,['start','admission']);
  assert.equal(validation.jobs.unit_tests.with.mac_capacity,
    "${{ inputs.mac_capacity == 'isolated' && needs.start.outputs.local_check && 'isolated' || 'hosted' }}");
  assert.equal(units.jobs.rust['runs-on'],
    "${{ matrix.os == 'macos-15' && inputs.mac_capacity == 'isolated' && format('isolated-mac-{0}-{1}', github.run_id, github.run_attempt) || matrix.os }}");
});
