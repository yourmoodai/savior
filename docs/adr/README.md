# Architecture decisions

Architecture Decision Records (ADRs) explain the choices and constraints that
implementers must preserve. A proposed record is a review artifact. Merging its
document or implementation does not by itself prove acceptance, qualification,
release, or activation.

Follow a prompt through three decisions:

1. [Submission](0001-local-span-replacement.md) identifies the draft the host can intercept and who restores it on refusal.
2. [Edit authority](0016-local-emotional-privacy.md) defines which words may change, which bytes must survive, and when the local filter must finish.
3. [Qualification](0002-release-and-quality-evidence.md) defines the evidence required to ship that behavior in an identified client and artifact.

[ADR 4](0004-consented-local-traces.md) governs local inspection and consent.
The development reviewer has separate model and network permissions under ADR 6.

## Record ownership

| Record | Recorded status | Owns |
| --- | --- | --- |
| [1. Prompt boundary](0001-local-span-replacement.md) | Accepted | Rust transformation, protected text, adapters, refusal, and draft recovery. |
| [2. Release evidence](0002-release-and-quality-evidence.md) | Accepted for qualification | Artifact identity, native-client evidence, default promotion, and claim limits. |
| [3. Proxy adapter](0003-future-egress-enforcement.md) | Accepted for development | Explicit proxy rehearsal and evidence required for native routing and egress claims. |
| [4. Consented traces](0004-consented-local-traces.md) | Accepted for implementation | Retention consent, trace authority, inspection, and deletion. |
| [5. Platform signing](0005-sign-binaries-before-release.md) | Accepted for implementation | Publisher trust, final-byte identity, native acceptance, and promotion. |
| [6. Review routing](0006-qualify-review-model-routing.md) | Accepted; activation gated | Development-review roles, model qualification, spending boundaries, and waivers. |
| [7. Development prereleases](0007-development-prereleases.md) | Accepted | Isolated exception to ADR 5's platform-signing prerequisite. |
| [8. Deterministic reports](0008-render-qualified-review-results.md) | Proposed; implementation merged | Reporting alternative to ADR 6's prose reconciliation dependency. |
| [9. Per-call reservations](0009-reserve-review-calls.md) | Proposed; implementation merged | Spending-admission alternative to ADR 6's whole-plan projection. |
| [10. Frozen review evidence](0010-freeze-review-evidence-before-inference.md) | Proposed; implementation merged | Immutable source evidence, coverage, capacity, and planning admission. |
| [11. Runtime uncertainty](0011-disclose-runtime-review-uncertainty.md) | Proposed; implementation merged | Disclosure alternative to ADR 10's blanket dispatch abstention. |
| [12. Approval before builds](0012-approve-before-building.md) | Accepted for implementation | Revision-bound source approval, downstream validation, and readiness. |
| [13. Trace history](0013-require-consent-for-all-trace-history.md) | Accepted | Consent for retaining outcomes, including records without prompt text. |
| [14. Native addon handoff](0014-bind-native-addons-to-reviewed-source.md) | Proposed | Source review, native qualification, packaging, and loader provenance. |
| [15. Moodring pilot](0015-distribute-the-moodring-pilot.md) | Deferred | Pilot distribution, installed native rehearsal, and independent tester evidence. |
| [16. Emotional privacy](0016-local-emotional-privacy.md) | Accepted release contract; implementation and qualification required | Individual-word masking, contextual neutralization, and cold-inclusive p99 < 50 ms through 20,000 input tokens. |
| [17. PR authorization](0017-authorize-costly-pr-validation.md) | Accepted for implementation; activation gated | Conditional human approval, required bot assessment, and trusted readiness. |
| [18. Installation channels](0018-separate-installation-channels.md) | Accepted for release design | Shared prompt-core prerequisite, Claude plugin setup, and standalone installer handoff. |
| [19. Review attempt limits](0019-bound-review-attempts.md) | Proposed | Whole-change review, inference deadlines, and explicit PR spending approvals. |
| [20. Interview answers](0020-intercept-interview-answers.md) | Proposed | User-authored dialog results, safe withholding, and interview delivery evidence. |
| [21. Surface catalog](0021-observe-evolving-harness-surfaces.md) | Proposed | Cross-harness discovery, consent-governed observation, and catalog lineage. |
| [22. Qualification reuse](0022-reuse-routing-qualification.md) | Proposed | Routing evidence identity, reuse, invalidation, and revision-bound assessment. |
| [23. Learned recognition](0023-qualify-learned-surface-recognition.md) | Proposed | Field-role classification, novelty rejection, generalization, and model promotion. |
| [24. Send original once](0024-authorize-one-unfiltered-submission.md) | Accepted for implementation; activation gated | Explicit plugin consent, one submission, and gateway refusal diagnostics. |
| [25. Local filter staging](0025-stage-local-filters.md) | Proposed | Experimental detector boundary and refusal. |

Numbers are stable identifiers; gaps are not permission to renumber records.
Unmerged proposals do not change accepted boundaries or establish activation.

## Relationships and lifecycle

- ADR 4 supersedes only ADR 1's original blanket persistence prohibition.
  ADR 13 requires consent for retaining text-free outcome history as well.
  ADR 7 changes only the development-prerelease signing prerequisite in ADR 5.
- ADRs 8 and 9 propose separate changes to ADR 6. ADR 11 proposes a narrow change
  to ADR 10. Keep these decisions independently reviewable; they have different
  evidence and acceptance conditions.
- ADR 16 defines emotional-privacy edits and quality of service alongside ADR 1.
  It preserves ADR 4's consent boundary and admits no generative model. Its
  accepted requirements do not establish runtime support or release readiness.
- Implementation-merge references in a Proposed record establish where code
  landed. They do not upgrade that record's status or prove live qualification.
  Historical reasoning remains available even when a later record changes policy.
- ADR 20 proposes extending ADRs 1 and 3 to verified interview answers. ADR 21
  separately proposes surface discovery; ADR 23 proposes learned recognition
  within qualified envelopes. Each retains ADR 2's exact-client qualification,
  ADR 16's editing contract, and ADRs 4 and 13's consent boundaries. None
  establishes additional coverage.

- ADR 19 owns review attempt limits and spending exceptions. ADR 22 independently
  proposes qualification reuse and identifies its relationship to ADRs 6, 8, 10,
  and 17. New revisions still require revision-bound assessment and readiness.

## Procedures and evidence

Keep enduring boundaries in ADRs. Commands, version matrices, schemas, and
measured results belong to the guides that maintain them:

- [Release preparation](../releases.md) owns native matrices, signing operations,
  compatibility assessment, and recovery; [development prereleases](../development-releases.md)
  owns that distribution procedure.
- [Inspection](../inspection.md) owns viewing and retention commands.
- [Benchmarking](../benchmarking.md) owns measurement procedures;
  [evaluation](../evaluation.md) owns observed results and their limitations.
- The [reviewer guide](https://github.com/yourmoodai/savior/blob/main/tools/adversarial_reviewer/README.md) owns reviewer
  operation; [research reports](../research/README.md) retain experiment evidence.
