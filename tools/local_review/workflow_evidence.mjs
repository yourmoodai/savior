import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {load} from 'js-yaml';

const repository = 'yourmoodai/code-review-action';
const pinned = /^yourmoodai\/code-review-action\/(\.github\/workflows\/[^/\x00-\x1f]+\.ya?ml)@([0-9a-f]{40})$/i;

function field(mapping,name) {
  const keys=Object.keys(mapping || {}).filter(key=>key.toLowerCase()===name);
  if (keys.length>1) throw Error('ambiguous workflow field: '+name);
  return mapping?.[keys[0]];
}

function github_object(endpoint) {
  return JSON.parse(execFileSync('gh',['api','repos/'+repository+'/git/'+endpoint],{
    encoding:'utf8',timeout:30_000,maxBuffer:8_000_000,
  }));
}

export function workflow_evidence(source, get=github_object) {
  const roots = [];
  const parse_errors=[];
  const revisions = new Map();
  const external = new Map();
  for (const caller of source.paths.filter(p=>/^\.github\/workflows\/[^/]+\.ya?ml$/.test(p))) {
    for (const side of ['old','new']) {
      const text=source.read(caller,side);
      if (text===null) continue;
      let workflow_data;
      try { workflow_data=load(text); } catch(error) {
        if (side==='new') throw error;
        parse_errors.push({caller,side,reason:'previous workflow is invalid YAML'});
        continue;
      }
      for (const job of Object.values(field(workflow_data,'jobs') || {})) {
        const uses=field(job,'uses');
        const match=typeof uses==='string' && pinned.exec(uses);
        if (!match) continue;
        const workflow=match[1],revision=match[2].toLowerCase();
        const prefix='github:'+repository+'@'+revision+'/';
        if (!revisions.has(revision)) {
          if (revisions.size>=4) throw Error('too many pinned workflow revisions');
          const commit=get('commits/'+revision);
          if (commit.sha!==revision || !/^[0-9a-f]{40}$/.test(commit.tree?.sha)) throw Error('invalid workflow commit');
          const tree=get('trees/'+commit.tree.sha+'?recursive=1');
          if (tree.truncated || tree.sha!==commit.tree.sha) throw Error('incomplete workflow dependency tree');
          const sides=new Set();
          const caller_paths=new Set(source.available);
          for (const row of tree.tree) {
            if (!['100644','100755'].includes(row.mode) || row.type!=='blob' ||
                !/^(?:\.github\/workflows\/|reviewer\/)/.test(row.path) || !/^[0-9a-f]{40}$/.test(row.sha)) continue;
            const path=prefix+row.path;
            if (caller_paths.has(path)) throw Error('ambiguous workflow dependency path');
            external.set(path,{oid:row.sha,size:row.size,sides});
          }
          revisions.set(revision,sides);
        }
        const path=prefix+workflow;
        if (!external.has(path)) throw Error('missing pinned reusable workflow');
        revisions.get(revision).add(side);
        roots.push({caller,side,path});
      }
    }
  }
  if (!roots.length && !parse_errors.length) return source;
  return {...source,workflow_roots:roots,workflow_parse_errors:parse_errors,available:[...source.available,...external.keys()],
    read(path,side) {
      const entry=external.get(path);
      if (!entry) return source.read(path,side);
      if (!entry.sides.has(side)) return null;
      if (entry.text!==undefined) return entry.text;
      if (!Number.isSafeInteger(entry.size) || entry.size<0 || entry.size>512*1024) throw Error('workflow evidence exceeds 512 KiB');
      const blob=get('blobs/'+entry.oid);
      const bytes=Buffer.from(blob.content,'base64');
      const digest=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
      if (blob.encoding!=='base64' || bytes.length!==entry.size || digest!==entry.oid || bytes.includes(0))
        throw Error('invalid pinned workflow blob');
      entry.text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      return entry.text;
    }};
}
