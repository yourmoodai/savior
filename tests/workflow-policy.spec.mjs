import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import {load} from 'js-yaml';
import policy from '../scripts/release/workflow-policy.cjs';

const dependabot = {updates:[{'package-ecosystem':'github-actions',directories:['/','/.github/actions/example']}]};
const pinned = 'actions/example@'+'a'.repeat(40);

test('Dependabot notifications use trusted main and serialize all writes for each PR', () => {
  const read = name => load(readFileSync(new URL('../.github/workflows/' + name, import.meta.url), 'utf8'));
  const workflow = read('pr-controller.yml');
  assert.deepEqual(workflow.on.push, {branches:['main']});
  const signal = read('pr-review-signal.yml');
  assert.equal(signal.on.pull_request_target, undefined);
  assert.deepEqual(signal.on.pull_request.types, ['opened','reopened','synchronize','ready_for_review','converted_to_draft','edited','closed']);
  assert.deepEqual(signal.permissions, {});
  assert.deepEqual(Object.keys(signal.jobs.signal.steps[0]), ['run']);
  assert.match(signal['run-name'], /pull_request\.user\.login == 'dependabot\[bot\]' && format\('dependabot pr signal #\{0\}', github\.event\.pull_request\.number\) \|\| 'pull request update'/);
  assert.match(workflow.jobs.enqueue.if, /startsWith\(github\.event\.workflow_run\.display_title, 'dependabot pr signal #'\)/);
  assert.ok(workflow.on.workflow_run.workflows.includes(signal.name));
  assert.deepEqual(signal.on.pull_request_review.types, ['submitted','dismissed','edited']);
  assert.match(workflow.jobs.reconcile.if, /!inputs.notice_pr/);
  assert.match(workflow.jobs.reconcile.if, /!\(github.event.workflow_run.name == 'pr review signal' &&\s+github.event.workflow_run.event == 'pull_request'\)/);
  assert.match(workflow.jobs.enqueue.if, /workflow_run.head_repository.full_name == github.repository/);
  assert.match(workflow.jobs.reconcile.if, /schedule != '43 3 \* \* \*'/);
  assert.match(workflow.jobs.enqueue.if, /schedule == '43 3 \* \* \*'/);
  assert.equal(workflow.on.pull_request_target, undefined);
  assert.match(signal['run-name'], /pull_request\.user\.login == 'dependabot\[bot\]' && format\('dependabot review signal #\{0\}'/);
  assert.match(workflow.jobs.enqueue.if, /startsWith\(github\.event\.workflow_run\.display_title, 'dependabot review signal #'\)/);
  assert.match(workflow.jobs.enqueue.if, /startsWith\(github\.event\.workflow_run\.head_branch, 'dependabot\/'\)/);
  assert.doesNotMatch(workflow.jobs.enqueue.if, /!startsWith\(github\.event\.workflow_run\.display_title/);
  for (const job of [workflow.jobs.enqueue, workflow.jobs.notify]) {
    assert.equal(job.steps[0].with.ref, 'refs/heads/main');
    assert.equal(job.steps[0].with['persist-credentials'], false);
  }
  const job = workflow.jobs.notify;
  assert.equal(job.if, "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.notice_pr != ''");
  assert.equal(job.concurrency.group, 'dependabot-approval-${{ inputs.notice_pr }}');
  assert.deepEqual(job.permissions, {contents:'read', 'pull-requests':'write', issues:'read'});
  assert.equal(job.steps[1].with.retries, 0);
  assert.equal(workflow.jobs.enqueue.permissions.issues, 'read');
});

test('native qualification builds and install-tests the same hosted platforms', () => {
  const workflow = new URL('../.github/workflows/qualification.yml', import.meta.url);
  const {build, installed} = load(readFileSync(workflow, 'utf8')).jobs;
  assert.deepEqual(build.strategy.matrix, installed.strategy.matrix);
  assert.deepEqual(new Set(build.strategy.matrix.os), new Set([
    'macos-15', 'ubuntu-24.04', 'ubuntu-24.04-arm', 'windows-2022',
  ]));
});

test('PR and native JavaScript tests run the send-once fixture with the pinned host', () => {
  const read = path => load(readFileSync(new URL('../.github/' + path, import.meta.url), 'utf8'));
  const native = read('actions/release-build/action.yml').runs.steps;
  const tooling = read('workflows/pr-unit-tests.yml').jobs.tooling.steps;
  for (const steps of [native, tooling]) {
    const install = steps.findIndex(step => step.run?.startsWith('npm ci --prefix tools/host '));
    const fixture = steps.findIndex(step => step.run?.includes('node --test') &&
      (step.run.includes('tests/*.spec.mjs') || step.run.includes('tests/plugin-send-once.spec.mjs')));
    assert.ok(install >= 0 && install < fixture, 'install the pinned host before the send-once test');
    assert.equal(steps[install].if, undefined);
    assert.equal(steps[fixture].env.SAVIOR_CLAUDE_BINARY,
      '${{ github.workspace }}/tools/host/node_modules/@anthropic-ai/claude-code/bin/claude.exe');
  }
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

test('qualification requires the parallel Windows checks before packaging', () => {
  const read = path => load(readFileSync(new URL('../.github/' + path, import.meta.url), 'utf8'));
  const {jobs} = read('workflows/qualification.yml');
  const lint = jobs['windows-lint'];
  assert.equal(lint.needs, 'gate');
  assert.equal(jobs.detector.needs, 'gate');
  assert.deepEqual(jobs.build.needs, ['gate', 'detector']);
  assert.equal(lint.if, jobs.build.if);
  assert.equal(lint['runs-on'], 'windows-2022');
  assert.deepEqual(jobs.package.needs, ['build', 'windows-lint']);
  assert.equal(jobs.package.if, undefined);
  const receiver = lint.steps.findIndex(step => step.run?.endsWith('--test receiver'));
  const clippy = lint.steps.findIndex(step => step.run?.startsWith('cargo clippy '));
  assert.ok(receiver >= 0 && clippy > receiver);
  assert.equal(lint.steps[receiver].if, "needs.gate.outputs.receiver_required != 'false'");
  assert.equal(lint.steps[clippy].if, undefined);

  const stage = read('workflows/native-stage.yml');
  const action = read('actions/release-build/action.yml');
  const inline = action.runs.steps.find(step => step.name === 'native release lint');
  assert.ok(inline.run.endsWith(' ' + lint.steps[clippy].run));
  assert.equal(inline.if, "runner.os != 'Windows' || inputs.parallel_windows_lint != 'true'");
  assert.equal(action.inputs.parallel_windows_lint.default, 'false');
  assert.equal(stage.on.workflow_call.inputs.parallel_windows_lint.default, false);
  const call = stage.jobs.build.steps.find(step => step.uses === './.github/actions/release-build');
  assert.equal(call.with.parallel_windows_lint, '${{ inputs.parallel_windows_lint }}');
  assert.equal(jobs.build.with.parallel_windows_lint, true);
});

function documents(uses=pinned) {
  return {'.github/workflows/ci.yml':{jobs:{check:{steps:[{uses:'./.github/actions/example'}]}}},
    '.github/actions/example/action.yml':{name:'example',description:'fixture',
      runs:{using:'composite',steps:[{uses}]}}};
}
test('review dispatch controls reach the pinned reviewer and Linux linker setup preserves caller flags',()=>{
  const read = path => load(readFileSync(new URL('../.github/'+path,import.meta.url),'utf8'));
  const review=read('workflows/pr-validation.yml').jobs.review;
  const discovery=read('workflows/reviewer-model-discovery.yml').jobs.discover;
  const trust=JSON.parse(readFileSync(new URL('../tools/adversarial_reviewer/iam/trust.json',import.meta.url),'utf8'));
  assert.equal(review.with.review_config_dir,'tools/adversarial_reviewer');
  for (const job of [review,discovery]) {
    assert.equal(job.with.reviewer_ref,job.uses.split('@')[1]);
    assert.equal(job.with.allowed_account_ids,trust.Statement[0].Principal.Federated.split(':')[4]);
  }
  for (const input of ['pr_number','pr_budget_usd','review_model','review_plan','qualify_routing'])
    assert.equal(review.with[input], '${{ inputs.'+input+' }}');
  const steps=read('actions/release-build/action.yml').runs.steps;
  const sources=steps.findIndex(step=>/^yourmoodai\/\.github\/actions\/ensure-apt-sources@[a-f0-9]{40}$/.test(step.uses || ''));
  const linker=steps.findIndex(step=>step.name==='enable mold fast linker');
  assert.ok(sources>=0 && sources<linker);
  assert.equal(steps[sources].if,"runner.os == 'Linux'");
  assert.equal(steps[linker].if,"runner.os == 'Linux'");
  assert.match(steps[linker].run,/command -v clang/);
  assert.doesNotMatch(steps[linker].run,/RUSTFLAGS/);
  assert.match(steps[linker].run,/exec clang "\$@" -fuse-ld=mold/);
});
test('deploy lint authenticates GitHub.com plugin downloads in a dedicated step', () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/deploy-check.yml', import.meta.url), 'utf8'));
  const {steps} = workflow.jobs.opentofu;
  const install = steps.findIndex(step => step.env?.GITHUB_TOKEN_github_com);
  const candidate = steps.findIndex(step => step.with?.ref === '${{ inputs.revision || github.sha }}');
  assert.ok(install > 0 && install < candidate);
  assert.equal(steps[0].with.ref, '${{ github.event.pull_request.base.sha || github.sha }}');
  assert.equal(steps[install]['working-directory'], steps[0].with.path);
  assert.ok(steps.slice(0, install).every(step => step.uses && !step.uses.startsWith('./')));
  assert.match(steps[install].env.GITHUB_TOKEN_github_com, /head\.repo\.full_name == github\.repository/);
  assert.match(steps[install].run, /tflint .*--init/);
  assert.equal(steps[install]['continue-on-error'], true);
  const validation = steps.find(step => step.run?.includes('tofu -chdir="$module" validate'));
  assert.match(validation.run, /tflint --chdir=/);
  assert.equal(validation.env, undefined);
  assert.notEqual(validation['continue-on-error'], true);
});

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


test('every protected release job depends on the shared version gate', () => {
  const {jobs} = load(readFileSync(new URL('../.github/workflows/release.yml',import.meta.url),'utf8'));
  assert.match(jobs.gate.uses, /^yourmoodai\/\.github\/\.github\/workflows\/release\.yml@[a-f0-9]{40}$/);
  assert.equal(jobs.gate.with.suite, 'gate');
  const gated = new Set(['gate']);
  for (let pass = 0; pass < Object.keys(jobs).length; pass++) {
    for (const [name, job] of Object.entries(jobs)) {
      if ([].concat(job.needs || []).some(dep => gated.has(dep))) gated.add(name);
    }
  }
  const protectedJobs = Object.entries(jobs).filter(([,job]) => job.environment === 'release');
  assert.ok(protectedJobs.length);
  for (const [name] of protectedJobs) assert.ok(gated.has(name), name);
});

test('Apple rehearsal signs only a new main dispatch and isolates offline acceptance', () => {
  const source = readFileSync(new URL('../.github/workflows/apple-rehearsal.yml', import.meta.url), 'utf8');
  const {on, permissions, jobs} = load(source);
  assert.deepEqual(Object.keys(on), ['workflow_dispatch']);
  assert.deepEqual(on.workflow_dispatch.inputs.operation.options, ['checks', 'sign-and-submit']);
  assert.doesNotMatch(source, /SAVIOR_REHEARSAL_REVISION/);
  assert.deepEqual(permissions, {contents: 'read', actions: 'read'});
  assert.doesNotMatch(source, /contents: write|publish\.py|SAVIOR_(RELEASE|WINDOWS|AZURE)/);
  assert.equal(jobs.sign.if, jobs.detector.if);
  assert.equal(jobs.detector.if, "github.ref == 'refs/heads/main' && inputs.operation == 'sign-and-submit' && github.run_attempt == 1");
  assert.equal(jobs.detector.with.revision, '${{ github.sha }}');
  assert.equal(jobs.build.needs, 'detector');
  assert.equal(jobs.sign.environment, 'apple-rehearsal');
  assert.equal(jobs.sign.needs, 'build');
  assert.equal(jobs.build.uses, './.github/workflows/native-stage.yml');
  assert.equal(jobs.build.with.revision, '${{ github.sha }}');
  assert.equal(jobs.build.with.target, 'darwin-arm64');
  assert.equal(jobs.verify.needs, 'sign');
  assert.equal(jobs.verify['runs-on'], 'macos-15');
  assert.equal(jobs.verify.environment, undefined);
  const sensitive = Object.values(jobs).flatMap(job => job.steps || [])
    .filter(step => JSON.stringify(step).includes('secrets.'));
  assert.equal(sensitive.length, 1);
  assert.ok(jobs.sign.steps.includes(sensitive[0]));
  assert.deepEqual(Object.keys(sensitive[0].env).filter(key => key.endsWith('_BASE64')).sort(),
    ['SAVIOR_APPLE_API_BASE64', 'SAVIOR_APPLE_P12_BASE64', 'SAVIOR_APPLE_PASSWORD_BASE64']);
});

test('checks precede every online rehearsal and beta tags cannot publish', () => {
  const workflow = name => load(readFileSync('.github/workflows/'+name+'.yml','utf8'));
  for (const [file,entry] of [['apple-rehearsal','detector'],['windows-handoff-rehearsal','windows'],['windows-signing-canary','sign']]) {
    const {on,jobs} = workflow(file);
    assert.equal(on.workflow_dispatch.inputs.operation.default,'checks');
    assert.equal(jobs[entry].needs,'checks');
    assert.match(jobs[entry].if,/inputs.operation == '/);
    if (file.startsWith('windows-')) {
      assert.match(jobs[entry].if, /github\.sha == vars\.SAVIOR_REHEARSAL_REVISION/);
    }
    assert.equal(jobs.checks.uses,'./.github/workflows/beta-checks.yml');
  }
  const beta = workflow('beta-checks');
  assert.equal(beta['cache-mode'],'none');
  assert.deepEqual(beta.on.push.tags,['v*-beta.*']);
  assert.deepEqual(beta.permissions,{contents:'read'});
  assert.deepEqual(beta.on.pull_request.branches,['main']);
  assert.equal(beta.jobs.samples.if, "github.event_name != 'pull_request'");
  assert.doesNotMatch(JSON.stringify(beta.jobs),/secrets\.|environment|id-token|actions\/handoff|upload-artifact|artifact-store-action|publish\.py/);
  assert.ok(workflow('release').on.push.tags.includes('!v*-beta.*'));
});

test('manual evidence producers stay on the authorized main ref', () => {
  for (const [file,job] of [['benchmarks','detector'],['reviewer-cpu-research','benchmark'],
    ['security','audit'],['compatibility','inventory']]) {
    const {jobs}=load(readFileSync('.github/workflows/'+file+'.yml','utf8'));
    assert.match(jobs[job].if,/github\.ref == 'refs\/heads\/main'/,file);
  }
});

test('Windows verification stays within both caller permission grants', () => {
  const jobs = file => load(readFileSync('.github/workflows/'+file+'.yml','utf8')).jobs;
  const verify = jobs('verify-windows-stage').verify;
  for (const caller of ['release','windows-handoff-rehearsal']) {
    const {permissions} = jobs(caller).windows;
    for (const [scope, access] of Object.entries(verify.permissions)) assert.equal(permissions[scope],access);
  }
});

test('downstream retries retain the producing attempt together with each archive digest', () => {
  const workflow = file => load(readFileSync('.github/workflows/'+file+'.yml','utf8'));
  for (const file of ['detector','release','qualification','development-release']) {
    const job=workflow(file).jobs[file==='detector' ? 'detector' : 'package'];
    assert.equal(job.outputs['artifact-attempt'],'${{ github.run_attempt }}');
  }
  for (const file of ['verify','benchmarks','qualification','release','development-release','compatibility']) {
    for (const job of Object.values(workflow(file).jobs)) {
      for (const step of job.steps || []) {
        if (step.uses!=='./.github/actions/handoff' || step.with.operation!=='get') continue;
        const {name,digest,'source-attempt':attempt}=step.with;
        if (!['detector','release','development-release','compatibility-inventory'].includes(name)) continue;
        assert.ok(attempt && digest, file+' '+name);
        if (file!=='compatibility') assert.equal(attempt,digest.replace('digest','attempt'));
      }
      if (job.with?.detector_digest) assert.equal(job.with.detector_attempt,'${{ needs.detector.outputs.artifact-attempt }}');
      if (job.with?.release_digest) assert.equal(job.with.release_attempt,'${{ needs.package.outputs.artifact-attempt }}');
    }
  }
});

test('composite steps cannot move intermediate files back into GitHub storage', () => {
  for (const action of ['actions/cache', 'actions/cache/save', 'actions/download-artifact',
    'actions/upload-artifact', 'Swatinem/rust-cache', 'yourmoodai/.github/actions/verified-input']) {
    const docs = documents();
    docs['.github/actions/example/action.yml'].runs.steps = [{uses:action+'@'+'a'.repeat(40)}];
    assert.throws(() => policy.validate(docs,dependabot,'1.99.1'), /intermediate storage forbidden/);
  }
});

test('release signing and publishing consume the exact measured archives', () => {
  const jobs = file => load(readFileSync('.github/workflows/'+file+'.yml','utf8')).jobs;
  const transfers = job => job.steps.filter(s => s.uses === './.github/actions/handoff').map(s => s.with);
  const native = jobs('native-stage');
  assert.equal(native.build.outputs.artifact_attempt, '${{ github.run_attempt }}');
  assert.equal(transfers(native.measure).find(s => s.operation === 'archive')['source-attempt'],
    '${{ needs.build.outputs.artifact_attempt }}');
  const release = jobs('release');
  for (const name of ['linux-x64','linux-arm64','darwin-arm64']) {
    const input = transfers(release.package).find(s => s.name === name);
    assert.equal(input.operation, 'stage');
    assert.equal(input.digest, '${{ needs.build.outputs.'+name+' }}');
    assert.ok(input.evidence.includes('native-evidence-'+name));
  }
  const windows = transfers(jobs('verify-windows-stage').verify).find(s => s.name === 'win32-x64');
  assert.equal(windows.operation, 'stage');
  assert.equal(windows.digest, '${{ inputs.native_evidence_sha256 }}');
  for (const job of [release.installed,release.publish]) {
    assert.equal(transfers(job).find(s => s.name === 'release').digest, '${{ needs.package.outputs.artifact-digest }}');
  }
});

const workflows = readdirSync('.github/workflows').filter(name => /\.ya?ml$/.test(name))
  .map(name => [name, load(readFileSync('.github/workflows/' + name, 'utf8'))]);
const composites = ['handoff', 'release-build'].map(name =>
  [name, load(readFileSync('.github/actions/' + name + '/action.yml', 'utf8'))]);

test('storage composites use caller environment and never resolve repository variables', () => {
  for (const [name, action] of composites) {
    assert.doesNotMatch(JSON.stringify(action), /\$\{\{[^}]*\bvars\s*[.\[]/, name);
  }
  const transfer = composites.find(([name]) => name === 'handoff')[1].runs.steps.find(step => step.id === 'transfer');
  assert.equal(transfer.env.HANDOFF_BUCKET, '${{ env.ARTIFACT_STORE_BUCKET }}');
  assert.equal(transfer.env.HANDOFF_ROLE, '${{ env.SAVIOR_HANDOFF_ROLE_ARN }}');
  assert.equal(transfer.env.AWS_REGION, '${{ env.ARTIFACT_STORE_REGION }}');
});

test('each workflow supplies the storage settings needed by its local actions', () => {
  for (const [file, workflow] of workflows) {
    for (const job of Object.values(workflow.jobs)) {
      for (const step of job.steps || []) {
        if (!['./.github/actions/handoff', './.github/actions/release-build'].includes(step.uses)) continue;
        const names = ['ARTIFACT_STORE_BUCKET', 'ARTIFACT_STORE_REGION', 'SAVIOR_HANDOFF_ROLE_ARN'];
        if (step.uses === './.github/actions/release-build') names.push('ARTIFACT_STORE_ROLE_ARN');
        const env = {...workflow.env, ...job.env, ...step.env};
        for (const name of names) assert.equal(env[name], '${{ vars.' + name + ' }}', file + ' ' + name);
      }
    }
  }
});

test('cache reads and writes stay under the immutable repository identity', () => {
  for (const [file, doc] of [...workflows, ...composites]) {
    const steps = doc.runs?.steps || Object.values(doc.jobs).flatMap(job => job.steps || []);
    for (const step of steps) {
      if (!step.uses?.startsWith('yourmoodai/artifact-store-action/')) continue;
      assert.equal(step.with.scope, 'custom', file);
      const compiler=step.with.path==='.compiler-cache';
      if (compiler) {
        assert.match(file,/ubuntu-rust-cache\.yml$/);
        assert.match(step.uses,/artifact-store-action\/(restore|save)@/);
        assert.equal(step.with['key-prefix'],'compiled/savior@${{ github.repository_id }}/v1/linux-x64');
        assert.equal(step.with['role-to-assume'],'${{ env.WRITER_ARN }}');
      } else assert.equal(step.with['key-prefix'], 'savior@${{ github.repository_id }}/v1/shared', file);
      const source = doc.runs ? 'env' : 'vars';
      for (const [input, name] of [['bucket', 'ARTIFACT_STORE_BUCKET'], ['aws-region', 'ARTIFACT_STORE_REGION'],
        ['role-to-assume', 'ARTIFACT_STORE_ROLE_ARN']]) {
        if (compiler && input==='role-to-assume') continue;
        assert.equal(step.with[input], '${{ ' + source + '.' + name + ' }}', file + ' ' + input);
      }
    }
  }
});
