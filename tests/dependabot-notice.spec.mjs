import test from 'node:test';
import assert from 'node:assert/strict';
import notice from '../tools/ci/dependabot_notice.cjs';

const actions = {type:'Bot', login:'github-actions[bot]'};
const dependabot = {type:'Bot', login:'dependabot[bot]', id:1};

function fixture() {
  const context = {repo:{owner:'org', repo:'repo'}, serverUrl:'https://github.com'};
  const pr = {number:7, user:dependabot, state:'open', draft:false, changed_files:1,
    head:{sha:'a'.repeat(40)}, base:{sha:'b'.repeat(40), ref:'main', repo:{full_name:'org/repo'}}};
  const comments = [], reviews = [], edits = [], dispatches = [];
  const page = data=>({data:structuredClone(data), headers:{}});
  const issues = {
    listComments:async ()=>page(comments),
    createComment:async ({body})=>comments.push({id:comments.length+1,user:actions,body}),
    updateComment:async ({comment_id,body})=>{edits.push(comment_id);comments.find(row=>row.id===comment_id).body=body;},
  };
  const github = {rest:{issues,
    pulls:{get:async ()=>({data:structuredClone(pr)}),listReviews:async ()=>page(reviews),listFiles:async ()=>page([{filename:'package.json'}])},
    repos:{getCollaboratorPermissionLevel:async ()=>({data:{role_name:'maintain'}}),
      getContent:async ()=>({data:{type:'file',encoding:'base64',content:Buffer.from('* @owner').toString('base64')}})},
    actions:{createWorkflowDispatch:async req=>{
      assert.equal(req.workflow_id,'pr-controller.yml');
      assert.equal(req.ref,'main');
      assert.deepEqual(Object.keys(req.inputs),['notice_pr']);
      dispatches.push(req.inputs.notice_pr);
    }},
  }};
  const submit = (login,id,state='APPROVED')=>reviews.push({id,user:{id,login,type:'User'},commit_id:pr.head.sha,state});
  return {context,github,pr,comments,edits,reviews,submit,dispatches, publish:()=>notice.publish({github,context},7)};
}

test('one comment follows current-head maintainer approval, partial ownership and rebases',async()=>{
  const f=fixture();
  await f.publish();
  const comment=f.comments[0];
  assert.match(comment.body,/maintainer must approve/);
  assert.match(comment.body,/https:\/\/github.com\/org\/repo\/pull\/7\/files/);
  await f.publish();
  assert.deepEqual(f.edits,[]);
  f.submit('another-maintainer',2);
  await f.publish();
  assert.match(comment.body,/remaining changed paths/);
  f.submit('owner',3);
  await f.publish();
  assert.match(comment.body,/approval received/);
  f.pr.head.sha='c'.repeat(40);
  await f.publish();
  assert.match(comment.body,/waiting for approval of `cccccccccccc`/);
  assert.equal(f.comments.length,1);
  assert.deepEqual(f.edits,[1,1,1]);
});

test('only an actual Dependabot approval wait creates a comment',async()=>{
  for (const state of ['human','other bot','draft','closed','retargeted','approved','changes','outage']) {
    const f=fixture();
    if(state==='human') f.pr.user={...dependabot,type:'User'};
    if(state==='other bot') f.pr.user={...dependabot,login:'other[bot]'};
    if(state==='retargeted') f.pr.base.ref='release';
    if(state==='closed') f.pr.state='closed';
    if(state==='draft') f.pr.draft=true;
    if(state==='approved') f.submit('owner',2);
    if(state==='changes') f.submit('owner',2,'CHANGES_REQUESTED');
    if(state==='outage') f.github.rest.pulls.listReviews=async()=>{throw Error('unavailable');};
    if (state==='outage') await assert.rejects(f.publish(),/unavailable/);
    else await f.publish();
    assert.deepEqual(f.comments,[],state);
  }
});

