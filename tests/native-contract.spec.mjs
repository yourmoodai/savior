import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('the built Node API matches its reviewed declarations', () => {
  const reviewed = new URL('../crates/node/api-v1.d.ts', import.meta.url);
  const generated = new URL('../native/index.d.ts', import.meta.url);
  assert.equal(readFileSync(generated, 'utf8'), readFileSync(reviewed, 'utf8'));
});
