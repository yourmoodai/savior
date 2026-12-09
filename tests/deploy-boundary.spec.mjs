import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {classifyChangedFiles, checkDeployLeaks} from '../scripts/ci/check-deploy-boundary.mjs';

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

test('the CLI rejects a rename across the deploy boundary', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'savior-deploy-boundary-'));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', ['-c','user.name=test','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null',...args], {cwd, stdio:'pipe'});
  git('init','-q');
  writeFileSync(join(cwd,'app.tf'),'fixture\n');
  git('add','app.tf');
  git('commit','-qm','original');
  mkdirSync(join(cwd,'deploy'));
  git('mv','app.tf','deploy/main.tf');
  git('commit','-qm','move');
  const cli=fileURLToPath(new URL('../scripts/ci/check-deploy-boundary.mjs',import.meta.url));
  const result=spawnSync(process.execPath,[cli,'HEAD^','HEAD'],{cwd,encoding:'utf8'});
  assert.equal(result.status,1);
  assert.match(result.stderr,/split infrastructure and application changes/);
  mkdirSync(join(cwd,'deploy/staging'));
  writeFileSync(join(cwd,'deploy/staging/main.tf.json'),'{}');
  writeFileSync(join(cwd,'deploy/staging/.terraform.lock.hcl'),'');
  writeFileSync(join(cwd,'deploy/staging/check.tftest.hcl'),'account = "123456789012"');
  mkdirSync(join(cwd,'deploy/modules/child'),{recursive:true});
  writeFileSync(join(cwd,'deploy/modules/child/.tofu-child'),'');
  writeFileSync(join(cwd,'deploy/modules/child/example.tofutest.hcl'),'');
  writeFileSync(join(cwd,'deploy/modules/child/main.tf'),'');
  git('add','deploy');
  git('commit','-qm','nested module');
  writeFileSync(join(cwd,'deploy/staging/check.tftest.hcl'),'');
  const scan=spawnSync(process.execPath,[cli,'--check-leaks'],{cwd,encoding:'utf8'});
  assert.equal(scan.status,1);
  assert.match(scan.stderr,/check\.tftest\.hcl/);
  assert.deepEqual(execFileSync(process.execPath,[cli,'--list-modules'],{cwd,encoding:'utf8'}).split('\0').filter(Boolean).sort(),
    ['deploy','deploy/staging']);
  git('rm','deploy/staging/.terraform.lock.hcl');
  git('commit','-qm','remove provider lock');
  assert.match(spawnSync(process.execPath,[cli,'--list-modules'],{cwd,encoding:'utf8'}).stderr,/declare deploy\/staging/);
  writeFileSync(join(cwd,'deploy/staging/.tofu-root'),'');
  git('add','deploy/staging/.tofu-root');
  git('commit','-qm','declare provider-free root');
  assert.ok(execFileSync(process.execPath,[cli,'--list-modules'],{cwd,encoding:'utf8'}).includes('deploy/staging\0'));
  assert.equal(execFileSync(process.execPath,[cli,'--list-child-tests'],{cwd,encoding:'utf8'}),'deploy/modules/child\0');
});

test('git uses forward slashes and preserves literal filename bytes', () => {
  assert.throws(()=>classifyChangedFiles(['deploy']),/must be a directory/);
  assert.equal(classifyChangedFiles([]).mode, 'none');
  assert.equal(classifyChangedFiles(['deploy\\main.tf', ' deploy/main.tf']).mode, 'app-only');
  assert.equal(classifyChangedFiles(['deploy/file\nname.tf']).mode, 'deploy-only');
});

test('deploy leak check flags committed tfvars and 12-digit account ids', () => {
  assert.deepEqual(checkDeployLeaks(['deploy/main.tf.json','deploy/staging/terraform.tfstate.backup'],
    ()=>'{"account":"123456789012"}'),[
    'possible hardcoded 12-digit aws account id in deploy/main.tf.json',
    'forbidden state or plan file committed: deploy/staging/terraform.tfstate.backup',
  ]);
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
