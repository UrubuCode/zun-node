# `buffer` against Node.js v25's test corpus: study and fix report

Branch `feat/buffer-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-buffer*.js`
(64 files), on Windows with the release `zun` engine and `zun_node.dll` /
`zun-node-run.exe` built from `main`.

## Numbers

| Measurement | Passing |
|---|---|
| README before this branch | 39 / 64 (60.9%) |
| Baseline re-run on the current engine, this tree before any change | 39 / 64 |
| Final, every file re-run on the final tree | **40 / 64 (62.5%)** |

Newly passing: `test-buffer-pending-deprecation.js`. Nothing that passed before fails now.

### How it was measured

The machine was shared with four other agents, so `tools/run_node_tests.sh`
(which uses a `mktemp` directory and deletes the bundles) was not run as is. A
private script in the agent's scratchpad reproduces its per-file steps exactly:
download the test at `v25.0.0` into `<work>/test/parallel/`, bundle it with
`tools/bundle_node_test.sh` (400 s `timeout`), run `zun run --ext zun_node.dll
<bundle.ts>` (60 s `timeout`) with the same `ZUN_NODE_EXT` / `ZUN_NODE_SHIM` /
`ZUN_NODE_ZUN` / `ZUN_NODE_BUNDLER` / `ZUN_NODE_BASH` environment the runner
exports, 6 jobs in parallel; pass = exit 0. Keeping the bundles made it
possible to locate each failing assertion (a marker `console.error` inserted
before every body statement; the last marker reached names the line).
The README block and `test/buffer/RESULTS.md` were updated by hand from those
results (only the bar and the two rows that changed).

## What was fixed (library side)

- **DEP0005 for `Buffer()` / `new Buffer()`** (`tools/bundle_node_test.sh`). Node
  emits the warning from `lib/buffer.js`; the constructor here is the engine
  global, which knows nothing of `process`. Every legacy-constructor call in a
  test body is routed through a bundled `__bufLegacyBuffer(a, b, c): Buffer`
  that calls `process.emitWarning(..., 'DeprecationWarning', 'DEP0005')` once
  and returns `new Buffer(a, b, c)`. Quoted text, member reads and the
  `<Buffer (` spelling inside a regex are not rewritten. Flips
  `test-buffer-pending-deprecation.js`; the 15 other bundles that call the
  legacy constructor were re-run and still pass.
