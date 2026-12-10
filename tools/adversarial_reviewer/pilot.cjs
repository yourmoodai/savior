// Artifact reservations survive runner loss. Missing reconciliation consumes the pilot.
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const pilot = 'haiku45-pilot-20261015';

async function jobs_for_run(github, repo, run) {
  const actions = github.rest.actions;
  const query = {...repo, run_id:run.id, per_page:30};
  try {
    return await github.paginate(actions.listJobsForWorkflowRun, {...query, filter:'all'});
  } catch (error) {
    if (![502,503,504].includes(error.status) || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw error;
  }

  const jobs = [];
  for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
    const rows = await github.paginate(actions.listJobsForWorkflowRunAttempt, {...query, attempt_number:attempt});
    if (!rows.length) throw Error('empty job history for workflow run attempt');
    if (rows.some(job => job.run_id !== run.id || job.run_attempt !== attempt)) {
      throw Error('job does not match the requested run attempt');
    }
    jobs.push(...rows);
  }
  const {data:current} = await actions.getWorkflowRun({...repo, run_id:run.id});
  if (current.id !== run.id || current.run_attempt !== run.run_attempt) throw Error('workflow run attempt count changed');
  return jobs;
}

const checkpoint_name = pilot+'-checkpoint-v1';
// The first checkpoint is the cumulative ledger from a completed full audit.
const initial_checkpoint = {
  id:15879835244, run:47402887788, before:'2026-12-04T18:57:37Z',
  digest:'sha256:44dec2dd317feab16e58f10037febe020a43a52677b59fb027a7fd8eec3de18e',
};

async function each_batch(values, work) {
  for (let offset=0; offset<values.length; offset+=6)
    await Promise.all(values.slice(offset,offset+6).map(work));
}

async function checkpoint(github, repo, owned, runs) {
  const candidates = owned.filter(a=>a.name===checkpoint_name && !a.expired)
    .sort((a,b)=>b.id-a.id).slice(0,3);
  for (const artifact of candidates) {
    const run = runs.get(artifact.workflow_run.id);
    if (run.event!=='workflow_dispatch' || run.head_branch!=='main' ||
        run.path!=='.github/workflows/pr-validation.yml') continue;
    // Other jobs in the same run may upload artifacts. Only the trusted verdict
    // step can bind its own immutable upload ID to a successful restoration.
    const jobs = await jobs_for_run(github,repo,run);
    for (const job of jobs) {
      if (!['review / adversarial verdict','review / code review'].includes(job.name) || job.run_id!==run.id ||
          !job.steps?.some(s=>s.name==='sealed pilot checkpoint '+artifact.id && s.conclusion==='success')) continue;
      const audit = job.steps.find(s=>s.name==='restore pilot budget' && s.conclusion==='success');
      if (audit && Number.isFinite(Date.parse(audit.started_at)))
        return {id:artifact.id,before:audit.started_at,digest:artifact.digest};
    }
  }
  const seed = owned.find(a=>a.id===initial_checkpoint.id && !a.expired &&
    a.workflow_run.id===initial_checkpoint.run && a.digest===initial_checkpoint.digest);
  return seed && initial_checkpoint;
}

