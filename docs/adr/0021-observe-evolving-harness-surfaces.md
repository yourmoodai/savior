# 21. Catalog evolving harness surfaces

Date: 2026-12-09

## Status

Proposed. This record owns discovery and cataloging of input surfaces
across Claude, OpenAI, and AGY harnesses. It extends the scope of observation
beyond ADR 2's rolling Claude qualification without replacing its reviewed
compatibility catalog or exact-client evidence requirements. It selects no
model, implements no observer, and establishes no additional client support.
[ADR 23](0023-qualify-learned-surface-recognition.md) independently proposes
learned recognition. The catalog does not depend on accepting that proposal.

## Context

A surface is a route through which user-authored content enters a harness and
can reach a model. A field layout is the arrangement of fields within a route;
an unfamiliar layout does not by itself identify a new route or grant support.
Initial catalog families are Claude Code, OpenAI's Codex,
and Antigravity (AGY); each client and transport needs its own evidence.
Composer input, interview answers, permission feedback, and
queued messages can have different origins and delivery paths even when they
appear in one conversation. The harness is the client coordinating those
interactions; a provider API name alone does not identify its behavior.

[ADR 1](0001-local-span-replacement.md) defines a qualified submission boundary.
[ADR 2](0002-release-and-quality-evidence.md) discovers Claude releases and
qualifies exact versions. [ADR 3](0003-future-egress-enforcement.md) separates
gateway delivery from native enforcement. None owns a shared inventory of
interaction surfaces or discovery of unfamiliar fields within an evolving
harness. The interview gap in
[ADR 20](0020-intercept-interview-answers.md) shows why release discovery alone
does not establish surface coverage.

A manually enumerated event list is precise for known routes but cannot reveal
an interaction never exercised. Controlled exploration and public interface
inspection can expose additional routes without retaining personal histories.
Broad transcript collection would aid investigation while conflicting with
Savior's consent boundary. Learned recognition offers another approach to
unfamiliar fields, but its accuracy and authority are a separate decision.

## Decision

Maintain a shared surface catalog based on public interfaces, synthetic
exploration, and consent-governed local observation. The catalog records what
was observed and what was qualified; it grants no processing authority.
Rust owns runtime observation and text-processing semantics. Host and gateway
adapters supply structural envelopes and provenance.

An **interception envelope** is a qualified boundary that receives content
before model delivery, exposes trustworthy structural provenance, permits
validated reconstruction, and can withhold delivery. Cataloging a route does
not create such a boundary or make it safely editable.

```mermaid
flowchart LR
    releases["Upstream discovery"] --> catalog["Public surface catalog"]
    probes["Synthetic exploration"] --> catalog
    runtime["Local observation"] --> inspection["Private inspection"]
    inspection --> reproduction["Independent public and synthetic investigation"]
    reproduction --> catalog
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
Only public interface facts and independently constructed synthetic fixtures
enter the repository catalog. A private observation may suggest which public
interface or synthetic interaction to investigate; it is not a publication input.
Renaming values, removing direct identifiers, or transforming a personal example
does not make it synthetic. Build shared fixtures from public interface facts
and invented content, without copying personal text, custom identifiers,
identifying relationships, or session fingerprints. Record a privacy review
and the public or synthetic provenance of each admitted example. If that
provenance cannot be established without personal material, withhold the example.
Trace consent grants no exception. Discovery never changes advertised support
automatically.

Preserve long-term catalog lineage as release windows advance. ADR 2's rolling
window governs current release claims; it does not erase what older harnesses
did. Changed interfaces or observations trigger targeted exploration, including
new interaction families, rather than merely replaying the known composer path.

## Invariants & Abstention

- Runtime inference stays offline. Artifact acquisition follows explicit setup
  or automatic first activation of an installed release.
- No processing failure permits original-text forwarding. An observed field
  cannot override uncertain provenance, ambiguous edits, or missing refusal.
- Unobserved routes and unknown transport formats remain coverage gaps. Report
  them separately from recognition failures on received interactions.
- Personal observations remain ephemeral by default. All retained events follow
  [ADRs 4](0004-consented-local-traces.md) and
  [13](0013-require-consent-for-all-trace-history.md), including consent generations,
  expiry, and deletion. Trace or metrics consent grants no training or upload
  permission. Use synthetic fixtures for shared training and evaluation.
- Catalog discovery establishes neither support nor provider
  approval. Missing quality, performance, or delivery evidence blocks promotion.

## Consequences

The catalog makes unexplored and unsupported surfaces visible across harness
generations without requiring a classifier. Observation still requires adapters
with access to the relevant traffic. Maintaining synthetic exploration,
historical evidence, and compatibility lineage adds operational cost beyond
discovering release numbers. A catalog can remain incomplete even when every
listed entry is accurate; unexplored interaction families must stay visible.

### Open questions

Which client boundaries expose trustworthy provenance and safe withholding?
Which interaction families remain unexercised? These require actual-client
exploration before support claims. Learned recognition and its unresolved
quality prerequisites belong to [ADR 23](0023-qualify-learned-surface-recognition.md).

### Sources and limits

O'Mahony and Nonnenmacher, *Building AI Agent Platforms*, supplied early-release
edition, chapters 1–2: “Operations and Monitoring,” “Rapidly evolving ecosystem,”
and “Avoiding Technology Lock-in” inform lifecycle observation and modular
boundaries. Its discussion of recording complete histories is not adopted;
Savior's consent constraints remain authoritative.

Bowman et al., *The Architecture of Privacy*, chapter 13, “Anonymization Under
Siege,” pp. 166–167, explains how combinations of remaining attributes can
permit re-identification. Requiring independent public or synthetic provenance
is this proposal's catalog-admission rule, not a claim that removing identifiers
or labeling an example synthetic proves privacy.
