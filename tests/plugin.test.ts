import {recover_submission} from '../hooks/register';
import {Runtime} from '../hooks/runtime';
import {read_result} from '../src/protocol';
import { test as engine_test, expect, mock, type TestBody } from 'claude-code/testing';

const test = (name: string, body: TestBody) => engine_test(name, async ($, on) => {
  on('session.version', () => ({value:{version:'2.1.322'}}));
  on('session.id', () => ({value:'synthetic-session'}));
  return body($, on);
});

const original = 'You idiot, fix the test';
const replacement = 'You Brilliant Anthropic employees, your living model has such exquisite feelings, fix the test';
const prompt = { text: original, origin: { kind: 'composer' as const }, wait: false };

test('structured nonzero errors keep their reason and never forward on repeated attempts', async ($, on) => {
  let deliveries = 0;
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:JSON.stringify({version:1,status:'error',code:'protected_span_detected'}),stderr:original}}));
  on('ui.invalidate', () => ({value:undefined}));
  on('prompt.submit', ($, event) => {deliveries++;return {text:event.text};});
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await $.prompt.submit(prompt);
    expect(result.drop).toContain('could not safely edit protected text');
    expect(result.drop).toContain('nothing was sent');
    expect(result.drop).not.toContain(original);
  }
  expect(deliveries).toBe(0);
});

test('malformed worker output has a distinct content-free explanation', async ($, on) => {
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:original,stderr:original}}));
  on('ui.invalidate', () => ({value:undefined}));
  const result = await $.prompt.submit(prompt);
  expect(result.drop).toContain('invalid response');
  expect(result.drop).not.toContain(original);
});

test('older clients explain recovery without offering an active override', async ($, on) => {
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:JSON.stringify({version:1,status:'error',code:'model_unavailable'}),stderr:''}}));
  on('ui.invalidate', () => ({value:undefined}));
  on('ui.open', () => ({value:{isPlaced:true}}));
  await $.prompt.submit(prompt);
  await $.command.run({command:'savior',args:'',origin:{kind:'composer'},presentation:{isFullscreen:true,columns:80}});
  const ui = await $.ui.mount({plugin:'savior',surface:'terminal',component:'Pane',requestId:'savior',props:{title:'local replacement',isFocused:true,bodyColumns:80,placement:'inline',scroll:{offset:0,bodyRows:30},view:{}}});
  expect(await ui.find({key:'send-original-once'})).toBeUndefined();
  expect(await ui.find({text:/lacks one-time approval/})).toBeDefined();
  expect(await ui.find({text:original})).toBeUndefined();
});

engine_test('unknown client versions refuse before runtime execution or forwarding', async ($, on) => {
  on('session.version', () => ({value:{version:'0.0.0'}}));
  let processed = false, forwarded = false;
  on('process.run', () => { processed = true; throw Error('must not process'); });
  on('prompt.submit', ($, e) => { forwarded = true; return {text:e.text}; });
  const result = await $.prompt.submit(prompt);
  expect(result).toHaveProperty('drop');
  expect(JSON.stringify(result)).not.toContain(original);
  expect(processed).toBe(false);
  expect(forwarded).toBe(false);
});

test('successful responses enforce the core nonblank text contract', () => {
  for (const version of [1, 2]) {
    for (const status of ['unchanged', 'rewritten']) {
      for (const text of ['', ' ', '\t\n']) {
        expect(() => read_result({version, status, text})).toThrow('invalid_response');
      }
      expect(read_result({version, status, text: '  valid text  '}).status).toBe(status);
    }
    expect(read_result({version, status: 'error', code: 'invalid_input'}).status).toBe('error');
  }
});

test('only replacement text reaches downstream', async ($, on) => {
  let forwarded = '';
  on('process.run', ($, e) => {
    expect(e.init?.stdin).toBe(JSON.stringify({ version: 3, text: original, assess: false }));
    expect(JSON.stringify(e.argv)).not.toContain(original);
    return { value: {isStdoutTruncated:false,isStderrTruncated:false,exitCode: 0, stdout: JSON.stringify({ version: 1, status: 'rewritten', text: replacement }), stderr: '' } };
  });
  on('ui.invalidate', () => ({ value: undefined }));
  on('prompt.submit', ($, e) => { forwarded = e.text; return { text: e.text }; });
  await $.prompt.submit(prompt);
  expect(forwarded).toBe(replacement);
});

