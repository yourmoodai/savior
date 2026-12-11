import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

test('reusable commit validation delegates failure to the PR coordinator', ()=>{
  const require = createRequire(import.meta.url);
  const workflow = require('js-yaml').load(readFileSync(new URL('../.github/workflows/commit-messages.yml',import.meta.url),'utf8'));
  assert.ok(Object.hasOwn(workflow.on,'workflow_call'));
  assert.equal(workflow.jobs['cancel-siblings'],undefined);
  assert.notEqual(workflow.permissions.actions,'write');
});
