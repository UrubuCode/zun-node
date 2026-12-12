# `net` against Node.js v25's test corpus: study and fix report

Branch `feat/net-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-net-*`
(149 files), on Windows, release `zun` engine plus `zun_node.dll`.

## Numbers

| Measurement | Passing |
|---|---|
| Recorded in README before this branch | 79 / 149 (53.0%) |
| Final, this branch | **124 / 149 (83.2%)** |

How the final number was measured: the machine was shared with many other jobs, and one bundle took 1 to 2 minutes. So the full `tools/run_node_tests.sh` run (about an hour here) was not used. Instead:

- Every file was bundled with this branch's `tools/bundle_node_test.sh`, from a snapshot copy of the tree.
- The 79 files that passed before were re-run in two batches from a mid-branch snapshot. All 79 still passed.
- For the final pass, all 149 bundles had their inlined `src/net/net.ts` and `tools/harness/dns.ts` replaced with the final versions, and ran against the final `zun_node.dll`.

`test/net/RESULTS.md` holds that final pass, in the runner's own format. Re-running `tools/run_node_tests.sh --module net` on an idle machine should give the same table. Timing-sensitive files may differ (see "Remaining failures").

## What was fixed (library side)

The fixes are in the order of how many files each one unblocked.

`src/net/net.ts`:

- **`'end'` for a socket nobody reads** (the largest single group). EOF did `push(null)` but never `read(0)`, as Node's `onStreamRead` does. A socket with only an `'end'` listener never got `'end'`, so the peer was never ended either. Examples: end-destroyed, writable, write-after-close, write-after-end-nt, write-slow, remote-address, connect-nodelay, connect-keepalive and others.
- **`listen()` binds synchronously** (6 files). For an IP or wildcard address, Node binds inside `listen()`, so `server.listen(0); server.address().port` works on the next line. `'listening'` and `'error'` still wait a tick, and a server closed in between drops its `'listening'`. Examples: allow-half-open, connect-immediate-destroy, connect-reset-before-connected, socket-destroy-twice, socket-reset-twice, socket-timeout-unref.
- **End of the stream follows Node's order.** A socket that is not half-open now ends its writable side from an `'end'` listener, on the next tick, like Duplex's `onend`. An `'end'` handler therefore still sees `writable === true`, and `listenerCount('end')` is 1.
- **Happy eyeballs (`autoSelectFamily`):**
  - The per-connection option is honoured.
  - A caller's `lookup` gets `all: true`.
  - Candidates of the two families are interleaved.
  - Each attempt is abandoned after `autoSelectFamilyAttemptTimeout`, with the `'connectionAttemptTimeout'` event.
  - Total failure is an `AggregateError`.
  - A retried candidate stays `connecting`. Before, the next readiness was taken for data, giving `read ENOTCONN`.
  - `autoSelectFamilyAttemptedAddresses` is only set for multi-address attempts.
  - `--[no-]network-family-autoselection[-attempt-timeout=N]` are read from `NODE_OPTIONS`.
- **Socket options:** `setNoDelay` and `setKeepAlive` follow Node's `kSetNoDelay`/`kSetKeepAlive` rules: truthiness, and only changes reach the handle. Keep-alive delays reach the handle in whole seconds, never negative. `new Socket({ handle })` accepts a caller's fake handle object.
- **`blockList`:** a client connect fails with `ERR_IP_BLOCKED`, and a server drops a blocked peer before `'connection'`.
- **`onread: { buffer, callback }`:** static buffers, pool functions, `callback` returning `false`, and `pause()` inside the callback.
- **Validation and shape:**
  - `setTimeout` follows `setStreamTimeout`: type, then range; any given callback must be a function; a destroyed socket ignores the call.
  - Connect port types are checked, and invalid `hints` throw synchronously.
  - `listen({ port: undefined })` works.
  - `options.fd` is validated.
  - `close('not a function')` still closes.
  - `bytesRead` and `bytesWritten` read through a prototype answer `undefined`.
  - `bytesWritten` counts the Writable buffer (corked writes).
  - A lookup that answers a list where one address was asked for fails with `ERR_INVALID_IP_ADDRESS`.
- **Errors:**
  - System errors print as `Error: connect ECONNREFUSED ...`, without `[CODE]`.
  - Write failures are a plain `Error` (`write EBADF`).
  - A socket whose `_handle` was removed gets `ERR_SOCKET_CLOSED`.
  - `handle.close()` exists.
- **Server:**
  - `listen()` works again after `close()`.
  - `_connectionKey` is set.
  - `[captureRejectionSymbol]` destroys the socket of a rejected async `'connection'` listener.
  - `[Symbol.asyncDispose]` is defined.
  - The listen `signal` listener is a bare function. The engine's `addEventListener` refuses a boxed one.
- `net.connect` goes through `socket.connect(normalizedArgs)`, as Node does. A prototype patch of `connect` still does not reach it: see zun#112.

`src/io/mod.rs` (Windows):

