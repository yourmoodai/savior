import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { installed_runtime_file, prepare_runtime } from './bootstrap.mjs';
import { development_addon } from './development.mjs';
export const root = fileURLToPath(new URL('..', import.meta.url));
const directory = process.env.SAVIOR_RUNTIME_DIR;
const receipt = process.env.SAVIOR_RELEASE_MANIFEST_SHA256;
const from_setup = directory !== undefined || receipt !== undefined;
export const packaged = from_setup || existsSync(join(root,'release.json')) ||
  existsSync(join(root,'runtime-manifest.json'));
export const target = `${process.platform}-${process.arch}`;

export async function runtime_file(name, {setup = false} = {}) {
  if (!packaged) {
    if (name === 'savior.node') return development_addon(root);
    return join(root, 'target/release', name);
  }
  if (setup && !from_setup) return join((await prepare_runtime(root)).runtime_dir, name);
  return installed_runtime_file(root, name, directory, receipt);
}
