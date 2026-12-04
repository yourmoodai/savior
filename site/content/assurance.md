+++
title = "The interception boundary"
description = "What Savior tests in Claude Code: emotional-privacy requirements, current span replacement, blocked failures, latency gates, and anonymity limits."
template = "page.html"
+++
Savior's purpose is emotional privacy. Its first-release contract masks each
detected profane word with `@#$%!` and neutralizes nonessential emotional
commentary while preserving facts, instructions, urgency, criticism, and emotion
needed by the task. Unsafe or ambiguous edits must refuse.

The source build currently replaces detected spans locally before supported
Claude Code prompt-box submissions continue. If replacement fails, it stops
that submission. Text outside validated spans stays as written. This does not
establish individual-word selection or contextual emotional neutralization.

## First-release gates

The complete local submission filter must achieve **p99 &lt; 50 ms**, including
cold runtime and model initialization, through **20,000 input tokens**. That
ceiling estimates a 5,000-word English essay × roughly 1⅓ tokens per word × 3;
qualification must pin the evaluation tokenizer. Each advertised platform needs
declared reference hardware and separate cold/warm and input-size results,
including full-size prompts without truncation or bypass. Initial installation
downloads are outside submission timing. Fast refusal cannot qualify valid input.
No current measurement qualifies this gate.

Anonymity is a broader goal. Savior does not hide your account, IP address,
identity, or all emotional signals. Symbols can reveal that a word was masked;
remaining context can still express frustration. Tests of exact edits do not
prove resistance to profiling, mood inference, or re-identification.

**Savior is unreleased.** Controlled tests cover the supported submission path.
They do not establish that every route through Claude Code keeps original text
away from Anthropic. The details below explain what is tested and what remains open.

## What the implementation covers

| Path | Current boundary |
| --- | --- |
| Ordinary prompt-box submission | Local replacement before the continuation runs |
| Replacement error or unavailable runtime | Submission is blocked |
| Slash commands and other input origins | Bypass the replacement handler |
| Disabled or unloaded mod | No interception guarantee |
| Host telemetry, voice uploads, other extensions | Not established by the submission handler |

Unmatched text is deliberately preserved. An unchanged result can therefore be
correct. The important distinction is whether text passed through the supported
processing path and whether a phrase selected for replacement escaped unchanged.

## How we test it

The installed-client harness sends synthetic prompts to a loopback HTTP receiver.
It checks the decoded request for expected replacement text and rejects the
original marked phrase anywhere in the captured payload. It also tests protected
text, missing models, malformed output, worker exit, and recovery. An immediate
timeout response and a worker that actually reaches the 45-second process
deadline are separate cases.

The release gate distinguishes an unmodified candidate from a complete disposable
copy with injected failures. Both identify their archive, client, model, and
harness. Source-checkout runs support development; they do not qualify a release.

These observations concern requests that reach that receiver. They do not observe
every possible host destination. The harness disables nonessential host traffic
for isolation; that is a test condition, not proof of ordinary host behavior.
Mocked handler tests separately cover malformed results, cancellation, concurrent
submissions, and failure recovery. Passing those tests proves handler behavior,
not network coverage.

The current development adapter targets Claude Code 2.1.322. A loaded adapter
refuses supported submissions on unknown versions. A future release may select
different adapters for different Claude APIs. If an API change prevents the mod
from loading, its guard cannot run; installation alone is not evidence of protection.

Qualification tracks stable releases from a rolling 90-day window on macOS ARM,
Linux x64, and Windows x64. That is the assessment policy, not a claim that every
version is supported. Each release must list passing versions and visible gaps;
newly discovered clients do not enter the support list automatically.

## What still blocks a stronger claim

Which client versions and platforms have qualified release artifacts? Can
original text leave through a route outside the submission handler? These remain
separate questions from whether a local replacement is correct.

Release evidence must identify the exact client version and platform, demonstrate
the installed artifact, and observe supported success and failure paths. Broader
claims also require independent observation or containment of every outbound
route, including telemetry, retries, redirects, startup, voice, and bypasses.

A development network gateway can rewrite supported API requests when explicitly
configured as a proxy. It does not enforce system-wide routing or prevent direct
connections. The macOS relay candidate has been compiled but is not activated;
no real client has qualified network coverage. See the
[network implementation status](https://github.com/yourmoodai/savior/blob/main/docs/network.md#implementation-status)
for the remaining enforcement and release gates. This work does not establish
complete protection.

Savior’s inference works offline after setup. The hosting provider still handles
requests for this website, and your chosen AI service receives submitted text.
The resulting text remains available to the AI service; local editing cannot
control its downstream use. Desire to limit training, profiling, or marketing
exposure is a design motivation, not evidence about a provider's practices.

[Inspect the handler](https://github.com/yourmoodai/savior/blob/main/hooks/register.tsx),
[read the host test](https://github.com/yourmoodai/savior/blob/main/scripts/test-installed-mod.py),
or [build from source](https://github.com/yourmoodai/savior/blob/main/CONTRIBUTING.md#development).
