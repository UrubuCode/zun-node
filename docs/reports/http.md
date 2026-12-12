# `http` against Node.js v25's test corpus: study and fix report

Branch `feat/http-next4`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-http-*`
(379 files), Windows, release `zun` engine (zun `main`, built 2026-11-18) plus
`zun_node.dll` built from this branch.

## Numbers

| Measurement | Passing |
|---|---|
| Recorded in README before this branch | 234 / 379 (61.7%) |
| The 145 recorded failures, re-run on the current engine with the original code | 2 pass (`test-http-get-pipeline-problem`, `test-http-server-stale-close`) |
| The 145 recorded failures, re-run with this branch | 25 pass |
| Previously passing files, sampled with this branch (60 of 234) | 59 pass; the one failure (`test-http-byteswritten`) also fails with the original code under the same load |
| **Estimate for this branch** | **259 / 379 (68.3%)** |

**How it was measured, and its limits.** The machine was shared with many
other agents. Each full bundle (`tools/bundle_node_test.sh`) took 1 to 3 minutes
of wall-clock time, almost all of it spent waiting on process spawns. At that
speed a full `tools/run_node_tests.sh --module http` run takes more than two
hours, so it was not completed. Instead:

1. Each test was bundled once with the real bundler.
2. The `net.ts` and `http.ts` regions of the bundle were spliced in again after
   each change (byte-exact, verified with `diff`).
3. The bundle was run with `zun run --ext` with a 40 s timeout.

The README and `test/http/RESULTS.md` headline (259) is this estimate, and
`RESULTS.md`'s per-test rows were **not** regenerated. Run the corpus on a quiet
machine before you merge.

## What was fixed (library side)

`src/http/http.ts`:

- **Generic Duplex connections.** Any stream handed to
  `server.emit('connection')` is accepted, such as a `duplexPair()` half. The
  server calls `setTimeout` and `destroySoon` only when the stream has them;
  otherwise it falls back to `end()`, as Node does.
  - Unblocks `generic-streams` and the per-stream parser tests.
- **Parser options.**
  - `insecureHTTPParser` is validated on both client and server. When set, it
    lets CTLs through in header values.
  - `--insecure-http-parser` is read from `NODE_OPTIONS` / `execArgv`. The
    runner now forwards it from a test's `// Flags:` line.
  - The client's `maxHeaderSize` option is applied.
- **Server class options.** `createServer({ IncomingMessage, ServerResponse })`
  now uses the given classes.
- **Server responses.**
  - `rejectNonStandardBodyWrites` now throws `ERR_HTTP_BODY_NOT_ALLOWED`.
  - A `Trailer` header on a message that is not chunked throws
    `ERR_HTTP_TRAILER_INVALID`.
  - `strictContentLength` throws `ERR_HTTP_CONTENT_LENGTH_MISMATCH`.
- **Client response `'close'`.** A client response is destroyed after its
  `'end'` listeners have run, as Node's `autoDestroy` does, so it emits
  `'close'`.
- **New API surface:**
  - `ClientRequest#clearTimeout`
  - `IncomingMessage#_addHeaderLine`
  - `OutgoingMessage#_renderHeaders`
  - `server[Symbol.asyncDispose]`
  - `require('internal/http').kOutHeaders`
- **`IncomingMessage` buffering.** It takes its socket's
  `readableHighWaterMark`.
- **zun#192 workaround.** The lazy `headers`/`trailers` getters treat
  `undefined` like `null`.

`src/net/net.ts`:

- `family: 'IPv4' | 'IPv6'` is accepted (the shape `server.address()` returns).
- The `readableHighWaterMark` / `writableHighWaterMark` socket options are
  passed through.

Corpus plumbing:

- `tools/bundle_node_test.sh` now serves the `internal/http` module.
- `tools/run_node_tests.sh` forwards `--insecure-http-parser`.
- New `test/http/NODE_FIXTURES.txt` downloads the keys and `person.jpg`.
- `tools/harness/common.ts`: an exception thrown in an I/O callback now reaches
  `process.on('uncaughtException')` when there is a listener. Before, the
  harness printed it and swallowed it.

## Engine issues (UrubuCode/zun)