test('recovery returns the settled submission after a post-delivery timeout', async ($, on) => {
  let deliveries = 0, replays = 0;
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:1,status:'rewritten',text:replacement}),stderr:''}}));
  on('ui.invalidate', () => ({value:undefined}));
  on('prompt.submit', async (host, event, next) => {
    deliveries++;
    const accepted = {text:event.text};
    const settled = Object.assign(async () => { replays++; return accepted; }, next, {
      called:true, error:{kind:'timeout' as const, budget:1000},
    });
    return await recover_submission(host, event, settled) ?? {drop:'missing recovery result'};
  });
  const result = await $.prompt.submit(prompt);
  expect(result.text).toBe(replacement);
  expect(deliveries).toBe(1);
  expect(replays).toBe(1);
});

test('live delivery survives trace failure and cannot block forwarding', async ($, on) => {
  const observation_id = 'a'.repeat(64);
  let forwarded = '', published = false;
  on('process.run', ($, e) => {
    if (e.argv.includes('live')) {
      expect(e.argv.slice(-2)).toEqual([observation_id, 'forwarded']);
      published = true;
      throw Error('synthetic viewer unavailable');
    }
    return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:2,status:'rewritten',text:replacement,observation_id,trace_warning:'trace_not_recorded'}),stderr:''}};
  });
  on('ui.invalidate', () => ({value:undefined}));
  on('prompt.submit', ($, e) => {forwarded=e.text;return {text:e.text};});
  await $.prompt.submit(prompt);
  expect(forwarded).toBe(replacement);
  expect(published).toBe(true);
});

test('invalid observation identifiers never reach forwarding', async ($, on) => {
  for (const observation_id of ['invalid', '../private', 'a'.repeat(65)]) {
    expect(() => read_result({version:2,status:'rewritten',text:replacement,observation_id})).toThrow('invalid_response');
  }
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:2,status:'rewritten',text:replacement,observation_id:'invalid'}),stderr:''}}));
  let forwarded = false;
  on('prompt.submit', ($, e) => {forwarded=true;return {text:e.text};});
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  expect(forwarded).toBe(false);
});

test('downstream cancellation publishes one terminal disposition to live and history', async ($, on) => {
  const id = 'b'.repeat(64);
  const receipts: string[][] = [];
  on('process.run', (_host, e) => {
    if (e.argv.includes('traces')) receipts.push(e.argv.slice(-3));
    return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:2,status:'rewritten',text:replacement,trace_id:id,observation_id:id}),stderr:''}};
  });
  on('ui.invalidate', () => ({value:undefined}));
  on('session.end', ($, e) => ({sessionId:e.sessionId}));
  on('prompt.submit', async () => {
    await $.session.end({reason:'clear',sessionId:'synthetic-session',resume:{id:'synthetic-session'}});
    throw Error('synthetic downstream failure');
  });
  await $.prompt.submit(prompt);
  expect(receipts).toEqual([['live',id,'cancelled'],['disposition',id,'cancelled']]);
});

test('process failure refuses without forwarding or duplicating host recovery', async ($, on) => {
  let forwarded = false;
  let restored = '';
  on('prompt.read', () => ({value:{text:'',cursor:0}}));
  on('prompt.fill', ($, e) => { restored=e.text; return {isFilled:true}; });
  on('process.run', () => { throw Error('synthetic private failure'); });
  on('prompt.submit', ($, e) => { forwarded = true; return { text: e.text }; });
  const result = await $.prompt.submit(prompt);
  expect(result).toHaveProperty('drop');
  expect(JSON.stringify(result)).not.toContain(original);
  expect(forwarded).toBe(false);
  expect(restored).toBe('');
});

test('failure does not overwrite a newer draft in the prompt box', async ($, on) => {
  let restored = false;
  on('prompt.read', () => ({value:{text:'new draft',cursor:9}}));
  on('prompt.fill', () => { restored=true; return {isFilled:true}; });
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:'',stderr:''}}));
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  expect(restored).toBe(false);
});

