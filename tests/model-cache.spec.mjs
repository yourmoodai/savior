import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {load} from 'js-yaml';

test('verify bytes on cold, warm, repaired and resumed detector downloads', () => {
  const result = spawnSync('python3', ['tests/test_detector_cache.py'], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
});

test('every hosted detector consumer verifies the producing artifact', async () => {
  for (const path of ['actions/release-build/action', ...['release', 'benchmarks', 'compatibility',
    'development-release', 'verify'].map(name => 'workflows/' + name)]) {
    const yaml = await readFile(new URL('../.github/' + path + '.yml', import.meta.url), 'utf8');
    const document = load(yaml);
    const jobs = document.runs ? [document.runs] : Object.values(document.jobs);
    let readers = 0;
    for (const {steps=[]} of jobs) {
      for (const [index,step] of steps.entries()) {
        if (step.uses!=='./.github/actions/handoff' || step.with.name!=='detector' || step.with.operation!=='get') continue;
        readers++;
        assert.equal(step.with.path,'.cache/models/mudes-en-base');
        assert.match(step.with.digest,/detector_digest|needs\.detector\.outputs\.artifact-digest/);
        assert.equal(step.with['source-attempt'],step.with.digest.replaceAll('digest','attempt'));
        assert.equal(steps[index+1].shell,'bash');
        assert.equal(steps[index+1].run,'python3 bin/ci.py cache verify detector .cache/models/mudes-en-base');
      }
    }
    assert.equal(readers, path.endsWith('/development-release') ? 2 : 1, path);
  }
});
