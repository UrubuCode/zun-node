# `timers` against Node.js v25's test corpus: study and fix report

Branch `feat/timers-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-timers*.js`
(58 files), on Windows, release `zun` engine (2026-11-18) plus `zun_node.dll`.

## Numbers

| Measurement | Passing |
|---|---|
| README before this branch | 38 / 58 (65.5%) |
| Re-measured at the branch point, same engine | 38 / 58 (65.5%) |
| Final, this branch | **55 / 58 (94.8%)** |

### How it was measured

Both runs used the full runner:

    tools/run_node_tests.sh --zun <zun.exe> --ext <zun_node.dll> --module timers --jobs 4 --timeout 60

The binaries were private copies in a scratch directory, so other jobs rebuilding the shared
`target/` could not change them during a run. The 60 s timeout, instead of the default
20 s, is because the machine was shared: at the branch point, `nan-duration-warning` and
`negative-duration-warning` timed out only because their re-executed children were still
bundling.

The final run used a `zun-node-run.exe` rebuilt from this branch (`cargo build --release
--bin zun-node-run`). `test-timers-timeout-promisified.js` and
`test-timers-immediate-promisified.js` need its `-p` fix, so anyone re-running needs that
binary too. `test/timers/RESULTS.md` and the README block are the final run's output.

## What was fixed (library side)

These are listed in order of files unblocked.

- **Bundler: block `const` read by an earlier closure** (6 files: `clearImmediate`,
  `immediate-unref`, `user-call`, `unenroll-unref-interval`, `refresh`, `args`). This is a
  workaround for zun#147/zun#103. A new `HOIST_FORWARD_CONSTS` pass in
  `tools/bundle_node_test.sh` turns `const X = ...` into `X = ...` and prepends
  `let X: any;` to the first statement of the block that mentions X. It fires only for an
  indented `const` that is read by one of these:
  - an earlier line of its own block;
  - its own multi-line initializer;
  - a later hoisted `function` declaration in the same block.

  Line numbers do not move.
- **`timers/promises` and `promisify`** (3 files: `timeout-`, `immediate-`,
  `interval-promisified`):
  - `setTimeout`/`setImmediate[util.promisify.custom]` are the promise functions.
  - The `'abort'` listeners that timers add are tracked, so `events.getEventListeners`
    sees them.
  - Aborting a promisified `setInterval` now clears the interval, as Node's `onCancel`
    does. Before, ticks piled up while the consumer was busy, and the `for await` loop
    never ended.
  - New harness module `internal/event_target` (`tools/harness/event_target.ts`, which
    serves `NodeEventTarget`).
- **`zun-node-run -p`** printed `console.log(<whole script>)`, a syntax error for
  `const a = require('assert'); expr`. It now prints the last top-level statement.
- **Bundler: `require('...')` inside a double-quoted literal** (the source of a `-pe` child)
  was being rewritten to `__node_assert`. It is now masked during the rewrite. The
  unresolved-`require` check also ignores `require(` inside one-line string literals.
- **Harness: `common.spawnPromisified`** holds `__ioPatience` while the child lives. A
  cold-cache child bundle outlasted the 12 s I/O deadline of the settle loop.
- **`AsyncLocalStorage` through timers** (`clearImmediate-als`). A `Timeout`/`Immediate`
  snapshots every entered store when it is created, and its callback runs inside that
  snapshot. The hook lives in `src/timers/timers.ts` (`__timerContextHooks`) and is filled
  by `src/async_hooks/async_hooks.ts`. Promise continuations are still not covered.
- **Throw in an immediate** (`immediate-queue-throw`). After an immediate throws, Node
  starts a new `processImmediate` pass, and that pass runs the next immediate before any
  `nextTick`. Here the next immediate is now fired synchronously after the throw. This
  covers both an uncaught throw and a throw routed to a domain:
  `src/domain/domain.ts`'s `__domainRunCallback` now returns whether the callback threw.
- **`internalBinding('timers').getLibuvNow()`** now reads `Date.now()` since the run
  started, which follows the VM's virtual clock. It used to read `performance.now()`,
  which is epoch-based here and real time. **V8 natives syntax**
  (`eval('%OptimizeFunctionOnNextCall(f)')`) is rewritten to `undefined`. Together these
  fix `now` and `fast-calls`.
- **`Timeout#unref` on a foreign receiver** (`unref`, `t.unref.bind({})`). The receiver is
  read through `any`, working around zun#205.
