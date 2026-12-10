# 23. Qualify learned recognition inside interception envelopes

Date: 2026-12-09

## Status

Proposed. This record owns learned field-role and novelty recognition, separately
from [ADR 21's surface catalog](0021-observe-evolving-harness-surfaces.md).
It selects no production classifier and establishes no implementation or support.
Accepting catalog discovery does not authorize learned selection; this proposal
requires its own acceptance and artifact qualification.

## Context

A harness can introduce unfamiliar fields inside a known submission route.
Hand-written field rules are precise for known layouts but need updates when
those layouts change. A classifier may recognize user input across layouts,
while also mistaking quotations, tool output, or malicious field names for
personal input. Novelty detection can reject unfamiliar patterns but can miss
novelty itself.

An interception envelope, defined by ADR 21, supplies a qualified pre-delivery
boundary with trustworthy provenance, safe reconstruction, and withholding.
Classification can assist field recognition there; it cannot supply missing
interception or prove authorship by confidence alone. The catalog remains useful
if no classifier meets the quality and resource requirements.

## Decision

Evaluate fast local traditional machine learning for field roles and novelty
inside qualified interception envelopes. Rust owns runtime classification;
adapters transport structural envelopes and provenance. Runtime inference stays
offline and follows [ADR 16's editing contract](0016-local-emotional-privacy.md).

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

An unfamiliar field layout inside an observed, qualified route may be processed
without a new hand-written field rule when it remains inside that route's
qualified interception envelope and its user authorship, selected fields, and
safe reconstruction can be validated. A new route requires separate interception
qualification; similarity to known fields grants no authority over it.
Qualification must explicitly cover layout generalization. Bind the decision
to the current submission and use the existing Rust editing contract; preserve
all unselected source text.

Structural parsing, trusted provenance checks, source binding, protected-span
validation, cancellation, and refusal remain deterministic. Classifier output
cannot authorize parsing unknown protocols, bypass managed policies, promote
an unqualified client, or infer that a route was intercepted. Uncertain or
conflicting provenance withholds delivery through the supported boundary.

### Evaluation and model lifecycle

Separate surface-recognition quality, edit correctness, and receiver-observed
delivery. Evaluate missed personal-input fields, false selection of unrelated
content, confidence calibration, novelty rejection, and abstention rates.
Separate training, development/calibration, and final qualification data. Choose
features, model combinations, thresholds, and operating points using development
data; freeze the resulting artifact and acceptance criteria before opening the
final qualification set. Hold out entire harness versions and surface families
in the final set to test unfamiliar interactions. Keep copies and derivatives
of one interaction in the same partition. Once final fixtures inform a revision,
they are development evidence for that revision; use an untouched final set for
its next independent generalization claim. Reviewed labels must include
mixed content, duplicate representations, malicious field labels, and ambiguous
authorship. Report unresolved labels explicitly.
Held-out version and family tests measure recognition generalization only;
their routes still need independent interception qualification before deployment.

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

- No processing failure permits original-text forwarding. Classifier confidence
  cannot override uncertain provenance, protected spans, or missing refusal.
- Unknown protocols, unobserved routes, and unqualified clients remain unsupported.
  Report coverage gaps separately from classifier misses on received interactions.
- Personal observations are transient by default. Retention follows
  [ADRs 4](0004-consented-local-traces.md) and
  [13](0013-require-consent-for-all-trace-history.md), including consent generations,
  expiry, and deletion. Trace and metrics consent grant no training or upload
  permission. Shared training and evaluation use synthetic fixtures admitted
  through ADR 21's independent-provenance and privacy-review boundary.
- Artifact acquisition belongs to explicit setup or automatic first activation
  of an installed release, never submission-time processing.
- Model agreement establishes neither authorship nor provider approval. Missing
  quality, performance, delivery, or artifact evidence blocks promotion.

## Consequences

Learned recognition may reduce dependence on hand-written rules within safe
boundaries. False selections can damage task fidelity; rejection can increase
refusals. Reviewed labels, held-out evaluations, model lineage, rollback, and
native-client evidence add costs beyond maintaining the catalog. Neither useful
generalization nor compliance with the latency target has been demonstrated.

### Open questions

Which envelopes expose sufficient provenance for generalization? Which features
separate unfamiliar personal-input fields from task material within ADR 16's
latency budget? What calibrated operating points achieve acceptable miss and
false-selection rates? Reviewed experiments must answer these before choosing
a production artifact; acceptance of this proposal alone cannot promote one.

### Sources and limits

Evans, *Domain-Driven Design*, chapter 2, “Communication and the Use of Language,”
p. 16, motivates resolving inconsistent domain terms. Distinguishing a route
from its field layouts is this proposal's application to processing authority.

Kuncheva, *Combining Pattern Classifiers: Methods and Algorithms* (2004),
section 1.3.2, p. 10, separates training, validation, and untouched testing;
section 1.4.4, pp. 23–24, shows how parameter selection on test results gives
optimistic comparisons. Sections 3.3.1 and 10.3 inform ensemble training and
the limits of diversity as evidence of accuracy. Grouped version- and
surface-held-out qualification is this proposal's application of those principles.

Vaidyanathan and Trahan, *Dynamic Reconfiguration: Architectures and Algorithms*,
chapter 11, informs the need to account for adaptation overhead. Its subject is
reconfigurable hardware; the analogy motivates end-to-end measurement and
establishes no software classifier performance claim.
