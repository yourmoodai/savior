+++
title = "What Savior covers"
description = "What Savior tests in Claude Code, when a submission stops and what your AI service can still see."
template = "page.html"
+++
**Savior is in development.** On supported Claude Code prompt-box
submissions, the filter can replace selected text locally before the host
continues. It leaves the surrounding text unchanged. If nothing matches,
the entire draft can go through unchanged.

A detector can miss a phrase or remove something important. For example,
the word “stale” in “Refresh the stale cache” helps identify the problem.
An edit that drops it can change the task. Savior cannot verify your intent.

## When a submission stops

If the filter fails while handling a supported submission, it blocks that
attempt. It does not automatically retry with the original text. A separate
“send original once” option requires a qualified plugin and your explicit
choice. That action sends the original text without filtering.

If the host reports that delivery is uncertain, check the conversation before
retrying. The service may already have received the message.

## Where the filter applies

| Path | What to expect |
| --- | --- |
| Supported Claude Code prompt box | Local filtering when the integration is active |
| Slash commands, other input paths or an unloaded plugin | The original text can bypass filtering |
| Voice input, telemetry and other extensions | Outside the prompt filter’s coverage |
| Development proxy | Only configured clients and supported requests pass through the filter. Direct connections remain possible. |

## What stays visible

The host has your original draft. After setup, detection runs offline.
Your AI service receives the submitted text and can associate it with your
account. A replacement and the words around it can still reveal your tone.
Savior does not make you anonymous or prevent profiling across conversations.

You can inspect the latest edit locally. Saving full-text history requires
separate consent. See [local inspection](https://github.com/yourmoodai/savior/blob/main/docs/verify.md#inspect-an-edit)
for an example of what changes.

## What we test

We use synthetic prompts and a local test receiver to check which text
arrives on supported paths. Tests cover successful edits, protected text
and failures such as a missing model. They cannot establish what every
client version sends to other destinations.

The development build does not establish release performance or support
for every client. [Verify a build](https://github.com/yourmoodai/savior/blob/main/docs/verify.md)
or [build from source](https://github.com/yourmoodai/savior/blob/main/docs/verify.md#build-the-command-line-tool).
