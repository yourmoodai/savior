import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as yaml from 'js-yaml';
import approval from '../tools/adversarial_reviewer/approval.cjs';
import scope from '../tools/adversarial_reviewer/scope.cjs';
import publish from '../tools/adversarial_reviewer/publish.cjs';
import {applicable} from '../tools/adversarial_reviewer/codeowners.cjs';
import status from '../tools/adversarial_reviewer/status.cjs';

const head = 'a'.repeat(40);
const command = `/savior review skip ${head}`;
function fixture() {
  const comment = {id:42,body:command,user:{id:7,type:'User',login:'owner'},created_at:'now',updated_at:'now'};
  const pr = {number:5,state:'open',draft:false,user:{login:'owner',type:'User'},head:{sha:head},changed_files:1,
    base:{sha:'base',ref:'main',repo:{full_name:'org/repo'}}};
  const quote = {schema:3,projection_informational:true,next_call_reserved_nanodollars:3e9,
    id:'b'.repeat(64),binding:{repository:'org/repo',pr:5,head,base:'base'},blocked_reason:'cost_limit',projected_nanodollars:134e9,
    policy:{repository:'org/repo',pr:5,utc_day:'2026-11-12',pr_limit_nanodollars:2e9,daily_limit_nanodollars:5e9,pr_remaining_nanodollars:2e9,daily_remaining_nanodollars:5e9}};
  const artifact = {id:8,name:`review-cost-block-5-${head}-${quote.id}`,expired:false,size_in_bytes:100,workflow_run:{id:6}};
  const run = {repository:{full_name:'org/repo'},path:'.github/workflows/adversarial-review.yml',event:'workflow_dispatch',head_branch:'main'};
  const comments = [], reviews = [], created = [], refs = [], outputs = {}, summaries = [];
  const context = {repo:{owner:'org',repo:'repo'},runId:9,eventName:'issue_comment',payload:{action:'created',
    repository:{default_branch:'main'},issue:{number:5,pull_request:{}},comment:structuredClone(comment)}};
  const github = {rest:{
    pulls:{get:async()=>({data:structuredClone(pr)}),listReviews:'reviews',listFiles:'files',createReview:async r=>{
      created.push(r); reviews.push({...r,body:r.body,state:'APPROVED',user:{login:'github-actions[bot]',type:'Bot'}});
    }},
    repos:{getCollaboratorPermissionLevel:async()=>({data:{permission:'admin'}}),
      getContent:async({ref})=>{refs.push(ref);return {data:{type:'file',encoding:'base64',content:Buffer.from('* @owner').toString('base64')}};}},
    issues:{getComment:async()=>({data:structuredClone(comment)}),listComments:'comments',
      createComment:async c=>comments.push({...c,id:comments.length+1,user:{login:'github-actions[bot]',type:'Bot'}}),
      updateComment:async c=>Object.assign(comments.find(x=>x.id===c.comment_id),c)},
    actions:{listArtifactsForRepo:'artifacts',getWorkflowRun:async()=>({data:run}),downloadArtifact:async()=>({data:Buffer.from('archive')})}},
    paginate:async method=>structuredClone(method==='artifacts' ? [artifact] : method==='reviews' ? reviews : method==='files' ? [{filename:'src/a.js'}] : comments)};
  const core = {notice:()=>{},setOutput:(k,v)=>{outputs[k]=v;},setFailed:()=>{outputs.failed=true;},
    summary:{addRaw:s=>{summaries.push(s);return {write:async()=>{}};}}};
  return {github,context,pr,quote,comment,artifact,run,comments,refs,outputs,core,summaries,reviews,created,decode:()=>quote};
}

test('only skip with a full SHA is accepted; spending increases are removed',()=>{
  assert.deepEqual(approval.parse(command),{head});
  for (const body of [`/savior review approve ${'a'.repeat(64)} max-usd=99`, '/savior review skip abc',command+'\nextra','x'.repeat(10000)]) {
    assert.throws(()=>approval.parse(body),/invalid_approval_command/);
  }
});

