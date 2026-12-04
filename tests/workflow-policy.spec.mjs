import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {load} from 'js-yaml';
import policy from '../scripts/release/workflow-policy.cjs';

const dependabot = {updates:[{'package-ecosystem':'github-actions',directories:['/','/.github/actions/example']}]};
const pinned = 'actions/example@'+'a'.repeat(40);

test('native qualification builds and install-tests the same hosted platforms', () => {
  const workflow = new URL('../.github/workflows/qualification.yml', import.meta.url);
  const {build, installed} = load(readFileSync(workflow, 'utf8')).jobs;
  assert.deepEqual(build.strategy.matrix, installed.strategy.matrix);
  assert.deepEqual(new Set(build.strategy.matrix.os), new Set([
    'macos-15', 'ubuntu-24.04', 'ubuntu-24.04-arm', 'windows-2022',
  ]));
});

test('native measurement checks out every recipe input before reading it offline', () => {
  const workflow = new URL('../.github/workflows/native-stage.yml', import.meta.url);
  const {steps} = load(readFileSync(workflow, 'utf8')).jobs.measure;
  const checkout = steps.find(step => step.with?.path === 'source');
  const directories = checkout.with['sparse-checkout'].trim().split(/\s+/);
  const recipe = execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
    '-c', 'from native_evidence import RECIPE; print(*RECIPE, sep="\\n")',
  ], {cwd: new URL('../scripts/release/', import.meta.url), encoding: 'utf8'}).trim().split(/\r?\n/);
  for (const path of [...recipe, 'crates/node/api-v1.d.ts']) {
    assert.ok(!path.includes('/') || directories.some(dir => path.startsWith(dir + '/')), path);
  }
  assert.equal(steps.find(step => step.id === 'measure').env.GIT_NO_LAZY_FETCH, '1');
});

function documents(uses=pinned) {
  return {'.github/workflows/ci.yml':{jobs:{check:{steps:[{uses:'./.github/actions/example'}]}}},
    '.github/actions/example/action.yml':{name:'example',description:'fixture',
      runs:{using:'composite',steps:[{uses}]}}};
}
test('pin policy includes dependencies inside composites and update coverage',()=>{
  policy.validate(documents(),dependabot,'1.99.1');
  assert.throws(()=>policy.validate(documents('actions/example@v1'),dependabot,'1.99.1'),/full commit sha/);
  assert.throws(()=>policy.validate(documents(),{updates:[{'package-ecosystem':'github-actions',directory:'/'}]},'1.99.1'),/composite update coverage/);
});
test('local action metadata and paths are validated',()=>{
  const missing = documents(); delete missing['.github/actions/example/action.yml'];
  assert.throws(()=>policy.validate(missing,dependabot,'1.99.1'),/local action missing/);
  const invalid = documents(); invalid['.github/actions/example/action.yml'].runs.steps = [{run:'echo fixture'}];
  assert.throws(()=>policy.validate(invalid,dependabot,'1.99.1'),/invalid composite step/);
});
test('checkout credentials and toolchain selection cannot drift',()=>{
  for (const step of [{uses:'actions/checkout@'+'b'.repeat(40)},
    {uses:'dtolnay/rust-toolchain@'+'c'.repeat(40),with:{toolchain:'stable'}}]) {
    const docs = documents(); docs['.github/actions/example/action.yml'].runs.steps=[step];
    assert.throws(()=>policy.validate(docs,dependabot,'1.99.1'));
  }
});

test('cache access is validated even when the pinned linter predates cache-mode',()=>{
  const docs=documents();
  docs['.github/workflows/ci.yml']['cache-mode']='read';
  policy.validate(docs,dependabot,'1.99.1');
  docs['.github/workflows/ci.yml'].jobs.check['cache-mode']='unrestricted';
  assert.throws(()=>policy.validate(docs,dependabot,'1.99.1'),/invalid cache-mode/);
});

test('workflow and job queues preserve pending reviews under the spending lock',()=>{
  const docs=documents();
  const workflow=docs['.github/workflows/ci.yml'];
  for(const section of [workflow, workflow.jobs.check]) {
    section.concurrency={group:'review',queue:'max'};
    policy.validate(docs,dependabot,'1.99.1');
    section.concurrency['cancel-in-progress']=true;
    assert.throws(()=>policy.validate(docs,dependabot,'1.99.1'),/invalid concurrency queue/);
    section.concurrency.queue='single';
    policy.validate(docs,dependabot,'1.99.1');
    section.concurrency.queue='unknown';
    assert.throws(()=>policy.validate(docs,dependabot,'1.99.1'),/invalid concurrency queue/);
    delete section.concurrency;
  }
});
