# Using Savior

Savior's purpose is emotional privacy: send the task while reducing personal
emotional expression disclosed to an AI service. Its first-release contract
combines individual-word cartoon masking with local neutralization of
nonessential emotional commentary. [The privacy guide](privacy.md) explains
what this can protect and how it differs from anonymity.

The source build supports local span replacement and inspection. The complete
first-release behavior and latency gate still need implementation and
qualification. Development settings below do not establish that contract.

## Installation

**Savior is in development.** To use it today, follow the
[source setup](../CONTRIBUTING.md#development). The walkthrough below describes
the planned production channels. Public plugin and wizard downloads are pending.

### Start in Claude Code

1. Once the stable marketplace release is available, add its feed and install
   the plugin in the Claude profile you normally use.

   ```sh
   claude plugin marketplace add https://raw.githubusercontent.com/yourmoodai/savior/marketplace/marketplace.json
   claude plugin install savior@yourmood.ai
   ```

2. Open `/savior`. First activation sets up ordinary per-user files, downloads
   the matching runtime and model, verifies the signed inventory, and checks
   readiness. When the local filter is ready, you can use it in the prompt box.
   If setup fails, reopen `/savior` to retry.
3. Choose whether to add the standalone monitor and proxy. You can skip this
   step and keep using the plugin. When a compatible native installer is
   available, choosing it opens the same installation wizard described below.
   You can also download it later.

### Install the standalone software

1. When your platform is supported, choose the installer for your OS and
   architecture from the versioned [GitHub Releases](https://github.com/yourmoodai/savior/releases)
   page. You can start here independently of Claude Code.
2. On macOS, open the signed and notarized `.pkg`, opening its `.dmg` first
   if it ships in a disk image. On Windows, run the signed installer `.exe`.
3. Use the wizard to install the monitor and proxy. If you choose native
   routing, review the platform's approval prompt. Until the OS grants approval,
   the wizard must show that routing is inactive. Full-text history is a
   separate choice and starts off.
4. Open the monitor to check which components are active. If you use the
   plugin too, `/savior` reports its prompt-box readiness independently.

The Apple silicon routing prototype and explicit proxy are available for
development. Windows native routing and a Linux standalone installer still
need implementation. [Current network support](network.md#implementation-status)
and the [release design](adr/0018-separate-installation-channels.md) describe
the platform boundaries.

## Everyday use

Type into the Claude Code prompt box and submit as usual. The development
detector selects ranges of text called spans. Replacement changes those spans
and preserves everything outside them. Selection in this build does not
establish individual profane-word boundaries or contextual emotional privacy.
Slash commands and submissions originating outside the prompt box bypass this
integration.
Claude Code owns the prompt box. In the macOS arm64 rehearsal, Claude Code
2.1.322 restored the refused draft. Check the prompt box before retrying.
[Draft recovery evidence](evaluation.md#claude-21322-interception-check).
Once Claude Code registers Savior’s prompt handler, the handler checks the
client version against its adapter catalog and refuses unrecognized versions.
If a client upgrade prevents the plugin from loading or the handler from
registering, prompts can leave unfiltered.
From a source checkout, `npm run check:claude` reports the matching adapter without
installing anything. See the [adapter contract](adr/0001-local-span-replacement.md#client-api-compatibility)
for compatibility qualification and its limits.

Open `/savior` to see the latest original and replacement. That inspection
does not add either text to model context and is cleared when the session starts
or ends. The [inspection guide](inspection.md) covers live terminal viewing and
optional saved records.

### Choose a replacement

The release default must mask each profane word with `@#$%!` and neutralize
nonessential emotional commentary while preserving facts, instructions, urgency,
criticism, and task-relevant emotion. Ambiguous edits must refuse. See
[ADR 16](adr/0016-local-emotional-privacy.md).

To try a consistent cartoon marker in the development build, set both variables
before launching Claude. On macOS/Linux:

```sh
export SAVIOR_REPLACEMENT_STRATEGY=fixed_phrase
export SAVIOR_REPLACEMENT='@#$%!'
```

On PowerShell:

```powershell
$env:SAVIOR_REPLACEMENT_STRATEGY = 'fixed_phrase'
$env:SAVIOR_REPLACEMENT = '@#$%!'
```

Use single quotes to keep the symbols literal in the shell. These settings
change the marker on detected spans; they do not implement individual-word
selection or emotional neutralization. Explicit configuration is required for
this preview; do not rely on an unconfigured development build's marker.

For a custom phrase, select `fixed_phrase` before launching Claude Code. On
macOS/Linux:

```sh
export SAVIOR_REPLACEMENT_STRATEGY=fixed_phrase
export SAVIOR_REPLACEMENT="please"
```

On PowerShell:

```powershell
$env:SAVIOR_REPLACEMENT_STRATEGY = "fixed_phrase"
$env:SAVIOR_REPLACEMENT = "please"
```

To remove spans explicitly, set `SAVIOR_REPLACEMENT_STRATEGY=omit` and unset
`SAVIOR_REPLACEMENT`. In PowerShell, set
`$env:SAVIOR_REPLACEMENT_STRATEGY = 'omit'` and run
`Remove-Item Env:SAVIOR_REPLACEMENT -ErrorAction SilentlyContinue`.
Omission cannot be combined with a custom phrase. Custom phrases must contain
1–80 characters, include non-whitespace text, and contain no control characters.
Neither optional setting establishes emotional anonymity.

### Quality of service

The release contract requires **p99 < 50 ms**, including cold runtime and model
initialization, across the complete local submission filter. Its evaluation
ceiling is **20,000 input tokens**, estimated as 5,000 English words × roughly
1⅓ tokens per word × 3. Each advertised platform needs declared reference
hardware, a pinned evaluation tokenizer, complete input coverage, and separate
cold and warm qualification. Setup downloads are outside submission timing.
No current build is qualified against this gate; see
[release readiness](release-readiness.md).

## User directories

On macOS and Linux, Savior honors these XDG directory variables:

| Content | Variable | Default |
| --- | --- | --- |
| Downloaded models and cached runtimes | `XDG_CACHE_HOME` | `$HOME/.cache` |
| Consented trace state | `XDG_STATE_HOME` | `$HOME/.local/state` |
| Worker and live-view sockets | `XDG_RUNTIME_DIR` | Private, profile-specific directory under `/tmp` |

Cache and state directories contain a `savior` subdirectory. Unset, empty, or
relative XDG values use the defaults; a required home directory must be absolute.
An absolute runtime directory must already exist, belong to the current user,
and have mode `0700`. Unsafe runtime directories are rejected. Long socket paths
use the bounded private `/tmp` fallback so deeply nested profiles still work.
An inaccessible selected cache or state location reports an error instead of
writing somewhere else.

`SAVIOR_MODEL_DIR` remains an explicit, validated model override. The signed macOS
runtime stays inside its plugin bundle; directory settings do not relocate it.
Windows retains per-user caches and state under `LOCALAPPDATA`.

Settings remain environment variables. Savior does not currently read a settings
file from `XDG_CONFIG_HOME` or user data from `XDG_DATA_HOME`. `CLAUDE_CONFIG_DIR`
continues to identify Claude's profile; XDG variables do not relocate that host
profile or migrate existing personal-review metrics and consent. Trace recording
still requires its separate opt-in. Choose directory overrides before launching
Claude; stop existing sessions before changing them.

## Privacy and limits

The original text exists in the host's prompt box and the local processing
path. When Savior successfully processes a supported submission, its adapter
passes on the rewritten text. A processing failure blocks that submission;
there is no automatic fallback that forwards the original. The plugin's
separate `send original once` action requires explicit consent and installed-host
qualification before activation. Gateway overrides remain unavailable.
[Blocked-submission recovery](inspection.md#recover-a-blocked-submission).

Savior's inference stays offline. Model and runtime downloads happen during
setup. Savior does not log original prompts; full-text persistence requires
separate opt-in [inspection recording](inspection.md#saved-history).
Live watching and personal-review metrics do not enable that recording.
Redirecting watcher output, terminal recording, exports, and backups can create
copies outside Savior's retention controls.

Claude Code owns the prompt box. Savior cannot prove the absence of host
telemetry, other plugin behavior, crash reports, terminal capture, or voice
uploads before filtering. Disabling or bypassing the plugin bypasses its
protection. The development proxy processes supported requests from clients
explicitly configured to use it. The macOS routing prototype awaits installed
tests, and system-wide enforcement still needs implementation.
[Gateway support and limits](network.md#implementation-status).

Detection can miss unwanted language or flag harmless wording. Its English
social-media training does not establish accuracy for every language or coding
context. Conflicts with protected code, quotations, paths, URLs, or technical
literals stop the submission for you to resolve. Replacing spans cannot
establish anonymity or hide every emotional signal.

### Emotional privacy and anonymity

You may want less personal expression available for retention, training,
profiling, or marketing. Savior's design reduces submitted information; it
cannot control what the provider does with resulting text. This motivation does
not establish that a provider sells prompts or trains on every request.

The AI service still receives the task and normal account and connection
information. Names, identifying details, and emotional cues can remain. Savior
does not hide your identity, account, or IP address. Anonymity is a goal requiring
separate coverage and evidence. [The privacy guide](privacy.md) owns the boundary.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Savior is not ready | Open `/savior` and retry setup. For a source build, run `node bridge/cli.mjs doctor` with your model configured. |
| Unsupported Claude client | Use a Savior adapter qualified for that client version. A client upgrade can require a new adapter; do not assume a loaded package is compatible. |
| Submission is blocked | Review the draft, resolve protected-text conflicts or configuration errors, then resubmit. A failed older submission will not overwrite a newer draft. |
| No events in the watcher | Use the updated plugin and the same `CLAUDE_CONFIG_DIR` in both terminals. Only new successful rewrites with replacements appear. |
| A recording gap | Filtering and recording are independent. The edit may have succeeded even though an inspection record could not be saved. |
| Downloaded runtime cannot start | Follow the [setup recovery guide](releases.md#setup-recovery); keep operating-system protections enabled. |

## Personal review

Personal review is off until enabled in `/savior`. Live metrics observe
processed prompt input; history access starts a separate scan of the active
`CLAUDE_CONFIG_DIR` profile. Sampling is local and bounded. Disabling,
cancelling, or deleting review discards queued text.

The private metrics store retains counts, proportions, confidence, categorical
judgments, and provenance hashes for 30 days. It excludes originals,
replacements, excerpts, titles, and judge explanations. Exports are user-managed
copies. History does not prove authorship or recover wording replaced before
submission. A missing judge leaves an observation unresolved.
[Reading the evidence](evaluation.md) explains these distinctions.

## Advanced settings

Set these before starting Claude. Invalid options fail explicitly.

| Variable | Meaning |
| --- | --- |
| `SAVIOR_REPLACEMENT_STRATEGY` | Development setting: select `fixed_phrase` explicitly for a marker; `omit` removes selected spans |
| `SAVIOR_REPLACEMENT` | Explicit marker such as `'@#$%!'`; incompatible with `omit`; preview configuration does not implement the full release default |
| `SAVIOR_MODEL_DIR` | Optional absolute model path; required for source CLI processing |
| `SAVIOR_DETECTOR` | `bert` by default; `lexical` is experimental |
| `SAVIOR_THRESHOLD` | Optional threshold, greater than zero and at most one |
| `SAVIOR_POLICY` | `offensive_spans` by default; `directed_abuse` needs a matching head |
| `SAVIOR_JUDGE_CONFIG` | Optional prepared local `judge.json` after review is enabled |
| `CLAUDE_CONFIG_DIR` | Claude profile shared by the plugin, watcher, and inspection tools |
| `LOG_LEVEL` | `silent` suppresses processing diagnostic codes |

Library interfaces and versioned CLI requests are documented in
[Contributing](../CONTRIBUTING.md#library-and-cli-contract).

## Optional filters

The built-in filter requires no extension. [Local developer experiments](filters.md) are separate from installed channels.
