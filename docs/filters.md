# Try a local detector you trust

The normal build uses the built-in AGPL filter. This experiment runs a
native library on a synthetic request. The library sees the whole input and
can use your operating system permissions. Use disposable data. The worker
is not a security sandbox.

## Build and run

From the repository root with the documented Rust toolchain and Python 3,
run the following in Bash (Git Bash on Windows).

```bash
cargo build --locked --release -p savior-cli -p savior-filter-host --features savior-cli/filter-staging --bin savior --bin savior-filter-host
python3 crates/filter-host/tests/conformance.py target/release/savior
case "$(uname -s)" in
  Darwin) suffix=dylib ;;
  Linux) suffix=so ;;
  MINGW*|MSYS*) suffix=dll ;;
  *) exit 2 ;;
esac
rustc --edition=2024 --crate-type=cdylib crates/filter-host/fixtures/example.rs -o "target/example.$suffix"
printf '%s' '{"version":1,"text":"Keep sample intact."}' | target/release/savior filter development "$PWD/target/example.$suffix"
```

Use the `.exe` suffix on Windows for the Python test. For a debug build omit
`--release` and use `target/debug`. Measure peak resident memory with
`/usr/bin/time -v` on Linux, `/usr/bin/time -l` on macOS or Process Explorer
on Windows, observing the worker separately. Selection lasts one invocation.
Run the ordinary `rewrite` command to use the built-in filter. Remove your
local example library when finished. No installation channel is modified.

## Implement version 1

Use the [C header](https://github.com/yourmoodai/savior/blob/main/crates/filter-host/include/savior_filter.h) or
[Rust layout](https://github.com/yourmoodai/savior/blob/main/crates/filter-host/src/abi.rs). Export `savior_filter_v1`
with C calling convention and a static table. Use version 1 and capability 1 for span replacement. On the four 64-bit targets the table is 40 bytes and each candidate
is 12 bytes. The worker creates one non-null instance, calls detect once
and destroys the instance before unloading. On failed creation release
any partial allocation yourself. Return zero for success.

Input is borrowed UTF-8, at most 64 KiB. Write at most the supplied capacity
of half-open UTF-8 byte ranges with finite scores from 0 to 1. Set the count
even on an empty match. Never retain pointers or unwind through C. The
host applies its existing protected-range rules and fixed replacement at
threshold 0.5 for capability 1.

For individual word masks, declare capability 2 and append `mask-word` after
the development path or staging digest. Return disjoint whole words with
score 1. Each becomes `@#$%!` while punctuation and spacing stay intact.
A capability mismatch or invalid selection fails the entire request.
The example only recognizes the synthetic marker `sample`.

The worker uses a four-byte little-endian length followed by raw input or
a JSON span array, then EOF. Output is bounded at 8 MiB. A five-second
worker timeout is a failure guard. It does not qualify interactive latency.

## Inspect a build

Compare the exact path and SHA-256 with a trusted inventory before execution.
Use `shasum -a 256`, `sha256sum`, or `Get-FileHash`. Inspect exports and
dependencies with `nm -gU` and `otool -L` on macOS, `readelf -Ws -d` on
Linux, or `dumpbin /exports /dependents` on Windows. Inspect loaded modules
using `vmmap`, `/proc/PID/maps`, or Process Explorer during a controlled run.
Never disable system signing protections. The parent copies the library into a private temporary directory. The
worker verifies that snapshot before loading it. Bundle dependencies into
the library or use system libraries. Sibling libraries at the original
path are unavailable. Use a trusted temporary directory and account.
A missing companion returns `filter_host_unavailable` in the JSON error.
A digest alone cannot establish
authorship or source equivalence. The staging command takes a verified
inventory digest after the path. Do not treat it as an installer.

## Rights and availability

The harness, system integrations and built-in detector remain available
under [AGPL-3.0-or-later](../LICENSE), subject to existing component notices.
Future optional filters may be developed privately and offered separately
under commercial terms if rights and compatibility permit. No proprietary
filter is included or required here. The interface grants no special linking
exception. Check the terms and corresponding source obligations of the
whole distribution before sharing a bundle.
