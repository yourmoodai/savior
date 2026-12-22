import childProcess from 'node:child_process';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import summarize from '../scripts/release/cache-summary.cjs';
import {mkdtempSync, readFileSync, writeFileSync, rmSync} from 'node:fs';
import {load} from 'js-yaml';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('the Ubuntu cache writer builds the same workspace checks as the read-only PR job',()=>{
  const workflow=load(readFileSync('.github/workflows/pr-unit-tests.yml','utf8'));
  const {rust}=workflow.jobs;
  const writer=load(readFileSync('.github/workflows/ubuntu-rust-cache.yml','utf8'));
  const {warm_ubuntu}=writer.jobs;
  assert.equal(workflow['cache-mode'],'none');
  assert.equal(workflow.permissions['id-token'],undefined);
  assert.equal(rust.steps.some(step=>step.uses?.includes('cache') || step.uses?.includes('artifact-store')),false);
  assert.equal(writer['cache-mode'],'none');
  assert.equal(warm_ubuntu.permissions['id-token'],'write');
  assert.equal(warm_ubuntu.if,"github.repository == 'yourmoodai/savior' && github.ref == 'refs/heads/main'");
  const stores=warm_ubuntu.steps.filter(step=>step.uses?.startsWith('yourmoodai/artifact-store-action/'));
  assert.deepEqual(stores.map(step=>step.uses.split('/').at(-1).split('@')[0]),['restore','restore','save','save']);
  assert.equal(stores[0].with.key,stores[2].with.key);
  assert.deepEqual(stores[1].with,stores[3].with);
  const admission=load(readFileSync('.github/workflows/pr-validation.yml','utf8')).jobs.admission;
  assert.equal(stores[3].with.key,admission.steps.find(s=>s.id==='compiler').env.CACHE_KEY);
  assert.equal(stores[3].with.path,'.compiler-cache');
  assert.equal(stores[3].with['role-to-assume'],'${{ env.WRITER_ARN }}');
  assert.equal(rust.permissions?.['id-token'],undefined);
  assert.ok(rust.steps.findIndex(s=>s.env?.CACHE_DOWNLOAD)===0);
  assert.ok(rust.steps.findIndex(s=>s.env?.CACHE_DOWNLOAD)<rust.steps.findIndex(s=>s.with?.revision?.includes('inputs.revision')));
  const workspace=job=>job.steps.filter(step=>step.run?.includes('savior-review/inspector'))
    .map(({name,env,run})=>({name,env,run}));
  const checks=workspace(rust);
  assert.deepEqual(workspace(warm_ubuntu),checks);
  assert.equal(checks.length,3);
  assert.match(checks[0].run,/cargo clippy --timings .*--all-targets .*-- -D warnings$/);
  assert.equal(checks[1].run,checks[2].run+' --no-run --timings');
  assert.match(checks[2].run,/^cargo test --locked --workspace --lib --bins /);
  for (const step of checks)
    assert.deepEqual(step.env,{CARGO_PROFILE_DEV_DEBUG:'0',CARGO_PROFILE_TEST_DEBUG:'0'});
});

test('cache measurements use this job and namespace and preserve unavailable timings',async()=>{
  const saved={...process.env};
  const directory=mkdtempSync(join(tmpdir(),'savior-stage-'));
  process.env.RUNNER_TEMP=directory;
  Object.assign(process.env,{CACHE_JOB:'native (macos-14)',CACHE_GROUP:'native-macos-14-ARM64',CACHE_HIT:'true',GITHUB_RUN_ATTEMPT:'2',GITHUB_REF:'refs/pull/1/merge'});
  let rows;
  const summary={addHeading(){return this;},addTable(value){rows=value;return this;},addRaw(){return this;},async write(){}};
  const github={rest:{actions:{listJobsForWorkflowRunAttempt:'jobs',getActionsCacheList:'caches'}},paginate:async(method,args)=>{
    if(method==='jobs') {
      assert.equal(args.attempt_number,2);
      return [{name:'native (macos-14)',steps:[{name:'restore rust dependencies',started_at:'2026-01-01T00:00:00Z',completed_at:'2026-01-01T00:00:03Z'}]}];
    }
    assert.equal(args.ref,'refs/pull/1/merge');
    return [{key:'v0-rust-native-macos-14-ARM64-hash',size_in_bytes:100},{key:'v0-rust-coreml-macos-15-ARM64-hash',size_in_bytes:999}];
  }};
  try {
    await summarize({github,context:{repo:{owner:'a',repo:'b'},runId:1},core:{summary}});
    const values=Object.fromEntries(rows);
    assert.equal(values['Restore seconds'],'3');
    assert.equal(values['Build seconds'],'unavailable');
    assert.equal(values['Backend'],'S3');
  } finally {
    rmSync(directory,{recursive:true,force:true});
    for(const key of ['RUNNER_TEMP','CACHE_JOB','CACHE_GROUP','CACHE_HIT','GITHUB_RUN_ATTEMPT','GITHUB_REF']) {
      if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];
    }
  }
});

