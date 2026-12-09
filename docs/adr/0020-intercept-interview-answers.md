# 20. Intercept user-authored interview answers

Date: 2026-12-09

## Status

Proposed. This record proposes extending ADR 1's composer-only submission
boundary and ADR 3's exclusion of tool results to include verified interview
answers. Neither accepted record is superseded while this proposal is pending.
No interview adapter is implemented or qualified by this document.

## Context

An interview is a harness interaction that asks a person a question and returns
their answer to a model. A harness is the client software coordinating the
conversation, tools, and model requests. An answer can travel as a tool result
even though its words came from the person rather than a command or file.

Savior's Claude adapter processes non-slash composer submissions through
`prompt.submit`. It registers no interview-result handler. The development
gateway accepts a selected text field and rejects tool-result blocks. Its
contract test confirms that refusal. These source observations establish a
coverage gap; a displayed unedited answer alone does not establish which bytes
reached a provider or whether the gateway participated.

Claude's `AskUserQuestion` illustrates the missing boundary. Its structured
output can contain answers, a freeform response, and annotation notes. The host
can render those fields into a model-facing result and retain additional copies.
Filtering only the prompt box or one displayed sentence leaves those paths
unaccounted for. Capturing a field also does not establish detection quality:
[ADR 16](0016-local-emotional-privacy.md) still requires implementation and
qualification of its editing contract.

Composer-only interception has a small, qualified boundary, but excludes words
submitted through a dialog. Rewriting every conversation row reaches more text,
but confuses personal answers with tool output, quoted material, and history.
Interception at the structured interview result supplies a narrower boundary
whose authorship and delivery can be tested independently.

## Decision

Treat verified user-authored interview answers as submissions to the same Rust
processing core used for composer text. Host adapters identify the answer's
provenance and transport requests and results. Rust owns detection, edit
decisions, protected spans, and replacement under ADR 16.

```mermaid
flowchart LR
    dialog["Interview answer"] --> adapter["Host adapter"]
    adapter --> core["Rust processing"]
    core --> validation["Validated structured result"]
    validation --> conversation["Model conversation"]
```

The adapter must establish which fields contain the person's answer and which
belong to questions, options, previews, or host metadata. For a Claude output
shape admitted through qualification, account for `answers`, freeform
`response`, and annotation `notes`, including duplicate answer representations.
Do not treat question
strings used as map keys or host-provided preview content as personal answers.
Supply the question context needed to preserve task meaning without granting
permission to rewrite that context.

Bind processing to the session, agent, tool invocation, and current answer.
Validate every selected field before continuing with the reconstructed result;
failure in any required field withholds the whole answer. Preserve unrelated
fields and all source text outside accepted edit spans. Cancellation, stale
work, and processing failure must never restore an original-result fallback.

### Host and gateway boundaries

For Claude, qualify a tool-specific result wrapper that waits for the dialog,
processes its user-authored fields, and returns a fresh validated structured
result. In the pinned mod interface, retaining the host's original result
reference can reuse its original messages. Result replacement and failure
handling must therefore be tested after the tool has completed as well as
before it runs. A general hook failure that lets the original result continue
is incompatible with this boundary.

A gateway adapter may select an interview continuation only after correlating
its result identifier with the originating interview call and qualifying the
client's serialized representation. Parse structure before selecting text;
never infer authorship solely from a `user` role or a profanity match. Preserve
unselected serialized bytes and withhold ambiguous or unsupported requests.
The discovery architecture in
[ADR 21](0021-observe-evolving-harness-surfaces.md) does not remove those duties.

Model-context replacement, visible dialog text, local transcript storage, and
client telemetry are separate surfaces. Publish evidence for each covered
surface. A hook that runs after the host recorded or transmitted an original
cannot claim protection of that earlier copy. Do not repair historical records
silently or claim that a local gateway controls unrelated telemetry routes.

### Qualification

Extend [ADR 2's evidence contract](0002-release-and-quality-evidence.md) for each
advertised interview adapter. Run the actual client against an independently
controlled receiver using synthetic interviews. Bind results to the client,
platform, candidate, model configuration, and instrumentation identities.

Cover free text, unchanged answers, multiple questions, selections with notes,
duplicate answer fields, Unicode, protected content, and unrelated tool results.
Exercise missing runtime, malformed results, timeouts, exceptions after dialog
completion, cancellation, concurrent answers, retries, and resumed history.
Verify exact received payloads and the absence of original answer copies on
the claimed route. Establish draft or answer recovery in the actual host;
a refusal return value alone proves neither recovery nor non-delivery.

## Invariants & Abstention

- Detection and replacement remain offline in Rust. No adapter duplicates text
  semantics or weakens ADR 16's task-preservation and latency requirements.
- Unsupported clients, uncertain authorship, unaccounted answer copies,
  protected-span conflicts, stale results, and processing errors withhold the
  supported submission. Never forward the original after failure.
- Preserve tool identity, question context, option metadata, and unrelated
  results. An ordinary tool result is not authorized for rewriting by this ADR.
- Logs and errors contain no original answers. Retained inspection follows
  [ADR 4](0004-consented-local-traces.md) and
  [ADR 13](0013-require-consent-for-all-trace-history.md).
- Missing interception or refusal capability means unsupported coverage. A
  loaded plugin, successful handler test, or gateway binary is not evidence
  that the host used the protected route.

## Consequences

Interview answers gain an explicit privacy boundary independent of their
transport role. The shared core preserves one editing policy across composer
and dialog input. Qualification expands to host result rendering, duplicate
representations, recovery, and conversation replay. Refusal can require the
person to answer again when the host offers no safe recovery mechanism.

### Open questions

Which supported host versions can withhold a completed interview result without
retaining a model-readable original? Which preserve recoverable answers after
refusal? Those questions require native-client evidence before support claims.

### Sources

Source inspection at the proposal's base revision: the
[composer guard](https://github.com/yourmoodai/savior/blob/3ad4a5009994ef137797b6e4b62766c9bd8fd6ea/hooks/register.tsx#L56),
[field selector](https://github.com/yourmoodai/savior/blob/3ad4a5009994ef137797b6e4b62766c9bd8fd6ea/crates/network/src/adapter.rs#L174),
and [tool-result refusal test](https://github.com/yourmoodai/savior/blob/3ad4a5009994ef137797b6e4b62766c9bd8fd6ea/crates/network/tests/contracts.rs#L61).
Claude Code 2.1.334's `AskUserQuestionOutput` and the mod snapshot pinned by
`composer_2_1_334`'s `ToolCallResult` inform the field and reference checks;
these interfaces do not establish runtime behavior.

Anthropic's [PostToolUse reference](https://code.claude.com/docs/en/hooks#posttooluse-decision-control)
describes structured output replacement, earlier telemetry capture, and Cowork
exceptions. Recheck those restrictions against each qualified client rather
than assuming a similarly named hook provides the same boundary.