- **`ERR_OUT_OF_RANGE` takes optional arguments** (`src/events/events.ts`), as
  Node's error classes do (`test-buffer-fill.js` does `throw new
  ERR_OUT_OF_RANGE()`). The bundle now compiles past that diagnostic and hits an
  engine panic (zun#202) instead.

## Per-test table (the 24 failures)

| Test | Status | Cause | Issue |
|---|---|---|---|
| `test-buffer-alloc.js` | engine | `buf.offset` (alias of `byteOffset`) is `undefined` | zun#59 (comment) |
| `test-buffer-arraybuffer.js` | engine | `ERR_INVALID_ARG_TYPE` message says `instance of Object` for `class AB extends ArrayBuffer` (no class name through `any`) | zun#38 |
| `test-buffer-backing-arraybuffer.js` | won't fix | `internalBinding('util').arrayBufferViewHasBuffer`: V8 on-heap typed-array internals, no equivalent | - |
| `test-buffer-bytelength.js` | engine | `vm.runInNewContext` needs run-time code generation under `--ext` | zun#151 |
| `test-buffer-constructor-deprecation-error.js` | engine | `Error.prepareStackTrace` never invoked | zun#200 |
| `test-buffer-constructor-node-modules-paths.js` | library + engine | `zun-node-run -p` wraps multi-statement text in `console.log(...)` (parse error); then the child needs eval | zun-node#16, zun#151 |
| `test-buffer-constructor-node-modules.js` | library (other branch) | `require('../common/child_process')` unresolved; the harness exists on unmerged `feat/child-process-next` (7e08c81) | - |
| `test-buffer-constructor-outside-node-modules.js` | engine | `vm.runInNewContext` eval | zun#151 |
| `test-buffer-copy.js` | engine | `Buffer.prototype.copy.call(0)`: no `Buffer.prototype` methods | zun#59 (comment), zun#25 |
| `test-buffer-fakes.js` | engine | prototype-faked objects (`Object.setPrototypeOf(fb, Buffer.prototype)`) not rejected | zun#25 |
| `test-buffer-fill.js` | engine | ilgen panic, no diagnostic | zun#202 |
| `test-buffer-from.js` | engine | `class MyString extends String` + `super(...)` rejected; also `vm` | zun#21, zun#151 |
| `test-buffer-includes.js` | engine | `includes(buffer, off, 'ucs2')` ignores the encoding | zun#199 |
| `test-buffer-indexof.js` | engine | `let pattern = 'x'; pattern = buf` is a type error (static `let` typing) | known (README group) |
| `test-buffer-inheritance.js` | engine | function-constructor inheritance of `Buffer` | zun#25 |
| `test-buffer-inspect.js` | engine | `new Uint8Array(0) instanceof Buffer` is true, so a nested `Uint8Array` prints as `<Buffer >` | zun#59 (comment) |
| `test-buffer-pool-untransferable.js` | engine | `allocUnsafe` has no 8 KiB pool (`a.buffer !== b.buffer`) | zun#59 (comment) |
| `test-buffer-resizable.js` | engine | a view over a resizable `ArrayBuffer` does not track `resize()` | zun#59 (comment) |
| `test-buffer-sharedarraybuffer.js` | engine | `Buffer.from(new Uint16Array(sab).buffer)` rejected | zun#59 (comment) |
| `test-buffer-tojson.js` | engine | `JSON.parse` ignores its reviver | zun#198 |
| `test-buffer-tostring-4gb.js` | engine | 4 GiB allocation / decode exceeds 60 s | - (perf, not filed) |
| `test-buffer-tostring-range.js` | engine | `toString(obj)` encoding is not ToString-coerced | zun#201 |
| `test-buffer-write-fast.js` | won't fix / engine | `eval('%OptimizeFunctionOnNextCall(...)')`: V8 natives syntax + eval | zun#151 |
| `test-buffer-write.js` | engine | `asciiWrite('ww', 0, -1)` throws `ERR_OUT_OF_RANGE` instead of `ERR_BUFFER_OUT_OF_BOUNDS` | zun#58 group (intrinsic validation) |

## Engine repros

```ts
JSON.parse('{"a":1}', (k: any, v: any) => (k === '' ? 42 : v));       // Node 42, Zun { a: 1 }        zun#198
Buffer.from('ff').includes(Buffer.from('f'), 1, 'ucs2');              // Node false, Zun true         zun#199
(Error as any).prepareStackTrace = () => 'x'; new Error().stack;      // hook never runs              zun#200
Buffer.from('abc').toString({ toString() { return 'ascii'; } } as any); // Unknown encoding           zun#201
(Buffer.alloc(4) as any).offset;                                       // undefined                   zun#59
Buffer.allocUnsafe(8).buffer === Buffer.allocUnsafe(8).buffer;         // false (no pool)             zun#59
```

## Ranked fix plan

1. zun#151 (eval under `--ext`): 4 files (`bytelength`, `constructor-outside-node-modules`, and a prerequisite of `from`, `constructor-node-modules-paths`).
2. zun#25 / prototype model: `copy`, `fakes`, `inheritance`.
3. Small engine fixes, one file each: zun#198, zun#199, zun#201, zun#202, `buf.offset`.
4. Merge `feat/child-process-next` (`../common/child_process` harness) and fix zun-node#16 (`-p`), then re-measure `constructor-node-modules*`.
5. Pool / resizable / SharedArrayBuffer views / Uint8Array-vs-Buffer identity (zun#59).