test('admin author can waive recorded cost block once without inference',async()=>{
  const f=fixture();
  await approval.from_comment(f);
  await approval.from_comment(f);
  assert.equal(f.created.length,1);
  assert.equal(f.created[0].event,'APPROVE');
  assert.equal(f.created[0].commit_id,head);
  assert.match(f.created[0].body,/LGTM — automated review waived by @owner/);
  assert.match(f.created[0].body,/No automated code-review pass is asserted/);
  assert.match(f.created[0].body,/#issuecomment-42/);
  assert.match(f.created[0].body,/Next-call reservation: \$3.00/);
});

test('unauthorized, edited, deleted, stale and untrusted requests cannot approve',async()=>{
  const scenarios = [
    [f=>{f.context.payload.action='edited';},'invalid_approval_event'],
    [f=>{f.context.payload.comment.user.type='Bot';},'invalid_approval_event'],
    [f=>{f.comment.updated_at='later';},'approval_edited'],
    [f=>{f.comment.body+=' ';},'approval_edited'],
    [f=>{f.comment.user.id=99;},'approval_edited'],
    [f=>{f.github.rest.issues.getComment=async()=>{throw Object.assign(Error('missing'),{status:404});};},'approval_deleted'],
    ...['write','maintain','read'].map(permission=>[f=>{f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{permission}});},'approval_unauthorized']),
    [f=>{f.pr.draft=true;},'pr_not_ready'],[f=>{f.pr.state='closed';},'pr_not_ready'],
    [f=>{f.pr.base.ref='untrusted-owners';},'pr_not_ready'],
    [f=>{f.pr.head.sha='c'.repeat(40);},'quote_stale'],[f=>{f.pr.base.sha='new';},'quote_stale'],
    [f=>{f.quote.next_call_reserved_nanodollars=2e9;},'quote_stale'],
    [f=>{delete f.quote.next_call_reserved_nanodollars;},'quote_stale'],
    [f=>{f.quote.schema=2;},'quote_stale'],
    [f=>{f.quote.blocked_reason='spending_unresolved';},'quote_stale'],
    [f=>{f.artifact.expired=true;},'quote_unavailable'],[f=>{f.artifact.size_in_bytes=1_000_001;},'quote_unavailable'],
    [f=>{f.run.event='pull_request';},'untrusted_quote'],[f=>{f.run.head_branch='feature/untrusted';},'untrusted_quote'],
    [f=>{f.run.repository.full_name='attacker/repo';},'untrusted_quote'],
    [f=>{f.run.path='.github/workflows/other.yml';},'untrusted_quote'],
    [f=>{f.decode=()=>{throw Error('expired');};},'quote_expired_or_invalid'],
  ];
  for (const [mutate,reason] of scenarios) {
    const f=fixture();mutate(f);
    await assert.rejects(approval.from_comment(f),new RegExp(reason));
    assert.equal(f.created.length,0);
  }
});

test('permissions, head, base, comment and requests for changes are rechecked before approval',async()=>{
  for (const mutate of [p=>{p.head.sha='changed';},p=>{p.base.sha='changed';},p=>{p.draft=true;},p=>{p.state='closed';}]) {
    const f=fixture();let reads=0;
    f.github.rest.pulls.get=async()=>{const p=structuredClone(f.pr);if (++reads===2) mutate(p);return {data:p};};
    await assert.rejects(approval.from_comment(f));
    assert.equal(f.created.length,0);
  }
  const f=fixture();let checks=0;
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{permission:++checks===3 ? 'write':'admin'}});
  await assert.rejects(approval.from_comment(f),/approval_unauthorized/);
  const edited=fixture();let reads=0;
  edited.github.rest.issues.getComment=async()=>({data:{...edited.comment,updated_at:++reads===3 ? 'later':'now'}});
  await assert.rejects(approval.from_comment(edited),/approval_edited/);
  for (const commit of [head,'old']) {
    const blocked=fixture();
    blocked.reviews.push({commit_id:commit,state:'CHANGES_REQUESTED',user:{login:'reviewer',type:'User'}});
    await assert.rejects(approval.from_comment(blocked),/changes_requested/);
    blocked.reviews.push({commit_id:commit,state:'DISMISSED',user:{login:'reviewer',type:'User'}});
    await approval.from_comment(blocked);
    assert.equal(blocked.created.length,1);
  }
});

