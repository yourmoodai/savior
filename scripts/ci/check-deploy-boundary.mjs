#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import {posix} from 'node:path';
import {pathToFileURL} from 'node:url';

const DEPLOY_PREFIX = 'deploy/';
const git_options = {encoding:'utf8',maxBuffer:64*1024*1024}; // 64 MiB, matching trusted admission.
const AWS_ACCOUNT_ID_RE = /\b\d{12}\b/;

export function classifyChangedFiles(files) {
  const deployFiles = [];
  const nonDeployFiles = [];

  for (const file of files) {
    if (!file) continue;
    if (file === 'deploy' || file.startsWith(DEPLOY_PREFIX)) {
      deployFiles.push(file);
    } else {
      nonDeployFiles.push(file);
    }
  }

  let mode = 'none';
  if (deployFiles.length > 0 && nonDeployFiles.length > 0) {
    mode = 'mixed';
  } else if (deployFiles.length > 0) {
    mode = 'deploy-only';
  } else if (nonDeployFiles.length > 0) {
    mode = 'app-only';
  }

  return {mode, deployFiles, nonDeployFiles};
}

export function checkDeployLeaks(files, readText = (p) => readFileSync(p, 'utf8')) {
  const violations = [];
  for (const file of files) {
    if (!file.startsWith(DEPLOY_PREFIX)) continue;

    if (
      (file.endsWith('.tfvars') || file.endsWith('.tfvars.json')) &&
      !file.endsWith('.tfvars.example')
    ) {
      violations.push(`forbidden tfvars file committed: ${file}`);
      continue;
    }

    if (/(?:^|\/)(?:[^/]*\.tfstate(?:\..*)?|tfplan(?:\..*)?)$/.test(file)) {
      violations.push(`forbidden state or plan file committed: ${file}`);
      continue;
    }
    if (/\.(?:hcl|tf(?:\.json)?|tofu(?:\.json)?|(?:tftest|tofutest|tfmock|tofumock)\.json|tfvars\.example)$/.test(file)) {
      const text = readText(file);
      if (AWS_ACCOUNT_ID_RE.test(text)) {
        violations.push(`possible hardcoded 12-digit aws account id in ${file}`);
      }
    }
  }
  return violations;
}

function writeGitHubOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  appendFileSync(outputPath, `${name}=${value}\n`, 'utf8');
}

function main() {
  const args = process.argv.slice(2);
  if (['--check-leaks','--list-modules','--list-children','--list-child-tests'].includes(args[0])) {
    const root_entry=execFileSync('git',['ls-tree','-z','HEAD','--','deploy'],git_options);
    if (root_entry && !root_entry.startsWith('040000 tree ')) throw Error('deploy must be a directory');
    // Git paths are byte strings. Latin-1 round-trips them through path splitting.
    const entries = execFileSync('git', ['ls-tree', '-rz', 'HEAD', '--', DEPLOY_PREFIX], {...git_options,encoding:'latin1'}).split('\0').filter(Boolean);
    const blobs = new Map();
    const tracked = entries.map(entry=>{
      const tab=entry.indexOf('\t');
      const path=entry.slice(tab+1);
      if (path.split('/').includes('.terraform')) throw Error('tracked OpenTofu cache: '+path);
      if (!/^100(?:644|755) blob /.test(entry)) throw Error('deployment files must be regular files: '+path);
      blobs.set(path,entry.slice(0,tab).split(' ')[2]);
      return path;
    });
    if (args[0] !== '--check-leaks') {
      const configurations=new Set(tracked.filter(file=>/\.(?:tf|tofu)(?:\.json)?$|\/\.(?:terraform\.lock\.hcl|tofu-(?:root|child))$/.test(file)).map(posix.dirname));
      const test_dirs=new Set(tracked.filter(file=>/\.(?:tftest|tofutest)\.(?:hcl|json)$/.test(file)).map(file=>{
        const dir=posix.dirname(file);
        return posix.basename(dir)==='tests' && !configurations.has(dir) ? posix.dirname(dir) : dir;
      }));
      const directories = new Set([...test_dirs,...configurations]);
      for (const directory of directories) {
        const root=directory==='deploy' || blobs.has(directory+'/.terraform.lock.hcl') || blobs.has(directory+'/.tofu-root');
        const child=blobs.has(directory+'/.tofu-child');
        if (root===child) throw Error('declare '+directory+' as one deployment root (.tofu-root or provider lock) or child module (.tofu-child)');
        if (args[0]==='--list-modules' ? root : child && (args[0]==='--list-children' || test_dirs.has(directory)))
          process.stdout.write(Buffer.from(directory+'\0','latin1'));
      }
      return;
    }
    const violations = checkDeployLeaks(tracked,file=>execFileSync('git', ['cat-file','blob',blobs.get(file)], git_options));
    if (violations.length > 0) {
      for (const violation of violations) {
        console.error(`error: ${violation}`);
      }
      process.exit(1);
    }
    console.log(`deploy leak check passed (${tracked.length} tracked files)`);
    return;
  }

  let baseRef = args[0] || process.env.BASE_REF || 'HEAD^';
  let headRef = args[1] || process.env.HEAD_REF || 'HEAD';

  const output = execFileSync(
    'git',
    ['diff', '--no-renames', '--name-only', '-z', `${baseRef}...${headRef}`, '--'],
    git_options,
  );
  const files = output.split('\0').filter(Boolean);
  const result = classifyChangedFiles(files);

  if (result.mode === 'mixed') {
    console.error(
      'error: pull requests cannot modify deploy/ infrastructure and savior application code in the same pr.',
    );
    console.error(`deploy files (${result.deployFiles.length}): ${result.deployFiles.join(', ')}`);
    console.error(
      `non-deploy files (${result.nonDeployFiles.length}): ${result.nonDeployFiles.slice(0, 10).join(', ')}`,
    );
    console.error('split infrastructure and application changes into separate pull requests.');
    process.exit(1);
  }

  writeGitHubOutput('deploy_only', result.mode === 'deploy-only' ? 'true' : 'false');
  writeGitHubOutput('boundary_mode', result.mode);
  console.log(`deploy boundary check passed (mode=${result.mode})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
