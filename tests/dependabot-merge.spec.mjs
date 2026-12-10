import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {load} from 'js-yaml';

test('dependency PRs share the main preflight and controller path', () => {
  const workflow = name => load(readFileSync(`.github/workflows/${name}.yml`, 'utf8'));
  const preflight = workflow('pr-preflight');
  assert.deepEqual(preflight.on.pull_request.branches, ['main']);
  assert.ok(preflight.on.pull_request.types.includes('synchronize'));
  assert.doesNotMatch(preflight.jobs.preflight.if, /actor|dependabot/);
  const controller = workflow('pr-controller');
  assert.ok(controller.on.workflow_run.workflows.includes(preflight.name));
  assert.equal(controller.on.workflow_dispatch.inputs.pr_number.type, 'string');
  for (const name of ['dependabot-build', 'dependabot-merge']) {
    assert.equal(existsSync(`.github/workflows/${name}.yml`), false);
  }
});
