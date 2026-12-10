const {authorization} = require('./review_policy.cjs');
const {publish_review_readiness} = require('./pr_validation.cjs');
const {lost_handoff,validation_jobs} = require('./review_interrupt.cjs');

const receipt = require('../local_review/receipt.cjs');

async function continuation({github, context, pr, reviews, runs, title, retry}) {
  const review = reviews.find(row=>receipt.is_review_bot(row.user));
  if (review?.state!=='APPROVED' || review.commit_id!==pr.head.sha) return;
  const id = /^<!-- savior-local-review:([1-9]\d*):/.exec(review.body || '')?.[1];
  if (!id || (!retry && runs.some(run=>run.display_title===title+' local '+id))) return;
  const marker = await receipt.validate_receipt({github,context,pr,id});
  if (!review.body.startsWith(marker)) throw Error('local approval does not match its receipt');
  const checks = await github.paginate(github.rest.checks.listForRef, {...context.repo,ref:pr.head.sha,
    check_name:receipt.check_name,filter:'all',per_page:100});
  const history = await github.paginate(github.rest.pulls.listReviews,{...context.repo,pull_number:pr.number,per_page:100});
  receipt.assert_no_conflict(checks,history,pr);
  const latest = receipt.latest_reviews(history);
  if (latest.some(row=>row.state==='CHANGES_REQUESTED') || !latest.some(row=>row.id===review.id && row.state==='APPROVED'))
    throw Error('local approval superseded');
  return id;
}

