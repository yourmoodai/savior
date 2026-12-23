# Contributing to savior

Bug reports, design proposals, documentation corrections, tests, and code are
welcome. Submit small documentation corrections and narrow bug fixes directly.
Start features and architectural changes with an issue so contributors and
maintainers agree on the problem and acceptance criteria before implementation.

## Issue acceptance

Search [open and closed issues](https://github.com/yourmoodai/savior/issues?q=is%3Aissue)
before opening a proposal. Describe the problem, proposed behavior, a small
example, and effects on privacy, latency, compatibility, or model quality.

Community implementation starts when the maintainer applies `status: accepted`
or explicitly says the issue is ready for implementation. Acknowledgment,
questions, and ongoing design discussion are not acceptance. Issues labeled
`good first issue` or `help wanted` are accepted unless a maintainer says
otherwise. Accepted contribution issues should name observable acceptance
criteria, affected boundaries, and what is outside the change.

Changes authored by a human with Maintain or Admin permission are exempt from
issue acceptance because the maintainer supplies the prioritization directly.
The same technical and verification standards apply. An early community PR
may be closed and redirected to an issue; it can be reopened after acceptance.

## Maintainer commitments

The maintainer will acknowledge issues and initially review eligible PRs within
seven calendar days. Responses will state whether a proposal is accepted,
needs information or design discussion, duplicates existing work, or falls
outside the project's direction. Declined proposals receive a reason, and
blocked reviews receive a status update. Feedback stays specific and respectful.

Acknowledgment does not guarantee acceptance or merging. If seven days pass
without a response, one follow-up on the issue or PR is welcome.

## Design constraints

Savior's product goal is emotional privacy. The first-release contract requires
individual profane-word masking with `@#$%!`, contextual neutralization of
nonessential emotional commentary, and preservation of facts, urgency, criticism,
instructions, and task-relevant emotion. Ambiguous edits refuse. See
[the privacy guide](docs/privacy.md) for examples and claim boundaries.

Keep detection and replacement in Rust, preserve unmatched text, and stop a
submission on processing failure. [ADR 24](docs/adr/0024-authorize-one-unfiltered-submission.md)
permits one separately authorized plugin submission after installed-host
qualification; it does not permit automatic fallback. Inference stays offline; installed releases
may download verified artifacts on first activation. Never log original prompts.
Full-text retention requires ADR 4's separate consent. The complete local filter
must qualify at p99 < 50 ms including cold runtime/model initialization through
20,000 input tokens on each advertised platform's declared hardware. Pin the
evaluation tokenizer and process the full input. See
[ADR 16](docs/adr/0016-local-emotional-privacy.md) for measurement requirements;
the existing build does not establish that gate.

Keep replacement correctness, reference-label agreement, and model agreement
distinct. Report policy evaluations as **measured policy alignment**. Missing
evidence cannot promote a model or backend. Consult the records below before
changing a boundary; discuss models, interfaces, agents, dependencies, licensing,
and releases in the accepted issue.

## Architecture records

Architecture Decision Records (ADRs) explain why a boundary exists and when the
system must refuse to act. The [decision index](docs/adr/README.md) lists every
record's owner, status, and relationships. Start with ADR 1 for prompt processing,
ADR 4 for inspection, and ADRs 2 and 5 for distribution. ADR 6 concerns the separate
development reviewer. ADR 16 owns practical replacement behavior; ADR 17 owns
contribution review and authorization of costly checks.
ADR 3 records the explicit proxy rehearsal. The [network guide](docs/network.md#implementation-status)
tracks native routing and qualification.

ADRs describe enduring boundaries, not implementation logs. Keep their language
visual and audience-first; put commands, thresholds, and mechanical procedure
in the relevant benchmark, release, or tool guide.

`.github/CODEOWNERS` assigns ownership, including `docs/adr/**`. The trusted
readiness gate requires applicable maintainer ownership approval for outside
contributors. Maintainer-authored PRs require bot approval without another human
review. A global codeowner requirement would block that path.

On Dependabot PRs, the bot posts a comment when hosted review needs human
approval. Review the current commit under **Files changed → Review changes →
Approve**. Maintainer approvals covering the applicable paths authorize hosted
validation. The bot updates the comment when it sees approval. Follow **Checks**
for the validation result. A new commit needs fresh approval. Maintainers can
refresh the comment on any Dependabot PR with
`gh workflow run pr-controller.yml --ref main -f notice_pr=<number>`.

## Lightweight checks

Documentation and CI-policy contributors can start with Node.js and Python,
without native compilation, model weights, cloud credentials, or local reviewer
setup:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run test:contributor
```

Runtime changes still require the full development checks below. The lightweight
suite verifies repository controls; it does not qualify runtime behavior.

## Development

Work on a focused branch in your fork. Source development requires Rust, a
C/C++ toolchain, and Node.js 22.18 or newer. Build the Rust library and typed
Node bindings before exercising the adapter.

```sh
npm ci
npm run build
npm run model:fetch
export SAVIOR_MODEL_DIR="$PWD/.cache/models/mudes-en-base"
node bridge/cli.mjs doctor
npm run check:claude
claude --plugin-dir "$PWD"
npm run verify
```

Model changes additionally require `npm run eval:local` and reference parity.
[Evaluation](docs/evaluation.md) explains the claim boundary;
[benchmarking](docs/benchmarking.md) owns the detailed quality and performance
procedure. Shared CI hardware does not qualify latency. An installed-host test
is separate from adapter unit tests; state explicitly when it cannot run.
The client catalog enumerates exact supported Claude versions. Changing a version
or API entry requires renewed qualification; follow
[client compatibility](docs/releases.md#client-compatibility). The check uses the
configured client in the current directory and does not change its profile.

The [homepage guide](https://github.com/yourmoodai/savior/blob/main/site/README.md) covers the independent HTML/CSS build,
browser checks, and GitHub Pages setup.

Add focused tests for changed behavior. Update documentation for changed
interfaces and contributor workflows. Test and profiling data must be synthetic
or explicitly licensed for that purpose.

## Library and CLI contract

Generated TypeScript declarations are in `native/index.d.ts` after building.
Rust offsets use UTF-8 bytes; JavaScript offsets use UTF-16 units.
`detect` applies configured protection and threshold rules, while
`applyReplacements` validates and normalizes supplied spans. A detector allows
one queued or running inference; concurrent calls fail with `busy`.

The CLI and Node bridge receive versioned JSON on stdin. Version-1 requests
cover basic rewriting: success returns `version`, `status`, `text`, and
`replacement_count`; errors return a content-free `code` and exit nonzero.
Do not pass private prompts in process arguments.

The Node bridge also supports version 2 assessment and version 3 traced
rewriting. These can report a processing failure in the response without a
nonzero exit; callers must check both exit status and response status.
The native `watch` command streams text with diagnostics on stderr.
See [inspection](docs/inspection.md).

## Commit messages and hooks

Use lowercase Conventional Commit subjects, optionally preceded by a ticket
such as `[PROJ-123]`. Subjects must fit within 50 characters and have no trailing
period. Wrap bodies at 72 characters. Dependency update subjects and PR
titles starting with `chore: bump `, `chore(deps): bump `, or
`chore(deps-dev): bump ` may exceed 50 characters and preserve upstream
casing. Body lines in those commits may exceed 72 characters when they
contain an HTTP(S) URL or a full Git commit SHA. Do not add generated attribution,
co-author footers, or tool signatures.

The [organization commit checker](https://github.com/yourmoodai/.github/tree/2a1c0b793c4256c3b436b344f70f4863d781e399/actions/check-commits) runs in CI and is
available through `.githooks/commit-msg`. Install uv and make sure Git can find
`uvx` on its PATH. The first run downloads the checker at its pinned revision.
Before configuring hooks, inspect the existing path:

```sh
git config --get core.hooksPath
```

If no path is configured, activate the repository hooks with
`git config core.hooksPath .githooks`. If a developer profile already manages
hooks, preserve its signing, routing, and push checks. Use the checker directly
or integrate it through that profile's supported hook mechanism; do not replace
the configured path merely to install these hooks.

Existing published bootstrap commits predate commit-format enforcement. New
commits and PR titles are checked without rewriting that history.

## Pull requests

Link the accepted issue when required. Describe the resulting behavior,
affected modules and adapters, verification, limitations, and manual steps.
Use a conventional lowercase PR title. Keep review updates in new commits;
do not rewrite shared history. Green CI is required but does not replace
maintainer review or the model-promotion gates.

Inexpensive PR checks run first. For outside authors, a current-head maintainer
approval unlocks costly CI and required bot review. Both approvals and passing
checks are required to merge. Human Maintain/Admin authors authorize that phase
automatically and need bot approval plus passing checks. Write permission alone
does not qualify. New commits require fresh approval and qualification.

GitHub may separately require approval to run a first-time fork workflow. That
platform control does not count as code review. A maintainer can retry a blocked
revision through `pr controller` with its PR number; contributors do not need a
command, cloud account, or installed local review agent. Missing bot evidence
stays blocked even when the workflow itself finishes successfully.

Report security vulnerabilities through
[private vulnerability reporting](https://github.com/yourmoodai/savior/security/advisories/new).
Use synthetic reproductions in public issues and omit private prompts and traces.

## Licensing

Submit only material you have the right to contribute. Synthetic fixtures use
`CC0-1.0` where declared.

Savior is licensed under the **GNU Affero General Public License v3.0 or later**
([`AGPL-3.0-or-later`](LICENSE)). Copies and forks must retain
[`LICENSE`](LICENSE) and [`NOTICE`](NOTICE), credit Adam Williams and
`yourmood.ai` with `https://github.com/yourmoodai/savior`, use a distinct
plugin `name` and `displayName` when distributed, and publish complete
Corresponding Source under `AGPL-3.0-or-later`.

Model weights remain separate Apache-2.0 artifacts. Their provenance and notices
are in [`models/catalog.json`](models/catalog.json) and
[`models/NOTICE`](models/NOTICE).

## Release and review workflows

| When you want to… | Where to look |
| --- | --- |
| Find out whether a PR can merge | Open `pr readiness` on the PR. Preflight and commit checks feed admission. The admitted revision then goes to tests and code review. [PR validation runs](https://github.com/yourmoodai/savior/actions/workflows/pr-validation.yml) |
| Retry a PR or reconcile open PRs | Run `gh workflow run pr-controller.yml --ref main -f pr_number=123`. Omit `-f pr_number=123` to reconcile all open PRs. Dependabot updates follow this same path. |
| Investigate a failure on `main` | `verify` runs repository checks and dependency audits. Release qualification builds and exercises native packages when the change requires it. [Verify runs](https://github.com/yourmoodai/savior/actions/workflows/verify.yml) · [Qualification runs](https://github.com/yourmoodai/savior/actions/workflows/qualification.yml) |
| Prepare or promote a release | Prepare release opens the version PR. The release guide covers tags, signing, qualification and promotion. [Prepare release](https://github.com/yourmoodai/savior/actions/workflows/prepare-release.yml) · [Release guide](docs/releases.md) |

[Inspection](docs/inspection.md) covers user-visible edits and saved traces.

## Optional filters

Keep public examples synthetic and document provenance. Do not submit private filter code, training material, or confidential designs. The public extension interface creates no exception to the existing license.
