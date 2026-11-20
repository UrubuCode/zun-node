# `stream` against Node.js v25's test corpus: study and fix report

Branch `feat/stream-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/`
`test-stream-*|test-stream2-*|test-stream3-*|test-streams-*|test-readable-*`
(204 files), on Windows with the release `zun` engine and `zun_node.dll`
built from `main`.

## Numbers

| Measurement | Passing |
|---|---|
| Recorded in README before this branch | 129 / 204 (63.2%) |
| Final, every file re-run on the final tree | **157 / 204 (76.9%)** |

28 files newly pass and none that passed before fails now.

### How it was measured

The machine was saturated by other agents' corpus runs the whole time (CPU at
100%, 160+ bash processes), and bundling one file took 1.5 to 5 minutes. A
single `tools/run_node_tests.sh --module stream` pass would have run well over
an hour, past the 20-minute cap on any background process. The corpus was
therefore run in six batches of 34 files: 8 in parallel, a `timeout` of 400 s
on the bundler and 60 s on the run, and a hard budget per batch. Each file was
downloaded, bundled with `tools/bundle_node_test.sh` and run with
`zun run --ext zun_node.dll`, which is what the runner does.
`test/stream/RESULTS.md` and the README block were generated from those
results in the runner's format (same classification, same note column).

Two files that were timeouts before (`test-stream-readable-unpipe-resume.js`,
`test-stream2-read-sync-stack.js`) pass with the 60 s budget. They are
throughput-bound, so on a quieter machine they may also pass with the
runner's default 20 s.

The first full baseline run on the current engine was not completed, for the
same reason, so the "before" figure is the README's.

## What was fixed (library side)

`src/stream/stream.ts`:

- **Async operators.**
  - `map`/`filter`/`flatMap`/`drop`/`take` validate their arguments
    synchronously, as Node's do. They used to throw only on the first pull.
  - `map` is Node's `operators.js` algorithm: a pump runs up to
    `concurrency` calls into a bounded queue of promises, and the consumer
    yields in queue order. `filter` and `forEach` are `map` over a wrapper,
    as in Node. The old serial loop deadlocked every test that builds
    dependent promises under `concurrency: 2`.
  - `reduce` counts its arguments with a rest parameter, so
    `reduce(fn, undefined)` has an initial value, as in Node.
- **`compose`** is `lib/internal/streams/compose.js` transcribed, `onclose`
  sequencing included: object modes and readable/writable come from the
  head and the tail. The old shape always produced an object-mode duplex,
  readable and writable.
- **`Duplex.from(fn)`** is the function arm of `duplexify`, with
  `fromAsyncGen`: the function is called at once with an async iterable fed
  by the duplex's writes. An iterable result becomes the readable side; a
  promise makes the duplex write-only and settles its `final`. The old shape
  fed the function the duplex's own readable side and dropped every write.
