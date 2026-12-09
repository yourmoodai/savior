# 21. Observe and classify evolving harness surfaces

Date: 2026-12-09

## Status

Proposed. This record owns discovery and classification of input surfaces
across Claude, OpenAI, and AGY harnesses. It extends the scope of observation
beyond ADR 2's rolling Claude qualification without replacing its reviewed
compatibility catalog or exact-client evidence requirements. It selects no
model, implements no observer, and establishes no additional client support.

## Context

A surface is a route through which user-authored content enters a harness and
can reach a model. Initial catalog families are Claude Code, OpenAI's Codex,
and Antigravity (AGY); each client and transport needs its own evidence.
Composer input, interview answers, permission feedback, and
queued messages can have different origins and delivery paths even when they
appear in one conversation. The harness is the client coordinating those
interactions; a provider API name alone does not identify its behavior.

[ADR 1](0001-local-span-replacement.md) defines a qualified submission boundary.
[ADR 2](0002-release-and-quality-evidence.md) discovers Claude releases and
qualifies exact versions. [ADR 3](0003-future-egress-enforcement.md) separates
gateway delivery from native enforcement. None owns a shared inventory of
interaction surfaces, discovery of unfamiliar fields, or learned recognition
of user input within an evolving harness. The interview gap in
[ADR 20](0020-intercept-interview-answers.md) shows why release discovery alone
does not establish surface coverage.

A manually enumerated event list is precise for known routes but cannot reveal
an interaction never exercised. A classifier can recognize similarities across
new field names or layouts, but can also mistake a quoted answer, tool output,
or attacker-supplied label for personal input. Broad transcript collection
would aid investigation while conflicting with Savior's consent boundary.
Discovery therefore needs both controlled exploration and bounded runtime
inference, with authority distinct from a model's confidence.

## Decision

Maintain a shared surface catalog and use fast local traditional machine
learning to identify field roles and novelty within observed interactions.
Rust owns runtime classification and text-processing authority. Host and
gateway adapters supply structural envelopes and provenance; they do not
implement independent text semantics.

An **interception envelope** is a qualified boundary that receives content
before model delivery, exposes trustworthy structural provenance, permits
validated reconstruction, and can withhold delivery. Learning can extend field
recognition inside that boundary. It cannot create access to unobserved traffic
or make an unknown protocol safely editable.

```mermaid
flowchart LR
    releases["Upstream discovery"] --> catalog["Surface catalog"]
    probes["Synthetic exploration"] --> catalog
    runtime["Observed interaction"] --> classify["Local classification"]
    classify --> validate["Provenance and edit validation"]
    validate --> process["Process or withhold"]
    classify --> consent["Consented observation history"]
    catalog --> qualification["Client and surface qualification"]
```

### Discovery and catalog ownership

Separate three sources of evidence. Upstream discovery tracks public releases,
interfaces, and documented interaction changes. Synthetic exploration exercises
actual clients across interaction families and observes delivery at a controlled
receiver. Runtime observation examines only interactions received by an active
local adapter, without importing whole conversation histories.

Organize the catalog by harness identity, exact client artifact, platform,
interaction family, and surface. Record transport, field roles, provenance,
available interception and refusal capabilities, adapter and model identities,
evidence references, and first and last observation. Keep independent facets
for recognition (`observed` or `inferred`), support (`qualified` or
`unsupported`), and lifecycle (`active` or `retired`). An inferred entry may
remain unsupported; retirement preserves its history and evidence.

Keep public artifact inventories and synthetic evidence separate from private
user-derived observations. Group unfamiliar structural patterns locally for
inspection and candidate labeling. Do not persist raw field names, values,
embeddings, prompt hashes, or structural fingerprints from personal sessions
as a substitute for trace consent: even metadata can disclose activity.
Only reviewed, synthetic reproductions or public interface facts enter the
repository catalog. Discovery never changes advertised support automatically.

Preserve long-term catalog lineage as release windows advance. ADR 2's rolling
window governs current release claims; it does not erase what older harnesses
did. Changed interfaces or observations trigger targeted exploration, including
new interaction families, rather than merely replaying the known composer path.

### Learned recognition and authority

Evaluate compact supervised classifiers for field roles and novelty detectors
for unfamiliar structures. Candidate features can describe typed structure,
relationships between fields, and available host provenance. Any necessary
text features remain local and transient. Classify personal input, host context,
tool output, task material, and uncertainty without relying solely on field
names. Include explicit rejection for inputs outside the training distribution;
novelty detection itself is fallible.

