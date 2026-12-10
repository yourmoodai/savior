import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {FAILSAFE_SCHEMA, load} from 'js-yaml';

const org_pin = /^(yourmoodai\/(?:artifact-store-action|code-review-action|\.github))\/([^\x00-\x1f]+)@([0-9a-f]{40})$/i;
const workflow_path = /^\.github\/workflows\/[^/\x00-\x1f]*\.ya?ml$/;

const action_manifest = /(?:^|\/)action\.ya?ml$/;

class InvalidDeclaration extends Error {}

function declarations(document, kind, on_error) {
  function decode(operation) {
    try { return operation(); }
    catch (error) { on_error(error); }
  }
  const references = {workflow:new Set(), action:new Set()};
  const sequences = new Set();
  function add(kind, uses) {
    if (typeof uses === 'string') references[kind].add(uses);
  }
  const groups = new Set(), seen_steps = new Set();
  if (kind === 'workflow') {
    const jobs = field(document,'jobs') ?? {};
    if (typeof jobs !== 'object' || Array.isArray(jobs)) throw new InvalidDeclaration('invalid workflow jobs');
    for (const job of Object.values(jobs)) groups.add(job);
    for (const job of groups) decode(()=>add('workflow',field(job,'uses')));
  } else {
    const runs = field(document,'runs');
    const runtime = field(runs,'using');
    if (typeof runtime === 'string' && runtime.toLowerCase() === 'composite') groups.add(runs);
  }
  for (const group of groups) decode(()=>{
    const steps=field(group,'steps') ?? [];
    if (!Array.isArray(steps)) throw new InvalidDeclaration('invalid workflow steps');
    if (sequences.has(steps)) return;
    sequences.add(steps);
    for (const step of steps) {
      if (seen_steps.has(step)) continue;
      seen_steps.add(step);
      decode(()=>add('action',field(step,'uses')));
    }
  });
  return Object.entries(references).flatMap(([kind, values]) =>
    [...values].map(uses => ({kind, uses})));
}

function field(mapping,name) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return;
  const keys=Object.keys(mapping).filter(key=>key.toLowerCase()===name);
  if (keys.length>1) throw new InvalidDeclaration('ambiguous workflow field: '+name);
  return keys.length ? mapping[keys[0]] : undefined;
}

function github_object(endpoint, repository, timeout) {
  return JSON.parse(execFileSync('gh',['api','repos/'+repository+'/git/'+endpoint],{
    encoding:'utf8',timeout,maxBuffer:8_000_000,
  }));
}

