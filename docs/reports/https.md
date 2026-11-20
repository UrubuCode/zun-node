# `https` against Node.js v25's test corpus: study and fix report

Branch `feat/https-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-https-*`
(62 files). Windows, release `zun` engine and `zun_node.dll` built from `main`
at `edf81a0`.

## Numbers

| Measurement | Passing |
|---|---|
| README before this branch | 27 / 62 (43.5%) |
| Same commit on the current engine (`agent-unref-socket` now passes: `child_process.fork` landed) | 28 / 62 |
| This branch, `a172310` | **39 / 62 (62.9%)** |

## How it was measured

The machine was shared with four other agents. Under that load a full
`tools/run_node_tests.sh --module https` run took longer than 18 minutes and
was stopped at 20/62, so the final numbers come from a per-test harness
instead. It does what the runner does:

1. Download the file to `test/parallel/`.
2. Download `test/https/NODE_FIXTURES.txt` into `test/fixtures/`.
3. Bundle with `tools/bundle_node_test.sh` and run
   `zun run --ext zun_node.dll <bundle>` under a 30 s timeout, with the same
   `ZUN_NODE_*` launcher variables.

A test passes when it exits 0.

- **Baseline classification:** all 35 failing files, bundled from a pristine
  copy of `main`.
- **Final measurement:** all 62 files, bundled from a snapshot copy of the
  branch (so edits could not leak into a run), 5 jobs.
- **Result:** none of the 27 files that passed before fails now.
- **Regression sample for the shared `tls.ts`/`http.ts` edits:** 8 `test-tls-*`
  and 8 `test-http-*` files that passed on `main`. Six of the http files send
  raw requests, to check the new Host rule. All 16 still pass.

`test/https/RESULTS.md` and the README bar were updated from that run.

## What was fixed (library side)

`src/https/https.ts`:

- `https.Server` publishes `ALPNProtocols` (wire-format Buffer) and
  `ALPNCallback`. It only falls back to `['http/1.1']` when neither option is
  given, as in `lib/https.js`. Fixes **argument-of-creating**.
- `Agent#createConnection(port[, host][, options])` normalizes its arguments
  as Node does and never mutates the caller's object. Six of the seven blocks
  of agent-create-connection now pass.
- A TLS handshake failure or timeout (`tlsClientError`) is the server's
  `'clientError'`. Fixes **timeout-server**.

`src/tls/tls.ts`:

- **Client writes wait for verification.** A client's writes before the peer
  is verified are held and flushed after `secureConnect`. Before, rustls sent
  the plaintext in the same flight as its Finished message, ahead of the
  TS-side certificate check. So a request to a server that was about to be
  rejected still reached it, and the held write's callback raised a second
  error. Fixes **simple**, **client-reject** and **client-checkServerIdentity**.
- A `checkServerIdentity` verdict is tested for truthiness, so returning
  `false` passes, as in Node. Part of **client-checkServerIdentity**.
- `TLSSocket` counts `bytesWritten`/`bytesRead`. Its write hook bypasses
  net's counter. Fixes **byteswritten**.
- `createSecureContext` validates `ca`, then `cert`, then `key`, which is
  `configSecureContext`'s order and decides the error when more than one is
  wrong. Fixes **options-boolean-check**.
- `tls.connect` emits Node's one-time `NODE_TLS_REJECT_UNAUTHORIZED=0` warning.
  Fixes **strict**.

`src/http/http.ts`:

- An HTTP/1.1 request without `Host` is answered with 400 unless the server
  has `requireHostHeader: false`. The option existed but was never enforced.
  Fixes **host-headers**.
- `ClientRequest` registers its `signal` listener through
  `events.addAbortListener`, so `events.getEventListeners(signal, 'abort')`
  counts it. Fixes **abortcontroller**.

`test/https/NODE_FIXTURES.txt`: adds `keys/selfsigned-no-keycertsign/*`. Fixes
**selfsigned-no-keycertsign-no-crash**.

## Per-test table (failing files after this branch)

