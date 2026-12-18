# 4. Retain local replacement traces only with consent

Date: 2026-10-21

## Status

[ADR 24](0024-authorize-one-unfiltered-submission.md) permits a separately
authorized plugin submission after installed-host qualification. It changes no
trace consent or retention rules; automatic failures still block.

ADR 13 supersedes this record's permission for automatic text-free outcome
retention: [all new trace history requires consent](0013-require-consent-for-all-trace-history.md).
The remainder of this record is preserved as the original decision.

Accepted for implementation following the explicit choice of opt-in full traces,
local-only storage, seven-day retention, and nonblocking recording failures.
Supersedes only [ADR 1's](0001-local-span-replacement.md) blanket prohibition on
persistence. Offline inference, deterministic replacement, and no-original-fallback
rules remain.

[ADR 16](0016-local-emotional-privacy.md) owns the first-release editing
contract. It admits no generative model and does not change this record's
consent or inspection boundaries. Any proposed model-assisted neutralization
must qualify independently before changing deterministic replacement.

## Context

A trace is a local record of a replacement attempt. It can retain the original
prompt and the resulting text, unlike metrics that retain counts and judgments
without that text.

Counts cannot explain a disputed edit. Full traces retain the original context
and exact output, which may contain secrets; excerpts can omit decisive context.
Existing metrics consent authorizes neither form of text retention. Live viewing
provides immediate visibility without needing a retained record.

## Decision

Rust owns trace admission, span validation, consent generations, and retention.
A consent generation identifies the permission under which work was admitted;
revoking it prevents that earlier work from recording text afterward.
Records reuse actual detector spans. The adapter separately reports delivery;
human annotations distinguish profanity removal, targeted abuse, and preservation.
`forwarded` means the host continuation returned; `forwarding_unknown` means its
outcome could not be established. Neither is a network receipt. Interception
tests observe a separate receiver, without enabling full-text recording or
personal metrics as a prerequisite for submission.

A private SQLite journal is authoritative. The loopback inspector uses a
per-launch token and an atomically replaced, revision-bound Parquet projection
queried through embedded DuckDB. The initial single snapshot is invalidated by
annotation changes; the journal supports recovery and regeneration. Downloads
use cache storage; retained records use private, profile-isolated state storage.

The journal is the source of truth; the projection is a derived copy for queries.
This separation lets inspection rebuild its view without repeating detection.

Starting `savior watch` authorizes ephemeral display from the same profile until
it stops. It uses actual applied edits, keeps no history, and neither grants nor
revokes consent to retained traces.

Starting `savior inspect` likewise authorizes ephemeral browser viewing from the
same profile. Rust publishes actual processing stages and applied edits through
a separate private IPC endpoint, allowing terminal watching at the same time.
Observation IDs exist independently of successful recording; adapter delivery
updates can therefore follow an unsaved replacement. The authenticated loopback
server streams updates without holding the history and settings request loop.

The live session belongs to the inspector process. It retains at most 1,000
observations within 32 MiB of serialized activity, evicting completed observations
before active work. Session counters include completed observations already evicted;
dropped events and eviction make coverage visibly incomplete. Refresh reconnects
to that process; restarting starts a new live session. Inspection performs no
additional inference and does not start benchmarks or local judging.

On first browser use, ask whether to retain full observation history, with `No`
selected. Persist the choice and onboarding completion in private profile settings;
dismissal leaves recording off. Preserve existing explicit consent on migration.
Text-free records continue independently of full-text consent. Live statistics
exclude saved history, which remains a separate view. The browser stores only its
per-launch access token in session storage so refresh can authenticate; observation
text remains in memory.

## Invariants & Abstention

- Full-text recording defaults off and requires independent consent. Revocation
  wins over work admitted under an earlier consent generation.
- Metadata excludes originals, output, custom markers, and unkeyed prompt hashes.
  Logs and errors never contain prompt content.
- Invalid spans, unsafe paths, and incompatible schemas are rejected. Recording
  failures warn without blocking successful filtering; viewer failures may drop
  events but cannot change rewriting. Processing failures still block submission;
  recording or viewing failures cannot create an original-text fallback.
- Retention expires at seven days within a 256 MiB ceiling; conservative capacity
  reservations can evict earlier. Expiry runs on capture and inspection, not
  while Savior is stopped.
- Deletion disables capture and removes managed records, annotations, and
  projections. User exports, terminal captures, and backups are outside deletion.
- Capture grants no cloud telemetry, training import, or Claude-history import.
  Missing model or outcome evidence remains unavailable; unresolved judgments
  remain unresolved. Adapter delivery evidence does not prove provider receipt.

## Consequences

Users can inspect exact edits live or retain context for later review.
Retained files are private, not encrypted; same-user access, administrators,
backups, or compromise can expose them. Live display exposes text to anyone
watching or recording the terminal. Database contention can cause recording
gaps. Full traces do not automatically become benchmark fixtures.

[Inspection](../inspection.md) owns commands, storage details, and export format.
