import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {posix} from 'node:path';
import {FAILSAFE_SCHEMA, load} from 'js-yaml';

const org_pin = /^(yourmoodai\/(?:artifact-store-action|code-review-action|\.github))\/(.+)@([0-9a-f]{40})$/i;
const workflow_path = /^\.github\/workflows\/[^/\x00-\x1f]+\.ya?ml$/i;

const action_manifest = /(?:^|\/)action\.ya?ml$/i;
const checkout_action = /^(?:actions\/checkout|yourmoodai\/\.github\/actions\/checkout)@/i;

class CollectionLimit extends Error {}

function declarations(document, on_error) {
  function decode(operation) {
    try { return operation(); }
    catch (error) { on_error(error); }
  }
  const jobs = field(document, 'jobs') ?? {};
  if (typeof jobs !== 'object' || Array.isArray(jobs)) throw Error('invalid workflow jobs');
  const references = new Map();
  const sequences = new Set();
  function add(kind, uses, step) {
    if (typeof uses !== 'string') return;
    const ref={kind,uses};
    if (step && checkout_action.test(uses)) {
      const options=field(step,'with');
      const repo=field(options,'repository'), rev=field(options,'ref');
      if (typeof repo==='string' && typeof rev==='string') {
        ref.checkout_repo=repo;
        ref.checkout_ref=rev;
      }
    }
    references.set(JSON.stringify(ref),ref);
  }
  const groups=new Set(Object.values(jobs));
  const seen_steps=new Set();
  for (const job of groups) decode(()=>add('workflow',field(job,'uses')));
  groups.add(decode(()=>field(document,'runs')));
  for (const group of groups) decode(()=>{
    const steps=field(group,'steps') ?? [];
    if (!Array.isArray(steps)) throw Error('invalid workflow steps');
    if (sequences.has(steps)) return;
    sequences.add(steps);
    for (const step of steps) {
      if (seen_steps.has(step)) continue;
      seen_steps.add(step);
      decode(()=>add('action',field(step,'uses'),step));
    }
  });
  return references.values();
}

