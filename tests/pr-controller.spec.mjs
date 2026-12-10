import test from 'node:test';
import assert from 'node:assert/strict';
import reconcile from '../tools/ci/pr_controller.cjs';
import receipt from '../tools/local_review/receipt.cjs';
import interrupt from '../tools/ci/review_interrupt.cjs';

function fixture() {
  const pr = {number:1, state:'open', draft:false, changed_files:1, user:{id:1, login:'maintainer', type:'User'},
    head:{sha:'a'.repeat(40)}, base:{sha:'b'.repeat(40), ref:'main', repo:{full_name:'org/repo'}}};
  const reviews = [], runs = [], statuses = [], dispatches = [], cancelled = [];
  const context = {repo:{owner:'org', repo:'repo'}, payload:{}, serverUrl:'https://github.com'};
  const github = {rest:{pulls:{get:async()=>({data:structuredClone(pr)}), list:'pulls', listReviews:'reviews'},
    repos:{getCollaboratorPermissionLevel:async()=>({data:{role_name:'maintain'}}),
      getCombinedStatusForRef:async()=>({data:{statuses:statuses.slice().reverse()}}),
      createCommitStatus:async row=>statuses.push(row)}, actions:{listWorkflowRuns:'runs',
      getWorkflowRun:async({run_id})=>({data:runs.find(run=>run.id===run_id)}),
      cancelWorkflowRun:async row=>cancelled.push(row.run_id), createWorkflowDispatch:async row=>dispatches.push(row)}},
    paginate:async method=>method==='pulls' ? [pr] : method==='runs' ? runs : reviews};
  return {pr, reviews, runs, statuses, dispatches, cancelled, github, context, core:{notice(){}}};
}

test('maintainer authorization dispatches only the current immutable revision on main', async()=>{
  const f=fixture();
  await reconcile(f);
  assert.deepEqual(f.dispatches, [{owner:'org',repo:'repo',workflow_id:'pr-validation.yml',ref:'main',
    inputs:{pr_number:'1',head_sha:f.pr.head.sha,base_sha:f.pr.base.sha}}]);
});

test('a scheduled reconciliation still visits other PRs after an API failure',async()=>{
  const f=fixture(), read=f.github.paginate, pull=f.github.rest.pulls.get;
  f.github.paginate=async(method,args)=>method==='pulls' ? [{number:2},f.pr] : read(method,args);
  f.github.rest.pulls.get=async args=>{
    if (args.pull_number===2) throw Error('unavailable');
    return pull(args);
  };
  const warnings=[];
  f.core.warning=message=>warnings.push(message);
  await assert.rejects(reconcile(f),/could not reconcile pull requests: 2/);
  assert.ok(warnings.some(message=>message.includes('PR 2')));
  assert.deepEqual(f.dispatches.map(row=>row.inputs.pr_number),['1']);
});