module.exports = async function restore({github,context}) {
  const [artifacts,...workflows] = await Promise.all([
    github.paginate(github.rest.actions.listArtifactsForRepo,{...context.repo,per_page:100}),
    ...['adversarial-review.yml','pr-validation.yml'].map(workflow_id=>
      github.paginate(github.rest.actions.listWorkflowRuns,{...context.repo,workflow_id,per_page:100})),
  ]);
  // GitHub caps filtered workflow searches at 1,000 runs. Paginate the unfiltered
  // workflows and apply the pilot start locally so older reruns remain visible.
  const history = workflows.flat().filter(run=>!(Date.parse(run.created_at)<Date.parse('2026-10-15T00:00:00Z')));
  const allRuns = [...new Map(history.map(run=>[run.id,run])).values()];
  const runs = allRuns.filter(run=>run.event==='pull_request_target' ||
    (['push','workflow_dispatch','issue_comment'].includes(run.event) && ['main','develop'].includes(run.head_branch)));
  const by_id = new Map(runs.map(run=>[run.id,run]));
  const owned = artifacts.filter(a=>by_id.has(a.workflow_run?.id));
  const prior = await checkpoint(github,context.repo,owned,by_id);
  fs.mkdirSync('review-result',{recursive:true});
  const closed = new Set();
  if (prior) {
    const archive = await github.rest.actions.downloadArtifact({...context.repo,artifact_id:prior.id,archive_format:'zip'});
    const bytes = Buffer.from(archive.data);
    if ('sha256:'+createHash('sha256').update(bytes).digest('hex')!==prior.digest)
      throw Error('pilot checkpoint digest mismatch');
    fs.writeFileSync('review-result/previous-ledger.zip',bytes);
    // A rerun updates the run, even when its original creation date is old.
    // An active run or a timestamp on the audit boundary must be replayed.
    for (const run of runs)
      if (run.status==='completed' && Date.parse(run.updated_at)<Date.parse(prior.before)) closed.add(run.id);
  }
  const pending_runs = runs.filter(run=>!closed.has(run.id));
  console.log('pilot restore: '+pending_runs.length+' job histories, '+closed.size+' covered by checkpoint');
  const reservations = owned.filter(a=>a.name.startsWith(pilot+'-reserved-'+a.workflow_run.id+'-'));
  const finals = owned.filter(a=>a.name.startsWith(pilot+'-settled-'+a.workflow_run.id+'-'));
  await each_batch(pending_runs,async run=>{
    const jobs = await jobs_for_run(github, context.repo, run);
    for (const job of jobs) {
      // Partial reruns copy completed jobs under new IDs and attempt numbers.
      // Only identical execution evidence can reuse the original reservation.
      const original = jobs.filter(candidate=>
        candidate.run_attempt <= job.run_attempt && candidate.name === job.name &&
        candidate.started_at && candidate.started_at === job.started_at &&
        candidate.completed_at && candidate.completed_at === job.completed_at &&
        JSON.stringify(candidate.steps) === JSON.stringify(job.steps))
        .reduce((attempt,candidate)=>Math.min(attempt,candidate.run_attempt),job.run_attempt);
      if (job.steps?.some(step=>step.name==='persist pilot reservation' && step.conclusion==='success') &&
          !reservations.some(a=>a.workflow_run?.id===run.id && a.name.endsWith('-'+original))) {
        throw Error('pilot reservation artifact is missing; refusing to reset spending');
      }
    }
  });
  const recoveries = [];
  const unresolved = new Set();
  const pending_reservations = reservations.filter(a=>!closed.has(a.workflow_run.id) ||
    !(Date.parse(a.created_at)<Date.parse(prior.before)));
  for (const reserved of pending_reservations) {
    const settled = finals.find(a=>a.name===reserved.name.replace('-reserved-','-settled-'));
    if (reserved.expired || !settled || settled.expired) {
      const key = reserved.name.slice((pilot+'-reserved-').length);
      if (!/^[0-9]+-[0-9]+$/.test(key)) throw Error('invalid reservation identity');
      const path = require('node:path').join(__dirname,'recoveries',key+'.json');
      if (!fs.existsSync(path)) throw Error(`pilot run ${reserved.workflow_run.id} reservation ${reserved.name} is unresolved or expired; remaining budget is unavailable`);
      const recovery = JSON.parse(fs.readFileSync(path,'utf8'));
      if (recovery.reservation_artifact_id !== reserved.id || recovery.run !== reserved.workflow_run.id ||
          `${recovery.run}-${recovery.attempt}` !== key || !Number.isSafeInteger(recovery.nanodollars) || recovery.nanodollars <= 0) throw Error('invalid recovery evidence');
      recoveries.push(recovery);
      unresolved.add(reserved.id);
    }
  }
  fs.mkdirSync('review-result/previous-ledgers',{recursive:true});
  fs.writeFileSync('review-result/recoveries.json',JSON.stringify(recoveries));
  // Reconcile every branch of history; artifact IDs do not establish chronology.
  await each_batch(pending_reservations.filter(a=>!unresolved.has(a.id)),async reserved=>{
    const settled = finals.find(a=>a.name===reserved.name.replace('-reserved-','-settled-'));
    const archive = await github.rest.actions.downloadArtifact({...context.repo,artifact_id:settled.id,archive_format:'zip'});
    fs.writeFileSync(`review-result/previous-ledgers/${settled.id}.zip`,Buffer.from(archive.data));
  });
  fs.mkdirSync('review-result/previous-qualifications',{recursive:true});
  const qualifications = owned.filter(a=>a.name==='review-qualification' && !a.expired &&
    Date.now()-Date.parse(a.created_at) <= 90*86400000).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)).slice(0,5);
  await each_batch(qualifications.filter(a=>a.size_in_bytes <= 20000000),async artifact=>{
    const archive = await github.rest.actions.downloadArtifact({...context.repo,artifact_id:artifact.id,archive_format:'zip'});
    fs.writeFileSync(`review-result/previous-qualifications/${artifact.id}.zip`,Buffer.from(archive.data));
  });
  fs.mkdirSync('review-result/previous-caches',{recursive:true});
  const caches = owned.filter(a=>a.name==='review-cache' && !a.expired &&
    Date.now()-Date.parse(a.created_at) <= 7*86400000).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)).slice(0,10);
  await each_batch(caches.filter(a=>a.size_in_bytes <= 20000000),async artifact=>{
    const archive = await github.rest.actions.downloadArtifact({...context.repo,artifact_id:artifact.id,archive_format:'zip'});
    fs.writeFileSync(`review-result/previous-caches/${artifact.id}.zip`,Buffer.from(archive.data));
  });
  fs.writeFileSync('review-result/reservation.json',JSON.stringify({pilot,run:context.runId,attempt:process.env.GITHUB_RUN_ATTEMPT,maximum_usd:11}));
};
