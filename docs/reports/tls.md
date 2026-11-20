# `tls` against Node.js v25's test corpus: study and fix report

Branch `feat/tls-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-tls-*`
(209 files), run with `tools/run_node_tests.sh --module tls` on Windows, release
`zun` engine plus `zun_node.dll`.

## Numbers

| Measurement | Passing |
|---|---|
| Recorded in README before this branch (2026-11-18) | 64 / 209 (30.6%) |
| Same commit on the current engine, first run of this branch | 61 / 209 (29.1%) |
| Snapshot after the code-fixture/CA-store commits (`308b34a`) | 76 / 209 |
| Snapshot at `62d1d61` | 90 / 209 |
| Final snapshot at `b6dbd28` | 92 / 209 (44.0%) |
| Final + the `../common/tls` destructuring fix (one row re-run by hand) | **93 / 209 (44.5%)** |

Every measurement after the first was taken from a snapshot copy of the repo,
so mid-run edits could not mix two code states. The 61 vs 64 gap comes from
machine load (child-process and timeout-sensitive files) and a contaminated
first run. One test that passed in the old README fails now:
`test-tls-cipher-list.js`. This branch did not cause it; see zun-node#3.

## What was fixed (library side)

Corpus plumbing (`tools/`):

- **Code fixtures are spliced in.** `require(fixtures.path('tls-connect'))`,
  `require('../common/tls')` (Node's own `test/common/tls.js`, now a downloaded
  fixture) and sibling tests (`require('./test-tls-client-reject.js')`, which the
  runner now downloads) are inlined before require rewriting, so their own
  requires resolve. This unblocked about 30 files that used to be "bundle failed".
- **Engine workarounds in the splice.**
  - zun#178: `tls-connect.js` reassigns a captured parameter, so it gets a
    `let` local.
  - zun#34: a destructured fixture import becomes one plain `const` per name,
    hoisted to module level.
- **The wrap decision reads the test's own source.** Spliced IIFEs no longer
  trigger the wrap into `__zunTestBody`, which made test bodies hit zun#103.

`src/tls/tls.ts`:

- `tls.setDefaultCACertificates` / `getCACertificates('default')`: a validated,
  de-duplicated, cached store that contexts without their own `ca` trust.
- `SecureContext.context` gains `addCACert`/`setCert`/`setKey`/`setCiphers`;
  `TLSSocket#_destroySSL`, `bufferSize` and `highWaterMark` now work.
- Contexts registered with `addContext`:
  - The server accepts lazily and picks the matching context (last added
    wins, `*` matches one label).
  - The whole context applies, including its `ca` for client certificates.
  - `socket.servername` is set before `SNICallback` runs.
- Validation:
  - `sessionTimeout`, `clientCertEngine`, `privateKeyEngine` and
    `privateKeyIdentifier` are checked; a named engine fails as unloadable.
  - `SNICallback` on a hand-made `TLSSocket` is checked, and a non-stream
    socket is refused.
  - `setMaxSendFragment` validates an int32 and answers `false` outside
    512..16384.
  - `getCACertificates` checks its `type`.
  - `secureProtocol`: SSLv23 is allowed, SSLv2/v3 give OpenSSL's message.
- Cipher strings use OpenSSL's keywords and suite-name grammar,
  case-sensitively. "No cipher match" is now right for `aes256-sha`,
  `FOOBARBAZ` and `TLS_not_a_cipher`.
- `tls.connect`:
  - It builds its context through the patchable `createSecureContext`, with
    `DEFAULT_CIPHERS` filled in.
  - It forwards `hints`.
- `checkServerIdentity` matches Node for a SAN IP that is not an address.

`src/tls/mod.rs`:

- No TLS 1.3 session tickets. Resumption is unsupported, and an unread ticket
  made a rejecting client's close a TCP reset, which the server raised as an
  unhandled `ECONNABORTED`. This fixed 5 files at once.
- A malformed record is named from its header, as OpenSSL 3.2+ does:
  - "packet length too long" when the length field is too large;
  - "wrong version number" otherwise.
- A received `record_overflow` alert is named.

