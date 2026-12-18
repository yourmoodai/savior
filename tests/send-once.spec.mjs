import test from 'node:test';
import assert from 'node:assert/strict';
import {SendOnce} from '../hooks/send_once.ts';
import {failure_reason, failure_recovery} from '../hooks/failure.ts';

const text = 'Find the latest source of truth issues created since monday.';
function fixture() {
  const flow = new SendOnce();
  const controller = new AbortController();
  flow.offer({text, session: 'synthetic', signal: controller.signal});
  const sent = [];
  const host = {
    session: async () => 'synthetic',
    authorize: async () => 'qualified',
    draft: async () => ({text}),
    submit: async request => {sent.push(request); return {};},
  };
  return {flow, host, sent, controller};
}

test('one click releases the exact prompt once with explicit consent', async () => {
  const {flow, host, sent} = fixture();
  await Promise.all([flow.send(host), flow.send(host)]);
  await flow.send(host);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, text);
  assert.match(sent[0].consent, /pressed send original once/);
  assert.equal(flow.candidate_text, null);
  assert.match(flow.message, /host accepted.*provider receipt is unverified/);
});

test('opening the command may clear the composer without changing the approved text', async () => {
  const {flow, host, sent} = fixture();
  host.draft = async () => ({text: ''});
  await flow.send(host);
  assert.equal(sent[0].text, text);
});

test('the draft check follows the asynchronous session lookup', async () => {
  const {flow, host, sent} = fixture();
  let draft = text;
  host.draft = async () => ({text: draft});
  host.session = async () => {draft = 'new draft'; return 'synthetic';};
  await flow.send(host);
  assert.equal(sent.length, 0);
  assert.match(flow.message, /draft changed/);
});

test('changed drafts, sessions, cancelled work and unqualified clients cannot release text', async () => {
  for (const change of [
    f => { f.host.draft = async () => ({text: 'new draft'}); },
    f => { f.host.session = async () => 'new-session'; },
    f => { f.controller.abort(); },
    f => { f.host.authorize = async () => 'unqualified'; },
  ]) {
    const f = fixture(); change(f);
    await f.flow.send(f.host);
    assert.equal(f.sent.length, 0);
    assert.equal(f.flow.candidate_text, null);
  }
});

test('invalidation during either preflight await wins over the old action', async () => {
  for (const operation of ['authorize', 'draft', 'session']) {
    const {flow, host, sent} = fixture();
    const original = host[operation];
    host[operation] = async () => {flow.reset(); return original();};
    await flow.send(host);
    assert.equal(sent.length, 0);
    assert.equal(flow.message, '');
  }
});

test('preflight exceptions report no delivery and consume the action', async () => {
  for (const operation of ['authorize', 'draft', 'session']) {
    const {flow, host, sent} = fixture();
    host[operation] = async () => {throw Error(text);};
    await flow.send(host);
    await flow.send(host);
    assert.equal(sent.length, 0);
    assert.match(flow.message, /preflight failed; nothing was sent/);
    assert.ok(!flow.message.includes(text));
  }
});

test('older send completion cannot erase a newer blocked prompt', async () => {
  const {flow, host} = fixture();
  host.submit = async () => {
    flow.reset();
    flow.offer({text: 'new prompt', session: 'synthetic', signal: new AbortController().signal});
    return {};
  };
  await flow.send(host);
  assert.equal(flow.candidate_text, 'new prompt');
  assert.equal(flow.message, '');
});

test('refusal and uncertain delivery consume authorization without exposing downstream errors', async () => {
  for (const submit of [async () => ({drop: text}), async () => {throw Error(text);}]) {
    const {flow, host, sent} = fixture();
    host.submit = async request => {sent.push(request); return submit();};
    await flow.send(host);
    await flow.send(host);
    assert.equal(sent.length, 1);
    assert.doesNotMatch(flow.message, /Find the latest/);
    assert.match(flow.message, /refused|unknown/);
  }
});

test('diagnostics use fixed descriptions and distinguish failure categories', () => {
  for (const code of ['protected_span_detected', 'model_unavailable', 'busy', 'processing_timeout', 'invalid_response']) {
    assert.notEqual(failure_reason(code), failure_reason('unknown'));
    assert.equal(failure_recovery(code), 'send_once');
  }
  for (const code of [text, '__proto__', 'constructor']) assert.equal(failure_reason(code), 'local filtering failed unexpectedly');
  assert.equal(failure_recovery('invalid_input'), 'edit');
});