test('an outstanding bot review and human authorization are reported independently',async()=>{
  const f=fixture();
  f.reviews.push({id:1,user:actions,state:'CHANGES_REQUESTED'});
  await f.publish();
  assert.match(f.comments[0].body,/maintainer must approve/);
  assert.match(f.comments[0].body,/Changes requested/);
  f.submit('owner',2);
  await f.publish();
  assert.match(f.comments[0].body,/approval received/);
  assert.match(f.comments[0].body,/Changes requested/);
  assert.equal(f.comments.length,1);
});

test('an ambiguous comment POST is reconciled by reading before it can be retried',async()=>{
  const f=fixture(), create=f.github.rest.issues.createComment;
  let writes=0;
  f.github.rest.issues.createComment=async args=>{
    writes++;
    await create(args);
    throw Error('gateway lost response');
  };
  await f.publish();
  await f.publish();
  assert.equal(writes,1);
  assert.equal(f.comments.length,1);
  f.comments.length=0;
  f.github.rest.issues.createComment=async()=>{throw Error('creation failed');};
  await assert.rejects(f.publish(),/creation failed/);
});

test('the current PR and reviews supersede stale events and copied comment markers',async()=>{
  const f=fixture();
  const copy={id:1,user:{type:'User',login:'reader'},body:'<!-- savior-dependabot-approval -->'};
  f.comments.push(copy);
  await f.publish();
  const own=f.comments[1];
  const list=f.github.rest.issues.listComments;
  f.github.rest.issues.listComments=async()=>{
    f.submit('owner',2);
    return list();
  };
  await f.publish();
  assert.match(own.body,/approval received/);
  f.github.rest.issues.listComments=list;
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'read'}});
  await f.publish();
  assert.match(own.body,/maintainer must approve/);
  f.github.rest.pulls.listReviews=async()=>{throw Error('unavailable');};
  await assert.rejects(f.publish(),/unavailable/);
  assert.match(own.body,/could not verify approval/);
  await assert.rejects(f.publish(),/unavailable/);
  f.pr.state='closed';
  await f.publish();
  assert.match(own.body,/inactive/);
  assert.equal(copy.body,'<!-- savior-dependabot-approval -->');
  assert.deepEqual(f.edits,[2,2,2,2]);
});

test('a comment on a later page follows a PR closure during verification',async()=>{
  const f=fixture();
  await f.publish();
  const pages=[];
  f.github.rest.issues.listComments=async({page,request})=>{
    assert.ok(request.signal instanceof AbortSignal);
    pages.push(page);
    return {data:page===2?f.comments:[],headers:{link:'<next>; rel="next"'}};
  };
  f.pr.base.ref='release';
  await f.publish();
  assert.deepEqual(pages,[1,2]);
  assert.match(f.comments[0].body,/inactive/);
  f.pr.base.ref='main';
  const get=f.github.rest.pulls.get;
  let reads=0;
  f.github.rest.pulls.get=async()=>{if(++reads===2) f.pr.state='closed'; return get();};
  await f.publish();
  assert.match(f.comments[0].body,/inactive/);
  assert.equal(f.comments.length,1);
});

test('a moving base is reverified and repeated changes bound the number of attempts',async()=>{
  const f=fixture();
  const list=f.github.rest.pulls.listReviews;
  let changes=1, checks=0;
  f.github.rest.pulls.listReviews=async args=>{
    checks++;
    if(changes-->0) f.pr.base.sha=String(checks).padStart(40,'0');
    return list(args);
  };
  await f.publish();
  assert.equal(checks,4);
  assert.equal(f.comments.length,1);
  f.submit('owner',2);
  changes=6;
  await assert.rejects(f.publish(),/changed repeatedly/);
  assert.equal(checks,10);
  assert.match(f.comments[0].body,/could not verify approval/);
});

test('a dismissal during codeowner lookup invalidates the approval before publication',async()=>{
  const f=fixture();
  await f.publish();
  f.submit('owner',2);
  const list=f.github.rest.pulls.listFiles;
  f.github.rest.pulls.listFiles=async args=>{f.reviews[0].state='DISMISSED';return list(args);};
  await f.publish();
  assert.match(f.comments[0].body,/waiting for approval/);
  assert.deepEqual(f.edits,[]);
});

