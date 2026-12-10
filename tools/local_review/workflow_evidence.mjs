import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {load} from 'js-yaml';

const workflow_pin = /^(yourmoodai\/(?:code-review-action|\.github))\/(\.github\/workflows\/[^/\x00-\x1f]+\.ya?ml)@([0-9a-f]{40})$/i;
const action_pin = /^(yourmoodai\/\.github)\/(actions\/[\w-]+)@([0-9a-f]{40})$/i;

function dependencies(document) {
  const jobs = Object.values(field(document, 'jobs') || {});
  const calls = jobs.map(job => workflow_pin.exec(field(job, 'uses') || '')).filter(Boolean);
  for (const group of [...jobs, field(document, 'runs')]) {
    for (const step of field(group, 'steps') || []) {
      const match = action_pin.exec(field(step, 'uses') || '');
      if (match) {
        match[2] += '/action.yml';
        calls.push(match);
      }
    }
  }
  return calls;
}

function field(mapping,name) {
  const keys=Object.keys(mapping || {}).filter(key=>key.toLowerCase()===name);
  if (keys.length>1) throw Error('ambiguous workflow field: '+name);
  return mapping?.[keys[0]];
}

function github_object(endpoint, repository) {
  return JSON.parse(execFileSync('gh',['api','repos/'+repository+'/git/'+endpoint],{
    encoding:'utf8',timeout:30_000,maxBuffer:8_000_000,
  }));
}

export function workflow_evidence(source, get=github_object) {
  const roots = [];
  const parse_errors=[];
  const revisions = new Map();
  const external = new Map();
  const caller_paths = new Set(source.available);

  function register(repository, revision, side) {
    const prefix = 'github:' + repository + '@' + revision + '/';
    if (!revisions.has(prefix)) {
      if (revisions.size >= 12) throw Error('too many pinned workflow revisions');
      const commit = get('commits/' + revision, repository);
      if (commit.sha !== revision || !/^[0-9a-f]{40}$/.test(commit.tree?.sha)) throw Error('invalid workflow commit');
      const tree = get('trees/' + commit.tree.sha + '?recursive=1', repository);
      if (tree.truncated || tree.sha !== commit.tree.sha) throw Error('incomplete workflow dependency tree');
      const sides = new Set();
      for (const row of tree.tree) {
        if (!['100644','100755'].includes(row.mode) || row.type !== 'blob' || !/^[0-9a-f]{40}$/.test(row.sha)) continue;
        const path = prefix + row.path;
        if (caller_paths.has(path)) throw Error('ambiguous workflow dependency path');
        external.set(path, {repository, oid:row.sha, size:row.size, sides});
      }
      revisions.set(prefix, sides);
    }
    revisions.get(prefix).add(side);
    return prefix;
  }

  function read(path, side) {
    const entry = external.get(path);
    if (!entry) return source.read(path, side);
    if (!entry.sides.has(side)) return null;
    if (entry.text !== undefined) return entry.text;
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > 512*1024) throw Error('workflow evidence exceeds 512 KiB');
    const blob = get('blobs/' + entry.oid, entry.repository);
    const bytes = Buffer.from(blob.content, 'base64');
    const digest = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (blob.encoding !== 'base64' || bytes.length !== entry.size || digest !== entry.oid || bytes.includes(0))
      throw Error('invalid pinned workflow blob');
    entry.text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    return entry.text;
  }

  const files = source.paths.filter(path => /^\.github\/(?:workflows\/[^/]+\.ya?ml|actions\/[^/]+\/action\.ya?ml)$/.test(path));
  for (const caller of files) {
    for (const side of ['old','new']) {
      const text = source.read(caller, side);
      if (text === null) continue;
      let document;
      try { document = load(text); } catch (error) {
        if (side === 'new') throw error;
        parse_errors.push({caller,side,reason:'previous workflow is invalid YAML'});
        continue;
      }
      const visited = new Set();
      const pending = dependencies(document);
      while (pending.length) {
        const [, owner, file, sha] = pending.pop();
        const path = register(owner.toLowerCase(), sha.toLowerCase(), side) + file;
        if (visited.has(path)) continue;
        if (!external.has(path)) throw Error('missing pinned workflow or action');
        visited.add(path);
        roots.push({caller, side, path});
        pending.push(...dependencies(load(read(path, side))));
      }
    }
  }
  if (!roots.length && !parse_errors.length) return source;
  return {...source, workflow_roots:roots, workflow_parse_errors:parse_errors,
    available:[...source.available,...external.keys()], read};
}
