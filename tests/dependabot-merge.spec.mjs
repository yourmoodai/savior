import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as yaml from 'js-yaml';

test('dependency updates cannot bypass the common human and bot policy',()=>{
  for (const name of ['dependabot-build','dependabot-merge']) {
    const workflow=yaml.load(readFileSync(`.github/workflows/${name}.yml`,'utf8'));
    assert.equal(workflow.on,'workflow_dispatch');
    assert.deepEqual(workflow.permissions,{});
    assert.deepEqual(Object.keys(workflow.jobs),['retired']);
    assert.equal(workflow.jobs.retired.steps.length,1);
    assert.match(workflow.jobs.retired.steps[0].run,/trusted pr controller/);
  }
});
