# 3. Local network prompt gateway

Date: 2026-10-20

## Status

Accepted for development. A real Claude Code composer delivered a synthetic
submission through the explicit HTTPS proxy on Apple silicon. Native routing,
general client qualification and egress enforcement remain open. The
[network guide](../network.md#implementation-status) tracks those release gates.

## Context

A gateway receives a client's request before forwarding it to a provider.
Egress is traffic leaving the machine. A gateway can serve several clients
without changing their interfaces, but intercepting one path does not establish
control over every outbound route.

```mermaid
flowchart LR
    subgraph local["Local computer"]
        application["Application"]
        gateway["Local gateway"]
        core["Rust core"]
        relay["macOS relay candidate"]
    end
    application -->|explicit proxy| gateway
    gateway -->|prompt text| core
    core -->|processed text| gateway
    gateway -->|processed request| provider["AI provider"]
    application -.-> relay
    relay -. authenticated local TLS .-> gateway
```

Solid arrows show the explicit development proxy path. Dashed arrows show the
unactivated macOS routing candidate. Independent blocking is not depicted: it
remains unimplemented, so this diagram does not establish bypass resistance.

Host mods offer a smaller transport boundary but depend on host APIs. Debugging
proxies such as `mitmproxy` help inspect traffic, yet do not supply prompt-origin
qualification or persistent bypass resistance. Browser extensions cover browser
traffic rather than independent desktop clients. A native gateway broadens the
possible client surface at the cost of TLS, transport, and OS responsibilities.

## Decision

Use a shared Rust gateway built with Tokio, Hyper, and Rustls. It buffers a
supported request, extracts newly submitted user prompt text, calls the existing
Rust core, validates the reconstructed request, and only then forwards it.
History, instructions, tools, and attachments remain outside the transformation;
code and quotation protection retain [ADR 1's contract](0001-local-span-replacement.md).

The gateway owns TLS termination, upstream validation, HTTP structure,
compression, framing, streaming, and certificates. The core owns detection,
source offsets, protection, and replacement. Native companions own privileged
routing, blocking, and OS lifecycle; the gateway and detector run unprivileged.

The macOS relay authenticates the local gateway through TLS anchored to the
installation's CA before forwarding application TLS bytes. Its upstream
exemption requires the configured gateway's signed code identity.

### Observed explicit proxy delivery

On November 30, 2026, Claude Code 2.1.330 ran in a disposable profile with
the Savior plugin absent. In the direct control, a loopback HTTPS receiver
matched the original synthetic text. With `HTTPS_PROXY` set to the Rust
gateway, the receiver matched the enrolled edit from `idiot` to `colleague`,
including the surrounding Unicode text and the five-block message layout.
It found no original marker elsewhere in the rewritten body. An unchanged
canary also arrived intact. Each delivery produced one POST and a fresh
streamed receipt visible in the composer.

The client displayed a refusal for an unrelated prompt, ambiguous request,
wrong case identifier, protected span, detector failure and untrusted
upstream certificate. The receiver counted zero POSTs in each case and
eleven failed TLS handshakes in the certificate case. This run used a
configured client and a controlled receiver. The Moodring Network Extension
was inactive. A fresh build on December 1 reproduced all nine outcomes.
Both records identify the clean source revision, executables, commands and
per-case observations. [November 30 rehearsal](../evidence/2026-11-30-claude-proxy.json) ·
[December 1 rehearsal](../evidence/2026-12-01-claude-proxy.json)

On December 2, curl 8.19.0 sent the same synthetic message layout over
HTTPS. The receiver matched the original text in the direct control and the
edited and unchanged text in the two successful proxy cases. Curl read all
three streamed receipts. The six refusal cases produced zero receiver POSTs.
This exercises an HTTP client configured to use the gateway independently of
an agent or plugin. [Curl rehearsal](../evidence/2026-12-02-curl-proxy.json)

### Native pilot

Moodring targets a single synthetic composer submission at a dedicated receiver.
The app supplies a case identifier and policy. The relay matches the flow’s
audit token to the pinned client code identity. Rust selects a user text token
only when the enrolled canary occupies the qualified position in the request.

```mermaid
sequenceDiagram
    participant C as Claude Code
    participant E as macOS relay
    participant G as Local Rust gateway
    participant D as Offline detector
    participant R as Independent receiver
    C->>E: TLS stream for pilot receiver
    E->>G: Relay encrypted stream over authenticated local TLS
    G->>D: Selected synthetic prompt in memory
    D-->>G: Protected spans and replacement result
    alt Exact enrolled edit or unchanged canary
        G->>R: Reconstructed request over validated upstream TLS
        R-->>C: Streamed case receipt through gateway and relay
    else Unsupported shape or processing failure
        G-->>C: Refusal through relay
    end
```

Plaintext exists in the composer and local gateway. The receiver sees what the
gateway sent. The relay transports encrypted bytes. A local protocol rehearsal
can establish request fidelity before native activation. A clean-machine
receiver observation with explicit proxy settings absent establishes delivery
for the tested native route. Companion distribution is a separate
[deferred decision](0015-distribute-the-moodring-pilot.md).

## Invariants & Abstention

- Preserve supported non-text fields. Never apply source offsets to serialized
  HTTP or JSON bytes.
- Withhold unsupported or ambiguous requests, protected-span conflicts, and
  processing failures. Transport failures never trigger original-text retries.
- Demonstrate compatibility with real clients. Synthetic canaries and an
  independently controlled receiver must observe transformed supported requests.
- Before advertising support, qualify request fidelity, transport behavior,
  certificate trust, and proxy lifecycle through the
  [release gates](../network.md#remaining-release-gates).
- Interception does not prove complete coverage. Stronger egress claims require
  independent bypass resistance, authenticated privileged control, lifecycle
  containment, and platform-native tests.

## Consequences

The gateway can reuse one transformation core across transports, but must track
provider formats, HTTP versions, QUIC or opaque traffic, trust configuration,
routing changes, privileges, and OS updates. Client support and bypass resistance
require separate evidence; neither follows from a correct local replacement.

### Open questions

Which client request formats can be reconstructed without changing their
meaning? Which platform controls can contain alternate outbound routes? Those
questions need client and platform evidence before support can be advertised.

The [network guide](../network.md) owns setup and implementation limits;
[ADR 2](0002-release-and-quality-evidence.md) distinguishes observed delivery
from claims about all traffic leaving the host.
