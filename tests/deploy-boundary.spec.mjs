import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyChangedFiles,
  checkDeployLeaks,
} from '../scripts/ci/check-deploy-boundary.mjs';

test('deploy-only changes are classified as deploy-only', () => {
  const res = classifyChangedFiles([
    'deploy/main.tf',
    'deploy/variables.tf',
    'deploy/scripts/apply.sh',
  ]);
  assert.equal(res.mode, 'deploy-only');
  assert.equal(res.deployFiles.length, 3);
  assert.equal(res.nonDeployFiles.length, 0);
});

test('application-only changes are classified as app-only', () => {
  const res = classifyChangedFiles([
    'crates/core/src/lib.rs',
    'package.json',
  ]);
  assert.equal(res.mode, 'app-only');
  assert.equal(res.deployFiles.length, 0);
  assert.equal(res.nonDeployFiles.length, 2);
});

test('mixed deploy and application changes are rejected as mixed', () => {
  const res = classifyChangedFiles([
    'deploy/main.tf',
    'crates/core/src/lib.rs',
  ]);
  assert.equal(res.mode, 'mixed');
  assert.deepEqual(res.deployFiles, ['deploy/main.tf']);
  assert.deepEqual(res.nonDeployFiles, ['crates/core/src/lib.rs']);
});

test('windows paths and empty diffs are normalized', () => {
  assert.equal(classifyChangedFiles([]).mode, 'none');
  assert.equal(classifyChangedFiles(['deploy\\main.tf']).mode, 'deploy-only');
});

test('deploy leak check flags committed tfvars and 12-digit account ids', () => {
  assert.deepEqual(
    checkDeployLeaks(
      ['deploy/local.tfvars', 'deploy/terraform.tfvars.example', 'deploy/main.tf'],
      (p) => (p === 'deploy/main.tf' ? 'account = "123456789012"' : 'bucket = "example"'),
    ),
    [
      'forbidden tfvars file committed: deploy/local.tfvars',
      'possible hardcoded 12-digit aws account id in deploy/main.tf',
    ],
  );
  assert.deepEqual(
    checkDeployLeaks(
      ['deploy/terraform.tfvars.example', 'deploy/main.tf'],
      () => 'bucket = var.bucket_name',
    ),
    [],
  );
});
