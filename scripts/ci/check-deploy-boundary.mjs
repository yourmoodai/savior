#!/usr/bin/env node
import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const DEPLOY_PREFIX = 'deploy/';
const AWS_ACCOUNT_ID_RE = /\b\d{12}\b/;

export function normalizePath(filePath) {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function classifyChangedFiles(files) {
  const deployFiles = [];
  const nonDeployFiles = [];

  for (const raw of files) {
    const file = normalizePath(raw.trim());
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
  for (const raw of files) {
    const file = normalizePath(raw.trim());
    if (!file.startsWith(DEPLOY_PREFIX)) continue;

    if (
      (file.endsWith('.tfvars') || file.endsWith('.tfvars.json')) &&
      !file.endsWith('.tfvars.example')
    ) {
      violations.push(`forbidden tfvars file committed: ${file}`);
      continue;
    }

    if (file.endsWith('.tf') || file.endsWith('.tfvars.example')) {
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
  if (args[0] === '--check-leaks') {
    const tracked = execFileSync('git', ['ls-files', DEPLOY_PREFIX], {encoding: 'utf8'})
      .split(/\r?\n/)
      .filter(Boolean);
    const violations = checkDeployLeaks(tracked);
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
    ['diff', '--name-only', `${baseRef}...${headRef}`],
    {encoding: 'utf8'},
  );
  const files = output.split(/\r?\n/).filter(Boolean);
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
