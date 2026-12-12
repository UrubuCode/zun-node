# worker_threads / MessageChannel / BroadcastChannel — corpus study

Corpus: Node v25.0.0 `test/parallel/test-worker*`, `test-messagechannel*`,
`test-messageport*`, `test-broadcastchannel*` (141 files). Measured with

```sh
bash tools/run_node_tests.sh --zun <zun> --ext <zun_node.dll> --module worker_threads --timeout 120
```

on a heavily loaded Windows machine (several agents sharing it); `--timeout 120`
because bundling one `eval` worker can take a minute there.

## Before / after

| | pass |
|---|---|
| Before (README, branch point `edf81a0`) | **51 / 141** |
| After commit `dda8ebf` (clean run) | 61 / 141 |
| After `07d7476` (this branch, clean run) | **70 / 141** |

## What was fixed (library side)

| Cause | Fix | Tests unblocked |
|---|---|---|
| No `util.inspect.custom` on `MessagePort`/`BroadcastChannel` (engine used to drop symbol-keyed properties on class objects; that works now) | Installed Node's inspectors on both prototypes | `test-broadcastchannel-custom-inspect`, `test-worker-message-port-inspect-during-init-hook` (with the next row) |
| `async_hooks.createHook` missing | `createHook`/`AsyncHook` with `init`/`destroy` for the resources zun-node announces: `MESSAGEPORT` (each port) and `WORKER` (a handle with `hasRef()` that goes `undefined` one turn after exit); `Worker.ref()/unref()` also ref the public port | `test-messageport-hasref`, `test-worker-hasref`, `test-worker-messageport-hasref` |
| `test/common/tick` not in the harness | `tools/harness/tick.ts` | (needed by `test-worker-message-port-transfer-self`) |
| Own `__WtDOMException` class: `err.constructor.name` was `__WtDOMException`, and `instanceof DOMException` hit the engine's global (see E1) | Raise the engine's own `DOMException` | `test-worker-message-port-transfer-self`, `-transfer-closed` (with the next row) |
| zun#34: a top-level destructuring is invisible to function declarations, and the bundler only split it for a bare-reference right-hand side | The bundler now also splits a column-0 `const { a, b } = <any expr>;` through a top-level temporary | `-transfer-closed`, `test-worker-exit-event-error`, others reading `port1`/`port2` inside a function |
| Transferred `ArrayBuffer` kept its bytes (`byteLength` stayed 10) | Detach via `ArrayBuffer.prototype.transfer()` after the clone (the clone holds a byte copy) | `test-worker-message-port-arraybuffer`, `-transfer-target`, part of `test-worker-message-channel` |
| `receiveMessageOnPort(broadcastChannel)` returned `entry.data` of a raw value | Return the queued value itself | part of `test-worker-broadcastchannel` |
| C++-side `ERR_INVALID_ARG_TYPE` was a `NodeError` subclass | Plain `TypeError` + `code`, with an own `constructor` (zun#140 workaround) | part of `test-worker-message-port` |
| `threadId`/`threadName` unchanged after exit | `-1` / `null` before `'exit'` | `test-worker-safe-getters`, `test-worker-thread-name` |
| Worker `process` had no disabled stubs | `abort/chdir/send/disconnect(+set*id)` stubs with `.disabled`, throwing `ERR_WORKER_UNSUPPORTED_OPERATION`; `channel`/`connected` throw on read; `_debug*` hooks removed | `test-worker-unsupported-things` |
| `BroadcastChannel` methods accepted any receiver | `ERR_INVALID_THIS` brand check | part of `test-worker-broadcastchannel` |
| Bundler rewrote `` `new URL` `` inside a regex literal to `new NodeURL` | Undo the rewrite inside backquotes | `test-worker-unsupported-path` (with the next row) |
| Runner ran tests from its own cwd; Node runs from the repo root (relative path in `-unsupported-path` started with `../`) | `run_node_tests.sh` runs the worker_threads corpus from `$WORK` | `test-worker-unsupported-path` |

Cross-module note: the destructuring split (`UNPACK_MODULE_DESTRUCTURING`) runs
for every module's bundles. It only rewrites column-0 single-line patterns of
plain names / `key: alias` pairs, and evaluates the right-hand side once, so it
is semantics-preserving, but other corpora should be remeasured.

## Engine bugs found (issue drafts)

`gh issue create` was refused by the session's permission classifier, so the
issues below are **drafts, not filed**. Existing issues that match are linked.

**E1 — `x instanceof Name` binds to a top-level/global class even when a local
`const Name` shadows it.** (new, not filed)

```ts
class A extends Error {}
class Other {}
function check(e: any): void {
  const Other = e.constructor;
  console.log(e instanceof Other);   // expected true, prints false
  const C = e.constructor;
  console.log(e instanceof C);       // true
}
check(new A("x"));
```
Blocks: worked around here for `DOMException`; any test naming a local after a
global constructor.

**E2 — Assigning a *function* to a class setter through an `any` receiver
bypasses the setter** (a non-function value does call it). Related to closed
zun#79. (new, not filed)

```ts
class P { slot: any = null; get onx(): any { return this.slot; }
          set onx(v: any) { console.log("setter"); this.slot = v; } }
const p: any = new P();
p.onx = 5;          // "setter"
p.onx = () => 1;    // no "setter"; p.slot stays 5, p.onx reads the function
```
Keeps the bundler's `port.onmessage = fn` -> `port.__wtHandlers.message = fn`
rewrite alive.

**E3 — `Function.prototype.toString` returns `[function]`, not the source.**
(new, not filed)

```ts
const meow = () => 'meow';
console.log(`${meow}`);   // Node: () => 'meow'   Zun: [function]
```
Blocks every `new Worker(`${fn}` / `(${fn})()`, { eval: true })`:
`test-worker-workerdata-messageport`, `-broadcastchannel` (later blocks),
`-message-port-drain`?, `-no-stdin-stdout-interaction`?, `-exit-code`,
`-name` (already passing parts), `-crypto-sign-transfer-result`.

**E4 — `new TypeError().constructor !== TypeError`**: existing
[zun#140](https://github.com/UrubuCode/zun/issues/140). Worked around for the
transfer-list errors.

**E5 — `Reflect.get(target, key, receiver)` ignores `receiver`** (the getter
runs with `this` = target). (new, not filed) Seen in `test-worker-broadcastchannel`
(`Reflect.get(BroadcastChannel.prototype, 'name', {})`); the brand check
throws anyway, so no longer blocking.

**E6 — Object-literal generator method returns no generator**
(`{ *[Symbol.iterator]() {} }` -> "did not return an object"): existing
[zun#110](https://github.com/UrubuCode/zun/issues/110). Blocks `test-messagechannel`.

**E7 — Interpreter panic `value.rs:228: expected object, found Bool(true)`**
in `test-worker-message-channel.js` (third block onwards: an eval worker
receiving a transferred port while `EventTarget.prototype` is frozen). Not
minimized; `Object.freeze(EventTarget.prototype)` + subclass construction alone
does not reproduce it.

**E8 — A method read as a value through `any` answers `undefined` but calling
it works** (`typeof ab.transfer === "undefined"`, `ab.transfer()` detaches):
existing [zun#19](https://github.com/UrubuCode/zun/issues/19)-family /
[zun#166](https://github.com/UrubuCode/zun/issues/166).

**E9 — Top-level destructuring invisible to functions**: existing
[zun#34](https://github.com/UrubuCode/zun/issues/34) (worked around in the bundler).

Also still open from earlier work and visible here: class called without `new`
(`MessagePort()` must throw `ERR_CONSTRUCT_CALL_INVALID`), `spread arguments are
not lowered yet` (zun, `test-worker-message-event`), `cannot add String and
Function` type error (`-message-port-move`), no `WebAssembly`, `eval`/`new
Function` disallowed (`-cleanexit-with-js`), "async turn went idle with the
entry point still suspended" (`-data-url`).

## Remaining failures (71), by cause

| Test | Status | Cause | Side |
|---|---|---|---|
| test-messagechannel | assertion | E6 generator-method iterable | engine |
| test-worker-abort-on-uncaught-exception-terminate | timeout | not investigated (worker terminate during abort path; load-sensitive) | ? |
| test-worker-beforeexit-throw-exit | assertion | exit code 0 vs 1: a throw in a worker's `beforeExit` does not set the worker exit code | library |
| test-worker-broadcastchannel | assertion | later blocks; eval-worker source via E3 | engine |
| test-worker-cleanexit-with-js | parse | `eval`/code generation disallowed | engine |
| test-worker-cleanexit-with-moduleload | bundle | `require(variable)` (dynamic require) | bundler/engine |
| test-worker-cleanup-handles | runtime | `net` handle `fd` null on a socket created in a worker | library (net) |
| test-worker-cli-options | bundle | `internal/options` not shimmed | library (harness) |
| test-worker-cpu-profile | type error | `worker.startCpuProfile` missing (no profiler) | library/out of scope |
| test-worker-cpu-usage | type error | `worker.cpuUsage` missing | library |
| test-worker-crypto-sign-transfer-result | bundle | `require(${JSON.stringify(path)})` in eval worker | bundler |
| test-worker-data-url | assertion | engine "async turn went idle" with top-level await on a data: worker | engine |
| test-worker-debug | bundle | `inspector` module | out of scope |
| test-worker-environmentdata | bundle | `internal/worker` not shimmed | library (harness) |
| test-worker-error-stack-getter-throws | assertion | worker error whose `stack` getter throws: serialized message lost | library |
| test-worker-esm-exit | assertion | ESM fixture worker: unresolved require in fixture | bundler (ESM) |
| test-worker-esm-missing-main | parse | missing-main error path through the launcher (os error 2 instead of ERR_MODULE_NOT_FOUND) | library (launcher) |
| test-worker-execargv | assertion | `--no-warnings`-style execArgv not honoured in the worker (warning printed) | library |
| test-worker-exit-code | bundle | `../common/process-exit-code-cases` not in harness | library (harness) |
| test-worker-exit-from-uncaught-exception | runtime | `'error'` emitted with no listener after `process.exit` in the `uncaughtException` path | library |
| test-worker-heap-profile | type error | no heap profiler | out of scope |
| test-worker-heap-snapshot | assertion | `getHeapSnapshot` stream never ends | out of scope |
| test-worker-heapdump-failure | type error | `getHeapSnapshot(options)` arity | library (signature) |
| test-worker-http2-generic-streams-terminate | bundle | `http2` | out of scope |
| test-worker-http2-stream-terminate | bundle | `http2` | out of scope |
| test-worker-init-failure | bundle | unresolved `require` (child_process + ulimit) | bundler |
| test-worker-memory | bundle | `require(\'worker_threads\')` escaped in a template | bundler |
| test-worker-message-channel-sharedarraybuffer | assertion | SharedArrayBuffer is not shared across processes | architecture |
| test-worker-message-channel | engine panic | E7 | engine |
| test-worker-message-event | type error | spread arguments not lowered | engine |
| test-worker-message-mark-as-uncloneable | assertion | global `structuredClone` is the engine's, which ignores `markAsUncloneable` marks | library (needs a zun-node `structuredClone` shim) |
| test-worker-message-not-serializable | bundle | `internal/worker/io` | library (harness) |
| test-worker-message-port-constructor | assertion | class called without `new` | engine |
| test-worker-message-port-drain | runtime | `apply is not a function` inside the worker (`console.log` used as a listener over the link) | library? (not isolated) |
| test-worker-message-port-jstransferable-nested-untransferable | bundle | `internal/worker/js_transferable` | library (harness) |
| test-worker-message-port-message-before-close | assertion | 10 000 eval-worker round trips; times out / never resolves under load | perf |
| test-worker-message-port-move | type error | `String + Function` type error (checker) | engine |
| test-worker-message-port-terminate-transfer-list | timeout | not investigated | ? |
| test-worker-message-port-transfer-fake-js-transferable-internal | assertion | internal JSTransferable protocol | library (internal) |
| test-worker-message-port-transfer-fake-js-transferable | runtime | `module` not defined in bundle | bundler |
| test-worker-message-port-transfer-filehandle | assertion | `FileHandle` must be a DataCloneError unless transferred | library (fs) |
| test-worker-message-port-transfer-native | assertion | native handles (`zlib`, etc.) must be DataCloneError | library |
| test-worker-message-port-wasm-module | runtime | no `WebAssembly` | engine |
| test-worker-message-port-wasm-threads | type error | no `WebAssembly` / checker field | engine |
| test-worker-message-port | assertion | `Object.getOwnPropertyNames(MessagePort.prototype)` lists EventTarget/EventEmitter methods (they are defined on the class instead of inherited) | library (design) |
| test-worker-message-type-unknown | assertion | `internal/test/binding` | out of scope |
| test-worker-messaging | assertion | `postMessageToThread` delivery count (1 vs 2) | library |
| test-worker-nearheaplimit-deadlock | assertion | resource limits not enforced | architecture |
| test-worker-nexttick-terminate | timeout | terminate during `nextTick` loop | library/perf |
| test-worker-no-stdin-stdout-interaction | assertion | worker stdout pipe ends before parent sees `'end'`; probably E3 too | library |
| test-worker-node-options | bundle | `../common/child_process` | library (harness) |
| test-worker-non-fatal-uncaught-exception | parse | `process._fatalException` missing | library (process) |
| test-worker-process-argv | assertion | worker `process.argv` loses the `argv` option tail (launcher path works standalone; not isolated) | library |
| test-worker-process-cwd | assertion | expects `AtomicsLoad` in a stack (shared-memory cwd cache) | architecture |
| test-worker-process-env-shared | assertion | `SHARE_ENV` is not shared across processes | architecture |
| test-worker-process-env | assertion | `Object.defineProperty(process.env, …)` must throw; `ZUN_NODE_*` vars leak into a worker's `env` | library (process) |
| test-worker-resource-limits | timeout | resource limits not enforced | architecture |
| test-worker-sharedarraybuffer-from-worker-thread | assertion | SharedArrayBuffer across processes | architecture |
| test-worker-stack-overflow-stack-size | assertion | `stackSizeMb` not honoured | architecture |
| test-worker-stdio-from-preload-module | runtime | `--require` not a valid worker execArgv here | library |
| test-worker-stdio | runtime | `worker.stdin` is null (no `stdin: true` support) | library |
| test-worker-syntax-error-file | parse | worker syntax error surfaces as a bundler parse error instead of a `SyntaxError` `'error'` event | library |
| test-worker-syntax-error | parse | same | library |
| test-worker-terminate-http2-respond-with-file | bundle | `http2` | out of scope |
| test-worker-terminate-microtask-loop | timeout | terminate cannot interrupt a microtask loop in the child | engine/arch |
| test-worker-terminate-ref-public-port | timeout | not investigated | ? |
| test-worker-terminate-timers | timeout | terminate during timers | library/perf |
| test-worker-track-unmanaged-fds | bundle | `require("fs")` (double quotes) unresolved | bundler |
| test-worker-vm-context-terminate | assertion | `vm` context in a worker | out of scope |
| test-worker-workerdata-messageport | parse | E3 (`${fn}` eval worker) | engine |
| test-worker-workerdata-sharedarraybuffer | assertion | SharedArrayBuffer across processes | architecture |

## Fix plan (ranked by tests per fix)

1. **E3 `Function.prototype.toString` (engine)** — every `${fn}` eval worker;
   ~5 files directly, more behind them.
2. **Worker error/exit semantics (library, `__wtOnClose`/`__wtParseFatal`)** —
   syntax errors as `'error'` events, `beforeExit` throw exit code, stack-getter
   errors, uncaught-exception path: `-syntax-error`, `-syntax-error-file`,
   `-beforeexit-throw-exit`, `-error-stack-getter-throws`,
   `-exit-from-uncaught-exception`, `-non-fatal-uncaught-exception` (6).
3. **Harness shims (tools/harness)** — `internal/worker`, `internal/worker/io`,
   `internal/options`, `../common/process-exit-code-cases`,
   `../common/child_process`, and bundler handling of `require("fs")` with
   double quotes / escaped quotes in templates: `-environmentdata`,
   `-message-not-serializable`, `-cli-options`, `-exit-code`, `-node-options`,
   `-track-unmanaged-fds`, `-memory` (~7, each still has its own real check).
4. **A zun-node `structuredClone`** that honours `markAsUncloneable` and
   native-handle rules: `-mark-as-uncloneable`, `-transfer-native`,
   `-transfer-filehandle` (3).
5. **Worker stdio** (`stdin: true`, stdout end ordering): `-stdio`,
   `-no-stdin-stdout-interaction` (2).
6. **MessagePort prototype shape** (inherit EventTarget methods instead of
   redefining them): `-message-port` (1, larger refactor).
7. Architecture (process-based workers): SharedArrayBuffer, `SHARE_ENV`,
   resource limits, stack size, `AtomicsLoad` — 8 files that need real threads.
