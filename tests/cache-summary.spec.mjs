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
  const cache=job=>job.steps.find(step=>step.uses?.startsWith('Swatinem/rust-cache@'));
  assert.equal(workflow['cache-mode'],'read');
  assert.equal(cache(rust).with['save-if'],false);
  assert.equal(writer['cache-mode'],'write');
  assert.equal(Object.hasOwn(writer.on,'workflow_call'),false);
  assert.equal(warm_ubuntu.if,"github.repository == 'yourmoodai/savior' && github.ref == 'refs/heads/main'");
  assert.equal(Object.values(workflow.jobs).every(job=>job['cache-mode']===undefined || job['cache-mode']==='read'),true);
  assert.equal(warm_ubuntu.steps[0].with.revision,'${{ github.sha }}');
  assert.equal(cache(rust).uses,cache(warm_ubuntu).uses);
  assert.deepEqual(rust.steps.find(step=>step.uses?.startsWith('dtolnay/')),warm_ubuntu.steps.find(step=>step.uses?.startsWith('dtolnay/')));
  assert.match(cache(rust).with['shared-key'],/pr-workspace-ubuntu-24\.04/);
  assert.equal(cache(warm_ubuntu).with['shared-key'],'pr-workspace-ubuntu-24.04-${{ runner.arch }}');
  const checks=rust.steps.find(step=>step.run?.includes('savior-review/inspector')).run;
  assert.equal(warm_ubuntu.steps.at(-1).run,checks);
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
    assert.equal(values['Existing cache bytes for this ref and namespace'],'100');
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
