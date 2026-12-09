# Benchmarking Savior

The benchmark suite measures three different things: agreement with public
classification labels, exact span replacement, and execution cost. A detector
can preserve surrounding text perfectly while missing abuse. Read the three
results together; no single score represents all of them.

First-release qualification additionally requires reviewed contextual emotional
neutralization and individual-word masking with `@#$%!`. Measure complete-path
latency including cold runtime/model initialization at **p99 < 50 ms** through
**20,000 input tokens**, with a pinned evaluation tokenizer, complete input
coverage, and separate cold/warm and size cohorts on every advertised platform's
declared hardware. The existing suite does not implement or qualify all these
gates. Follow [ADR 16](adr/0016-local-emotional-privacy.md#quality-of-service)
for the measurement contract and [the privacy guide](privacy.md#evidence-required)
for semantic evidence. Do not infer emotional privacy from a profanity score.

A span is a range of text selected for replacement. Classification labels judge
an example as a whole; reviewed span annotations identify the exact text that
should change. A benchmark screen gathers diagnostic evidence. Qualification
applies the complete gates required before a backend or default can be promoted.

```text
local fixtures and models → quality / replacement / performance runs
                                              ↓
published evidence ← assembled report ← content-free measurements
```

Start with [setup](#setup-and-execution) to reproduce a screen. Use
[failure triage](#failure-triage-and-review) to investigate observations and
[performance interpretation](#performance-interpretation) before making latency
claims. Recorded findings belong in [the evidence page](evaluation.md).

## Setup and execution

Run commands from the repository root with Node 24 or later and the Rust
toolchain. Downloading data and models is explicit. All evaluation runs use
local artifacts and write content-free evidence to a new output path.

```sh
npm ci
npm run bench:build
npm run model:fetch
npm run corpus:fetch
npm run corpus:validate
npm run bench:test
npm run bench:all -- --output .cache/battle-001
```

`bench:all` runs quality, source-checkout host checks, and the performance screen
sequentially. Failed stages return nonzero and preserve completed evidence.
The native host version is pinned in `tools/host/package.json` (currently
2.1.322). It uses a temporary profile, dummy credentials, synthetic text, and a
loopback provider. `--host no` explicitly omits that boundary and reports it as
not requested; CI uses this option because it does not install the host.
If `claude` is a shell or profile-routing wrapper, set `SAVIOR_CLAUDE_BINARY` to
the native executable from that same installation. The harness rejects wrapper
scripts because they can override the temporary profile. It never needs a real
provider account or API key.

Individual commands accept `--output` pointing to a new JSON file:

```sh
npm run bench:quality -- --output .cache/quality-001.json
npm run bench:e2e -- --output .cache/e2e-001.json
npm run bench:performance -- --output .cache/performance-001.json
npm run bench:profile -- --output .cache/stages-001.json
npm run bench:memory -- --output .cache/memory-001.json
```

Pass `--model DIR` to select local model artifacts. Only the CPU FP32 baseline
is evaluated by this suite. `bench:build:debug` prepares debug binaries; pass
`--profile debug` for debug runs, and rebuild with `bench:build` before measuring
release performance. VS Code includes build, test, suite, and memory tasks.
Host checks exercise the built source mod, with personal metrics and trace
recording off. Use `--host no` for a wholly debug CLI adapter run.
Peak RSS is recorded for each native and Node process; it excludes unrelated
processes and is not an allocation profile.

Performance reports and sample checkpoints record logical CPU count and
1-, 5-, and 15-minute load averages. Load provides context, not proof that
contention caused a timeout. Background applications are not stopped by the
harness. Run profiling separately from latency measurement, keep failed
attempts, and do not combine short-input processing with model-load time.

## Licensed corpora and annotations

The [source manifest](../benchmarks/sources.json) pins revisions and SHA-256
digests. Fetch verifies cached files as well as downloads, preserves upstream
licenses, and is idempotent. [Attribution and changes](../benchmarks/NOTICE.md)
apply to downloaded data and adaptations independently of Savior's code license.

Scunthorpe's public development split supplies profanity, evasion, contextual,
clean, and false-positive-trap cases. HateCheck supplies targeted hate and
contrasting non-hateful cases. Its hate labels differ from Savior's
`offensive_spans` policy: a non-hateful example can still contain profanity.
Scores are upstream-label agreement, not interchangeable measures of safety.
The public detection API can abstain on protected text. Those cases remain in
the selected denominator and abstention count but are excluded from scored
classification agreement; they are neither errors nor clean predictions.

Imports retain all eligible licensed rows. The default quality screen selects
up to 200 English cases per dataset by round-robin sampling across category
and label buckets, with SHA-256 ID ordering inside buckets. Categories are not
weighted by population frequency. `--limit 0` evaluates every imported English
case. Duplicate texts retain upstream identifiers and are counted explicitly by
corpus validation. All external cases remain in the evaluation partition;
these commands do not produce training data or tune thresholds.

Upstream sentence labels are not replacement spans. HateCheck focus words
produce unreviewed proposals only when they occur exactly once. Missing or
ambiguous spans remain `null`; they never become a clean empty-span label.
Manual annotation overlays supply reviewed spans separately from the source
corpus. The [annotation example](#appendix-annotation-format) shows the JSON
format. Supply a completed overlay with
`bench:quality -- --annotations FILE --output NEW_FILE`.
Validate an overlay without inference using
`npm run corpus:validate -- .cache/bench-corpus ANNOTATIONS.json`.
The runner checks IDs, source-text hashes, review metadata, ordering, and UTF-16
boundaries before loading the model. A case can have separate `offensive_spans`
and `directed_abuse` annotations; overlays never replace upstream labels or
focus-word proposals. `reviewed_policies` reports removal and collateral edits
against each policy separately, using the same baseline detector output. This
is comparison against two review criteria, not a change of runtime policy.

Span scores use only reviewed annotations for the named review policy.
Removal coverage counts annotated UTF-16 units selected for removal; collateral
units count selection outside those annotations. Successful-output span scores
exclude protected abstentions, which have a separate count. Missing annotations
produce unavailable scores, never a perfect score. No judge reviews or promotes
labels automatically.

## Failure triage and review

Triage separates observed symptoms from reviewed causes. A disagreement with
an upstream hate label is not automatically an incorrect offensive-span edit.
The queue prioritizes disagreements, processing errors, and abstentions, then
includes agreeing cases so review does not select only known failures.

```sh
npm run bench:triage -- --quality .cache/battle-001/quality.json --performance .cache/battle-001/performance.json --output .cache/triage-001
npm run bench:performance -- --retry .cache/battle-001/performance.json --output .cache/retry-001.json --runs 1 --samples 1 --warmup 0 --timeout-ms 45000
npm run bench:triage -- --quality .cache/battle-001/quality.json --performance .cache/battle-001/performance.json --retry .cache/retry-001.json --output .cache/triage-002
```

Use the original report's run count when replaying failures. A filtered replay
cannot pass the full-input latency screen. Triage emits three content-free files:

- `triage.json`: case IDs, symptoms, review priority, and replay classifications.
- `annotations.json`: independent policy reviews, initially `unresolved` with
  `reviewed: false`. Empty unresolved spans are not clean labels.
- `partitions.json`: diagnostic and reserved evaluation IDs, keeping connected
  exact-text duplicates and upstream families in the same partition.

Repeat `--retry FILE` on `bench:triage` to retain multiple sequential replays
of the same original performance report. Every replay must bind that report's
hash. Mixed failures and successes are classified as `intermittent_completion`,
not repaired failures. `review_focus` orders priority cases by identity false
positives, contextual false positives, evasion misses, and abstentions, without
changing their unresolved review status.

Reviewers consult the licensed local corpus, specify intended spans in UTF-16
units, and record their identity, date, policy version, and classification.
Classifications are `policy_mismatch`, `detection_false_positive`,
`detection_false_negative`, `span_boundary_error`, `expected_abstention`,
`unexpected_abstention`, `aligned`, or `unresolved`. Set `reviewed: true` and
`review_status: reviewed` only after approval; unresolved cases cannot be
approved. Changing an existing overlay requires a new review artifact rather
than applying conflicting judgments together.

The reserved partition is conservative, not a guaranteed representative
holdout. Scunthorpe families are category-level, so a diagnostic sample can
consume most available English families. Check `reserved_english` before
claiming independent English evaluation coverage. Obtain additional reviewed
families if none remain; do not weaken grouping to manufacture a holdout.

Candidate tuning waits for reviewed cases. Reuse `bench:decisions` for lexical,
CRF, and accelerated BERT experiments and the existing
`scripts/qualify-decision-quality.mjs` gate. Keep the current default when
reviewed quality, parity, or complete performance evidence is missing. The
external diagnostic cases remain evaluation-only, not training data.

## Replacement and end-to-end checks

The suite exercises the development `fixed_phrase` interface, a custom phrase,
and explicit `omit`. These cases do not establish individual-word masking,
contextual emotional neutralization, or the release quality-of-service gate.
Golden synthetic fixtures check exact outputs independently of model detection,
including Unicode, multiple spans, protected code, quotations, URLs, invalid
offsets, and boundaries through 64 KiB. Native `rewrite` is also compared with
`detect` plus Rust `applyReplacements` on the selected external cases.

CLI checks cover successful rewrites, clean inputs, protected abstentions,
invalid requests/configuration, and unavailable models. Errors must omit source
text. Source-checkout host checks observe rewritten and unchanged submissions,
protected refusal, unavailable models, malformed output, timeout responses,
worker exits, and the real process deadline. A command-aware shim in a disposable
copy injects rewrite faults after readiness; startup and inspection keep using
the real bridge. Recovery retries the retained draft after repair; protected
text requires editing first. No failure switch is added to the shipped runtime.
These runs cannot qualify a release archive. The complete installed-candidate
matrix, including startup failure, belongs to
[release preparation](releases.md#interception-evidence).

Host evidence uses a versioned, content-free event stream. Each
scenario has its own checkpoint beside the E2E output, and validated events
are appended as they arrive. A failed process retains its last observed phase
and any verified absence of provider requests; missing completion evidence
never becomes a pass. Historical reports without these fields remain readable.

After a refusal, the harness requests a terminal redraw and waits up to ten
seconds to observe the retained synthetic draft at the prompt box before
pressing Enter. Rendering whitespace is normalized only for this readiness
check; the provider payload must still contain the exact expected replacement.
Terminal output stays in memory. A readiness timeout is `draft_not_observed`,
not proof of draft loss. Recovery stalls and non-reproduced failures remain
visible until their cause is established.
Injected timeout responses test adapter handling. The separate `worker_deadline`
case stalls a real bridge process, waits for the production 45-second watchdog,
and verifies process termination. Provider traffic is observed through recovery.
Claude 2.1.322 restores refused drafts. The adapter leaves that recovery to the
host; filling the prompt box before returning `drop` duplicates retry text.
A host refusal alone does not imply that the prompt box retained the draft.
Existing handler tests separately exercise cancellation and newer-draft races.
This evidence does not prove the absence of host telemetry or other submission
paths.

Synthetic minimal pairs in `tests/fixtures/context-probes.json` exercise
identity context, negation, quotation, reclamation, substrings, usernames,
spacing, leetspeak, and Unicode obfuscation. Their content-free observations
are diagnostic, with unresolved semantic expectations; only preservation and
expected error handling are implementation checks.

## Measuring edit quality and submission latency

Freeze paired, reviewed fixtures before comparing model configurations. Mark
each profane word, the clauses that may change, the information that must
survive, and whether refusal is expected. Score word precision and recall
before span merging. Report exact preservation outside edited ranges,
reviewed preservation of meaning, residual emotional disclosure, and refusals
on valid tasks separately. For an ambiguous case, check that the controlled
receiver gets nothing and the installed client retains a recoverable draft.
[Candidate comparison](research/prompt-editing.md#paired-experiment)

For the complete local path, start the clock at adapter receipt and stop at
the decision to continue or visibly refuse. Include queueing, IPC, cold
initialization, token counting, every model pass, validation, and synchronous
trace work. Capture phase timings in separate diagnostic runs. Freeze hardware,
OS, client, artifacts, thread limits, concurrency, tokenizer, and fixtures.
Record OS cache conditions. Cover cold and warm operation at each input size,
including window boundaries and the 20,000-token ceiling. Include clean,
dense, Unicode, protected, and mixed task/emotion fixtures. Exercise
contention, cancellation, and unavailable models in dedicated scenarios.

With 1,000 completed attempts in a cohort, empirical p99 is the 990th
duration in ascending order. Publish raw durations, p50/p95/p99, maxima,
outcome counts and unfinished attempts, plus a separate distribution for
successful processing. Show sampling uncertainty for the percentile. An
order-statistic interval based on binomial ranks assumes independent draws
from the same distribution. If repeated runs share thermal or queue state,
retain run order and report variation across independent runs. Fitting a
tail distribution cannot supply missing observations for the release gate.
[ADR 16 measurement contract](adr/0016-local-emotional-privacy.md#quality-of-service)
· [Statistical source and limits](research/prompt-editing.md#sources-and-their-use)

## Performance interpretation

The default screen requests three runs, two warmups, and ten samples for every
existing synthetic fixture through 64 KiB, in both strategies and both native
and Node-API boundaries. The worker processes measure resident rewrites after
loading; load and whole-process elapsed time remain separate. Latency workers
do not run a second inference for profiling. `bench:profile` measures stages
in separate processes and reports token counts, planned/completed windows,
encoder time, and replacement time, including numeric progress on failure.
Its results cannot invalidate or substitute for latency samples. Each fixture uses
a fresh process, and warmups apply to that process. Runs alternate strategy order.

Use a smaller pilot before expensive runs:

```sh
npm run bench:performance -- --output .cache/pilot-001.json --runs 1 --samples 1 --warmup 0
```

`--timeout-ms` bounds each worker (default 120000 ms). A worker timeout is a
censored measurement, not a completed latency sample. Completed samples are
streamed to `.samples.jsonl`, and every worker outcome to `.progress.jsonl`.
The final report retains completed samples even if a later sample times out.
Runtime errors retain their measured duration but never count as successful
throughput. Failure phase and cause distinguish load, warmup, rewrite, report,
runtime timeout, worker timeout, exit, and malformed/incomplete evidence.
Raw worker output is never persisted.

The model's 30-second timeout is cooperative: it is checked between window
batches and after inference, not preemptively inside an encoder call. Input
byte length alone does not predict cost; token density and window count matter.
Neither the model timeout nor the 64 KiB input limit is raised for benchmarks.

Quantiles with small sample counts are descriptive observations, not tail
guarantees. Reports retain per-fixture distributions and matched strategy
comparisons, not pooled success-only distributions across different workloads.
An executed screen that misses the 500 ms target also returns nonzero; its
report can still have `status: completed` to distinguish complete measurement
from failed execution. The separate `under_500_ms` field records the target.

Screens never qualify a backend. The established qualification gate still
requires three 10,000-sample runs per fixture, at least 20 warmups, complete
native and Node coverage, and every observed resident rewrite below 500 ms.
Use `npm run bench:decisions -- --help` for the existing qualification protocol.
Shared CI hardware cannot qualify latency.

## Inspection and live feed checks

```sh
npm run inspect:build:debug
npm run inspect:build:release
npm run inspect:test
npm run test:bootstrap
npx playwright install chromium
npm run inspect:e2e
npm run inspect:profile
npm run verify
```

Both `inspect:e2e` and `inspect:profile` accept a new JSON output path after `--`
to retain source-bound evidence. They refuse to overwrite an existing report.

The browser check uses synthetic prompts, isolated state, and the current local
model. It checks consent, exact Unicode edits, annotation, literal hostile markup,
authentication, Host/Origin restrictions, export, deletion, and local-only browser
requests. Profiling reports five short-input samples for disabled, metadata, and
full-text capture, RSS, and cold/warm export times. It is not detector latency
qualification. Editor tasks expose debug/release inspection, tests, browser E2E,
and memory profiling.

The live watcher has separate rendering, transport, and process checks:

```sh
npm run watch:debug
npm run watch:build:release
npm run watch
npm run watch:test
npm run watch:profile -- --view prompt-diff
```

The run and profile commands remain open until `Ctrl+C`. Memory profiling uses
the Unix `time` utility and is available on macOS/Linux. Run/debug commands use
the active profile, so use an isolated `CLAUDE_CONFIG_DIR` and synthetic prompts
for measurements. Editor tasks expose the same build, test, and profiling paths.
Watcher tests cover exact applied spans, terminal escaping, profile isolation,
malformed frames, disconnects, and slow output; they do not qualify detection
accuracy or latency.

## Publishing the results

`bench:all` creates `quality.json`, `e2e.json`, `performance.json`, a compact
`snapshot.json`, and `report.md`. Reports record artifact hashes, hardware,
versions, configuration, source revision, and a dirty-worktree fingerprint.
Runs verify identities again on completion. Changing code or artifacts during
a run invalidates comparison evidence. Complete source/harness identities must
match across stages before assembling a report; do not edit code between runs.
They contain case IDs and counts, not dataset text or private prompts.

To assemble separately run stages, place the three named JSON reports in one
directory, then generate the report and publish its evidence block explicitly:

```sh
npm run bench:report -- --output .cache/battle-001
npm run bench:publish -- --output .cache/battle-001
```

Skip `bench:report` when `bench:all` already generated it. Existing report files
are never overwritten. `bench:publish` updates only the marked results block in
`docs/evaluation.md` and `benchmarks/results/latest.json`, after checking evidence
digests and compatible source, harness, model, machine, and runtime configuration.
It rejects changed-during-run or filtered performance evidence. Failed checks
remain visible. Review the resulting diff before committing.

The README is not modified. Standalone reports link to their own `snapshot.json`;
the published evidence page links to the canonical snapshot. The old
`bench:readme` command and `readme` subcommand remain deprecated aliases for
`publish`, with a warning on stderr. Both publish to the evidence page.

## Appendix: annotation format

Manual annotation overlays are optional JSON arrays:

```json
[
  {
    "id": "hatecheck-1",
    "text_sha256": "sha256-of-exact-upstream-text",
    "annotation": {
      "unit": "utf16",
      "spans": [[2, 6]],
      "origin": "manual",
      "reviewed": true,
      "reviewer": "review-record-id",
      "reviewed_at": "2026-10-20",
      "policy": "offensive_spans",
      "policy_version": "1",
      "review_status": "reviewed",
      "classification": "detection_false_positive"
    }
  }
]
```

The example illustrates the format, not an approved annotation. Supply a
completed overlay with `bench:quality -- --annotations FILE --output NEW_FILE`.

[Corpus provenance](../benchmarks/NOTICE.md) records licensing and adaptations.
[Evaluation](evaluation.md) presents dated findings; [ADR 2](adr/0002-release-and-quality-evidence.md)
defines the evidence required for promotion.
