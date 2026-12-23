# Verify Savior

Savior has no published binary release. Treat an unsolicited installer as unverified.

## Build the command-line tool

Use a clean checkout of this repository. On macOS or Linux with Rust, Python 3
and a C/C++ toolchain installed, run these commands from the repository root.
Setup downloads dependencies and model files.

```sh
cargo build --locked --release -p savior-cli --bin savior
python3 bin/detector.py
```

See [development setup](../CONTRIBUTING.md#development) for the Claude Code adapter.

## Inspect an edit

After setup, run this synthetic input from the source root.

```sh
printf '%s\n' '{"version":1,"text":"Fix this damn timeout. Keep the test."}' |
  SAVIOR_MODEL_DIR=.cache/models/mudes-en-base \
  SAVIOR_REPLACEMENT_STRATEGY=fixed_phrase \
  SAVIOR_REPLACEMENT='[redacted]' \
  ./target/release/savior rewrite
```

Look for `Fix this [redacted] timeout. Keep the test.` in the result.
Repeat with networking disabled after setup. This exercises the local CLI.
A separate test is needed for each host, integration and network route.
The Claude Code integration can show the latest edit with `/savior`.
Saving history requires separate consent. Saved records may include originals.

## Check a release

For a future plugin ZIP using the current release format, download the ZIP,
`release-envelope.json` and `release-envelope.sig` into a clean directory.
Obtain the publisher's Ed25519 public key as `publisher.pem` and confirm its
fingerprint independently. A key supplied alongside the download is
insufficient on its own. Verify the envelope with OpenSSL 3.

```sh
openssl pkeyutl -verify -pubin -inkey publisher.pem -rawin -in release-envelope.json -sigfile release-envelope.sig
```

Stop if verification fails. Open the verified JSON and check that `version`
and `revision` match the release you intended to install. Find the exact ZIP
filename under `assets`. Run `shasum -a 256` followed by that ZIP's filename
and compare the full digest with its value in `assets`. Stop if any item
is missing or differs. Check other downloaded assets the same way before
using them. The separate `SHA256SUMS` file covers only the plugin ZIP.

Compare the included dependency inventory, license and notices with the
matching source archive. Review the build scripts before running them.
Build in a disposable environment using the pinned Rust toolchain and lockfile.
Compare outputs on the same target. A signature identifies a key and protects
file integrity. It cannot establish what a program does. Investigate any
difference before trusting a build.

## Inspect the executable

Use `file savior` and `otool -L savior` on macOS or `readelf -d savior` on Linux
to inspect its format and libraries. To examine a local copy in Ghidra,
create a local project, import the executable, open CodeBrowser, run analysis,
then select a function in the Symbol Tree and view the Decompiler window.
Compare the reconstruction with the matching Rust source. Optimizations
can obscure names and control flow. Repeat the example in an isolated
environment and inspect outbound connections with your OS network monitor.
A single test cannot establish behavior for other inputs or clients.

[Savior](https://github.com/yourmoodai/savior) by Adam Williams and yourmood.ai.

## Optional filters

Follow the [filter verification guide](filters.md) for developer builds. Inspect the selected library separately from the CLI.
