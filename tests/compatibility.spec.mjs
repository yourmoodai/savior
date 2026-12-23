import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ClientCompatibility, select_adapter} from '../hooks/compatibility.ts';
import {catalog} from '../hooks/compatibility-catalog.js';

test('adapter selection is exact and follows the qualified native client pin', () => {
  const version=JSON.parse(readFileSync(new URL('../tools/host/package.json',import.meta.url))).dependencies['@anthropic-ai/claude-code'];
  const lock = JSON.parse(readFileSync(new URL('../tools/host/package-lock.json', import.meta.url)));
  assert.equal(lock.packages['node_modules/@anthropic-ai/claude-code'].version, version);
  assert.ok(select_adapter(version), `Claude ${version} requires an exact adapter in hooks/compatibility-catalog.js and a verified type snapshot`);
  for (const [client, predecessor] of [['2.1.357', '2.1.353'], ['2.1.353', '2.1.348'], ['2.1.348', '2.1.337']]) {
    const adapter = select_adapter(client);
    assert.equal(adapter?.id, 'composer_' + client.replaceAll('.', '_'));
    assert.equal(adapter.send_once, 'unqualified');
    assert.notEqual(adapter.types_sha256, select_adapter(predecessor).types_sha256);
    assert.notEqual(adapter.typecheck, select_adapter(predecessor).typecheck);
  }
  assert.equal(select_adapter('2.1.337')?.id, 'composer_2_1_337');
  const current = select_adapter('2.1.334');
  const previous = select_adapter('2.1.330');
  assert.equal(current?.id, 'composer_2_1_334');
  assert.equal(previous?.id, 'composer_2_1_322');
  assert.notEqual(current.types_sha256, previous.types_sha256);
  assert.notEqual(current.typecheck, previous.typecheck);
  for (const candidate of ['2.1.321','2.1.323','2.1.352','2.1.354','3.0.0','2.1.322-dev','2.1.322 (Claude Code)',undefined]) {
    assert.equal(select_adapter(candidate),null);
  }
});

test('separate API entries select independently and ambiguous mappings refuse', () => {
  const current = catalog.adapters[0];
  const future = {...current,id:'synthetic_next_api',client_versions:['3.0.0'],entry:'hooks/synthetic-next.ts'};
  assert.equal(select_adapter('3.0.0',[current,future]).id,'synthetic_next_api');
  assert.equal(select_adapter('2.1.322',[current,future]).id,current.id);
  assert.equal(select_adapter('2.1.322',[current,current]),null);
});

test('client probe failure refuses and a session retains one API contract', async () => {
  const client=new ClientCompatibility();
  assert.equal(await client.check(async()=>{throw Error('missing API')}),false);
  assert.match(client.status,/unsupported/);
  assert.equal(await client.check(async()=>({version:'2.1.322'})),false);
  client.reset();
  assert.equal(await client.check(async()=>({version:'2.1.334'})),true);
  assert.equal(await client.check(async()=>{throw Error('must not reprobe')}),true);
});

test('send-once remains unavailable until actual host qualification is recorded', async () => {
  const client = new ClientCompatibility();
  for (const version of ['2.1.322', '2.1.330', '2.1.334', '2.1.337', '2.1.348', '2.1.353', '2.1.357', '9.9.9']) {
    assert.equal(await client.authorize_send_once(async () => ({version})), 'unqualified');
  }
  assert.equal(await client.authorize_send_once(async () => {throw Error('probe failed');}), 'unqualified');
});
