# 19. Bound the cost and duration of a review attempt

Date: 2026-12-08

## Status

Proposed. This changes the fixed $2 PR ceiling in [ADR 6](0006-qualify-review-model-routing.md).
[ADR 9](0009-reserve-review-calls.md) governs per-call reservations and
[ADR 17](0017-authorize-costly-pr-validation.md) governs merge authorization.
Reusable routing qualification is a separate proposal in
[ADR 22](0022-reuse-routing-qualification.md). Neither proposal changes accepted
policy while pending.
[ADR 10](0010-freeze-review-evidence-before-inference.md) owns immutable source
and request admission. Adaptive local planning below retains those gates for
each dispatch; it does not authorize executing an unfrozen request.

## Context

A review attempt starts with an exact base and head. Its product is a verdict
that accounts for every changed file and every outstanding finding. On PR 78,
the first 18 of 20 files took 50 minutes to assess. The local reviewer sent 67
user turns in 13 sessions. Of these, 54 acknowledged evidence fragments. Each
request for another file replayed the full 129 KiB diff. Per-call timeouts
allowed each new session to restart the clock.

Fixed groups simplify scheduling but can separate code from its tests. Giving
the reviewer the whole diff lets it trace those relationships. A reviewer may
still need smaller groups or additional source. The harness can verify coverage
and bound that work independently of the model's judgment.

## Decision

Give the local reviewer the complete diff first. It may review all files in
one assessment or partition the paths into groups. When numbered file copies
would exceed the 512 KiB request limit, the first request carries the diff and
index for planning only. Each group then gets its own diff and numbered source
and may request other files from either revision. The harness checks the entire
partition and its minimum transport cost before dispatching the first group.

The trusted harness freezes the initial request against the exact base and
head, including its diff, any index or supplied source, and request digest.
Admit its capacity and applicable spending quote before inference. A planning-only
response supplies proposed partitions, not reviewed coverage or an approval.

Before an assessment dispatch, validate the proposed partition, construct its
complete source evidence and request messages from regular Git blobs, and freeze
a digest-bound plan under ADR 10. Additional-context requests or subdivision
produce a new plan version and applicable quote before the next invocation;
an earlier quote cannot authorize changed request contents. Recheck capacity,
verification headroom, coverage ownership, and spending admission. Infeasible
expansion stops as incomplete. Retain prior plans, results, and unresolved
findings; replanning never resets the attempt clock, turn count, or allowance.

Allow ten minutes for inference across a PR review attempt. The local limit
also counts every submitted turn, including multipart acknowledgments, against
a total of 32. Each assessment may request additional context twice. Hosted
qualification and assessment share one ten-minute execution window. These are
operating limits. Exceeding one produces an incomplete review.

Keep $2 as the default PR allowance. A human maintainer can explicitly approve
a higher absolute total for a single dispatch on the exact base and head.
The ledger includes lifetime PR charges and outstanding reservations when it
computes the remaining balance. The $5 daily allowance and cumulative $11 pilot
bound what the repository can spend. The approval records who authorized the
cap and the run to which it applies. A fresh dispatch requires fresh approval.

The attempt limit applies whether qualification is performed during the attempt
or reused under a separately accepted policy. It grants no qualification reuse
or exemption from evidence and spending admission.

## Invariants & Abstention

- A plan must assign every path exactly once. Each prior finding still needs a
  disposition and each new finding an exact source line. Planning, partial
  coverage and late results cannot authorize a merge.
- Every local provider invocation uses the time left on the same clock.
  Dispatch counts the turns needed for the whole request before starting it.
  A repeated context request that supplies nothing new stops the assessment.
- When time or turns run out, report incomplete and stop. Before another
  attempt, identify what will reduce the work or supply the missing evidence.
- A spending approval authorizes only the stated cap, for the named PR and
  revisions. A different head, base, actor or run attempt cannot inherit it.
  An exhausted shared allowance still blocks the call.

## Consequences

A large review may stop before reaching a verdict. A timed-out hosted call can
leave a live reservation until settlement. The budget comment therefore shows
each allowance, whether it covers the next call and which action can help.
Text labels carry the status in both light and dark GitHub themes. The
*Interaction of Color Handouts and Exercises*, “Interaction of value,” p. 11,
illustrates how colors with different hues can have similar values in grayscale.

The PR 78 observation establishes a failure mode. To compare batching policies,
replay the same revisions and report duration, turns, incomplete attempts and
verified findings by PR size. Include reviews that timed out. Choosing only
fast, completed runs would bias the sample, as described by Bruce, Bruce and
Gedeck in *AI-Assisted Statistics for Data Scientists*, 3rd ed., ch. 2,
“Selection Bias,” pp. 62–63.

Nygard, *Release It!*, chapter 5, “Fail Fast,” pp. 106–108, motivates checking
known prerequisites before consuming resources. Revalidating each adaptive
request before dispatch is this proposal's application; that principle alone
establishes neither source completeness nor review quality.
