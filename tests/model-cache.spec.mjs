import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

test('verify bytes on cold, warm, repaired and resumed detector downloads', () => {
  const result = spawnSync('python3', ['tests/test_detector_cache.py'], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
});

test('every hosted detector consumer verifies the producing artifact', async () => {
  for (const path of ['actions/release-build/action', ...['release', 'benchmarks', 'compatibility',
    'development-release', 'verify'].map(name => 'workflows/' + name)]) {
    const yaml = await readFile(new URL('../.github/' + path + '.yml', import.meta.url), 'utf8');
    const readers = yaml.match(/operation: get\s+name: detector\s+path: \.cache\/models\/mudes-en-base\s+digest: [^\n]+\s+- shell: bash\s+run: python3 bin\/ci\.py cache verify detector \.cache\/models\/mudes-en-base/g);
    assert.equal(readers?.length, path.endsWith('/development-release') ? 2 : 1, path);
  }
});
