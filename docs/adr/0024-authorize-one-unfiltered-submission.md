# 24. Authorize one unfiltered plugin submission

Date: 2026-12-18

## Status

Accepted for implementation; activation requires installed-host qualification.
Narrowly supersedes the no-original-fallback clauses in ADRs
[1](0001-local-span-replacement.md), [4](0004-consented-local-traces.md), and
[16](0016-local-emotional-privacy.md) for a separately authorized plugin
submission. Automatic error handling and the gateway still withhold originals.

## Context

A processing refusal protects privacy but can prevent a legitimate task from
being submitted. A generic error does not tell the person whether filtering
failed, an edit was unsafe, or the provider might already have received it.

Counting repeated attempts would be convenient, but retries do not reliably
express consent. In particular, a gateway sees automatic HTTP retries as well
as requests initiated by a person. An explicit plugin action can instead name
the exact blocked text and explain what will be disclosed.

## Decision

Keep detection and replacement in Rust. The plugin owns a separate action,
`send original once`, in `/savior`. Show the latest eligible blocked text,
its fixed, content-free failure reason, and the disclosure that filtering will
be skipped. Pressing the action submits that text immediately through the
qualified host API, using its user-action consent and plugin origin. It does
not claim to be a new composer submission or bypass other plugins.

```mermaid
flowchart LR
    composer[Composer] --> plugin[Plugin]
    plugin --> core[Rust filter]
    core -->|refusal| pending[Blocked prompt in session memory]
    pending --> pane[Local consent pane]
    pane -->|explicit action| host[Host plugin submission]
    host --> provider[Provider]
```

Only text-only processing refusals are eligible. Invalid or oversized input,
unsupported clients, attachments, cancelled work, and uncertain prior delivery
do not offer an override. Store no new prompt history or hashes. A subsequent
submission, session boundary, stop, or cancellation invalidates the action.
An older asynchronous refusal cannot replace a newer candidate.

```mermaid
sequenceDiagram
    participant U as Person
    participant P as Plugin
    participant H as Host
    U->>P: Open /savior after refusal
    P-->>U: Blocked text, reason and disclosure
    U->>P: Press send original once
    P->>P: Consume authorization
    P->>H: Check client, draft and session
    P->>H: Submit original with consent and plugin origin
    H-->>P: Accepted, refused or uncertain
    P-->>U: Report host outcome
```

Opening `/savior` may leave an empty composer. An empty composer or one
containing the exact blocked text is eligible; any different nonempty draft
invalidates the action. The action neither fills nor clears the composer.
Installed qualification must establish safe draft handling, including what
happens to the retained draft after the host accepts the plugin submission.

```mermaid
stateDiagram-v2
    [*] --> empty
    empty --> blocked: eligible refusal
    blocked --> sending: explicit action consumes authorization
    blocked --> empty: newer submission, stop or session change
    sending --> empty: preflight refusal or delivery outcome
```

The gateway keeps withholding originals. Its error response retains `version`,
`status`, `code`, and HTTP status, adding fixed `message` and `recovery` strings.
`forwarding_unknown` always tells the person to check delivery before retrying.
There is no gateway send-once endpoint or retry-count bypass in this decision.

## Invariants & Abstention

- No automatic processing failure releases original text. A button press grants
  one submission of the displayed text, consumed before any asynchronous work.
- Recheck exact client support and session identity before sending. Cancellation,
  stale state, a changed draft, and double clicks cannot grant another send.
- Keep source text and exception details out of logs and error messages.
  Raw downstream errors cannot become UI explanations.
- Host acceptance is not provider receipt. Refusal or uncertain delivery does
  not restore authorization or trigger replay.
- The adapter catalog leaves `send_once` as `unqualified` until synthetic
  installed-client tests observe one unchanged delivery at an independent
  receiver and safe draft behavior on every advertised platform. Older adapters
  lacking the user-action consent API remain `unsupported`. Mock tests cannot
  promote these states.

## Consequences

People can explicitly disclose their original wording when local filtering
cannot proceed. This creates an intentional privacy exception that must remain
visible and narrowly bound to one prompt. Host API and draft-lifecycle changes
require qualification beyond transformation tests. Gateway users receive better
diagnostics but must still repair the failure before resubmitting.
