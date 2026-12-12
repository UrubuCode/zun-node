# `diagnostics_channel` against Node.js v25's test corpus: study and fix report

Branch `feat/diagnostics-channel-next`. Oracle: `nodejs/node@v25.0.0`,
`test/parallel/test-diagnostics-channel*.js` (49 files), on Windows, with the release `zun`
engine (2026-11-18) and `zun_node.dll`.

## Numbers

| Measurement | Passing |
|---|---|
| README before this branch | 18 / 49 (36.7%) |
| Re-measured at the branch point, same engine | 18 / 49 (36.7%) |
| Final, this branch | **26 / 49 (53.1%)** |

### How it was measured

Both runs used the full runner:

    tools/run_node_tests.sh --zun <zun.exe> --ext <zun_node.dll> --module diagnostics_channel --jobs 4 --timeout 60

Both binaries were private copies in a scratch directory, and `TMPDIR` pointed into that
directory too. The final run used a `zun_node.dll` and `zun-node-run.exe` rebuilt from this
branch (`cargo build --release` with a private `CARGO_TARGET_DIR`), because the `src/io`
fix is native code. `test/diagnostics_channel/RESULTS.md` and the README block are the
final run's output.

To check the `net` changes for regressions, I re-ran 50 of the 79 `test-net-*` files that
pass in `test/net/RESULTS.md` with the new binaries. All 50 still pass. The other 29 were
not run: the run hit its time limit on the shared machine.

## What was fixed (library side)

Listed in order of files unblocked.

1. **The bundler now rewrites `common.must*` inside a multi-line promise reaction list.**
   Unblocks `tracing-channel-promise` and `-promise-error`. The `.then(common.mustCall`
   rewrite only worked when both were on one line. A `.then(` at the end of a line kept
   the boxed helpers on the next lines, and `then` never calls a box. A perl pass now
   tracks the open argument list by parenthesis depth. Line numbers do not move.
   (`tools/bundle_node_test.sh`)
2. **New `http.*` channels** (2 files: `-http`, `-http-server-start`):
   - Client side: `http.client.request.created`, `.start`, `.error` and
     `http.client.response.finish`.
   - Server side: `http.server.response.created`, `http.server.request.start` and
     `http.server.response.finish`.
   - The bundler rewrites `instanceof http.Server` to `__HttpServer`, because the
     published `Server` is a factory.
3. **New `udp.socket` and `worker_threads` channels** (2 files). `src/console/console.ts`
   already had a hook that `diagnostics_channel` fills in. It gains a generic
   `__dcBuiltinPublish(name, message)`, so any built-in module can publish whether or not
   `diagnostics_channel` is in the bundle. When it is not, the call does nothing.
4. **An omitted `thisArg` now means no receiver** (1 file: `-bind-store`). This works
   around zun#83: the omitted argument arrives as `null`, and `arguments.length` counts
   the padded slot too. So `runStores`/`trace*` now read a `null` receiver as
   `undefined`. The cost is that an explicit `null` receiver is lost.
5. **New `net.*` channels, with Node's listen behaviour** (1 file:
   `-net-client-socket-tls`, and `-net` is now blocked only by an engine bug):
   - New channels: `net.client.socket`, `net.server.socket`, and the
     `net.server.listen` tracing channel.
   - `tls.TLSSocket` publishes itself rather than its TCP transport.
   - `listen()` with no host or an IP literal now binds synchronously, as Node does. The
     `'listening'` and `'error'` events still arrive on a later tick.
   - Native fix in `src/io/mod.rs`: a second `listen()` on a port that is in use now
     fails with `EADDRINUSE` on Windows. Two things let it succeed before:
     - the wildcard bind fell back to `0.0.0.0` on any error;
     - `SO_REUSEADDR` was set, which on Windows allows binding a port another socket is
       listening on.
   - `test/diagnostics_channel/NODE_FIXTURES.txt` now downloads the `agent1` key files.

## Per-test table (failing tests, final run)

| Test | Status | Cause | Issue |
|---|---|---|---|
| `-gc-maintains-subcriptions` | runtime | `global.gc()`: there is no way to force a GC | zun#184 (commented) |
| `-gc-race-condition` | runtime | same | zun#184 |
| `-memory-leak` | bundle failed | `../common/gc` plus forced GC | zun#184 |
| 13 × `-http2-*` | bundle failed | there is no `node:http2` module | library (not filed; missing module) |
| `-module-import`, `-module-import-error` | assertion | dynamic `import()` is not routed through a `module.import` tracing channel, because there is no ESM loader | library/engine (zun#4 territory) |
| `-module-require`, `-module-require-error` | runtime / bundle failed | there is no runtime CJS `require` in bundle mode, so nothing to publish `module.require` from | zun#4 |
| `-net` | runtime | a closure reads a `const` declared later in the same scope (`server`) | zun#147 (commented). With the `const` hoisted by hand the file passes. The `HOIST_FORWARD_CONSTS` bundler pass on `feat/timers-next` should fix it once merged |
| `-tracing-channel-callback` | type error | a seven-argument call on an `any` receiver does not compile | zun#10 (commented). With the calls rewritten to `.apply` the file passes |
| `-tracing-channel-promise-unhandled` | assertion | `process.on('unhandledRejection')` is never emitted, and managed code has no hook to see the rejection | **zun#208 (new)** |

All other files pass (26). The caveat in `test/diagnostics_channel/README.md` still applies:
`-tracing-channel-promise-run-stores` passes for the wrong reason.

## Engine repros

- **zun#83, new symptom:** `arguments.length` reports 3 for `k.m(1, 2)` when `m(a, b, c?,
  ...rest)`, so the omitted slot cannot be detected. Posted as a comment.
- **zun#208:** `Promise.reject(new Error("test"))` prints `UnhandledPromiseRejection` and
  exits 0, and no managed hook is called.
- **zun#147:** a Countdown callback created before `const server = ...` throws
  `ReferenceError` when it runs. Posted as a comment.

## Ranked fix plan

1. zun#147, or merge the `HOIST_FORWARD_CONSTS` pass from `feat/timers-next`: +1 (`-net`).
2. zun#10, the dynamic-call arity cap: +1 (`-tracing-channel-callback`).
3. zun#208, an unhandled-rejection hook, then `process` emits `unhandledRejection`: +1.
4. zun#184, a forced GC intrinsic: +2 or +3.
5. A runtime `require` or ESM loader that has trace points (zun#4): +4.
6. A `node:http2` module: +13. This is the largest block, and it is a whole subsystem.