## Engine-side causes (UrubuCode/zun)

| Issue | Symptom | Files blocked here |
|---|---|---|
| [#178](https://github.com/UrubuCode/zun/issues/178) (new) | In a function expression, a reassigned parameter captured by a closure reads `undefined`. Function declarations are fine. | tls-connect.js users (worked around in the bundler) |
| [#10](https://github.com/UrubuCode/zun/issues/10) ([comment](https://github.com/UrubuCode/zun/issues/10#issuecomment-7029977815)) | A method call on an `any` receiver with 7+ arguments does not compile. Here it is a 12-argument `console.log`. | min-max-version, set-ciphers, cli-max-version-1.2, cli-max-version-1.3, cli-min-version-1.0, cli-min-version-1.1, cli-min-version-1.2, cli-min-version-1.3 (8) |
| [#103](https://github.com/UrubuCode/zun/issues/103) ([comment](https://github.com/UrubuCode/zun/issues/103#issuecomment-7030236546)) | A `const` inside a function is invisible to a closure created in its own initializer. | client-reject-12, connect-given-socket, env-extra-ca-with-options, fast-writing, net-connect-prefer-path, ticket-12 (6) |
| [#34](https://github.com/UrubuCode/zun/issues/34) ([comment](https://github.com/UrubuCode/zun/issues/34#issuecomment-7029977815)) | Top-level destructured names are invisible to function declarations. | worked around in the bundler |
| [#92](https://github.com/UrubuCode/zun/issues/92) ([comment](https://github.com/UrubuCode/zun/issues/92#issuecomment-7029978164)) | Spread arguments are not lowered in a method. | handshake-exception |
| [#179](https://github.com/UrubuCode/zun/issues/179) ([comment](https://github.com/UrubuCode/zun/issues/179#issuecomment-7029978507)) | A boxed String has no String methods (`new String('a').repeat`). | basic-validations |
| not filed (not minimized) | Interpreter panic `zun_interp/src/value.rs:226/228: expected object, found Any(String)`. It also appears in min-max-version once its 12-argument call is removed. | set-sigalgs |
| not filed (not minimized) | A value destructured from `duplexPair()` has no `on`. | transport-destroy-after-own-gc |
| not filed (not minimized) | `apply is not a function` when the fixture's `common.mustCall` wraps a test `common.mustSucceed`. | addca |

Repro for #178 (`zun run`):

```ts
const f = function (cb: any): any { cb = "seen " + String(cb); const later = (): any => cb; return later(); };
console.log(f(1)); // prints undefined, expected "seen 1"
```

## Library-side causes not fixed (UrubuCode/zun-node)

| Issue | Cause | Files |
|---|---|---|
| [#2](https://github.com/UrubuCode/zun-node/issues/2) | No bundled or system root store. | root-certificates, get-ca-certificates-bundled, get-ca-certificates-default, get-ca-certificates-system |
| [#3](https://github.com/UrubuCode/zun-node/issues/3) | `-e`/`-p` text through the launcher has no builtin globals. | cipher-list |
| [#4](https://github.com/UrubuCode/zun-node/issues/4) | Plaintext is not delivered per record. | max-send-fragment |
| [#5](https://github.com/UrubuCode/zun-node/issues/5) | `net` rejects `path` synchronously (no Windows named pipes). | connect-pipe, tlswrap-segfault-2, wrap-econnreset-pipe |
| [#6](https://github.com/UrubuCode/zun-node/issues/6) | Harness gaps: `internalBinding` tls_wrap/stream_wrap/crypto, `../common/child_process`, `../common/gc`, `internal/*`. | enable-trace, enable-trace-cli, close-notify, clientcertengine-unsupported, keyengine-unsupported, get-ca-certificates-extra, get-ca-certificates-extra-empty, get-ca-certificates-extra-subset, get-ca-certificates-node-use-system-ca, get-ca-certificates-system-without-flag, set-default-ca-certificates-extra-override, connect-memleak, client-mindhsize, dhe, translate-peer-certificate, reinitialize-listeners, wrap-timeout, canonical-ip |

## Remaining failures by cause

**Documented deviations (rustls / scope, `test/tls/README.md`)**, 22 files:

- Sessions, tickets, keylog: client-resume, client-resume-12, secure-session,
  keylog-tlsv13, enable-keylog-cli.
- PFX: invalid-pfx, legacy-pfx, multi-pfx, pfx-authorizationerror.
- PSK and OCSP: psk-circuit, psk-errors, ocsp-callback.
- TLS 1.0/1.1, RSA key exchange, CBC, DHE, X448, SECLEVEL: getprotocol,
  getcipher, honorcipherorder, client-getephemeralkeyinfo,
  reduced-SECLEVEL-in-cipher.
- Multiple certificate types or signature algorithms: multi-key,
  empty-sni-context.
- Renegotiation: disable-renegotiation.
- Legacy encrypted PEM ("bad decrypt"): passphrase.

**Library: chain building with intermediates**, 4 files: cert-chains-in-ca,
client-auth, client-renegotiation-13, client-allow-partial-trust-chain. The
verifier in `src/tls/mod.rs` does not use intermediates supplied through `ca`,
which leaves "unable to get local issuer certificate" and "unable to verify the
first certificate". The same gap is suspected in env-extra-ca, which also needs
`NODE_EXTRA_CA_CERTS` read at startup, and in
set-default-ca-certificates-append-https-request,
set-default-ca-certificates-reset-https-request and
set-default-ca-certificates-recovery, which go through https.

**Library: TLSSocket stream and lifecycle semantics** (`src/tls/tls.ts`), about
30 files, not yet root-caused one by one:

- Write after end: client-reject, socket-default-options.
- Close, destroy and half-open: socket-close, socket-allow-half-open-option,
  client-destroy-soon (bytes lost with `end` + `destroySoon`), on-empty-socket,
  net-socket-keepalive, net-socket-keepalive-12, close-error,
  async-cb-after-socket-end.
- Resets: wrap-econnreset-socket, over-http-tunnel (ENOTCONN).
- Timeouts: socket-destroy, server-connection-server, set-secure-context.
- Wrapping a generic stream or handle (`_handle` is null): generic-stream,
  writewrap-leak, js-stream, streamwrap-buffersize, starttls-server,
  onread-static-buffer, server-setkeycert, delayed-attach-error (internal
  `_tlsError` event), tlswrap-segfault.
- Error and assertion detail: alert-handling (we send `internal_error`, not
  `record_overflow`), hello-parser-failure, inception, alpn-server-client,
  socket-failed-handshake-emits-error, socket-snicallback-without-server,
  server-capture-rejection, server-parent-constructor-options,
  getcertificate-x509, peer-certificate, exportkeyingmaterial,
  external-accessor, options-boolean-check, connect-hints-option (lookup
  options shape), write-error.

**Missing modules**: set-default-ca-certificates-append-fetch.mjs and
set-default-ca-certificates-reset-fetch.mjs (`fetch`).

## Ranked fix plan

1. **zun#10** (engine, 7+ argument `any` calls): 8 files at once
   (min-max-version and its six `cli-*` runners, set-ciphers). The
   `__zunConsole` receiver could also be typed in `src/console/global.ts`, but
   zun#112 makes that risky.
2. **TLSSocket lifecycle** in `src/tls/tls.ts` (`__tlsFinalHook`,
   `__tlsDestroyHook`, `__tlsOnRawEnd/Close`): the write-after-end, close/destroy
   and half-open groups, about 12 files.
3. **zun#103** (engine): 6 files.
4. **Chain building from `ca` intermediates** in `src/tls/mod.rs` (the
   verifier's chain assembly): 4 to 7 files, including the https-request CA tests.
5. **Harness** (zun-node#6): `../common/child_process` (6 files), then the
   `internalBinding` stubs.
6. **Root store** (zun-node#2): 4 files.
7. **Sessions and resumption** in `src/tls/mod.rs` (ticketer, session cache,
   `getSession`/`setSession`): 5 or more files, a larger feature.

Per-test results: [`../../test/tls/RESULTS.md`](../../test/tls/RESULTS.md).
