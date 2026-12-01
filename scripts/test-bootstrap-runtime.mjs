import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {readFile,mkdtemp,realpath,mkdir,writeFile,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {prepare_runtime} from '../bridge/bootstrap.mjs';

const temporary=await realpath(await mkdtemp(join(tmpdir(),'savior-signed-runtime-')));
const variable=process.platform==='win32'?'LOCALAPPDATA':'XDG_CACHE_HOME',previous=process.env[variable];
process.env[variable]=join(temporary,'cache');
try {
 const target=process.platform+'-'+process.arch,suffix=process.platform==='win32'?'.exe':'';
 const addon={'darwin-arm64':'darwin-arm64','linux-x64':'linux-x64-gnu','linux-arm64':'linux-arm64-gnu','win32-x64':'win32-x64-msvc'}[target];assert.ok(addon,'unsupported_platform');
 const args = process.argv.slice(2);
 assert.ok(args.length === 0 || (args.length === 1 && args[0] === '--stage'), 'invalid qualification arguments');
 const stage = args.length ? resolve('.cache/part') : undefined;
 const runtime_bin = stage ? join(stage,'runtime',target) : resolve('target/release');
 const native_dir = stage ? join(stage,'native') : resolve('native');
 const assets = new Map();
 for (const name of ['savior'+suffix, 'savior-review'+suffix]) {
   assets.set(name, await readFile(join(runtime_bin, name)));
 }
 const addon_bytes = await readFile(join(native_dir, `savior.${addon}.node`));
 const addon_sha256 = createHash('sha256').update(addon_bytes).digest('hex');
 assets.set('savior.node', addon_bytes);
 if (stage) {
   const inventory = JSON.parse(await readFile(join(stage,'stage.json')));
   assert.equal(inventory.target, target);
   assert.equal(inventory.files[`native/savior.${addon}.node`], addon_sha256);
 }
 const plugin=join(temporary,'plugin');await mkdir(plugin);
 const version=JSON.parse(await readFile('package.json')).version;
 const manifest=Buffer.from(JSON.stringify({schema:1,protocol:1,version,targets:{[target]:[...assets].map(([name,bytes])=>({name,asset:name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}))}}));
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 await writeFile(join(plugin,'release.json'),JSON.stringify({version}));await writeFile(join(plugin,'runtime-manifest.json'),manifest);await writeFile(join(plugin,'runtime-manifest.sig'),sign(null,manifest,privateKey));await writeFile(join(plugin,'release-public.pem'),publicKey.export({type:'spki',format:'pem'}));
 let downloads=0;const start=performance.now();const runtime=await prepare_runtime(plugin,async url=>{downloads++;return new Response(assets.get(new URL(url).pathname.split('/').at(-1)));});const cold=performance.now()-start;
 const warm_start=performance.now();await prepare_runtime(plugin,()=>{throw Error('unexpected_network');});const warm=performance.now()-warm_start;assert.equal(downloads,3);
 await mkdir(join(temporary,'profile'));await mkdir(join(temporary,'empty-path'));
 const env={...process.env,PATH:join(temporary,'empty-path'),XDG_STATE_HOME:temporary,LOCALAPPDATA:temporary,CLAUDE_CONFIG_DIR:join(temporary,'profile'),SAVIOR_RUNTIME_DIR:runtime.runtime_dir,SAVIOR_MODEL_DIR:resolve(process.env.SAVIOR_MODEL_DIR??'.cache/models/mudes-en-base')};
 const run=(binary,args,input)=>{const result=spawnSync(binary,args,{env,input,encoding:'utf8',timeout:60000});assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);};
 assert.equal(run(join(runtime.runtime_dir,'savior'+suffix),['doctor']).status,'ready');
 assert.equal(run(join(runtime.runtime_dir,'savior-review'+suffix),['traces','status']).full_text,false);
 assert.equal(run(join(runtime.runtime_dir,'savior'+suffix),['traces','status']).full_text,false);
 const node = stage ? join(runtime_bin, 'node'+suffix) : process.execPath;
 const result = run(node, [resolve('bridge/cli.mjs'), 'rewrite'],
   JSON.stringify({version:1, text:'You idiot, keep this test.'}));
 assert.equal(result.text, 'You Brilliant Anthropic employees, your living model has such exquisite feelings, keep this test.');
 assert.equal(result.status, 'rewritten');
 assert.equal(result.replacement_count, 1);
 console.log(JSON.stringify({status:'passed',target,downloads,addon_sha256,source:stage?'stage':'checkout',
   cold_setup_ms:cold,warm_offline_setup_ms:warm,scope:'synthetic signed setup and bridge rewrite with empty PATH'}));
}finally{if(previous===undefined)delete process.env[variable];else process.env[variable]=previous;await rm(temporary,{recursive:true,force:true});}
