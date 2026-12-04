# First release readiness

Savior's first release targets emotional privacy in supported Claude Code
prompt-box submissions. Its default must mask each detected profane word with
`@#$%!` and neutralize nonessential emotional commentary while preserving facts,
instructions, urgency, criticism, and task-relevant emotion. Qualification covers
macOS ARM64, Windows x64, and Linux x64/ARM64 on declared reference hardware.
Network interception remains proposed. This guide separates requirements,
repository controls, and evidence about the installed product.

## Current evidence

The December 3, 2026 audit inspected remote `main` at
`7c2d6173e5a04d632e76f56fee92ac72a396d8a5`. Its 100-run sample covered
04:11–18:43 UTC, approximately 14.5 hours; it is not a long-term reliability
baseline. All 25 automatic PR-validation runs in that sample failed at startup.
Main had one required approval and no required status checks.

A completed documentation PR took 43m10s through qualification. Its Windows
build took 37m02s and Linux ARM64 took 20m34s. Rust, detector, and Node archive
caches restored successfully. These observations justify impact selection and
stage measurements; they do not establish that cache misses caused the delay
or predict a percentage improvement.

The source build establishes span-replacement interfaces, not individual-word
selection or contextual emotional neutralization. Those operations and the
cold-inclusive **p99 < 50 ms** gate through **20,000 input tokens** remain
unimplemented or unqualified. Existing detector timings cannot qualify them.
[ADR 14](adr/0014-bind-native-addons-to-reviewed-source.md) also requires a
reviewed loader handoff and native rehearsals; a policy document or mocked API
result cannot supply that evidence.
No official release or final signed public-download qualification was present
in the audited release inventory. Missing GitHub credentials do not prove that
publisher accounts or certificates do not exist elsewhere.

## Repository controls

[ADR 17](adr/0017-authorize-costly-pr-validation.md) owns the conditional review
policy. Deploy its workflows to `main`, then exercise maintainer-authored and
outside-contributor PRs on GitHub. Include an actual fork, approval dismissal,
changed heads/bases, permission changes, bot unavailability, and explicit retry.
Mocks establish implementation behavior, not that GitHub's event, token, review,
or required-status configuration works.

Only after those cases pass, preview `configure_github.py --enforce-after-merge`
and inspect its emitted changes before applying. Require `pr readiness` from
the expected integration, native minimum one approval, stale-review dismissal,
and read-only token defaults. Preserve immutable tags and separately protected
publication and marketplace promotion. Never substitute a global two-review
requirement for conditional authorization.

## Product acceptance

Qualify an exact candidate revision and retain the artifact IDs, final hashes,
signer evidence, client catalog, test run/attempt, and observed outcomes together.
Signing changes bytes; final signed artifacts require fresh checks. A development
candidate cannot inherit production trust or a different revision's qualification.

Required evidence includes fresh installation on every advertised target,
automatic first activation, offline operation after setup, tamper rejection,
missing-model refusal, protected-span abstention, cancellation and exact retry,
upgrade, rollback, uninstall, and separate trace-consent behavior. Observe the
actual supported host and receiver; handler mocks do not establish delivery or
draft retention. Follow [release preparation](releases.md) for signing canaries,
public-download checks, immutable publication, and separate promotion.

Qualify masking and neutralization separately using reviewed synthetic examples,
including criticism, urgency, task-relevant emotion, dialects, quotations,
protected content, and ambiguous cases. Preserve unmatched bytes exactly and
require visible refusal where the edit cannot preserve task meaning. Do not
promote a candidate that implements only the symbol marker.

The complete local filter must achieve **p99 < 50 ms**, including cold runtime
and model initialization. Evaluate up to **20,000 input tokens** using a pinned
tokenizer and full coverage without truncation or bypass. On every advertised
platform, publish declared hardware and separate cold/warm and size-class results,
including ceiling-sized input, queueing, contention, failures, and refusals.
Fast refusals do not qualify eligible valid inputs. Initial artifact downloads
are setup; initialized model state is not a prerequisite for the cold cohort.
[ADR 16](adr/0016-local-emotional-privacy.md#quality-of-service) owns the exact
measurement contract. No current evidence establishes that gate.

Anonymity and resistance to emotional inference need separate evaluations.
Do not infer either from exact replacement or model agreement.

## Measurements and inventory

Native job summaries report cache restoration, dependency installation,
compilation, linting, tests, evaluation, browser checks, and packaging separately.
Compare matched runner/toolchain inputs before and after changes. Track first
feedback, approval wait, queueing, critical path, cancelled work, flakes, artifact
retention, and model usage separately. Standard hosted runners are free for
public repositories; runner seconds are not an observed invoice saving.

Inspect configuration without requesting secret values or changing GitHub:

```sh
python3 scripts/release/readiness.py
python3 -m unittest discover -s scripts/release -p test_readiness.py
python3 -m pdb scripts/release/readiness.py
python3 -X tracemalloc scripts/release/readiness.py
```

The report deliberately exits nonzero: configuration presence alone cannot
declare release readiness. Missing or unreadable inventory remains visible.
Signed and installed acceptance evidence requires the release workflows and
native hosts, not an override flag on this inventory command.

## Design references

Michael T. Nygard, *Release It!*, second edition, chapters 5, 10, and 13,
motivates bounded work, failure isolation, treating build services as production,
and separating deployment preparation from activation. William E. Lewis,
*Software Testing and Continuous Quality Improvement*, third edition, chapters
14, 21, and 28, motivates explicit exit criteria and distinct verification,
system validation, and acceptance evidence. The application to this pipeline
is a design inference, not a claim that either book prescribes GitHub workflows.

[uv's CI](https://github.com/astral-sh/uv/blob/9cb8001d817c5f2116f656739774cac1b0eb715f/.github/workflows/ci.yml)
provides an example of selective work; [ripgrep's release workflow](https://github.com/BurntSushi/ripgrep/blob/3e85c6c148fdce38a99ceeb9d2780dc7b03b4a4f/.github/workflows/release.yml)
separates release packaging from PR checks. Adopt those boundaries without
copying their complete matrices or weakening Savior's immutable-release policy.
GitHub documents [event trust boundaries](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)
and [enforced cache access](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching).
