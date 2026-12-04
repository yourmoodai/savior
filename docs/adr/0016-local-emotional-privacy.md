# 16. Protect emotional privacy through local edits

Date: 2026-12-04

## Status

Accepted as the first-release contract. Individual-word masking, contextual
emotional neutralization, and the quality-of-service gate require implementation
and qualification. This record does not promote a detector, select a rewrite
model, or qualify a release. [ADR 2](0002-release-and-quality-evidence.md)
governs evidence and promotion.

## Context

Emotional privacy means choosing how much emotional expression accompanies a
task sent to an AI service. A frustrated draft can contain both useful task
information and personal commentary the user does not wish to disclose.
The task may require urgency, direct criticism, or emotion as subject matter.
Removing those indiscriminately would change the user's meaning.

Consistent cartoon symbols obscure specific profane words while retaining a
visible place for emphasis. They can still convey frustration. Protecting broader
emotional privacy also requires contextual handling of nonessential emotional
commentary. Neither operation establishes anonymity or defeats inference from
remaining context, account information, or connection metadata.

## Decision

Rust owns detection, word boundaries, emotional-context decisions, protected-span
checks, edit validation, and replacement. Adapters only transport requests and
results. The default first-release behavior combines these edits:

- Mask each detected profane word with the exact literal `@#$%!`. Do not use
  partial letters, varying symbols, or one replacement for a whole sentence.
- Neutralize nonessential emotional commentary within validated source spans.
  Preserve facts, instructions, constraints, urgency, criticism, and emotion
  that is itself task content.
- Preserve all source bytes outside those spans. Clean task text continues
  unchanged. Do not polish the whole prompt or insert reassuring sentiment.

[The privacy guide](../privacy.md#the-editing-contract) owns synthetic acceptance
examples and claim boundaries. Existing explicit custom-phrase and omission
settings remain development interfaces; they do not establish the default's
behavior. No generative model is admitted by this decision. Any implementation
needing a new model must qualify its license, provenance, offline runtime,
resource use, contextual fidelity, and output validation before use. Detector
or judge qualification does not confer permission to generate replacement text.

### Quality of service

Require **p99 < 50 ms** for the complete local submission filter on declared
reference hardware for every advertised platform. The bound is strict: a p99
of exactly 50 ms fails. Include cold runtime startup and model initialization.
Measure with installed, verified artifacts already available locally; initial
installation and artifact downloads are setup, not cold submission processing.

Start a monotonic clock when the adapter receives a supported submission. Stop
when it decides to continue with validated output or visibly refuse. Include
queueing, process startup, IPC, token counting, detection, neutralization,
replacement, and validation. Provider/network response time is outside the
local-filter boundary. No phase timer or warm-inference result substitutes for it.

The evaluation ceiling is **20,000 input tokens**. This planning estimate is a
5,000-word English essay × roughly 1⅓ tokens per word × 3; word-to-token ratios
vary by language and content. Freeze the evaluation tokenizer, version, artifact
hash, special-token policy, and fixtures before qualification. Count the complete
input without truncation. The evaluation tokenizer defines the ceiling; internal
model windows do not reduce it. All internal windows must cover the full input.

Do not truncate, bypass processing, or silently weaken privacy inside the ceiling.
Inputs above the declared limit must visibly refuse; they cannot forward raw
text. Qualification must include ceiling-sized prompts and report each input-size
class separately so short prompts cannot conceal long-input failures.

Freeze hardware, OS, client, artifact, detector, thread limits, input distribution,
and concurrency. Report cold and warm cohorts separately on each target, including
full-size, clean, dense, Unicode, protected, and mixed emotional/task fixtures.
Cold samples start without the runtime process or initialized model; disclose
OS cache conditions. Both cold and warm p99 values must pass. Include contention,
cancellation, and unavailable-model behavior in dedicated scenarios.

Use at least 1,000 completed attempts per declared latency cohort and publish
sample counts, raw content-free durations, p50/p95/p99, maxima, failures, and
refusals. Define empirical p99 as sorted sample rank `ceil(0.99 × n)`, indexed
from one. Keep failed, timed-out, and refused attempts visible; unfinished work
cannot be dropped from the report. All eligible valid fixtures must produce
correct output. Fast refusal cannot qualify the product. Expected protected or
ambiguous cases qualify refusal separately. Report successful-processing latency
alongside all-attempt latency; the applicable cohorts must meet the gate.

A percentile is not a hard per-request deadline. Bound execution and cancellation
separately, disclose overruns, and never turn an error into original-text fallback.
Existing [measurements](../evaluation.md#benchmark-results) do not meet or qualify
this contract. Withhold promotion on a failing or incomplete platform.

### Semantic qualification

Test word boundaries, Unicode, dense profanity, emotional commentary,
task-relevant emotion, protected text, criticism, urgency, and ambiguous cases.
Review factual and instructional preservation separately from residual emotional
disclosure. Detection scores and cross-model agreement do not prove either.
Observe success, refusal, cancellation, and draft recovery in each actual
supported client with a controlled receiver.

## Invariants & Abstention

- Preserve unmatched source bytes exactly. Profanity detection does not authorize
  deletion of a larger phrase or editing of protected task content.
- Ambiguous emotional context, unsafe word boundaries, conflicting spans,
  malformed requests, invalid output, or unavailable processing block submission.
  Never forward the original after failure or silently fall back to deletion.
- Preserve facts, instructions, urgency, criticism, and task-relevant emotion.
  Do not infer personality, culture, or psychological state from detection.
- Apply a result only to its current submission. Cancellation and late results
  cannot revive work; the host owns draft recovery.
- Inference stays offline. Runtime processing cannot download a model during a
  submission. Prompt text never enters logs or training data. Persistence needs
  [ADR 4](0004-consented-local-traces.md)'s explicit, separate trace consent.
- Refuse any result that leaves no non-whitespace request. Invalid custom
  settings remain errors rather than permission to switch behavior.

## Consequences

The default has a stable, visible profanity mask and a separate mechanism for
nonessential emotional disclosure. Local processing avoids sending originals
to a remote rewriting service. Exact span edits keep preservation reviewable.

Contextual neutralization increases detection and validation requirements.
Ambiguity can increase refusals. Cartoon symbols and preserved context still
carry emotional cues, so no emotional-anonymity claim follows. Cold initialization
and ceiling-sized inputs make the latency requirement demanding; architecture,
model, or runtime changes may be needed. Release evidence must cover both editing
operations and quality of service; masking alone is insufficient.
