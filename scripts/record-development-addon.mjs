import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { development_files } from '../bridge/development.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = await development_files(root);
const meta = await lstat(files.addon);
if (!meta.isFile() || meta.nlink !== 1 || !meta.size) throw Error('invalid_development_addon');
const declaration = await readFile(join(root, 'crates/node/api-v1.d.ts'));
const generated = await readFile(join(root, 'native/index.d.ts'));
if (!declaration.equals(generated)) throw Error('native_api_contract_mismatch');
const binary = await readFile(files.addon);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const receipt = {schema:1, checkout:files.checkout, target:files.target, api_sha256:digest(declaration),
  bytes:binary.length, sha256:digest(binary)};
const partial = files.receipt + '.' + randomUUID() + '.tmp';
try {
  await writeFile(partial, JSON.stringify(receipt) + '\n', {flag:'wx', mode:0o600});
  await rename(partial, files.receipt);
} finally {
  await rm(partial, {force:true});
}
