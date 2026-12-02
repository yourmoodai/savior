# Moodring macOS pilot

Moodring exercises one synthetic submission from Claude Code 2.1.330 on an
Apple silicon Mac running macOS 15 or later. The receiver must have a dedicated
address and a publicly trusted certificate for `echo.moodring.yourmood.ai`.
The Rust gateway validates the receiver independently of the session CA.

## Local rehearsal

Install the existing source prerequisites, model and pinned client
(`npm ci --prefix tools/host`). Use Python 3.11 or newer and OpenSSL 3.
From the repository root:

```sh
npm run network:pilot:control
npm run network:pilot:test
npm run network:macos:test
npm run network:pilot:stage
```

The control opens a disposable composer without the plugin and sends its
synthetic text directly to a loopback HTTPS receiver. The second command uses
an explicit loopback proxy and the installed detector. The receiver checks the
exact Unicode canary, scans the entire rewritten body for the original marker,
and sends a fresh receipt in its response stream. Successful deliveries require
that receipt in the terminal and exactly one receiver POST. Each refusal requires
the gateway's status and content-free error code in the client and zero POSTs.
The client trusts the session CA for the duration of the fixture.

`network:pilot:test` runs the following cases. To repeat one case, use
`npm run network:pilot:test -- --mode protected` with the desired mode.

To try the gateway with curl, run `npm run network:pilot:control -- --client curl`
for a direct request, then `npm run network:pilot:test -- --client curl --mode rewrite`.
The local HTTPS receiver reports whether it received the exact edited message,
and curl prints the receipt it read from the response. Use `--mode protected`
to see a refusal with zero receiver requests.

| Mode | Required observation |
| --- | --- |
| `rewrite`, `unchanged` | The expected composer text arrives in its original five-block message layout. |
| `wrong-case`, `unrelated` | Rust refuses a different case identifier or a draft outside the enrolled case. |
| `ambiguous` | A second copy of the identifier in the system prompt causes refusal. |
| `protected` | The offline detector selects text inside inline code and Rust reports `protected_span_detected`. |
| `detector-failure` | A failing detector in the rehearsal executable produces `processing_failed`. |
| `untrusted` | The gateway rejects the receiver certificate. The receiver counts failed TLS handshakes through the client's retries. |

The pinned client sends four reminder blocks followed by the composer block to
`/v1/messages?beta=true`. The pilot adapter requires a single user message, the
expected reminder layout, and the case ID in the exact synthetic text. An
unexpected edit or an ambiguous block refuses delivery. The general Messages
adapter retains its single-block contract.

## Historical signing setup

The Moodring Developer ID setup has been superseded. Signed distribution and
the installed rehearsal are deferred. The settings below describe the original
proposal. Local composer checks and unsigned staging can run independently.

The staging command prints an app path under `.cache/network/moodring/`.
Unsigned staging exercises bundle assembly. The release lane requires a
clean source revision, a Developer ID Application identity and two matching
Developer ID distribution profiles. Configure these through the release
environment:

| Setting | Required value |
| --- | --- |
| `MOODRING_TEAM_ID`, `MOODRING_SIGN_ID` | Apple team and SHA-1 identity selector from the configured signing keychain |
| `MOODRING_APP_PROFILE` | Profile for `ai.yourmood.moodring`, with system-extension installation and app proxy privileges |
| `MOODRING_EXTENSION_PROFILE` | Profile for `ai.yourmood.moodring.proxy` with the app proxy privilege |
| `NOTARYTOOL_PROFILE` | Stored notarization credential profile |
| `SAVIOR_MODEL_DIR` | Directory containing the pinned MUDES files, defaulting to the source cache |

Both targets must be entitled for `app-proxy-provider-systemextension` and
the team-prefixed Moodring app group. The extension uses a Mach service
under that group. [Apple’s Mach service guidance](https://developer.apple.com/forums/thread/776759)

```sh
npm run network:pilot:stage -- --signed --build-number "$BUILD_NUMBER" --address "$RECEIVER_IP"
```

Pass one `--address` per dedicated receiver address. The packager compares
the complete set to DNS before signing. Rebuild when addresses change.
Each signed archive has a checksum. Preserve the source revision and
provide corresponding source and license notices to recipients.

## Installed rehearsal

1. On a separate receiver machine, serve the TLS endpoint with a certificate
   chain trusted by the gateway. Route public TCP port 443 to the listener
   without changing its request bytes. Restrict access to the pilot Macs.
   Keep access and body logging off. From the matching checkout run:

   ```sh
   python3 scripts/network-pilot.py receiver --case "$CASE" --mode control \
     --bind "$BIND_IP" --port 8443 --cert "$CHAIN" --key "$KEY"
   ```

2. On the clean Mac, verify the ZIP hash, expand it with quarantine intact,
   and place `Moodring.app` in `/Applications`. Check the app with
   `codesign --verify --deep --strict`, `xcrun stapler validate`, and
   `spctl --assess --type execute`. Before enabling, choose a fresh UUID for
   `CASE` and use the receiver's printed UUID for `RECEIPT`:

   ```sh
   python3 scripts/network-pilot.py composer --case "$CASE" --mode control --receipt "$RECEIPT"
   ```

3. Choose **Enable pilot**. Approve the system extension and network
   configuration, then choose **Status**. Restart the receiver in
   `--mode rewrite` using the case ID from the app. On the Mac run:

   ```sh
   python3 scripts/network-pilot.py composer --case "$CASE" --mode rewrite --receipt "$RECEIPT" \
     --ca "$HOME/Library/Application Support/ai.yourmood.moodring/session/ca.pem"
   ```

   Use the new receipt UUID printed each time the receiver starts. Repeat
   with `--mode unchanged` on both ends. The composer command builds
   an isolated environment without explicit proxy settings. Only the public
   CA goes into the disposable client invocation. The CA private key stays
   in the local session directory.

4. Record case IDs, app archive and client hashes, OS version, route status,
   expected and observed receiver outcomes, and whether the receipt appeared.
   Repeat with `wrong-case`, `ambiguous`, and `protected` on both ends,
   supplying the app's case ID each time. Each refusal requires zero corresponding receiver requests, including
   retries. Stop the receiver with Ctrl+C to print its POST count. A timeout
   alone cannot distinguish refusal from a broken network, so bracket these
   runs with passing controls. Exercise denied approval, untrusted upstream
   TLS, detector failure, gateway termination, extension shutdown and uninstall
   on the clean Mac. Record any direct delivery while routing is unavailable.
   Whole-machine enforcement remains unqualified.

5. Choose **Disable pilot**, approve removal, and verify the route and session
   directory are gone. Re-run the original control with no session CA. Quit
   and remove the app. After a crash, reopen the app and use **Disable pilot**
   to clear stale configuration.

Share the identical, rehearsed ZIP as a versioned prerelease in the private
[Moodring channel](https://github.com/yourmoodai/moodring-pilot). Check private
visibility and tag availability immediately before publishing. Attach the
checksum and source revision. Never replace an asset in an existing release.
A second invited tester must download and verify those same bytes and repeat
the native control, rewrite, refusal, and teardown before recording installed
pilot qualification.