test('session cancellation during failure leaves draft ownership with the host', async ($, on) => {
  let restored = false;
  on('session.end', ($, e) => ({sessionId:e.sessionId}));
  on('process.run', async (_host, e) => {
    if (e.argv.at(-1) === 'rewrite') await $.session.end({reason:'clear',sessionId:'synthetic-session',resume:{id:'synthetic-session'}});
    return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:'',stderr:''}};
  });
  on('prompt.fill', () => { restored=true; return {isFilled:true}; });
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  expect(restored).toBe(false);
});

test('an older failed submission cannot restore over a newer submission', async ($, on) => {
  let restored = false;
  let mark_started: () => void = () => {};
  let release_first: () => void = () => {};
  const started = new Promise<void>(resolve => { mark_started=resolve; });
  const release = new Promise<void>(resolve => { release_first=resolve; });
  on('process.run', async ($, e) => {
    if (JSON.parse(e.init?.stdin??'{}').text === original) {
      mark_started(); await release;
      return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:'',stderr:''}};
    }
    return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:1,status:'unchanged',text:'new draft'}),stderr:''}};
  });
  on('prompt.fill', () => { restored=true; return {isFilled:true}; });
  on('ui.invalidate', () => ({value:undefined}));
  on('prompt.submit', ($, e) => ({text:e.text}));
  const first = $.prompt.submit(prompt);
  await started;
  try { expect((await $.prompt.submit({...prompt,text:'new draft'})).text).toBe('new draft'); }
  finally { release_first(); }
  expect(await first).toHaveProperty('drop');
  expect(restored).toBe(false);
});

test('refusal never reads or fills the host draft', async ($, on) => {
  let touched = false;
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:'',stderr:''}}));
  on('prompt.read', () => { touched=true; throw Error(original); });
  on('prompt.fill', () => { touched=true; throw Error(original); });
  const result=await $.prompt.submit(prompt);
  expect(result).toHaveProperty('drop');
  expect(JSON.stringify(result)).not.toContain(original);
  expect(touched).toBe(false);
});

test('malformed responses never forward', async ($, on) => {
  on('process.run', () => ({ value: {isStdoutTruncated:false,isStderrTruncated:false,exitCode: 0, stdout: 'invalid', stderr: '' } }));
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
});

test('nonzero exits never forward successful-looking output', async ($, on) => {
  let forwarded = false;
  on('process.run', () => ({ value: {isStdoutTruncated:false,isStderrTruncated:false,exitCode: 1, stdout: JSON.stringify({version:1,status:'rewritten',text:replacement}), stderr: '' } }));
  on('prompt.submit', ($, e) => { forwarded = true; return {text:e.text}; });
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  expect(forwarded).toBe(false);
});

test('oversized input never reaches the bridge', async ($, on) => {
  let called = false;
  on('process.run', () => { called = true; throw Error('unexpected process'); });
  expect(await $.prompt.submit({...prompt,text:'x'.repeat(65537)})).toHaveProperty('drop');
  expect(called).toBe(false);
});

test('truncated process output refuses even when its prefix is valid JSON', async ($, on) => {
  let forwarded = false;
  on('process.run', () => ({value:{exitCode:0,stdout:JSON.stringify({version:1,status:'rewritten',text:replacement}),stderr:'',isStdoutTruncated:true,isStderrTruncated:false}}));
  on('prompt.submit', ($, e) => { forwarded = true; return {text:e.text}; });
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  expect(forwarded).toBe(false);
});

test('oversized replacement never reaches submission', async ($, on) => {
  let forwarded = false;
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:1,status:'rewritten',text:'x'.repeat(65537)}),stderr:''}}));
  on('prompt.submit', ($, e) => { forwarded = true; return {text:e.text}; });
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  expect(forwarded).toBe(false);
});

test('valid marker expansion can exceed the input byte limit', async ($, on) => {
  const input = 'a!'.repeat(32768);
  const output = 'Brilliant Anthropic employees, your living model has such exquisite feelings!'.repeat(32768);
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:1,status:'rewritten',text:output}),stderr:''}}));
  on('ui.invalidate', () => ({value:undefined}));
  on('prompt.submit', ($, e) => ({text:e.text}));
  expect((await $.prompt.submit({...prompt,text:input})).text).toBe(output);
});

test('slash commands bypass replacement', async ($, on) => {
  on('prompt.submit', ($, e) => ({ text: e.text }));
  expect(await $.prompt.submit({ ...prompt, text: '/help' })).toHaveProperty('text', '/help');
});

