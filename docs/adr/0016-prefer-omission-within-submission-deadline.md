# 16. Prefer omission within a bounded submission deadline

Date: 2026-12-03

## Status

Accepted for implementation of omission as the default and explicit custom
phrases. The local-model rewrite mode and 100 ms deadline remain proposed,
unimplemented, and unqualified. No release promotion follows from the default
change. Historical fixed-phrase benchmark fixtures remain explicit experiments.

This decision retires that built-in default and extends
[ADR 1](0001-local-span-replacement.md) with replacement selection and latency
requirements. Only opt-in model rewriting would relax the deterministic
replacement rule retained by [ADR 4](0004-consented-local-traces.md); its consent
and inspection boundaries remain unchanged. [ADR 2](0002-release-and-quality-evidence.md)
still governs qualification and promotion. Existing model-catalog prohibitions on
generative rewriting remain in force until a reviewed implementation qualifies
and explicitly admits a rewrite model.

## Context

A replacement changes detected offensive wording before a supported submission
continues. The demonstration phrase makes those changes conspicuous, but adds
unrelated sentiment and can obscure the user's instruction. Production behavior
should remove unwanted wording while preserving useful intent.

Omission adds no new claims and already has an exact span-edit contract. It can
leave awkward grammar or remove the whole request. A short model rewrite may
preserve useful meaning, but can also invent details or change intent. A custom
phrase expresses a user's explicit preference without requiring generation.

The experience budget is 100 ms for the entire submission filter. Existing
[performance evidence](../evaluation.md#benchmark-results) does not qualify
that budget: recorded Node-API maxima include 183.93 ms for medium inputs and
888.88 ms for long inputs. Those measurements are a diagnostic screen, not a
guarantee for another platform, input class, or backend. A smaller rewrite model
alone cannot repair a detector or adapter that already exceeds the budget.

## Decision

Rust owns selection, output validation, cancellation, and fallback. Adapters
continue to transport requests and results. Define three behaviors:

| Behavior | Selection | Result |
| --- | --- | --- |
| Omission | Default | Remove the validated detected spans; add no replacement wording. |
| Local-model rewrite | Explicit opt-in | Replace selected spans with short, neutral text from a qualified local open-source model. |
| Custom phrase | Explicit opt-in | Apply the user's validated fixed phrase to selected spans. |

Omission's priority is a default choice, not random weighting or an automatic
model router. Retire the built-in sarcastic phrase; users can still supply their
own phrase. Keep historical experiment records intact. Clean input continues
unchanged without invoking a rewrite model.

Model edits stay within the validated selected spans. They do not rephrase the
whole prompt, clean up unmatched whitespace, or repair punctuation outside those
spans. Structural validation cannot establish semantic fidelity; reviewed examples
must separately assess preservation, unsupported additions, and residual abuse.

### Submission deadline

Start one monotonic 100 ms deadline when the adapter receives the supported
submission. Include queueing, process or IPC overhead, detection, replacement,
validation, and the adapter's decision to continue or refuse. Provider response
time and subsequent inference are outside this budget.

Prepare and validate omission before attempting optional model rewriting. Model
work must leave time for fallback and final validation. If it is unavailable,
invalid, or cannot finish in the remaining budget, cancel that optional work and
return the validated omission result before the deadline. User cancellation still
stops the submission. If detection or omission cannot be completed
and validated in time, refuse the submission and leave draft recovery to the host.

The implementation must bound input and output work, cancel outstanding work,
and discard late results. Loading and warm-up belong to setup or preparation
outside submission processing; unavailable models cannot cause a submission-time
download or extend the deadline. Evaluate a resident Rust processing path to avoid
reloading models for each submission. Do not call a warm inference measurement
an end-to-end result. General-purpose operating systems do not provide a hard
real-time guarantee; observed scheduling overruns remain qualification failures.

### Model and default qualification

Select an open-source model only after reviewing code and weight licenses,
redistribution terms, provenance, pinned artifact hashes, runtime support, and
resource use. Detector and personal-review judge roles do not confer permission
to rewrite. This proposal selects no model or new inference framework.

Before promotion, freeze the model, runtime, context/output bounds, supported
input classes, and target hardware. Assess the complete path on each advertised
platform using synthetic or licensed fixtures, with reviewed meaning-preservation
labels. Measure cold/unready states, warm processing, queueing, contention,
cancellation, and fallback. Include long, dense, Unicode, protected, and
boundary-length inputs, not just short successful cases.

Report distributions, maxima, refusals, invalid outputs, and deadline overruns
separately. A fast mean or percentile cannot waive an overrun or a failed case.
Publish limitations and input bounds; narrow support or withhold promotion when
the applicable safety, quality, or end-to-end latency gates fail. Model agreement
alone does not establish correctness or preserved intent.

## Invariants & Abstention

- Preserve unmatched bytes exactly. Ambiguous edits and protected-span conflicts
  refuse processing; omission is not permission to delete protected material.
- Forward only a validated result for the exact current submission. Missing
  detection, an expired deadline, stale results, or an invalid omission result
  cannot forward the original input. Late completions cannot revive cancelled work.
- If omission leaves no non-whitespace request, refuse so the user can edit it.
  Invalid custom-phrase configuration is an error, not an implicit mode switch.
- The submission filter runs inference offline and keeps prompt text out of logs
  and training. Only explicit trace consent permits retention in the private
  trace store described by [ADR 4](0004-consented-local-traces.md).
- Optional rewriting cannot delay validated omission beyond the deadline.
  Refusal remains visible; the host retains ownership of draft recovery.

## Consequences

Ordinary submissions stop acquiring an unrelated compliment. Omission remains
explainable and avoids a new generative dependency on the default path. Users
can explicitly choose richer local rewriting or a phrase they control.

Omission may reduce readability or useful meaning. Model rewriting adds memory,
licensing, semantic risk, and qualification work. The 100 ms requirement can
increase refusals and may require changes to detection and worker lifetime before
any mode qualifies. This documentation does not activate those changes.

Deadline and cancellation qualification remains a release prerequisite under
this proposal. Omission alone does not repair detector latency or establish
the submission budget. Do not advertise that budget until its complete path is
implemented and measured on each supported platform.
