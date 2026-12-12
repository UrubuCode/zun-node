# `domain` against Node.js v25's test corpus: study and fix report

Branch `feat/domain-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-domain-*.js`
(50 files), on Windows, release `zun` engine (2026-11-18) plus a `zun_node.dll` /
`zun-node-run.exe` built from this branch's base.

## Numbers

| Measurement | Passing |
|---|---|
| README before this branch | 30 / 50 (60.0%) |
| Re-measured at the branch point, same engine | 31 / 50 (62.0%) |
| Final, this branch | **35 / 50 (70.0%)** |

The branch-point 31 included one false pass: `test-domain-top-level-error-handler-throw`
exited 0 only because the parent's event loop ended before its forked child exited, so its
`'exit'` assertions never ran (see the `child_process` fix below). It is now a real pass.

### How it was measured

Both full runs used the runner:

    tools/run_node_tests.sh --zun <zun.exe> --ext <zun_node.dll> --module domain --jobs 4 --timeout 60   # branch point
    tools/run_node_tests.sh --zun <zun.exe> --ext <zun_node.dll> --module domain --jobs 4 --timeout 90   # final

The binaries were private copies in a scratch directory (`zun.exe` from the engine's
`target/release`, `zun_node.dll` and `zun-node-run.exe` from `cargo build --release` of this
branch into a private `CARGO_TARGET_DIR`), so other agents' rebuilds could not change them
mid-run. The runner exports `ZUN_NODE_EXT` and, since `zun-node-run.exe` sits next to the
dll, the `ZUN_NODE_SHIM`/`ZUN_NODE_ZUN`/`ZUN_NODE_BUNDLER`/`ZUN_NODE_BASH` variables that
the `fork()`/`exec(process.execPath)` children need. The longer final timeout is for the
shared machine: a cold child bundle can take over a minute. Every change in this branch is
TypeScript or bundler shell, so no rebuild of the dll was needed between the runs.
Single tests were iterated with a scratch script that downloads the file, runs
`tools/bundle_node_test.sh`, then `zun run --ext`, with the same environment.

## What was fixed (library side)

In order of files unblocked.

