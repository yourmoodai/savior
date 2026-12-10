import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {load} from 'js-yaml';

const org_pin = /^(yourmoodai\/(?:code-review-action|\.github))\/(.+)@([0-9a-f]{40})$/i;
const workflow_path = /^\.github\/workflows\/[^/\x00-\x1f]+\.ya?ml$/i;

function reference(uses, kind, owner, revision) {
  if (typeof uses !== 'string') return;
  let file;
  if (uses.startsWith('./')) {
    file = uses.slice(2);
    // Relative steps load from the runner workspace. Relative reusable workflows
    // load from the repository and commit containing the workflow.
    if (kind === 'action') {
      owner = undefined;
      revision = undefined;
    }
  } else {
    const match = org_pin.exec(uses);
    if (!match) return;
    [,owner,file,revision] = match;
    owner = owner.toLowerCase();
    revision = revision.toLowerCase();
  }
  if (kind === 'workflow' && !workflow_path.test(file)) return;
  if (kind === 'action' && owner && (owner !== 'yourmoodai/.github' || !file.startsWith('actions/'))) return;
  if (/[\\\x00-\x1f]/.test(file) || file.split('/').some(part => !part || part === '.' || part === '..'))
    throw Error('invalid workflow dependency path');
  return {owner, revision, file, kind};
}

function dependencies(document, owner, revision) {
  const jobs = field(document, 'jobs') ?? {};
  if (typeof jobs !== 'object' || Array.isArray(jobs)) throw Error('invalid workflow jobs');
  const calls = [];
  for (const job of Object.values(jobs)) calls.push(reference(field(job, 'uses'), 'workflow', owner, revision));
  for (const group of [...Object.values(jobs), field(document, 'runs')]) {
    const steps = field(group, 'steps') ?? [];
    if (!Array.isArray(steps)) throw Error('invalid workflow steps');
    for (const step of steps) calls.push(reference(field(step, 'uses'), 'action', owner, revision));
  }
  return calls.filter(Boolean);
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

  const files = source.paths.filter(path => /^\.github\/(?:workflows\/[^/]+\.ya?ml|actions\/.+\/action\.ya?ml)$/.test(path));
  for (const caller of files) {
    for (const side of ['old','new']) {
      const text = source.read(caller, side);
      if (text === null) continue;
      function children(path, contents, owner, revision) {
        try {
          return dependencies(load(contents), owner, revision);
        } catch (error) {
          if (side === 'new') throw error;
          const reason = error.name === 'YAMLException' ? 'previous workflow is invalid YAML'
            : 'invalid previous workflow: ' + error.message;
          parse_errors.push({caller, side, ...(path !== caller ? {path} : {}), reason});
          return [];
        }
      }
      function missing(path) {
        if (side === 'new') throw Error('missing workflow dependency: ' + path);
        parse_errors.push({caller, side, path, reason:'dependency missing from previous tree'});
      }
      const visited = new Set([caller]);
      const pending = children(caller, text);
      while (pending.length) {
        const {owner, revision, file, kind} = pending.pop();
        const prefix = owner ? register(owner, revision, side) : '';
        let path = prefix + file;
        if (kind === 'action') {
          const manifest = ['action.yml','action.yaml','Dockerfile'].find(name => {
            const candidate = path + '/' + name;
            return owner ? external.has(candidate) : caller_paths.has(candidate) && source.read(candidate, side) !== null;
          });
          if (!manifest) {
            missing(path);
            continue;
          }
          path += '/' + manifest;
        }
        if (visited.has(path)) continue;
        const contents = owner && !external.has(path) ? null : read(path, side);
        if (contents === null || contents === undefined) {
          missing(path);
          continue;
        }
        visited.add(path);
        roots.push({caller, side, path});
        if (!path.endsWith('/Dockerfile')) pending.push(...children(path, contents, owner, revision));
      }
    }
  }
  if (!roots.length && !parse_errors.length) return source;
  return {...source, workflow_roots:roots, workflow_parse_errors:parse_errors,
    available:[...source.available,...external.keys()], read};
}
