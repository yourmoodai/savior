import test from 'node:test';
import assert from 'node:assert/strict';
import reconcile from '../tools/ci/pr_controller.cjs';

function fixture() {
  const pr = {number:1, state:'open', draft:false, changed_files:1, user:{id:1, login:'maintainer', type:'User'},
    head:{sha:'a'.repeat(40)}, base:{sha:'b'.repeat(40), ref:'main', repo:{full_name:'org/repo'}}};
  const reviews = [], runs = [], statuses = [], dispatches = [], cancelled = [];
  const context = {repo:{owner:'org', repo:'repo'}, payload:{}, serverUrl:'https://github.com'};
  const github = {rest:{pulls:{get:async()=>({data:structuredClone(pr)}), list:'pulls', listReviews:'reviews'},
    repos:{getCollaboratorPermissionLevel:async()=>({data:{role_name:'maintain'}}),
      getCombinedStatusForRef:async()=>({data:{statuses:statuses.slice().reverse()}}),
      createCommitStatus:async row=>statuses.push(row)}, actions:{listWorkflowRuns:'runs',
      cancelWorkflowRun:async row=>cancelled.push(row.run_id), createWorkflowDispatch:async row=>dispatches.push(row)}},
    paginate:async method=>method==='pulls' ? [pr] : method==='runs' ? runs : reviews};
  return {pr, reviews, runs, statuses, dispatches, cancelled, github, context, core:{notice(){}}};
}

test('maintainer authorization dispatches only the current immutable revision on main', async()=>{
  const f=fixture();
  await reconcile(f);
  assert.deepEqual(f.dispatches, [{owner:'org',repo:'repo',workflow_id:'pr-validation.yml',ref:'main',
    inputs:{pr_number:'1',head_sha:f.pr.head.sha,base_sha:f.pr.base.sha}}]);
});

test('contributor waits without dispatch; a stale run is cancelled', async()=>{
  const f=fixture();
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'write'}});
  f.runs.push({id:12, display_title:'pr validation #1 obsolete',status:'in_progress'});
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
  assert.deepEqual(f.cancelled,[12]);
  assert.match(f.statuses.at(-1).description,/awaiting maintainer approval/);
});

function dependabot_fixture() {
  const f = fixture();
  f.pr.user = {id:1, login:'dependabot[bot]', type:'Bot'};
  const bot = {login:'github-actions[bot]', type:'Bot'};
  const comments = [], edits = [];
  f.github.rest.issues = {
    listComments:async ()=>({data:comments, headers:{}}),
    createComment:async ({body})=>comments.push({id:comments.length+1, user:bot, body}),
    updateComment:async ({comment_id, body})=>{
      edits.push(comment_id);
      comments.find(c=>c.id === comment_id).body = body;
    },
  };
  f.github.rest.repos.getContent = async ()=>({data:{
    type:'file', encoding:'base64', content:Buffer.from('* @owner').toString('base64'),
  }});
  f.github.rest.pulls.listFiles = async ()=>({data:[{filename:'package.json'}], headers:{}});
  f.github.rest.pulls.listReviews = async ()=>({data:structuredClone(f.reviews), headers:{}});
  const paginate = f.github.paginate;
  f.github.paginate = async method=>{
    if (method === f.github.rest.pulls.listReviews) return structuredClone(f.reviews);
    if (method === f.github.rest.pulls.listFiles) return [{filename:'package.json'}];
    return paginate(method);
  };
  function approve(login, id) {
    f.reviews.push({id, user:{id, login, type:'User'}, state:'APPROVED', commit_id:f.pr.head.sha});
  }
  return {...f, comments, edits, approve};
}

