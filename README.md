# Savior

<img src="docs/assets/savior.png" width="96" alt="Savior golden sparkle">

**Does AI need to know how you feel?**

You want help figuring out why a test keeps timing out. You might prefer
to keep your frustration to yourself.

Savior runs on your computer. It can replace words like “damn” before
Claude Code sends your prompt to the AI service.

| You type | One result with a custom marker |
| --- | --- |
| Fix this damn timeout. Keep the test. | Fix this [redacted] timeout. Keep the test. |

**In development.** Free to build from source. No Savior account.
The filter runs offline after setup. There is no published installer yet.

The harness, system integrations and built-in filter are open source.
You can also [test your own detector](docs/filters.md) in a separate
developer build. Future optional filters may have separate terms.

## Try it

[Build from source](docs/verify.md#build-the-command-line-tool) and
[run the example](docs/verify.md#inspect-an-edit) without sending a prompt to a provider.
In the Claude Code integration, use `/savior` to compare the latest edit.

## What can go wrong?

The filter can miss a phrase or change a useful detail. An unchanged draft
can go through. A processing failure blocks that supported attempt. Where
available, choosing to send the original once shares it unchanged.
Your AI service still receives the submitted text and can associate it with
your account. Other extensions, voice input and telemetry have separate paths.

[Coverage and limits](https://savior.yourmood.ai/assurance/) ·
[Verify a build](docs/verify.md) · [License](LICENSE) · [Notices](NOTICE)

## Community

[Report a bug](https://github.com/yourmoodai/savior/issues) with a made-up
example. Keep real prompts, logs and credentials private.
[Report security problems privately](https://github.com/yourmoodai/savior/security/advisories/new).

[Savior](https://github.com/yourmoodai/savior) by Adam Williams and yourmood.ai.