- **Bundler: `Function.call.bind(fn)`** (2 files: `-timer`, `-implicit-binding`).
  `Function.call` reads back `undefined` (zun#166), so Node's idiom
  `Function.call.bind(Object.prototype.propertyIsEnumerable)` died on `reading 'bind'`.
  It is now rewritten to the arrow it denotes, `(o, ...a) => (fn as any).apply(o, a)`
  (`.apply`, because a spread into a call does not lower, zun#92).
  `Object.prototype.propertyIsEnumerable` itself is readable now (zun#5 no longer blocks).
- **`stream` `'error'` emits go through the domain route** (1 file: `-fs-enoent-stream`).
  `src/stream/stream.ts` emitted `'error'` with `__evEmit` directly, bypassing the
  `__domainHooks.emit` slot that stands in for Node's patched
  `EventEmitter.prototype.emit`, so a stream added to a domain never reported there. New
  `__evEmitRouted` in `src/events/events.ts` (identical to `__evEmit` when `domain` is not
  bundled); the four stream `'error'` sites use it.
- **`child_process`: forked children keep the loop waiting, and `'disconnect'` is reported
  at exit** (1 file: `-uncaught-exception`, which failed about one run in two; and it
  exposed `-top-level-error-handler-throw`'s false pass).
  - A child with an IPC channel holds `__ioPatience` until it exits, as a `Worker` does. A
    cold child is still bundling when the harness's 12 s I/O deadline expires, and the
    parent used to give up with no message, exit or disconnect seen.
  - On the child's exit the parent reads what is left in the channel and closes it, rather
    than waiting for an EOF its loop might never poll.
- **`process`: a throw out of the uncaught-exception handler exits 7**
  (`-top-level-error-handler-throw`). A throw from the capture callback (a domain's
  `'error'` listener reaches it) or from an `'uncaughtException'` listener is Node's
  `kExceptionInFatalExceptionHandler`: print and exit 7, or 134 under
  `--abort-on-uncaught-exception`.
- **Bundler: indented `const assert = require('assert')` is deleted like a top-level one**
  (same file). The module was otherwise bound through an `any` local, and a call through
  it panics the interpreter on `assert`'s rest parameter (zun#11). This changes the
  bundle of any corpus test that requires a canonical binding inside a block; the deleted
  local named the value the outer binding already holds.

## Per-test table (final run)

Only failures are listed; every other file passes. `RESULTS.md` has the full list.

| Test | Status | Cause | Issue |
|---|---|---|---|
| `test-domain-abort-on-uncaught.js` | type error | `child_process.execSync(...escapedArgs)`: a spread into a method call does not lower. With the call hand-rewritten, the re-executed child then hung on a stale bundler lock | zun#92, zun-node#22 |
| `test-domain-add-remove.js` | assertion | `isEnumerable(e, 'domain')` is `true`: `EventEmitter.domain` is a declared, enumerable class field, because `defineProperty` on a typed instance poisons it (deviation 2 in `test/domain/README.md`) | zun#37 |
| `test-domain-async-id-map-leak.js` | bundle failed | needs `async_hooks.AsyncResource` and `../common/gc` (`onGC`); the VM cannot be asked to collect | library gap + engine |
| `test-domain-dep0097.js` | bundle failed | requires `inspector` | library gap |
| `test-domain-ee.js` | assertion | looks up the `kCapture` symbol with `Object.getOwnPropertySymbols`; `events` keeps it under a string key | zun#37 |
| `test-domain-emit-error-handler-stack.js` | type error | `err.expectedStackLength = 0` on a statically typed `Error` is a compile error | zun#37 |
| `test-domain-http-server.js` | assertion | needs `http` (`on is not a function` from the harness stub) | library gap |
| `test-domain-load-after-set-uncaught-exception-capture.js` | runtime | asserts on what `require('domain')` does at load time; the bundler inlines it ahead of the body | zun#4 |
| `test-domain-multi.js` | mustCall | needs `http` | library gap |
| `test-domain-multiple-errors.js` | assertion | `values.includes(fn)` is `false` for a function held in an array | zun#17 |
| `test-domain-promise.js` | parse | `vm` (code generation from strings), and promise continuations carry no domain (no async-hooks tier) | library gap + engine |
| `test-domain-set-uncaught-exception-capture-after-load.js` | assertion | load-time `require`, plus `Error.stackTraceLimit = Infinity` panics | zun#4, zun#20 |
| `test-domain-throw-error-then-throw-from-uncaught-exception-handler.js` | type error | `spawnSync(..., [...execArgv, ...])`-style spread | zun#92 |
| `test-domain-vm-promise-isolation.js` | parse | needs `vm` | library gap |
| `test-domain-with-abort-on-uncaught-exception.js` | runtime | `options` is `undefined` inside `testDomainExceptionHandling(cmdLineOption, options)`: a function declared in a block, whose parameter is both reassigned and captured by a closure, loses its argument | zun#178 (commented) |

## Engine repros

### Block-level function: reassigned + captured parameter reads `undefined` (zun#178)

```ts
if (Math.random() < 2) {
  function g(a, b) {
    if (a === 0) { b = 1; }
    const cb = function () { return b; };
    console.log(typeof a, typeof b, typeof cb());
  }
  g('s', { x: 2 });
}
```

zun prints `string undefined undefined`; node prints `string object object`. The same
function at top level is correct. Added to zun#178 (the function-expression form):
https://github.com/UrubuCode/zun/issues/178#issuecomment-7043099129

### Rest-parameter function called through an `any` binding panics (zun#11, known)

```ts
function check(...passed: any[]): void { if (!passed[0]) throw new Error("fail"); }
const alias: any = check;
alias(true); // panicked at crates\zun_interp\src\value.rs:228:22: expected object, found Bool(true)
```

This is why the harness's `assert`, bound to a block-level local, panicked.

### `Function.call` is undefined (zun#166, known)

`Function.call.bind(Object.prototype.propertyIsEnumerable)` throws `reading 'bind'`.
`typeof Function` is now `"function"`, and `Object.prototype.propertyIsEnumerable.call(o, k)`
works.

## Library issue filed

- https://github.com/UrubuCode/zun-node/issues/22: `zun-node-run` leaves a `.lock` behind
  when its bundler is killed, and every later child of that script waits 600 s. 51 such
  locks were in the shared cache directory during this study.

## Ranked fix plan

1. **zun#92, spread into a method call** (2 files). A library workaround is possible: a
   bundler rewrite of `obj.m(...xs)` to `obj.m.apply(obj, xs)`. But `-abort-on-uncaught`
   then needs its children to work, and that is blocked by item 3.
2. **zun#178, block function parameters** (1 file). Engine only. A bundler workaround that
   hoists block-level declarations out of their block would change scoping corpus-wide.
3. **zun-node#22, stale bundler locks** (makes `-abort-on-uncaught` and any re-executing
   test flaky). Library: record the PID in the lock.
4. **zun#37, typed-instance expandos** (3 files: `-add-remove`, `-ee`,
   `-emit-error-handler-stack`). Engine.
5. **zun#17, function identity in arrays** (1 file). Engine.
6. **Load-time `require`** (2 files). These need real CommonJS loading (zun#4) or a
   lazy-inlining mode in the bundler.
7. **Missing modules: `http`, `vm`, `inspector`, `async_hooks.AsyncResource` with GC**
   (6 files). Library, outside `domain`.