test('one Dependabot notice follows approval, code ownership and rebases', async()=>{
  const f = dependabot_fixture();
  await reconcile(f);
  const notice = f.comments[0];
  assert.match(notice.body, /maintainer must approve/);
  assert.match(notice.body, /https:\/\/github.com\/org\/repo\/pull\/1\/files/);
  await reconcile(f);
  assert.deepEqual(f.edits, []);
  f.approve('another-maintainer', 2);
  await reconcile(f);
  assert.match(notice.body, /owns the remaining paths/);
  assert.deepEqual(f.dispatches, []);
  f.approve('owner', 3);
  await reconcile(f);
  assert.match(notice.body, /approval received/);
  assert.equal(f.dispatches.length, 1);
  f.pr.head.sha = 'c'.repeat(40);
  await reconcile(f);
  assert.match(notice.body, /waiting for approval of `cccccccccccc`/);
  assert.equal(f.dispatches.length, 1);
  assert.equal(f.comments.length, 1);
  assert.deepEqual(f.edits, [notice.id, notice.id, notice.id]);
});

test('Dependabot approval notices ignore other authors, blockers and copied markers', async()=>{
  for (const scenario of ['human', 'other bot', 'draft', 'changes requested', 'approved', 'unavailable']) {
    const f = dependabot_fixture();
    if (scenario === 'human') f.pr.user.type = 'User';
    if (scenario === 'other bot') f.pr.user.login = 'other[bot]';
    if (scenario === 'draft') f.pr.draft = true;
    if (scenario === 'approved') f.approve('owner', 3);
    if (scenario === 'changes requested') {
      f.approve('owner', 3);
      f.reviews[0].state = 'CHANGES_REQUESTED';
    }
    if (scenario === 'unavailable') f.github.paginate = async method=>{
      if (method === f.github.rest.pulls.listReviews) throw Error('review history unavailable');
      return method === 'pulls' ? [f.pr] : [];
    };
    await reconcile(f);
    assert.deepEqual(f.comments, [], scenario);
  }
  const f = dependabot_fixture();
  const copied = '<!-- savior-dependabot-approval -->\noriginal';
  f.comments.push({id:1, user:{login:'other[bot]', type:'Bot'}, body:copied});
  await reconcile(f);
  assert.equal(f.comments[0].body, copied);
  assert.equal(f.comments.length, 2);
});

test('a comment outage preserves authorization and the next reconciliation retries the notice', async()=>{
  const f = dependabot_fixture();
  const create = f.github.rest.issues.createComment;
  f.github.rest.issues.createComment = async ()=>{throw Error('unavailable');};
  const warnings = [];
  f.core.warning = msg=>warnings.push(msg);
  await reconcile(f);
  assert.match(warnings[0], /unable to update approval notice/);
  assert.equal(f.statuses[0].state, 'pending');
  assert.deepEqual(f.dispatches, []);
  f.github.rest.issues.createComment = create;
  await reconcile(f);
  assert.equal(f.comments.length, 1);
  f.approve('owner', 3);
  f.github.rest.issues.updateComment = async ()=>{throw Error('unavailable');};
  await reconcile(f);
  assert.equal(f.dispatches.length, 1);
});

test('a rebase during comment pagination suppresses the obsolete approval prompt', async()=>{
  const f = dependabot_fixture();
  f.github.rest.issues.listComments = async ()=>{
    f.pr.head.sha = 'd'.repeat(40);
    return {data:f.comments, headers:{}};
  };
  await reconcile(f);
  assert.deepEqual(f.comments, []);
  await reconcile(f);
  assert.match(f.comments[0].body, /waiting for approval of `dddddddddddd`/);
});

test('a bot change request takes precedence over a Dependabot approval prompt', async()=>{
  const f = dependabot_fixture();
  const request = {id:4, user:{id:4, type:'Bot', login:'github-actions[bot]'}, state:'CHANGES_REQUESTED'};
  f.reviews.push(request);
  await reconcile(f);
  assert.deepEqual(f.comments, []);
  request.state = 'DISMISSED';
  await reconcile(f);
  request.state = 'CHANGES_REQUESTED';
  await reconcile(f);
  assert.match(f.comments[0].body, /Changes requested/);
  f.approve('owner', 3);
  await reconcile(f);
  assert.match(f.comments[0].body, /Changes requested/);
  assert.deepEqual(f.edits, [f.comments[0].id]);
});

