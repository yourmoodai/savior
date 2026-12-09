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
    verify:{result:'skipped'},qualification:{result:'skipped'},site:{result:'skipped'}};
  const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},
    repos:{getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',
      target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}]}}),
    createCommitStatus:async s=>statuses.push(s)}},paginate:async()=>[]};
  await execute({github,context,core:{},phase:'finish',binding,results});
  assert.equal(statuses.at(-1).state,'pending');
  results.qualification.result='failure';
  await assert.rejects(execute({github,context,core:{},phase:'finish',binding,results}));
  assert.equal(statuses.at(-1).state,'failure');
});
test('failed and skipped required validation never establish readiness',async()=>{
  for(const failure of ['review','admission','commits','verify','qualification','site']) {
    for(const state of ['failure','cancelled','skipped']) {
      const statuses=[];
      const results=Object.fromEntries(['review','admission','commits','verify','qualification','site'].map(k=>[k,{result:'success',outputs:{site_required:'true'}}]));
      results[failure].result=state;
      const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},repos:{getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}]}}),createCommitStatus:async s=>statuses.push(s)}},paginate:async()=>[approval]};
      await assert.rejects(execute({github,context,core:{},phase:'finish',binding,results}));
      assert.equal(statuses.at(-1).state,'failure');
    }
  }
});
test('PR builds have explicit admission dependencies and read-only tokens',()=>{
  const workflow=yaml.load(readFileSync('.github/workflows/pr-validation.yml','utf8'));
  assert.deepEqual(workflow.jobs.review.needs, ['start','admission']);
  for(const job of ['verify','qualification','site']) {
    assert.ok(workflow.jobs[job].needs.includes('review'));
    assert.match(workflow.jobs[job].if,/needs.admission.outputs.metadata_only != 'true'/);
    assert.match(workflow.jobs[job].if,/needs.review.outputs.approved == 'true'/);
    assert.match(workflow.jobs[job].if,/needs.start.outputs.local_check != ''/);
  }
  assert.ok(workflow.jobs.readiness.needs.includes('review'));
  assert.ok(workflow.jobs.readiness.needs.includes('qualification'));
  for(const name of ['verify','qualification','site']) {
    assert.ok(workflow.jobs[name].needs.includes('admission'));
    assert.ok(Object.values(workflow.jobs[name].permissions).every(p=>p==='read'));
  }
  assert.ok(workflow.jobs.admission.needs.includes('commits'));
  for(const name of ['verify','qualification','site','commit-messages']) {
    const doc=yaml.load(readFileSync(`.github/workflows/${name}.yml`,'utf8'));
    assert.ok(!Object.hasOwn(doc.on,'pull_request'));
    assert.ok(Object.hasOwn(doc.on,'workflow_call'));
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
  for(const scenario of ['valid','wrong_parent','head_changed']) {
    let reads=0; const outputs={};
    const github={rest:{pulls:{get:async()=>({data:scenario==='head_changed' && reads++>0 ? {...pr,head:{sha:'new'}} : pr}),listReviews:'reviews',listFiles:'files'},
      git:{getCommit:async()=>({data:{sha:'merge',parents:[{sha:'base'},{sha:scenario==='wrong_parent'?'other':'head'}]}})}},
      paginate:async api=>api==='reviews'?[approval]:[{filename:'site/templates/base.html'}]};
    const call=execute({github,context,core:{setOutput:(k,v)=>outputs[k]=v},phase:'admit',binding});
    if(scenario==='valid') {await call;assert.equal(outputs.test_sha,'merge');assert.equal(outputs.site_required,'true');}
    else {await assert.rejects(call);assert.equal(outputs.test_sha,undefined);}
  }
});

test('only an explicitly planned site skip can produce successful readiness',async()=>{
  for(const required of ['true','false']) {
    const statuses=[];
    const results=Object.fromEntries(['review','admission','commits','verify','qualification','site'].map(k=>[k,{result:'success',outputs:{site_required:required}}]));
    results.site.result='skipped';
    const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},repos:{getCombinedStatusForRef:async()=>({data:{statuses:[{context:'pr readiness',target_url:'https://github.com/owner/repo/actions/runs/42/attempts/1'}]}}),createCommitStatus:async s=>statuses.push(s)}},paginate:async()=>[approval]};
    const call=execute({github,context,core:{},phase:'finish',binding,results});
    if(required==='false') {await call;assert.ok(statuses.every(s=>s.state==='success'));}
    else await assert.rejects(call);
  }
});

test('metadata-only readiness permits the three build skips after review',async()=>{
  const statuses=[];
  const results={review:{result:'success',outputs:{approved:'true'}},commits:{result:'success'},
    admission:{result:'success',outputs:{metadata_only:'true',site_required:'true'}},
    verify:{result:'skipped'},qualification:{result:'skipped'},site:{result:'skipped'}};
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
  results.qualification.result='failure';
  await assert.rejects(finish());
  results.qualification.result='skipped';
  delete results.admission.outputs.metadata_only;
  await assert.rejects(finish());
});

test('affected native tests fail broad for unknown files, renames and truncated listings',()=>{
  const {native_suite}=require('../tools/ci/pr_validation.cjs');
  for (const [paths,suite] of [
    [['docs/design.md','site/a.html'],'none'],
    [['crates/network/src/lib.rs','docs/design.md'],'network'],
    [['crates/network/src/lib.rs','Cargo.lock'],'workspace'],
    [['unknown'],'workspace'],[['crates/core/src/lib.rs'],'workspace'],
  ]) {
    assert.equal(native_suite(paths.map(filename=>({filename})),paths.length),suite);
  }
  assert.equal(native_suite([{filename:'site/data',previous_filename:'build.rs'}],1),'workspace');
  assert.equal(native_suite([{filename:'site/data'}],2),'workspace');
  const workflow=yaml.load(readFileSync('.github/workflows/pr-validation.yml','utf8'));
  assert.equal(workflow.jobs.qualification.uses,'./.github/workflows/pr-native-tests.yml');
});
