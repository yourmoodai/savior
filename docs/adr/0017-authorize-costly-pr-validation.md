# 17. Authorize costly validation through maintainer review

Date: 2026-12-03

## Status

Accepted for implementation. Activation requires default-branch deployment and
GitHub acceptance tests before enabling required `pr readiness` enforcement.
Supersedes [ADR 12](0012-approve-before-building.md)'s bot-before-build ordering
and [ADR 6](0006-qualify-review-model-routing.md)'s cost-waiver authorization.
Model qualification, evidence validation, and spending limits remain unchanged.

[ADR 22](0022-reuse-routing-qualification.md) proposes distinguishing reusable
routing qualification from revision-bound assessment. It does not change this
record's accepted invalidation rule while pending.

## Context

Pull requests need useful feedback before a maintainer spends review time.
Native qualification and model assessment consume substantially more resources
than metadata and focused unit checks. Requiring two reviews for every change
also prevents a sole maintainer from contributing without another human.

GitHub's global approval count cannot express a count conditional on the
author's permissions. Code ownership describes who can review affected paths;
it does not establish that an author can authorize spending. Event workflows
and the proposed files must not be their own authority.

## Decision

A trusted default-branch controller owns authorization and final readiness.
Human authors with current Maintain or Admin permission automatically authorize
costly checks. Every other author needs an independent, current-head approval
from a human maintainer covering applicable base-branch code ownership.
Write access, a contributor association, or service-bot identity is insufficient.

Read-only PR workflows provide inexpensive feedback and review notifications.
The controller independently reads GitHub state; notifications and artifacts
grant no authority. After authorization, the coordinator gives source review priority. A hosted
budget stop defers the build matrix until the local review App approves the
current revision. Build-neutral PRs run the applicable tooling and site checks
and skip native compilation and release qualification. A successful qualified bot assessment
is always required for merge, including maintainer-authored changes.

Keep GitHub's native minimum at one approval. Require the trusted `pr readiness`
status to enforce bot-only approval for maintainer authors, and human plus bot
approval for other authors. Do not globally require a second approval or a human
codeowner review. The conditional policy checks ownership for outside authors.
Dependency updates use the same path and have no separate approval shortcut.

## Invariants & Abstention

- PR code executes with read-only credentials, no cloud identity or signing
  secrets, and no ability to write shared trusted caches. Privileged controllers
  execute only default-branch code and never execute downloaded PR artifacts.
- Authorization and readiness bind the current head and base. Admission checks
  the synthetic merge parents; final publication rechecks permissions, human
  approval when required, bot evidence, and every applicable result.
- Missing permission/ownership evidence refuses authorization. Stale, dismissed,
  incomplete, waived, failed, or missing bot assessments never establish readiness.
  An outstanding request for changes prevents merging.
- New revisions invalidate qualification. Reconciliation cancels stale work and
  dispatches at most one new PR per pass. Completed failures need explicit retry
  or a new human approval; polling must not create an inference-spending loop.
- Pipeline success, product qualification, release publication, and activation
  remain separate claims. Planned impact skips require an explicit gate decision.

## Consequences

Contributors receive inexpensive feedback before human approval, and a
maintainer's own change needs only independent bot approval. Human review also
authorizes the expensive phase, without an extra command or budget approval.

The controller adds an API and event-delivery dependency. Scheduled reconciliation
recovers missed signals but may delay work. Exhausted model allowance still
blocks merging; a maintainer-operated local bot assessment remains a separate,
validated fallback. Contributors do not need that operator setup.