| Test | Status | Owner | Cause | Issue |
|---|---|---|---|---|
| `test-https-agent-additional-options.js` | fail | deviation | `secureProtocol: 'TLSv1_1_method'` / `minVersion: 'TLSv1.1'`: rustls has no TLS 1.0/1.1 ("no protocols available") | documented in test/tls/README.md |
| `test-https-agent-constructor.js` | fail | engine | `https.Agent()` without `new`: a class cannot be called (Node's Agent is a function constructor) | zun#25 (commented) |
| `test-https-agent-create-connection.js` | fail | library | last block: idle server TLS connection is not ended after the client's `end()` | zun-node#18 |
| `test-https-agent-keylog.js` | fail | deviation | no `'keylog'` event (rustls key log not wired) | tls report, deviation |
| `test-https-agent-session-eviction.js` | fail | deviation | TLS 1.0 server (`TLSv1_method`) and session resumption | deviation |
| `test-https-agent-sni.js` | fail | library/rustls | `sni.0`..`sni.3` are not valid rustls DNS names, so no SNI is sent | zun-node#17 (new) |
| `test-https-autoselectfamily.js` | fail | harness | `../common/dns` used before its declaration in the bundle ("invalid argument to built-in function"), same as http's | - |
| `test-https-client-renegotiation-limit.js` | fail | engine + deviation | `https.Agent()` without `new`; then renegotiation (unsupported in rustls) | zun#25 |
| `test-https-client-resume.js` | fail | deviation | session resumption (tickets disabled in src/tls/mod.rs) | deviation |
| `test-https-drain.js` | fail (timeout) | library | flow stalls after back-pressure: 32761 of 1048577 bytes echoed | zun-node#18 (new), maybe #14 |
| `test-https-hwm.js` | fail | http/net | response `readableHighWaterMark` ignores the request `highWaterMark` (net `Socket` takes no `highWaterMark`; http-next4 carries the socket's) | - |
| `test-https-insecure-parse-per-stream.js` | fail | http | per-request `insecureHTTPParser` with `createConnection` Duplex; fixed in http on `feat/http-next4` (unmerged) | - |
| `test-https-keep-alive-drop-requests.js` | fail | http | pipelined request after `maxRequestsPerSocket` is answered instead of `'dropRequest'`; same as test-http-keep-alive-drop-requests | - |
| `test-https-localaddress.js` | bundle failed | harness | `../common/net` not served (and needs 127.0.0.2) | zun-node#6 family |
| `test-https-max-header-size-per-stream.js` | fail | http | client `maxHeaderSize`; fixed in http on `feat/http-next4` (unmerged) | - |
| `test-https-pfx.js` | fail | deviation | PFX/PKCS#12 not supported | deviation |
| `test-https-resume-after-renew.js` | fail | deviation + harness | `server._sharedCreds.context.enableTicketKeyCallback` (OpenSSL ticket-key internals) | deviation |
| `test-https-server-async-dispose.js` | fail | http | `server[Symbol.asyncDispose]`; fixed in http on `feat/http-next4` (unmerged) | - |
| `test-https-server-connections-checking-leak.js` | bundle failed | harness | `../common/gc` | zun#184 |
| `test-https-server-options-incoming-message.js` | fail | http + engine | `IncomingMessage` server option; fixed in http on `feat/http-next4` (zun#192 workaround) | zun#192 |
| `test-https-server-options-server-response.js` | fail | http | `ServerResponse` server option; fixed in http on `feat/http-next4` | - |
| `test-https-set-timeout-server.js` | fail | engine | `server.setTimeout() instanceof https.Server`: the published `Server` is a factory | zun#18 |
| `test-https-truncate.js` | fail | engine | closure reads a `let bytes` declared later in the same function, so ReferenceError | zun#147 (commented) |

The 12 files fixed by this branch: abortcontroller, argument-of-creating,
byteswritten, client-checkServerIdentity, client-reject, host-headers,
options-boolean-check, selfsigned-no-keycertsign-no-crash, simple, strict,
timeout-server, plus agent-unref-socket (engine-side, via `child_process.fork`).

## Engine repros

zun#147 (from test-https-truncate):

```ts
const f = function (): any {
  const read = (): any => n; // created before the declaration
  let n: number = 1;
  return read();
};
console.log(f()); // ReferenceError: n is not defined, expected 1
```

zun#25 (agent-constructor): `class A {}; A()` cannot be made to return
`new A()`. Node's `https.Agent` relies on a function constructor that checks
`this instanceof Agent`.

## Issues

- New: [zun-node#17](https://github.com/UrubuCode/zun-node/issues/17). No SNI
  for a numeric last label.
- New: [zun-node#18](https://github.com/UrubuCode/zun-node/issues/18).
  https-drain stall, and the idle TLS connection not ended.
- Commented: [zun#147](https://github.com/UrubuCode/zun/issues/147#issuecomment-7040956905)
  and [zun#25](https://github.com/UrubuCode/zun/issues/25#issuecomment-7040957508).

## Ranked fix plan

1. **Merge `feat/http-next4`.** Its http fixes should flip up to 5 files here
   with no https change (async-dispose, insecure-parse-per-stream,
   max-header-size-per-stream, server-options-incoming-message,
   server-options-server-response). Expect a conflict in `src/http/http.ts`
   (see below). Re-measure after.
2. **TLS flow (zun-node#18).** Back-pressure through `__tlsApply` -> `push`,
   and `raw.pause`/`resume` in the read hook. Server-side `end` after the
   client's close_notify on an idle HTTP connection. 2 files.
3. **`highWaterMark`.** net `Socket` should accept it, and `TLSSocket`/`tls.connect`
   should forward it. hwm, 1 file.
4. **http `dropRequest`.** Shared with the http corpus. 1 file.
5. **Engine.** zun#25 (callable Agent, 2 files), zun#18 (`instanceof Server`,
   1 file), zun#147 (1 file).
6. **Deviations (rustls), 7 files.** TLS 1.0/1.1, PFX, session
   resumption/tickets, keylog, renegotiation, non-DNS SNI names. Revisit only
   if src/tls/mod.rs moves off a stock rustls config.

## Files that may conflict with other branches

- `src/tls/tls.ts`: `feat/tls-next` (unmerged) rewrites large parts. Here:
  the write hook, `__tlsOnSecure`, `__tlsOnRawData`, the
  `createSecureContext` collect order, `__tlsConnect`, and the
  checkServerIdentity verdict.
- `src/http/http.ts`: `feat/http-next4` (unmerged). Here: the
  `__httpServerOnHeaders` Host check, and the `signal` listener in the
  `ClientRequest` constructor.
- `README.md`, `test/https/RESULTS.md`, `test/https/NODE_FIXTURES.txt`.