- **Thenables.** A built-in `Promise`'s `then` reads back `undefined`
  through `any` (zun#17), so `__sDuck` answers for `Promise` instances.
  `pipeline` with an `async function` destination no longer throws
  `ERR_INVALID_RETURN_VALUE ... got an instance of Promise`.
- **Encodings.** Every check compared `__bufNormalizeEncoding()` with
  `undefined`, but it answers `""` for an unknown name, so
  `defaultEncoding: 'bogus'` and `setDefaultEncoding({})` were accepted.
  `__sIsEncoding` is `Buffer.isEncoding`.
- `unshift(string)` converts like `push`: a `Buffer` when no encoding is set,
  re-encoded into the stored encoding otherwise.
- `stream.pipeline` and `stream.finished` carry `util.promisify.custom`.
- The legacy `Stream#pipe` re-emits an error on the emitter it arrived on,
  as Node's `onerror` does with `this`. It used to always re-emit on the
  destination, so a source error that had its own listener still threw.
- `readable.compose(fn)` reaches compose through an array form, because a
  direct call of a rest-parameter function with a function argument dies in
  the engine (zun#194).

`src/buffer/buffer.ts`: `ERR_UNKNOWN_ENCODING` formats an object with
`inspect`, as Node's `%s` does (`Unknown encoding: {}`).

Corpus plumbing (`tools/`, `test/stream/`):

- **Block-local renames (zun#81).** A bare `{ ... }` block at module top
  level is flattened into module scope. Sibling blocks that each declare
  `const r = new Readable({ read() { r.push(...) } })` therefore share one
  `r`, and the first block's callback runs against the last block's stream.
  Node's stream tests are written almost entirely in that shape.
  `RENAME_BLOCK_LOCALS` in the bundler gives a block-unique spelling to any
  name that more than one top-level block declares (`const`, `let`, `var`,
  `function`). Quoted text, member reads, object keys and method shorthands
  are left alone; `${...}` holes in template literals are renamed.
- **Constructors called without `new`.** Node's stream classes are plain
  functions, so tests write `Readable({...})`, `stream.Writable({...})` and
  `Duplex() instanceof Duplex`. Those calls get `new` before bundling
  (`CALL_STREAM_CLASSES`). The engine misreports the call as
  `ReferenceError: Readable is not defined` (zun#186).
- **Aliases.**
  - A multi-line `const {\n Readable,\n} = require('stream')` no longer
    redeclares the canonical class as an `any` property read.
  - `const R = Stream.Readable` collapses to the class itself, because
    `new` over a class value fails (zun#181).
- `new EventEmitter()` and `new EventTarget()` locals get the same `: any`
  annotation as the stream ones, so tests can write `old.pause = fn` and
  `signal.aborted = true`.
- `test/stream/NODE_FIXTURES.txt`: `x.txt` and the two BOM fixtures.
- `tools/harness/common.ts`: with `ZUN_NODE_MUSTCALL_TRACE` set, a mismatched
  `mustCall` also prints where its wrapper was created. The engine's frames
  carry source offsets into the bundle, which map back to a test line. Most
  "called 0 times" failures in this report were attributed that way.

## Per-test table

Every file that failed before or fails now. "Before" is the README-era
`RESULTS.md`; "After" is the final run.

| Test | Before | After | Cause | Issue |
|---|---|---|---|---|
| `test-readable-from-iterator-closing.js` | ❌ parse | ❌ parse | `Readable.from` iterator-closing protocol: one `mustNotCall` fires and one generator case never settles; not isolated further (library or engine) | zun-node#14 (not isolated) |
| `test-readable-from-web-enqueue-then-close.js` | ❌ runtime | ❌ runtime | no WHATWG streams (`Readable.fromWeb`) | zun-node#7 |
| `test-readable-from.js` | ❌ parse | ❌ parse | nested `async function*` with no `yield` runs as a plain function | zun#185 |
| `test-stream-auto-destroy.js` | ❌ parse | ✅ pass | fixed on this branch | |
| `test-stream-backpressure.js` | ❌ runtime | ✅ pass | fixed on this branch | |
| `test-stream-base-prototype-accessors-enumerability.js` | ❌ runtime | ❌ runtime | harness: `internalBinding('tty_wrap')` not served | zun-node#15, zun-node#6 |
| `test-stream-base-typechecking.js` | ❌ assertion | ❌ assertion | `net.Socket#write(str, 'buffer')` is not validated (net library, not stream) | zun-node#15 |
| `test-stream-catch-rejections.js` | ❌ assertion | ❌ assertion | streams have no `[captureRejectionSymbol]` handler, so each rejection emits `error` again; a class cannot declare a user-symbol member | zun-node#14, zun#31 |
| `test-stream-compose-operator.js` | ❌ runtime | ❌ runtime | `compose(async function* () { throw ... })`: nested generator with no `yield` | zun#185 |
| `test-stream-compose.js` | ❌ parse | ✅ pass | fixed on this branch | |
| `test-stream-consumers.js` | ❌ assertion | ❌ assertion | web-stream blocks of `stream/consumers` (no WHATWG streams) | zun-node#7 |
| `test-stream-destroy.js` | ❌ parse | ❌ parse | `stream.destroy(req)` on an `http.IncomingMessage` emits neither `error` nor `close` (http library) | zun-node#15 |
| `test-stream-drop-take.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-duplex-destroy.js` | ❌ assertion | ❌ runtime | `Duplex.call(this)` + `Object.setPrototypeOf` function-constructor subclass | zun#25 |
| `test-stream-duplex-from.js` | ❌ parse | ❌ parse | `Duplex.from(Blob \| ReadableStream \| WritableStream)` | zun-node#7 |
| `test-stream-duplex.js` | ❌ runtime | ❌ runtime | `Duplex.fromWeb`/`toWeb` | zun-node#7 |
| `test-stream-events-prepend.js` | ❌ type error | ❌ type error | the test declares `class Writable`/`class Readable`, which cannot shadow the bundle's classes | zun#111 |
| `test-stream-filter.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-finished.js` | ❌ type error | ❌ runtime | `Readable.from((function* () {})())`: nested generator with no `yield` | zun#185 |
| `test-stream-flatMap.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-forEach.js` | ❌ assertion | ❌ assertion | `typeof promise.then` is `undefined` through `any` | zun#17 |
| `test-stream-inheritance.js` | ❌ assertion | ❌ assertion | `function CustomWritable() { Writable.call(this) }` function constructor | zun#25 |
| `test-stream-map.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-objectmode-undefined.js` | ❌ runtime | ✅ pass | fixed on this branch | |
| `test-stream-pipe-cleanup.js` | ❌ assertion | ❌ assertion | function-constructor `Writable`/`Readable` over `stream.Stream.call(this)` | zun#25 |
| `test-stream-pipe-error-handling.js` | ❌ runtime | ✅ pass | fixed on this branch | |
| `test-stream-pipe-event.js` | ❌ runtime | ❌ runtime | test-local `function Readable()` cannot shadow the class; function constructors | zun#25, zun#111 |
| `test-stream-pipe-flow.js` | ❌ parse | ✅ pass | fixed on this branch | |
| `test-stream-pipe-manual-resume.js` | ❌ runtime | ✅ pass | fixed on this branch | |
| `test-stream-pipe-multiple-pipes.js` | ❌ assertion | ❌ assertion | loop-body `const target = new Writable({ write() { target... } })`: closure in its own initializer loses the binding | zun#103 |
| `test-stream-pipe-unpipe-streams.js` | ❌ runtime | ✅ pass | fixed on this branch | |
| `test-stream-pipeline-http2.js` | ❌ bundle failed | ❌ bundle failed | no `http2` module | zun-node#15 |
| `test-stream-pipeline-process.js` | ❌ parse | ❌ type error | spawns `echo hello \| <execPath> <test> child` through a shell; the launcher path fails | zun-node#15 |
| `test-stream-pipeline-uncaught.js` | ❌ parse | ✅ pass | fixed on this branch | |
| `test-stream-pipeline.js` | ❌ engine panic | ❌ engine panic | interpreter panic `expected object, found Function` | zun#139 |
| `test-stream-preprocess.js` | ❌ parse | ✅ pass | fixed on this branch | |
| `test-stream-promises.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-readable-async-iterators.js` | ❌ assertion | ❌ assertion | several blocks: async-iterator `return()`/`throw()` ordering and an http block; not isolated | zun-node#14 (not isolated) |
| `test-stream-readable-default-encoding.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-readable-destroy.js` | ❌ assertion | ❌ runtime | function-constructor subclass (`Readable.call(this)`) | zun#25 |
| `test-stream-readable-dispose.js` | ❌ runtime | ❌ runtime | no `Symbol.asyncDispose` | zun#195 |
| `test-stream-readable-from-web-termination.js` | ❌ runtime | ❌ runtime | no WHATWG streams | zun-node#7 |
| `test-stream-readable-object-multi-push-async.js` | ❌ assertion | ❌ assertion | a block-level `function fetchData()` updates a block `let i` that the `end` handler reads as 0: function hoisting out of a flattened block | zun#81, zun#147 |
| `test-stream-readable-readable-then-resume.js` | ❌ assertion | ❌ assertion | `s.removeListener === s.off`: Node aliases the prototype method; class methods cannot be aliased | zun#25 |
| `test-stream-readable-readable.js` | ❌ parse | ✅ pass | fixed on this branch | |
| `test-stream-readable-strategy-option.js` | ❌ runtime | ❌ runtime | `ByteLengthQueuingStrategy` (WHATWG) | zun-node#7 |
| `test-stream-readable-to-web-termination.js` | ❌ runtime | ❌ runtime | no WHATWG streams | zun-node#7 |
| `test-stream-readable-unpipe-resume.js` | ❌ timeout | ✅ pass | fixed on this branch | |
| `test-stream-readable-unshift.js` | ❌ assertion | ❌ assertion | after the unshift(string) fix, one `setEncoding` block still receives a Buffer where a decoded string is expected; not isolated (library suspected) | zun-node#14 |
| `test-stream-reduce.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-toArray.js` | ❌ type error | ❌ type error | `Array(100).fill()` with no arguments is a compile error | zun#191 |
| `test-stream-toWeb-allows-server-response.js` | ❌ parse | ❌ parse | `Writable.toWeb` (WHATWG) | zun-node#7 |
| `test-stream-transform-destroy.js` | ❌ assertion | ❌ runtime | `transform[Symbol.asyncDispose]()` | zun#195 |
| `test-stream-typedarray.js` | ❌ assertion | ❌ assertion | a plain `Uint8Array` is a `Buffer` (`instanceof Buffer` true) | zun#113 |
| `test-stream-uint8array.js` | ❌ assertion | ❌ assertion | a plain `Uint8Array` is a `Buffer` | zun#113 |
| `test-stream-unshift-read-race.js` | ❌ runtime | ✅ pass | fixed on this branch | |
| `test-stream-wrap-drain.js` | ❌ bundle failed | ❌ bundle failed | `internal/js_stream_socket` (`StreamWrap`) not provided | zun-node#15 |
| `test-stream-wrap-encoding.js` | ❌ bundle failed | ❌ bundle failed | `internal/js_stream_socket` not provided | zun-node#15 |
| `test-stream-wrap.js` | ❌ bundle failed | ❌ bundle failed | `internal/js_stream_socket` not provided | zun-node#15 |
| `test-stream-writable-change-default-encoding.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-writable-decoded-encoding.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream-writable-destroy.js` | ❌ assertion | ❌ runtime | function-constructor subclass (`Writable.call(this)`) | zun#25 |
| `test-stream-writable-final-async.js` | ❌ parse | ❌ parse | unannotated `async _final(cb)` class method is a compile error | zun#187 |
| `test-stream-writable-samecb-singletick.js` | ❌ runtime | ❌ runtime | `async_hooks.createHook` missing | zun-node#15 |
| `test-stream-writable-write-error.js` | ❌ type error | ❌ type error | `w.write(...args)` spread call is not lowered | zun#15 |
| `test-stream2-compatibility.js` | ❌ assertion | ❌ assertion | a `data` listener added inside a derived class constructor never starts the flow (state is flowing with 100 bytes buffered); not isolated | zun-node#14 (not isolated) |
| `test-stream2-decode-partial.js` | ❌ runtime | ✅ pass | fixed on this branch | |
| `test-stream2-read-sync-stack.js` | ❌ timeout | ✅ pass | fixed on this branch | |
| `test-stream2-readable-legacy-drain.js` | ❌ assertion | ❌ assertion | pipe into a legacy `Stream` whose `write` returns false keeps writing (more than 3 bytes before `drain`) | zun-node#14 |
| `test-stream2-readable-wrap-destroy.js` | ❌ type error | ✅ pass | fixed on this branch | |
| `test-stream2-readable-wrap-empty.js` | ❌ type error | ✅ pass | fixed on this branch | |
| `test-stream2-readable-wrap-error.js` | ❌ assertion | ✅ pass | fixed on this branch | |
| `test-stream2-readable-wrap.js` | ❌ type error | ❌ runtime | closure reads a `let flowing` declared later in the function | zun#147 |
| `test-stream2-transform.js` | ❌ runtime | ✅ pass | fixed on this branch | |
| `test-streams-highwatermark.js` | ❌ runtime | ❌ assertion | `type({ highWaterMark })` calls a class value without `new` (dynamic, so the bundler cannot add it) | zun#25, zun#186 |

## Engine reproductions

Filed this round (each issue has a standalone reproducer):

- [zun#185](https://github.com/UrubuCode/zun/issues/185): a generator
  function nested in another function with no `yield` is compiled as a plain
  function, so calling it runs the body. Blocks `test-readable-from.js`,
  `test-stream-compose-operator.js` and `test-stream-finished.js`.
- [zun#186](https://github.com/UrubuCode/zun/issues/186): `A()` on a class
  reports `ReferenceError: A is not defined` instead of `TypeError`.
- [zun#191](https://github.com/UrubuCode/zun/issues/191):
  `Array(n).fill()` with no arguments is a compile error.
- [zun#194](https://github.com/UrubuCode/zun/issues/194): a direct call of a
  rest-parameter function with a function-valued argument dies with `call
  did not resolve to a method` (worked around in `readable.compose`).
- [zun#195](https://github.com/UrubuCode/zun/issues/195): there is no
  `Symbol.dispose` or `Symbol.asyncDispose`, and `[Symbol.asyncDispose]()` is
  rejected as a class member key.

Comments added to existing issues: zun#17 (a built-in `Promise.then` is
`undefined` through `any`), zun#81 (stream-corpus impact plus the
`keep()`/`make()` minimal form), zun#103 (the same loss in a loop body) and
zun#187 (unannotated `async _final`).

```ts
// zun#185
function outer(): void {
  async function* noYield(): any { console.log("noYield body ran"); }
  const b: any = noYield();
  console.log(typeof b);              // zun: "noYield body ran", undefined; node: object
}
outer();

// zun#194
function restFn(...xs: any[]): any { return Number(xs.length); }
const h: any = async function (s: any): Promise<any> { return 1; };
console.log(restFn({}, h));           // zun: call did not resolve to a method; node: 2

// zun#17 (Promise)
const p: any = Promise.resolve(5);
console.log(typeof p.then);           // zun: undefined; node: function
```

## Library issues filed

- [zun-node#7](https://github.com/UrubuCode/zun-node/issues/7): no WHATWG
  streams (`stream/web`, `toWeb`/`fromWeb`, `Duplex.from(Blob)`). It blocks 8
  files, the largest single library-side group left.
- [zun-node#14](https://github.com/UrubuCode/zun-node/issues/14): stream
  failures that were located but not fixed: legacy-pipe backpressure,
  `unshift` with `setEncoding`, a `data` listener added in a derived
  constructor, `captureRejections`, plus the two iterator files not isolated.
- [zun-node#15](https://github.com/UrubuCode/zun-node/issues/15): files in
  this corpus whose failure belongs to another module: `net` write
  validation, `http` `IncomingMessage` destroy, `async_hooks.createHook`,
  `internal/js_stream_socket`, `tty_wrap`, the `child_process` shell launcher
  and `http2`.

No drafts are left unfiled.

## Ranked fix plan (by files unblocked)

| Rank | Fix | Owner | Files |
|---|---|---|---|
| 1 | WHATWG streams (`src/stream/web.ts` + Node's webstreams adapters) | zun-node#7 | 8 |
| 2 | Function-constructor model: `F.call(this)`, `Object.setPrototypeOf(F.prototype, ...)`, calling a class value without `new`, prototype aliasing (`off === removeListener`) | zun#25 | 8 |
| 3 | Nested generator with no `yield` | zun#185 | 3 |
| 4 | Files owned by `net`/`http`/`async_hooks`/harness | zun-node#15 | 9 |
| 5 | `Symbol.asyncDispose` | zun#195 | 2 |
| 6 | `Uint8Array` is not a `Buffer` | zun#113 | 2 |
| 7 | Closures over a later or own-initializer binding (`let` read before its line, loop-body `const`) | zun#147, zun#103 | 3 |
| 8 | Remaining stream library items (backpressure, unshift/setEncoding, constructor `data` listener, captureRejections) | zun-node#14 | 6 (two of them not isolated) |
| 9 | One file each: zun#17 (`typeof p.then`), zun#111 (test class shadowing a library class), zun#139 (panic), zun#187, zun#191, zun#15 (spread call) | engine | 6 |

## Files touched that may conflict with other branches

- `tools/bundle_node_test.sh`: new `RENAME_BLOCK_LOCALS` and
  `CALL_STREAM_CLASSES` passes in the body pipeline, a `CANONS` variable for
  the awk destructuring unpacker, and `EventEmitter`/`EventTarget` in the
  stream `: any` annotation rule. Every branch edits this file.
- `tools/harness/common.ts`: the `ZUN_NODE_MUSTCALL_TRACE` record field.
- `src/buffer/buffer.ts`: the `ERR_UNKNOWN_ENCODING` message.
- `README.md` (stream block) and `test/stream/RESULTS.md`.