export function workflow_evidence(source, get=github_object) {
  const roots = [];
  const root_edges = new Set();
  const mandatory_sources = new Set();
  let mandatory_bytes = 0;
  function include_root(caller,side,path,text) {
    const source_key=JSON.stringify([path,side]);
    if (!mandatory_sources.has(source_key)) {
      mandatory_bytes+=Buffer.byteLength(text);
      if (mandatory_bytes>1024*1024 || mandatory_sources.size>=256) // 1 MiB before numbering.
        throw Error('review incomplete: mandatory workflow evidence exceeds collection limit');
      mandatory_sources.add(source_key);
    }
    const edge=JSON.stringify([caller,side,path]);
    if (!root_edges.has(edge)) {
      if (root_edges.size>=4096) throw Error('review incomplete: too many workflow dependencies');
      root_edges.add(edge);
      roots.push({caller,side,path});
    }
  }
  const parse_errors=[];
  const revisions = new Map();
  const referenced_sides = new Map();
  const external = new Map();
  const indexes = new Map();
  const incomplete = new Set();
  const allowances = new Map();
  function request(endpoint, repository, group, bytes=0) {
    if (!allowances.has(group)) {
      allowances.set(group,{requests:64,bytes:2*1024*1024,ms:30_000}); // 2 MiB per graph.
    }
    const allowance=allowances.get(group);
    if (allowance.requests===0 || bytes>allowance.bytes || allowance.ms<1)
      throw Error('review incomplete: workflow collection limit reached');
    allowance.requests--;
    allowance.bytes-=bytes;
    const start=performance.now();
    try { return get(endpoint,repository,Math.max(1,Math.floor(allowance.ms))); }
    catch (error) {
      if (error.code==='ENOBUFS') throw Error('review incomplete: workflow response exceeds collection limit');
      if (error.code==='ETIMEDOUT') throw Error('review incomplete: workflow collection timed out');
      throw error;
    } finally {
      allowance.ms-=performance.now()-start;
      if (allowance.ms<=0) throw Error('review incomplete: workflow collection timed out');
    }
  }
  const blobs = new Map();
  const budgets = new Map();
  const caller_paths = new Set(source.available);

  function register(repository, revision, side) {
    const prefix = 'github:' + repository + '@' + revision + '/';
    if (!referenced_sides.has(prefix)) referenced_sides.set(prefix,new Set());
    referenced_sides.get(prefix).add(side);
    if (revisions.has(prefix)) return prefix;
    if (!budgets.has(side)) budgets.set(side,new Set());
    const budget = budgets.get(side);
    if (!budget.has(prefix) && budget.size >= 12) throw Error('review incomplete: too many pinned workflow revisions');
    budget.add(prefix);
    load_tree(prefix,repository,revision,side);
    return prefix;
  }

  function load_tree(prefix,repository,revision,group) {
    const commit = request('commits/' + revision, repository,group);
    if (commit.sha !== revision || !/^[0-9a-f]{40}$/.test(commit.tree?.sha)) throw Error('invalid workflow commit');
    const tree = request('trees/' + commit.tree.sha + '?recursive=1', repository,group);
    if (tree.truncated) throw Error('incomplete workflow dependency tree: response truncated');
    if (tree.truncated !== false || tree.sha !== commit.tree.sha) throw Error('incomplete workflow dependency tree');
    const sides = referenced_sides.get(prefix);
    const entries = new Map();
    const used=indexes.get(group) || {count:0,bytes:0};
    let bytes=0;
    for (const row of tree.tree) {
      if (row.mode === '040000' && row.type === 'tree') continue;
      if (!/^[0-9a-f]{40}$/.test(row.sha)) throw Error('invalid workflow tree entry');
      if ((['100644','100755','120000'].includes(row.mode) && row.type !== 'blob') ||
          (row.mode === '160000' && row.type !== 'commit')) throw Error('invalid workflow tree entry');
      const path = prefix + row.path;
      bytes+=Buffer.byteLength(path)+row.sha.length;
      if (used.bytes+bytes>1024*1024 || used.count+entries.size>=4096) // 1 MiB of indexed paths per graph.
        throw Error('review incomplete: workflow tree index exceeds collection limit');
      if (caller_paths.has(path) || entries.has(path)) throw Error('ambiguous workflow dependency path');
      entries.set(path, {repository, oid:row.sha, size:row.size, sides, mode:row.mode});
    }
    indexes.set(group,{bytes:used.bytes+bytes,count:used.count+entries.size});
    for (const [path,entry] of entries) external.set(path,entry);
    revisions.set(prefix, sides);
  }

  function read(path, side) {
    const entry = external.get(path);
    if (!entry) {
      try { return source.read(path, side); }
      catch (error) {
        if (error.code === 'ENOBUFS' || error.code === 'ETIMEDOUT')
          throw Error('review incomplete: local workflow read exceeded its limit');
        throw error;
      }
    }
    if (!entry.sides.has(side)) {
      if (incomplete.has(side)) throw Error('review incomplete: workflow reachability unknown on '+side+' side');
      return null;
    }
    if (!['100644','100755'].includes(entry.mode)) throw Error('unsupported workflow dependency mode: '+path);
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > 512*1024) throw Error('workflow evidence exceeds 512 KiB');
    const key = entry.repository + '/' + entry.oid + '/' + entry.size;
    if (blobs.has(key)) return blobs.get(key);
    blobs.set(key,load_blob(entry,side));
    return blobs.get(key);
  }

  function load_blob(entry,group) {
    const blob = request('blobs/' + entry.oid, entry.repository,group,entry.size);
    const bytes = Buffer.from(blob.content, 'base64');
    const digest = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (blob.encoding !== 'base64' || bytes.length !== entry.size || digest !== entry.oid || bytes.includes(0))
      throw Error('invalid pinned workflow blob');
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }

  const workspace = [];
  let workspace_bytes = 0, diagnostic_bytes = 0;
  const files = source.paths.filter(path=>workflow_path.test(path) || action_manifest.test(path));
  // Resolve the proposed graph before traversing its historical counterparts.
  for (const side of ['new','old']) for (const caller of files) {
    const initial = read(caller, side);
    if (initial === null) continue;
    const pending = [];
    if (workflow_path.test(caller)) pending.push({path:caller,text:initial,kind:'workflow'});
    if (action_manifest.test(caller)) pending.push({path:caller,text:initial,kind:'action'});
    const visited = new Set(), diagnostics = new Set();

    function issue(path, reason) {
      const entry = {caller, side, ...(path !== caller ? {path} : {}), reason};
      const key = JSON.stringify(entry);
      if (diagnostics.has(key)) return;
      diagnostic_bytes += Buffer.byteLength(key) + 1;
      if (diagnostic_bytes > 65536) // 64 KiB across historical diagnostics.
        throw Error('review incomplete: workflow diagnostics exceed collection limit');
      diagnostics.add(key);
      parse_errors.push(entry);
    }

    function previous_error(path, error) {
      if (side === 'new' || !(error instanceof InvalidDeclaration || error.name === 'YAMLException')) throw error;
      incomplete.add(side);
      issue(path, error.name === 'YAMLException' ? 'previous workflow is invalid YAML' : error.message);
    }

    function invalid_target(path, reason) {
      if (side === 'new') throw Error(reason);
      issue(path, reason);
    }

    while (pending.length) {
      const node = pending.pop();
      const identity = node.kind + ':' + node.path;
      if (visited.has(identity)) continue;
      visited.add(identity);
      let refs;
      try {
        const text = node.text ?? read(node.path,side);
        refs = declarations(load(text,{schema:FAILSAFE_SCHEMA}),node.kind,error => previous_error(node.path,error));
      } catch (error) {
        previous_error(node.path,error);
        continue;
      }
      for (const {kind, uses} of refs) {
        let {owner, revision} = node;
        let file, prefix = '';
        if (kind === 'action' && uses.startsWith('./')) {
          // Only the running job knows which checkout and preceding steps populated its workspace.
          const row = {caller, side, path:node.path, uses};
          workspace_bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
          if (workspace_bytes > 65536) // 64 KiB of literal workspace declarations.
            throw Error('review incomplete: workspace declarations exceed collection limit');
          workspace.push(row);
          continue;
        }
        if (uses.startsWith('./') && kind==='workflow') {
          file = uses.slice(2);
          if (!workflow_path.test(file)) continue;
          if (owner) prefix = register(owner,revision,side);
        } else {
          const match = org_pin.exec(uses);
          if (!match) continue;
          [,owner,file,revision] = match;
          owner = owner.toLowerCase(); revision = revision.toLowerCase();
          if (kind==='workflow' && !workflow_path.test(file)) continue;
          if (kind==='action') {
            // The runner treats trailing and repeated directory separators as the same directory.
            file = file.split('/').filter(part=>part && part!=='.').join('/');
            const shared=owner==='yourmoodai/.github' && file.startsWith('actions/');
            const cache=owner==='yourmoodai/artifact-store-action' && ['restore','save','cargo-chef'].includes(file);
            if (!shared && !cache) continue;
          }
          if (file.split('/').some(part=>!part || part==='.' || part==='..') || /[\\\x00-\x1f]/.test(file)) {
            invalid_target(node.path,'invalid workflow dependency path');
            continue;
          }
          prefix = register(owner,revision,side);
        }
        let path = prefix + file;
        let ancestor = prefix;
        for (const part of file.split('/')) {
          ancestor += part;
          const mode = prefix ? external.get(ancestor)?.mode : source.mode?.(ancestor,side);
          if (mode && !['100644','100755'].includes(mode))
            throw Error('unsupported workflow dependency mode: '+ancestor);
          ancestor += '/';
        }
        if (kind==='action') {
          const manifest=['action.yml','action.yaml','Dockerfile','dockerfile'].find(name=>external.has(path+'/'+name));
          if (!manifest) {
            invalid_target(path,'missing workflow dependency: '+path);
            continue;
          }
          path += '/'+manifest;
        }
        const text = !prefix || external.has(path) ? read(path,side) : null;
        if (text === null) {
          invalid_target(path,'missing workflow dependency: '+path);
          continue;
        }
        include_root(caller,side,path,text);
        if (!/(^|\/)dockerfile$/i.test(path)) pending.push({path,text,owner,revision,kind});
      }
    }
  }
  if (!roots.length && !parse_errors.length && !workspace.length) return source;
  return {...source, workflow_roots:roots, workflow_parse_errors:parse_errors, workspace_actions:workspace,
    caller_available:source.available, available:[...source.available,...external.keys()], read};
}