test('composite stages use local measurements when github exposes only the outer action',async()=>{
  const saved={...process.env};
  const directory=mkdtempSync(join(tmpdir(),'savior-stage-'));
  process.env.RUNNER_TEMP=directory;
  process.env.GITHUB_RUN_ATTEMPT='1';
  writeFileSync(join(directory,'savior-stage-times.jsonl'),[
    {stage:'rust_restore',started:10}, {stage:'rust_restore',seconds:3},
    {stage:'native_build',seconds:12,exit_code:0}, {stage:'rust_tests',seconds:5,exit_code:7},
  ].map(JSON.stringify).join('\n')+'\n');
  let rows;
  const summary={addHeading(){return this;},addTable(value){rows=value;return this;},addRaw(){return this;},async write(){}};
  const github={rest:{actions:{listJobsForWorkflowRunAttempt:'jobs',getActionsCacheList:'caches'}},
    paginate:async method=>method==='jobs'?[{name:'build (macos-15) / build',steps:[{name:'Run ./.github/actions/release-build'}]}]:[]};
  try {
    await summarize({github,context:{repo:{owner:'a',repo:'b'},runId:1},core:{summary}});
    const values=Object.fromEntries(rows);
    assert.equal(values['Build seconds'],'12');
    assert.equal(values['Restore seconds'],'3');
    assert.equal(values['rust_tests seconds'],'5');
    assert.equal(values['packaging seconds'],'unavailable');
  } finally {
    rmSync(directory,{recursive:true,force:true});
    for (const key of ['RUNNER_TEMP','GITHUB_RUN_ATTEMPT']) {
      if (saved[key]===undefined) delete process.env[key]; else process.env[key]=saved[key];
    }
  }
});

test('admission signs only the exact object the Go action saves', async t=>{
  // artifact-store-action v2 internal/cache/key.go uses the literal custom
  // prefix and appends .tar.zst. archive.go stores workspace-relative paths.
  const root=mkdtempSync(join(tmpdir(),'compiler-signing-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const writer=load(readFileSync('.github/workflows/ubuntu-rust-cache.yml','utf8'));
  const store=writer.jobs.warm_ubuntu.steps.find(s=>s.id==='compiled').with;
  const prefix=store['key-prefix'].replace('${{ github.repository_id }}','42');
  const key=prefix+'/ccache-v1-abc.tar.zst';
  const url='https://cache.invalid/'+key;
  const calls=[];
  t.mock.method(childProcess,'execFileSync',(command,args,{env})=>{
    calls.push({command,args,role:env.AWS_ROLE_ARN,token:readFileSync(env.AWS_WEB_IDENTITY_TOKEN_FILE,'utf8')});
    return url;
  });
  const original=process.env;
  try {
    process.env={...original,RUNNER_TEMP:root,
      CACHE_BUCKET:'example',CACHE_REGION:'us-east-1',CACHE_KEY:'ccache-v1-abc',
      GITHUB_REPOSITORY_ID:'42',CACHE_ROLE:'arn:aws:iam::123456789012:role/registry'};
    const {default:sign}=await import('../scripts/release/compiler-cache.cjs');
    const outputs=[];
    await sign({getIDToken:async()=>'token',setOutput:(...args)=>outputs.push(args),notice:assert.fail});
    assert.deepEqual(outputs,[['download',url]]);
    const identity={command:'aws',role:'arn:aws:iam::123456789012:role/savior-compiled-reader',token:'token'};
    assert.deepEqual(calls,[
      {...identity,args:['s3api','head-object','--bucket','example','--key',key]},
      {...identity,args:['s3','presign','s3://example/'+key,'--expires-in','900']}
    ]);
  } finally {
    process.env=original;
  }
});
