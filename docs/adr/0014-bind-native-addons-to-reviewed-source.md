# 14. Bind the native Node addon to reviewed source

Date: 2026-11-27

## Status

Proposed. This decision covers the handoff from the Rust build to source
review, native qualification and the installed Node loader. Adoption requires
a reviewed implementation and a successful rehearsal on every release target.

## Context

The Node bridge calls Rust through a native addon. In a checkout, the build
generates `native/index.cjs`, which selects a platform binary. The installed
bridge can also load `savior.node` from `SAVIOR_RUNTIME_DIR`. A directory
provided by a caller identifies a location. It supplies no evidence of who
built the file there or which revision it implements. PR #43 exposed this on
both sides of its diff. [Bridge](https://github.com/yourmoodai/savior/blob/31e2495c142d46cdf646398e8eaf879c201b5706/bridge/cli.mjs) ·
[Build inputs](https://github.com/yourmoodai/savior/blob/31e2495c142d46cdf646398e8eaf879c201b5706/crates/node/Cargo.toml)

Source review reads Git objects. After maintainer authorization, the coordinator
can run source review and native qualification concurrently. Rebuilding the
addon inside the reviewer would execute candidate build scripts with the
reviewer's privileges. Committing the generated
JavaScript would make its dispatch visible, but each platform binary would
still need its own provenance. The existing release bootstrap already checks
a signed, target-specific inventory. [Validation authorization](0017-authorize-costly-pr-validation.md) ·
[Release bootstrap](https://github.com/yourmoodai/savior/blob/31e2495c142d46cdf646398e8eaf879c201b5706/bridge/bootstrap.mjs)

## Decision

**At source review**, use one tracked addon loader and a versioned description
of its interface. Record the Rust crate, exported Node names and types, Node-API
level, supported targets, build entry point and both lockfiles. The trusted
analyzer resolves these inputs, the build script, generator settings, and
first-party Rust dependencies from the old and new Git trees. It puts the
changed interface and implementation in the review packet and records native
verification as outstanding. A PR that edits the loader or interface must
receive review under the policy already on the base branch.
[Source evidence](0010-freeze-review-evidence-before-inference.md)

**At native qualification**, each existing target job builds the authorized PR merge
tree in isolation. It loads its own candidate addon with synthetic inputs,
checks the declared exports and API level, and exercises the bridge call.
The trusted coordinator records the repository, base and head commits, tested
merge tree, target, toolchain and recipe identity, workflow identity, run and
attempt, and the measured SHA-256 and byte length of each output. It obtains
the digests from the immutable job artifact and verifies the producer identity
through the CI control plane. A JSON file supplied by the PR cannot authorize
its own output. A changed revision, recipe, target or workflow identity
invalidates the handoff. Dependency caches may still accelerate compilation.

**At distribution**, install the versioned archive from the project's GitHub
Release. The protected signing job records the qualified input digest and the
digest after platform signing. The signed inventory identifies the final
archive and runtime bytes. On macOS the archive contains the notarized,
stapled Savior app bundle and its upstream-signed Node runtime. After
publication, fresh hosts download the release, verify it against the trusted
release key, and exercise the installed runtime before marketplace promotion.
[Release sequence](../releases.md#release-sequence) ·
[Release signing](0005-sign-binaries-before-release.md)

**At installation**, keep the addon and worker as ordinary files in the user's
plugin directory or runtime cache. The loader derives their location from the
verified manifest and target, and checks the expected file length and digest
before use. A supplied runtime directory must identify that same installation.
An explicitly requested development build uses its own checkout-local receipt.
[Windows signing handoff](https://github.com/yourmoodai/savior/blob/31e2495c142d46cdf646398e8eaf879c201b5706/scripts/release/windows_handoff.py)

### Retire the historical bridge loader

The migration review may account for one historical dependency as unknown.
At `bridge/cli.mjs`, Git blob `1acd3331d47861eb888705c80d3ea7bf2a640e48`
selected either a caller-supplied addon or an untracked generated shim.
The review packet must include the entire old bridge and identify both
choices. The bytes either choice loaded are unknowable from Git.
[Historical bridge](https://github.com/yourmoodai/savior/blob/574889547685c264d62935aa42fea0e9edec98d6/bridge/cli.mjs#L64)

Apply this disposition only on the old side of a migration that removes
both choices and installs the verified loader described above. The trusted
base must pin the repository, path, regular-file mode and historical blob.
It must recognize the specific removed dependency expression. A diagnostic
for the enclosing function cannot identify which dependency caused it.
Every other dependency on either side requires ordinary source review.

Review the migration rule separately before enabling it. Source review uses
the candidate's base and head. Historical platform reports carry no weight in
source admission or PR readiness. Test that a changed historical blob, a
renamed or copied loader, a surviving directory override, a missing
replacement receipt and an unrelated unresolved import each block the
migration at the applicable gate. Bind approval and native results to the
successor's exact revision through the ordinary PR coordinator. Once the
migration merges, retire the historical rule. [Validation authorization](0017-authorize-costly-pr-validation.md)

## Invariants & Abstention

- Only a static, recognized loader contract qualifies for source review.
  An arbitrary `require`, an unknown generated shim, a missing Rust source
  or an incomplete dependency graph keeps the affected revision blocked.
- Native jobs receive no publication credentials. GitHub readiness requires
  every applicable target's exact-revision evidence. Release signing and
  publication retain their protected environment approvals.
- The installed loader refuses a wrong target, stale or missing release
  evidence, changed bytes, an unexpected file, a link or an alternate
  directory. Failure stops processing before the bridge forwards input.
  Developer receipts cannot
  satisfy installed release verification.
- At native qualification, exercise the handoff with a harmless fixture on macOS ARM64, Windows x64
  and both Linux architectures using the ordinary per-user installation.
  Check a valid rewrite, substituted bytes, wrong architecture, a replayed
  receipt and an alternate directory. Readiness requires results for the
  current merge revision on all four targets. A private test key qualifies this candidate
  path only. Public installation requires the production release signature,
  the exact downloaded bytes and the applicable platform trust checks.

## Consequences

Source review can inspect the tracked interface while native jobs exercise the
build. Maintainers must keep the interface and Rust exports in sync and retain
per-target evidence long enough to verify an installed release. A signing
retry must bind its final bytes to the qualified input. The per-user install
trusts the account that owns the plugin and its verifier. A process with write
access to that installation can change a file after verification. Defending
against a compromised local account would require a separate trust boundary.

After the migration lands, PR #43 can incorporate the verified loader and
receive a fresh review against its new base. The historical exception ends
with removal of the pinned loader.
