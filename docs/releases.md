# Release preparation

Releasing Savior has three separate outcomes: a candidate archive ready for
testing, immutable published assets, and a marketplace entry that directs users
to a qualified release. Publication does not update that entry. Promotion is
the separately approved step that does.

```text
native stages → signed candidate → native checks → published assets
                                                       ↓
marketplace entry ← approved promotion ← public-download checks
```

For a run without uploads, start with the [offline beta rehearsal](beta-releases.md).

This guide is for maintainers. Users should start with [installation](usage.md#installation).
It describes the current plugin pipeline. [ADR 18](adr/0018-separate-installation-channels.md)
records the planned standalone channel and its shared core prerequisite.
The first-release product gates are individual-word cartoon masking, contextual
emotional neutralization, and cold-inclusive p99 < 50 ms through 20,000 input
tokens on every advertised platform's declared reference hardware.
[ADR 16](adr/0016-local-emotional-privacy.md) owns that contract. Existing
span-replacement harnesses and signed archives do not establish those gates.
[ADR 2](adr/0002-release-and-quality-evidence.md) defines integrity and evidence
requirements; [ADR 5](adr/0005-sign-binaries-before-release.md) defines platform
signing and promotion. Production enrollment and credentialed native acceptance
must be completed before advertising a release. Placeholders cannot pass those gates.

For a resumable account-setup walkthrough with browser automation, login prompts
and validation handoffs, use [signing onboarding](signing-onboarding.md).
The [first-release evidence guide](release-readiness.md) records remaining
qualification gates and the read-only configuration inventory.

For an enrolled publisher, follow the [release sequence](#release-sequence).
For a local candidate, use [local preparation](#local-preparation).
[Interception evidence](#interception-evidence) defines the installed-client
matrix; [recovery](#evidence-and-recovery) distinguishes resumable work from
failures that require a new candidate or version.

## Release sequence

1. Run **Release · Prepare version** from `main` with an increasing SemVer version.
   It opens a labeled `release/v…` PR updating npm, Cargo, lockfiles, and plugin
   metadata together. Its bot-authored PR needs human maintainer approval before
   the controller dispatches bot review and qualification. Repeating the request resumes an unchanged partial preparation or
   reuses the open PR; unexpected branch contents require inspection.
2. Review and merge the PR. Merging neither tags nor publishes it. In a clean
   checkout, fetch `main`, verify the merged revision and version, then explicitly
   create and push `v<version>`. The first release may tag the current version.
3. Approve the protected `release` environment. The tag workflow builds four
   native stages, signs the Windows payloads, signs and notarizes the complete
   macOS application bundle, staples its ticket, and signs the final inventory.
4. Fresh native jobs check packaged execution and the installed host. macOS also
   checks its first launch with external networking blocked, after downloading
   all model files. Publication requires reports bound to the exact archive hash.
5. Publish immutable assets with `--latest=false`. Prerelease versions retain
   GitHub's prerelease flag. The public-download matrix then rechecks signatures,
   hashes, native acceptance, and replacement using the published files.
6. Run **Release · Promote to marketplace** from `main`, supplying the stable version,
   successful release run ID, and the reviewed `marketplace` branch SHA
   (`absent` for first promotion). Approve the protected `marketplace`
   environment. Promotion rechecks the current run attempt, all required jobs,
   the trusted signing key, model hashes, and immutable release before an atomic
   branch update. A changed branch head aborts promotion.

The canonical installation feed is
`https://raw.githubusercontent.com/yourmoodai/savior/marketplace/marketplace.json`.
Publishing never changes it. Each promotion records its source revision, run
attempt, and asset hashes in `promotion.json` on that branch. An intentional
rollback uses the same approved workflow with a previous qualified release and
the current branch SHA; it does not rewrite history or release assets.

Source archives are not installable plugin bundles. Candidate ZIPs must stay
below 210 MB. Qualification uses ephemeral Ed25519 keys and receives no
production credentials. Signing and notarization services receive software
artifacts, never user prompts.

## Linux desktop packaging

Use `linux-x64` for Debian `amd64` or RPM `x86_64`, and `linux-arm64`
for Debian `arm64` or RPM `aarch64`. Verify the release envelope with the
trusted release public key before embedding the matching
`runtime-<version>-<target>-savior` executable. The reviewer and native addon
use the same asset prefix. Sign the desktop package through its distribution.

The ARM64 plugin ZIP carries a native launcher at `runtime/linux-arm64/node`.
On first activation it verifies the separate Node executable against its
compiled-in SHA-256 before executing it. The verified cache supports offline
startup. A desktop app embedding the standalone Savior CLI does not need Node.

## Identity provisioning

Copy `scripts/release/local.example.json` into private configuration. Keep its
public identity fields as placeholders until the organization completes enrollment:

| Configuration | Obtain independently |
| --- | --- |
| `identities.apple` | SHA-256 of the Developer ID Application leaf certificate's DER bytes |
| `identities.windows` | SHA-256 of the selected Authenticode leaf certificate's DER bytes |
| `identities.node_apple`, `identities.node_windows` | Verified upstream Node signer fingerprints for the pinned Node release |
| `windows.storetype`, `windows.alias`, optional `windows.endpoint` | Provider-specific signing configuration |
| `SAVIOR_RELEASE_PUBLIC_KEY` | Public PEM matching the separately provisioned Ed25519 release key |

For Apple, an authorized account holder creates a **Developer ID Application**
certificate in [Certificates, Identifiers & Profiles](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/).
Record the legal publisher and team ID in the organization's release inventory.
Export the certificate and corresponding private key as a password-protected
PKCS#12 file. Obtain an App Store Connect API key with notarization access,
then use `rcodesign encode-app-store-connect-api-key --help` to produce its
unified JSON credential format. Follow the pinned tool's
[credential instructions](https://gregoryszorc.com/docs/apple-codesign/stable/apple_codesign_github_actions.html);
do not paste credentials into source, issues, PRs, or command arguments.

For Windows, choose a publicly trusted provider and complete its identity
verification before configuring Jsign. For Microsoft, follow the
[Artifact Signing portal setup](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart),
create a public-trust certificate profile, and grant the signing identity only
the required profile access. Configure `TRUSTEDSIGNING`, the regional endpoint,
and the account/profile alias using [Jsign's provider documentation](https://ebourg.github.io/jsign/).
The adapter also supports `PKCS11` and `DIGICERTONE`. `PKCS12` is useful for
synthetic tests; it does not itself establish public trust. For standalone
Linux signing, supply trusted signer and timestamp CA bundles independently of candidate artifacts. The timestamp
service must produce a verifiable RFC 3161 token; its documented transport may
be HTTP or HTTPS.

Node retains its upstream signatures. Do not substitute our certificate for
Node's publisher identity. Renewals, provider certificate rotation, or Node
updates require independently reviewing the expected fingerprints. A matching
hash alone does not prove OS trust.

## CI configuration

Set repository variables `SAVIOR_RELEASE_CONFIG` to the public JSON configuration
and `SAVIOR_RELEASE_PUBLIC_KEY` to the expected public PEM. Native and promotion
jobs need these public values; keep them available at repository scope.
Keep tool names as supplied in the example when using CI.

Production tags use a protected Windows job to sign the CLI, reviewer and
native addon through GitHub OIDC and Azure. Configure the Azure endpoint,
account/profile alias, RFC 3161 URL, expected profile EKU and the pinned
upstream Node signer in the public release configuration. The job verifies
each signature and timestamp with Windows before uploading the stage.

The Linux package job retrieves the Windows archive from the same run attempt.
It verifies the archive and the record against separate SHA-256 job outputs.
The record binds the revision, workflow, run, attempt and every staged file.
A rerun must include the Windows producer and Linux consumer in the same
attempt. To audit a shipped ZIP, verify the signed release envelope, open
`release.json` in the ZIP, and inspect `windows_verification`. The recorded
run ID leads to the protected job and deployment approval. Match each signed
binary to its recorded file digest and signer fingerprint. The installed
acceptance job checks the packaged bytes on Windows before publication.

Set the following **release environment secrets**, each containing the base64
encoding of the corresponding file. Base64 is transport encoding, not encryption.
The runner decodes files into a private temporary directory, mounts it read-only,
and deletes it after signing. Credential files never enter the image or artifacts.

| Secret suffix after `SAVIOR_` | File |
| --- | --- |
| `APPLE_P12_BASE64` | Developer ID certificate and private key |
| `APPLE_PASSWORD_BASE64` | PKCS#12 password |
| `APPLE_API_BASE64` | Unified App Store Connect API key JSON |
| `MANIFEST_PRIVATE_BASE64` | Persistent Ed25519 private PEM |
| `MANIFEST_PUBLIC_BASE64` | Independently trusted matching public PEM |

Use the configured secret manager and GitHub environment settings to supply
these values. The workflow does not enroll identities or generate production keys.
Short-lived provider credentials must remain valid for the signing job.

Enable **Allow GitHub Actions to create and approve pull requests** for release
preparation. Administrators can preview repository controls before applying:

```sh
python3 scripts/release/configure_github.py
python3 scripts/release/configure_github.py --apply
```

After the updated automation reaches `main`, preview and apply the full policy:

```sh
python3 scripts/release/configure_github.py --enforce-after-merge
python3 scripts/release/configure_github.py --enforce-after-merge --apply
```

Enforcement requires the local automation to match `main`. It adds required
`pr readiness` from GitHub Actions, one native approval with conditional
maintainer ownership enforced by that status, stale-review dismissal, immutable releases, full action
pins, and read-only token defaults. Existing unrelated policies remain.
Tag creation is limited to maintainers/admins; tag updates and deletion have
no bypass. The marketplace permits updates through GitHub Actions, blocks
history rewrites/deletion, and restricts its deployment environment to `main`.
Only the promotion workflow should receive write permissions for that purpose.

Existing environment reviewers are preserved. An environment without reviewers
uses the configured administrator's GitHub account; review the preview and
replace it with the organization's maintainer team if appropriate. Self-review
is permitted for this single-maintainer workflow unless an existing policy
forbids it. The separate promotion approval is still mandatory. Do not tag
production releases before these controls and credentials are configured.

## Apple notarization rehearsal

The **Apple notarization rehearsal** workflow defaults to `checks`. It runs
the [offline beta checks](beta-releases.md) without signing credentials or
artifact transfers. The separately approved `sign-and-submit` operation sends
the full arm64 `SaviorRuntime.app` to Apple. A fresh macOS runner checks the
stapled ticket, Gatekeeper and quarantined first launch offline. The signed
bundle stays in private CI storage. Neither operation creates a release.

Before the first dispatch, complete [Apple onboarding](signing-onboarding.md#2-apple-developer-id).
In repository settings, create the `apple-rehearsal` environment, require a
reviewer, disable administrator bypass and allow deployments only from the
`main` branch. Add these values at environment scope using approved private
storage. Leave the production `release` environment unchanged.

| Setting | Value |
| --- | --- |
| Secret `SAVIOR_APPLE_P12_BASE64` | Base64 of the Developer ID Application certificate and private key in PKCS#12 format |
| Secret `SAVIOR_APPLE_PASSWORD_BASE64` | Base64 of the password file |
| Secret `SAVIOR_APPLE_API_BASE64` | Base64 of the unified App Store Connect key JSON from [notarization onboarding](signing-onboarding.md#3-apple-notarization-access) |
| Variable `SAVIOR_APPLE_SHA256` | Independently verified Developer ID leaf certificate fingerprint |
| Variable `SAVIOR_NODE_APPLE_SHA256` | Independently verified leaf fingerprint for the pinned macOS Node executable |

Use lowercase SHA-256 hex over each certificate's DER bytes. After merge,
`gh workflow run apple-rehearsal.yml --ref main` selects checks only.

For a live rehearsal, reconcile any unresolved submission first. Select
`sign-and-submit` on `main`. The workflow builds the commit selected at
dispatch and transfers the inputs through [private storage](beta-releases.md#prepare-private-ci-storage).
Check that commit before approving the `apple-rehearsal` signing job.

Match the revision and bundle digest in `apple-signing-evidence` and
`apple-acceptance-evidence`. Require Apple's accepted submission ID, validated
stapling, successful offline first launch and Gatekeeper acceptance. A skipped
job supplies no evidence. Production still requires the full release sequence.

A workflow rerun cannot submit again. After a timeout, cancellation or uncertain
upload, check Apple's submission history using the recorded ID and payload
digest when available. Resolve the previous attempt before starting a new
dispatch. Keep credentials and raw tool diagnostics out of reports.

## Local preparation

Install CMake 3.25+, Ninja, and Python 3.12+. Planning reports prerequisites without
network access, signing, or candidate output; CMake writes only build metadata.

```sh
cmake --workflow --preset release_plan
cmake --build --preset release_test
```

On each matching native host, build and stage `darwin-arm64`, `linux-x64`, `linux-arm64`, or
`win32-x64`:

```sh
npm run build
python3 scripts/release/package.py stage darwin-arm64 .cache/parts/darwin-arm64
```

Collect all four directories with `stage.json`. Stages and assembly checkout
must identify the same revision and version, with identical shared wrappers.
Signing uses private copies and preserves the original stages.

Local configuration maps credentials to external `SAVIOR_*_FILE` paths using
the example's `credentials` object. All files, including public trust material,
must be owner-readable only and outside the checkout, stages, and outputs.
Configure paths, never credential values, in CMake:

```sh
cmake --preset release \
  -DSAVIOR_RELEASE_CONFIG=/private/release/config.json \
  -DSAVIOR_RELEASE_PARTS=/work/parts \
  -DSAVIOR_RELEASE_OUTPUT=/work/new-candidate
cmake --build --preset release_candidate
```

The targets `release_preflight`, `release_sign`, `release_notarize`,
`release_package`, and `release_validate` expose individual stages.
`release_candidate` runs them in order. The Python wrapper has no debug/release
build modes; its inputs must be release builds. To debug, use
`python3 -m pdb scripts/release/local.py plan` with the same configuration,
parts, and output arguments. Memory profiling belongs to the native runtime,
not this subprocess orchestrator.

The pinned Linux image supplies CMake, Node, Python, Java, OpenSSL, `rcodesign`,
Jsign, and `osslsigncode`:

```sh
docker build -f scripts/release/Dockerfile -t savior-release-tools .
docker run --rm --network none --user "$(id -u):$(id -g)" --volume "$PWD:/workspace:ro" \
  --entrypoint python3 savior-release-tools -m unittest discover -s scripts/release
```

For a linked worktree, also mount its common Git directory at the absolute
path referenced by `.git`. Credentialed preparation needs a writable output,
host UID/GID, read-only secret mounts, and network access to signing services,
Apple, timestamp services, and npm. Container CMake presets use a separate
`.cache/cmake-release-container` directory.

## Interception evidence

### Client compatibility

`hooks/compatibility-catalog.ts` owns exact client-to-adapter mappings. Each entry
identifies its entry module, draft-recovery owner, and the pinned type snapshot
used by `npm run check`. The current entry,
`composer_2_1_322`, supports the tested 2.1.322 API only. `session.version()` selects
the contract once per session; the loaded entry accepts only its own adapter ID.
Unknown versions, ambiguous matches, and a failed probe refuse supported
submissions before processing.

Run `npm run check:claude` from the intended project to query the configured
client through its existing routing. This read-only command
prints the matching adapter and entry or exits nonzero for an unsupported client.
`SAVIOR_CLAUDE_BINARY` can explicitly select a native test fixture. Debug the
selector with `node --inspect-brk scripts/claude-compatibility.mjs`; it has no
separate build modes or memory-profiling workload. Run `npm run test:compatibility`
for selection and handler checks.

Each adapter owns its `typecheck` configuration and a type cache under
`.cache/host-types/<adapter-id>/`. The configuration includes that adapter's entry
and tests explicitly, so a later incompatible entry is not parsed as part of the
current adapter's type check.

The current handler processes non-slash `prompt.submit` events whose origin is
`composer`. It calls `next({...e, text: processed})` after successful processing
and returns `drop` on refusal. A successful handler test establishes this
continuation contract, not host draft retention or provider receipt.

Changing a catalog version is a support claim requiring fresh qualification.
Several exact clients can share an adapter after review, provided every
advertised client/platform pair passes the rolling qualification gate for the
same API and draft lifecycle.
Discovery never edits that support claim. When those contracts differ, add a
separate entry module and pinned type snapshot. Select the matching bundle before
loading it; do not import incompatible variants and rely on runtime checks to
hide them, or branch Rust replacement semantics on client versions.

The catalog and read-only selector exist; distribution contains one adapter.
The future multi-bundle installer must verify the signed compatibility mapping
and archive, preserve profile routing, and stop on unknown or ambiguous matches.
If a client cannot load the mod or register its refusal handler, an internal
version guard cannot protect that client.

#### Related mod designs

Anthropic's [mod interface](https://github.com/anthropics/claude-code/blob/main/mods/README.md)
provides continuation and refusal hooks plus an engine test kit. Patch-version
similarity does not establish compatibility: draft recovery can change without
changing the replacement protocol. The
[2026-11-11 host qualification](evaluation.md#claude-21322-interception-check)
found that Claude 2.1.322 restores a refused composer draft itself; filling it
before returning `drop` duplicated the retry. Requalify that behavior when
changing the client pin. Handler mocks do not model the terminal lifecycle;
delivery qualification needs an independently observed receiver.

[Redact](https://github.com/karanb192/claude-code-redact) also rewrites conversation
rows and documents records created outside `prompt.submit`, including earlier
headless queue records. [Managed security](https://github.com/anthropics/claude-code/blob/main/mods/sec-default/README.md)
constrains user-mod access to some appended rows. These designs inform scope;
their tests cannot qualify Savior or establish coverage of every outbound route.

### Rolling 90-day window

PR validation freezes the upstream latest stable release and probes that one
version on each native target. Both plugin probes must pass on every target.
The report records a missing reviewed adapter as `unsupported_api`. Reproduce
the PR inventory with `node scripts/release/compatibility-inventory.mjs latest FILE`.
Post-merge, scheduled, and production qualification use the rolling window.

The window contains every stable upstream release whose GitHub publication time
falls between the UTC assessment time minus 90 days and that assessment time,
inclusive. Drafts and prereleases are excluded. The frozen initial inventory,
`tools/host/releases-2026-11-11.json`, covers 75 releases and 225 native combinations
as of `2026-11-11T12:00:00Z`. It records download identities, not passing evidence.
The [upstream releases](https://github.com/anthropics/claude-code/releases) supply
publication dates; exact platform packages from npm supply pinned SHA-512
integrity values. A missing package is explicit; registry or GitHub outages fail
discovery instead of producing a smaller inventory.

Create a fresh inventory and assess it on each matching native platform after
placing the assembled candidate and release assets in `.cache/release`:

```sh
npm run compatibility:discover -- .cache/compatibility/inventory.json
npm run compatibility:assess -- .cache/compatibility/inventory.json .cache/compatibility/assessments
npm run compatibility:report -- .cache/compatibility/inventory.json .cache/compatibility/assessments CANDIDATE_SHA256 .cache/compatibility/compatibility.json
npm run compatibility:test
```

Replace `CANDIDATE_SHA256` with the assembled ZIP's SHA-256. Collect all platforms'
assessment directories before aggregation. `--versions 2.1.322` limits a local
assessment; it cannot satisfy the full-window gate. `--previous DIRECTORY` permits
reuse only when candidate, client artifact, adapter, and qualification inputs
match. Reused evidence retains its original verification date and is revalidated
at aggregation. Failed attempts are retained and never reused as passes. Use a
fresh output directory for a new run: duplicate assessments are rejected rather
than silently choosing the passing attempt. Inventory and report outputs refuse
overwrites.

The native runner verifies each tarball before extracting only its executable,
uses a temporary profile and synthetic credentials, and checks exact client
identity. It probes manifest and handler behavior even when no adapter is mapped.
A reviewed mapping additionally requires pinned types and all 18 installed cases.
The report distinguishes these results:

| Result | Meaning |
| --- | --- |
| `passed` | The candidate passed all required checks for this exact native client |
| `failed` | A required check failed or evidence is missing, stale, or incomplete |
| `unsupported_api` | No reviewed Savior adapter exists; probe outcomes are retained without asserting an upstream API defect |
| `unavailable_artifact` | The frozen platform package is absent or its download returned 404/410 |

Every advertised mapping must pass on all four targets. Unmapped unsupported
or unavailable clients remain visible gaps; they never enter `supported` in the
generated report. Missing rows and infrastructure failures block the gate.
Client binary hashes differ by platform; candidate, model, and harness identity
must remain consistent across the matrix.

`.github/workflows/compatibility.yml` runs for each qualification or release
candidate and daily at `06:23 UTC`. Daily/manual standalone runs require a
successful default-branch qualification at the same revision and reuse that exact
candidate artifact. Missing or expired artifacts require fresh qualification;
the workflow does not silently rebuild a different candidate. Each native job has
room for twelve client probes. A client with a reviewed adapter uses six slots
because it also runs the installed harness. Up to four jobs run concurrently.
Standalone runs collect fresh assessments. Private storage retains inventories,
failed attempts, partial events and JSON and Markdown compatibility tables
according to the bucket lifecycle. Publication revalidates raw evidence and includes the table, inventory,
and evidence archive beside the release assets.

The support catalog is changed through review. When a version ages out, its
historical release evidence and installed bundle remain valid records; no remote
switch disables it. Remove the old support claim from a new candidate's catalog
before qualification. A changed API requires a separately qualified adapter and
bundle selection before making the installer available. The homepage remains
**Unreleased** until distribution is qualified.

Debug discovery with `node --inspect-brk scripts/release/compatibility-inventory.mjs`
and the same arguments. Debug native assessment with
`python3 -m pdb scripts/release/compatibility-run.py` and the same arguments.
These orchestrators have no debug/release compilation modes; their candidate
must be a release build. Memory profiling belongs to the native runtime.

### Native matrix

`tools/host/package.json` and its lockfile pin the default local native client.
The rolling runner selects `SAVIOR_HOST_VERSION` from the validated inventory and
downloads that exact native fixture; the local default remains 2.1.322. Changing
a client requires rerunning its matrix, not only updating a version assertion.
`claude plugin test .` runs handler tests. Running
that command from a work project verifies the routed client can execute the
test kit; it does not prove Savior is installed or loaded in that profile.
Do not change a work profile's settings to make the isolated harness pass.

After assembly, place exactly one validated candidate ZIP and its accompanying
release assets in `.cache/release`. On each matching native platform:

```sh
npm ci --prefix tools/host --no-audit --no-fund
export SAVIOR_CLAUDE_BINARY="$PWD/tools/host/node_modules/@anthropic-ai/claude-code/bin/claude.exe"
export SAVIOR_MODEL_DIR="$PWD/.cache/models/mudes-en-base"
python3 scripts/release/host_gate.py
```

The executable has a `.exe` suffix on every platform. PowerShell users set the
same variables with `$env:NAME = VALUE`; Windows also needs the locked PTY
dependency in `tools/host/requirements-windows.txt`. CI installs it. A shell or
profile-routing wrapper is rejected because it can replace the isolated profile.
Use the native binary selected by the configured profile or this pinned test
dependency. Synthetic credentials and a loopback provider replace real accounts.

The gate verifies and extracts the whole archive, seeds a private runtime cache,
and runs `fixed_phrase` and `omit` against every case in
`scripts/release/host-cases.json`:

| Suite | Required behavior |
| --- | --- |
| `installed_candidate` | Rewritten delivery, unchanged delivery, protected refusal followed by an edited retry; candidate files remain unmodified |
| `instrumented_failure` | Complete disposable candidate copy; startup failure, missing model after readiness, malformed output, immediate timeout response, worker exit, and a stalled worker reaching the production deadline |

The missing-model fault is applied inside the rewrite process, after the runtime
has supplied its verified model path. Changing only the parent environment would
not test that failure in an installed package. The shim delegates normal CLI
commands and is removed from the active fault path before recovery. A refusal
must produce no request at the receiver; retries must carry the exact expected
replacement. Startup failure checks refusal and draft retention without claiming
recovery. The deadline case additionally verifies elapsed time and worker exit.

Each invocation creates `.cache/release/interception/<run-id>/`. Case JSON and
append-only event checkpoints contain no prompt or terminal text. Reports bind
the candidate ZIP, adapter ID, client binary/version, model and harness hashes,
instrumentation, platform, strategy, and scenario. `host-matrix.mjs` requires all
18 cases with consistent identities and ordered readiness, refusal, recovery,
and completion evidence. Missing reports and failed phases block the gate.
Partial runs stay separate; reruns cannot overwrite them or borrow passing rows.
CI uploads these directories even on failure.

For development, `npm run bench:e2e` or `npm run test:installed` runs the source
checkout. Source results are distinct from packaged qualification. The receiver
observes only traffic sent to its configured destination; disabling nonessential
host traffic is a test condition. These tests establish neither whole-host
egress coverage nor provider-policy compliance.

To exercise send-once against the loopback receiver from source, keep the same
native binary and model settings and run:

```sh
SAVIOR_HOST_PROBE=send_once SAVIOR_HOST_SCENARIO=protected npm run test:installed
```

The probe enables the action only in a disposable copy. It checks for a blocked
submission before approval, one exact original at the receiver after approval,
and the composer after closing the pane. Source probe output is separate from
the packaged host matrix and does not activate the action.

## Evidence and recovery

Local `candidate/validated.json` reports static integrity separately from
native acceptance, smoke testing, and publication. Cross-platform signature
verification does not establish native acceptance. Production jobs require
Apple's `codesign`, `stapler`, and `spctl` checks, expected signer identities,
Windows Authenticode trust and timestamps, actual addon loading, replacement,
and worker lifecycle tests. The macOS offline gate runs only on disposable
GitHub-hosted runners, adds quarantine metadata, blocks external traffic before
the first candidate execution, and restores networking afterward. Never run a
firewall-changing test on a developer machine.

A failed public-download check leaves the previous marketplace unchanged.
Do not move tags, replace immutable assets, or claim that static tests prove
warning-free installation. Managed machines and Windows reputation policies may
still impose additional restrictions.

Interrupted local notarization waits resume the recorded submission and ZIP hash.
An uncertain upload blocks automatic resubmission: reconcile Apple's submission
history before starting a fresh output. Partial packaging requires fresh output.
Remove a stale `.lock` only after confirming its process has stopped. Keep
private state out of release uploads; `LOG_LEVEL` controls wrapper diagnostics.

A tag workflow can rerun before publication when no GitHub release exists.
An existing draft or published release stops automatic publication for inspection.
Once published, corrections require a new version. If a key is compromised,
stop signing and promotion, revoke it through the issuing portal/provider,
rotate credentials and independently reviewed fingerprints, and publish a new
trusted plugin version with a new Ed25519 trust key when required. Requalify all
platforms before promotion. Record renewal owners and expiry dates outside source.

## Setup recovery

For an interrupted user setup, confirm the setup process is stopped before
removing only its stale cache lock. Verified partial downloads can be reused.
Keep Gatekeeper, Smart App Control, antivirus, and quarantine intact; report
content-free diagnostics when a runtime cannot start.

## Automation maintenance

External actions use full SHA pins with Dependabot coverage. Rust is pinned in
`rust-toolchain.toml`; Cargo uses the committed lockfile. Packaged Node and its
checksums live in `scripts/release/package.py`; the signing image's separate
toolchain lives in `scripts/release/tools.lock.json`. Update pins deliberately.
Python CI uses `3.12.10`; review the Windows host wheel lock when changing it.
Hosted runner image labels are mutable.

Run `npm run build`, `npm run verify`, release Python tests, and
`python3 scripts/release/lint_workflows.py`. Generic manual qualification also
runs optional training/reload checks on macOS and Linux; generated release PR
dispatches omit that experiment. Neither changes model-promotion requirements.

Verify the [storage lifecycle](beta-releases.md#prepare-private-ci-storage)
before qualification. Published assets have their own immutable lifecycle.
The [reviewer guide](https://github.com/yourmoodai/savior/blob/main/tools/adversarial_reviewer/README.md)
owns the advisory verdict and its limits; human review remains required.

## Optional filters

Exclude experimental workers and private filters from public archives. Verify licenses, corresponding source, component inventory and channel ownership before approving any future combined distribution.