function field(mapping,name) {
  const keys=Object.keys(mapping || {}).filter(key=>key.toLowerCase()===name);
  if (keys.length>1) throw Error('ambiguous workflow field: '+name);
  return mapping?.[keys[0]];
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
        throw new CollectionLimit('review incomplete: mandatory workflow evidence exceeds collection limit');
      mandatory_sources.add(source_key);
    }
    const edge=JSON.stringify([caller,side,path]);
    if (!root_edges.has(edge)) {
      if (root_edges.size>=4096) throw new CollectionLimit('review incomplete: too many workflow dependencies');
      root_edges.add(edge);
      roots.push({caller,side,path});
    }
  }
  const parse_errors=[];
  const revisions = new Map();
  const referenced_sides = new Map();
  const failed = new Map();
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
      throw new CollectionLimit('review incomplete: workflow collection limit reached');
    allowance.requests--;
    allowance.bytes-=bytes;
    const start=performance.now();
    try { return get(endpoint,repository,Math.max(1,Math.floor(allowance.ms))); }
    catch (error) {
      if (error.code==='ENOBUFS') throw new CollectionLimit('review incomplete: workflow response exceeds collection limit');
      if (error.code==='ETIMEDOUT') throw new CollectionLimit('review incomplete: workflow collection timed out');
      throw error;
    } finally {
      allowance.ms-=performance.now()-start;
      if (allowance.ms<=0) throw new CollectionLimit('review incomplete: workflow collection timed out');
    }
  }
  const blobs = new Map();
  const budgets = new Map();
  const contains = source.contains || ((path,side) => source.read(path,side) !== null);
  const caller_paths = new Set(source.available);

  function register(repository, revision, side, possible) {
    const prefix = 'github:' + repository + '@' + revision + '/';
    if (!referenced_sides.has(prefix)) referenced_sides.set(prefix,new Set());
    referenced_sides.get(prefix).add(side);
    if (revisions.has(prefix)) return prefix;
    const group = side + (possible ? ':candidate' : ':declared');
    if (!budgets.has(group)) budgets.set(group,new Set());
    const budget = budgets.get(group);
    if (!budget.has(prefix) && budget.size >= 12) throw new CollectionLimit('review incomplete: too many pinned workflow revisions');
    budget.add(prefix);
    const attempt = group + ':' + prefix;
    if (failed.has(attempt)) throw failed.get(attempt);
    try { load_tree(prefix,repository,revision,group); }
    catch (error) { failed.set(attempt,error); throw error; }
    return prefix;
  }

  function load_tree(prefix,repository,revision,group) {
    const commit = request('commits/' + revision, repository,group);
    if (commit.sha !== revision || !/^[0-9a-f]{40}$/.test(commit.tree?.sha)) throw Error('invalid workflow commit');
    const tree = request('trees/' + commit.tree.sha + '?recursive=1', repository,group);
    if (tree.truncated || tree.sha !== commit.tree.sha) throw Error('incomplete workflow dependency tree');
    const sides = referenced_sides.get(prefix);
    const entries = new Map();
    const used=indexes.get(group) || {count:0,bytes:0};
    let bytes=0;
    for (const row of tree.tree) {
      if (!['100644','100755'].includes(row.mode) || row.type !== 'blob' || !/^[0-9a-f]{40}$/.test(row.sha)) continue;
      const path = prefix + row.path;
      bytes+=Buffer.byteLength(path)+row.sha.length;
      if (used.bytes+bytes>1024*1024 || used.count+entries.size>=4096) // 1 MiB of indexed paths per graph.
        throw new CollectionLimit('review incomplete: workflow tree index exceeds collection limit');
      if (caller_paths.has(path) || entries.has(path)) throw Error('ambiguous workflow dependency path');
      entries.set(path, {repository, oid:row.sha, size:row.size, sides});
    }
    indexes.set(group,{bytes:used.bytes+bytes,count:used.count+entries.size});
    for (const [path,entry] of entries) external.set(path,entry);
    revisions.set(prefix, sides);
  }

  function read(path, side, possible=false) {
    const entry = external.get(path);
    if (!entry) return source.read(path, side);
    if (!entry.sides.has(side)) {
      if (incomplete.has(side)) throw Error('review incomplete: workflow reachability unknown on '+side+' side');
      return null;
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > 512*1024) throw Error('workflow evidence exceeds 512 KiB');
    const key = entry.repository + '/' + entry.oid + '/' + entry.size;
    if (blobs.has(key)) return blobs.get(key);
    const group=side+(possible ? ':candidate' : ':declared');
    const attempt=group+':blob:'+key;
    if (failed.has(attempt)) throw failed.get(attempt);
    try { blobs.set(key,load_blob(entry,group)); }
    catch (error) { failed.set(attempt,error); throw error; }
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
  const candidates = new Map();
  let candidate_bytes = 0;
  const truncated = new Set();
  let speculative_reads = 0;
  let diagnostic_bytes = 0;
  let required_diagnostic_bytes = 0;
  const workspace_bytes = new Map();
  const files = source.paths.filter(path=>workflow_path.test(path) || action_manifest.test(path));
  // Resolve the proposed graph before traversing its historical counterparts.
  for (const side of ['new','old']) for (const caller of files) {
    const initial = source.read(caller, side);
    if (initial === null) continue;
    const pending = [{path:caller, text:initial, possible:false}];
    const visited = new Set(), catalogued = new Set();
    const diagnostics = new Set();
    const trees = new Map([['',{}]]);
    const checkouts = new Map(), attempted_checkouts = new Set();
    let has_workspace_action = false;

    function candidate(path) {
      const row = {caller,side,path};
      const key = JSON.stringify(row);
      if (candidates.has(key)) return true;
      const size = Buffer.byteLength(key) + 1;
      if (candidate_bytes + size > 65536) { // 64 KiB for all caller-to-candidate relationships.
        truncated.add(caller);
          incomplete.add(side);
        return false;
      }
      candidate_bytes += size;
      candidates.set(key,row);
      return true;
    }
    function catalog(prefix, owner, revision) {
      if (!has_workspace_action || catalogued.has(prefix)) return;
      catalogued.add(prefix);
      const paths = prefix ? external.keys() : caller_paths;
      for (const path of paths) {
        if (prefix && !path.startsWith(prefix)) continue;
        const local = path.slice(prefix.length);
        if (!action_manifest.test(local) && !/(^|\/)dockerfile$/i.test(local)) continue;

        if (!prefix && !contains(path,side)) continue;
        if (!candidate(path)) break;
        if (action_manifest.test(local)) pending.push({path,owner,revision,possible:true});
      }
    }
    function index(owner, revision, possible) {
      const prefix = register(owner, revision, side, possible);
      trees.set(prefix,{owner,revision});
      catalog(prefix,owner,revision);
      return prefix;
    }
    function issue(path, reason, possible=false) {
      incomplete.add(side);
      const entry = {caller,side,...(path!==caller?{path}:{}),reason};
      if (possible) entry.possible = true;
      const identity = JSON.stringify(entry);
      if (diagnostics.has(identity)) return;
      if (possible) {
        const size = Buffer.byteLength(identity) + 1;
        if (diagnostic_bytes + size > 8192) { // 8 KiB across all optional diagnostics.
          truncated.add(caller);
          incomplete.add(side);
          return;
        }
        diagnostic_bytes += size;
      } else {
        required_diagnostic_bytes+=Buffer.byteLength(identity)+1;
        if (required_diagnostic_bytes>65536) // 64 KiB of historical diagnostics.
          throw new CollectionLimit('review incomplete: workflow diagnostics exceed collection limit');
      }
      diagnostics.add(identity);
      parse_errors.push(entry);
    }

    function optional_checkouts() {
      if (!has_workspace_action) return;
      for (const [key, [repo, sha]] of checkouts) {
        checkouts.delete(key);
        if (attempted_checkouts.has(key)) continue;
        attempted_checkouts.add(key);
        try { index(repo,sha,true); } catch (error) {
          if (error instanceof CollectionLimit) truncated.add(caller);
          issue('github:'+repo+'@'+sha,'optional checkout tree unavailable',true);
        }
      }
    }
    while (pending.length) {
      const node = pending.pop();
      const visit = JSON.stringify([node.path,node.possible]);
      if (visited.has(visit)) continue;
      visited.add(visit);
      if (node.possible && speculative_reads >= 8) {
        truncated.add(caller);
        incomplete.add(side);
        continue;
      }
      if (node.possible) speculative_reads++;
      let refs;
      try {
        const text = node.text ?? read(node.path,side,node.possible);
        if (text===null && node.possible) continue;
        refs = declarations(load(text,{schema:FAILSAFE_SCHEMA}),error=>{
          if (side==='new' && !node.possible) throw error;
          issue(node.path,error.message,node.possible);
        });
      } catch (error) {
        if (!node.possible && (side==='new' || error instanceof CollectionLimit)) throw error;
        issue(node.path, side==='old' && error.name==='YAMLException' ? 'previous workflow is invalid YAML' : error.message,node.possible);
        continue;
      }
      for (const {kind,uses,checkout_repo,checkout_ref} of refs) {
        try {
          let {owner,revision} = node;
          let file, prefix = '';
          if (kind==='action' && uses.startsWith('./')) {
            // Checkout order, conditions and shell steps can change workspace contents.
            // Index declarations as possible sources without attesting runtime provenance.
            const row={caller,side,path:node.path,uses,possible:node.possible};
            const pool=side+(node.possible?':candidate':':declared');
            const size=(workspace_bytes.get(pool)||0)+Buffer.byteLength(JSON.stringify(row))+1;
            if (size>65536) { // 64 KiB of declarations per side and provenance.
              if (!node.possible) throw new CollectionLimit('review incomplete: workspace declarations exceed collection limit');
              truncated.add(caller);
              incomplete.add(side);
              continue;
            }
            workspace_bytes.set(pool,size);
            workspace.push(row);
            if (!has_workspace_action) {
              has_workspace_action = true;
              optional_checkouts();
              for (const [ref,tree] of trees) catalog(ref,tree.owner,tree.revision);
            }
            continue;
          }
          if (kind==='action' && checkout_action.test(uses)) {
            if (/^yourmoodai\/(?:artifact-store-action|code-review-action|\.github)$/i.test(checkout_repo) && /^[0-9a-f]{40}$/i.test(checkout_ref)) {
              checkouts.set(checkout_repo+'@'+checkout_ref,[checkout_repo.toLowerCase(),checkout_ref.toLowerCase()]);
              optional_checkouts();
            }
          }
          if (uses.startsWith('./') && kind==='workflow') {
            file = posix.normalize(uses.slice(2));
            if (!workflow_path.test(file)) continue;
            if (owner) prefix = index(owner,revision,node.possible);
          } else {
            const match = org_pin.exec(uses);
            if (!match) continue;
            [,owner,file,revision] = match;
            owner = owner.toLowerCase(); revision = revision.toLowerCase();
            if (kind==='workflow' && !workflow_path.test(file)) continue;
            if (kind==='action') {
              const shared=owner==='yourmoodai/.github' && file.startsWith('actions/');
              const cache=owner==='yourmoodai/artifact-store-action' && ['restore','save','cargo-chef'].includes(file);
              if (!shared && !cache) continue;
            }
            if (file.split('/').some(part=>!part || part==='.' || part==='..') || /[\\\x00-\x1f]/.test(file))
              throw Error('invalid workflow dependency path');
            prefix = index(owner,revision,node.possible);
          }
          let path = prefix + file;
          if (kind==='action') {
            const manifest=['action.yml','action.yaml','Dockerfile','dockerfile'].find(name=>external.has(path+'/'+name));
            if (!manifest) throw Error('missing workflow dependency: '+path);
            path += '/'+manifest;
          }
          const exists = prefix ? external.has(path) : caller_paths.has(path) && source.read(path,side)!==null;
          if (!exists) {
            if (side==='new' && !node.possible) throw Error('missing workflow dependency: '+path);
            issue(path,'dependency missing from '+side+' tree',node.possible);
            continue;
          }
          if (node.possible) {
            if (!candidate(path)) continue;
          } else include_root(caller,side,path,read(path,side));
          if (!/(^|\/)dockerfile$/i.test(path)) pending.push({path,owner,revision,possible:node.possible});
        } catch (error) {
          if (!node.possible && (side==='new' || error instanceof CollectionLimit)) throw error;
          if (error instanceof CollectionLimit) truncated.add(caller);
          issue(node.path,error.message,node.possible);
        }
      }
    }
  }
  if (!roots.length && !parse_errors.length && !workspace.length) return source;
  return {...source, workflow_roots:roots, workflow_parse_errors:parse_errors, workspace_actions:workspace,
    workspace_candidates:[...candidates.values()], workflow_index_truncated:[...truncated], caller_available:source.available, available:[...source.available,...external.keys()], read};
}
