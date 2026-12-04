import test from 'node:test';
import assert from 'node:assert/strict';
import gate from '../tools/adversarial_reviewer/author_gate.cjs';

function setup(content, permission = 'write') {
  const refs = [];
  const github = {rest: {pulls:{listReviews:'reviews',listFiles:'files'},repos: {
    getContent: async ({ref}) => {
      refs.push(ref);
      if (content === undefined) throw Object.assign(Error('missing'), {status: 404});
      return {data: {type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64')}};
    },
    getCollaboratorPermissionLevel: async () => ({data: {permission}}),
  }},paginate:async method=>method==='files' ? [{filename:'src/example.rs'}] : []};
  return {github, context: {repo: {owner: 'org', repo: 'repo'}},
    pr: {number:1,state:'open',draft:false,changed_files:1,base: {sha: 'trusted-base',ref:'main',repo:{full_name:'org/repo'}},
      head: {sha: 'untrusted-head'}, user: {id:1,login: 'author',type:'User'}}, refs};
}

test('maintain and admin authors need no human approval; write and bot authors do', async () => {
  for (const role of ['maintain','admin','write','read']) {
    const args=setup('* @author',role);
    assert.equal(await gate(args),['maintain','admin'].includes(role));
    args.pr.user.type='Bot';
    assert.equal(await gate(args),false);
  }
});

function approved(content='* @reviewer') {
  const args=setup(content);
  const reviews=[{id:1,commit_id:'untrusted-head',state:'APPROVED',user:{id:2,login:'reviewer',type:'User'}}];
  args.github.paginate=async method=>method==='reviews' ? reviews : [{filename:'src/example.rs'}];
  args.github.rest.repos.getCollaboratorPermissionLevel=async ({username})=>({data:{role_name:username==='reviewer'?'maintain':'write',permission:'write'}});
  return {...args,reviews};
}

test('outside authors become eligible only after current maintainer ownership approval',async()=>{
  const args=approved();
  assert.equal(await gate(args),true);
  assert.deepEqual(args.refs,['trusted-base']);
  assert.equal(await gate(approved('* @other # @reviewer')),false);
  const team=approved('* @org/team');
  team.github.rest.teams={getMembershipForUserInOrg:async()=>({data:{state:'active'}})};
  assert.equal(await gate(team),true);
  team.github.rest.teams.getMembershipForUserInOrg=async()=>({data:{state:'pending'}});
  assert.equal(await gate(team),false);
});

test('stale, dismissed, self, and write-only approvals cannot authorize costly work',async()=>{
  for (const patch of [{commit_id:'old'},{state:'DISMISSED'},{state:'CHANGES_REQUESTED'},
    {user:{id:1,login:'author',type:'User'}},{user:{id:2,login:'reviewer',type:'Bot'}}]) {
    const args=approved();Object.assign(args.reviews[0],patch);
    assert.equal(await gate(args),false);
  }
  const args=approved();
  args.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'write'}});
  assert.equal(await gate(args),false);
  assert.equal(await gate({...setup(undefined),bootstrap:'@author'}),false);
});

test('API failures cannot enable bootstrap authorization', async () => {
  const args = approved();
  args.github.rest.repos.getContent = async () => {throw Object.assign(Error('forbidden'), {status: 403});};
  await assert.rejects(gate({...args, bootstrap: '@owner'}), /forbidden/);
});

test('incomplete file inventory and missing permissions fail closed',async()=>{
  const args=approved();args.pr.changed_files=2;
  await assert.rejects(gate(args),/incomplete changed files/);
  args.github.rest.repos.getCollaboratorPermissionLevel=async()=>{throw Object.assign(Error('unavailable'),{status:503});};
  await assert.rejects(gate(args),/unavailable/);
});