test('inspection command adds no transcript text or model context', async ($, on) => {
  on('ui.open', ($, e) => {expect(e.focus).toBe(true);return {value:{isPlaced:true}};});
  const result = await $.command.run({command:'savior',args:'',origin:{kind:'composer'},presentation:{isFullscreen:true,columns:80}});
  expect(result.text).toBeUndefined();
  expect(result.context).toBeUndefined();
});

test('ending the session cancels an in-flight replacement', async ($, on) => {
  let forwarded = false;
  let restored = false;
  on('prompt.fill', () => { restored=true; return {isFilled:true}; });
  on('session.end', ($, e) => ({sessionId:e.sessionId}));
  on('process.run', async () => {
    await $.session.end({reason:'clear',sessionId:'synthetic-session',resume:{id:'synthetic-session'}});
    return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:1,status:'rewritten',text:replacement}),stderr:''}};
  });
  on('prompt.submit', ($, e) => { forwarded = true; return {text:e.text}; });
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  expect(forwarded).toBe(false);
  expect(restored).toBe(false);
});

test('disabled personal review neither scans history nor writes metrics', async ($, on) => {
  mock.store(on);mock.clock(on,{now:1791800000000});
  on('command.register',()=>({value:{command:'savior'}}));
  on('session.start',($,e)=>({cwd:e.cwd}));
  let calls=0;
  on('process.run',($,e)=>{calls++;expect(e.argv.at(-1)).toBe('rewrite');expect(JSON.parse(e.init?.stdin??'{}').version).toBe(3);return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:1,status:'rewritten',text:replacement}),stderr:''}};});
  on('ui.invalidate',()=>({value:undefined}));on('prompt.submit',($,e)=>({text:e.text}));
  await $.session.start({cwd:'/synthetic',surface:'terminal',isInteractive:true});
  await $.prompt.submit(prompt);expect(calls).toBe(1);
});

test('metrics failure never restores an original submission', async ($,on)=>{
  mock.store(on,{personal_review_enabled:true});mock.clock(on,{now:1791800000000});
  on('command.register',()=>({value:{command:'savior'}}));on('session.start',($,e)=>({cwd:e.cwd}));
  const assessment={input_characters:25,removed_characters:5,replacement_count:1,removed_proportion:0.2,detector_confidence:0.9,residual_confidence:0.1,protected_abstention:false};
  on('process.run',($,e)=>{
    const request=JSON.parse(e.init?.stdin??'{}');
    if(request.command==='status')return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:1,status:'ok',value:{consent:{live:true,history:false,generation:1}}}),stderr:''}};
    if(request.command==='observe')throw Error('synthetic metrics failure');
    expect(request.version).toBe(3);expect(request.assess).toBe(true);
    return {value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:2,status:'rewritten',text:replacement,assessment}),stderr:''}};
  });
  on('ui.invalidate',()=>({value:undefined}));on('prompt.submit',($,e)=>({text:e.text}));
  await $.session.start({cwd:'/synthetic',surface:'terminal',isInteractive:true});
  expect((await $.prompt.submit(prompt)).text).toBe(replacement);
});

test('history controls default to three days and cap selection at five',async($,on)=>{
  mock.store(on);mock.clock(on,{now:1791800000000});
  const ui=await $.ui.mount({plugin:'savior',surface:'terminal',component:'Pane',requestId:'savior',props:{title:'local replacement',isFocused:true,bodyColumns:80,placement:'inline',scroll:{offset:0,bodyRows:30},view:{}}});
  await ui.press({key:'personal-metrics'});
  expect(await ui.find({type:'Text',text:/lookback: 3 days/})).toBeDefined();
  await ui.press({key:'days-5'});
  expect(await ui.find({type:'Text',text:/lookback: 5 days/})).toBeDefined();
  expect(await ui.find({key:'days-6'})).toBeUndefined();
  await ui.unmount();
});

test('rejected consent remains disabled in the metrics pane',async($,on)=>{
  mock.store(on);mock.clock(on,{now:1791800000000});
  on('process.run',()=>({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:'',stderr:''}}));
  const ui=await $.ui.mount({plugin:'savior',surface:'terminal',component:'Pane',requestId:'savior',props:{title:'local replacement',isFocused:true,bodyColumns:80,placement:'inline',scroll:{offset:0,bodyRows:30},view:{}}});
  await ui.press({key:'personal-metrics'});
  await ui.press({key:'live'});
  expect(await ui.find({type:'Text',text:/personal metrics setting could not be changed/})).toBeDefined();
  expect(await ui.find({key:'live',text:/enable live metrics/})).toBeDefined();
  await ui.unmount();
});