test('approval or dismissal during reconciliation suppresses an obsolete notice on the same commit', async()=>{
  const f = dependabot_fixture();
  const list = f.github.rest.issues.listComments;
  f.github.rest.issues.listComments = async ()=>{
    f.approve('owner', 3);
    return list();
  };
  await reconcile(f);
  assert.deepEqual(f.comments, []);
  f.github.rest.issues.listComments = list;
  f.reviews.length = 0;
  await reconcile(f);
  f.approve('owner', 4);
  f.github.rest.issues.listComments = async ()=>{
    f.reviews[0].state = 'DISMISSED';
    return list();
  };
  await reconcile(f);
  assert.match(f.comments[0].body, /waiting for approval/);
  assert.deepEqual(f.edits, []);
});

test('notice lookup runs after readiness and stops at the first page with its comment', async()=>{
  const f = dependabot_fixture();
  await reconcile(f);
  f.pr.head.sha = 'e'.repeat(40);
  f.statuses.length = 0;
  const pages = [];
  f.github.rest.issues.listComments = async ({page, request})=>{
    assert.equal(f.statuses.at(-1).sha, f.pr.head.sha);
    assert.ok(request.signal instanceof AbortSignal);
    assert.ok(page <= 2);
    pages.push(page);
    return {data:page === 2 ? f.comments : [], headers:{link:'<next>; rel="next"'}};
  };
  await reconcile(f);
  assert.deepEqual(pages, [1, 2]);
  assert.match(f.comments[0].body, /eeeeeeeeeeee/);
});

test('a reviewer losing maintainer access suppresses an obsolete approval message', async()=>{
  const f = dependabot_fixture();
  await reconcile(f);
  f.approve('owner', 3);
  f.github.rest.issues.listComments = async ()=>{
    f.github.rest.repos.getCollaboratorPermissionLevel = async ({request})=>{
      assert.ok(request.signal instanceof AbortSignal);
      return {data:{role_name:'read'}};
    };
    return {data:f.comments, headers:{}};
  };
  await reconcile(f);
  assert.match(f.comments[0].body, /waiting for approval/);
  assert.deepEqual(f.edits, []);
});

test('scheduled polls retire the existing notice when Dependabot retargets away from main', async()=>{
  const f = dependabot_fixture();
  await reconcile(f);
  f.pr.base.ref = 'release';
  f.context.eventName = 'schedule';
  const paginate = f.github.paginate;
  f.github.rest.issues.listForRepo = async ({creator, request})=>{
    assert.equal(creator, 'dependabot[bot]');
    assert.ok(request.signal instanceof AbortSignal);
    return {data:[{...f.pr, pull_request:{}}], headers:{}};
  };
  f.github.paginate = (method, args)=>method === f.github.rest.pulls.list && args.base === 'main' ? [] : paginate(method, args);
  const get = f.github.rest.pulls.get;
  f.github.rest.pulls.get = args=>{
    assert.ok(args.request?.signal instanceof AbortSignal, 'retargeted lookups have a notice deadline');
    return get(args);
  };
  await reconcile(f);
  await reconcile(f);
  assert.match(f.comments[0].body, /no longer targets `main`/);
  assert.deepEqual(f.edits, [f.comments[0].id]);
  assert.deepEqual(f.dispatches, []);
  f.comments.length = 0;
  await reconcile(f);
  assert.deepEqual(f.comments, []);
});

test('an authorization outage updates an existing approval notice until access recovers', async()=>{
  const f = dependabot_fixture();
  await reconcile(f);
  f.approve('owner', 3);
  await reconcile(f);
  assert.match(f.comments[0].body, /approval received/);
  const read = f.github.rest.repos.getCollaboratorPermissionLevel;
  f.github.rest.repos.getCollaboratorPermissionLevel = async ()=>{throw Error('service unavailable');};
  await reconcile(f);
  assert.match(f.comments[0].body, /on hold.*unable to verify current review authorization/);
  assert.match(f.statuses.at(-1).description, /unable to verify/);
  f.github.rest.repos.getCollaboratorPermissionLevel = read;
  await reconcile(f);
  assert.match(f.comments[0].body, /approval received/);
});