test('large PRs have no approval shortcut and bad comments cannot replace status',async()=>{
  for (const enabled of ['false','true']) {
    const f=fixture();f.context.eventName='pull_request_target';f.context.payload.pull_request=f.pr;
    f.pr.changed_files=1000;f.pr.additions=100000;f.pr.deletions=100000;
    await scope({...f,enabled});
    assert.equal(f.outputs.eligible,enabled);
    assert.equal(f.created.length,0);
  }
  const f=fixture();f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{permission:'write'}});
  await scope({...f,enabled:'true'});
  assert.equal(f.outputs.eligible,'false');assert.equal(f.comments.length,0);
  assert.match(f.summaries[0],/only repository admins/);
});

test('cost status is compact, notifies applicable owners once per revision and never submits a defect',async()=>{
  const f=fixture();
  const report={commit_id:head,blocked_reason:'cost_limit',quote:f.quote};
  for (let attempt=0; attempt<2; attempt++) {
    const outcome=await publish({...f,head,pr:5,phase:'complete',report,quote_artifact:f.artifact.name});
    assert.equal(outcome,false);
    assert.equal(f.outputs.awaiting_local_review,'true');
    assert.equal(f.outputs.failed,undefined);
  }
  assert.equal(f.comments.length,2);
  assert.match(f.comments[0].body,/Next-call reservation: \$3.00/);
  assert.match(f.comments[0].body,/Whole-plan worst-case projection \(informational\): \$134.00/);
  assert.match(f.comments[0].body,/Pull request \| \$2.00 \| \$2.00 \| Short/);
  assert.match(f.comments[0].body,/UTC day \| \$5.00 \| \$5.00 \| Covered/);
  assert.match(f.comments[0].body,/pr_budget_usd/);
  assert.doesNotMatch(f.comments[0].body,/new spend|max-usd|pilot|Verdict/);
  assert.match(f.comments[1].body,/@owner: hosted review paused/);
  assert.deepEqual(f.refs,['base']);assert.equal(f.created.length,0);
  assert.ok(f.comments[0].body.length<1500);
});

test('a shared pilot shortfall is explained on both comments for an otherwise affordable call',async()=>{
  const f=fixture();
  f.quote.next_call_reserved_nanodollars=106014720;
  f.quote.policy.pilot_remaining_nanodollars=104410945;
  const report={commit_id:head,blocked_reason:'cost_limit',quote:f.quote};
  await publish({...f,head,pr:5,phase:'complete',report,quote_artifact:f.artifact.name});
  for(const {body} of f.comments) {
    assert.match(body,/Shared pilot allowance has \$0.104410945 left/);
    assert.match(body,/requires \$0.10601472 \(short by \$0.001603775\)/);
    assert.doesNotMatch(body,/pr_budget_usd/);
  }
  assert.equal(f.comments.length,2);
});