Use lightweight linear or tree classifiers as baselines. Evaluate classifier
combination only when independent evidence shows a useful improvement within
the resource budget. Neither an ensemble vote nor agreement with another model
establishes authorship. Exact features, algorithms, thresholds, and artifacts
remain qualification choices rather than unmeasured defaults in this ADR.

A previously unseen surface may be captured and filtered without waiting for
a new hand-written event rule when it lies inside an already qualified
interception envelope and its user authorship, selected fields, and safe
reconstruction can be validated. Qualification must explicitly cover this
generalization behavior. Bind the decision to the current submission and use
the existing Rust editing contract; preserve all unselected source text.

Structural parsing, trusted provenance checks, source binding, protected-span
validation, cancellation, and refusal remain deterministic. Classifier output
cannot authorize parsing unknown protocols, bypass managed policies, promote
an unqualified client, or infer that a route was intercepted. Uncertain or
conflicting provenance withholds delivery through the supported boundary.

### Evaluation and model lifecycle

Separate surface-recognition quality, edit correctness, and receiver-observed
delivery. Evaluate missed personal-input fields, false selection of unrelated
content, confidence calibration, novelty rejection, and abstention rates.
Split evaluation by harness version and surface family, holding out entire
versions and families to test unfamiliar interactions. Do not distribute copies
of one interaction across training and test sets. Reviewed labels must include
mixed content, duplicate representations, malicious field labels, and ambiguous
authorship. Report unresolved labels explicitly.

Measure the entire observation, classification, validation, and processing path
against [ADR 16's cold-inclusive latency contract](0016-local-emotional-privacy.md),
including model initialization and supported maximum input sizes on each declared
platform. Warm classifier timings cannot qualify the combined path. Novelty
handling must have bounded resources and must not invoke a remote model.

Promote versioned classifier artifacts through ADR 2's reviewed evidence and
artifact binding. Pin features, labels, thresholds, runtime, and model together;
changes invalidate dependent evidence. Support rollback to a previously
qualified compatible bundle, withholding input if none exists. No online
self-training, automatic promotion, or silent expansion of support is authorized.

## Invariants & Abstention

- Runtime inference stays offline. Artifact acquisition follows explicit setup
  or automatic first activation of an installed release.
- No processing failure permits original-text forwarding. Inference confidence
  cannot override uncertain provenance, ambiguous edits, or missing refusal.
- Unobserved routes and unknown transport formats remain coverage gaps. Report
  them separately from classifier misses on received interactions.
- Personal observations remain ephemeral by default. All retained events follow
  [ADRs 4](0004-consented-local-traces.md) and
  [13](0013-require-consent-for-all-trace-history.md), including consent generations,
  expiry, and deletion. Trace or metrics consent grants no training or upload
  permission. Use synthetic fixtures for shared training and evaluation.
- Catalog discovery and model agreement establish neither support nor provider
  approval. Missing quality, performance, or delivery evidence blocks promotion.

## Consequences

The catalog makes unexplored and unsupported surfaces visible across harness
generations. Learned recognition can reduce dependence on hand-written field
rules inside safe boundaries. Observation still requires adapters with access
to the relevant traffic, and false selections can either damage task fidelity
or increase refusals. Maintaining reviewed examples, classifiers, native
exploration, historical evidence, and compatibility bundles adds operational
cost beyond discovering release numbers.

### Open questions

Which client boundaries expose sufficient provenance for generalization?
Which feature representations separate unseen personal-input fields from
unrelated content within ADR 16's latency budget? What calibrated operating
points achieve acceptable miss and false-selection rates? Implementation must
answer these with reviewed experiments before selecting a production artifact.

### Sources and limits

O'Mahony and Nonnenmacher, *Building AI Agent Platforms*, supplied early-release
edition, chapters 1–2: “Operations and Monitoring,” “Rapidly evolving ecosystem,”
and “Avoiding Technology Lock-in” inform lifecycle observation and modular
boundaries. Its discussion of recording complete histories is not adopted;
Savior's consent constraints remain authoritative.

Kuncheva, *Combining Pattern Classifiers: Methods and Algorithms* (2004),
sections 1.3.2, 3.3.1, and 10.3 inform independent evaluation data, ensemble
training, and the limits of diversity as evidence of accuracy. Version- and
surface-held-out testing is this proposal's application of those principles.

Vaidyanathan and Trahan, *Dynamic Reconfiguration: Architectures and Algorithms*,
chapter 11, informs the need to account for adaptation overhead. Its subject is
reconfigurable hardware; the analogy motivates end-to-end measurement and
establishes no software classifier performance claim.