test('main and retargeted Dependabot PRs share a bounded comment worker pool', async()=>{
  const f = dependabot_fixture();
  const pulls = Array.from({length:12}, (_, i)=>({
    ...f.pr, number:i+1, base:{...f.pr.base, ref:i < 6 ? 'main' : 'release'},
  }));
  f.context.eventName = 'schedule';
  f.context.runNumber = 2;
  f.github.rest.pulls.get = async ({pull_number})=>({data:pulls[pull_number-1]});
  f.github.rest.issues.listForRepo = async ()=>({data:pulls.map(pr=>({...pr, pull_request:{}})), headers:{}});
  const paginate = f.github.paginate;
  f.github.paginate = (method, args)=>method === f.github.rest.pulls.list
    ? pulls.filter(pr=>pr.base.ref === args.base) : paginate(method, args);
  let active = 0, peak = 0;
  const seen = [];
  f.github.rest.issues.listComments = async ({issue_number})=>{
    seen.push(issue_number);
    peak = Math.max(peak, ++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    return {data:[], headers:{}};
  };
  await reconcile(f);
  assert.deepEqual([...seen].sort((a,b)=>a-b), pulls.map(pr=>pr.number));
  assert.equal(peak, 4);
  assert.deepEqual(new Set(seen.slice(0,4)), new Set([3, 9, 4, 10]));
  seen.length = 0;
  f.context.runNumber++;
  await reconcile(f);
  assert.deepEqual(new Set(seen.slice(0,4)), new Set([4, 10, 5, 11]));
});

test('scheduled cleanup resumes its own page across unrelated workflow runs and failed fetches', async()=>{
  const f = dependabot_fixture();
  f.context.eventName = 'schedule';
  const pages = [];
  let cursor, previous, fail = false;
  const runs = f.github.rest.actions.listWorkflowRuns;
  f.github.rest.actions.listWorkflowRuns = async ({event, status})=>{
    assert.equal(event, 'schedule');
    assert.equal(status, 'success');
    return {data:{workflow_runs:previous ? [{id:previous, run_attempt:1}] : []}};
  };
  const paginate = f.github.paginate;
  f.github.paginate = (method, args)=>paginate(method === f.github.rest.actions.listWorkflowRuns ? runs : method, args);
  f.github.rest.actions.listJobsForWorkflowRunAttempt = async ()=>({data:{jobs:[{id:12, name:'reconcile'}]}});
  f.github.rest.checks = {listAnnotations:async ()=>({data:[{annotation_level:'notice', message:cursor}], headers:{}})};
  f.core.notice = message=>{if (message.startsWith('next dependabot discovery page ')) cursor = message;};
  f.core.warning = message=>assert.match(message, /temporarily unavailable/);
  f.github.rest.issues.listForRepo = async ({page})=>{
    pages.push(page);
    if (fail && page > 1) throw Error('temporarily unavailable');
    return {data:[], headers:{link:'<https://api.github.com/repos/org/repo/issues?page=4>; rel="last"'}};
  };
  for (const pass of [3, 9, 15, 21, 27]) {
    f.context.runNumber = pass;
    fail = pass === 9;
    await reconcile(f);
    previous = pass;
  }
  assert.deepEqual(pages, [1, 2, 1, 3, 1, 3, 1, 4, 1, 2]);
});

test('reconciliation never automatically retries completed failures or duplicates active work', async()=>{
  for (const status of ['in_progress','completed']) {
    const f=fixture();
    f.runs.push({id:12, run_attempt:1, head_sha:f.pr.base.sha, display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status,conclusion:'failure'});
    await reconcile(f);
    assert.equal(f.dispatches.length,0);
    f.context.payload.inputs={pr_number:'1'};
    await reconcile(f);
    assert.equal(f.dispatches.length,status==='completed' ? 1 : 0);
  }
});

test('changed permissions and changed heads cannot authorize a queued dispatch', async()=>{
  for (const scenario of ['permission','head']) {
    const f=fixture(); let reads=0;
    if (scenario==='permission') f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:++reads===1?'maintain':'write'}});
    else f.github.rest.pulls.get=async()=>({data:{...f.pr,head:{sha:++reads===1?f.pr.head.sha:'new'}}});
    await reconcile(f);
    assert.equal(f.dispatches.length,0);
  }
});