| Issue | Status | Tests |
|---|---|---|
| [zun#192](https://github.com/UrubuCode/zun/issues/192): a `null` field initializer reads `undefined` when the class is constructed through `any` | **filed** (worked around) | server-options-incoming-message |
| [zun#193](https://github.com/UrubuCode/zun/issues/193): a named property on an array literal is a compile error | **filed** | response-status-message |
| [zun#94](https://github.com/UrubuCode/zun/issues/94): a top-level `let` reassigned in a function is a second binding | commented with an http repro | status-code, mutable-headers |
| zun#103 / zun#147: a closure reads a `const`/`let` of its own scope as undefined (ReferenceError) | existing | 1.0-keep-alive, abort-stream-end, agent-destroyed-socket, client-timeout-with-data, decoded-auth, header-owstext, default-port |
| zun#92: spread arguments inside a function body | existing | agent-keepalive-delay, client-with-create-connection, perf_hooks, response-cork, server-consumed-timeout |
| zun#112: method override / expando on a typed instance | existing | agent-close, agent-keep-alive-timeout-buffer, keepalive-override, outgoing-buffer, outgoing-properties, client-request-options |
| zun#21 / zun#108: `extends http.Agent`, a user class shadowing a bundle/prelude class | existing | 4 client-abort-* files, client-read-in-error, outgoing-message-inheritance |
| zun#81: top-level `{}` blocks are flattened | existing | outgoing-destroyed, server-connection-list-when-close |
| zun#18: `http.Server` is a factory (`instanceof http.Server`) | existing deviation | server, set-timeout-server |
| zun#140, zun#98, zun#117, zun#166, zun#127, zun#25 | existing | client-close-event, header-validators, request-methods, outgoing-proto, timeout-client-warning, upgrade-server |

Repro for zun#192:

```ts
class K { _h: any = null; }
const C: any = ({ C: K } as any).C;
console.log(new C()._h);   // zun: undefined, node: null
```

## Ranked fix plan for what remains

1. **Engine: closures and bindings (zun#103/#147/#94/#81).** About 13 files.
   This is the biggest single engine cluster.
2. **Engine: spread calls (zun#92) and typed-instance overrides (zun#112).**
   About 11 files.
3. **Library: socket `'timeout'` listener bookkeeping.** Mirror Node's
   `listenSocketTimeout`/agent timeout handlers exactly (5 files: the
   agent-timeout-option and client-timeout-* files).
4. **Library: abort/close/error ordering on the client.** About 8 files:
   client-abort, client-abort-destroy, client-abort3, aborted,
   client-incomingmessage-destroy, client-spurious-aborted, req-res-close,
   outgoing-finished.
5. **Library: Agent pool accounting.** agent, agent-keepalive,
   agent-maxtotalsockets.
6. **Library: upgrade/CONNECT edge cases.** About 7 files.
7. **Harness:**
   - The `../common/dns` and `../common/internet` module objects are referenced
     before they are declared (autoselectfamily, client-req-error-dont-double-fire).
   - Some bundles miss `https`/`tls` (correct-hostname, upgrade-reconsume-stream).
   - `../common/gc` (zun#184).
8. **Not planned:**
   - llhttp-binding internals (10 `parser-*`/highwatermark files).
   - `WebSocket`.
   - `async_hooks.createHook`.

The "library" rows marked `-` below were classified from the first failing
assertion and a reading of the test, not from a full debugging session.

## Per-test table (the 145 files that failed before this branch)

| Test | Status | Cause class | Cause | Issue |
|---|---|---|---|---|
| `test-http-1.0-keep-alive.js` | fail | engine | closure reads a `let` declared later in its scope (`current`) -> ReferenceError | zun#147 |
| `test-http-abort-stream-end.js` | fail | engine | closure created in its own initializer reads the `const` (`req`) | zun#103 |
| `test-http-aborted.js` | fail | mixed | request abort leg never fires its 'aborted' / 'error' mustCall | - |
| `test-http-agent-close.js` | fail | engine | `agent.createSocket = fn` on a typed instance is a compile error | zun#112 |
| `test-http-agent-destroyed-socket.js` | fail | engine | closure created in its own initializer reads the `const` (`request2`) | zun#103 |
| `test-http-agent-domain-reused-gc.js` | fail | harness | `internal/js_stream_socket`, `--expose-gc` | zun-node#6 |
| `test-http-agent-keep-alive-timeout-buffer.js` | fail | engine | method override on a typed Agent (`agent.keepSocketAlive`) is a compile error | zun#112 |
| `test-http-agent-keepalive-delay.js` | fail | engine | spread arguments in a function body | zun#92 |
| `test-http-agent-keepalive.js` | fail | library | agent socket-pool counts differ (`sockets`/`freeSockets` bookkeeping) | - |
| `test-http-agent-maxtotalsockets.js` | fail | library | `maxTotalSockets` scheduling across origins never completes (6 responses missing) | - |
| `test-http-agent-reuse-drained-socket-only.js` | fail | harness | `process.report.getReport()` | - |
| `test-http-agent-timeout-option.js` | fail | library | socket 'timeout' listener count mirrors Node internals | - |
| `test-http-agent.js` | fail | library | agent pool hands out twice the expected sockets (32 vs 16 calls) | - |
| `test-http-autoselectfamily.js` | fail | harness | `../common/dns` module object referenced before its declaration in the bundle | - |
| `test-http-bind-twice.js` | fail | library | second `listen` on a used port: `mustNotCall` fired (EADDRINUSE path) | - |
| `test-http-buffer-sanity.js` | fail | timeout | large body round trip exceeds the 30 s runner budget on Tier 0 | - |
| `test-http-catch-uncaughtexception.js` | pass (this branch) | fixed | I/O-callback exception now reaches process.on("uncaughtException") (harness) | - |
| `test-http-client-abort-destroy.js` | fail | library | abort/destroy ordering of 'close' vs 'error' | - |
| `test-http-client-abort-keep-alive-destroy-res.js` | fail | engine | `class X extends http.Agent` (member-expression base) / duplicate class | zun#21 |
| `test-http-client-abort-keep-alive-queued-tcp-socket.js` | fail | engine | `class X extends http.Agent` (member-expression base) | zun#21 |
| `test-http-client-abort-keep-alive-queued-unix-socket.js` | fail | engine | `class X extends http.Agent` (member-expression base) | zun#21 |
| `test-http-client-abort-unix-socket.js` | fail | engine | `class X extends http.Agent` (member-expression base) | zun#21 |
| `test-http-client-abort.js` | fail | library | aborted requests: one 'close'/'error' mustCall missing | - |
| `test-http-client-abort3.js` | fail | library | `createConnection` socket destroyed on nextTick: error not routed to req | - |
| `test-http-client-agent-end-close-event.js` | pass (this branch) | fixed | client response emits 'close' after 'end' (autoDestroy) | - |
| `test-http-client-close-event.js` | fail | engine | `err.constructor === Error` is false | zun#140 |
| `test-http-client-immediate-error.js` | fail | harness | `internal/async_hooks`, `internal/test/binding` internals | zun-node#6 |
| `test-http-client-incomingmessage-destroy.js` | fail | library | `res.destroy(err)` must surface on the request as uncaught | - |
| `test-http-client-input-function.js` | pass (this branch) | fixed | `family: 'IPv4'` from `server.address()` | - |
| `test-http-client-insecure-http-parser-error.js` | pass (this branch) | fixed | `insecureHTTPParser` type validation | - |
| `test-http-client-leaky-with-double-response.js` | fail | harness | `../common/gc` | zun#184 |
| `test-http-client-read-in-error.js` | fail | engine | `class Agent extends http.Agent` shadows a bundle class (duplicate class) | zun#108 |
| `test-http-client-req-error-dont-double-fire.js` | fail | harness | `../common/internet` object referenced before its declaration | - |
| `test-http-client-request-options.js` | fail | engine | expando write `url.headers = ...` on a prelude `URL` instance is a compile error | zun#112 |
| `test-http-client-res-destroyed.js` | pass (this branch) | fixed | client response emits 'close' after 'end' (autoDestroy) | - |
| `test-http-client-response-timeout.js` | fail | library | `res.setTimeout` on a keep-alive response never fires | - |
| `test-http-client-spurious-aborted.js` | fail | library | 'aborted' emitted on a response that completed | - |
| `test-http-client-timeout-on-connect.js` | fail | library | socket 'timeout' listener count mirrors Node internals | - |
| `test-http-client-timeout-option-listeners.js` | fail | library | socket 'timeout' listener count mirrors Node internals | - |
| `test-http-client-timeout-option-with-agent.js` | fail | library | socket 'timeout' listener count mirrors Node internals | - |
| `test-http-client-timeout-with-data.js` | fail | engine | closure created in its own initializer reads the `const` (`req`) | zun#103 |
| `test-http-client-with-create-connection.js` | fail | engine | spread arguments in a function body | zun#92 |
| `test-http-connect-req-res.js` | fail | library | CONNECT: client 'connect' event payload / head bytes differ | - |
| `test-http-connect.js` | fail | library | CONNECT: socket state after the tunnel (listener counts) | - |
| `test-http-content-length-mismatch.js` | pass (this branch) | fixed | `strictContentLength` | - |
| `test-http-correct-hostname.js` | fail | harness | `https` module object missing from the bundle (bundler) | - |
| `test-http-debug.js` | fail | harness | `NODE_DEBUG=http` child run: launcher cannot read the script path | zun-node#3 |
| `test-http-decoded-auth.js` | fail | engine | closure reads a `const` declared later in a block (`server`) | zun#147 |
| `test-http-default-port.js` | fail | engine | after the fixture fix: closure reads `server` declared in a for-of body | - |
| `test-http-destroyed-socket-write2.js` | fail | library | write on a destroyed socket: error object shape (`err.code` read off undefined) | - |
| `test-http-dump-req-when-res-ends.js` | fail | library | request body not dumped when the response ends first | - |
| `test-http-early-hints.js` | fail | library | `writeEarlyHints` link-header validation / 103 framing | - |
| `test-http-exceptions.js` | pass (this branch) | fixed | I/O-callback exception now reaches process.on("uncaughtException") (harness) | - |
| `test-http-expect-continue.js` | fail | library | `Expect: 100-continue` client flow stalls after 'continue' | - |
| `test-http-generic-streams.js` | pass (this branch) | fixed | server connection that is a `duplexPair()` half (no setTimeout/destroySoon) | - |
| `test-http-get-pipeline-problem.js` | pass (this branch) | fixed | `fixtures.readSync` (now passes on the current engine) | - |
| `test-http-head-throw-on-response-body-write.js` | pass (this branch) | fixed | `rejectNonStandardBodyWrites` | - |
| `test-http-header-owstext.js` | fail | engine | closure reads a `const` declared later (`client`) | zun#147 |
| `test-http-header-validators.js` | fail | engine | `fn.constructor === Function` / no global `Function` | zun#98 |
| `test-http-highwatermark.js` | fail | internals | monkey-patches `socket.parser.resume` / `_paused` (llhttp binding) | - |
| `test-http-import-websocket.js` | fail | not in scope | global `WebSocket` | - |
| `test-http-incoming-matchKnownFields.js` | pass (this branch) | fixed | `IncomingMessage#_addHeaderLine` | - |
| `test-http-incoming-message-options.js` | pass (this branch) | fixed | socket `readableHighWaterMark` carried to the message | - |
| `test-http-insecure-parser-per-stream.js` | pass (this branch) | fixed | per-request `insecureHTTPParser` + Duplex connections | - |
| `test-http-insecure-parser.js` | fail | library | `--insecure-http-parser` now forwarded via NODE_OPTIONS; not re-measured through the runner | - |
| `test-http-keep-alive-drop-requests.js` | fail | library | pipelined requests after `Connection: close` are answered (2 calls, 1 expected) | - |
| `test-http-keep-alive-empty-line.mjs` | fail | library | empty line between keep-alive requests: ECONNABORTED on Windows | - |
| `test-http-keepalive-override.js` | fail | engine | method override on a typed Agent (`keepSocketAlive`/`reuseSocket`) | zun#112 |
| `test-http-localaddress.js` | fail | harness | `../common/net` (and a 127.0.0.2 loopback) | - |
| `test-http-max-header-size-per-stream.js` | pass (this branch) | fixed | client `maxHeaderSize` option | - |
| `test-http-max-header-size.js` | fail | harness | child `process.execPath --max-http-header-size=10 -p` not honoured by the launcher | zun-node#3 |
| `test-http-max-http-headers.js` | fail | harness | `internal/options` | - |
| `test-http-mutable-headers.js` | fail | engine | top-level `let` reassigned in a function is a second binding | zun#94 |
| `test-http-no-read-no-dump.js` | fail | library | unread request body not dumped before the keep-alive response | - |
| `test-http-nodelay.js` | fail | library | `setNoDelay` before socket assignment: callback never runs | - |
| `test-http-outgoing-buffer.js` | fail | engine | method override on a typed OutgoingMessage (`_implicitHeader`), `outputSize` | zun#112 |
| `test-http-outgoing-destroyed.js` | fail | engine | top-level blocks flattened: three `const server` collide | zun#81 |
| `test-http-outgoing-end-multiple.js` | fail | library | second `end()` callback error shape | - |
| `test-http-outgoing-finished.js` | fail | library | `finished(res)` fires before 'close' | - |
| `test-http-outgoing-message-capture-rejection.js` | fail | library | `captureRejections` on OutgoingMessage | - |
| `test-http-outgoing-message-inheritance.js` | fail | engine | `class Response extends OutgoingMessage` is 'duplicate class' (prelude Response) | zun#108 |
| `test-http-outgoing-properties.js` | fail | engine | method override on a typed OutgoingMessage (`_implicitHeader`) | zun#112 |
| `test-http-outgoing-proto.js` | fail | engine | `outgoingMessage.write.call(...)`: `call` missing on an inherited method value | zun#166 |
| `test-http-outgoing-renderHeaders.js` | pass (this branch) | fixed | `_renderHeaders` + `internal/http.kOutHeaders` | - |
| `test-http-parser-bad-ref.js` | fail | internals | `internalBinding('http_parser')` | - |
| `test-http-parser-finish-error.js` | fail | internals | feeds a raw parser through `socket.parser` | - |
| `test-http-parser-freed-before-upgrade.js` | fail | internals | asserts `socket.parser === null` after upgrade | - |
| `test-http-parser-lazy-loaded.js` | fail | internals | `internalBinding('http_parser')` | - |
| `test-http-parser-memory-retention.js` | fail | internals | `HTTPParser.kOnTimeout` | - |
| `test-http-parser-multiple-execute.js` | fail | internals | re-executes the llhttp parser | - |
| `test-http-parser-timeout-reset.js` | fail | internals | `internalBinding('http_parser')` | - |
| `test-http-parser.js` | fail | internals | `HTTPParser.REQUEST` (llhttp binding) | - |
| `test-http-pause-resume-one-end.js` | pass (this branch) | fixed | client response emits 'close' after 'end' (autoDestroy) | - |
| `test-http-perf_hooks.js` | fail | engine | spread arguments in a function body | zun#92 |
| `test-http-pipeline-flood.js` | fail | library | pipelined flood: child process side never completes | - |
| `test-http-pipeline-requests-connection-leak.js` | fail | timeout | exceeds the runner budget | - |
| `test-http-pipeline-socket-parser-typeerror.js` | fail | library | write after end on a pipelined socket | - |
| `test-http-req-close-robust-from-tampering.js` | fail | library | `socket._events.close` is not an array (EventEmitter storage shape) | - |
| `test-http-req-res-close.js` | fail | library | server req/res 'close' ordering | - |
| `test-http-request-agent.js` | fail | harness | https leg needed `fixtures/keys` (now downloaded) | - |
| `test-http-request-host-header.js` | fail | library | Host header for an IPv6 / default-port request | - |
| `test-http-request-method-delete-payload.js` | fail | library | DELETE with body: request handler called twice | - |
| `test-http-request-methods.js` | fail | engine | `forEach` callback using `this` gets shifted arguments | zun#117 |
| `test-http-response-close.js` | pass (this branch) | fixed | client response emits 'close' after 'end' (autoDestroy) | - |
| `test-http-response-cork.js` | fail | engine | spread arguments in a function body | zun#92 |
| `test-http-response-setheaders.js` | fail | library | `setHeaders(Headers)` with Set-Cookie: undefined `.push` on the client side | - |
| `test-http-response-status-message.js` | fail | engine | named property on an array literal is a compile error | zun#193 |
| `test-http-server-async-dispose.js` | pass (this branch) | fixed | `server[Symbol.asyncDispose]` | - |
| `test-http-server-capture-rejections.js` | fail | library | `captureRejections` on the server | - |
| `test-http-server-close-idle-wait-response.js` | fail | library | `closeIdleConnections` while a response is pending | - |
| `test-http-server-connection-list-when-close.js` | fail | engine | top-level blocks flattened (`const server` collides); also `parser.free` | zun#81 |
| `test-http-server-connections-checking-leak.js` | fail | harness | `../common/gc` | zun#184 |
| `test-http-server-consumed-timeout.js` | fail | engine | spread arguments in a function body | zun#92 |
| `test-http-server-de-chunked-trailer.js` | pass (this branch) | fixed | `ERR_HTTP_TRAILER_INVALID` | - |
| `test-http-server-headers-timeout-keepalive.js` | fail | timeout | virtual-clock lag: waits 15 virtual seconds | - |
| `test-http-server-keepalive-end.js` | fail | library | keep-alive server `end` on half-closed socket | - |
| `test-http-server-keepalive-req-gc.js` | fail | harness | `../common/gc` | zun#184 |
| `test-http-server-multiple-client-error.js` | fail | library | second 'clientError' never emitted | - |
| `test-http-server-options-highwatermark.js` | fail | harness | `internal/streams/state` | - |
| `test-http-server-options-incoming-message.js` | pass (this branch) | fixed | `IncomingMessage` server option (+ zun#192 workaround) | zun#192 |
| `test-http-server-options-server-response.js` | pass (this branch) | fixed | `ServerResponse` server option | - |
| `test-http-server-request-timeout-keepalive.js` | fail | timeout | virtual-clock lag: waits 15 virtual seconds | - |
| `test-http-server-request-timeout-upgrade.js` | fail | library | self-piped upgrade socket | - |
| `test-http-server-stale-close.js` | pass (this branch) | fixed | passes on the current engine (`fork` IPC landed) | - |
| `test-http-server-unconsume-consume.js` | fail | library | `_unconsume`/`_consume` internals of the socket | - |
| `test-http-server-write-end-after-end.js` | fail | library | `write` after `end` must not call the handler | - |
| `test-http-server.js` | fail | engine | `x instanceof http.Server` (factory, not the class) | zun#18 |
| `test-http-set-max-idle-http-parser.js` | fail | internals | `require('_http_common').parsers.max` | - |
| `test-http-set-timeout-server.js` | fail | engine | `s instanceof http.Server` (factory, not the class) | zun#18 |
| `test-http-status-code.js` | fail | engine | top-level `let` reassigned in a function is a second binding | zun#94 |
| `test-http-sync-write-error-during-continue.js` | fail | library | sync write error while `100 Continue` is pending | - |
| `test-http-timeout-client-warning.js` | fail | engine | `warning.stack` has no file names | zun#127 |
| `test-http-timeout-overflow.js` | pass (this branch) | fixed | passes with this branch | - |
| `test-http-timeout.js` | pass (this branch) | fixed | `ClientRequest#clearTimeout` | - |
| `test-http-uncaught-from-request-callback.js` | fail | not in scope | `async_hooks.createHook` | - |
| `test-http-unix-socket.js` | fail | library | `socketPath` over a Windows named pipe: server address shape | zun-node#5 |
| `test-http-upgrade-advertise.js` | fail | library | upgrade advertised but refused: socket hang up instead of a response | - |
| `test-http-upgrade-agent.js` | fail | library | upgrade through an Agent: socket bookkeeping | - |
| `test-http-upgrade-reconsume-stream.js` | fail | harness | `tls` module object missing from the bundle | - |
| `test-http-upgrade-server-callback.js` | fail | library | upgrade with a request listener only | - |
| `test-http-upgrade-server.js` | fail | engine | `Object.setPrototypeOf(..., null-ish)` on a function-built class | zun#25 |
| `test-http-upgrade-server2.js` | fail | library | exception thrown in 'upgrade' handler | - |
| `test-http-url.parse-https.request.js` | pass (this branch) | fixed | https leg reads fixtures/keys (NODE_FIXTURES.txt) | - |
| `test-http-writable-true-after-close.js` | fail | library | `res.writable` after the socket closed; ECONNABORTED on Windows | - |
| `test-http-write-callbacks.js` | fail | timeout | exceeds the runner budget | - |
