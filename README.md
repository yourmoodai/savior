# Savior

<img src="docs/assets/savior.png" width="96" alt="Savior golden sparkle">

Savior lets you edit what an AI service learns from the way you phrase a task.
It processes the prompt on your machine before a supported client submits it.
You can inspect which words changed and what Savior returned to the client.

**Savior is in development.** You can build the Rust command-line tool, try the
Claude Code integration, and run an explicit local proxy today. The public
plugin and standalone installers are planned releases. [Build from source](CONTRIBUTING.md#development).

## Choose how to use Savior

| If you want to… | Planned installation path |
| --- | --- |
| Use Savior in the Claude Code prompt box | Start with the **Claude plugin**. Its guided setup installs the local runtime, checks readiness, and lets you stop there. |
| Run the monitor and proxy independently of Claude | Download the **standalone Savior installer** from GitHub Releases. Its wizard sets up the software and requests the operating-system permissions for the components you choose. |

You can start with the plugin and add the monitor and proxy later. The plugin
walkthrough offers the same native installer that standalone users download.
Each channel pins a built version of the same prompt-processing core.
[Installation walkthrough](docs/usage.md#installation) · [Release design](docs/adr/0018-separate-installation-channels.md).

## Try the core from source

After building Savior and fetching the pinned model, run this synthetic example
from the repository root on macOS or Linux. The example selects its own
replacement marker. [Development setup](CONTRIBUTING.md#development).

```sh
printf '%s\n' '{"version":1,"text":"You idiot, do not delete the test."}' |
  SAVIOR_MODEL_DIR=.cache/models/mudes-en-base SAVIOR_REPLACEMENT_STRATEGY=fixed_phrase \
  SAVIOR_REPLACEMENT='[redacted]' \
  ./target/release/savior rewrite
```

```json
{"replacement_count":1,"status":"rewritten","text":"You [redacted], do not delete the test.","version":1}
```

The command reads JSON from standard input and writes the result to standard
output. In Claude Code, open `/savior` to inspect the most recent edit. With
the explicit proxy, each participating client must connect to the gateway.
[Inspect an edit](docs/inspection.md) · [Try the proxy](docs/network.md).

## What stays private

Inference runs locally after setup. A processing error blocks a supported
submission. Full-text history starts off and requires separate consent. Your
AI service still receives the edited prompt and can associate it with your
account. Other plugins, voice uploads, and client telemetry have their own
paths. [Privacy and coverage](docs/privacy.md).

The first release must mask each detected profane word with `@#$%!`, neutralize
incidental emotional commentary, and preserve facts, urgency, criticism, and
emotion that belongs to the task. The source build demonstrates span
replacement. Individual-word masking, contextual rewrites, and the
cold-inclusive p99 target of under 50 ms through 20,000 input tokens still need
implementation or qualification. [Release readiness](docs/release-readiness.md).

[Contribute](CONTRIBUTING.md) · [Evaluation results](docs/evaluation.md) ·
[Report an issue](https://github.com/yourmoodai/savior/issues) ·
[AGPL-3.0-or-later](LICENSE)