test('new change requests invalidate a previously green revision without a spending loop', async()=>{
  const f=fixture();
  f.runs.push({id:12, run_attempt:1, head_sha:f.pr.base.sha, display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status:'completed'});
  f.statuses.push({context:'pr readiness',state:'success',target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
  f.reviews.push({id:1,user:{id:2,login:'github-actions[bot]',type:'Bot'},state:'CHANGES_REQUESTED'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.equal(f.dispatches.length,0);
});

test('a pending bot change request preserves the authorized replacement run until it finishes', async()=>{
  const f=fixture();
  const url='https://github.com/org/repo/actions/runs/12/attempts/2';
  f.runs.push({id:12, run_attempt:2, head_sha:f.pr.base.sha, status:'in_progress',
    display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`});
  f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
  f.reviews.push({id:1,user:{id:2,login:'github-actions[bot]',type:'Bot'},state:'CHANGES_REQUESTED'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).target_url,url);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.deepEqual(f.cancelled,[]);
  assert.deepEqual(f.dispatches,[]);

  f.pr.draft=true;
  await reconcile(f);
  assert.deepEqual(f.cancelled,[12]);
  assert.equal(f.statuses.at(-1).target_url,'https://github.com/org/repo/pull/1');
});

test('the notification payload and its artifacts cannot authorize a PR', async()=>{
  const f=fixture();
  f.context.payload.workflow_run={pull_requests:[{...f.pr,user:{type:'User',login:'fake-admin'}}],conclusion:'success'};
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{role_name:'write'}});
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
});

test('polling a draft preserves the existing pending status', async()=>{
  const f=fixture();
  f.pr.draft=true;
  await reconcile(f);
  await reconcile(f);
  assert.equal(f.statuses.length,1);
  assert.equal(f.statuses[0].state,'pending');
  assert.deepEqual(f.dispatches,[]);
});

test('dismissing bot approval revokes an already green readiness status',async()=>{
  const f=fixture();
  f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status:'completed'});
  f.statuses.push({context:'pr readiness',state:'success',target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
  f.reviews.push({id:1,user:{id:3,type:'Bot',login:'github-actions[bot]'},commit_id:f.pr.head.sha,state:'DISMISSED'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.match(f.statuses.at(-1).description,/bot approval/);
  assert.equal(f.dispatches.length,0);
});

test('only the bot assessment bound to the completed run preserves green readiness',async()=>{
  for (const body of ['waived', '<!-- savior-assessment:'+ 'a'.repeat(40)+':'+ 'b'.repeat(40)+':12:1 -->']) {
    const f=fixture();
    f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status:'completed'});
    f.statuses.push({context:'pr readiness',state:'success',target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
    f.reviews.push({id:1,user:{id:3,type:'Bot',login:'github-actions[bot]'},commit_id:f.pr.head.sha,state:'APPROVED',body});
    await reconcile(f);
    assert.equal(f.statuses.at(-1).state,body==='waived'?'pending':'success');
  }
});

test('unavailable permission evidence revokes green readiness and spends nothing',async()=>{
  const f=fixture();
  f.statuses.push({context:'pr readiness',state:'success'});
  f.github.rest.repos.getCollaboratorPermissionLevel=async()=>{throw Error('unavailable');};
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'pending');
  assert.match(f.statuses.at(-1).description,/unable to verify/);
  assert.equal(f.dispatches.length,0);
});

test('a fresh human approval resumes the same contributor revision without a command',async()=>{
  const f=fixture();
  f.pr.user={id:1,login:'contributor',type:'User'};
  f.github.rest.repos.getCollaboratorPermissionLevel=async({username})=>({data:{role_name:username==='reviewer'?'maintain':'read'}});
  f.github.rest.repos.getContent=async()=>({data:{type:'file',encoding:'base64',content:Buffer.from('* @reviewer').toString('base64')}});
  f.github.rest.pulls.listFiles='files';
  const paginate=f.github.paginate;
  f.github.paginate=async method=>method==='files'?[{filename:'README.md'}]:paginate(method);
  f.runs.push({id:12,created_at:'2026-12-03T10:00:00Z',run_attempt:1,head_sha:f.pr.base.sha,
    display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`,status:'completed',conclusion:'failure'});
  f.reviews.push({id:1,commit_id:f.pr.head.sha,state:'APPROVED',submitted_at:'2026-12-03T10:01:00Z',user:{id:2,type:'User',login:'reviewer'}});
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
  f.runs.push({...f.runs[0],id:13,created_at:'2026-12-03T10:02:00Z'});
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
});

test('an admitted local bot assessment is preserved without cancelling its run',async()=>{
  const f=fixture();
  f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha} local 77`,status:'completed',conclusion:'success'});
  f.statuses.push({context:'pr readiness',state:'success',target_url:'https://github.com/org/repo/actions/runs/12/attempts/1'});
  f.reviews.push({id:1,user:{id:360859138,type:'Bot',login:'local-review[bot]'},commit_id:f.pr.head.sha,state:'APPROVED',body:'<!-- savior-local-review:77:digest -->'});
  await reconcile(f);
  assert.equal(f.statuses.at(-1).state,'success');
  assert.deepEqual(f.cancelled,[]);
  assert.deepEqual(f.dispatches,[]);
});

test('a budget stop resumes once for the approved receipt while run listing catches up', async t=>{
  const f=fixture();
  const {default:receipt}=await import('../tools/local_review/receipt.cjs');
  const title=`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`;
  const url='https://github.com/org/repo/actions/runs/12/attempts/1';
  f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,display_title:title,status:'completed',conclusion:'success'});
  f.statuses.push({context:'pr readiness',description:'local review required',state:'pending',target_url:url});
  const review={id:15,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:f.pr.head.sha,
    body:'<!-- savior-local-review:77:digest -->'};
  f.github.rest.checks={listForRef:'checks'};
  const read=f.github.paginate;
  f.github.paginate=async method=>method==='checks'?[]:read(method);
  f.context.payload.inputs={pr_number:'1',local_check_id:'77'};
  f.core.warning=()=>{};
  t.mock.method(receipt,'validate_receipt',async()=>{throw Error('stale budget stop')});
  f.reviews.push(review);
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
  receipt.validate_receipt.mock.mockImplementation(async()=>review.body);
  for (const [state,head] of [['DISMISSED',f.pr.head.sha],['APPROVED','old head']]) {
    Object.assign(review,{state,commit_id:head});
    await reconcile(f);
    assert.equal(f.dispatches.length,0);
  }
  Object.assign(review,{state:'APPROVED',commit_id:f.pr.head.sha});
  // The hosted review produced its budget artifact before the parallel unit job failed.
  f.runs[0].conclusion='failure';
  f.statuses.push({context:'pr readiness',state:'failure',description:'required checks failed: unit tests',target_url:url});
  f.context.payload.inputs={};
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
  f.context.payload.inputs={pr_number:'1',local_check_id:'77'};
  await reconcile(f);
  await reconcile(f);
  f.context.payload.inputs={};
  await reconcile(f);
  assert.equal(f.dispatches.length,1);
  assert.equal(f.dispatches[0].inputs.local_check_id,'77');
});

test('an explicit local retry revalidates the receipt after a failed attempt',async t=>{
  const f=fixture();
  const {default:receipt}=await import('../tools/local_review/receipt.cjs');
  const url='https://github.com/org/repo/actions/runs/13/attempts/1';
  f.runs.push({id:13,run_attempt:1,head_sha:f.pr.base.sha,status:'completed',conclusion:'failure',
    display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha} local 77`});
  f.statuses.push({context:'pr readiness',state:'failure',target_url:url});
  const review={id:20,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:f.pr.head.sha,
    body:'<!-- savior-local-review:77:digest -->'};
  f.reviews.push(review);
  f.github.rest.checks={listForRef:'checks'};
  const read=f.github.paginate;
  f.github.paginate=async method=>method==='checks'?[]:read(method);
  const validate=t.mock.method(receipt,'validate_receipt',async()=>review.body);
  await reconcile(f);
  assert.equal(f.dispatches.length,0);
  f.context.payload.inputs={pr_number:'1',local_check_id:'77'};
  await reconcile(f);
  await reconcile(f);
  assert.equal(validate.mock.callCount(),1);
  assert.deepEqual(f.dispatches.map(d=>d.inputs.local_check_id),['77']);
});

test('a local verdict arriving before, during or after tests uses the same validation attempt',async()=>{
  const {default:receipt}=await import('../tools/local_review/receipt.cjs');
  for (const state of ['before','in_progress','completed']) {
    const f=fixture();
    const repo={id:receipt.repo_id,full_name:'org/repo'};
    f.pr.base.repo=repo;
    f.pr.head.repo=repo;
    f.context.payload={repository:repo,inputs:{pr_number:'1',local_check_id:'77'}};
    f.context.ref='refs/heads/main';
    f.core.warning=assert.fail;
    const user={id:73,login:'operator',type:'User'};
    f.github.rest.repos.getCollaboratorPermissionLevel=async()=>({data:{user,role_name:'maintain'}});
    const check={id:77,app:{id:receipt.app_id},name:receipt.check_name,head_sha:f.pr.head.sha,status:'completed',
      conclusion:'success',output:{text:'complete report'},external_id:receipt.maintainer_receipt_id(f.pr,user,'e'.repeat(64))};
    f.github.rest.checks={get:async()=>({data:check}),listForRef:'checks'};
    f.reviews.push({id:3,user:{id:360859138,type:'Bot'},state:'APPROVED',commit_id:f.pr.head.sha,body:receipt.marker(check)});
    const gate={name:'required_checks',conclusion:null};
    f.github.rest.actions.listJobsForWorkflowRunAttempt='jobs';
    const read=f.github.paginate;
    f.github.paginate=async method=>method==='jobs' ? [gate] : method==='checks' ? [check] : read(method);
    if (state==='before') {
      await reconcile(f);
      await reconcile(f);
      assert.deepEqual(f.dispatches.map(d=>d.inputs.local_check_id),['77']);
      continue;
    }
    const url='https://github.com/org/repo/actions/runs/12/attempts/1';
    f.runs.push({id:12,run_attempt:1,head_sha:f.pr.base.sha,status:state,
      display_title:`pr validation #1 ${f.pr.head.sha} ${f.pr.base.sha}`});
    f.statuses.push({context:'pr readiness',state:'pending',target_url:url});
    for (const conclusion of [null,'failure','skipped','cancelled','success']) {
      gate.conclusion=conclusion;
      await reconcile(f);
      assert.equal(f.statuses.at(-1).state,conclusion==='success'?'success':'pending');
    }
    f.context.payload.inputs={};
    const count=f.statuses.length;
    await reconcile(f);
    assert.equal(f.statuses.length,count);
    assert.deepEqual(f.dispatches,[]);
    assert.deepEqual(f.cancelled,[]);
    f.reviews[0].state='DISMISSED';
    await reconcile(f);
    assert.equal(f.statuses.at(-1).state,'pending');
  }
});
