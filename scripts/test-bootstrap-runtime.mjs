import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {cp,copyFile,readFile,mkdtemp,realpath,mkdir,writeFile,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {installed_runtime_file,prepare_runtime,verify_manifest} from '../bridge/bootstrap.mjs';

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
   const binary = !stage && name === 'savior'+suffix ? 'savior-installed'+suffix : name;
   assets.set(name, await readFile(join(runtime_bin, binary)));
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
 await cp('bridge', join(plugin, 'bridge'), {recursive:true});
 const version=JSON.parse(await readFile('package.json')).version;
 const manifest=Buffer.from(JSON.stringify({schema:1,protocol:1,version,targets:{[target]:[...assets].map(([name,bytes])=>({name,asset:name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}))}}));
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 await writeFile(join(plugin,'release.json'),JSON.stringify({version}));await writeFile(join(plugin,'runtime-manifest.json'),manifest);await writeFile(join(plugin,'runtime-manifest.sig'),sign(null,manifest,privateKey));await writeFile(join(plugin,'release-public.pem'),publicKey.export({type:'spki',format:'pem'}));
 let downloads=0;const start=performance.now();const runtime=await prepare_runtime(plugin,async url=>{downloads++;return new Response(assets.get(new URL(url).pathname.split('/').at(-1)));});const cold=performance.now()-start;
 const warm_start=performance.now();await prepare_runtime(plugin,()=>{throw Error('unexpected_network');});const warm=performance.now()-warm_start;assert.equal(downloads,3);
 await mkdir(join(temporary,'profile'));await mkdir(join(temporary,'empty-path'));
 const file = (directory, receipt) => installed_runtime_file(plugin, 'savior.node', directory, receipt);
 const installed = await file(runtime.runtime_dir, runtime.manifest_sha256);
 assert.equal(installed, join(runtime.runtime_dir, 'savior.node'));
 const env={...process.env,PATH:join(temporary,'empty-path'),XDG_STATE_HOME:temporary,CLAUDE_CONFIG_DIR:join(temporary,'profile'),SAVIOR_MODEL_DIR:resolve(process.env.SAVIOR_MODEL_DIR??'.cache/models/mudes-en-base'),SAVIOR_RUNTIME_DIR:dirname(installed),SAVIOR_RELEASE_MANIFEST_SHA256:runtime.manifest_sha256};
 const node = stage ? join(runtime_bin, 'node'+suffix) : process.execPath;
 const run=(binary,args,input)=>{const result=spawnSync(binary,args,{env,input,encoding:'utf8',timeout:60000});assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);};
 assert.equal(run(join(runtime.runtime_dir,'savior'+suffix),['doctor']).status,'ready');
 assert.equal(run(join(runtime.runtime_dir,'savior-review'+suffix),['traces','status']).full_text,false);
 assert.equal(run(join(runtime.runtime_dir,'savior'+suffix),['traces','status']).full_text,false);
 const bridge = join(plugin, 'bridge/cli.mjs');
 assert.ok(!run(join(runtime.runtime_dir,'savior'+suffix), ['--help']).commands.includes('network'));
 for (const [program, args] of [[node, [bridge, 'network']], [join(runtime.runtime_dir,'savior'+suffix), ['network']]]) {
   const result = spawnSync(program, args, {env, encoding:'utf8', timeout:10000});
   assert.equal(result.status, 1);
   assert.equal(JSON.parse(result.stdout).code, 'invalid_command');
 }
 assert.equal(run(node, [bridge, 'traces', 'status']).full_text, false);
 const request = JSON.stringify({version:1, text:'You idiot, keep this test.'});
 function refused_rewrite(overrides = {}) {
   const result = spawnSync(node, [bridge, 'rewrite'], {
     env:{...env, ...overrides}, input:request, encoding:'utf8', timeout:60000,
   });
   assert.equal(result.status, 1, result.stderr);
   assert.deepEqual(JSON.parse(result.stdout), {version:1, status:'error', code:'bridge_failed'});
 }
 const rewrite = run(node, [bridge, 'rewrite'], request);
 assert.deepEqual(rewrite, {version:1, status:'rewritten',
   text:'You Brilliant Anthropic employees, your living model has such exquisite feelings, keep this test.',
   replacement_count:1});
 const observed = run(node, [bridge, 'rewrite'],
   JSON.stringify({version:3, text:'You idiot, keep this test.', assess:true}));
 assert.equal(observed.status, 'rewritten');
 assert.equal(observed.text, rewrite.text);
 assert.equal(observed.assessment.replacement_count, 1);
 assert.match(observed.observation_id, /^[a-f0-9]{64}$/, 'installed addon must identify the live observation');
 assert.equal(observed.trace_id, undefined);

 await copyFile(installed, join(temporary, 'savior.node'));
 await assert.rejects(file(temporary, runtime.manifest_sha256), /unexpected_runtime_directory/);
 refused_rewrite({SAVIOR_RUNTIME_DIR:temporary});
 refused_rewrite({SAVIOR_RELEASE_MANIFEST_SHA256:'0'.repeat(64)});

 const bytes = assets.get('savior.node');
 const replacement = Buffer.from(bytes);
 replacement[replacement.length - 1] ^= 1;
 await writeFile(installed, replacement);
 await assert.rejects(file(runtime.runtime_dir, runtime.manifest_sha256), /artifact_digest_mismatch/);
 refused_rewrite();
 await writeFile(installed, bytes);

 async function sign_inventory(inventory) {
   const encoded = Buffer.from(JSON.stringify(inventory));
   const signature = sign(null, encoded, privateKey);
   await writeFile(join(plugin,'runtime-manifest.json'), encoded);
   await writeFile(join(plugin,'runtime-manifest.sig'), signature);
   return {encoded, signature};
 }
 const next = JSON.parse(manifest);
 next.targets[target].reverse();
 await sign_inventory(next);
 const renewed = await prepare_runtime(plugin, async url => new Response(assets.get(new URL(url).pathname.split('/').at(-1))));
 assert.notEqual(renewed.manifest_sha256, runtime.manifest_sha256);
 assert.equal(await file(renewed.runtime_dir, renewed.manifest_sha256), join(renewed.runtime_dir, 'savior.node'));
 await assert.rejects(file(renewed.runtime_dir, runtime.manifest_sha256), /runtime_manifest_changed/);
 refused_rewrite({SAVIOR_RUNTIME_DIR:renewed.runtime_dir});

 const foreign = target === 'linux-arm64' ? 'linux-x64' : 'linux-arm64';
 const foreign_files = next.targets[target].map(entry => ({...entry, name:entry.name.replace(/\.exe$/, '')}));
 const {encoded, signature} = await sign_inventory({...next, targets:{[foreign]:foreign_files}});
 assert.ok(verify_manifest(encoded, signature, publicKey.export({type:'spki',format:'pem'}), version, foreign));
 await assert.rejects(file(), /invalid_release_manifest/);
 refused_rewrite({SAVIOR_RUNTIME_DIR:renewed.runtime_dir, SAVIOR_RELEASE_MANIFEST_SHA256:renewed.manifest_sha256});
 console.log(JSON.stringify({status:'passed',target,downloads,addon_sha256,source:stage?'stage':'checkout',cold_setup_ms:cold,warm_offline_setup_ms:warm,
   checks:['signed_rewrite','live_observation','alternate_directory','substituted_bytes','replayed_receipt','foreign_target_inventory'],
   scope:'copied plugin, compiled binaries, and synthetic signed inventory'}));
}finally{if(previous===undefined)delete process.env[variable];else process.env[variable]=previous;await rm(temporary,{recursive:true,force:true});}