- **`[].slice.call(arguments)`** becomes `Array.from(arguments)` (`args`, zun#17).
- **Harness module `internal/linkedlist`** (`tools/harness/linkedlist.ts`): `linked-list`.

## Per-test table

Every file that failed before or fails now.

| Test | Before | After | Cause | Issue |
|---|---|---|---|---|
| `test-timers-args.js` | ❌ type error | ✅ pass | `[].slice.call` (zun#17) plus a const read by a hoisted function (zun#147); bundler workarounds | zun#17, zun#147 |
| `test-timers-clearImmediate-als.js` | ❌ | ✅ pass | ALS context was not carried into timer callbacks | |
| `test-timers-clearImmediate.js` | ❌ | ✅ pass | closure over a later `const` (bundler workaround) | zun#147 |
| `test-timers-fast-calls.js` | ❌ runtime | ✅ pass | `eval('%...')` natives syntax | |
| `test-timers-immediate-promisified.js` | ❌ bundle | ✅ pass | `internal/event_target`, `promisify.custom`, `-p` child, `require` in a string, child outliving the I/O deadline | |
| `test-timers-immediate-queue-throw.js` | ❌ assertion | ✅ pass | no new immediate pass after a throw | |
| `test-timers-immediate-queue.js` | ❌ timeout | ❌ timeout | no libuv *check* phase: a self-requeuing immediate always runs ahead of a due 1 ms timer | zun-node#19 (depends on zun#162) |
| `test-timers-immediate-unref.js` | ❌ | ✅ pass | closure over a later/own-initializer `const` | zun#147, zun#103 |
| `test-timers-interval-promisified.js` | ❌ bundle | ✅ pass | as immediate-promisified, plus abort did not clear the interval | |
| `test-timers-linked-list.js` | ❌ bundle | ✅ pass | no `internal/linkedlist` | |
| `test-timers-nan-duration-warning.js` | ❌ timeout | ✅ pass | machine load: the re-executed children outlasted 20 s | |
| `test-timers-negative-duration-warning.js` | ❌ timeout | ✅ pass | same | |
| `test-timers-now.js` | ❌ assertion | ✅ pass | `getLibuvNow()` was epoch-based; natives syntax | |
| `test-timers-ordering.js` | ❌ assertion | ❌ assertion | **engine**: a 1 ms timer armed inside a timer callback fires at the same virtual `Date.now()` (`current ts 6 < prev ts 6 + 1`) | zun#162 (commented) |
| `test-timers-refresh.js` | ❌ | ✅ pass | closure in a `const`'s own initializer | zun#103 |
| `test-timers-socket-timeout-removes-other-socket-unref-timer.js` | ❌ | ❌ | **net library**: a client socket with only an `'end'` listener never gets `'end'`. The server's `setTimeout(1)` fires and `end()`s both sides. `feat/net-next`'s "'end' for a socket nobody reads" fix targets exactly this; not verified here because that branch is not merged | (net, feat/net-next) |
| `test-timers-timeout-promisified.js` | ❌ bundle | ✅ pass | as immediate-promisified | |
| `test-timers-unenroll-unref-interval.js` | ❌ | ✅ pass | closure in a `const`'s own initializer | zun#103 |
| `test-timers-unref.js` | ❌ | ✅ pass | a method called with a foreign receiver throws `Cannot read private member` | zun#205 (new) |
| `test-timers-user-call.js` | ❌ | ✅ pass | closure over a later `const` | zun#147 |

The README-era rows for `dispose`, `promises-scheduler`, `to-primitive`, `api-refs`,
`this`, `unrefed-in-callback` and the warning files already passed at the branch point.
`test/timers/README.md`'s "Blockers, by cause" table is older than that README text and
partly out of date.

## Engine reproductions

Filed:

- [zun#205](https://github.com/UrubuCode/zun/issues/205): a method called with a foreign
  receiver throws `Cannot read private member #_refed ...` on a *public* field read, and
  `this instanceof C` is `true` for that receiver (related to zun#134).

  ```ts
  class T { _refed: boolean; constructor() { this._refed = true; }
    unref(): any { if (this._refed) { this._refed = false; } return this; } }
  const t: any = new T();
  t.unref.bind({})();   // zun: TypeError: Cannot read private member; node: ok
  ```

Commented:

- [zun#162](https://github.com/UrubuCode/zun/issues/162#issuecomment-7041159772): nested
  `setTimeout(f, 1)` chains fire at `t = 0, 1, 2, 2, 2`. This is the last blocker of
  `test-timers-ordering.js`.
- [zun#147](https://github.com/UrubuCode/zun/issues/147#issuecomment-7041160743): the
  hoisted-function shape.

  ```ts
  function outer(): void { const t: any = use(cb); function cb(): void { typeof t; } t(); }
  ```

  zun gives `undefined`, Node gives `function`.

## Library issues filed

- [zun-node#19](https://github.com/UrubuCode/zun-node/issues/19): immediates have no check
  phase (`test-timers-immediate-queue.js`), with a proposed one-macrotask-per-pass design.

No drafts are left unfiled.

## Ranked fix plan (by files unblocked)

| Rank | Fix | Owner | Files |
|---|---|---|---|
| 1 | Merge `feat/net-next` (`'end'` for an unread socket), then re-check `socket-timeout-removes-other-socket-unref-timer` | net | 1 |
| 2 | Virtual clock: a timer armed at *t* with delay *d* must not fire before *t + d* | zun#162 | 1 (`ordering`), and a prerequisite for rank 3 |
| 3 | Immediate check phase: one engine macrotask per pass | zun-node#19 | 1 (`immediate-queue`) |
| 4 | Remove the bundler workarounds once zun#147/#103/#17/#205 are fixed | engine | 0 (hygiene) |

## Files touched that may conflict with other branches

- `tools/bundle_node_test.sh`:
  - the `HOIST_FORWARD_CONSTS` pass, appended to the body pipeline;
  - two `REWRITE` rules (`[].slice.call(arguments)`, `eval('%...')`);
  - the `require`-in-string mask around `sed -f "$REWRITE"`;
  - `unresolved_requires()`;
  - `internal/linkedlist` and `internal/event_target` in `MODULE_SPECS` and the file
    table.

  Every branch edits this file.
- `tools/harness/common.ts` (`spawnPromisified` holds `__ioPatience`) and
  `tools/harness/binding.ts` (`getLibuvNow`).
- New `tools/harness/linkedlist.ts` and `tools/harness/event_target.ts`.
- `src/timers/timers.ts`, `src/async_hooks/async_hooks.ts` (instance registry and timer
  hooks), and `src/domain/domain.ts` (`__domainRunCallback` returns a boolean).
- `src/bin/zun-node-run.rs` (`-p` printing).
- `README.md` (timers block) and `test/timers/RESULTS.md`.