test('a lost handoff dispatches a fresh validation after native checks pass',async()=>{
  const {repo_id}=receipt;
  const f=fixture(), {pr,github,context}=f;
  pr.base.repo.id=repo_id;
  pr.head.repo={id:repo_id};
  const run={id:30,status:'completed',conclusion:'cancelled',run_attempt:1,head_sha:pr.base.sha,
    display_title:`pr validation #1 ${pr.head.sha} ${pr.base.sha}`};
  const url='https://github.com/org/repo/actions/runs/30/attempts/1';
  const name='interrupt hosted-code-review-30-1';
  const checks_url='https://api.github.com/repos/org/repo/check-runs/';
  const proof={app:{slug:'github-actions'},id:4,url:checks_url+'4',details_url:'https://github.com/org/repo/actions/runs/51/job/24',
    name,head_sha:pr.base.sha,started_at:'2026-12-09T00:00:00Z',conclusion:'success'};
  const controller={id:51,repository:{id:repo_id},head_repository:{id:repo_id},event:'workflow_dispatch',
    head_branch:'main',head_sha:pr.base.sha,path:'.github/workflows/pr-controller.yml'};
  const cancelled={id:11,check_run_url:checks_url+'31',name:'review / code review',conclusion:'cancelled',completed_at:'2026-12-09T00:00:10Z'};
  const jobs=[{id:10,name:'review / scope',conclusion:'success'},cancelled,
    {id:12,name:'required_checks',conclusion:'success'}];
  const reviews=[{id:3,user:{type:'Bot',id:360859138},state:'DISMISSED',commit_id:pr.head.sha}];
  github.rest.checks={listForRef:'checks',listAnnotations:'annotations'};
  Object.assign(github.rest.actions,{listJobsForWorkflowRunAttempt:'jobs',getJobForWorkflowRun:async({job_id})=>{
    assert.equal(job_id,24);
    return {data:{name,run_id:controller.id,check_run_url:proof.url,created_at:'2026-12-09T00:00:05Z'}};
  },
    getWorkflowRun:async({run_id})=>({data:run_id===controller.id?controller:run})});
  const annotations=[{path:'.github',annotation_level:'failure',message:'The operation was canceled.'}];
  const proofs=[proof];
  github.paginate=async(key,args)=>{
    if (key==='annotations') assert.equal(args.check_run_id,31);
    return {jobs,reviews,annotations,checks:proofs,runs:[run],pulls:[pr]}[key] || [];
  };
  f.statuses.push({context:'pr readiness',state:'failure',target_url:url});
  const restore=()=>interrupt.lost_handoff({github,context,pr,run});
  const dismissed=reviews[0];
  reviews[0]={...dismissed,state:'APPROVED',body:'<!-- savior-local-review:77:digest -->'};
  f.statuses.push({context:'pr readiness',state:'success',target_url:url,description:'required checks passed with local review 77'});
  const list=github.paginate;
  github.paginate=async(key,args)=>{
    if (key==='annotations') throw Error('recovery evidence unavailable');
    return list(key,args);
  };
  f.core.warning=()=>{};
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.match(f.statuses.at(-1).description,/requires verification/);
  assert.deepEqual(f.dispatches,[]);
  github.paginate=list;
  reviews[0]=dismissed;
  assert.equal(await restore(),false);
  jobs[1]={id:11,name:'review',conclusion:'skipped'};
  assert.equal(await restore(),false);
  jobs.push({name:'admission',conclusion:'success',steps:[{name:'Record verified local review handoff',conclusion:'success'}]});
  assert.equal(await restore(),true);
  const direct_run=github.rest.actions.getWorkflowRun;
  github.rest.actions.getWorkflowRun=async({run_id})=>({data:run_id===run.id ? {...run,run_attempt:2} : controller});
  f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).target_url,url.replace('/attempts/1','/attempts/2'));
  github.rest.actions.getWorkflowRun=direct_run;
  await reconcile(f);
  assert.equal(f.statuses.at(-1).target_url,url.replace('/attempts/1','/attempts/2'));
  f.statuses.push({context:'pr readiness',state:'failure',target_url:url});
  jobs[1]=cancelled;
  annotations.push({...annotations[0],message:'Canceling since a higher priority waiting request for hosted-code-review-30-1 exists'});
  controller.path='.github/workflows/other.yml';
  assert.equal(await restore(),false);
  controller.path='.github/workflows/pr-controller.yml';
  jobs[2].conclusion='failure';
  assert.equal(await restore(),false);
  jobs[2].conclusion='success';
  jobs[1].completed_at='2026-12-09T00:00:01Z';
  assert.equal(await restore(),false);
  jobs[1].completed_at='2026-12-09T00:00:10Z';
  f.context.payload.inputs={pr_number:'1',local_check_id:'99'};
  await reconcile(f);
  assert.deepEqual(f.dispatches,[]);
  f.context.payload.inputs={};
  context.ref='refs/heads/main';
  context.payload.repository={id:repo_id};
  reviews[0]={...dismissed,state:'CHANGES_REQUESTED',body:'<!-- savior-local-review:77:digest -->'};
  github.rest.checks.get=async()=>({data:{id:77,app:{id:receipt.app_id},name:receipt.check_name,
    head_sha:pr.head.sha,status:'completed',conclusion:'failure',output:{text:'verified report'},
    external_id:receipt.maintainer_receipt_id(pr,{id:5,login:'former-maintainer'},'e'.repeat(64))}});
  const read_jobs=github.paginate;
  const original_status=f.statuses.at(-1);
  github.paginate=async(key,args)=>key==='runs' && args.head_sha ? [{...run,run_attempt:2}] : read_jobs(key,args);
  await reconcile(f);
  assert.deepEqual(f.dispatches,[]);
  assert.equal(f.statuses.at(-1).target_url,url.replace('/attempts/1','/attempts/2'));
  f.statuses.push(original_status);
  const pull=github.rest.pulls.get,previous=f.statuses.at(-1);
  let before_dispatch=false;
  github.paginate=async(key,args)=>{
    if (key==='runs' && args.head_sha) before_dispatch=true;
    return read_jobs(key,args);
  };
  github.rest.pulls.get=async args=>{
    if (before_dispatch) {
      before_dispatch=false;
      f.statuses.push({id:44,context:'pr readiness',state:'pending',target_url:url.replace('/30/','/33/')});
    }
    return pull(args);
  };
  await reconcile(f);
  assert.deepEqual(f.dispatches,[]);
  assert.equal(f.statuses.at(-1).id,44);
  github.paginate=read_jobs;
  github.rest.pulls.get=pull;
  f.statuses.push(previous);
  reviews[0]={...dismissed,commit_id:'c'.repeat(40)};
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
  assert.deepEqual(f.dispatches[0].inputs,{pr_number:'1',head_sha:pr.head.sha,base_sha:pr.base.sha});
  assert.equal(f.statuses.at(-1).target_url,url);
  assert.match(f.statuses.at(-1).description,/requesting replacement validation/);
  f.statuses.at(-1).created_at=new Date().toISOString();
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
  pr.draft=true;
  await reconcile(f);
  assert.equal(f.statuses.at(-1).target_url,'https://github.com/org/repo/pull/1');
  pr.draft=false;
  await reconcile(f);
  assert.equal(f.dispatches.length,2);
  assert.equal(f.statuses.at(-1).target_url,url);
});