module.exports = async function reconcile({github, context, core}) {
  const requested = context.payload.inputs?.pr_number;
  if (requested && !/^[1-9]\d*$/.test(requested)) throw Error('invalid pr');
  const signal = context.payload.inputs?.local_check_id;
  if (signal && (!requested || !/^[1-9]\d*$/.test(signal))) throw Error('invalid local review signal');
  const pulls = requested ? [(await github.rest.pulls.get({...context.repo, pull_number:Number(requested)})).data] :
    await github.paginate(github.rest.pulls.list, {...context.repo, state:'open', base:'main', per_page:100});
  for (const hint of context.payload.workflow_run?.pull_requests || []) {
    if (Number.isSafeInteger(hint.number) && hint.number > 0 && !pulls.some(pr=>pr.number === hint.number))
      pulls.push({number:hint.number});
  }
  const runs = await github.paginate(github.rest.actions.listWorkflowRuns,
    {...context.repo, workflow_id:'pr-validation.yml', event:'workflow_dispatch', branch:'main', per_page:100});
  const explicit_retry = Boolean(requested && !signal);
  let dispatched = false;
  const failed_pulls=[];
  for (const candidate of pulls) {
    try {
      await reconcile_pull(candidate);
    } catch (error) {
      if (requested) throw error;
      core.warning('could not reconcile PR '+candidate.number+': '+error.message);
      failed_pulls.push(candidate.number);
    }
  }
  if (failed_pulls.length) throw Error('could not reconcile pull requests: '+failed_pulls.join(', '));

  async function reconcile_pull(candidate) {
    const pr = (await github.rest.pulls.get({...context.repo, pull_number:candidate.number})).data;
    if (pr.base.repo?.full_name !== `${context.repo.owner}/${context.repo.repo}` || pr.base.ref !== 'main') return;
    const prefix = `pr validation #${pr.number} `;
    const title = `${prefix}${pr.head.sha} ${pr.base.sha}`;
    const related = runs.filter(run=>run.display_title?.startsWith(prefix));
    const current = run=>run.head_sha === pr.base.sha &&
      (run.display_title === title || new RegExp(`^${title} local [1-9]\\d*$`).test(run.display_title));
    let policy, reviews = [];
    try {
      policy = await authorization({github, context}, pr);
      reviews = receipt.latest_reviews(await github.paginate(
        github.rest.pulls.listReviews, {...context.repo, pull_number:pr.number, per_page:100}));
    } catch {
      policy = {authorized:false, reason:'unable to verify current review authorization'};
    }
    const changes_requested = reviews.some(review=>review.state === 'CHANGES_REQUESTED');
    for (const run of related) {
      if (run.status !== 'completed' && (!policy.authorized || !current(run)))
        await github.rest.actions.cancelWorkflowRun({...context.repo, run_id:run.id});
    }
    const {data} = await github.rest.repos.getCombinedStatusForRef({...context.repo, ref:pr.head.sha, per_page:100});
    let status = data.statuses.find(row=>row.context === 'pr readiness');
    const dispatch_failed = 'local validation dispatch failed for '+pr.base.sha+'; retry from the local reviewer';
    const dispatch_reservation = () => status?.state==='pending' &&
      /^dispatching validation for local review ([1-9]\d*)(?: on ([a-f0-9]{40}))?$/.exec(status.description);
    async function still_current(expected) {
      const {data:combined}=await github.rest.repos.getCombinedStatusForRef({...context.repo,ref:pr.head.sha,per_page:100});
      const current=combined.statuses.find(row=>row.context === 'pr readiness');
      return current && current.id===expected.id && current.state===expected.state &&
        current.target_url===expected.target_url && current.description===expected.description;
    }
    async function revoke_success(description,target_url=status?.target_url) {
      if (!status || (status.state!=='success' && target_url===status.target_url)) return true;
      if (!await still_current(status)) return false;
      const pending={...context.repo,sha:pr.head.sha,context:'pr readiness',state:'pending',description,target_url};
      const written=await github.rest.repos.createCommitStatus(pending);
      status=written?.data || pending;
      return true;
    }
    const status_local_id=/^required checks passed with local review ([1-9]\d*)$/.exec(status?.description)?.[1];
    function approval_missing(id,attempt,local_id=status_local_id) {
      const bot=reviews.find(row=>local_id ? receipt.is_review_bot(row.user) : row.user?.type === 'Bot' && row.user.login === 'github-actions[bot]');
      const marker=local_id ? `<!-- savior-local-review:${local_id}:` : `<!-- savior-assessment:${pr.head.sha}:${pr.base.sha}:${id}:${attempt} -->`;
      return status?.state === 'success' && (bot?.state !== 'APPROVED' || bot.commit_id !== pr.head.sha || !bot.body?.startsWith(marker));
    }
    const newest_first=(a,b)=>b.id-a.id || b.run_attempt-a.run_attempt;
    let latest = related.filter(current).sort(newest_first)[0];
    const pr_url=`${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pr.number}`;
    const run_prefix=`${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/`;
    const owner=status?.target_url?.startsWith(run_prefix) && /^([1-9]\d*)\/attempts\/([1-9]\d*)$/.exec(status.target_url.slice(run_prefix.length));
    const replacement='replacement validation for '+pr.base.sha;
    const first='requesting '+replacement, second='retrying '+replacement, stopped='maintainer retry required for '+replacement;
    const reserved=[first,second,stopped].includes(status?.description);
    function blocks_replacement(run, include_owner, completed) {
      const id=completed?.id ?? Number(owner[1]), attempt=completed?.run_attempt ?? Number(owner[2]);
      return current(run) && (run.status!=='completed' || run.id>id ||
        (run.id===id && (run.run_attempt>attempt || (include_owner && run.run_attempt===attempt))));
    }
    async function replacement_blocked(runs,include_owner,completed) {
      const blocking=runs.filter(run=>blocks_replacement(run,include_owner,completed)).sort(newest_first)[0];
      if (!blocking) return false;
      if (!owner || blocking.id>Number(owner[1]) ||
          (blocking.id===Number(owner[1]) && blocking.run_attempt>Number(owner[2])))
        await revoke_success('native checks require current validation',run_prefix+blocking.id+'/attempts/'+blocking.run_attempt);
      return true;
    }
    async function request_replacement(completed,missing_owner=false) {
      if (signal || dispatched) return;
      if (reserved && status.state==='pending' && Date.now()-Date.parse(status.created_at)<120_000) return;
      if (status.description===stopped && !explicit_retry) return;
      const found=await github.paginate(github.rest.actions.listWorkflowRuns,
        {...context.repo,workflow_id:'pr-validation.yml',event:'workflow_dispatch',branch:'main',head_sha:pr.base.sha,per_page:100});
      if (await replacement_blocked(found,missing_owner,completed)) return;
      const {data:combined}=await github.rest.repos.getCombinedStatusForRef({...context.repo,ref:pr.head.sha,per_page:100});
      const fresh=combined.statuses.find(row=>row.context === 'pr readiness');
      if (!fresh || fresh.target_url!==status.target_url || fresh.id!==status.id ||
          fresh.state!==status.state || fresh.description!==status.description) return;
      const target_url=completed ? run_prefix+completed.id+'/attempts/'+completed.run_attempt : status.target_url;
      if (status.description===second && !explicit_retry) {
        await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',state:'error',description:stopped,target_url});
        return;
      }
      try {
        await dispatch_validation(undefined,target_url,status.description===first ? second : first,Boolean(completed),fresh);
      } catch (error) {
        if (explicit_retry) throw error;
        core.warning('replacement validation unavailable for PR '+pr.number+': '+error.message);
      }
    }
    async function unavailable_owner(error) {
      core.warning('could not verify readiness owner for PR '+pr.number+': '+error.message);
      // A hosted assessment binds its run and base. Local approvals require a separate native gate for that base.
      if (status.state==='success') {
        if (changes_requested || status_local_id || approval_missing(owner[1],owner[2])) {
          await revoke_success(changes_requested ? 'outstanding request for changes' : 'current approval requires verification');
          if (!requested) return;
        } else if (!explicit_retry) return;
      }
      if (![404,410].includes(error.status) || dispatched ||
          await replacement_blocked(related,!explicit_retry)) return;
      if (!explicit_retry && changes_requested &&
          (await receipt.current_verdict({github,context,pr}))?.state==='CHANGES_REQUESTED') return;
      const pending_local=dispatch_reservation();
      if (pending_local && pending_local[2]===pr.base.sha) {
        if (!(Date.now()-Date.parse(status.created_at)>120_000)) return;
        if (!signal && !explicit_retry) {
          if (!await still_current(status)) return;
          await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
            state:'error',description:dispatch_failed,target_url:status.target_url});
          return;
        }
      }
      if (status.description===dispatch_failed && !requested) return;
      if (signal) {
        if (changes_requested || receipt.approval_id(reviews,pr)!==signal) return;
        try {
          const check=await continuation({github,context,pr,reviews,runs:related,title,retry:true});
          if (check!==signal) return;
          const found=await github.paginate(github.rest.actions.listWorkflowRuns,
            {...context.repo,workflow_id:'pr-validation.yml',event:'workflow_dispatch',branch:'main',head_sha:pr.base.sha,per_page:100});
          if (!await replacement_blocked(found,true)) await dispatch_validation(check,status.target_url,undefined,false,status);
        } catch (error) { core.warning('local continuation unavailable: '+error.message); }
        return;
      }
      if (reserved || explicit_retry) return request_replacement(undefined,!explicit_retry);
      if (requested) return;
      // The list and owner endpoints can briefly disagree. Confirm the missing owner on separate polls.
      const missing='confirming missing validation owner for '+pr.base.sha;
      if (status.description === missing && Date.now()-Date.parse(status.created_at)>=120_000) return request_replacement(undefined,true);
      if (status.description === missing && Date.now()-Date.parse(status.created_at) < 120_000) return;
      const {data:combined}=await github.rest.repos.getCombinedStatusForRef({...context.repo,ref:pr.head.sha,per_page:100});
      const fresh=combined.statuses.find(row=>row.context === 'pr readiness');
      if (fresh?.target_url !== status.target_url || fresh.id !== status.id || fresh.description !== status.description || fresh.state !== status.state) return;
      await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',state:'pending',
        description:missing,target_url:status.target_url});
    }
    const obsolete_owner=owner && related.some(run=>run.id === Number(owner[1]) && !current(run));
    if (owner && latest && (latest.id>Number(owner[1]) ||
        (latest.id===Number(owner[1]) && latest.run_attempt>Number(owner[2])))) {
      if (!await revoke_success('native checks require current validation',run_prefix+latest.id+'/attempts/'+latest.run_attempt)) return;
    }
    if (policy.authorized && owner && !obsolete_owner && (Number(owner[1]) > (latest?.id || 0) ||
        (Number(owner[1]) === latest?.id && (Number(owner[2]) > latest.run_attempt || status.state==='success')))) {
      try {
        const {data:observed}=await github.rest.actions.getWorkflowRun({...context.repo,run_id:Number(owner[1])});
        const valid_owner=observed.id===Number(owner[1]) && observed.path==='.github/workflows/pr-validation.yml' &&
          observed.event==='workflow_dispatch' && observed.head_branch==='main' && current(observed);
        if (latest?.id===Number(owner[1]) && latest.run_attempt<Number(owner[2]) && !valid_owner)
          throw Error('newer attempt is not visible yet');
        if (valid_owner) {
          if (observed.run_attempt < Number(owner[2])) throw Error('newer attempt is not visible yet');
          if (observed.run_attempt>Number(owner[2]) &&
              !await revoke_success('native checks require current validation',run_prefix+observed.id+'/attempts/'+observed.run_attempt)) return;
          if (observed.id!==latest?.id || observed.run_attempt>=latest.run_attempt) latest=observed;
        }
      } catch (error) {
        try {
          await unavailable_owner(error);
        } catch (recovery_error) {
          if (explicit_retry) throw recovery_error;
          core.warning('missing-owner recovery unavailable for PR '+pr.number+': '+recovery_error.message);
        }
        return;
      }
    }
    const url = latest && `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${latest.id}/attempts/${latest.run_attempt}`;
    const reservation_url=url || pr_url;
    const local_id = latest && / local ([1-9]\d*)$/.exec(latest.display_title)?.[1];
    const approval_id=receipt.approval_id(reviews,pr);
    const accepted_id=status_local_id || local_id;
    const bot_missing=approval_missing(latest?.id,latest?.run_attempt,accepted_id);
    const hosted_marker=latest && `<!-- savior-assessment:${pr.head.sha}:${pr.base.sha}:${latest.id}:${latest.run_attempt} -->`;
    const hosted_approval=!local_id && latest?.status==='completed' && latest.run_attempt>1 &&
      reviews.some(r=>r.user?.type==='Bot' && r.user.login==='github-actions[bot]' && r.state==='APPROVED' &&
        r.commit_id===pr.head.sha && r.body?.startsWith(hosted_marker));
    const verify_success=Boolean(accepted_id || bot_missing || hosted_approval);
    const human_retry=latest && policy.reviewed_at>Date.parse(latest.created_at) && !signal;
    const budget_stop=()=>status?.state==='pending' && status.target_url===url &&
      ['awaiting local review before starting validation','local review required'].includes(status.description);
    async function remember_attempt(error) {
      if (error.code!=='stale_validation_attempt') return false;
      const target=error.newer_attempt ? run_prefix+latest.id+'/attempts/'+error.newer_attempt : status.target_url;
      await revoke_success('native checks require current validation',target);
      return true;
    }
    if (policy.authorized && !requested && !signal && latest?.status === 'completed' &&
        (status?.target_url === url || (status?.target_url===pr_url && status.state==='pending')) && !local_id) {
      try {
        if (await lost_handoff({github,context,pr,run:latest})) {
          await revoke_success('local review no longer authorizes readiness');
          await request_replacement(latest);
          return;
        }
      } catch (error) {
        core.warning('hosted review recovery unavailable for PR '+pr.number+': '+error.message);
        if (await remember_attempt(error)) return;
        if (changes_requested || bot_missing || accepted_id)
          await revoke_success(changes_requested ? 'outstanding request for changes' : 'local approval requires verification');
        if ((!human_retry && !(budget_stop() && approval_id)) || status?.state==='success') return;
      }
    }
    const failed = local_id && latest.status==='completed' && latest.conclusion!=='success';
    const pending_local=dispatch_reservation();
    const reservation = policy.authorized && !changes_requested && status?.target_url===reservation_url &&
      pending_local && (!pending_local[2] || pending_local[2]===pr.base.sha) && pending_local[1];
    const expired = reservation && Date.now()-Date.parse(status.created_at)>120_000;
    if (reservation && !(expired && signal===reservation)) {
      if (expired) await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
        state:'error',description:dispatch_failed,target_url:reservation_url});
      return;
    }
    const awaiting_dispatch = policy.authorized && reserved && status.target_url === url;
    const same_run=latest && owner && Number(owner[1])===latest.id && Number(owner[2])<=latest.run_attempt;
    const owns_readiness=same_run || (latest && status?.target_url===url) || (status?.target_url===pr_url && status.state==='pending');
    let wait_for_checks=false;
    const local_approval=approval_id && pr.head.repo?.id===receipt.repo_id && pr.base.repo?.id===receipt.repo_id;
    if (policy.authorized && latest && owns_readiness && !changes_requested && (local_approval || hosted_approval)) {
      let verified=false;
      try {
        const jobs=await validation_jobs({github,context,run:latest});
        const gate=jobs.find(job=>job.name==='required_checks');
        const hosted=hosted_approval && jobs.some(job=>job.name==='review / code review' &&
          job.run_attempt===latest.run_attempt && job.conclusion==='success' &&
          job.steps?.some(step=>step.name==='publish verdict' && step.conclusion==='success'));
        verified=gate?.conclusion==='success' && (local_approval || hosted) && await publish_review_readiness({github,context,pr,
          target:{head:pr.head.sha,base:pr.base.sha},url,expected_url:status.target_url,run:latest,hosted});
        if (!verified && verify_success) await revoke_success('current approval requires verification');
        wait_for_checks=latest.status!=='completed' || (!local_id && gate && !explicit_retry && !human_retry);
      } catch (error) {
        core.warning('local approval unavailable: '+error.message);
        if (await remember_attempt(error)) return;
        if (verify_success) await revoke_success('current approval requires verification');
        if ((!explicit_retry && !human_retry && !(budget_stop() && approval_id)) || latest.status!=='completed') return;
      }
      if (verified) {
        if (explicit_retry && latest.status==='completed') await dispatch_validation(undefined,url);
        return;
      }
    }
    if (failed && policy.authorized && !changes_requested && (status?.state!=='failure' || status.target_url!==url)) {
      const jobs=await github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt,
        {...context.repo,run_id:latest.id,attempt_number:latest.run_attempt,per_page:100});
      const job=jobs.find(j=>['failure','timed_out','cancelled'].includes(j.conclusion));
      await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
        state:'failure',description:('validation failed: '+(job?.name || latest.conclusion)).slice(0,140),target_url:url});
    } else if (!policy.authorized || (changes_requested && !awaiting_dispatch) || bot_missing || !latest || status?.target_url !== url) {
      const description = !policy.authorized ? policy.reason : changes_requested ? 'outstanding request for changes' :
        bot_missing ? 'current bot approval dismissed or missing' : 'revision needs current validation';
      const target_url = policy.authorized && latest && (latest.status !== 'completed' || status?.target_url === url) ? url :
        `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/pull/${pr.number}`;
      if (status?.state !== 'pending' || status.description !== description || status.target_url !== target_url)
        await github.rest.repos.createCommitStatus({...context.repo, sha:pr.head.sha, context:'pr readiness',
          state:'pending', description, target_url});
    }
    if (!policy.authorized || wait_for_checks || dispatched) return;
    let check;
    const retry = failed && signal===local_id;
    // The receipt proves the budget stop even if concurrent unit tests reported a failure.
    const hosted = !latest || (latest.status==='completed' && !local_id && (signal || budget_stop()));
    if (!changes_requested && (hosted || retry)) {
      try {
        check = await continuation({github,context,pr,reviews,runs:related,title,retry});
      } catch (error) {
        core.warning('local continuation unavailable: '+error.message);
        if (!explicit_retry && !human_retry && (signal || latest)) return;
      }
    }
    if (signal && signal!==check) return;
    if (awaiting_dispatch && explicit_retry && !check) { await request_replacement(); return; }
    // A new human approval can authorize one retry; polling cannot spend in a loop.
    const fresh_approval = human_retry && status?.state !== 'success';
    if (latest && ((!check && !requested && !fresh_approval) || latest.status !== 'completed')) return;
    await dispatch_validation(check,reservation_url);

    async function dispatch_validation(check,target_url,replacement_notice,handoff,expected) {
      const fresh = (await github.rest.pulls.get({...context.repo, pull_number:pr.number})).data;
      if (fresh.head.sha !== pr.head.sha || fresh.base.sha !== pr.base.sha ||
          !(await authorization({github, context}, fresh)).authorized) return;
      if (expected && check && (await receipt.current_verdict({github,context,pr:fresh,id:check}))?.state !== 'APPROVED') return;
      if (handoff || (replacement_notice && !explicit_retry)) {
        const verdict=await receipt.current_verdict({github,context,pr:fresh});
        if (verdict && (handoff || verdict.state==='CHANGES_REQUESTED')) return;
      }
      if (expected && !await still_current(expected)) return;
      let reservation;
      if (check || replacement_notice) {
        // The controller is serialized; reserve the receipt before the run appears in the list API.
        const pending={...context.repo,sha:pr.head.sha,context:'pr readiness',
          state:'pending',description:replacement_notice || 'dispatching validation for local review '+check+' on '+pr.base.sha,target_url};
        const result=await github.rest.repos.createCommitStatus(pending);
        reservation=result?.data || pending;
      }
      try {
        await github.rest.actions.createWorkflowDispatch({...context.repo, workflow_id:'pr-validation.yml', ref:'main',
          inputs:{pr_number:String(pr.number), head_sha:pr.head.sha, base_sha:pr.base.sha,...(check ? {local_check_id:check} : {})}});
      } catch (error) {
        if (reservation && await still_current(reservation)) await github.rest.repos.createCommitStatus({...context.repo,sha:pr.head.sha,context:'pr readiness',
          state:'error',description:check ? dispatch_failed : 'replacement validation dispatch failed; retry from the PR controller',target_url});
        throw error;
      }
      dispatched = true;
      core.notice(`requested validation for pr #${pr.number}`);
    }
  }
};
