# `perf_hooks` corpus report

Corpus: `nodejs/node@v25.0.0` `test/parallel/test-perf-hooks-*` and
`test-performance*` (20 files). Measured with
`tools/run_node_tests.sh --module perf_hooks --ext <zun_node.dll>` on the
release engine of 2026-11-19.

## Before / after

| | passing |
|---|---|
| Before (kind `zun-ts`, no `--ext`) | 5 / 20 |
| Same code, kind switched to `zun-ts+ext` | 6 / 20 (`test-performance-timeline.mjs` started passing) |
| After this branch | 11 / 20 |

## What was fixed (library side)

| Fix | Where | Unblocked |
|---|---|---|
| Corpus kind `zun-ts` -> `zun-ts+ext`: three files build a `Worker` or `spawnSync(process.execPath)`, i.e. a child Zun process, and the test fixture list was missing | `tools/run_node_tests.sh`, `test/perf_hooks/NODE_FIXTURES.txt` | `test-performance-timeline.mjs`; lets the worker/child tests reach their real assertions |
| The corpus timeout default is 120 s: the `Worker` in `test-perf-hooks-worker-timeorigin.js` is a child bundled on demand and takes ~50 s on a loaded machine | `tools/run_node_tests.sh` | `test-perf-hooks-worker-timeorigin.js` |
| `nodeTiming` milestones are strictly increasing (`nodeStart < v8Start < environment < bootstrapComplete`); `loopStart` is stamped on the first macrotask turn and `loopExit` on `'exit'`, armed lazily on the first `nodeTiming` / `eventLoopUtilization()` read | `src/perf_hooks/perf_hooks.ts` | `test-performance-nodetiming.js` |
| `util.inspect` indents an object nested in an array (Node's `formatArray` formats elements with `kArrayExtrasType`, +2 columns) | `src/util/util.ts` `__utilFormatArray` | `test-perf-hooks-resourcetiming.js` (util corpus re-run: unchanged 11/26, no regression) |
| `Histogram[util.inspect.custom]` (`Histogram { min, max, mean, exceeds, stddev, count, percentiles }`, `[ClassName]` at negative depth) — a prototype-level hook gets its receiver now that zun#1 is fixed | `src/perf_hooks/perf_hooks.ts` | `test-perf-hooks-histogram.js` (with the next row) |
| Histograms implement the worker_threads `__zunClone` protocol: a posted `RecordableHistogram` arrives over the *same* data, an `IntervalHistogram` as a plain `Histogram` | `src/perf_hooks/perf_hooks.ts` | `test-perf-hooks-histogram.js` |
| A `Worker` inherits its parent's `performance.timeOrigin` (`ZUN_NODE_TIME_ORIGIN`, published on `globalThis.__zunTimeOrigin`, so neither module needs the other bundled) | `src/perf_hooks/perf_hooks.ts`, `src/worker_threads/worker_threads.ts` | `test-perf-hooks-worker-timeorigin.js` |
| `internalBinding('performance').observerCounts`, recomputed on observe/disconnect and served by the harness | `src/perf_hooks/perf_hooks.ts`, `tools/harness/binding.ts` | `test-performanceobserver.js` now reaches its assertions (still blocked, see below) |
| V8 natives syntax (`eval('%OptimizeFunctionOnNextCall(f)')`) is dropped by the bundler — it only steers V8 tiering | `tools/bundle_node_test.sh` | `test-perf-hooks-histogram-fast-calls.js` |
| `timerify` constructor path: a construct call is detected by `this instanceof timerified` (`new.target` is always `undefined`, zun#131), constructed with `new` (spread into `new` is not lowered) and retried without arguments when the engine rejects arguments to a constructor-less class (zun#181); `name` is `timerified <name>` and `length` is the wrapped function's | `src/perf_hooks/perf_hooks.ts` `__perfTimerify`, `__perfConstruct` | `test-performance-function.js` gets past `new n(1, 'abc')` (still blocked, see below) |

## Per-test table

| Test | Status | Cause | Issue |
|---|---|---|---|
| `test-perf-hooks-histogram-fast-calls.js` | ✅ | fixed: natives-syntax `eval` dropped by the bundler | — |
| `test-perf-hooks-histogram.js` | ✅ | fixed: inspect hook + clone protocol (the old BigInt identity finding no longer reproduces) | — |
| `test-perf-hooks-resourcetiming.js` | ✅ | fixed: `util.inspect` array-element indentation (the old symbol-descriptor finding no longer reproduces) | — |
| `test-perf-hooks-usertiming.js` | ✅ | — | — |
| `test-perf-hooks-worker-timeorigin.js` | ✅ | fixed: worker adopts the parent's `timeOrigin` | — |
| `test-performance-eventlooputil.js` | ❌ engine | waits for `eventLoopUtilization().idle > 0`; the VM publishes no idle time / loop iteration (and the corpus's `Worker` half after that) | [zun#183](https://github.com/UrubuCode/zun/issues/183) |
| `test-performance-function-async.js` | ❌ engine | `const { performance: { timerify } } = …; timerify(doIt)` — a detached class method's first argument is eaten as the receiver; then `entry.name === 'doIt'` needs `fn.name` through a parameter | [zun#122](https://github.com/UrubuCode/zun/issues/122), [zun#123](https://github.com/UrubuCode/zun/issues/123) |
| `test-performance-function.js` | ❌ engine | (1) two sibling top-level blocks each declare `const obs = new PerformanceObserver(() => … obs.disconnect())`; the closures are bound to the *other* block's `obs`, so the first callback disconnects the second observer and it is dispatched with 0 entries; (2) `fn.name` is `""` for `function noop(){}` passed as an argument and for `const m = () => {}`; (3) `m.length` counts a defaulted parameter | [zun#81](https://github.com/UrubuCode/zun/issues/81), [zun#123](https://github.com/UrubuCode/zun/issues/123), [zun#95](https://github.com/UrubuCode/zun/issues/95) |
| `test-performance-gc.js` | ❌ engine | `--expose-gc` `globalThis.gc()` and `'gc'` entries: the VM exposes no way to force or observe a collection | [zun#184](https://github.com/UrubuCode/zun/issues/184) |
| `test-performance-global.js` | ❌ engine | the prelude's `performance` is `typeof 'function'`, absent from `globalThis`, and `performance = undefined` throws "Assignment to constant variable" | [zun#182](https://github.com/UrubuCode/zun/issues/182) |
| `test-performance-many-marks.js` | ❌ engine (timeout) | 10^6 `PerformanceMark` allocations; allocation cost grows with the live heap | [zun#93](https://github.com/UrubuCode/zun/issues/93) |
| `test-performance-measure-detail.js` | ✅ | — | — |
| `test-performance-measure.js` | ❌ engine | `setTimeout(…, 1000)` fires after ~1 ms of wall time and no clock managed code can read advances by the skipped delay, so `duration > 990` fails | [zun#162](https://github.com/UrubuCode/zun/issues/162) |
| `test-performance-nodetiming-uvmetricsinfo.js` | ❌ engine | the fixture asserts `uvMetricsInfo.loopCount === 1` inside a `setImmediate`; no loop-iteration count reaches managed code | [zun#183](https://github.com/UrubuCode/zun/issues/183) |
| `test-performance-nodetiming.js` | ✅ | fixed: increasing milestones, `loopStart`/`loopExit` stamped | — |
| `test-performance-resourcetimingbufferfull.js` | ✅ | — | — |
| `test-performance-resourcetimingbuffersize.js` | ✅ | — | — |
| `test-performance-timeline.mjs` | ✅ | passes since the corpus runs with `--ext` | — |
| `test-performanceobserver-gc.js` | ✅ | — | — |
| `test-performanceobserver.js` | ❌ engine | `observerCounts` is served now; the "Test Non-Buffered" block's `assert.strictEqual(obs, observer)` fails because sibling blocks' `const observer` bindings collide (same cause as `test-performance-function.js`) | [zun#81](https://github.com/UrubuCode/zun/issues/81) |

## Engine findings and repros

1. **Sibling top-level blocks share one scope; a self-referential initializer
   closure binds the other block's variable** (comment on zun#81).

   ```js
   class Box { constructor(cb, name) { this.cb = cb; this.name = name; } }
   const boxes = [];
   { const obs = new Box(() => obs.name, 'first');  boxes.push(obs); }
   { const obs = new Box(() => obs.name, 'second'); boxes.push(obs); }
   console.log(boxes[0].cb(), boxes[1].cb());   // zun: second first   node: first second
   ```

2. **Constructor-less class constructed with arguments through a dynamic value
   throws** (new: zun#181).

   ```js
   class N {}
   function viaAny(t, a) { return new t(a); }
   viaAny(N, 1);                 // zun: TypeError: invalid argument to built-in function
   Reflect.construct(N, [1]);    // same
   ```

3. **The prelude `performance` global is not a global binding** (new: zun#182).

   ```js
   console.log(typeof performance, typeof globalThis.performance); // zun: function undefined   node: object object
   performance = undefined;                                         // zun: TypeError: Assignment to constant variable.
   ```

4. **No event-loop metrics** (loop count, idle time) reach managed code (new: zun#183).

5. **No way to force or observe a GC** (new: zun#184).

6. **A detached class method eats its first argument** (comment on zun#122).

   ```js
   class Q { m(x) { return typeof x; } }
   const { m } = new Q();
   m(5);   // zun: 'undefined'   node: 'number'
   ```

7. **Function names are lost / not inferred** (comment on zun#123).

   ```js
   const m = (a, b = 1) => {};
   function h(fn) { return fn.name; }
   m.name;                     // zun: ''   node: 'm'
   h(function noop() {});      // zun: ''   node: 'noop'
   ```

8. **`Function.prototype.length` counts defaulted parameters** (comment on zun#95).
   `((a, b = 1) => {}).length` is 2; Node says 1.

9. **Timers do not wait and no clock shows the skipped delay** (comment on zun#162).

   ```ts
   const p0 = performance.now();
   setTimeout(() => console.log(performance.now() - p0), 1000);  // zun: 0   node: ~1000
   ```

10. **Allocation cost grows with the live set** (comment on zun#93): 10^6 marks
    do not finish in 20 s.

Minor, not filed separately: `new.target` is always `undefined` (already zun#131);
a spread into `new` is not lowered (`SEM0001 spread arguments are not lowered yet`,
same family as zun#92); a required parameter after a defaulted one is rejected
at compile time (`function (a, b = 1, c) {}` is valid JS).

Findings from the previous report that **no longer reproduce**: BigInt identity
across a value round-trip, and `writable: false` on a symbol-keyed property.

## Fix plan (ranked by tests unblocked)

1. **zun#81 — block scoping at top level** (2 tests: `test-performance-function.js`,
   `test-performanceobserver.js`). Engine: OXC adapter, top-level bare blocks.
   `test-performance-function.js` additionally needs #2.
2. **zun#123 + zun#95 — function `name` / `length`** (2 tests, together with #1/#3:
   `test-performance-function.js`, `test-performance-function-async.js`).
3. **zun#122 — detached methods** (1 test: `test-performance-function-async.js`).
   A library workaround is possible (expose `timerify` and the other
   `Performance` methods as own arrow-valued properties of the instance), but it
   changes the shape `util.inspect(performance)` prints and was not attempted.
4. **zun#183 — loop metrics** (2 tests: `test-performance-eventlooputil.js`,
   `test-performance-nodetiming-uvmetricsinfo.js`). Once the VM exposes a loop
   count and idle time, `PerformanceNodeTiming.idleTime`/`uvMetricsInfo` and
   `__perfEventLoopUtilization` in `src/perf_hooks/perf_hooks.ts` read them.
5. **zun#162 — real timer delays** (1 test: `test-performance-measure.js`).
6. **zun#182 — `performance` global** (1 test: `test-performance-global.js`);
   the bundler's `performance` -> `__zunPerformance` receiver rewrite in
   `tools/bundle_node_test.sh` can then be dropped.
7. **zun#184 — GC** (1 test: `test-performance-gc.js`).
8. **zun#93 — allocation cost** (1 test: `test-performance-many-marks.js`).

## Issues

New: [zun#181](https://github.com/UrubuCode/zun/issues/181),
[zun#182](https://github.com/UrubuCode/zun/issues/182),
[zun#183](https://github.com/UrubuCode/zun/issues/183),
[zun#184](https://github.com/UrubuCode/zun/issues/184).

Commented: [zun#81](https://github.com/UrubuCode/zun/issues/81#issuecomment-7029580747),
[zun#122](https://github.com/UrubuCode/zun/issues/122#issuecomment-7029581676),
[zun#123](https://github.com/UrubuCode/zun/issues/123#issuecomment-7029582261),
[zun#95](https://github.com/UrubuCode/zun/issues/95#issuecomment-7029582857),
[zun#162](https://github.com/UrubuCode/zun/issues/162#issuecomment-7029583402),
[zun#93](https://github.com/UrubuCode/zun/issues/93#issuecomment-7029603997).

No library-side bug was left unfixed, so no zun-node issue was opened.