test('a newer readiness owner takes precedence over a stale run listing',async()=>{
  const f=fixture();
  const run={id:12,run_attempt:1,head_sha:f.pr.base.sha,status:'completed',
    display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`};
  f.runs.push(run);
  const newer={...run,id:15,path:'.github/workflows/pr-validation.yml',event:'workflow_dispatch',head_branch:'main',status:'in_progress'};
  const url='https://github.com/org/repo/actions/runs/15/attempts/1';
  f.github.rest.actions.getWorkflowRun=async({run_id})=>{assert.equal(run_id,15);return {data:newer};};
  f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
  f.reviews.push({id:1,user:{id:2,type:'Bot'},state:'CHANGES_REQUESTED'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).target_url,url);
  f.core.warning=()=>{};
  for (const code of [404,503]) {
    f.github.rest.actions.getWorkflowRun=async()=>{throw Object.assign(Error('owner unavailable'),{status:code});};
    f.statuses.push({context:'pr readiness',state:'success',target_url:url});
    await reconcile(f);
    assert.equal(f.statuses.at(-1).state,'pending');
    assert.equal(f.statuses.at(-1).target_url,url);
    assert.match(f.statuses.at(-1).description,/outstanding request/);
    const count=f.statuses.length;
    await reconcile(f);
    if (code===404) assert.match(f.statuses.at(-1).description,/confirming missing/);
    else assert.equal(f.statuses.length,count);
  }
  f.reviews.length=0;
  f.reviews.push({id:2,user:{id:2,type:'Bot',login:'github-actions[bot]'},state:'APPROVED',commit_id:f.pr.head.sha,
    body:`<!-- savior-assessment:${f.pr.head.sha}:${f.pr.base.sha}:15:1 -->`});
  f.statuses.push({context:'pr readiness',state:'success',target_url:url});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'success');
  f.github.rest.actions.getWorkflowRun=async()=>{throw Object.assign(Error('temporarily missing'),{status:404});};
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'success');
  f.context.payload.inputs={pr_number:'1'};
  await reconcile(f);
  assert.equal(f.dispatches.pop().inputs.head_sha,f.pr.head.sha);
  f.context.payload.inputs={};
  f.statuses.push({context:'pr readiness',state:'success',target_url:url});
  f.reviews[0]={id:2,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:f.pr.head.sha,
    body:'<!-- savior-local-review:77:digest -->'};
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  const ahead=url.replace('attempts/1','attempts/2');
  f.statuses.push({context:'pr readiness',state:'pending',target_url:ahead});
  f.github.rest.actions.getWorkflowRun=async()=>({data:newer});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).target_url,ahead);
  assert.deepEqual(f.dispatches,[]);
  f.context.payload.inputs={pr_number:'1'};
  f.github.rest.actions.getWorkflowRun=async()=>{throw Object.assign(Error('deleted'),{status:404});};
  run.status='in_progress';
  await reconcile(f);
  assert.deepEqual(f.dispatches,[]);
  assert.deepEqual(f.cancelled,[]);
  run.status='completed';
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
  assert.equal(f.statuses.at(-1).target_url,ahead);
});

test('a missing directly queried hosted run permits explicit retry when both listings show completion',async()=>{
  for (const status of [404,410]) {
    const f=fixture(), {pr}=f, head=pr.head.sha, base=pr.base.sha;
    f.runs.push({id:12,run_attempt:1,head_sha:base,status:'completed',conclusion:'success',display_title:`pr validation #1 ${head} ${base}`});
    f.reviews.push({id:7,user:{type:'Bot',login:'github-actions[bot]'},state:'APPROVED',commit_id:head,
      body:`<!-- savior-assessment:${head}:${base}:12:1 -->`});
    f.statuses.push({context:'pr readiness',state:'success',description:'required checks passed',
      target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
    f.github.rest.actions.getWorkflowRun=async()=>{throw Object.assign(Error('deleted'),{status});};
    f.core.warning=()=>{};
    f.context.payload.inputs={pr_number:'1'};
    const dispatch=f.github.rest.actions.createWorkflowDispatch;
    f.github.rest.actions.createWorkflowDispatch=async()=>{throw Error('dispatch rejected');};
    await assert.rejects(reconcile(f),/dispatch rejected/);
    assert.equal(f.statuses.at(-1).state,'error');
    assert.match(f.statuses.at(-1).description,/dispatch failed/);
    f.github.rest.actions.createWorkflowDispatch=dispatch;
    await reconcile(f);
    assert.deepEqual(f.dispatches.map(d=>d.inputs),[{pr_number:'1',head_sha:head,base_sha:base}]);
  }
});

test('a selective hosted rerun publishes its exact verdict using inherited checks',async()=>{
  const f=fixture(), {pr}=f, base=pr.base.sha, head=pr.head.sha;
  pr.base.repo.id=receipt.repo_id;
  pr.head.repo={id:receipt.repo_id};
  const run={id:12,run_attempt:2,head_sha:base,status:'completed',conclusion:'failure',
    display_title:`pr validation #1 ${head} ${base}`,path:'.github/workflows/pr-validation.yml',event:'workflow_dispatch',head_branch:'main'};
  f.runs.push(run);
  f.reviews.push({id:7,user:{type:'Bot',login:'github-actions[bot]'},state:'APPROVED',commit_id:head,
    body:`<!-- savior-assessment:${head}:${base}:12:2 -->`});
  const url='https://github.com/org/repo/actions/runs/12/attempts/';
  f.statuses.push({context:'pr readiness',state:'success',description:'required checks passed',target_url:url+'1'});
  f.github.rest.checks={listForRef:'checks'};
  f.github.rest.actions.listJobsForWorkflowRun='all jobs';
  const job={run_id:12,head_sha:base,conclusion:'success'};
  const verdict={...job,name:'review / code review',run_attempt:2,steps:[{name:'publish verdict',conclusion:'skipped'}]};
  const jobs=[{...job,name:'required_checks',run_attempt:1},verdict,{...job,name:'readiness',run_attempt:2,conclusion:'failure'}];
  const paginate=f.github.paginate;
  f.github.paginate=async(method,args)=>method==='all jobs' ? jobs : method==='checks' ? [] : paginate(method,args);
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  verdict.steps[0].conclusion='success';
  await reconcile(f);
  assert.equal(f.statuses.at(-1).target_url,url+'2');
  assert.equal(f.statuses.at(-1).state,'success');
  assert.deepEqual(f.dispatches,[]);
  f.context.payload.inputs={pr_number:'1'};
  await reconcile(f);
  assert.deepEqual(f.dispatches.map(d=>d.inputs),[{pr_number:'1',head_sha:head,base_sha:base}]);
});

test('a newer listed attempt invalidates hosted success even when the direct endpoint lags',async()=>{
  for (const unavailable of [false,true]) {
    const f=fixture(), {pr}=f, base=pr.base.sha, head=pr.head.sha;
    const run={id:12,run_attempt:2,head_sha:base,status:'completed',conclusion:'failure',
      display_title:`pr validation #1 ${head} ${base}`,path:'.github/workflows/pr-validation.yml',event:'workflow_dispatch',head_branch:'main'};
    f.runs.push(run);
    f.reviews.push({id:7,user:{type:'Bot',login:'github-actions[bot]'},state:'APPROVED',commit_id:head,
      body:`<!-- savior-assessment:${head}:${base}:12:1 -->`});
    f.statuses.push({id:9,context:'pr readiness',state:'success',description:'required checks passed',
      target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
    f.github.rest.actions.getWorkflowRun=async()=>{
      if (unavailable) throw Object.assign(Error('service unavailable'),{status:503});
      return {data:{...run,run_attempt:1,conclusion:'success'}};
    };
    await reconcile(f);
    assert.equal(f.statuses.at(-1).state,'pending');
    assert.ok(f.statuses.slice(1).every(row=>row.state!=='success'));
  }
});

test('a deleted owner on an unchanged head cannot block validation of the new base',async()=>{
  const f=fixture();
  f.reviews.push({id:3,user:{id:2,type:'Bot',login:'github-actions[bot]'},state:'CHANGES_REQUESTED',commit_id:f.pr.head.sha,
    body:`<!-- savior-assessment:${f.pr.head.sha}:${'c'.repeat(40)}:15:1 -->`});
  f.runs.push({id:10,run_attempt:1,status:'completed',head_sha:f.pr.base.sha,
    display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`});
  const url='https://github.com/org/repo/actions/runs/15/attempts/1';
  f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
  f.core.warning=()=>{};
  f.github.rest.actions.getWorkflowRun=async()=>{throw Object.assign(Error('deleted'),{status:404});};
  await reconcile(f);
  const missing=f.statuses.at(-1);
  assert.equal(missing.state,'pending');
  assert.match(missing.description,/confirming missing/);
  missing.created_at=new Date().toISOString();
  await reconcile(f);
  assert.deepEqual(f.dispatches,[]);
  missing.created_at=new Date(Date.now()-121_000).toISOString();
  await reconcile(f);
  f.statuses.at(-1).created_at=new Date().toISOString();
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
  assert.equal(f.dispatches[0].inputs.base_sha,f.pr.base.sha);
  assert.match(f.statuses.at(-1).description,/requesting replacement/);
  f.statuses.at(-1).created_at=new Date(Date.now()-121_000).toISOString();
  await reconcile(f);
  assert.equal(f.dispatches.length,2);
  assert.match(f.statuses.at(-1).description,/retrying replacement/);
  f.statuses.at(-1).created_at=new Date(Date.now()-121_000).toISOString();
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'error');
  await reconcile(f);
  assert.equal(f.dispatches.length,2);
});

test('a new status on the same owner URL survives missing-owner confirmation',async()=>{
  const f=fixture(),url='https://github.com/org/repo/actions/runs/15/attempts/1';
  f.statuses.push({id:3,context:'pr readiness',state:'pending',target_url:url});
  f.core.warning=()=>{};
  f.github.rest.actions.getWorkflowRun=async()=>{
    f.statuses.push({id:4,context:'pr readiness',state:'failure',target_url:url});
    throw Object.assign(Error('deleted'),{status:404});
  };
  await reconcile(f);
  assert.equal(f.statuses.at(-1).id,4);
  assert.deepEqual(f.dispatches,[]);
});

test('a verified current rejection stops automatic replacement before or during dispatch',async t=>{
  const f=fixture(), url='https://github.com/org/repo/actions/runs/15/attempts/1';
  f.reviews.push({id:3,user:{id:360859138,type:'Bot'},state:'CHANGES_REQUESTED',commit_id:f.pr.head.sha});
  f.statuses.push({id:2,context:'pr readiness',state:'pending',target_url:url,
    description:'confirming missing validation owner for '+f.pr.base.sha,created_at:new Date(0).toISOString()});
  f.github.rest.actions.getWorkflowRun=async()=>{throw Object.assign(Error('deleted'),{status:404});};
  f.core.warning=()=>{};
  let verdict={state:'CHANGES_REQUESTED'};
  const current=t.mock.method(receipt,'current_verdict',async()=>verdict);
  await reconcile(f);
  assert.deepEqual(f.dispatches,[]);
  current.mock.mockImplementationOnce(async()=>undefined);
  await reconcile(f);
  assert.deepEqual(f.dispatches,[]);
  verdict=undefined;
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
});

test('a failed missing-owner lookup defers only the affected PR',async()=>{
  const f=fixture(), other=structuredClone(f.pr);
  other.number=2;
  other.head.sha='c'.repeat(40);
  f.statuses.push({id:2,context:'pr readiness',state:'pending',target_url:'https://github.com/org/repo/actions/runs/15/attempts/1',
    description:'confirming missing validation owner for '+f.pr.base.sha,created_at:new Date(0).toISOString()});
  const read=f.github.paginate, statuses=f.github.rest.repos.getCombinedStatusForRef;
  f.github.paginate=async(method,args)=>{
    if (method==='pulls') return [f.pr,other];
    if (method==='runs' && args.head_sha) throw Error('temporary run list failure');
    return read(method,args);
  };
  f.github.rest.pulls.get=async({pull_number})=>({data:pull_number===1 ? f.pr : other});
  f.github.rest.repos.getCombinedStatusForRef=async args=>args.ref===other.head.sha ? {data:{statuses:[]}} : statuses(args);
  f.github.rest.actions.getWorkflowRun=async()=>{throw Object.assign(Error('deleted'),{status:404});};
  const warnings=[];
  f.core.warning=message=>warnings.push(message);
  await reconcile(f);
  assert.ok(warnings.some(message=>message.includes('temporary run list failure')));
  assert.deepEqual(f.dispatches.map(row=>row.inputs.pr_number),['2']);
});

test('contributor waits without dispatch; a stale run is cancelled', async()=>{
  const f=fixture();
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'write'}});
  f.runs.push({id:12, display_title:'pr validation #1 obsolete',status:'in_progress'});
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
  assert.deepEqual(f.cancelled,[12]);
  assert.match(f.statuses.at(-1).description,/awaiting maintainer approval/);
});

test('reconciliation never automatically retries completed failures or duplicates active work', async()=>{
  for (const status of ['in_progress','completed']) {
    const f=fixture();
    f.runs.push({id:12, run_attempt:1, head_sha:f.pr.base.sha, display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status,conclusion:'failure'});
    await reconcile(f);
    assert.equal(f.dispatches.length,0);
    f.context.payload.inputs={pr_number:'1'};
    await reconcile(f);
    assert.equal(f.dispatches.length,status==='completed' ? 1 : 0);
  }
});

test('changed permissions and changed heads cannot authorize a queued dispatch', async()=>{
  for (const scenario of ['permission','head']) {
    const f=fixture(); let reads=0;
    if (scenario==='permission') f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:++reads===1?'maintain':'write'}});
    else f.github.rest.pulls.get=async()=>({data:{...f.pr,head:{sha:++reads===1?f.pr.head.sha:'new'}}});
    await reconcile(f);
    assert.equal(f.dispatches.length,0);
  }
});

test('new change requests invalidate a previously green revision without a spending loop', async()=>{
  const f=fixture();
  f.runs.push({id:12, run_attempt:1, head_sha:f.pr.base.sha, display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status:'completed'});
  f.statuses.push({context:'pr readiness',state:'success',target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
  f.reviews.push({id:1,user:{id:2,login:'github-actions[bot]',type:'Bot'},state:'CHANGES_REQUESTED'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.equal(f.dispatches.length,0);
});

test('a pending bot change request preserves the authorized replacement run until it finishes', async()=>{
  const f=fixture();
  const url='https://github.com/org/repo/actions/runs/12/attempts/2';
  f.runs.push({id:12, run_attempt:2, head_sha:f.pr.base.sha, status:'in_progress',
    display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`});
  f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
  f.reviews.push({id:1,user:{id:2,login:'github-actions[bot]',type:'Bot'},state:'CHANGES_REQUESTED'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).target_url,url);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.deepEqual(f.cancelled,[]);
  assert.deepEqual(f.dispatches,[]);

  f.pr.draft=true;
  await reconcile(f);
  assert.deepEqual(f.cancelled,[12]);
  assert.equal(f.statuses.at(-1).target_url,'https://github.com/org/repo/pull/1');
});

test('the notification payload and its artifacts cannot authorize a PR', async()=>{
  const f=fixture();
  f.context.payload.workflow_run={pull_requests:[{...f.pr,user:{type:'User',login:'fake-admin'}}],conclusion:'success'};
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'write'}});
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
});

test('polling a draft preserves the existing pending status', async()=>{
  const f=fixture();
  f.pr.draft=true;
  await reconcile(f);
  await reconcile(f);
  assert.equal(f.statuses.length,1);
  assert.equal(f.statuses[0].state,'pending');
  assert.deepEqual(f.dispatches,[]);
});

test('dismissing bot approval revokes an already green readiness status',async()=>{
  const f=fixture();
  f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status:'completed'});
  f.statuses.push({context:'pr readiness',state:'success',target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
  f.reviews.push({id:1,user:{id:3,type:'Bot',login:'github-actions[bot]'},commit_id:f.pr.head.sha,state:'DISMISSED'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.match(f.statuses.at(-1).description,/bot approval/);
  assert.equal(f.dispatches.length,0);
});

test('only the bot assessment bound to the completed run preserves green readiness',async()=>{
  for (const body of ['waived', '<!-- savior-assessment:'+ 'a'.repeat(40)+':'+ 'b'.repeat(40)+':12:1 -->']) {
    const f=fixture();
    f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status:'completed'});
    f.statuses.push({context:'pr readiness',state:'success',target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
    f.reviews.push({id:1,user:{id:3,type:'Bot',login:'github-actions[bot]'},commit_id:f.pr.head.sha,state:'APPROVED',body});
    await reconcile(f);
    assert.equal(f.statuses.at(-1).state,body==='waived'?'pending':'success');
  }
});

test('unavailable permission evidence revokes green readiness and spends nothing',async()=>{
  const f=fixture();
  f.statuses.push({context:'pr readiness',state:'success'});
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>{throw Error('unavailable');};
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.match(f.statuses.at(-1).description,/unable to verify/);
  assert.equal(f.dispatches.length,0);
});

test('a fresh human approval resumes the same contributor revision without a command',async()=>{
  const f=fixture();
  f.pr.user={id:1,login:'contributor',type:'User'};
  f.github.rest.repos.getCollaboratorPermissionLevel=async({username})=>({data:{role_name:username==='reviewer'?'maintain':'read'}});
  f.github.rest.repos.getContent=async()=>({data:{type:'file',encoding:'base64',content:Buffer.from('* @reviewer').toString('base64')}});
  f.github.rest.pulls.listFiles='files';
  const paginate=f.github.paginate;
  f.github.paginate=async method=>method==='files'?[{filename:'README.md'}]:paginate(method);
  f.runs.push({id:12,created_at:'2026-12-03T10:00:00Z',run_attempt:1,head_sha:f.pr.base.sha,
    display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status:'completed',conclusion:'failure'});
  f.reviews.push({id:1,commit_id:f.pr.head.sha,state:'APPROVED',submitted_at:'2026-12-03T10:01:00Z',user:{id:2,type:'User',login:'reviewer'}});
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
  f.runs.push({...f.runs[0],id:13,created_at:'2026-12-03T10:02:00Z'});
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
});

test('an admitted local bot assessment is preserved without cancelling its run',async()=>{
  const f=fixture();
  f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha} local 77`,status:'completed',conclusion:'success'});
  f.statuses.push({context:'pr readiness',state:'success',target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
  f.reviews.push({id:1,user:{id:360859138,type:'Bot',login:'local-review[bot]'},commit_id:f.pr.head.sha,state:'APPROVED',body:'<!-- savior-local-review:77:digest -->'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'success');
  assert.deepEqual(f.cancelled,[]);
  assert.deepEqual(f.dispatches,[]);
});

test('a budget stop resumes once for the approved receipt while run listing catches up', async t=>{
  const f=fixture();
  const {default:receipt}=await import('../tools/local_review/receipt.cjs');
  const title=`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`;
  const url='https://github.com/org/repo/actions/runs/12/attempts/1';
  f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,display_title:title,status:'completed',conclusion:'success'});
  f.statuses.push({context:'pr readiness',description:'local review required',state:'pending',target_url:url});
  const review={id:15,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:f.pr.head.sha,
    body:'<!-- savior-local-review:77:digest -->'};
  f.github.rest.checks={listForRef:'checks'};
  const read=f.github.paginate;
  f.github.paginate=async method=>method==='checks'?[]:read(method);
  f.context.payload.inputs={pr_number:'1',local_check_id:'77'};
  f.core.warning=()=>{};
  t.mock.method(receipt,'validate_receipt',async()=>{throw Error('stale budget stop')});
  f.reviews.push(review);
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
  receipt.validate_receipt.mock.mockImplementation(async()=>review.body);
  for (const [state,head] of [['DISMISSED',f.pr.head.sha],['APPROVED','old head']]) {
    Object.assign(review,{state,commit_id:head});
    await reconcile(f);
    assert.equal(f.dispatches.length,0);
  }
  Object.assign(review,{state:'APPROVED',commit_id:f.pr.head.sha});
  // The hosted review produced its budget artifact before the parallel unit job failed.
  f.runs[0].conclusion='failure';
  f.statuses.push({context:'pr readiness',state:'failure',description:'required checks failed: unit tests',target_url:url});
  f.context.payload.inputs={};
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
  f.context.payload.inputs={pr_number:'1',local_check_id:'77'};
  await reconcile(f);
  await reconcile(f);
  f.context.payload.inputs={};
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
  assert.equal(f.dispatches[0].inputs.local_check_id,'77');
});

test('budget stop polling resumes from a valid receipt if job details are unavailable',async t=>{
  const f=fixture(), {pr}=f, url='https://github.com/org/repo/actions/runs/12/attempts/1';
  pr.base.repo.id=receipt.repo_id;
  pr.head.repo={id:receipt.repo_id};
  f.runs.push({id:12,run_attempt:1,head_sha:pr.base.sha,status:'completed',conclusion:'success',
    display_title:`pr validation #1 ${pr.head.sha} ${pr.base.sha}`});
  f.statuses.push({context:'pr readiness',state:'pending',description:'local review required',target_url:url});
  const body='<!-- savior-local-review:77:digest -->';
  f.reviews.push({id:15,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:pr.head.sha,body});
  t.mock.method(receipt,'validate_receipt',async()=>body);
  f.github.rest.checks={listForRef:'checks'};
  f.github.rest.actions.listJobsForWorkflowRunAttempt='jobs';
  const list=f.github.paginate;
  f.github.paginate=async(method,args)=>{
    if (method==='jobs') throw Error('unavailable');
    return method==='checks' ? [] : list(method,args);
  };
  f.core.warning=()=>{};
  await reconcile(f);
  assert.deepEqual(f.dispatches.map(d=>d.inputs.local_check_id),['77']);
});

test('an explicit local retry revalidates the receipt after a failed attempt',async t=>{
  const f=fixture();
  const {default:receipt}=await import('../tools/local_review/receipt.cjs');
  const url='https://github.com/org/repo/actions/runs/13/attempts/1';
  f.runs.push({id:13,run_attempt:1,head_sha:f.pr.base.sha,status:'completed',conclusion:'failure',
    display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha} local 77`});
  f.statuses.push({context:'pr readiness',state:'failure',target_url:url});
  const review={id:20,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:f.pr.head.sha,
    body:'<!-- savior-local-review:77:digest -->'};
  f.reviews.push(review);
  f.github.rest.checks={listForRef:'checks'};
  const read=f.github.paginate;
  f.github.paginate=async method=>method==='checks'?[]:read(method);
  const validate=t.mock.method(receipt,'validate_receipt',async()=>review.body);
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
  f.context.payload.inputs={pr_number:'1',local_check_id:'77'};
  await reconcile(f);
  await reconcile(f);
  assert.equal(validate.mock.callCount(),1);
  assert.deepEqual(f.dispatches.map(d=>d.inputs.local_check_id),['77']);
});

test('a local verdict arriving before, during or after tests uses the same validation attempt',async()=>{
  const {default:receipt}=await import('../tools/local_review/receipt.cjs');
  for (const state of ['before','in_progress','completed']) {
    const f=fixture();
    const repo={id:receipt.repo_id,full_name:'org/repo'};
    f.pr.base.repo=repo;
    f.pr.head.repo=repo;
    f.context.payload={repository:repo,inputs:{pr_number:'1',local_check_id:'77'}};
    f.context.ref='refs/heads/main';
    f.core.warning=assert.fail;
    const user={id:73,login:'operator',type:'User'};
    f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{user,role_name:'maintain'}});
    const check={id:77,app:{id:receipt.app_id},name:receipt.check_name,head_sha:f.pr.head.sha,status:'completed',
      conclusion:'success',output:{text:'complete report'},external_id:receipt.maintainer_receipt_id(f.pr,user,'e'.repeat(64))};
    f.github.rest.checks={get:async()=>({data:check}),listForRef:'checks'};
    f.reviews.push({id:3,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:f.pr.head.sha,body:receipt.marker(check)});
    const gate={name:'required_checks',conclusion:null};
    f.github.rest.actions.listJobsForWorkflowRunAttempt='jobs';
    const read=f.github.paginate;
    f.github.paginate=async method=>method==='jobs' ? [gate] : method==='checks' ? [check] : read(method);
    if (state==='before') {
      f.runs.push({id:14,run_attempt:1,status:'completed',head_sha:f.pr.base.sha,
        display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha} local 77`});
      f.statuses.push({id:1,context:'pr readiness',state:'pending',target_url:'https://github.com/org/repo/actions/runs/15/attempts/1'});
      f.github.rest.actions.getWorkflowRun=async()=>{throw Object.assign(Error('deleted'),{status:404});};
      f.core.warning=()=>{};
      const owner_url=f.statuses.at(-1).target_url;
      const dispatch=f.github.rest.actions.createWorkflowDispatch;
      f.github.rest.actions.createWorkflowDispatch=async()=>{throw Error('temporary dispatch failure');};
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'error');
      assert.equal(f.statuses.at(-1).target_url,owner_url);
      const failed=f.statuses.at(-1);
      assert.ok(failed.description.includes(f.pr.base.sha));
      f.github.rest.actions.createWorkflowDispatch=dispatch;
      await reconcile(f);
      await reconcile(f);
      assert.equal(f.statuses.at(-1).target_url,owner_url);
      assert.deepEqual(f.dispatches.map(d=>d.inputs.local_check_id),['77']);
      f.context.payload.inputs={};
      f.statuses.push(failed);
      await reconcile(f);
      assert.equal(f.statuses.at(-1),failed);
      f.pr.base.sha='c'.repeat(40);
      await reconcile(f);
      assert.equal(f.statuses.at(-1).description,'confirming missing validation owner for '+f.pr.base.sha);
      continue;
    }
    let url='https://github.com/org/repo/actions/runs/12/attempts/1';
    f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,status:state,
      path:'.github/workflows/pr-validation.yml',event:'workflow_dispatch',head_branch:'main',
      display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`});
    f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
    for (const conclusion of [null,'failure','skipped','cancelled','success']) {
      gate.conclusion=conclusion;
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,conclusion==='success'?'success':'pending');
    }
    if (state==='completed') {
      f.runs[0].display_title+=' local 77';
      f.runs[0].conclusion='success';
      f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'success');
      assert.match(f.statuses.at(-1).description,/local review 77/);
      const run=f.runs[0], list=f.github.paginate;
      run.run_attempt=2;
      const rerun_url=url.replace('/attempts/1','/attempts/2');
      const job={run_id:run.id,head_sha:run.head_sha,run_attempt:1};
      run.conclusion='failure';
      const history=[{...job,...gate},{...job,name:'readiness',conclusion:'failure',run_attempt:2},
        {...job,...gate,run_id:15,run_attempt:3,conclusion:'failure'}];
      f.github.rest.actions.listJobsForWorkflowRun='all jobs';
      f.github.paginate=async(method,args)=>{
        if (method!=='all jobs') return list(method,args);
        assert.equal(args.run_id,run.id);
        assert.equal(args.filter,'all');
        return history;
      };
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'success');
      assert.equal(f.statuses.at(-1).target_url,rerun_url);
      check.id=78;
      f.reviews[0].body=receipt.marker(check);
      f.context.payload.inputs={pr_number:'1',local_check_id:'78'};
      await reconcile(f);
      assert.match(f.statuses.at(-1).description,/passed with local review 78$/);
      const writes=f.statuses.length;
      f.context.payload.inputs={pr_number:'1',local_check_id:'77'};
      await reconcile(f);
      assert.equal(f.statuses.length,writes);
      f.context.payload.inputs={};
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'success');
      assert.deepEqual(f.dispatches,[]);
      check.id=77;
      f.reviews[0].body=receipt.marker(check);
      run.conclusion='success';
      for (const name of ['preflight / preflight','unit_tests / tooling','future prerequisite']) {
        history.push({...job,name,run_attempt:2,conclusion:'failure'});
        await reconcile(f);
        assert.equal(f.statuses.at(-1).state,'pending');
        history.pop();
        await reconcile(f);
        assert.equal(f.statuses.at(-1).state,'success');
      }
      history.push({...job,...gate,run_attempt:2,conclusion:'failure'});
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'pending');
      history.push({...job,...gate,run_attempt:3,conclusion:'failure'});
      f.core.warning=()=>{};
      await reconcile(f);
      assert.equal(f.statuses.at(-1).target_url,url.replace('/attempts/1','/attempts/3'));
      assert.equal(f.statuses.at(-1).state,'pending');
      run.run_attempt=1;
      f.github.paginate=list;
      f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'success');
      const direct=f.github.rest.actions.getWorkflowRun;
      f.github.rest.actions.getWorkflowRun=async()=>({data:{...run,run_attempt:2,conclusion:'failure'}});
      f.core.warning=()=>{};
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'failure');
      assert.equal(f.statuses.at(-1).target_url,rerun_url);
      f.github.rest.actions.getWorkflowRun=direct;
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'failure');
      assert.equal(f.statuses.at(-1).target_url,rerun_url);
      f.runs[0]={...run,id:13};
      url=url.replace('/12/','/13/');
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'success');
    }
    f.context.payload.inputs={};
    const count=f.statuses.length;
    await reconcile(f);
    assert.equal(f.statuses.length,count);
    assert.deepEqual(f.dispatches,[]);
    assert.deepEqual(f.cancelled,[]);
    if (state==='completed') {
      const paginate=f.github.paginate;
      f.github.paginate=async(method,args)=>{
        if (method==='jobs') throw Error('native gate unavailable');
        return paginate(method,args);
      };
      f.core.warning=()=>{};
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'pending');
      assert.match(f.statuses.at(-1).description,/requires verification/);
      f.github.paginate=paginate;
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'success');
      const other=structuredClone(f.pr);
      other.number=2;
      other.head.sha='c'.repeat(40);
      const rest=f.github.rest, pull=rest.pulls.get, combined=rest.repos.getCombinedStatusForRef;
      rest.pulls.get=async args=>args.pull_number===2 ? {data:other} : pull(args);
      rest.repos.getCombinedStatusForRef=async args=>args.ref===other.head.sha ? {data:{statuses:[]}} : combined(args);
      f.github.paginate=async(method,args)=>{
        if (method==='pulls') return [other,f.pr];
        if (method==='reviews' && args.pull_number===2) return [];
        return paginate(method,args);
      };
      const valid=check.conclusion;
      check.conclusion='cancelled';
      await reconcile(f);
      assert.deepEqual(f.dispatches.map(row=>row.inputs.pr_number),['2']);
      assert.equal(f.statuses.at(-1).state,'pending');
      f.dispatches.length=0;
      f.github.paginate=paginate;
      check.conclusion=valid;
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'success');
      f.context.payload.inputs={pr_number:'1'};
      await reconcile(f);
      assert.equal(f.dispatches.length,1);
      f.runs[0].display_title=f.runs[0].display_title.replace(' local 77','');
      f.reviews.push({id:7,user:{type:'Bot',login:'github-actions[bot]'},state:'APPROVED',commit_id:f.pr.head.sha,
        body:`<!-- savior-assessment:${f.pr.head.sha}:${f.pr.base.sha}:${f.runs[0].id}:1 -->`});
      f.statuses.push({context:'pr readiness',state:'success',description:'required checks passed',target_url:url});
      const get_run=f.github.rest.actions.getWorkflowRun;
      f.github.rest.actions.getWorkflowRun=async()=>({data:{...f.runs[0],run_attempt:2,
        path:'.github/workflows/pr-validation.yml',event:'workflow_dispatch',head_branch:'main'}});
      f.context.payload.inputs={};
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'pending');
      f.reviews.shift();
      f.statuses.push({context:'pr readiness',state:'success',description:'required checks passed',target_url:url});
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'pending');
      f.reviews.unshift({id:3,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:f.pr.head.sha,body:receipt.marker(check)});
      f.github.rest.actions.getWorkflowRun=get_run;
      check.conclusion='cancelled';
      f.reviews.at(-1).state='DISMISSED';
      f.statuses.push({context:'pr readiness',state:'success',description:'required checks passed',target_url:url});
      f.context.payload.inputs={};
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'pending');
      assert.deepEqual(f.dispatches.map(row=>row.inputs.local_check_id),[undefined]);
      f.context.payload.inputs={pr_number:'1'};
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,'pending');
      assert.deepEqual(f.dispatches.map(row=>row.inputs.local_check_id),[undefined,undefined]);
      f.context.payload.inputs={};
      Object.assign(f.runs[0],{created_at:'2026-12-02T00:00:00Z',conclusion:'failure'});
      f.reviews.push({id:10,user:{id:101,type:'User',login:'another-maintainer'},state:'APPROVED',
        submitted_at:'2026-12-03T00:00:00Z',commit_id:f.pr.head.sha});
      const before_failure=f.github.paginate;
      f.github.paginate=async(method,args)=>{
        if (method==='jobs') throw Error('handoff evidence unavailable');
        return before_failure(method,args);
      };
      await reconcile(f);
      assert.deepEqual(f.dispatches.map(row=>row.inputs.local_check_id),[undefined,undefined,undefined]);
      f.github.paginate=before_failure;
    }
    f.reviews[0].state='DISMISSED';
    await reconcile(f);
    assert.equal(f.statuses.at(-1).state,'pending');
  }
});