test('a head push during the final review listing recomputes authorization',async()=>{
  const f=fixture(), list=f.github.rest.pulls.listReviews;
  await f.publish();
  f.submit('owner',2);
  let lists=0;
  f.github.rest.pulls.listReviews=async args=>{
    if (++lists===2) f.pr.head.sha='d'.repeat(40);
    return list(args);
  };
  await f.publish();
  assert.match(f.comments[0].body,/waiting for approval of `dddddddddddd`/);
  assert.doesNotMatch(f.comments[0].body,/approval received/);
});

for (const failure of [1,2]) test('PR lookup failure '+failure+' withdraws an existing approval notice',async()=>{
  const f=fixture();
  await f.publish();
  f.submit('owner',2);
  await f.publish();
  assert.match(f.comments[0].body,/approval received/);
  const read=f.github.rest.pulls.get;
  let count=0;
  f.github.rest.pulls.get=async args=>{
    if (++count===failure) throw Error('PR lookup unavailable');
    return read(args);
  };
  await assert.rejects(f.publish(),/PR lookup unavailable/);
  assert.match(f.comments[0].body,/could not verify approval/);
});

test('an exhausted verification deadline can still correct an existing approval notice',async t=>{
  const f=fixture();
  await f.publish();
  f.submit('owner',2);
  await f.publish();
  assert.match(f.comments[0].body,/approval received/);
  const verification=new AbortController();
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',ms=>ms===60_000?verification.signal:timeout(ms));
  f.github.rest.pulls.listReviews=async({request})=>{
    verification.abort(Error('review deadline expired'));
    request.signal.throwIfAborted();
  };
  const get=f.github.rest.pulls.get, update=f.github.rest.issues.updateComment;
  f.github.rest.pulls.get=async args=>{args.request.signal.throwIfAborted();return get(args);};
  f.github.rest.issues.updateComment=async args=>{args.request.signal.throwIfAborted();return update(args);};
  await assert.rejects(f.publish(),/review deadline expired/);
  assert.match(f.comments[0].body,/could not verify approval/);
  assert.equal(f.comments.length,1);
});

test('backfill dispatches each Dependabot PR independently, including recently closed PRs',async()=>{
  const f=fixture(), queries=[];
  f.context.eventName='schedule';
  f.github.paginate={iterator:async function* (_method,args) {
    assert.equal(args.creator,dependabot.login);
    queries.push(args);
    yield {data:[{number:7,user:dependabot,pull_request:{}}]};
    yield {data:[{number:args.state==='open'?8:9,user:dependabot,pull_request:{}},{number:10,user:dependabot}]};
  }};
  await notice.enqueue(f);
  assert.deepEqual(f.dispatches,['7','8','9']);
  assert.equal(queries[1].state,'closed');
  assert.ok(Date.parse(queries[1].since) < Date.now());
  f.context.eventName='push';
  queries.length=0;
  f.dispatches.length=0;
  await notice.enqueue(f);
  assert.deepEqual(queries.map(query=>query.state),['open']);
  assert.deepEqual(f.dispatches,['7','8']);
});

