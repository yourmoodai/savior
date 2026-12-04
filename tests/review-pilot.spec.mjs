import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import restore from '../tools/adversarial_reviewer/pilot.cjs';

const prefix='haiku45-pilot-20261015-';
function fixture({artifacts=[],jobs=[],runs=[{id:4,event:'push',head_branch:'develop'}]}={}) {
  return {context:{repo:{owner:'yourmoodai',repo:'savior'},runId:5},github:{
    rest:{actions:{listArtifactsForRepo:'artifacts',listWorkflowRuns:'runs',listJobsForWorkflowRun:'jobs',downloadArtifact:async()=>({data:Buffer.from('ledger archive')})}},
    paginate:async method=>({artifacts,jobs,runs})[method],
  }};
}
const reserved={id:10,name:prefix+'reserved-4-1',workflow_run:{id:4},expired:false};
const settled={id:11,name:prefix+'settled-4-1',workflow_run:{id:4},expired:false};

test('pilot accounts for all attempts when the combined GitHub jobs endpoint fails', async () => {
  const run = {id:4,event:'push',head_branch:'main',run_attempt:2};
  const artifacts = [];
  const options = fixture({runs:[run],artifacts});
  const {github} = options;
  const actions = github.rest.actions;
  actions.listJobsForWorkflowRunAttempt = 'attempt';
  let current_attempt = 2;
  actions.getWorkflowRun = async () => ({data:{id:run.id,run_attempt:current_attempt}});
  const paginate = github.paginate;
  const attempts = [];
  let unavailable = 0;
  let empty = 1;
  let charged = false;
  github.paginate = async (method, args) => {
    if (method === 'jobs') throw Object.assign(Error('combined jobs unavailable'), {status:502});
    if (method !== 'attempt') return paginate(method, args);
    attempts.push(args.attempt_number);
    assert.equal(args.run_id, run.id);
    if (args.attempt_number === unavailable) throw Error('attempt unavailable');
    if (args.attempt_number === empty) return [];
    const steps = charged ? [{name:'persist pilot reservation',conclusion:'success'}] : [];
    return [{id:20+args.attempt_number,name:'adversarial verdict',run_id:run.id,run_attempt:args.attempt_number,
      started_at:'2026-12-01T01:00:00Z',completed_at:'2026-12-01T01:01:00Z',steps}];
  };
  const previous = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'savior-pilot-attempts-'));
  process.chdir(temp);
  try {
    await assert.rejects(restore(options), /empty job history/);
    assert.equal(fs.existsSync('review-result/reservation.json'), false);
    empty = 0;
    attempts.length = 0;
    await restore(options);
    assert.deepEqual(attempts, [1,2]);
    charged = true;
    artifacts.push(reserved,settled);
    await restore(options);
    artifacts.length = 0;
    await assert.rejects(restore(options), /reservation artifact is missing/);
    charged = false;
    unavailable = 2;
    await assert.rejects(restore(options), /attempt unavailable/);
    unavailable = 0;
    current_attempt = 3;
    await assert.rejects(restore(options), /attempt count changed/);
  } finally {
    process.chdir(previous);
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('pilot restores reconciliation, rejects uncertain or missing history',async()=>{
  const previous=process.cwd();
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'savior-pilot-'));
  process.chdir(temp);
  try {
    await restore(fixture());
    assert.equal(JSON.parse(fs.readFileSync('review-result/reservation.json')).maximum_usd,11);
    await restore(fixture({artifacts:[reserved,settled]}));
    assert.equal(fs.readFileSync('review-result/previous-ledgers/11.zip','utf8'),'ledger archive');
    const olderIdReservation={...reserved,id:3,name:prefix+'reserved-6-1',workflow_run:{id:6}};
    const olderIdSettled={...settled,id:2,name:prefix+'settled-6-1',workflow_run:{id:6}};
    await restore(fixture({artifacts:[reserved,settled,olderIdReservation,olderIdSettled],
      runs:[{id:4,event:'push',head_branch:'develop'},{id:6,event:'push',head_branch:'develop'}]}));
    assert.equal(fs.readFileSync('review-result/previous-ledgers/2.zip','utf8'),'ledger archive');
    const recovered = {...reserved,id:12025189225,name:prefix+'reserved-38852112712-1',workflow_run:{id:38852112712}};
    await restore(fixture({artifacts:[recovered],runs:[{id:38852112712,event:'push',head_branch:'develop'}]}));
    assert.equal(JSON.parse(fs.readFileSync('review-result/recoveries.json'))[0].nanodollars,520676980);
    await assert.rejects(restore(fixture({artifacts:[{...recovered,id:1}],runs:[{id:38852112712,event:'push',head_branch:'develop'}]})),/invalid recovery/);
    await assert.rejects(restore(fixture({artifacts:[reserved]})),/unresolved/);
    await assert.rejects(restore(fixture({artifacts:[reserved,{...settled,expired:true}]})),/expired/);
    await assert.rejects(restore(fixture({jobs:[{run_attempt:1,steps:[{name:'persist pilot reservation',conclusion:'success'}]}]})),/missing/);
    const original={id:20,name:'adversarial verdict',run_attempt:1,
      started_at:'2026-10-22T16:51:16Z',completed_at:'2026-10-22T17:04:46Z',
      steps:[{name:'persist pilot reservation',conclusion:'success',
        started_at:'2026-10-22T16:51:59Z',completed_at:'2026-10-22T16:52:00Z'}]};
    const carried={...original,id:21,run_attempt:2};
    await restore(fixture({artifacts:[reserved,settled],jobs:[carried,original]}));
    await assert.rejects(restore(fixture({artifacts:[reserved,settled],jobs:[carried]})),/missing/);
    await assert.rejects(restore(fixture({jobs:[original,carried]})),/missing/);
    await assert.rejects(restore(fixture({artifacts:[reserved,settled],jobs:[original,
      {...carried,started_at:'2026-10-27T18:38:45Z'}]})),/missing/);
    await assert.rejects(restore(fixture({artifacts:[reserved,settled],jobs:[original,
      {...carried,steps:[{...original.steps[0],completed_at:'2026-10-27T18:39:00Z'}]}]})),/missing/);
    await restore(fixture({artifacts:[reserved,settled,
      {...reserved,id:12,name:prefix+'reserved-4-2'},
      {...settled,id:13,name:prefix+'settled-4-2'}],
      jobs:[original,{...carried,started_at:'2026-10-27T18:38:45Z'}]}));
    assert.equal(fs.readFileSync('review-result/previous-ledgers/13.zip','utf8'),'ledger archive');
    fs.unlinkSync('review-result/previous-ledgers/11.zip');
    await restore(fixture({artifacts:[reserved,settled],runs:[{id:4,event:'issue_comment',head_branch:'main'}]}));
    assert.equal(fs.readFileSync('review-result/previous-ledgers/11.zip','utf8'),'ledger archive');
    fs.unlinkSync('review-result/previous-ledgers/11.zip');
    await restore(fixture({artifacts:[reserved,settled],runs:[{id:4,event:'issue_comment',head_branch:'feature/untrusted'}]}));
    assert.equal(fs.existsSync('review-result/previous-ledgers/11.zip'),false);
    await restore(fixture({artifacts:[reserved,settled],runs:[{id:4,event:'pull_request',head_branch:'evil'}]}));
    assert.equal(fs.existsSync('review-result/previous-ledgers/11.zip'),false);
  } finally {
    process.chdir(previous);
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('a sealed checkpoint replaces only completed history older than its audit', async () => {
  const before = '2026-12-04T12:00:00Z';
  const done = {event:'workflow_dispatch',head_branch:'main',status:'completed',
    path:'.github/workflows/pr-validation.yml',run_attempt:1};
  const previous = {...done,id:40,updated_at:'2026-12-04T11:00:00Z'};
  const producer = {...done,id:41,updated_at:'2026-12-04T12:01:00Z'};
  const pending = {...done,id:42,updated_at:before};
  const bytes = Buffer.from('checkpoint test archive');
  const artifact = {id:400,name:prefix+'checkpoint-v1',workflow_run:{id:41},
    digest:'sha256:'+createHash('sha256').update(bytes).digest('hex')};
  const options = fixture({runs:[previous,producer,pending],artifacts:[artifact]});
  const original = options.github.paginate;
  const queried = [];
  let seal = 'sealed pilot checkpoint 400';
  let charged = false;
  options.github.paginate = async (method,args) => {
    if (method!=='jobs') return original(method,args);
    queried.push(args.run_id);
    if (args.run_id===41) return [{name:'review / adversarial verdict',run_id:41,run_attempt:1,
      steps:[{name:'restore pilot budget',conclusion:'success',started_at:before},{name:seal,conclusion:'success'}]}];
    return charged && args.run_id===40 ? [{run_attempt:2,steps:[{name:'persist pilot reservation',conclusion:'success'}]}] : [];
  };
  options.github.rest.actions.downloadArtifact = async () => ({data:bytes});
  const cwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'savior-checkpoint-'));
  try {
    process.chdir(temp);
    await restore(options);
    assert.ok(!queried.includes(40));
    assert.ok(queried.includes(42));
    assert.deepEqual(fs.readFileSync('review-result/previous-ledger.zip'),bytes);
    queried.length = 0;
    previous.status = 'in_progress';
    previous.run_attempt = 2;
    charged = true;
    await assert.rejects(restore(options), /reservation artifact is missing/);
    assert.ok(queried.includes(40));
    previous.status = 'completed';
    previous.updated_at = before;
    await assert.rejects(restore(options), /reservation artifact is missing/);
    previous.updated_at = '2026-12-04T11:00:00Z';
    seal = 'sealed pilot checkpoint 999';
    await assert.rejects(restore(options), /reservation artifact is missing/);
    seal = 'sealed pilot checkpoint 400';
    artifact.digest = 'sha256:'+'0'.repeat(64);
    await assert.rejects(restore(options), /checkpoint digest mismatch/);
  } finally {
    process.chdir(cwd);
    fs.rmSync(temp,{recursive:true,force:true});
  }
});
