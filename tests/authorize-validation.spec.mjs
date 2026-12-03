import test from 'node:test';
import assert from 'node:assert/strict';
import authorize from '../tools/ci/authorize_validation.cjs';

test('direct dispatch cannot spend against an unrelated revision or write-only actor',async()=>{
  const saved={VALIDATION_PR:process.env.VALIDATION_PR,VALIDATION_TEST:process.env.VALIDATION_TEST};
  const pr={state:'open',draft:false,number:1,user:{id:1,type:'User',login:'maintainer'},
    head:{sha:'head'},base:{ref:'main',sha:'base',repo:{full_name:'org/repo'}},merge_commit_sha:'merge'};
  const context={repo:{owner:'org',repo:'repo'},ref:'refs/heads/main',eventName:'workflow_dispatch',actor:'writer'};
  const github={rest:{pulls:{get:async()=>({data:pr}),listReviews:'reviews'},
    users:{getByUsername:async()=>({data:{type:'User',login:'writer'}})},
    repos:{getCollaboratorPermissionLevel:async({username})=>({data:{role_name:username==='maintainer'?'maintain':'write'}})}},
    paginate:async()=>[]};
  try {
    process.env.VALIDATION_PR='1';process.env.VALIDATION_TEST='unrelated';
    await assert.rejects(authorize({github,context}),/test revision/);
    process.env.VALIDATION_TEST='merge';
    await authorize({github,context});
    delete process.env.VALIDATION_PR;
    await assert.rejects(authorize({github,context}),/requires a pull request/);
    process.env.VALIDATION_TEST='main-sha';
    await authorize({github,context:{...context,sha:'main-sha',eventName:'push'}});
    await assert.rejects(authorize({github,context:{...context,sha:'other',eventName:'push'}}),/requires a pull request/);
    await assert.rejects(authorize({github,context:{...context,sha:'main-sha'}}),/requires a maintainer/);
    delete process.env.VALIDATION_TEST;
    await assert.rejects(authorize({github,context}),/requires a maintainer/);
    await authorize({github,context:{...context,eventName:'push'}});
    await assert.rejects(authorize({github,context:{...context,ref:'refs/heads/feature'}}),/from main/);
  } finally {
    for (const [key,value] of Object.entries(saved)) {
      if (value===undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
});
