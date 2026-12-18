import type { CatchHandler, Hook, On } from 'claude-code';
import { read_result, max_text_bytes, max_output_bytes } from '../src/protocol';
import { PersonalReview } from './review';
import { Runtime } from './runtime';
import { ClientCompatibility } from './compatibility';
import { failure_reason, failure_recovery } from './failure';
import { SendOnce } from './send_once';

export const recover_submission: CatchHandler<Hook<'prompt.submit'>> = async (_host, event, next) => {
  if (next.called) return next(event);
  return { drop: 'local filtering failed unexpectedly; nothing was sent; check the draft and retry' };
};

export function register(on: On) {
  const review = new PersonalReview();
  const runtime = new Runtime();
  const compatibility = new ClientCompatibility();
  const send_once = new SendOnce();
  let send_once_access: 'qualified' | 'unqualified' = 'unqualified';
  let blocked_reason = '';
  let latest: { original: string; replacement: string } | null = null;
  let generation = 0;
  let submitted = 0;
  let trace_warning = '';
  function clear_block(invalidate: () => void) {
    send_once.reset();
    if (!blocked_reason) return;
    blocked_reason = '';
    invalidate();
  }

  function recovery_hint() {
    if (compatibility.send_once === 'unknown') return 'Cannot verify this Claude version. Check /savior.';
    if (!send_once.action) return 'Approval unavailable for this input. Edit and retry.';
    if (compatibility.send_once === 'unsupported') return 'This Claude version lacks one-time approval. Edit and retry.';
    if (compatibility.send_once === 'unqualified') return 'Approval is off until client testing passes. Edit and retry.';
    return 'Open /savior to review the blocked prompt.';
  }

  on('session.start', async ($, e, next) => {
    const host = {
      run: (request: unknown) => $.process.run([runtime.node, $.plugin.root + '/bridge/review.mjs'], {env: runtime.env, stdin: JSON.stringify(request), timeoutMs: (request as {command?: string}).command === 'scan' ? 600000 : 15000}),
      session: () => $.session.id(), now: () => $.clock.now(),
      enabled: () => $.store.get('personal_review_enabled'),
      save: (enabled: boolean) => $.store.set('personal_review_enabled', enabled),
      invalidate: () => { $.ui.invalidate('ui.render'); },
    };
    latest = null; generation += 1; clear_block(() => $.ui.invalidate('ui.render'));
    compatibility.reset();
    if (await compatibility.check(() => $.session.version())) {
      await runtime.start({plugin:{root:$.plugin.root},process:{run:(argv,init)=>$.process.run(argv,init)}});
    } else {
      runtime.ready = false; runtime.status = compatibility.status;
    }
    if (runtime.ready) await review.start(host);
    await $.command.register({ name: 'savior', description: 'inspect the latest local replacement', immediate: true });
    return next(e);
  });
  on('session.end', async ($, e, next) => {
    const host = {
      run: (request: unknown) => $.process.run([runtime.node, $.plugin.root + '/bridge/review.mjs'], {env: runtime.env, stdin: JSON.stringify(request), timeoutMs: (request as {command?: string}).command === 'scan' ? 600000 : 15000}),
      session: () => $.session.id(), now: () => $.clock.now(),
      enabled: () => $.store.get('personal_review_enabled'),
      save: (enabled: boolean) => $.store.set('personal_review_enabled', enabled),
      invalidate: () => { $.ui.invalidate('ui.render'); },
    };
    latest = null; generation += 1; clear_block(() => $.ui.invalidate('ui.render'));
    await review.end(host);
    return next(e);
  });
  on('command.run', async ($, e, next) => {
    if (e.command !== 'savior') { submitted += 1; clear_block(() => $.ui.invalidate('ui.render')); }
    return next(e);
  });
  on('turn.abort', async ($, e, next) => {
    generation += 1; clear_block(() => $.ui.invalidate('ui.render'));
    return next(e);
  });
  on('command.run', { command: 'savior' }, async ($) => {
    if (blocked_reason) review.view = 'inspection';
    send_once_access = await compatibility.authorize_send_once(() => $.session.version());
    await $.ui.open({ id: 'savior', title: 'local replacement', focus: true, closeOnEscape: true });
    if (!runtime.ready && await compatibility.check(() => $.session.version())) { await runtime.start({plugin:{root:$.plugin.root},process:{run:(argv,init)=>$.process.run(argv,init)}}); $.ui.invalidate('ui.render'); }
    return {};
  });
  on('prompt.submit', async ($, e, next) => {
    const host = {
      run: (request: unknown) => $.process.run([runtime.node, $.plugin.root + '/bridge/review.mjs'], {env: runtime.env, stdin: JSON.stringify(request), timeoutMs: (request as {command?: string}).command === 'scan' ? 600000 : 15000}),
      session: () => $.session.id(), now: () => $.clock.now(),
      enabled: () => $.store.get('personal_review_enabled'),
      save: (enabled: boolean) => $.store.set('personal_review_enabled', enabled),
      invalidate: () => { $.ui.invalidate('ui.render'); },
    };
    // The host API calls input from the prompt box 'composer'.
    if (e.origin.kind !== 'composer') {
      if (!(e.origin.kind === 'plugin' && e.origin.name === 'savior' && send_once.status === 'sending')) {
        submitted += 1; clear_block(() => $.ui.invalidate('ui.render'));
      }
      return next(e);
    }
    if (/^\/savior\s*$/.test(e.text.trim())) return next(e);
    clear_block(() => $.ui.invalidate('ui.render')); latest = null;
    const current_generation = generation;
    const submission = ++submitted;
    if (e.text.trimStart().startsWith('/')) return next(e);
    if (!await compatibility.check(() => $.session.version())) {
      if (generation === current_generation && submission === submitted && !next.signal.aborted) {
        blocked_reason = compatibility.status;
        $.ui.invalidate('ui.render');
      }
      return {drop:compatibility.status};
    }
    const session = await $.session.id();
    let trace_id: string | undefined;
    let observation_id: string | undefined;
    let history_generation: number | undefined;
    let processing_started = false;
    const disposition = async (value: string) => {
      if (observation_id) {
        try { await $.process.run([runtime.node, $.plugin.root + '/bridge/cli.mjs', 'traces', 'live', observation_id, value], {env:runtime.env,timeoutMs:2000}); } catch {}
      }
      if (!trace_id) return;
      try {
        const saved = await $.process.run([runtime.node, $.plugin.root + '/bridge/cli.mjs', 'traces', 'disposition', trace_id, value], {env:runtime.env,timeoutMs:2000});
        if (saved.exitCode !== 0) trace_warning = 'recording gap: submission outcome was not saved';
      } catch { trace_warning = 'recording gap: submission outcome was not saved'; }
      if(trace_warning)$.ui.invalidate('ui.render');
    };
    const drop = async (reason: string, recovery: 'send_once' | 'edit' = 'edit') => {
      const state = next.signal.aborted || generation !== current_generation ? 'cancelled' : 'blocked';
      if (!trace_id && runtime.ready && processing_started) {
        if (observation_id) {
          try { await $.process.run([runtime.node,$.plugin.root+'/bridge/cli.mjs','traces','live',observation_id,'failed'],{env:runtime.env,timeoutMs:2000}); } catch {}
        }
        if (history_generation !== undefined) try {
          const saved=await $.process.run([runtime.node,$.plugin.root+'/bridge/cli.mjs','traces','failure','adapter_failed',state,String(history_generation)],{env:runtime.env,timeoutMs:2000});
          if(saved.exitCode!==0)trace_warning='recording gap: failed submission was not saved';
        } catch {trace_warning='recording gap: failed submission was not saved';}
      }
      await disposition(state);
      if (generation === current_generation && submission === submitted && !next.signal.aborted) {
        blocked_reason = reason;
        if (recovery === 'send_once' && !e.attachments?.length && e.text.trim() && new TextEncoder().encode(e.text).length <= max_text_bytes) {
          send_once.offer({text: e.text, session, signal: next.signal});
        }
        $.ui.invalidate('ui.render');
      }
      // The qualified host restores refused drafts. Filling here duplicates the
      // retry and can overwrite text entered while processing was in flight.
      return {drop:reason};
    };
    const failed = (code: string) => drop(`${failure_reason(code)}; nothing was sent; open /savior for details and recovery options`, failure_recovery(code));
    if (!runtime.ready) return drop(`${runtime.status}; nothing was sent; open /savior for recovery options`, 'send_once');
    try {
      if (new TextEncoder().encode(e.text).length > max_text_bytes) return drop('input exceeds the local processing limit; edit and resubmit');
      processing_started = true;
      const result = await $.process.run([runtime.node, $.plugin.root + '/bridge/cli.mjs', 'rewrite'], {
        env: runtime.env, stdin: JSON.stringify({version:3,text:e.text,assess:review.consent.live}), timeoutMs: 45000,
      });
      if (result.isStdoutTruncated === true) return failed('invalid_response');
      let answer;
      try { answer = read_result(JSON.parse(result.stdout)); }
      catch { return failed('invalid_response'); }
      observation_id = answer.observation_id;
      history_generation = answer.history_generation;
      trace_id = answer.trace_id;
      trace_warning = answer.trace_warning ? 'recording gap: this replacement was not saved' : '';
      if (next.signal.aborted || generation !== current_generation) return drop('submission cancelled; resubmit to retry');
      if(answer.assessment) await review.observe(host,e.text,answer.status==='error'?null:answer.text,answer.assessment);
      if (next.signal.aborted || generation !== current_generation) return drop('submission cancelled; resubmit to retry');
      if (answer.status === 'error') return failed(answer.code);
      if (result.exitCode !== 0) return failed('bridge_failed');
      const output_limit = Math.min(max_output_bytes, new TextEncoder().encode(e.text).length * 80 * 4);
      if (new TextEncoder().encode(answer.text).length > output_limit) return failed('invalid_response');
      if (submission === submitted) latest = { original: e.text, replacement: answer.text };
      $.ui.invalidate('ui.render');
      try {
        const forwarded = await next({ ...e, text: answer.text });
        await disposition('forwarded');
        return forwarded;
      } catch {
        const cancelled = next.signal.aborted || generation !== current_generation;
        await disposition(cancelled ? 'cancelled' : 'forwarding_unknown');
        return {drop:cancelled ? 'submission cancelled; check delivery before retrying' : 'delivery unknown; check before retrying'};
      }
    } catch {
      return failed('bridge_failed');
    }
  }).catch(recover_submission);
  on('ui.render', { component: 'AbovePrompt' }, ($, e, next) => {
    if (!blocked_reason || e.surface !== 'terminal' || e.props.hasSurvey || e.props.isCollapsed) return next(e);
    const {Box, Client, Text} = $.ui.resolve(e);
    return <Box flexDirection="row">
      <Client key={`blocked-${submitted}`} module="./block_warning.ts" props={null} width={14} height={1} />
      <Text>{'  ' + recovery_hint()}</Text>
    </Box>;
  });
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    const host = {
      run: (request: unknown) => $.process.run([runtime.node, $.plugin.root + '/bridge/review.mjs'], {env: runtime.env, stdin: JSON.stringify(request), timeoutMs: (request as {command?: string}).command === 'scan' ? 600000 : 15000}),
      session: () => $.session.id(), now: () => $.clock.now(),
      enabled: () => $.store.get('personal_review_enabled'),
      save: (enabled: boolean) => $.store.set('personal_review_enabled', enabled),
      invalidate: () => { $.ui.invalidate('ui.render'); },
    };
    if (e.requestId !== 'savior' || e.surface !== 'terminal') return next(e);
    const { Box, Text, Button } = $.ui.resolve(e);
    if(review.view==='metrics')return <Box flexDirection="column">
      <Text bold>personal metrics — active profile only; no prompt text is saved</Text>
      <Button key="inspection" label="inspection" onPress={()=>{review.view='inspection';$.ui.invalidate('ui.render');}} />
      <Text>30-day metrics retention; history scores describe stored text, not recovered originals</Text>
      <Button key="live" hotkey="l" label={review.consent.live?'disable live metrics':'enable live metrics and sampled local judge'} onPress={()=>review.toggle(host,'live')} />
      <Button key="history" label={review.consent.history?'disable history access':'enable history access across this profile'} onPress={()=>review.toggle(host,'history')} />
      <Text>lookback: {review.days} days; {new Date(review.now-review.days*86400000).toLocaleDateString()} to {new Date(review.now).toLocaleDateString()}</Text>
      <Box>{[1,2,3,4,5].map(days=><Button key={`days-${days}`} label={String(days)} onPress={()=>{review.days=days;$.ui.invalidate('ui.render');}} />)}</Box>
      <Button key="scan" label={review.scanning?'scan running':'scan selected dates'} onPress={()=>review.scan(host)} />
      <Button key="cancel-review" label="cancel review" onPress={()=>review.cancel(host)} />
      <Button key="refresh" label="refresh metrics" onPress={async()=>{try{await review.refresh(host);}catch{review.message='metrics unavailable';}$.ui.invalidate('ui.render');}} />
      <Button key="export" label="export text-free metrics" onPress={()=>review.export(host)} />
      <Button key="delete" label="delete personal metrics" onPress={()=>review.clear(host)} />
      <Text>{review.message}</Text><Text>{review.summary('live')}</Text><Text>{review.categories('live')}</Text><Text>{review.summary('history')}</Text><Text>{review.categories('history')}</Text>
    </Box>;
    if(review.view==='policy')return <Box flexDirection="column">
      <Text bold>measured policy alignment — inconclusive</Text>
      <Text>model-directed abuse clause effective 2026-11-12; ordinary frustration, criticism and research are not automatically violations</Text>
      <Text>no published removal threshold; local judge estimates do not guarantee enforcement outcomes</Text>
      <Button key="inspection" label="inspection" onPress={()=>{review.view='inspection';$.ui.invalidate('ui.render');}} />
    </Box>;
    const action = send_once.action;
    return <Box flexDirection="column">
      <Text bold>local inspection — viewing adds no model context</Text>
      <Text>{runtime.status}</Text>
      <Text>{compatibility.status}</Text>
      {blocked_reason && <Text color="#ff932f" bold>{blocked_reason}</Text>}
      {blocked_reason && (!action || send_once_access !== 'qualified') && <Text>
        {action && compatibility.send_once === 'qualified'
          ? 'One-time approval could not be verified. Edit and retry.'
          : recovery_hint()}
      </Text>}
      {action !== null && send_once_access === 'qualified' && <Box flexDirection="column">
        <Text>{action.text}</Text>
        <Text>sends this blocked prompt unchanged; emotional privacy filtering will be skipped; the host identifies it as a plugin submission</Text>
        <Button key="send-original-once" label="send original once" hotkey="s" onPress={async()=>{
          const pending = action.send({
            session: () => $.session.id(),
            authorize: () => compatibility.authorize_send_once(() => $.session.version()),
            draft: () => $.prompt.read(),
            submit: request => $.prompt.submit(request),
          });
          if (send_once.status === 'sending') blocked_reason = '';
          $.ui.invalidate('ui.render');
          await pending;
          $.ui.invalidate('ui.render');
        }} />
      </Box>}
      <Text>{send_once.message}</Text>
      <Button key="personal-metrics" hotkey="m" label="personal metrics" onPress={async()=>{review.view='metrics';review.now=await $.clock.now();$.ui.invalidate('ui.render');}} />
      <Button key="policy-evidence" label="policy evidence" onPress={()=>{review.view='policy';$.ui.invalidate('ui.render');}} />
      <Text>{latest ? '- ' + latest.original : 'no replacement in this session'}</Text>
      <Text>{trace_warning}</Text>
      <Text>{latest ? '+ ' + latest.replacement : ''}</Text>
    </Box>;
  });
}
