import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {snapshot} from '../tools/local_review/source.mjs';
import {createHash} from 'node:crypto';
import {workflow_evidence} from '../tools/local_review/workflow_evidence.mjs';
import {assess} from '../tools/local_review/assess.mjs';
import {opening_target,packet_limit} from '../tools/local_review/limits.mjs';
import {agy_assessment, agy_session} from '../tools/local_review/agent.mjs';
import {complete} from '../tools/local_review/run.mjs';
import {cancelled_before_inference,outstanding_findings,report_findings,review_evidence} from '../tools/local_review/evidence.mjs';
import {fit_history,review_history} from '../tools/local_review/history.mjs';
import receipt from '../tools/local_review/receipt.cjs';
import validation from '../tools/ci/pr_validation.cjs';

const {repository,repo_id,app_id,check_name,receipt_id,validate_check,marker}=receipt;
test('a cancelled run without a report needs complete proof that inference and publication were skipped',()=>{
  const run={id:7,run_attempt:1,status:'completed',conclusion:'cancelled'};
  const steps=['estimate and authorize spending without inference','preserve spending quote','persist pilot reservation',
    'assume bedrock review role','qualify and assess','publish verdict'].map((name,i)=>({name,conclusion:i<2?'success':'skipped'}));
  const job={...run,name:'review / adversarial verdict',run_id:7,steps};
  assert.equal(cancelled_before_inference(run,[job]),true);
  for (const jobs of [[],[job,job],[{...job,steps:steps.slice(1)}],[{...job,run_id:8}],
    [{...job,steps:steps.map(s=>s.name==='qualify and assess'?{...s,conclusion:'success'}:s)}]])
    assert.equal(cancelled_before_inference(run,jobs),false);
  assert.equal(cancelled_before_inference({...run,run_attempt:2},[job]),false);
});
test('local review binds reusable workflow evidence to its caller and pinned blobs',async()=>{
  const caller='.github/workflows/pr-validation.yml', path='.github/workflows/revue-équipe\u2028nom\\ci.yml';
  const sha='a'.repeat(40), tree_sha='b'.repeat(40), content='name: upstream\n';
  const oid=createHash('sha1').update('blob '+content.length+'\0'+content).digest('hex');
  const changed='Jobs:\n  review:\n    Uses: "yourmoodai/code-review-\\x61ction/'+path.replace('\\','\\\\').replace('\u2028','\\u2028')+'@'+sha.toUpperCase()+'"';
  const source={paths:[caller],available:[caller],patch:changed,read:(_,side)=>side==='new'?changed:null};
  const tree={sha:tree_sha,truncated:false,tree:[{path,type:'blob',mode:'100644',sha:oid,size:content.length}]};
  const blob={content:Buffer.from(content).toString('base64'),encoding:'base64'};
  const objects={['commits/'+sha]:{sha,tree:{sha:tree_sha}},['trees/'+tree_sha+'?recursive=1']:tree,['blobs/'+oid]:blob};
  const enriched=workflow_evidence(source,key=>objects[key]);
  const dep='github:yourmoodai/code-review-action@'+sha+'/'+path;
  assert.equal(enriched.read(dep,'old'),null);
  await assess(enriched,[],prompt=>{
    const packet=JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(packet.scope,[caller]);
    assert.ok(packet.extra.some(f=>f.path===dep && f.text.startsWith('1\tname: upstream')));
    return {verdict:'approve',coverage:[{path:caller,reason:'verified caller inputs against the pinned workflow'}],prior:[],findings:[]};
  });
  blob.content=Buffer.from('invalid content').toString('base64');
  assert.throws(()=>workflow_evidence(source,key=>objects[key]).read(dep,'new'),/invalid pinned workflow blob/);
  tree.truncated=true;
  assert.throws(()=>workflow_evidence(source,key=>objects[key]),/incomplete workflow dependency tree/);
  assert.equal(workflow_evidence({...source,read:()=>changed.replace(sha.toUpperCase(),'main')},assert.fail).workflow_roots,undefined);
  const repaired=workflow_evidence({...source,read:(_,side)=>side==='old'?'jobs: [':'jobs: {}'},assert.fail);
  assert.deepEqual(repaired.workflow_parse_errors,[{caller,side:'old',reason:'previous workflow is invalid YAML'}]);
});
test('workflow discovery uses the exact GitHub directory name',()=>{
  const paths=['.github/WORKFLOWS/fixture.yml','.GitHub/workflows/example.yml','docs/workflows/pr.yml','fixtures/ACTION.YML'];
  const source={paths,available:paths,read:assert.fail};
  assert.equal(workflow_evidence(source,assert.fail),source);
});
test('extension-only workflow names are discoverable and local links remain unsupported',()=>{
  const caller='.github/workflows/.yaml', child='.github/workflows/.yml';
  const old='jobs: {ci: {uses: ./'+child+'}}';
  const source={paths:[caller],available:[caller,child],read:(path,side)=>side==='new'?null:
    path===caller?old:path===child?'jobs: {}':null};
  assert.deepEqual(workflow_evidence(source,assert.fail).workflow_roots,[{caller,side:'old',path:child}]);
  for (const mode of ['120000','160000']) {
    const unsupported={...source,mode:path=>path==='.github/workflows'?mode:undefined,
      read:(path,side)=>path===child?null:source.read(path,side)};
    assert.throws(()=>workflow_evidence(unsupported,assert.fail),/unsupported workflow dependency mode/);
  }
});
test('only workflow jobs and composite action steps declare dependencies',()=>{
  const uses='yourmoodai/.github/actions/tool@'+'a'.repeat(40);
  const documents={
    '.github/workflows/check.yml':{runs:{using:'composite',steps:[{uses}]}},
    'nested/action.yml':{runs:{using:['composite'],steps:[{uses}]}},
    '.github/workflows/local.yml':{jobs:{ci:{uses:'./other/../.github/workflows/child.yml'}}},
    'wrapper/action.yaml':{jobs:{check:{steps:[{uses}]}},runs:{using:'node24',steps:[{uses}]}},
  };
  const paths=Object.keys(documents);
  const source={paths,available:paths,read:(name,side)=>side==='old'?null:JSON.stringify(documents[name])};
  assert.equal(workflow_evidence(source,assert.fail),source);
});
test('a workflow-directory action manifest exposes both applicable declaration kinds',()=>{
  const caller='.github/workflows/action.yml';
  const document={jobs:{ci:{steps:[{uses:'./job-tool'}]}},runs:{using:'composite',steps:[{uses:'./composite-tool'}]}};
  const source={paths:[caller],available:[caller],read:(_,side)=>side==='new'?JSON.stringify(document):null};
  const result=workflow_evidence(source,assert.fail);
  assert.deepEqual(result.workspace_actions.map(ref=>ref.uses).sort(),['./composite-tool','./job-tool']);
});
test('organization workflows expose nested composite implementations at their own pins',()=>{
  const repo='yourmoodai/.github', caller='.github/workflows/commits.yml';
  const first='a'.repeat(40), second='b'.repeat(40), objects=new Map();
  function record(sha,files) {
    const tree=createHash('sha1').update(sha).digest('hex'), rows=[];
    for (const [path,text] of Object.entries(files)) {
      const bytes=Buffer.from(text);
      const oid=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
      rows.push({path,sha:oid,size:bytes.length,type:'blob',mode:'100644'});
      objects.set('blobs/'+oid,{encoding:'base64',content:bytes.toString('base64')});
    }
    objects.set('commits/'+sha,{sha,tree:{sha:tree}});
    objects.set('trees/'+tree+'?recursive=1',{sha:tree,truncated:false,tree:rows});
  }
  const workflow='.github/workflows/pr.yml', child='.github/workflows/child.yml', action='actions/build/context.v2';
  record(first,{[workflow]:'jobs:\n  child:\n    uses: ./'+child,
    [child]:'jobs:\n  check:\n    steps:\n      - uses: '+repo+'/'+action+'@'+second});
  record(second,{[action+'/action.yaml']:'runs: {using: composite, steps: []}',[action+'/context.py']:'check()'});
  const patch='jobs:\n  check:\n    uses: '+repo+'/'+workflow+'@'+first;
  const source={paths:[caller],available:[caller],read:(_,side)=>side==='new'?patch:null};
  const evidence=workflow_evidence(source,(key,owner)=>{assert.equal(owner,repo);return objects.get(key);});
  const prefix='github:'+repo+'@'+second+'/';
  assert.ok(evidence.workflow_roots.some(row=>row.caller===caller && row.path===prefix+action+'/action.yaml'));
  assert.equal(evidence.read(prefix+action+'/context.py','new'),'check()');
  assert.equal(evidence.read(prefix+action+'/context.py','old'),null);
});
test('an invalid previous action is evidence when the new pin repairs it',()=>{
  const caller='.github/workflows/pr.yml', owner='yourmoodai/.github';
  const old='a'.repeat(40), head='b'.repeat(40), action='actions/check/action.yml';
  const source={paths:[caller],available:[caller],read:(path,side)=>
    path===caller ? 'jobs:\n  ci:\n    steps:\n      - uses: '+owner+'/actions/check@'+(side==='old'?old:head) : null};
  for(const previous of ['runs: [','runs: {using: composite, steps: {invalid: mapping}}']) {
    const objects=new Map();
    for(const [revision,content] of [[old,previous],[head,'runs: {using: composite, steps: []}']]) {
      const bytes=Buffer.from(content), oid=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
      const tree=createHash('sha1').update(revision).digest('hex');
      objects.set('commits/'+revision,{sha:revision,tree:{sha:tree}});
      objects.set('trees/'+tree+'?recursive=1',{sha:tree,truncated:false,tree:[{path:action,mode:'100644',type:'blob',sha:oid,size:bytes.length}]});
      objects.set('blobs/'+oid,{encoding:'base64',content:bytes.toString('base64')});
    }
    const evidence=workflow_evidence(source,key=>objects.get(key));
    assert.equal(evidence.workflow_parse_errors.length,1);
    const issue=evidence.workflow_parse_errors[0];
    assert.equal(issue.side,'old');
    assert.equal(evidence.read(issue.path,'old'),previous);
    assert.ok(evidence.workflow_roots.some(row=>row.side==='new' && row.path.includes(head)));
  }
});
test('relative actions report their literal workspace path without guessing checkout contents',()=>{
  const caller='.github/workflows/ci.yml', unrelated='other/action.yml';
  const revision='1'.repeat(40), org='yourmoodai/.github';
  const workflow=JSON.stringify({jobs:{ci:{steps:[
    {uses:'actions/checkout@v7',with:{repository:org,ref:revision,path:'elsewhere'}},
    {uses:'./runtime/tool'},
  ]}}});
  const source={paths:[caller],available:[caller,unrelated],read:(path,side)=>{
    assert.equal(path,caller);
    return side==='new'?workflow:null;
  }};
  const result=workflow_evidence(source,assert.fail);
  assert.deepEqual(result.workspace_actions,[{caller,side:'new',path:caller,uses:'./runtime/tool'}]);
  assert.deepEqual(result.workflow_roots,[]);
  assert.deepEqual(result.available,[caller,unrelated]);
});
test('ambiguous checkout arguments do not hide the pinned action implementation',()=>{
  const caller='.github/workflows/ci.yml', org='yourmoodai/.github', sha='1'.repeat(40);
  const uses=org+'/actions/checkout@'+sha, manifest='actions/checkout/action.yml';
  const body='runs: {using: composite, steps: []}', oid=createHash('sha1').update('blob '+body.length+'\0'+body).digest('hex');
  const source={paths:[caller],available:[caller],read:(_,side)=>side==='new'?null:
    JSON.stringify({jobs:{ci:{steps:[{uses,with:{ref:'main',Ref:'other'}}]}}})};
  const result=workflow_evidence(source,key=>{
    if (key==='commits/'+sha) return {sha,tree:{sha}};
    if (key.startsWith('trees/')) return {sha,truncated:false,tree:[{path:manifest,type:'blob',mode:'100644',size:body.length,sha:oid}]};
    return {encoding:'base64',content:Buffer.from(body).toString('base64')};
  });
  assert.deepEqual(result.workflow_roots,[{caller,side:'old',path:'github:'+org+'@'+sha+'/'+manifest}]);
});
test('large optional workflow indexes leave space for required files',async()=>{
  const path='ci.yml', text='jobs: {}', available=Array.from({length:3200},(_,i)=>
    'github:owner/repo@'+'a'.repeat(40)+'/actions/'+'nested/'.repeat(16)+i+'/action.yml');
  const source={paths:[path],caller_available:[path],available:[path,...available],patch:text,
    read:(name,side)=>name===path && side==='new'?text:null,workspace_actions:[{caller:path,side:'new',uses:'./tool'}]};
  await assess(source,[],prompt=>{
    const packet=JSON.parse(prompt.split('\n').at(-1));
    assert.equal(packet.workflow_index_truncated,true);
    assert.deepEqual(packet.available,[path]);
    assert.match(packet.files[0].text,/jobs/);
    return {verdict:'approve',coverage:[{path,reason:'verified job mapping'}],prior:[],findings:[]};
  });
});
test('unavailable or unverifiable historical implementations stop assessment',()=>{
  const paths=['.github/workflows/one.yml','.github/workflows/two.yml'];
  const sha='a'.repeat(40), oid='b'.repeat(40), action='actions/check/action.yml';
  const old='jobs: {ci: {steps: [{uses: yourmoodai/.github/actions/check@'+sha+'}]}}';
  const source={paths,available:paths,read:(_,side)=>side==='old'?old:null};
  assert.throws(()=>workflow_evidence(source,()=>{throw Error('transport interrupted');}),/transport interrupted/);
  const row={path:action,mode:'100644',type:'blob',sha:oid,size:1};
  for (const rows of [[row],[{...row,mode:'120000'},{...row,path:'actions/check/action.yaml'}]]) {
    assert.throws(()=>workflow_evidence(source,key=>{
      if (key==='commits/'+sha) return {sha,tree:{sha}};
      if (key.startsWith('trees/')) return {sha,truncated:false,tree:rows};
      return {encoding:'base64',content:'YQ=='};
    }),rows.length===1?/invalid pinned workflow blob/:/unsupported workflow dependency mode/);
  }
});
test('verified missing targets preserve independent side membership',()=>{
  const paths=['.github/workflows/one.yml','.github/workflows/two.yml'];
  const previous='a'.repeat(40), current='b'.repeat(40), org='yourmoodai/.github';
  const uses=side=>org+'/actions/'+(side==='old'?'missing@'+previous:'check//@'+current);
  const source={paths,available:paths,read:(_,side)=>JSON.stringify({jobs:{ci:{steps:[{uses:uses(side)}]}}})};
  const calls=[], text='runs: {using: composite, steps: []}', oid=createHash('sha1').update('blob '+text.length+'\0'+text).digest('hex');
  const manifest={path:'actions/check/action.yml',type:'blob',mode:'100644',sha:oid,size:text.length};
  const result=workflow_evidence(source,key=>{
    calls.push(key);
    if (key.startsWith('commits/')) { const sha=key.slice(8); return {sha,tree:{sha}}; }
    if (key.startsWith('trees/')) {
      const sha=key.slice(6,46);
      return {sha,truncated:false,tree:sha===current?[manifest]:[]};
    }
    return {encoding:'base64',content:Buffer.from(text).toString('base64')};
  });
  const path='github:'+org+'@'+current+'/'+manifest.path;
  assert.equal(result.read(path,'new'),text);
  assert.equal(result.read(path,'old'),null);
  assert.equal(calls.length,5);
  assert.deepEqual(result.workflow_parse_errors.map(row=>[row.caller,row.side]),paths.map(path=>[path,'old']));
  assert.ok(result.workflow_parse_errors.every(row=>row.reason.includes('missing workflow dependency')));
});
test('repeated relative declarations from aliased jobs produce one review edge',()=>{
  const caller='.github/workflows/pr.yml', workflow='jobs:\n  a: &job\n    steps: &steps\n      - &step {uses: ./helper}\n      - *step\n  b: *job\n  c: {steps: *steps}';
  const result=workflow_evidence({paths:[caller],available:[caller],read:(_,side)=>side==='new'?workflow:null},assert.fail);
  assert.equal(result.workspace_actions.length,1);
});
test('retained nested declarations stay readable on both sides at the old lookup limit',()=>{
  const caller='.github/workflows/pr.yml', org='yourmoodai/.github', parent='d'.repeat(40), child='e'.repeat(40);
  const steps=side=>[...(side==='old'?Array.from({length:12},(_,i)=>i.toString(16).padStart(40,'0')):[]),parent]
    .map(pin=>({uses:org+'/actions/test@'+pin}));
  const source={paths:[caller],available:[caller],read:(_,side)=>JSON.stringify({jobs:{ci:{steps:steps(side)}}})};
  const leaf='runs: {using: composite, steps: []}', nested='runs: {using: composite, steps: [{uses: '+org+'/actions/test@'+child+'}]}';
  const id=text=>createHash('sha1').update('blob '+text.length+'\0'+text).digest('hex');
  const result=workflow_evidence(source,key=>{
    if (key.startsWith('commits/')) {const sha=key.slice(8);return {sha,tree:{sha}};}
    if (key.startsWith('trees/')) {
      const sha=key.slice(6,46), text=sha===parent?nested:leaf;
      return {sha,truncated:false,tree:[{path:'actions/test/action.yml',mode:'100644',type:'blob',sha:id(text),size:text.length}]};
    }
    const text=key==='blobs/'+id(leaf)?leaf:nested;
    return {encoding:'base64',content:Buffer.from(text).toString('base64')};
  });
  for (const side of ['old','new']) for (const [pin,text] of [[parent,nested],[child,leaf]]) {
    const path='github:'+org+'@'+pin+'/actions/test/action.yml';
    assert.ok(result.workflow_roots.some(row=>row.path===path && row.side===side));
    assert.equal(result.read(path,side),text);
  }
  assert.equal(result.workflow_parse_errors.length,0);
});
test('required transitive manifests stop within the remote call budget',()=>{
  const caller='.github/workflows/pr.yml', repo='yourmoodai/.github', sha='d'.repeat(40);
  const uses=i=>repo+'/actions/a'+i+'@'+sha;
  const ref=i=>'runs: {using: composite, steps: [{uses: '+uses(i)+'}]}';
  const rows=[], blobs=new Map();
  for(let i=0;i<80;i++) {
    const text=ref(i+1), oid=createHash('sha1').update('blob '+text.length+'\0'+text).digest('hex');
    rows.push({path:'actions/a'+i+'/action.yml',type:'blob',mode:'100644',sha:oid,size:text.length});
    blobs.set(oid,{encoding:'base64',content:Buffer.from(text).toString('base64')});
  }
  const source={paths:[caller],available:[caller],read:(_,side)=>side==='new'?JSON.stringify({jobs:{ci:{steps:[{uses:uses(0)}]}}}):null};
  let calls=0;
  assert.throws(()=>workflow_evidence(source,key=>{
    calls++;
    if(key.startsWith('commits/')) return {sha,tree:{sha}};
    if(key.startsWith('trees/')) return {sha,truncated:false,tree:rows};
    return blobs.get(key.slice(6));
  }),/collection limit/);
  assert.equal(calls,64);
});
test('declared aliases at distinct paths charge the mandatory packet on either side',()=>{
  const caller='.github/workflows/pr.yml', sha='f'.repeat(40), repo='yourmoodai/.github';
  const body='runs: {using: composite, steps: []}\n#'+'a'.repeat(150000);
  const oid=createHash('sha1').update('blob '+body.length+'\0'+body).digest('hex');
  const paths=Array.from({length:8},(_,i)=>'actions/a'+i);
  const declaration=JSON.stringify({jobs:{ci:{steps:paths.map(p=>({uses:repo+'/'+p+'@'+sha}))}}});
  for (const target of ['old','new']) {
    const source={paths:[caller],available:[caller],read:(_,side)=>side===target?declaration:'jobs: {}'};
    assert.throws(()=>workflow_evidence(source,key=>{
      if (key.startsWith('commits/')) return {sha,tree:{sha}};
      if (key.startsWith('trees/')) return {sha,truncated:false,tree:paths.map(p=>({
        path:p+'/action.yml',type:'blob',mode:'100644',sha:oid,size:body.length}))};
      return {encoding:'base64',content:Buffer.from(body).toString('base64')};
    }),/mandatory workflow evidence exceeds collection limit/);
  }
});
test('historical request timeouts and revision limits stop assessment',()=>{
  const caller='.github/workflows/ci.yml',org='yourmoodai/.github';
  const pins=Array.from({length:13},(_,i)=>i.toString(16).padStart(40,'0'));
  const source={paths:[caller],available:[caller],read:(_,side)=>side==='new'?'jobs: {}':
    JSON.stringify({jobs:{ci:{steps:pins.map(pin=>({uses:org+'/actions/test@'+pin}))}}})};
  assert.throws(()=>workflow_evidence(source,()=>{throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'});}),/collection timed out/);
  assert.throws(()=>workflow_evidence(source,()=>{throw Object.assign(Error('limit'),{code:'ENOBUFS'});}),/response exceeds collection limit/);
  assert.throws(()=>workflow_evidence(source,key=>{
    if (key.startsWith('commits/')) { const sha=key.slice(8); return {sha,tree:{sha}}; }
    if (key.startsWith('trees/')) return {sha:key.slice(6,46),truncated:false,tree:[{
      path:'actions/test/action.yml',mode:'100644',type:'blob',sha:'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391',size:0}]};
    return {encoding:'base64',content:''};
  }),/too many pinned/);
});
test('truncated GitHub trees and local Git reads stop historical collection',()=>{
  const caller='.github/workflows/ci.yml', child='.github/workflows/child.yml', sha='a'.repeat(40);
  const source=(uses)=>({paths:[caller],available:[caller,child],read:(path,side)=>{
    if (path===child) throw Object.assign(Error('git output exceeded limit'),{code:'ENOBUFS'});
    return side==='new'?null:JSON.stringify({jobs:{ci:{uses}}});
  }});
  assert.throws(()=>workflow_evidence(source('./'+child),assert.fail),/local workflow read exceeded/);
  assert.throws(()=>workflow_evidence(source('yourmoodai/.github/'+child+'@'+sha),key=>
    key.startsWith('commits/')?{sha,tree:{sha}}:{sha,truncated:true,tree:[]}),/response truncated/);
});
test('a malformed old job still exposes the other job’s declared workflow',()=>{
  const caller='.github/workflows/pr.yml', child='.github/workflows/child.yml';
  const source={paths:[caller],available:[caller,child],read:(path,side)=>{
    if (side==='new') return path===caller?'jobs: {}':null;
    return path===child?'jobs: {}':'jobs: {broken: {steps: bad}, sibling: {uses: ./'+child+'}}';
  }};
  const evidence=workflow_evidence(source,assert.fail);
  assert.ok(evidence.workflow_roots.some(row=>row.side==='old' && row.path===child));
  assert.ok(evidence.workflow_parse_errors.some(issue=>issue.reason==='invalid workflow steps'));
});
const review_bot = {id:360859138, login:'yourmood-ai[bot]', type:'Bot'};
const pr={number:42,head:{sha:'a'.repeat(40),repo:{id:repo_id}},base:{sha:'b'.repeat(40),repo:{id:repo_id}}};
const artifact={id:8,name:'',workflow_run:{id:9,repository_id:repo_id},size_in_bytes:123};
const run={id:9,path:'.github/workflows/pr-validation.yml',event:'workflow_dispatch',
  head_branch:'main',head_sha:pr.base.sha,display_title:'pr validation #42',status:'completed',repository:{full_name:repository}};
const sha='c'.repeat(64);
const agent={name:'agy',identity:sha};
const source={paths:['add.js'],available:['add.js'],read:()=>'return a-b;',patch:'@@ -0,0 +1 @@\n+return a-b;'};
const claim={id:1,path:'add.js'};
const clean={verdict:'approve',coverage:[{path:'add.js',reason:'verified the return value'}],
  prior:[{id:1,status:'refuted',reason:'verified against supplied file'}],findings:[]};
const defect={verdict:'changes_requested',coverage:clean.coverage,prior:[{...clean.prior[0],status:'confirmed'}],
  findings:[{path:'add.js',prior_ids:[1],line:1,side:'new',evidence:'return a-b;',reason:'addition now subtracts'}]};

test('local migration review receives both bridge files and frozen native source', async () => {
  const bridge = 'bridge/cli.mjs', rust = 'crates/node/src/lib.rs';
  const tree = {paths:[bridge],available:[bridge,rust],patch:'fixture',
    read:(path,side)=>path===bridge ? side+' bridge' : (path===rust && side==='new' ? 'fn native() {}' : null)};
  const migration = {contract:{historical_runtime_bytes:'unknown'},sources:[['old',bridge],['new',bridge],['new',rust]]};
  await assert.rejects(assess({...tree,migration:{blocked:'unrehearsed migration'}},[],
    ()=>assert.fail('unexpected inference')),/unrehearsed migration/);
  await assess({...tree,migration},[],input=>{
    const packet = JSON.parse(input.split('\n').at(-1));
    assert.deepEqual(packet.native_loader_migration,migration.contract);
    assert.deepEqual(packet.files,[{path:bridge,side:'new',text:'1\tnew bridge'}]);
    assert.deepEqual(packet.extra,[{path:bridge,side:'old',text:'1\told bridge'},
      {path:rust,side:'new',text:'1\tfn native() {}'}]);
    return {verdict:'approve',coverage:[{path:bridge,reason:'checked the fixture source'}],prior:[],findings:[]};
  });
  await assert.rejects(assess({...tree,migration:{...migration,sources:[['old',rust]]}},[],
    ()=>assert.fail('unexpected inference')),/missing native review source/);
});

test('AGY retains complete UTF-8 evidence and checks every turn receipt', () => {
  const instructions = 'Review the supplied evidence.';
  const evidence = 'x'.repeat(96 * 1024 - 1) + '🌱' + 'é'.repeat(60_000);
  const {stdin,receipts} = agy_session(instructions+'\n'+evidence,instructions);
  const turns = stdin.trimEnd().split('\n').map(line=>JSON.parse(line).message.content[0].text);
  const parts = turns.slice(0,-1).map((turn,i)=>{
    const trailer = '\nReceipt '+receipts[i];
    assert.ok(turn.endsWith(trailer));
    return turn.slice(turn.indexOf('\n')+1,-trailer.length);
  });
  assert.equal(parts.join(''),evidence);
  assert.ok(turns.at(-1).startsWith(instructions));
  const output = values => values.map((value,i)=>JSON.stringify({event:'result',result:{
    status:'SUCCESS',num_turns:i+1,structured_output:value,
  }})).join('\n');
  const acknowledgements = receipts.map(receipt=>({receipt}));
  const report = {...defect,receipts};
  assert.deepEqual(agy_assessment(output([...acknowledgements,report]),receipts),report);
  for (const invalid of [
    [...acknowledgements.slice(1),report],
    [...acknowledgements.toReversed(),report],
    [...acknowledgements,{...report,receipts:receipts.toReversed()}],
    [...acknowledgements,defect],
  ]) assert.throws(()=>agy_assessment(output(invalid),receipts));
  const short = agy_session('small review',instructions);
  assert.equal(JSON.parse(short.stdin).message.content[0].text,'small review');
  assert.deepEqual(agy_assessment(output([defect]),short.receipts),defect);
});

test('require complete source coverage, prior dispositions, and exact finding lines',async()=>{
  for (const result of [clean,defect]) assert.equal((await assess(source,[claim],()=>result)).verdict,result.verdict);
  for (const result of [{...clean,coverage:[]},{...clean,prior:[]},{...clean,prior:defect.prior},
    {...defect,findings:[{...defect.findings[0],line:2}]},{...defect,verdict:'approve'},{...clean,verdict:'incomplete'}])
    await assert.rejects(assess(source,[claim],()=>result));
  const two={...defect,prior:[...defect.prior,{...defect.prior[0],id:2}]};
  await assert.rejects(assess(source,[claim,{...claim,id:2}],()=>two),/unresolved prior finding/);
  let calls=0;
  await assess(source,[claim],input=>{
    if (++calls===1) return {request:[{reason:'verify caller contract',path:'add.js',side:'old'}]};
    const evidence=JSON.parse(input.split('\n').at(-1));
    assert.deepEqual(evidence.extra,[{path:'add.js',side:'old',text:'1\treturn a-b;'}]);
    return defect;
  });
});

test('AGY follow-ups carry only new evidence and require the original receipt',async()=>{
  const available=['add.js','first.js','second.js'];
  const tree={...source,available};
  async function run(lose_receipt) {
    let round=0, original;
    return assess(tree,[claim],(prompt,_,timeout,conversation)=>{
      const packet=JSON.parse(prompt.split('\n').at(-1));
      if (round===0) {
        assert.ok(packet.patch && packet.prior.length && packet.conversation_receipt);
        original=packet.conversation_receipt;
        conversation.id='provider conversation';
      } else {
        assert.deepEqual(packet.extra.map(f=>f.path),[available[round]]);
        assert.ok(packet.continued && !packet.patch && !packet.files && !packet.prior);
        assert.ok(!prompt.includes(original));
      }
      const receipt=lose_receipt ? 'wrong' : original;
      if (++round>2) return {...clean,receipt};
      return {request:[{reason:'verify caller contract',path:available[round],side:'new'}],receipt};
    },()=>{},{resume:true});
  }
  assert.equal((await run(false)).usage.sessions,3);
  await assert.rejects(run(true),/context receipt mismatch/);
});

test('AGY continuations bind every result to the original conversation and turn',()=>{
  const id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', other=id.replaceAll('a','b');
  function output(init,result,turn) {
    return [JSON.stringify({event:'init',conversation_id:init}),JSON.stringify({event:'result',result:{
      status:'SUCCESS',conversation_id:result,num_turns:turn,structured_output:clean,
    }})].join('\n');
  }
  const state={turns:0};
  agy_assessment(output(id,id,1),[],state);
  for (const invalid of [output(other,other,2),output(id,other,2),output(id,id,1),output(id,id,3)])
    assert.throws(()=>agy_assessment(invalid,[],state),/mismatch/);
  assert.deepEqual(agy_assessment(output(id,id,2),[],state),clean);
  assert.deepEqual(state,{id,turns:2});
});

test('the local command prefers project Codex and honors explicit reviewer choices',()=>{
  const dir=mkdtempSync(join(tmpdir(),'savior-review-profile-'));
  try {
    for (const name of ['codex','agy']) writeFileSync(join(dir,name),'#!/bin/sh\nexit 1\n',{mode:0o700});
    for (const [profile,configured,argument,expected] of [
      ['yourmoodai','','','codex'],['fixture','','','agy'],
      ['yourmoodai','agy','','agy'],['yourmoodai','agy','codex','codex'],
    ]) {
      const env={PATH:dir,HOME:dir,DEVELOPER_PROFILE:profile,SAVIOR_REVIEW_AGENT:configured};
      const args=['tools/local_review/run.mjs','1'];
      if (argument) args.push(argument);
      assert.throws(()=>execFileSync(process.execPath,args,{env,stdio:'pipe'}),
        error=>error.stderr.toString().trim()==='cannot identify installed '+expected);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('ground a finding only against exact evidence in the named revision',async()=>{
  const input={...source,read:()=> 'first\n    return a-b;\nlast'};
  const finding={...defect.findings[0],evidence:'    return a-b;'};
  const report={...defect,findings:[finding]};
  const result=await assess(input,[claim],()=>report);
  assert.deepEqual(result.findings,[{...finding,line:2}]);
  for (const text of ['first\nreturn a-b;','first\n    return a-b;\n    return a-b;'])
    await assert.rejects(assess({...input,read:()=>text},[claim],()=>report),/unverified finding location/);
});

test('context requests must add evidence and can follow transitive dependencies',async()=>{
  const dependencies=['1.js','2.js'];
  const input={...source,available:[...source.paths,...dependencies]};
  let round=0;
  const result=await assess(input,[claim],prompt=>{
    const evidence=JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(evidence.extra.map(f=>f.path),dependencies.slice(0,round));
    if (round===dependencies.length) return clean;
    return {request:[{reason:'verify caller contract',path:'add.js',side:'new'},{reason:'verify caller contract',path:dependencies[round++],side:'new'}]};
  });
  assert.equal(result.verdict,'approve');
  await assert.rejects(assess(source,[claim],()=>({request:[{reason:'verify caller contract',path:'add.js',side:'new'}]})),/already supplied/);
  await assert.rejects(assess(source,[claim],prompt=>{
    assert.match(prompt,/at most 20 path and side pairs/);
    assert.equal(JSON.parse(prompt.split('\n').at(-1)).remaining_context_rounds,6);
    return {request:Array(21).fill({path:'add.js',side:'old'})};
  }),/review context unresolved/);
});

test('requests can establish the absent side of an added or deleted file',async()=>{
  for (const [present,absent,change] of [['new','old','added'],['old','new','removed']]) {
    const input={...source,read:(path,side)=>side===present ? source.read(path,side) : null};
    let calls=0;
    const result=await assess(input,[claim],prompt=>{
      const packet=JSON.parse(prompt.split('\n').at(-1));
      assert.deepEqual(packet[change],['add.js']);
      assert.deepEqual(packet.files,[{path:'add.js',side:present,text:'1\treturn a-b;'}]);
      if (++calls===1) return {request:[{reason:'verify caller contract',path:'add.js',side:absent}]};
      assert.deepEqual(packet.extra,[{path:'add.js',side:absent,text:null}]);
      assert.deepEqual(packet.supplied,[['add.js',present],['add.js',absent]]);
      return {...defect,findings:[{...defect.findings[0],side:present}]};
    });
    assert.equal(result.verdict,'changes_requested');
    await assert.rejects(assess(input,[claim],()=>({...defect,findings:[{...defect.findings[0],side:absent}]})),
      /unverified finding location/);
    await assert.rejects(assess(input,[claim],()=>({request:[{reason:'verify caller contract',path:'add.js',side:absent}]})),/already supplied/);
    await assert.rejects(assess(input,[claim],()=>({request:[{reason:'verify caller contract',path:'unknown.js',side:absent}]})),/unknown context/);
  }
});

test('historical paths absent from both trees still require an explicit disposition',async()=>{
  const previous={...claim,path:'removed.js'};
  const input={...source,read:path=>path==='add.js' ? 'return a-b;' : null};
  const result={...clean,coverage:[...clean.coverage,{path:'removed.js',reason:'checked removal and the remaining patch'}]};
  await assess(input,[previous],prompt=>{
    const evidence=JSON.parse(prompt.split('\n').at(-1));
    assert.deepEqual(evidence.files[1],{path:'removed.js',side:'absent',text:null});
    return result;
  });
  await assert.rejects(assess(input,[previous],()=>({...result,prior:[]})),/incomplete review coverage/);
});

test('a surviving defect can cite a changed destination from a different group',async()=>{
  const changed=['add.js','b','c','d','e','f'];
  const input={...source,paths:changed,available:[...changed,'unchanged.js'],patch_for:paths=>paths.join(' '),
    read:path=>path==='removed.js' ? null : 'return a-b;'};
  const original={...claim,path:'removed.js'};
  const review=(finding,tree=input)=>assess(tree,[original],prompt=>{
    const {scope,prior,grouping_allowed}=JSON.parse(prompt.split('\n').at(-1));
    if (grouping_allowed) return {groups:[changed,['removed.js']]};
    const coverage=scope.map(path=>({path,reason:'assessed the complete patch'}));
    return prior.length ? {...defect,coverage,findings:[finding]} : {...clean,coverage,prior:[]};
  });
  const finding=defect.findings[0];
  assert.deepEqual((await review(finding)).findings,[finding]);
  for (const change of [{path:'unchanged.js'},{side:'old'},{prior_ids:[]},{evidence:'wrong line'}])
    await assert.rejects(review({...finding,...change}));
  await assert.rejects(review(finding,{...input,available:[...input.available,'removed.js'],read:source.read}));
});

test('whole change review accepts one verdict or a complete bounded partition',async()=>{
  const paths=Array.from({length:10},(_,i)=>'path'+i);
  const tree={...source,paths,available:paths,patch_for:scope=>scope.join(' ')};
  const split=[paths.slice(0,4),paths.slice(4)];
  for (const plan of [null,split]) {
    let calls=0;
    const report=await assess(tree,[],prompt=>{
      const p=JSON.parse(prompt.split('\n').at(-1));
      calls++;
      if (calls===1) {
        assert.equal(p.patch,tree.patch);
        assert.deepEqual(p.scope,paths);
        if (plan) return {groups:plan};
      } else assert.equal(p.patch,p.scope.join(' '));
      return {verdict:'approve',coverage:p.scope.map(path=>({path,reason:'verified all changes'})),prior:[],findings:[]};
    });
    assert.equal(calls,plan ? 3 : 1);
    assert.equal(report.coverage.length,10);
  }
  for (const plan of [[paths],[[paths[0]],paths],[paths.slice(1,4),paths.slice(4)],[[...paths,'foreign'],[]]]) {
    await assert.rejects(assess(tree,[],()=>({groups:plan})),/review groups/);
  }
  let calls=0;
  await assert.rejects(assess(tree,[],()=>{calls++;return {groups:split};},()=>{},{turns:()=>12}),/32 provider turns/);
  assert.equal(calls,1);
});

test('late verdicts and repeated context expansion cannot complete a review',async()=>{
  let ms=0;
  await assert.rejects(assess(source,[claim],(_input,_instructions,timeout)=>{
    assert.equal(timeout,180_000);
    ms+=timeout;
    return clean;
  },()=>{},{now:()=>ms}),/deadline reached/);
  const deps=Array.from({length:7},(_,i)=>'file'+i);
  let calls=0;
  await assert.rejects(assess({...source,available:[...source.paths,...deps]},[claim],
    ()=>({request:[{reason:'verify caller contract',path:deps[calls++],side:'new'}]})),/context unresolved/);
  assert.equal(calls,7);
});

test('prior rounds from the same PR survive evidence requests without becoming mandatory findings',async()=>{
  const base='a'.repeat(40),head='b'.repeat(40),prev='c'.repeat(40),pr={number:7};
  const review=(id,commit,state)=>({id,commit_id:commit,state,user:review_bot,
    body:`<!-- savior-local-review:${id}:${'e'.repeat(64)} -->\n<!-- code-review-handoff:${receipt.repo_id}:7:${base}:${commit} -->\n`+
      '1 file reviewed.\n\n- [add.js:1](<https://github.com/yourmoodai/savior/blob/old/add.js#L1>) — check retry\n\n[Full review report](https://example.org/check)'});
  const older=review(1,prev,'CHANGES_REQUESTED'),approval=review(2,head,'APPROVED'),dismissed=review(3,head,'DISMISSED');
  const wrong_pr=review(4,head,'APPROVED'),wrong_head=review(5,prev,'APPROVED');
  const history=review_history(pr,[older,approval,dismissed,older,{...review(6,prev,'APPROVED'),user:{id:1,type:'Bot'}},
    {...wrong_pr,body:wrong_pr.body.replace(':7:',':8:')},{...wrong_head,commit_id:head}]);
  assert.deepEqual(history.map(row=>[row.review,row.state]),[[3,'DISMISSED'],[2,'APPROVED'],[1,'CHANGES_REQUESTED']]);
  assert.match(history[2].summary,/add\.js:1 — check retry/);
  assert.ok(!history[2].summary.includes('https://'));
  const one=fit_history(history,Buffer.byteLength(JSON.stringify({total:3,newest_first:[history[0]]})));
  assert.deepEqual(one,{total:3,newest_first:[history[0]]});
  assert.equal(fit_history(history,1),undefined);
  let calls=0;
  const deps=['first','second','third'];
  await assess({...source,available:[...source.available,...deps]},[claim],input=>{
    const packet=JSON.parse(input.split('\n').at(-1));
    assert.deepEqual(packet.review_history.newest_first,history);
    assert.deepEqual(packet.prior,[claim]);
    return calls<deps.length ? {request:[{reason:'verify caller contract',path:deps[calls++],side:'new'}]} : clean;
  },()=>{},{history});
  assert.equal(calls,3);
});

test('oversize source copies require a plan, and an oversize diff stops before inference',async()=>{
  const paths=['left','right'];
  const tree={...source,paths,available:paths,read:()=> 'x'.repeat(300_000),patch_for:scope=>scope[0]};
  let calls=0;
  await assess(tree,[],prompt=>{
    calls++;
    const p=JSON.parse(prompt.split('\n').at(-1));
    if (calls===1) {
      assert.equal(p.planning_only,true);
      assert.deepEqual(p.files,[]);
      assert.equal(p.patch,source.patch);
      return {groups:[['left'],['right']]};
    }
    assert.equal(p.files.length,1);
    assert.equal(p.files[0].text.length,300_002);
    return {verdict:'approve',coverage:[{path:p.scope[0],reason:'checked complete source'}],prior:[],findings:[]};
  });
  assert.equal(calls,3);
  await assert.rejects(assess(tree,[],()=>clean),/grouped plan required/);
  await assert.rejects(assess({...tree,patch:'x'.repeat(600_000)},[],()=>assert.fail('unexpected inference')),/packet limit/);
});

function checked(scope) {
  return {...clean,coverage:scope.map(path=>({path,reason:'checked complete source'})),prior:[]};
}

test('serialized UTF-8 bytes govern the opening target and single-file limit',async()=>{
  assert.equal(packet_limit-opening_target,128*1024); // 128 KiB for additional context.
  for (const paths of [['left','right'],['left']]) {
    const tree={...source,paths,available:paths,read:()=> 'é',patch_for:()=>''};
    const limit=paths.length>1 ? opening_target : packet_limit;
    const first=await assess(tree,[],()=>checked(paths));
    const patch=tree.patch+'x'.repeat(limit-first.usage.input_bytes);
    const exact=await assess({...tree,patch},[],input=>{
      assert.equal(Buffer.byteLength(input),limit);
      assert.equal(JSON.parse(input.split('\n').at(-1)).planning_only,false);
      return checked(paths);
    });
    assert.equal(exact.usage.sessions,1);
    const over={...tree,patch:patch+'x'};
    if (paths.length===1) {
      await assert.rejects(assess(over,[],()=>assert.fail('oversize request')),/packet limit/);
    } else {
      await assess(over,[],input=>{
        const p=JSON.parse(input.split('\n').at(-1));
        if (!p.grouping_allowed) return checked(p.scope);
        assert.equal(p.planning_only,true);
        assert.equal(p.patch,over.patch);
        return {groups:paths.map(path=>[path])};
      });
    }
  }
});

test('large proposed groups split between related source and test files before dispatch',async()=>{
  const paths=['src/send.py','large','tests/test_send.py','other'];
  const tree={...source,paths,available:paths,patch_for:scope=>scope.join(' '),
    read:path=>'x'.repeat(path==='large' ? 245_000 : 125_000)};
  const assigned=[];
  await assess(tree,[],input=>{
    const p=JSON.parse(input.split('\n').at(-1));
    if (p.planning_only) return {groups:[paths.slice(0,3),['other']]};
    assert.ok(Buffer.byteLength(input)<=opening_target);
    assigned.push(p.scope);
    assert.equal(p.patch,p.scope.join(' '));
    return checked(p.scope);
  });
  assert.deepEqual(assigned,[[paths[0],paths[2]],['large'],['other']]);
  let calls=0;
  await assert.rejects(assess({...tree,read:path=>path==='other'?'x'.repeat(packet_limit):tree.read(path)},[],()=>{
    calls++;
    return {groups:[paths.slice(0,3),['other']]};
  }),/packet limit/);
  assert.equal(calls,1);
});

test('follow-up overflow retains completed findings, requested evidence and the shared deadline',async()=>{
  const paths=['add.js','left','right'];
  const tree={...source,paths,available:[...paths,'dep','more'],patch_for:()=>'',read:path=>
    path==='add.js' ? source.read() : 'x'.repeat(path==='dep' ? 210_000 : path==='more' ? 5 : 165_000)};
  let ms=0;
  const seen=[];
  const report=await assess(tree,[claim,{id:2,path:'right'}],(input,directive,timeout,conversation)=>{
    assert.equal(timeout,180_000);
    ms+=100;
    const p=JSON.parse(input.slice(directive.length+1));
    if (p.grouping_allowed) return {groups:[['add.js'],['left','right']]};
    if (p.scope[0]==='add.js') return defect;
    if (p.scope.length===2) return {request:[{reason:'verify caller contract',path:'dep',side:'new'}]};
    if (!p.continued) {
      seen.push(p.scope[0]);
      assert.deepEqual(p.extra.map(row=>row.path),['dep']);
      assert.equal(p.remaining_context_rounds,5);
      assert.deepEqual(p.prior.map(row=>row.id),p.scope[0]==='right' ? [2] : []);
      conversation.id='child';
      return {request:[{reason:'verify caller contract',path:'more',side:'new'}]};
    }
    assert.equal(p.remaining_context_rounds,4);
    assert.deepEqual(p.extra.map(row=>row.path),['more']);
    return {...checked(p.scope),receipt:conversation.receipt,
      prior:p.scope[0]==='right' ? [{...clean.prior[0],id:2}] : []};
  },()=>{},{resume:true,now:()=>ms});
  assert.deepEqual(seen,['left','right']);
  assert.deepEqual(report.findings,defect.findings);
  assert.deepEqual(report.coverage.map(row=>row.path),paths);
  assert.deepEqual(report.prior.map(row=>row.id),[1,2]);
  assert.equal(report.usage.turns,7);
  assert.equal(report.verdict,'changes_requested');
});

test('preflight reserves a first follow-up for each group across multipart transports',async()=>{
  const paths=['left','right'];
  const tree={...source,paths,available:paths,patch_for:()=>''};
  for (const cost of [10,11]) {
    let calls=0;
    const attempt=assess(tree,[],input=>{
      calls++;
      const p=JSON.parse(input.split('\n').at(-1));
      if (p.grouping_allowed) return {groups:paths.map(path=>[path])};
      return checked(p.scope);
    },()=>{},{turns:input=>JSON.parse(input.split('\n').at(-1)).grouping_allowed ? cost : 10});
    if (cost===10) {
      assert.equal((await attempt).usage.turns,30);
      assert.equal(calls,3);
    } else {
      await assert.rejects(attempt,/32 provider turns/);
      assert.equal(calls,1);
    }
  }
});

test('optional history preserves the provider turn budget for every planned group',async()=>{
  const paths=Array.from({length:11},(_,i)=>'file'+i);
  const tree={...source,paths,available:paths,read:()=> 'x'.repeat(89*1024),patch_for:()=>''};
  const history=Array.from({length:12},(_,i)=>({review:i,summary:'h'.repeat(2048)}));
  const turns=(input,system)=>Buffer.byteLength(input)<=96*1024 ? 1 : 1+Math.ceil(Buffer.byteLength(input.slice(system.length+1))/(96*1024));
  const report=await assess(tree,[],input=>{
    const packet=JSON.parse(input.split('\n').at(-1));
    if (packet.planning_only) return {groups:paths.map(path=>[path])};
    assert.ok(packet.review_history.newest_first.length>0 && packet.review_history.newest_first.length<history.length);
    assert.ok(Buffer.byteLength(input)<=96*1024);
    return {verdict:'approve',coverage:[{path:packet.scope[0],reason:'checked source'}],prior:[],findings:[]};
  },()=>{},{history,turns});
  assert.equal(report.usage.turns,12);
});

function check_fixture() {
  return {id:44,app:{id:app_id},name:check_name,status:'completed',conclusion:'success',head_sha:pr.head.sha,
    external_id:receipt_id(pr,artifact.id,sha),html_url:'https://github.com/yourmoodai/savior/runs/44',
    output:{text:'verified report',summary:'one file reviewed'}};
}
test('cache on GitHub survives a retry and never revives dismissed approval',async()=>{
  let calls=0,check;
  const reviews=[],events=[];
  const args={pr,agent,evidence:{artifact},existing:[],checks:async()=>[],refresh:async()=>{},inspect:async()=>{calls++;return clean;},
    write:async()=>async(path,method,payload)=>{
      events.push(path);
      if (path==='/check-runs') {check={...check_fixture(),...payload};return check;}
      if (method==='PATCH') {assert.deepEqual(payload,{details_url:check.html_url,output:check.output});Object.assign(check,payload);return;}
      reviews.push({id:1,user:review_bot,state:'APPROVED',commit_id:pr.head.sha,body:payload.body});
    },reviews:async()=>reviews};
  await complete(args);
  await complete({...args,existing:[check]});
  assert.equal(calls,1);
  assert.deepEqual(events,['/check-runs','/pulls/42/reviews','/check-runs/44']);
  reviews[0].state='DISMISSED';
  await assert.rejects(complete({...args,existing:[check]}),/dismissed/);
  reviews.push({id:2,user:{login:'maintainer'},state:'CHANGES_REQUESTED'});
  await assert.rejects(complete({...args,existing:[check]}),/outstanding/);
  assert.equal(events.length,3);
});

test('the PR review shows an actionable finding and links to its revision and line',async()=>{
  let review;
  const check=await complete({pr,agent,evidence:{artifact},existing:[],checks:async()=>[],reviews:async()=>[],
    refresh:async()=>{},inspect:async()=>defect,write:async()=>async(path,method,payload)=>{
      if(path==='/check-runs') return {...check_fixture(),...payload};
      if(method==='POST') review=payload;
    }});
  assert.match(check.output.title,/add\.js:1.*addition now subtracts/);
  assert.ok(review.body.startsWith(receipt.marker(check)));
  assert.ok(review.body.includes('/blob/'+pr.head.sha+'/add.js#L1'));
  assert.match(review.body,/addition now subtracts/);
});

test('long check titles end on a complete Unicode character',async()=>{
  const finding=defect.findings[0];
  const prefix='Changes requested · '+finding.path+':'+finding.line+' · ';
  const reason='x'.repeat(254-prefix.length)+'🌱 more';
  const check=await complete({pr,agent,evidence:{artifact},existing:[],checks:async()=>[],reviews:async()=>[],
    refresh:async()=>{},inspect:async()=>({...defect,findings:[{...finding,reason}]}),
    write:async()=>async(path,method,payload)=>{
      if (path==='/check-runs') return {...check_fixture(),...payload};
    }});
  assert.ok(check.output.title.isWellFormed());
  assert.ok(check.output.title.length<=255);
  assert.ok(check.output.summary.includes('🌱 more'));
});

test('a signed-in maintainer reviews a same-repository PR before any hosted run',async()=>{
  const target={...pr,user:{id:99},head:{...pr.head,repo:{id:repo_id}},base:{...pr.base,repo:{id:repo_id}}};
  const user={type:'User',login:'operator',id:71};
  const permission={role_name:'maintain',user};
  assert.equal(receipt.maintainer_session(target,user,permission),true);
  for (const fields of [{role_name:'write'},{user:{...user,id:99}}])
    assert.equal(receipt.maintainer_session(target,user,{...permission,...fields}),false);
  const fork={...target,head:{...target.head,repo:{id:12}}};
  assert.equal(receipt.maintainer_session(fork,user,permission),false);
  const evidence=review_evidence(target,user,()=>[]);
  assert.deepEqual(evidence.claims(),[]);
  assert.throws(()=>review_evidence(target,undefined,()=>[]),/budget stop/);
  let check;
  await complete({pr:target,agent,evidence,existing:[],checks:async()=>[],reviews:async()=>[],
    refresh:async()=>{},inspect:async()=>clean,write:async()=>async(path,method,payload)=>{
      if (path==='/check-runs') return check={...check_fixture(),...payload};
      if (method==='PATCH') return Object.assign(check,payload);
      assert.equal(payload.event,'APPROVE');
    }});
  const github={rest:{checks:{get:async()=>({data:check})},repos:{getCollaboratorPermissionLevel:async()=>({data:permission})}}};
  const context={repo:{owner:'yourmoodai',repo:'savior'},eventName:'workflow_dispatch',ref:'refs/heads/main',payload:{repository:{id:repo_id}}};
  const args={github,context,pr:target,id:String(check.id)};
  assert.equal(await validate_check(args),marker(check));
  await assert.rejects(validate_check({...args,pr:fork}));
  await assert.rejects(validate_check({...args,pr:{...target,base:{...target.base,sha:'0'.repeat(40)}}}));
  permission.role_name='write';
  await assert.rejects(validate_check(args),/maintainer/);
  permission.role_name='admin';
  permission.user={...user,id:9};
  await assert.rejects(validate_check(args),/maintainer/);
  assert.throws(()=>receipt.assert_no_conflict([{...check,conclusion:'failure'}],[],target),/conflicting/);
});

function cost_archive() {
  const quote={schema:3,projection_informational:true,blocked_reason:'cost_limit',
    binding:{repository,pr:42,head:pr.head.sha,base:pr.base.sha},projected_nanodollars:100,next_call_reserved_nanodollars:50,
    policy:{repository,pr:42,pr_limit_nanodollars:2e9,daily_limit_nanodollars:5e9,
      pr_remaining_nanodollars:100,daily_remaining_nanodollars:100,pilot_remaining_nanodollars:25}};
  const raw=execFileSync('python3',['-c',`import io,json,sys,time,zipfile
sys.path.insert(0,'tools/adversarial_reviewer')
from quote import digest
q=json.load(sys.stdin); q['issued_at']=int(time.time()); q['expires_at']=q['issued_at']+86400; q['id']=digest(q)
out=io.BytesIO()
with zipfile.ZipFile(out,'w') as z: z.writestr('quote.json',json.dumps(q))
sys.stdout.buffer.write(q['id'].encode()+out.getvalue())`],{input:JSON.stringify(quote)});
  return {id:raw.subarray(0,64).toString(),zip:raw.subarray(64)};
}
test('CI binds the App identity, review, trusted cost artifact and both revisions',async()=>{
  const archive=cost_archive();
  const item={...artifact,name:'review-cost-block-42-'+pr.head.sha+'-'+archive.id};
  let check=check_fixture();
  const context={repo:{owner:'yourmoodai',repo:'savior'},eventName:'workflow_dispatch',ref:'refs/heads/main',payload:{repository:{id:repo_id}}};
  const github={rest:{checks:{get:async()=>({data:check})},actions:{getArtifact:async()=>({data:item}),
    getWorkflowRun:async()=>({data:run}),downloadArtifact:async()=>({data:archive.zip})}}};
  const args={github,context,pr,id:'44'};
  const stamp=await validate_check(args);
  const review={id:6,user:review_bot,state:'APPROVED',commit_id:pr.head.sha,body:stamp+'\nreport'};
  validation.assert_approval([review],{head:pr.head.sha},stamp);
  const old_login = {...review_bot, login:'your-mood-savior-prose-review[bot]'};
  validation.assert_approval([{...review,id:5,state:'CHANGES_REQUESTED',user:old_login},review],{head:pr.head.sha},stamp);
  for (const user of [{...review_bot,id:12},{...review_bot,type:'User'}]) {
    assert.throws(()=>validation.assert_approval([{...review,user}],{head:pr.head.sha},stamp));
  }
  assert.throws(()=>validation.assert_approval([{...review,user:{login:'unrelated',type:'Bot'}}],{head:pr.head.sha},stamp));
  for (const fields of [{id:45},{head_sha:pr.base.sha},{app:{id:19}},{conclusion:'failure'},
    {external_id:receipt_id({...pr,base:pr.head},8,sha)}]) {
    check={...check_fixture(),...fields};
    await assert.rejects(validate_check(args));
  }
  check=check_fixture();
  assert.equal(marker(check),stamp);
  await assert.rejects(validate_check({...args,context:{...context,ref:'refs/heads/feature'}}));
  item.name+='wrong';
  await assert.rejects(validate_check(args),/quote_stale/);
});

test('pull request budget stops originate on the matching main target',()=>{
  const pull={...pr,base:{...pr.base,ref:'main',repo:{id:repo_id}},head:{...pr.head,repo:{id:repo_id}}};
  const source={...run,event:'pull_request_target',head_sha:pr.head.sha,pull_requests:[pull]};
  assert.equal(receipt.cost_run(artifact,source,pr),pr.base.sha);
  assert.equal(receipt.cost_run(artifact,{...source,status:'in_progress'},pr),pr.base.sha);
  for (const changed of [{...pull,number:43},{...pull,base:{...pull.base,ref:'feature'}}])
    assert.throws(()=>receipt.cost_run(artifact,{...source,pull_requests:[changed]},pr));
});

test('preflight-only reports have no findings only with matching preflight evidence',()=>{
  const program=`import io,json,sys,zipfile
sys.path.insert(0,'tools/local_review')
from report import claims
base={'commit_id':'head','quote':{'id':'quote'},'blocked_reason':'cost_limit','budget':{}}
for report,preflight,expected in [(base,base,[]),({**base,'findings':[1]},base,[1]),(base,{},None),({**base,'completed_chunks':2},base,None)]:
    out=io.BytesIO()
    with zipfile.ZipFile(out,'w') as z:
        z.writestr('report.json',json.dumps(report)); z.writestr('preflight.json',json.dumps(preflight))
    try: result=claims(out.getvalue(),'head','quote')
    except ValueError: result=None
    assert result==expected`;
  execFileSync('python3',['-c',program]);
});

test('read a hosted review archive larger than a subprocess pipe',()=>{
  const archive=execFileSync('python3',['-c',`import io,json,sys,zipfile
out=io.BytesIO()
with zipfile.ZipFile(out,'w') as archive:
    archive.writestr('report.json',json.dumps({'commit_id':'head','quote':{'id':'quote'},'findings':[{'line':2}]}))
    archive.writestr('padding',bytes(2*1024*1024))
sys.stdout.buffer.write(out.getvalue())`],{maxBuffer:3*1024*1024});
  assert.deepEqual(report_findings(archive,'head','quote'),[{line:2}]);
  assert.throws(()=>report_findings(archive,'wrong','quote'),/report revision or quote mismatch/);
});

test('carry unresolved App findings to a later revision using the original report',()=>{
  const check={...check_fixture(),conclusion:'failure',output:{text:'```json\n'+JSON.stringify(defect)+'\n```'}};
  const review={user:review_bot,id:7,state:'CHANGES_REQUESTED',commit_id:pr.head.sha,body:marker(check)};
  const next={...pr,head:{sha:'d'.repeat(40)}};
  assert.equal(outstanding_findings(next,[review],()=>check)[0].details,defect.findings[0].reason);
  assert.throws(()=>outstanding_findings(next,[review],()=>({...check,app:{id:88}})));
  assert.deepEqual(outstanding_findings(next,[{...review,state:'DISMISSED'}],()=>check),[]);
});

test('a competing App failure blocks admission regardless of review order',()=>{
  const failed={...check_fixture(),conclusion:'failure'};
  assert.throws(()=>receipt.assert_no_conflict([failed],[],pr),/conflicting/);
  const dismissal={state:'DISMISSED',user:review_bot,commit_id:pr.head.sha,body:marker(failed)};
  receipt.assert_no_conflict([failed],[dismissal],pr);
  assert.throws(()=>receipt.assert_no_conflict([failed],[{...dismissal,commit_id:'obsolete'}],pr));
});

test('a request for changes from a deleted account stays outstanding',()=>{
  const review={id:7,user:null,state:'CHANGES_REQUESTED'};
  assert.throws(()=>validation.assert_approval([review],{}),/changes requested/);
});

test('snapshot refuses binary evidence on either side of a change',()=>{
  const original = process.cwd();
  const directory = mkdtempSync(join(tmpdir(), 'savior-binary-review-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c',
    'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', '-c',
    'core.hooksPath=.git/no-hooks', ...args], {cwd:directory, encoding:'utf8'}).trim();
  try {
    process.chdir(directory);
    git('init', '--quiet');
    function commit(content) {
      writeFileSync('input.dat', content);
      git('add', 'input.dat');
      git('commit', '--quiet', '-m', 'fixture');
      return {sha:git('rev-parse', 'HEAD')};
    }
    const before = commit('text before');
    const binary = commit(Buffer.from([65, 0, 66]));
    const after = commit('text after');
    for (const [base, head] of [[before, binary], [binary, after]]) {
      assert.throws(()=>snapshot({base, head}), /^Error: binary evidence: input\.dat$/);
    }
  } finally {
    process.chdir(original);
    rmSync(directory, {recursive:true, force:true});
  }
});

test('historical dispatch titles bind the base used for that run',()=>{
  const priorBase='c'.repeat(40);
  const historical={...run,head_sha:priorBase,display_title:`pr validation #42 ${pr.head.sha} ${priorBase}`};
  assert.equal(receipt.cost_run(artifact,historical,pr),priorBase);
  assert.throws(()=>receipt.cost_run(artifact,{...historical,head_sha:pr.base.sha},pr));
});

test('a narrow index keeps exact lookups and never logs request text',async()=>{
  const tree={...source,available:[...source.paths,...Array.from({length:120},(_,i)=>i+'.js')]};
  const logs=[];
  const ask=reason=>({request:[{path:'11.js',side:'new',reason}]});
  for (const reason of [undefined,'   '])
    await assert.rejects(assess(tree,[claim],()=>ask(reason)),/missing context reason/);
  await assess(tree,[claim],prompt=>{
    const packet=JSON.parse(prompt.split('\n').at(-1));
    if (packet.extra.length) return clean;
    assert.ok(!packet.available.includes('11.js'));
    return ask('private question');
  },line=>logs.push(line));
  assert.match(logs.join(' '),/11\.js/);
  assert.doesNotMatch(logs.join(' '),/private question/);
});

test('the shared deadline limits the last provider call',async()=>{
  let ms=0, round=0;
  const tree={...source,available:[...source.paths,'a','b','c']};
  await assert.rejects(assess(tree,[claim],(_prompt,_instructions,timeout)=>{
    if (round===3) {
      assert.equal(timeout,90_000);
      ms+=timeout;
      return clean;
    }
    ms+=170_000;
    return {request:[{path:['a','b','c'][round++],side:'new',reason:'verify transitive caller'}]};
  },()=>{},{now:()=>ms}),/ten-minute inference deadline/);
});
