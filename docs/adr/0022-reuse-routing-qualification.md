# 22. Reuse routing qualification within an explicit evidence boundary

Date: 2026-12-09

## Status

Proposed. This record owns qualification reuse for the development reviewer,
separately from [ADR 19's attempt limits](0019-bound-review-attempts.md).
It proposes narrowing [ADR 17's](0017-authorize-costly-pr-validation.md)
new-revision invalidation to revision-bound review evidence. It refines
[ADR 6's](0006-qualify-review-model-routing.md) routing qualification and the
invalidation boundaries in [ADRs 8](0008-render-qualified-review-results.md)
and [10](0010-freeze-review-evidence-before-inference.md). Those records retain
their own statuses; this proposal establishes no acceptance or live qualification.

## Context

Routing qualification tests whether a specific model and assessment pipeline can
perform the review roles on trusted synthetic fixtures. PR assessment judges a
particular change. Publication validation determines whether that assessment
can authorize a verdict for the current revision. These are different evidence
products, even when one workflow runs all three.

Repeating synthetic qualification for each PR or after a fixed 24-hour interval
spends allowance without necessarily testing a changed behavior. Reusing any
historical pass, however, can hide a changed prompt, verifier, analyzer, or
provider target. Spending quotes expire after 24 hours. A routing pass can
remain reusable across quotes when the assessment behavior matches.
The proposed compatibility checks address provider changes that a matching
local key alone cannot detect.

Whole-pipeline invalidation is conservative and simple. Pure model-identity reuse
is cheaper but ignores the harness that supplies evidence and judges findings.
Separate evidence identities allow reuse while keeping changed behavior subject
to its own validation.

## Decision

The trusted reviewer owns reusable routing-qualification records. Bind each pass
to exact invocation targets, API framing, role routing, assessment and verification
implementations, prompts, fixture identities, and grading criteria. Include
source-analysis and evidence-packing behavior that can change the assessed input.
Retain the qualification results and their provenance with that identity.

For a provider that attests an immutable backend revision, bind and verify that
revision before reuse. Otherwise the trusted reviewer must run a bounded
synthetic compatibility probe for the current dispatch before reusing a pass.
The qualification configuration owns the reviewed probe fixtures, pass criteria,
and resource limit. Missing probe configuration, a failed or incomplete probe,
or a detected backend change blocks reuse and requires investigation and fresh
qualification. A passing probe detects only the changes it exercises; it cannot
prove that all behavior is unchanged.

Do not expire a matching pass solely because 24 hours elapsed or a PR changed.
Changes to the bound behavior invalidate it. A spending-policy or reporting-file
change alone does not invalidate routing qualification when it leaves assessment
inputs and judgments unchanged. A reporting change that alters assessment,
verification, or approval semantics requires fresh applicable evidence. ADR 8's
removal of synthesis approval authority therefore still requires validation of
the changed publication path; this proposal does not retroactively qualify it.

Automatic PR runs quote their own frozen diff plan and any required compatibility
probe, with their costs identified separately. If a matching routing pass or
required compatibility evidence is unavailable, pause for the authorized local
review path or separately requested routing qualification (`qualify_routing`).
Qualification itself must have explicit spending admission under the existing
limits. Do not silently add it to an ordinary PR quote.

Every new base or head invalidates that PR's assessment, approval, readiness, and
dependent validation evidence. A reusable routing pass authorizes none of those
on its own. Publication still checks the exact current revision and all applicable
gates under ADR 17. Analyzer changes require fresh source-evidence qualification
under ADR 10 as well as a new routing pass when they change assessment inputs.

## Invariants & Abstention

- Missing, mismatched, incomplete, or revoked qualification evidence blocks its
  reuse. Identity agreement is necessary, not proof that a provider's behavior
  has remained unchanged. Required compatibility evidence must bind the current
  dispatch; observed incompatibility or failed qualification withdraws the
  affected pass pending investigation and requalification. Probe calls require
  the same explicit quote and spending admission as other paid calls.
- New revisions always require fresh revision-bound review. No routing pass,
  synthetic fixture result, or publication test substitutes for that assessment.
- Pricing freshness, account access, spending reservations, and execution limits
  remain independent admission gates. Qualification reuse grants no spending.
- Preserve ADR 8's complete deterministic reports and ADR 10's immutable source
  evidence. No changed approval semantics or analyzer behavior inherits a pass
  merely because its model target is unchanged.
- Deployment and live qualification remain separately evidenced. This proposal
  neither activates the reviewer nor weakens offline application inference.

## Consequences

Unchanged routing can serve multiple PRs without repeating full qualification.
Providers without an attested immutable backend revision still incur the cost
of a synthetic compatibility probe on every dispatch that reuses a pass.
The system must maintain separate identities for routing, revision assessment,
and publication validation, and retain enough evidence to reject stale reuse.
Behavioral changes behind a stable provider identifier remain a risk; removing
a clock-based expiry makes compatibility monitoring and pass withdrawal important.
No cost saving or unchanged review quality is established until measured.

### Sources and limits

Huyen, *AI Engineering*, chapter 10, “Drift detection,” pp. 471–472, explains
that remote-model changes can affect behavior without changing the API.
Requiring backend identity or dispatch-bound compatibility evidence is this
proposal's response. The source establishes neither probe completeness nor an
appropriate time-to-live for qualification.