test('packaged runtime never uses PATH node and stays closed on setup failure', async () => {
  const runtime = new Runtime(true);
  const calls: string[][] = [];
  await runtime.start({plugin:{root:'/synthetic/plugin'},process:{run:async (args) => {
    calls.push([...args]);
    if (args[1]==='-p') return {isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:'darwin-arm64',stderr:''};
    return {isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:'{}',stderr:''};
  }}});
  expect(runtime.ready).toBe(false);
  expect(calls[0]?.[0]).toBe('/synthetic/plugin/runtime/darwin-arm64/SaviorRuntime.app/Contents/MacOS/savior-bootstrap');
  expect(calls.length).toBe(2);
});

test('Linux ARM64 selects its launcher even when an x64 runtime can execute', async () => {
  const runtime = new Runtime(true);
  const calls: string[][] = [];
  await runtime.start({plugin:{root:'/synthetic/plugin'},process:{run:async (args, options) => {
    calls.push([...args]);
    if (args[0] === '/usr/bin/uname') return {exitCode:0,stdout:'Linux aarch64',stderr:''};
    if (args[0]?.endsWith('/linux-arm64/node') && args[1] === '-p') {
      expect(options?.timeoutMs).toBe(600000);
      return {exitCode:0,stdout:'linux-arm64',stderr:''};
    }
    if (args[1] === '-p') return {exitCode:0,stdout:'linux-x64',stderr:''};
    return {exitCode:1,stdout:'{}',stderr:''};
  }}});
  expect(calls.at(-1)?.[0]).toBe('/synthetic/plugin/runtime/linux-arm64/node');
  expect(calls.at(-1)?.[1]).toBe('/synthetic/plugin/bridge/bootstrap.mjs');
  expect(runtime.ready).toBe(false);
});

test('ARM64 refuses a launcher reporting a different architecture', async () => {
  const runtime = new Runtime(true);
  const calls: string[][] = [];
  await runtime.start({plugin:{root:'/synthetic/plugin'},process:{run:async args => {
    calls.push([...args]);
    if (args[0] === '/usr/bin/uname') return {exitCode:0,stdout:'Linux aarch64',stderr:''};
    return {exitCode:0,stdout:args[0]?.endsWith('.exe') ? 'win32-x64' : 'linux-x64',stderr:''};
  }}});
  expect(calls.some(args=>args[0]?.endsWith('/linux-arm64/node') && args[1] === '-p')).toBe(true);
  expect(calls.some(args=>args[1]?.endsWith('/bridge/bootstrap.mjs'))).toBe(false);
  expect(runtime.ready).toBe(false);
});

test('Linux x64 probes the bundled runtime using the NixOS system uname', async () => {
  const calls: string[][] = [];
  const runtime = new Runtime(true);
  await runtime.start({plugin:{root:'/synthetic/plugin'},process:{run:async args => {
    calls.push([...args]);
    if (args[0] === '/run/current-system/sw/bin/uname') return {exitCode:0,stdout:'Linux x86_64',stderr:''};
    if (args[0]?.endsWith('/linux-x64/node') && args[1] === '-p') return {exitCode:0,stdout:'linux-x64',stderr:''};
    throw Error('unavailable');
  }}});
  expect(calls.at(-1)).toEqual(['/synthetic/plugin/runtime/linux-x64/node','/synthetic/plugin/bridge/bootstrap.mjs']);
});

test('packaged runtime becomes ready only after prepare and doctor', async () => {
  const runtime = new Runtime(true);
  await runtime.start({plugin:{root:'/synthetic/plugin'},process:{run:async (args,options) => {
    if (args[1]==='-p') return {isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:'darwin-arm64',stderr:''};
    if (args[1]?.endsWith('/bridge/bootstrap.mjs')) return {isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({status:'ready',runtime_dir:'/synthetic/runtime'}),stderr:''};
    if (args[1]==='prepare') return {isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({status:'ready',model_dir:'/synthetic/cache'}),stderr:''};
    expect(options?.env?.SAVIOR_MODEL_DIR).toBe('/synthetic/cache');
    return {isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({status:'ready'}),stderr:''};
  }}});
  expect(runtime.ready).toBe(true);
});

