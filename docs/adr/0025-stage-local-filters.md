# 25. Stage optional detectors in a local worker

## Status

Proposed. This adds a developer experiment alongside ADRs 1, 2, 16 and 18.

## Context

An independent detector needs a stable interface without access to host editing
authority. A Rust trait object cannot serve as a stable cross-compiler ABI.
Loading a library directly into the CLI would share its crash domain.

## Decision

Keep the public harness, system integration and built-in detector available
under the existing terms. A separately built CLI can launch a worker to call
a versioned C table. The worker returns scored byte ranges. The Rust host
decides whether and how to edit. See the [developer guide](../filters.md).

```mermaid
flowchart LR
  CLI --> Builtin
  CLI --> Host --> Worker --> Library
  Host --> Validation
  Builtin --> Validation
```

```mermaid
sequenceDiagram
  CLI->>Host: Explicit filter selection and request
  Host->>Worker: Bounded input frame
  Worker->>Library: Detect
  Library-->>Worker: Candidate ranges
  Worker-->>Host: Bounded response frame
  Host-->>CLI: Checked result or refusal
```

```mermaid
stateDiagram-v2
  Selected --> Verified
  Selected --> Refused
  Verified --> Loaded
  Verified --> Refused
  Loaded --> Processing
  Processing --> Refused
  Processing --> Validated
  Validated --> Finished
  Validated --> Refused
```

## Invariants and abstention

Never discover libraries automatically, log drafts, send requests externally,
or fall back to the original on error. Preserve protected text. A failed
load, deadline, invalid frame or invalid span ends the request. ADR 24
grants no new authority to this worker. Existing installed channels do not
activate the experiment.

## Consequences

One-shot workers add startup cost and isolate crashes. They do not prevent
native code from accessing user resources. No timing qualification or
distribution permission follows from interface compatibility. Evaluate
license compatibility, native signing and installed-host behavior separately.
