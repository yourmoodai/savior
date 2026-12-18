# Repository instructions

See [README.md](README.md) for setup and [the architecture decision](docs/adr/0001-local-span-replacement.md) for invariants.

- Keep detection and replacement in Rust; adapters only transport requests and results.
- Follow [ADR 16](docs/adr/0016-local-emotional-privacy.md) for the first-release
  emotional-privacy contract: mask each profane word with `@#$%!`, neutralize
  nonessential emotional commentary, preserve task meaning, and refuse ambiguous
  edits. Qualify cold-inclusive p99 < 50 ms through 20,000 input tokens on every
  advertised platform's declared hardware; require evidence before claiming
  implementation or qualification.
- Never automatically forward original input after a processing failure.
  ADR 24 permits one separately authorized plugin submission only after
  installed-host qualification; gateway failures never bypass filtering.
- Never log original prompts. Persistence is permitted only in the explicitly
  consented, private trace store described by ADR 4; metrics consent does not
  authorize it. Use synthetic fixtures in tests and profiles.
- Runtime inference must remain offline. Artifact downloads are allowed only during explicit setup or automatic first activation of an installed release.
- Preserve unmatched source text exactly. Reject ambiguous protected-span edits.
- Use `LOG_LEVEL` for logging; messages and error codes stay lowercase.
- Run `npm run build` and `npm run verify` before concluding implementation work.
- Model changes also require `npm run eval:local` and reference parity verification.
- Never add assistant attribution, signatures, or contributor footers.

## Completion and CI repair

- For maintainer work, prioritize time to actionable feedback in CI and locally.
  Act on review findings as soon as they are posted.
  Reproduce and fix them while independent tests run, then
  request review on the repaired revision. Treat CI timeouts and the ten-minute
  local review TTL as upper bounds. Required checks still gate the merge.
- Define observable acceptance gates before editing, including the execution
  environment when behavior depends on GitHub or an operating system.
- Reproduce failures before claiming their cause. Label untested explanations
  as hypotheses and add regression coverage for confirmed failures.
- Before pushing, validate every new commit message and run offline reviewer
  admission against the exact base and head. A generated manifest is not admission.
- Missing evidence, unsupported analysis, failed checks, and unfinished runs are
  unresolved work even when a command exits zero.
- After pushing, follow that revision's CI to completion. Retrieve failed-job
  logs, investigate, repair, and rerun affected checks without waiting for another
  user instruction. New revisions invalidate earlier completion claims.
- Keep repairs in the existing PR unless separation is technically necessary
  and its dependencies and activation path have been established.
- Report implemented, locally verified, CI verified, and activated separately.
  A commit, PR link, passing linter, or mocked API test is not end-to-end evidence.
- Stop only when acceptance gates pass, the user stops work, or progress requires
  genuinely missing authorization or information. Complete independent work first
  and identify the exact blocked action. Never bypass protections to satisfy a gate.
- Keep feedback loops focused: rerun checks affected by changes or new failures;
  do not repeatedly run unrelated passing suites as a substitute for diagnosis.

These rules apply the short feedback loops and characterization tests described
by Michael Feathers in *Working Effectively with Legacy Code*, chapters 2 and 13,
and the integration/system testing distinctions in Mauricio Aniche's *Effective
Software Testing*, sections 1.4 and chapter 9. For analyzer repairs, preserve
soundness while improving precision, following Nielson, Nielson, and Hankin's
*Principles of Program Analysis*. Tests and observed results establish completion;
instructions and literature alone do not guarantee correctness.

## Operator-requested local PR review

Use hosted code review by default, including for maintainer-authored PRs.
If it pauses, surface the reason and the available hosted retry. A hosted
review is verified when its verdict is published for the current base and
head and readiness accepts it.

When the operator explicitly requests local review for a specific
same-repository PR, run `profile-router npm run review:local -- <pr> <agent>`
from a clean checkout of the PR's exact `main` base. Use the requested
provider and authorized profile. The command checks the GitHub user's
Maintain or Admin permission and can publish the App verdict at any point in CI.
Forks use hosted review. Automated validation continues to run on its usual
triggers and requires the applicable checks to pass.

On a confirmed AGY quota limit, check AGY's `/usage` and the project-routed
Codex `/status`. Skip models in the exhausted pool. For the Codex fallback,
clear any AGY model override and run
`env -u SAVIOR_REVIEW_MODEL profile-router npm run review:local -- <pr> codex`
from the same checkout. Codex reports workspace credits separately from its
time-window limits. Use the actual PR review to verify access. Keep the
configured accounts and spending limits. If both providers report exhausted
allowances, pause inference and record their reported reset times when available.

The App signals the controller after publishing an approval for the current
base and head. The controller reuses validation for that revision. Address
findings on the PR before requesting another review.

Bound a review attempt to ten minutes of inference. When using an older
trusted base, apply the same wall-clock limit externally. A timeout, exhausted
turn budget or repeated context request without new evidence means incomplete.
Record elapsed time, coverage and the blocking reason before another attempt.
Change the evidence plan or use an authorized provider with a more efficient
transport. Polling alone must never restart inference.

## Evaluation language

- Use **measured policy alignment** for provider-policy evaluations.
- Separate replacement correctness, agreement with reference labels, and cross-model agreement in documentation, UI, reports, and result summaries.
- Model agreement never establishes provider approval, enforcement guarantees, reviewed labels, or judge calibration. Do not describe evaluation as certification.
- Keep provisional labels and unresolved judgments visible; report implementation checks separately from model-quality outcomes.