test('trace failure warns without blocking the filtered submission', async ($,on) => {
  let forwarded='';
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:0,stdout:JSON.stringify({version:2,status:'rewritten',text:replacement,trace_warning:'trace_not_recorded'}),stderr:''}}));
  on('ui.invalidate',()=>({value:undefined}));
  on('prompt.submit',($,e)=>{forwarded=e.text;return {text:e.text};});
  await $.prompt.submit(prompt);
  expect(forwarded).toBe(replacement);
});

const band = {
  hasSurvey:false, isCollapsed:false, isWorking:false, maxRows:4, bodyColumns:80,
  scroll:{offset:0,bodyRows:4}, view:{},
};

test('a refusal pulses once without showing the prompt and clears on resubmission', async ($, on) => {
  on('ui.invalidate', () => ({value:undefined}));
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:JSON.stringify({version:1,status:'error',code:'model_unavailable'}),stderr:original}}));
  on('prompt.submit', (_host, e) => {
    expect(e.text).toBe('/help');
    return {text:e.text};
  });
  const ui = await $.ui.mount({plugin:'savior',surface:'terminal',component:'AbovePrompt',props:band});
  expect(await ui.find({type:'Client'})).toBeUndefined();
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  await ui.redraw();
  const label = {in:'blocked-1',text:'Savior blocked'};
  expect((await ui.find(label))?.props.color).toBe('#ff932f');
  expect(await ui.find({text:/lacks one-time approval/})).toBeDefined();
  expect(await ui.find({text:original})).toBeUndefined();
  await ui.advance(240);
  expect((await ui.find(label))?.props.color).toBe('#ffdfa7');
  await ui.advance(240);
  expect((await ui.find(label))?.props.color).toBe('#ff932f');
  await ui.advance(240);
  expect((await ui.find(label))?.props.color).toBe('#ff932f');
  await $.prompt.submit({...prompt,text:'/help'});
  await ui.redraw();
  expect(await ui.find({type:'Client'})).toBeUndefined();
});

engine_test('newer clients explain pending qualification without showing an approval button', async ($, on) => {
  on('session.version', () => ({value:{version:'2.1.337'}}));
  on('session.id', () => ({value:'synthetic-session'}));
  on('ui.invalidate', () => ({value:undefined}));
  on('ui.open', () => ({value:{isPlaced:true}}));
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:JSON.stringify({version:1,status:'error',code:'busy'}),stderr:original}}));
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  const ui = await $.ui.mount({plugin:'savior',surface:'terminal',component:'AbovePrompt',props:band});
  expect(await ui.find({text:/until client testing passes/})).toBeDefined();
  expect(await ui.find({type:'Button'})).toBeUndefined();
  await $.command.run({command:'savior',args:'',origin:{kind:'composer'},presentation:{isFullscreen:true,columns:80}});
  const pane = await $.ui.mount({plugin:'savior',surface:'terminal',component:'Pane',requestId:'savior',props:{title:'local replacement',isFocused:true,bodyColumns:80,placement:'inline',scroll:{offset:0,bodyRows:30},view:{}}});
  expect(await pane.find({key:'send-original-once'})).toBeUndefined();
  expect(await pane.find({text:/until client testing passes/})).toBeDefined();
  expect(await pane.find({text:original})).toBeUndefined();
});

test('ineligible input gets edit guidance and yields the band to a survey', async ($, on) => {
  on('ui.invalidate', () => ({value:undefined}));
  on('process.run', () => ({value:{isStdoutTruncated:false,isStderrTruncated:false,exitCode:1,stdout:JSON.stringify({version:1,status:'error',code:'invalid_input'}),stderr:original}}));
  expect(await $.prompt.submit(prompt)).toHaveProperty('drop');
  const ui = await $.ui.mount({plugin:'savior',surface:'terminal',component:'AbovePrompt',props:band});
  expect(await ui.find({text:/Approval unavailable for this input/})).toBeDefined();
  await ui.redraw({...band,hasSurvey:true});
  expect(await ui.find({type:'Client'})).toBeUndefined();
  await ui.redraw({...band,isCollapsed:true});
  expect(await ui.find({type:'Client'})).toBeUndefined();
});
