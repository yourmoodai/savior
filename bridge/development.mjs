import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { matches } from './bootstrap.mjs';

const addons = new Map([
  ['darwin-arm64', 'savior.darwin-arm64.node'],
  ['linux-arm64', 'savior.linux-arm64-gnu.node'],
  ['linux-x64', 'savior.linux-x64-gnu.node'],
  ['win32-x64', 'savior.win32-x64-msvc.node'],
]);

export async function development_files(root) {
  const target = process.platform + '-' + process.arch;
  const name = addons.get(target);
  if (!name) throw Error('unsupported_platform');
  const checkout = await realpath(root);
  const native = join(checkout, 'native');
  if (!(await lstat(native)).isDirectory()) throw Error('invalid_development_directory');
  return {checkout, target, addon:join(native, name), receipt:join(native, target + '.build.json')};
}

export async function development_addon(root) {
  const files = await development_files(root);
  const meta = await lstat(files.receipt);
  if (!meta.isFile() || meta.nlink !== 1 || meta.size > 8192) throw Error('invalid_development_receipt'); // 8 KiB
  const receipt = JSON.parse(await readFile(files.receipt, 'utf8'));
  const declaration = await readFile(join(files.checkout, 'crates/node/api-v1.d.ts'));
  if (receipt?.schema !== 1 || receipt.checkout !== files.checkout || receipt.target !== files.target ||
      receipt.api_sha256 !== createHash('sha256').update(declaration).digest('hex') ||
      !Number.isSafeInteger(receipt.bytes) || receipt.bytes <= 0 || !/^[a-f0-9]{64}$/.test(receipt.sha256) ||
      !await matches(files.addon, receipt)) throw Error('invalid_development_receipt');
  return files.addon;
}