test('additional PR funds require a fresh maintainer dispatch on the bound revisions',async t=>{
  for (const [key,value] of Object.entries({GITHUB_RUN_ATTEMPT:'1',GITHUB_TRIGGERING_ACTOR:'owner'})) {
    const old=process.env[key];
    t.after(()=>{if (old===undefined) delete process.env[key]; else process.env[key]=old;});
    process.env[key]=value;
  }
  const f=fixture();
  Object.assign(f.context,{eventName:'workflow_dispatch',ref:'refs/heads/main',sha:'base',actor:'owner'});
  const inputs={pr_number:'5',head_sha:head,base_sha:'base',pr_budget_usd:'3.25'};
  f.context.payload.inputs=inputs;
  f.github.rest.users={getByUsername:async()=>({data:f.comment.user})};
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'maintain'}});
  const grant=await approval.spending_approval(f);
  assert.equal(grant.cap_nanodollars,3.25e9);
  assert.equal(grant.actor_id,7);
  const quote=structuredClone(f.quote);
  Object.assign(quote.policy,{spending_approval:grant,pr_limit_nanodollars:3.25e9});
  approval.cost_block(quote,f.pr,'org/repo');
  quote.policy.spending_approval={...grant,head:'obsolete'};
  assert.throws(()=>approval.cost_block(quote,f.pr,'org/repo'),/quote_stale/);
  for (const changes of [{pr_budget_usd:'2'},{pr_budget_usd:'3.001'},{pr_budget_usd:'11.01'},{head_sha:'old'},{base_sha:'old'}]) {
    f.context.payload.inputs={...inputs,...changes};
    await assert.rejects(approval.spending_approval(f));
  }
  f.context.payload.inputs=inputs;
  process.env.GITHUB_RUN_ATTEMPT='2';
  await assert.rejects(approval.spending_approval(f),/invalid PR spending approval/);
  process.env.GITHUB_RUN_ATTEMPT='1';
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'write'}});
  await assert.rejects(approval.spending_approval(f),/maintainer approval required/);
  assert.equal(f.created.length,0);
});

test('a budget handoff requires the published quote for this revision',async()=>{
  for (const scenario of ['artifact missing','artifact mismatch','invalid reservation']) {
    const f=fixture();
    const report={commit_id:head,blocked_reason:'cost_limit',quote:f.quote};
    let quote_artifact=f.artifact.name;
    if (scenario==='artifact missing') quote_artifact=undefined;
    if (scenario==='artifact mismatch') quote_artifact+='-other';
    if (scenario==='invalid reservation') f.quote.next_call_reserved_nanodollars=1;
    await assert.rejects(publish({...f,head,pr:5,phase:'complete',report,quote_artifact}));
    assert.equal(f.outputs.awaiting_local_review,undefined);
    assert.equal(f.created.length,0);
  }
});

test('a valid spending quote cannot hide an unresolved review problem',async()=>{
  for (const problem of [
    {findings:[{title:'unresolved defect'}]},
    {context_gaps:['missing dependency']},
    {review_failures:['incomplete assessment']},
  ]) {
    const f=fixture();
    const report={commit_id:head,blocked_reason:'cost_limit',quote:f.quote,...problem};
    const approved=await publish({...f,head,pr:5,phase:'complete',report,quote_artifact:f.artifact.name});
    assert.equal(approved,false);
    assert.equal(f.outputs.failed,true);
    assert.equal(f.outputs.awaiting_local_review,undefined);
    assert.equal(f.created.length,0);
  }
});

test('CODEOWNERS applies last match, teams, exclusions, nested paths and renamed files',()=>{
  const source='* @all\n/src/ @org/team\n*.js @js\n/src/private/\n/docs/ @docs # comment\n';
  assert.deepEqual(applicable(source,['src/a.c','src/a.js','src/private/key.js','docs/a.md']),['@docs','@js','@org/team']);
  assert.deepEqual(applicable(source,['src/private/key.js']),[]);
  assert.deepEqual(applicable('/root @root\nfolder/ @nested\n',['deep/folder/a','deep/root']),['@nested']);
  assert.deepEqual(applicable('docs/* @docs\n',['docs/nested/a.md']),[]);
  assert.deepEqual(applicable('**/logs/** @logs\n',['logs/a','a/logs/b']),['@logs']);
  assert.deepEqual(applicable('* @all\n*.js @js\n',['.github/test.js']),['@js']);
});

test('cost display rounds reservations up and available balances down',()=>{
  const {quote}=fixture();quote.next_call_reserved_nanodollars=2_000_000_001;
  quote.policy.daily_remaining_nanodollars=4_999_999_999;
  const body=status.render('cost_limit',quote);
  assert.match(body,/Next-call reservation: \$2.01/);
  assert.match(body,/UTC day \| \$4.99/);
});