- **No `SO_REUSEADDR` on TCP listen/bind.** On Windows it lets a second socket bind a port that is actively listening (libuv never sets it), so `EADDRINUSE` never came. Fixes bind-twice, client-bind-twice.
- **The dual-stack listen falls back to `0.0.0.0` only when the machine has no IPv6.** Before, a taken port quietly fell back to the IPv4 wildcard. Fixes server-try-ports, server-call-listen-multiple-times.
- **A connect to `0.0.0.0` / `::` dials the loopback**, as libuv does on Windows. Fixes listen-ipv6only.
- A pipe path that exists but cannot be an `AF_UNIX` address answers `ECONNREFUSED`. Fixes pipe-connect-errors.

Harness and runner (`tools/`, `test/net/`):

- `net.Server(...)`, `net.Socket(...)` and `net.Stream(...)` without `new` become `new Server/Socket(...)`: bytes-stats, connect-buffer, connect-buffer2 and others.
- Like `test/common/index.js`, the bundle raises net's attempt timeout tenfold through `platformTimeout`. Two autoselectfamily files assert the raised value.
- `../common/dns` gains `createMockedLookup`. It is a function-valued field: as a method, its returned function is lost (zun#138/#170).
- New `../common/net` (`tools/harness/net.ts`): `options` and `checkSupportReusePort`. The check rejects, because there is no `reusePort` path yet, so reuseport skips.
- `test/net/NODE_FIXTURES.txt` lists `test/fixtures/empty.txt`.
- The runner forwards the autoselection flags from `// Flags:`.

## Engine-side causes (UrubuCode/zun)

| Issue | Symptom | Files blocked here |
|---|---|---|
| [#147](https://github.com/UrubuCode/zun/issues/147) ([comment](https://github.com/UrubuCode/zun/issues/147#issuecomment-7038794150)) | A closure reading a `const` declared later in the same function throws `ReferenceError` | bytes-read, pingpong |
| [#94](https://github.com/UrubuCode/zun/issues/94) ([comment](https://github.com/UrubuCode/zun/issues/94#issuecomment-7038798588)) | A top-level `let` mutated in a function declaration is stale in a closure | socket-local-address |
| [#92](https://github.com/UrubuCode/zun/issues/92) ([comment](https://github.com/UrubuCode/zun/issues/92#issuecomment-7038799096)) | Spread arguments inside a function body do not compile | perf_hooks, socket-end-callback |
| [#140](https://github.com/UrubuCode/zun/issues/140) ([comment](https://github.com/UrubuCode/zun/issues/140#issuecomment-7038799639)) | `new Error().constructor !== Error` | socket-write-after-close |
| [#112](https://github.com/UrubuCode/zun/issues/112) ([comment](https://github.com/UrubuCode/zun/issues/112#issuecomment-7038789418)) | A method replaced on a class **prototype** is ignored by calls through `any` | connect-call-socket-connect |
| [#107](https://github.com/UrubuCode/zun/issues/107) ([comment](https://github.com/UrubuCode/zun/issues/107#issuecomment-7038800199)) | `eval` / `new Function` are disabled under `--ext` | binary |
| [#139](https://github.com/UrubuCode/zun/issues/139) ([comment](https://github.com/UrubuCode/zun/issues/139#issuecomment-7038793709)) | A function returned from a function-valued field call panics on a property read | worked around in `tools/harness/dns.ts` |
| [#138](https://github.com/UrubuCode/zun/issues/138), [#170](https://github.com/UrubuCode/zun/issues/170) | A method called through `any` loses a returned function | worked around (harness fields) |
| [#81](https://github.com/UrubuCode/zun/issues/81), [#103](https://github.com/UrubuCode/zun/issues/103) | Block-scoped / self-referential `const server = net.createServer(...).listen(cb)` | suspected in connect-options-allowhalfopen (not confirmed) |
| not filed (not minimized) | `zun: runtime error: toString: expected a number at <closure>` | connect-options-allowhalfopen |

Repros (`zun run`, no extension needed):

```ts
// #147
function outer(): void {
  const show = (): void => { console.log(later.n); };
  const later: any = { n: 7 };
  show(); // ReferenceError: later is not defined
}
outer();

// #94
let conns = 0;
const check = (): void => { console.log(conns); };
function bump(): void { conns++; }
bump(); bump();
check(); // 0, expected 2

// #112 (prototype form)
class S { connect(a?: any): any { console.log("original"); return this; } }
const orig: any = (S as any).prototype.connect;
(S as any).prototype.connect = function (this: any): any { console.log("patched"); return orig.apply(this, arguments); };
const s: any = new S();
s.connect(1); // "original" only

// #139 (field form)
function mk(a?: any): any { const l: any[] = [a]; return function (): any { return l[0]; }; }
class H { mk: any = mk; }
const h: any = new H();
console.log(h.mk(1)["x"]); // panic: value.rs:228 expected object, found Function
```

## Library-side causes not fixed (UrubuCode/zun-node)

| Issue | Cause | Files |
|---|---|---|
| [#9](https://github.com/UrubuCode/zun-node/issues/9) (new) | No handle model: `server._handle.onconnection`/`clientHandle`, `internalBinding('tcp_wrap'/'stream_wrap')`, `listen({ fd })`, harness `cluster.setupPrimary` | server-keepalive, server-nodelay, persistent-nodelay, persistent-ref-unref, server-listen-handle, listen-handle-in-cluster-2, end-close, listen-fd0, socket-constructor |
| [#10](https://github.com/UrubuCode/zun-node/issues/10) (new) | The global `events.captureRejections = true` is ignored by new emitters | server-capture-rejection |
| [#11](https://github.com/UrubuCode/zun-node/issues/11) (new) | Harness virtual clock falls behind real-time I/O. Large writes are slow (base64 over the ABI, 64 KiB reads) | autoselectfamily, bytes-written-large, write-fully-async-hex-string |
| [#6](https://github.com/UrubuCode/zun-node/issues/6) ([comment](https://github.com/UrubuCode/zun-node/issues/6#issuecomment-7038819413)) | Harness: `../common/gc`, the `gc` global | connect-memleak, write-fully-async-buffer |
| not filed | The `ipc` child does not report `ready` before the parent's checks run. Likely child start-up time through the launcher under load. Not root-caused. | child-process-connect-reset |

## Per-test table (the 25 remaining failures)

Every other file passes. The full table is [`../../test/net/RESULTS.md`](../../test/net/RESULTS.md).

| Test | Status | Cause | Issue |
|---|---|---|---|
| autoselectfamily | assertion (mustCall) | 4 × 2.5 s attempt timeouts against the 12 s real-time I/O deadline and the slower virtual clock | zun-node#11 |
| binary | runtime | `eval` disabled under `--ext` | zun#107 |
| bytes-read | runtime | closure reads a later `const` | zun#147 |
| bytes-written-large | timeout | 30 MB through base64 ABI | zun-node#11 |
| child-process-connect-reset | assertion | IPC `ready` never seen (child start-up) | not filed |
| connect-call-socket-connect | assertion | prototype patch not dispatched | zun#112 |
| connect-memleak | runtime | `../common/gc` | zun-node#6 |
| connect-options-allowhalfopen | runtime | engine `toString: expected a number` | not filed |
| end-close | runtime | `internalBinding('stream_wrap')` | zun-node#9 |
| listen-fd0 | runtime | `listen({ fd })` | zun-node#9 |
| listen-handle-in-cluster-2 | runtime | `internalBinding('tcp_wrap')` | zun-node#9 |
| perf_hooks | type error | spread in a function body | zun#92 |
| persistent-nodelay | runtime | `internalBinding('tcp_wrap')` | zun-node#9 |
| persistent-ref-unref | runtime | `internalBinding('tcp_wrap')` | zun-node#9 |
| pingpong | runtime | closure reads a later `const` | zun#147 |
| server-capture-rejection | assertion | global `captureRejections` | zun-node#10 |
| server-keepalive | assertion | `server._handle.onconnection` | zun-node#9 |
| server-listen-handle | runtime | `internalBinding('tcp_wrap')` | zun-node#9 |
| server-nodelay | assertion | `server._handle.onconnection` | zun-node#9 |
| socket-constructor | runtime | harness `cluster.setupPrimary`, `{ fd }` | zun-node#9 |
| socket-end-callback | type error | spread in a function body | zun#92 |
| socket-local-address | assertion | stale top-level `let` in a closure | zun#94 |
| socket-write-after-close | assertion | `err.constructor !== Error` | zun#140 |
| write-fully-async-buffer | runtime | `gc` global | zun-node#6 |
| write-fully-async-hex-string | timeout | 40 MB of hex writes through base64 ABI | zun-node#11 |

## Ranked fix plan

1. **Handle model** (zun-node#9, library, 9 files):
   - A server wrap object with a replaceable `onconnection(err, clientHandle)`, which `__netOnConnection` calls.
   - `clientHandle` built from `__netHandleWrap`.
   - A `tcp_wrap`/`stream_wrap` harness binding over the same wraps.
   - Then `listen(handle)`, and `{ fd }` for sockets the loop already owns.
2. **zun#147 and zun#94** (engine, 3 files): scoping of closures over later and mutated bindings.
3. **zun#92** (engine, 2 files): spread arguments.
4. **I/O throughput** (zun-node#11, library, 2 files): pass bytes rather than base64 over the ABI, and read more than 64 KiB per call. That needs an ABI byte-buffer type. Also lock the virtual clock to real time while sockets are pending (1 file).
5. **`events.captureRejections` default** (zun-node#10, library, 1 file).
6. **Harness `gc`** (zun-node#6, 2 files): a `gc()` that is a no-op, and `onGC` via `FinalizationRegistry` if the engine has it.
7. **zun#112, zun#140, zun#107** (engine, 1 file each).

Per-test results: [`../../test/net/RESULTS.md`](../../test/net/RESULTS.md).
