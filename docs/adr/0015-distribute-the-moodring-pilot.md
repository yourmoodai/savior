# 15. Distribute the Moodring pilot as a signed companion

Date: 2026-11-30

## Status

Deferred. The Moodring Developer ID setup has been superseded. The installed
native rehearsal and independent tester run are pending a distribution decision.

## Context

Moodring is an experiment in rewriting a synthetic Claude Code submission on a
Mac. The process under test is a real composer. The receiver is an HTTPS
service controlled by the experimenter on another machine. To test the native
route, a tester must be able to install a containing app, approve its network
extension, and remove both afterward.

A source checkout can exercise the gateway. The plugin marketplace can exercise
host installation and activation. Neither path exercises macOS approval of a
downloaded network extension. Workshop’s HoldUp companion separates direct
Developer ID distribution from the App Store front door. Its notarization lane
provided the precedent for a separately installed app. Apple documents the
supported deployment mechanisms by provider type in
[TN3134](https://developer.apple.com/documentation/technotes/tn3134-network-extension-provider-deployment).

## Decision

Stage an Apple silicon app containing the Swift transparent proxy, an
unprivileged Rust gateway, and the pinned MUDES detector. The app's sealed
inventory identifies the source revision, model artifacts, gateway, extension,
build number, receiver addresses, and client version. Sign nested executables
before signing the containing app. Notarize and staple the app before archiving
its final bytes and computing the download checksum.

Use a version-specific release in the private
[Moodring repository](https://github.com/yourmoodai/moodring-pilot) for invited
testers. A maintainer rehearses the downloaded candidate with quarantine intact
on a clean Mac before admitting the cohort. A second installer repeats the
test from the same archive. The stable marketplace and the development feed
keep their existing purposes under [ADR 7](0007-development-prereleases.md).

## Invariants & Abstention

- Installing the app leaves routing off. Enable requires a user action,
  valid publisher signatures, and macOS approval. Trust the session CA only
  in the disposable client invocation.
- Bind the pilot to one receiver and an enrolled synthetic case. Keep the
  receiver’s TLS trust independent of the session CA. Scope source selection
  to the signed client build and distinguish native routes from explicit-proxy
  rehearsals in every report.
- Withhold publication on missing entitlements, failed notarization, mismatched
  bytes, incomplete native tests, or an existing release tag. Issue a new build
  for changed bytes. [ADR 5](0005-sign-binaries-before-release.md) owns the
  platform trust requirements.
- Retain case identifiers, build identities, counts and outcomes. Disable
  prompt history throughout the pilot under [ADR 13](0013-require-consent-for-all-trace-history.md).

## Consequences

A tester can remove pilot routing independently of the Claude plugin.
Maintainers must manage two provisioning profiles, a dedicated receiver,
private release access, and clean-machine acceptance for each build. Download
integrity, observed delivery, and independent blocking remain separate claims.
The [pilot runbook](../moodring.md) owns the commands and outstanding evidence.
