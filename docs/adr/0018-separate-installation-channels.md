# 18. Build the prompt core before packaging either installation channel

Date: 2026-12-04

## Status

Accepted for release design. Production installers and the in-plugin handoff
remain to be implemented and qualified.

## Context

Savior's Rust executable reads a prompt from standard input and writes a
result to standard output. Claude Code users can use a prompt-box adapter with
ordinary per-user files. People who want a monitor and a proxy outside Claude
need native software and, for system routing, operating-system approval.

The current release pipeline stages the installed CLI as `savior` or
`savior.exe` and packages a Claude adapter with its runtime. The development
gateway runs separately. An explicit-proxy rehearsal exercised a configured
client; macOS native routing still awaits installed qualification. The deferred
Moodring pilot has its own distribution identity. [Gateway evidence](0003-future-egress-enforcement.md) · [Pilot status](0015-distribute-the-moodring-pilot.md).

## Decision

Build the prompt-processing executable once per core revision and target.
Exercise its input/output contract on that target and identify its signed
release bytes before either channel packages or publishes software. A channel
can release on its own schedule against an already qualified core. Record the
core version, target and digest in each channel's release inventory.

The executable establishes the shared build prerequisite. Each channel must
also verify the native code that actually processes its prompts. Today's
Claude adapter calls the Rust Node addon through the bridge. Bind its
`savior.node` digest to the reviewed core source and run the installed
plugin's rewrite, trace, and assessment checks against that exact addon.
Likewise, bind proxy tests to the packaged gateway when it links the Rust
library directly. [Native artifact binding](0014-bind-native-addons-to-reviewed-source.md).

```text
                         ┌── Claude plugin → per-user setup → ready in Claude
Built and verified core ─┤                                      │ optional
                         └── Standalone installer → native wizard ←┘
```

**Claude plugin.** Make the marketplace the guided entry point for Claude Code
users. Set up the compatible adapter and local runtime first. Once the plugin
is ready, offer the standalone installer for users who also want the monitor
and proxy. Skipping or cancelling that step leaves the plugin usable.

**Standalone software.** Publish a versioned, platform-signed installer on
GitHub Releases. On macOS, distribute a notarized installer package directly
or inside a disk image. On Windows, distribute a signed installer executable.
The same wizard serves direct downloads and plugin referrals. It owns the
monitor, proxy and platform-specific routing components, including requesting
OS approval for a supported extension. Standalone installation works independently
of Claude Code. Linux remains a core and plugin target;
its standalone installer format and native routing support are open.

## Invariants & Abstention

- Packaging consumes the verified target core. Missing core bytes, failed
  prompt I/O tests, or an identity mismatch stop the affected distribution.
  Native signing and final artifact verification follow [ADR 5](0005-sign-binaries-before-release.md).
- Promote each channel using its own published-download evidence. The plugin
  needs its qualified Claude adapter. Each standalone target needs a clean
  install, approval, routing check, and uninstall. A missing native installer
  suppresses the optional offer on that target. [Release evidence](0002-release-and-quality-evidence.md).
- An explicit choice opens the matching published wizard. Only the wizard
  requests native installation or activation. Decline and removal preserve the
  other channel's installation. Recording prompt history still requires its
  own consent. [Trace consent](0013-require-consent-for-all-trace-history.md).
- When both channels are active, give each supported submission one owner for
  prompt processing. In a joint rehearsal, count transformation calls across
  the plugin and proxy. Expect zero calls when a case requires refusal before
  processing (for example, an unavailable runtime), and exactly one for cases
  that require processing, including a rewrite that fails. A refusal before
  forwarding must leave the receiver empty. For delivery cases, verify one
  request with the expected bytes at the receiver. Also exercise a receiver
  that accepts the request and drops the response. The sender must report
  uncertain delivery and must not resend automatically.

## Consequences

Claude users can finish setup without administrator access. Standalone users
can install and update native software independently. Maintainers qualify the
core once per target and carry that evidence into both distributions. They
also own two update paths, including compatible upgrades and removing either
installation while the other remains usable. [Installation walkthrough](../usage.md#installation).