test('lifecycle and review signals route GitHub PR metadata to the serialized publisher',async()=>{
  const f=fixture();
  f.context.eventName='workflow_run';
  const run={event:'pull_request_review',pull_requests:[{number:7}],display_title:'dependabot review signal #99',
    head_repository:{id:123},head_branch:'deps-example'};
  f.pr.head.repo={id:123};
  f.pr.head.ref='deps-example';
  const reads=[];
  const get=f.github.rest.pulls.get;
  f.github.rest.pulls.get=async args=>{reads.push(args.pull_number);return get(args);};
  f.context.payload={workflow_run:run};
  await notice.enqueue(f);
  run.event='pull_request';
  run.head_repository.full_name='org/repo';
  run.head_sha=f.pr.head.sha;
  run.display_title='dependabot pr signal #99';
  await notice.enqueue(f);
  for (const change of [{pull_requests:[]},{pull_requests:[{number:7},{number:9}]},
    {head_repository:{id:123,full_name:'other/fork'}},{event:'pull_request_target'},
    {head_sha:'c'.repeat(40)},{head_branch:'unrelated'},{head_repository:{id:999,full_name:'org/repo'}}]) {
    f.context.payload.workflow_run={...run,...change};
    await notice.enqueue(f);
  }
  f.context.payload.workflow_run=run;
  f.pr.user=actions;
  await notice.enqueue(f);
  assert.deepEqual(reads,[7,7,7,7,7]);
  assert.deepEqual(f.dispatches,['7','7']);
  await f.publish();
  assert.deepEqual(f.comments,[]);
});

test('a review signal routes an associated PR during a pull lookup outage',async()=>{
  const f=fixture();
  await f.publish();
  f.submit('owner',2);
  await f.publish();
  f.context.eventName='workflow_run';
  f.context.payload={workflow_run:{event:'pull_request_review',pull_requests:[{number:7}]}};
  f.github.rest.pulls.get=async()=>{throw Error('PR lookup unavailable');};
  await notice.enqueue(f);
  assert.deepEqual(f.dispatches,['7']);
  await assert.rejects(notice.publish(f,f.dispatches[0]),/PR lookup unavailable/);
  assert.match(f.comments[0].body,/could not verify approval/);
});

test('ambiguous review associations resolve the Dependabot head repository and branch targeting main',async()=>{
  const f=fixture();
  const repo={id:123,owner:{login:'org'}}, branch='dependabot/npm/example';
  f.pr.head={...f.pr.head,repo,ref:branch};
  f.context.eventName='workflow_run';
  f.context.payload={workflow_run:{event:'pull_request_review',display_title:'bump example',
    pull_requests:[],head_branch:branch,head_repository:repo}};
  const candidates=[{...f.pr,head:{repo:{id:999},ref:branch}},{...f.pr,user:actions}];
  f.github.paginate={iterator:async function* (_method,query) {
    assert.equal(query.head,'org:'+branch);
    assert.equal(query.base,'main');
    yield {data:candidates};
  }};
  await notice.enqueue(f);
  candidates.push(f.pr);
  await notice.enqueue(f);
  for (const title of ['pr review signal #11','dependabot review signal #11']) {
    f.context.payload.workflow_run.display_title=title;
    await notice.enqueue(f);
  }
  candidates.unshift({...f.pr,number:9,base:{...f.pr.base,ref:'release'}});
  f.context.payload.workflow_run.pull_requests=[{number:9},{number:7}];
  f.context.payload.workflow_run.display_title='dependabot review signal #7';
  await notice.enqueue(f);
  f.context.payload.workflow_run.pull_requests=[{number:8},{number:9}];
  await notice.enqueue(f);
  assert.deepEqual(f.dispatches,['7','7','7','7']);
});

test('backfill continues to other open and closed PRs after a dispatch or listing fails',async()=>{
  for (const failure of ['dispatch','listing']) {
    const f=fixture();
    f.context.eventName='schedule';
    f.github.paginate={iterator:async function* (_method,{state}) {
      const numbers=state==='open'?[7,8]:[9];
      yield {data:numbers.map(number=>({number,user:dependabot,pull_request:{}}))};
      if (state==='open' && failure==='listing') throw Error('list unavailable');
    }};
    f.github.rest.actions.createWorkflowDispatch=async ({inputs})=>{
      if (failure==='dispatch' && inputs.notice_pr==='7') throw Error('dispatch unavailable');
      f.dispatches.push(inputs.notice_pr);
    };
    await assert.rejects(notice.enqueue(f),failure==='dispatch' ? /#7 \(dispatch unavailable\)/ : /open PR listing \(list unavailable\)/);
    assert.deepEqual(f.dispatches,failure==='dispatch'?['8','9']:['7','8','9']);
  }
});
