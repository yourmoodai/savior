# Rehearse a beta locally

Use `scripts/release/beta.py` from the reviewed Savior checkout. It never
submits a build, signs a release, timestamps a file, uploads an artifact or
publishes a tag. Each target can run independently. The default CI operation
is `checks`.

## Pick the destination

| Route | Target | Local evidence | Still required for distribution |
| --- | --- | --- | --- |
| Direct | `darwin-arm64` | Developer ID pair, team, API key format, pinned Node signature and assembled runtime | [Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution), stapling, Gatekeeper and offline first launch |
| Direct | `win32-x64` | PKCS#12 pair or provider configuration, trust files and upstream Node signature | Authenticode, verified timestamp and Windows trust checks |
| Direct | `linux-x64`, `linux-arm64` | ELF architecture and matching Ed25519 manifest keys | Signed manifest, native install and execution |
| Store | `ios`, `macos` | Distribution pair, provisioning profile contents, app identity, device families or Mac sandbox | Distribution archive, Apple validation and [TestFlight](https://developer.apple.com/testflight/) |
| Store | `windows` | x64 MSIX manifest and expected Partner Center identity | Certification and a [private audience or package flight](https://learn.microsoft.com/en-us/windows/apps/publish/beta-testing-and-targeted-distribution) |

Apple's direct runtime uses `ai.yourmood.savior.runtime`. The separate
**Savior: AI Privacy** record uses `ai.yourmood.savior` for macOS and iOS
including iPadOS. Select team `U5XM88ADN3`. Developer ID cannot replace an
Apple Distribution identity. The Store checks inspect signed profile contents
without establishing Apple chain trust or testing provider permissions.

```mermaid
flowchart LR
  Stages[Native stages] --> Direct[Direct checks]
  Samples[Native samples] --> Store[Store checks]
  Keys[Operator credential references] --> Direct
  Keys --> Store
  Direct --> Report[Private local report]
  Store --> Report
  CI[CI checks] --> Fixtures[Synthetic tests and sample builds]
```

## Run one target

Start with Python 3.12 or later. Planning needs no credentials. Building may
fetch pinned dependencies. Complete setup before disconnecting the machine.

```sh
python3 scripts/release/beta.py plan --target all
python3 scripts/release/beta.py plan --route store --target all
npm run build
python3 scripts/release/package.py stage darwin-arm64 .cache/parts/darwin-arm64
```

Build on the matching native host. Keep `stage.json` with its directory.
For the offline checks, copy `scripts/release/local.example.json` outside
the checkout and set `CONFIG` to its path. Specify trusted tool paths and
independently verified certificate fingerprints. The [signing guide](signing-onboarding.md)
covers the underlying credentials.

- With `--source files`, set the selected target's `SAVIOR_*_FILE` variables
  to private files outside the checkout, input and output trees. Use mode
  `0600`, real paths and an owner-only directory.
- With `--source pass`, replace the `_FILE` suffix with `_PASS` and supply
  password-store entry names. Each entry contains one base64-encoded file,
  except password entries, which hold one line of plaintext inside the
  encrypted store. Clear the corresponding `_FILE` variables first.
  The process removes its temporary files on exit.
- For macOS direct delivery select `apple_p12`, `apple_password` and
  `apple_api`. For Linux select `manifest_private` and `manifest_public`.
  Windows uses `windows_password`, `windows_ca`, `timestamp_ca` and the
  provider's `windows_keystore` or Trusted Signing endpoint.
- For Apple Store checks use `distribution_p12`, `distribution_password`
  and the matching `ios_profile` or `macos_profile`. For Windows Store
  checks configure `store.name` and `store.publisher` from Partner Center.

```sh
python3 scripts/release/beta.py check --target darwin-arm64 --config "$CONFIG"
python3 scripts/release/beta.py rehearse --target darwin-arm64 --config "$CONFIG"
python3 scripts/release/beta.py verify --target darwin-arm64 --config "$CONFIG"
```

`check` inspects credentials. `rehearse` measures the inputs and writes
`.cache/beta/<target>.json`. `verify` independently recomputes the report.
A changed revision, public identity or file invalidates it. The report must
say `distribution: blocked` and `native_acceptance: unverified`.
A simulated service result supplies no approval. Run `--target all` to list
each failure and return a nonzero status if any target is blocked by inputs.

```mermaid
sequenceDiagram
  participant O as Operator
  participant B as beta.py
  participant K as Files or pass
  participant D as Local disk
  O->>B: check one target
  B->>K: Read selected references
  B-->>O: Report credential scope
  O->>B: rehearse
  B->>D: Measure local files and save report
  O->>B: verify
  B->>D: Recompute and compare
  B-->>O: Match or stop
```

## Exercise the samples

These offline examples render one fixed synthetic edit through the shared
Rust renderer. They have no detector, model download or prompt capture.
They establish packaging feasibility only. Use Rust 1.100.0 and Xcode on
Apple silicon or an x64 Visual Studio developer shell with the Windows SDK.

```sh
rustup target add --toolchain 1.100.0 aarch64-apple-ios aarch64-apple-ios-sim
python3 platforms/samples/apple.py macos
python3 platforms/samples/apple.py simulator
python3 platforms/samples/apple.py device
open .cache/samples/macos/release/Savior.app
xcrun simctl install booted .cache/samples/simulator/release/Savior.app
xcrun simctl launch booted ai.yourmood.savior
```

```powershell
./platforms/samples/windows.ps1
./.cache/samples/windows/release/package/Savior.exe
```

The Mac and simulator samples use ad hoc signatures. The device bundle
is unsigned. The demo MSIX uses a deliberately unreserved identity.
For a separate prepared build, use `--route store --target ios` (or `macos`
or `windows`) and `--parts` with a directory matching the layout under
`.cache/samples`. A simulator cannot satisfy the iOS device check.

Use `--mode debug` or `-Mode debug` for debug symbols. The default is
`release`. Inspect allocations with Instruments or Visual Studio's memory
profiler. For Python, use `python3 -m pdb scripts/release/beta.py plan --target all`
or `python3 -X tracemalloc scripts/release/beta.py plan --target all`.
Avoid attaching debuggers to credentialed runs.

```sh
cmake --preset release -DSAVIOR_BETA_TARGET=darwin-arm64 -DSAVIOR_RELEASE_CONFIG="$CONFIG"
cmake --build --preset beta_plan
cmake --build --preset release_test
```

The other presets are `beta_check`, `beta_rehearse` and `beta_verify`.
Set `SAVIOR_BETA_SOURCE` and `SAVIOR_BETA_ROUTE` during configuration.
Keep the separate live [release commands](releases.md#local-preparation)
out of an offline rehearsal.

## Gate live work

The tag format is `vX.Y.Z-beta.N` with a positive sequence number and matching
manifests. A beta tag triggers only beta checks in the release workflows.
The production publisher rejects beta versions. The reserved marketplace
name is `yourmood.ai-beta`. A future public GitHub prerelease must use
`--prerelease --latest=false` and its own promotion decision. No beta
publisher or store submission is enabled.

```mermaid
stateDiagram-v2
  [*] --> Checks
  Checks --> Blocked: Missing or changed inputs
  Checks --> Rehearsed: Local comparison passed
  Rehearsed --> [*]: Stop here
  [*] --> Protected: Separate live request for a reviewed revision
  Protected --> Blocked: Missing approval or stale attempt
  Protected --> Signing: Environment approved
  Signing --> Reconcile: Uncertain provider response
  Signing --> NativeChecks: Verified provider response
  NativeChecks --> Blocked: Missing platform evidence
  NativeChecks --> [*]: Record acceptance
```

Live rehearsals require an explicit operation and protected environment
approval. Only the first attempt can sign.

- For [Apple notarization](releases.md#apple-notarization-rehearsal), select
  `sign-and-submit` on `main`. Review the run's commit before approving
  `apple-rehearsal`. No repository variable selects the Apple revision.
- For Windows, set `SAVIOR_REHEARSAL_REVISION` to the reviewed commit for the
  required tag and clear it after the run.

Resolve uncertain submissions with the provider before retrying. Rotate
compromised identities and discard reports generated with them.

## Prepare private CI storage

Before merging the storage switch, verify the bucket, IAM trust and encryption
in the deployment account. Trusted CI needs `ARTIFACT_STORE_BUCKET`,
`ARTIFACT_STORE_REGION`, the cache role `ARTIFACT_STORE_ROLE_ARN` and a
dedicated `SAVIOR_HANDOFF_ROLE_ARN`. Missing configuration stops transfers.
Offline checks have no storage role. Proposed revisions run in unprivileged
PR jobs. Cloud-backed validation rejects a different checkout revision.

Use the pinned organization action for replaceable caches. The local
`.github/actions/handoff` action requires AWS CLI v2 and exchanges a job OIDC
token for short-lived credentials. Restrict trust to this repository and the
approved main, tag and protected environment subjects. Restrict object and
KMS access to the handoff prefix and enforce conditional creation, KMS
encryption, private access and bounded retention at the bucket.

```text
savior@<repository-id>/handoff/v1/<commit>/<run>/<attempt>/<name>.zip
```

Each write requires a new key. Reads check the service checksum and
encryption. Signing compares the full SHA-256 against the measured stage
before using it. Numeric content IDs are inventory labels only. Scheduled
compatibility can read a successful qualification for the same revision.
Keep its retention long enough for those checks. Review claims owned by
the external review workflow and final Pages publication have separate
storage contracts. Do not use either for release inputs.

Dispatch manual benchmarks, CPU research, standalone compatibility and
security audits from `main`. Branch runs cannot use the handoff role.

For a failed detector consumer or installed-package check, **Re-run failed
jobs** can reuse an earlier archive with its producer attempt and SHA-256.
For native measurement, signing inputs or matrix aggregation, check out
the failed run's commit and run
`python3 bin/ci.py release rerun-all RUN_ID ATTEMPT`. This restarts the
entire qualification, compatibility or release workflow, including every
successful producer. The command rejects a stale attempt or different
checkout. A release tag retry can sign and publish. Reconcile any prior
submission before invoking it. Rehearsal workflows are excluded and their
signing operations remain first-attempt only.
