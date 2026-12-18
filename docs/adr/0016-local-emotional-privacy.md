# 16. Protect emotional privacy through local edits

Date: 2026-12-04

## Status

[ADR 24](0024-authorize-one-unfiltered-submission.md) permits a separately
authorized plugin submission after installed-host qualification. It changes no
edit semantics or latency qualification rules; automatic failures still block.

Accepted as the first-release contract. Individual-word masking, contextual
emotional neutralization, and the quality-of-service gate require implementation
and qualification. This record does not promote a detector, select a rewrite
model, or qualify a release. [ADR 2](0002-release-and-quality-evidence.md)
governs evidence and promotion.

## Context

Consider the draft “I am so frustrated with this. Refresh the stale cache.”
Here the first sentence discloses how the author feels. The word `stale`
identifies which cache to refresh. One valid result is “Refresh the stale
cache.” In a synthetic reproduction, the development detector selected
`stale` and left the first sentence intact. Its replacement engine preserved
every byte outside the selected word. The choice of word lost the instruction.
[Baseline observations](../evaluation.md#stale-cache-diagnostic)

Change the task to “Translate ‘I am so frustrated with this’ into French.”
Now the same words are the material the user needs translated. Both decisions
must read the original draft in context. Urgency and direct criticism can
also carry instructions.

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

### From a proposed edit to a submission

The two decisions have different authority. A profanity selection identifies
one source word. Rust supplies its mask. A contextual edit identifies a source
range and the text that should take its place, which may be empty when an
entire aside can be removed. Both refer to byte offsets in the same original
UTF-8 input. Editing one model's output before the other sees the draft would
change both the context and the meaning of those offsets.

```mermaid
flowchart LR
    draft["Original submission"] --> word["Identify profane words"]
    draft --> context["Identify incidental commentary"]
    word --> check["Rust checks proposed edits"]
    context --> check
    check -->|valid| apply["Copy source and apply edits"]
    apply -->|valid output and current submission| go["Adapter continues"]
    check -->|ambiguous or conflicting| stop["Refuse"]
    apply -->|empty, invalid, or cancelled| stop
```

Bind proposals to the submission that produced them. Check word and byte
boundaries, protected material, and conflicts before applying edits. Copy
the intervals between accepted edits verbatim. Before continuation, verify
that a non-whitespace request remains and that the host still owns the same
submission. A protected overlap or an ambiguous proposal refuses the whole
attempt. Only a successfully processed clean draft may continue unchanged.

Workshop uses the same distinction between a proposal and authority to act.
Its harness checks a result's binding and rejects subsequent events after
a terminal decision. Here, that discipline prevents a late edit from reaching
a new draft. It cannot establish whether “stale” is essential to the task.
That question requires reviewed examples. [Workshop ADR 27](https://github.com/yourmoodai/workshop/blob/219c68112d2ee0e359fa34bb11d874c728d83c52/docs/adr/0027-evidence-bound-agent-harness-kernel.md#invariants-and-abstention)

This diagram specifies responsibilities. Separate models and a shared encoder
are proposed implementations to compare on the same drafts. Keep initialized
weights reusable and any draft-derived representation local to its submission
in either experiment. Model admission remains subject to ADR 2.
[Design alternatives and literature](../research/prompt-editing.md)

### Quality of service

Use **p99 ≤ 100 ms** as an intermediate engineering milestone on the same
boundary and cohorts as release qualification. Reaching it leaves the
release gate below in force.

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

Both cold and warm p99 must pass on every supported size and platform cohort.
Cold starts with no runtime process or initialized model. Require at least
1,000 completed attempts per cohort. Empirical p99 is sorted rank
`ceil(0.99 × n)`, indexed from one. Report all attempts and successful
processing separately. Both applicable distributions must pass. Every eligible
valid fixture must produce correct output. Score expected refusals separately
and retain failures, timeouts, and unfinished attempts in the report.

The [benchmarking guide](../benchmarking.md#measuring-edit-quality-and-submission-latency)
owns the frozen configuration, fixture mix, raw durations, and reporting procedure.

A percentile is not a hard per-request deadline. Bound execution and cancellation
separately, disclose overruns, and never turn an error into original-text fallback.
Existing [measurements](../evaluation.md#benchmark-results) do not meet or qualify
this contract. Withhold promotion on a failing or incomplete platform.

### Semantic qualification

Test word boundaries, Unicode, dense profanity, emotional commentary,
task-relevant emotion, protected text, criticism, urgency, and ambiguous cases.
Review factual and instructional preservation separately from residual emotional
disclosure. A validator can establish exact preservation of the unselected
bytes even when the model selects the wrong word. Specify the property each
check establishes, as in Nielson, Nielson, and Hankin's treatment of safe
approximation in *Principles of Program Analysis*, chapter 4. Keep model
agreement and reviewed task fidelity as distinct results.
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
