# Savior

<img src="docs/assets/savior.png" width="180" alt="Savior golden sparkle">

**Keep your mood to yourself.**

Savior is a local privacy tool for AI prompts. Its purpose is to help you send
the task without sharing every moment of frustration that came with it.
Emotional privacy means choosing how much of your emotional expression leaves
your computer alongside an instruction.

## The first-release experience

Savior's first-release contract combines two local edits: mask each detected
profane word with the same cartoon-symbol sequence, `@#$%!`, and neutralize
nonessential emotional commentary. Keep the facts, urgency, criticism, and
instructions the AI needs to do the work.

```text
You write:    Fix this fucking timeout. Keep the test.
You send:     Fix this @#$%! timeout. Keep the test.

You write:    I'm furious this failed again. Fix the timeout.
You send:     This failed again. Fix the timeout.
```

These synthetic examples define required behavior; they are not results from
a qualified release. Emotion that belongs to the task, such as “write a furious
character,” must stay. Code, quotations, and other protected text must stay.
Ambiguous edits must stop the submission for you to resolve.

The quality-of-service requirement is **p99 < 50 ms** for the complete local
submission filter, including cold runtime and model initialization, on each
advertised platform's declared reference hardware. The evaluation ceiling is
**20,000 tokens**, estimated from a 5,000-word English essay × roughly 1⅓ tokens
per word × 3. [The release contract](docs/adr/0016-local-emotional-privacy.md)
defines counting and measurement; this is not an achieved performance claim.

## Get started

**Savior is unreleased.** The source build provides local detection, span
replacement, inspection, and a Claude Code adapter. Individual-word masking,
contextual emotional neutralization, and the latency gate still need
implementation and qualification. You can
[build and try the development version](CONTRIBUTING.md#development).
Intended release targets are Apple silicon macOS, Windows x64, and GNU/Linux
x64 or ARM64. [Release readiness](docs/release-readiness.md) owns the gates.

After setup, open `/savior` in Claude Code to check that it is ready. The
[usage guide](docs/usage.md) covers settings, troubleshooting, and the future
mod installation path. Claude's CLI calls mod packages `plugins`.

## See what changed

Open `/savior` to inspect the latest original and replacement. For a live
two-terminal demo, start this from your built source checkout in the second
terminal, then submit prompts in Claude Code using the same profile:

```sh
node bridge/cli.mjs watch
```

The default view shows the flagged phrases. Choose `--view span-diff` for
before/after edits or `--view prompt-diff` for the full prompt with edits.
The feed keeps no history; `Ctrl+C` stops it.
[Inspection and optional saved history](docs/inspection.md) explains the choices.

## Why emotional privacy

A task can be useful to an AI service without every expression of frustration
being useful to you to disclose. You may want less personal expression available
for retention, model training, profiling, or marketing. Savior starts with
reducing what you submit. This motivation does not establish that a particular
provider sells prompts or uses every request for training.

Anonymity is a broader goal. Cartoon symbols can still convey frustration;
masking words cannot establish emotional anonymity. Savior does not hide your
account, IP address, identity, or all emotional signals. The AI service receives
the resulting submission. [The privacy guide](docs/privacy.md) explains the
design and its boundaries.

Inference stays offline after setup. Processing failures block supported
submissions; original text is never a fallback. Full-text recording is off by
default and requires separate consent. The Claude Code adapter covers supported
prompt-box submissions, with other origins, host telemetry, voice uploads, and
other plugins outside that boundary.

## Learn more

- [Everyday use and settings](docs/usage.md)
- [Watch and inspect replacements](docs/inspection.md)
- [Evidence and limitations](docs/evaluation.md)
- [Build, contribute, or extend Savior](CONTRIBUTING.md)
- [Privacy, anonymity, and cultural context](docs/privacy.md)
- [Get help](https://github.com/yourmoodai/savior/issues)

Savior is open source under [AGPL-3.0-or-later](LICENSE).