test('qualification_required unlocks local review handoff without permitting a cost-skip waiver',async()=>{
  const f=fixture();
  f.quote={...f.quote,phase:'qualification_required',qualify_inline:false,blocked_reason:'qualification_required',
    next_call_reserved_nanodollars:0,projected_nanodollars:1_080_000_000};
  f.artifact.name=`review-cost-block-5-${head}-${f.quote.id}`;
  approval.handoff_block(f.quote,f.pr,'org/repo');
  assert.throws(()=>approval.cost_block(f.quote,f.pr,'org/repo'),/quote_stale/);
  const body=status.render('qualification_required',f.quote);
  assert.match(body,/qualify_routing/);
  assert.match(body,/\$1\.08/);
  const report={commit_id:head,blocked_reason:'qualification_required',quote:f.quote};
  const approved=await publish({...f,head,pr:5,phase:'complete',report,quote_artifact:f.artifact.name});
  assert.equal(approved,false);
  assert.equal(f.outputs.awaiting_local_review,'true');
});

test('planning failures expose bounded diagnostics without submitting a review',async()=>{
  for (const details of [undefined, null, {reason:'invalid'},
    'no feasible evidence plan: required semantic closure exceeds request capacity; unresolved dynamic dependency: bridge/bootstrap.mjs:107',
    '\u001b[31mcontext gap\n::error::forged\r'+'x'.repeat(5000)]) {
    const f=fixture(), failures=[];
    f.core.setFailed=message=>failures.push(message);
    const report={commit_id:head,blocked_reason:'planning_failed',planning_failure:details};
    await publish({...f,head,pr:5,phase:'complete',report});
    assert.equal(failures.length,1);
    assert.match(failures[0],/^adversarial review blocked \(planning_failed\):/);
    assert.ok(failures[0].length<1000);
    assert.doesNotMatch(failures[0],/[\u0000-\u001f\u007f-\u009f]/);
    if (typeof details==='string' && details.startsWith('no feasible')) assert.ok(failures[0].includes(details));
    assert.equal(f.created.length,0);
    assert.match(f.comments[0].body,/Review blocked: no complete evidence plan fits/);
  }
});

test('failed workflows preserve the reason and never publish an approval',async()=>{
  for (const [reason, expected] of [[undefined,'infrastructure_failed'],['qualification_failed','qualification_failed'],['unknown\nreason','infrastructure_failed']]) {
    const f=fixture(), failures=[];
    f.core.setFailed=message=>failures.push(message);
    await publish({...f,head,pr:5,phase:'failed',reason});
    assert.equal(failures.length,1);
    assert.ok(failures[0].includes(`(${expected})`));
    assert.equal(f.created.length,0);
  }
});

test('workflow serializes waivers and spending, keeps trusted checkouts, and gates AWS after offline projection',()=>{
  const workflow=yaml.load(fs.readFileSync(new URL('../.github/workflows/adversarial-review.yml',import.meta.url),'utf8'));
  assert.equal(workflow.on.issue_comment,undefined);
  assert.equal(workflow.concurrency,undefined);
  assert.deepEqual(workflow.jobs.review.concurrency,{group:'bedrock-review-spending',queue:'max'});
  assert.equal(workflow.jobs.review.env.REVIEW_COST_POLICY,'true');
  const steps=workflow.jobs.review.steps,index=name=>steps.findIndex(s=>s.name===name);
  assert.equal(steps[index('qualify and assess')]['timeout-minutes'],10);
  assert.ok(index('verify explicit PR spending approval')<index('estimate and authorize spending without inference'));
  assert.ok(index('estimate and authorize spending without inference')<index('revalidate before inference'));
  assert.ok(index('revalidate before inference')<index('persist pilot reservation'));
  assert.ok(index('persist pilot reservation')<index('assume bedrock review role'));
  for (const name of ['revalidate before inference','persist pilot reservation','assume bedrock review role','qualify and assess']) {
    assert.equal(steps[index(name)].if,"steps.preflight.outputs.spend == 'true'");
  }
  assert.ok(!JSON.stringify(workflow).includes('REVIEW_BUDGET_GRANT'));
  for (const job of Object.values(workflow.jobs)) {
    const checkout=job.steps.find(s=>s.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout.with.ref,'${{ github.event.pull_request.base.sha || github.sha }}');
    assert.equal(checkout.with['persist-credentials'],false);
  }
});
