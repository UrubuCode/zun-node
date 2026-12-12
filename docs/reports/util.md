# `util` — compatibility study (2026-11-20)

Oracle: Node.js `v25.0.0` `test/parallel/test-util*.js` (26 files), run with
`tools/run_node_tests.sh --module util` (bundled, `zun run --ext`), Windows,
release engine built from the Zun repository at `edf81a0`.

## Before / after

| | passing |
|---|---|
| before (main, remeasured on this engine) | **11 / 26** |
| after (`feat/util-next`) | **12 / 26** |

Plus one test that is fixed library-side but still counted as failing because
the runner must pass `--ext`: `test-util-inspect-namespace.js` passes when its
bundle runs without the extension (blocked under `--ext` only by zun#107).

No regression in the `vm` corpus (42 / 92 before and after), which shares the
namespace code.

## What was fixed (library side)

1. **`parseEnv` dropped the quote of an unterminated quoted value**
   (`src/util/util.ts`, `parseEnv`). `MULTI_NOT_VALID_QUOTE="` must parse to
   `'"'`; the old code built `quote + rest` and then sliced the quote off again.
   The runner also never downloaded `test/fixtures/dotenv/valid.env`; it is now
   listed in `test/util/NODE_FIXTURES.txt`. -> `test-util-parse-env.js` passes.
2. **`inspect` of a `vm` module namespace** (`src/util/util.ts`
   `__utilNamespaceValues`/`__utilFormatNamespace`, `src/vm/vm.ts`
   `__vmModRegisterNamespace`). Node's `formatNamespaceObject`:
   `[Module: null prototype] { a: <uninitialized>, b: undefined }`. `vm.ts` now
   registers each namespace next to its record of published bindings; a `var`
   export is initialized to `undefined` at instantiation, other bindings print
   `<uninitialized>` until the body publishes them; synthetic modules never show
   `<uninitialized>`.
3. **`inspect` listed non-enumerable symbol keys** (e.g. a namespace's
   `Symbol.toStringTag`). Now hidden unless `showHidden`, as in Node.

## Per-test table

| Test | Status | Root cause | Issue |
|---|---|---|---|
| `test-util.js` | fail | engine: with `--ext` the eval host is not installed, `new Function` throws `EvalError`, so `vm.runInNewContext` fails | [zun#107](https://github.com/UrubuCode/zun/issues/107) |
| `test-util-callbackify.js` | fail | engine: a function declared in a block has `name === ''` (`asyncFnCallbackified` expected, `Callbackified` got) | [zun#123](https://github.com/UrubuCode/zun/issues/123) |
| `test-util-deprecate.js` | pass | | |
| `test-util-deprecate-invalid-code.js` | pass | | |
| `test-util-emit-experimental-warning.js` | pass | | |
| `test-util-format.js` | fail | engine: `super()` with no args in `class extends Error` is a compile error | [zun#115](https://github.com/UrubuCode/zun/issues/115) |
| `test-util-getcallsites.js` | fail | engine: `Error.stack` frames are byte spans, no file:line:column | [zun#127](https://github.com/UrubuCode/zun/issues/127) |
| `test-util-inherits.js` | fail | engine: method acquired through run-time `setPrototypeOf` on a class is a compile error; then function-constructor model | [zun#180](https://github.com/UrubuCode/zun/issues/180), [zun#25](https://github.com/UrubuCode/zun/issues/25) |
| `test-util-inspect.js` | fail | harness: `trace_events` not bundled, `internalBinding('js_stream')`/`('util').previewEntries` not served; then `vm.runInNewContext` (zun#107), proxy details (zun#175) | [zun-node#1](https://github.com/UrubuCode/zun-node/issues/1) |
| `test-util-inspect-getters-accessing-this.js` | pass | | |
| `test-util-inspect-long-running.js` | fail (timeout) | engine: Tier-0 string building super-quadratic (20 nodes 1.7 s, 80 nodes 26 s, 1000 needed) | [zun#177](https://github.com/UrubuCode/zun/issues/177) |
| `test-util-inspect-namespace.js` | fail under `--ext` | engine: zun#107 only — fixed library-side, passes without `--ext` | [zun#107](https://github.com/UrubuCode/zun/issues/107) |
| `test-util-inspect-proxy.js` | fail | engine: no script-visible proxy target/handler; harness: `getProxyDetails` | [zun#175](https://github.com/UrubuCode/zun/issues/175), [zun-node#1](https://github.com/UrubuCode/zun-node/issues/1) |
| `test-util-inspect-regexp.js` | fail | engine: duplicate named capture groups rejected | [zun#41](https://github.com/UrubuCode/zun/issues/41) |
| `test-util-internal.js` | fail | engine: no private symbols; then run-time `require` of a syntax-error fixture with V8's arrow message | [zun#176](https://github.com/UrubuCode/zun/issues/176) |
| `test-util-isDeepStrictEqual.js` | fail | engine: `Object('test')` typed as `String`, `boxed.slow = true` is a compile error | [zun#179](https://github.com/UrubuCode/zun/issues/179) |
| `test-util-parse-env.js` | **pass (new)** | was library: `parseEnv` + missing fixture | |
| `test-util-primordial-monkeypatching.js` | pass | | |
| `test-util-promisify.js` | fail | engine: a property stored on a function received through `any` is lost (`custom[promisify.custom] = custom`) | [zun#50](https://github.com/UrubuCode/zun/issues/50) |
| `test-util-sigint-watchdog.js` | pass | | |
| `test-util-sleep.js` | pass | | |
| `test-util-stripvtcontrolcharacters.js` | pass | | |
| `test-util-styletext.js` | pass | | |
| `test-util-text-decoder.js` | pass | | |
| `test-util-types.js` | fail | harness: `internalBinding('js_stream')`; then `vm.runInNewContext` typed arrays (zun#107) | [zun-node#1](https://github.com/UrubuCode/zun-node/issues/1) |
| `test-util-types-exists.js` | pass | | |

## Engine repros (minimal)

```ts
// zun#107 — run with `zun run --ext zun_node.dll q.ts`
const f: any = new Function("return 1+1"); console.log(f()); // EvalError
```

```ts
// zun#179
const boxed = Object("test");
boxed.slow = true;           // SEM0001: type String has no fields
```

```ts
// zun#180
class P { getValue() { return "abc"; } }
class E { e() { return "e"; } }
Object.setPrototypeOf(E.prototype, P.prototype);
console.log(new E().getValue()); // SEM0001: no method `getValue` on this type
```

```ts
// zun#176
const priv = Symbol("p"); const o: any = {}; o[priv] = 1;
console.log(Reflect.ownKeys(o).length); // 1; a private symbol would give 0
```

```ts
// zun#123
function outer() { function inner() {} return inner; }
console.log(JSON.stringify(outer().name)); // "" (expected "inner")
```

zun#175 (proxy introspection) and zun#177 (throughput) have their repros in
the issue bodies.

## Fix plan (ranked by tests unblocked)

1. **zun#107 — install the eval host when extensions are loaded**
   (`crates/zun_vm/src/lib.rs`, `execute_with_extensions` should pass the same
   `CompilerEvalHost` as `execute_with`). Unblocks `test-util-inspect-namespace.js`
   immediately and is the first wall of `test-util.js`; on the path of
   `test-util-inspect.js` and `test-util-types.js`. Highest value, smallest change.
2. **zun-node#1 — harness bindings** (`tools/harness/binding.ts`):
   `js_stream.JSStream` as an `External` marker recognized by
   `util.types.isExternal`, `util.previewEntries` over util's Map/Set walkers,
   `debug.getV8FastApiCallCount`. Then a `trace_events` stub module for the
   bundler. Gets `test-util-types.js` and `test-util-inspect.js` to their real
   assertions (both then need #107).
3. **zun#123 — function name inference** (sema/emitter). `test-util-callbackify.js`
   and many assertion messages corpus-wide.
4. **zun#50 — function expandos through `any`**. `test-util-promisify.js`.
5. **zun#115 / zun#179 / zun#180** — three sema-level rejections of valid JS;
   each is the first error of one test (`format`, `isDeepStrictEqual`,
   `inherits`); more may follow behind them.
6. **zun#41** — duplicate named groups: the only blocker of
   `test-util-inspect-regexp.js`.
7. **zun#175 + zun-node#1 `getProxyDetails`**, **zun#176**, **zun#127**,
   **zun#177** — one test each, larger engine features.

## Issues filed / updated

- New engine: <https://github.com/UrubuCode/zun/issues/175>,
  <https://github.com/UrubuCode/zun/issues/176>,
  <https://github.com/UrubuCode/zun/issues/177>,
  <https://github.com/UrubuCode/zun/issues/179>,
  <https://github.com/UrubuCode/zun/issues/180>
- New library: <https://github.com/UrubuCode/zun-node/issues/1>
- Commented (still reproduces, blocks util tests): zun#107, zun#50, zun#123, zun#115
