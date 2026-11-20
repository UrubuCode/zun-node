# `vm` corpus study

Oracle: Node v25.0.0 `test/parallel/test-vm-*` (92 files), run with
`tools/run_node_tests.sh --module vm` (kind `zun-ts`, no `--ext`) against the
engine at `../target/release/zun.exe`.

## Numbers

| | Passing |
|---|---|
| Measured baseline (branch point `edf81a0`) | 42 / 92 |
| After this work (`feat/vm-next`) | **46 / 92** |

No test regressed.

## What was fixed (library)

1. **A trailing function/class declaration is not a completion expression**
   (`src/vm/vm.ts`, `__vmIsDeclarationStatement` in `__vmCompleteSplit`). The
   split search wrapped `function test() {}` as `__zunVmR = (function test(){})`,
   a function *expression*, so the copy-back `__zunVmCtx["test"] = test` threw
   `ReferenceError: test is not defined`. Fixes `test-vm-function-redefinition.js`.
2. **Function-valued completion values survive the run.** `__vmRunCompiled`
   used `fn.call(ctx)`, which drops a function return value
   ([zun#169](https://github.com/UrubuCode/zun/issues/169)); it now uses
   `Reflect.apply`. And `runInContext`/`runInNewContext`/`runInThisContext`
   typed their `Script` local as `any`, whose method return path also drops a
   function ([zun#170](https://github.com/UrubuCode/zun/issues/170)); it is now
   typed `Script`. Fixes `test-vm-util-lazy-properties.js`.
3. **Read-bridged names are refreshed after every top-level statement.** A
   free read of a name that compiled code cannot resolve is bridged from the
   context; it used to be a snapshot taken when the body started, so
   `Object.defineProperty(this, "f", { get })` followed by `g = f` saw
   `undefined`. The bridge is now a `let` refreshed (while still `undefined`
   and present on the context) after each top-level statement; a bad boundary
   makes the compile fail and the old form is used. Fixes
   `test-vm-global-define-property.js`, `test-vm-property-not-on-sandbox.js`.
4. **`Object.prototype.toString.call(process)` is `[object process]`**
   (`src/process/process.ts`, `Symbol.toStringTag`). Moves
   `test-vm-basic.js` past its `runInThisContext` block (it still fails later).

## Per-test classification of the 46 failures

| Test | Status | Root cause | Side | Issue |
|---|---|---|---|---|
| `test-vm-api-handles-getter-errors.js` | runtime | requires `child_process`; vm runs without `--ext` because `--ext` injects no EvalHost | engine | [zun#151](https://github.com/UrubuCode/zun/issues/151) |
| `test-vm-cached-data.js` | runtime | `child_process` (#151) + no code cache | engine | zun#151 |
| `test-vm-sigint.js`, `test-vm-sigint-existing-handler.js` | runtime | `child_process` (#151) + no interruptible execution | engine | zun#151, [zun#150](https://github.com/UrubuCode/zun/issues/150) |
| `test-vm-syntax-error-message.js`, `test-vm-syntax-error-stderr.js` | bundle failed | `require` inside a `node -e` string trips the bundler check; then `child_process` | harness + engine | zun#151 |
| `test-vm-basic.js` | assertion | `err.stack` of a script error must start with `<filename>:<line>`; compiled code has no source positions | engine | (positions; not filed separately) |
| `test-vm-codegen.js` | runtime | no `WebAssembly`, no `codeGeneration.strings:false` / `eval` | engine | - |
| `test-vm-context-async-script.js` | assertion | a timer callback assigns a context global after the run; the copy-in/copy-out bridge cannot see it. Needs writes to realm globals from compiled code | engine | [zun#120](https://github.com/UrubuCode/zun/issues/120) |
| `test-vm-context-dont-contextify.js` | compile | `import()` with a non-literal specifier | engine | - |
| `test-vm-context.js` | bundle failed | `require` inside a script string, and the test passes `{ require }` into a context (needs a runtime `require`) | library (harness) | - |
| `test-vm-create-and-run-in-context.js`, `test-vm-run-in-new-context.js` | runtime | `--expose-gc` / `gc()` | engine | - |
| `test-vm-create-context-accessors.js` | assertion | a sandbox accessor must be a global accessor; globalGet ignores accessors on globalThis | engine | [zun#172](https://github.com/UrubuCode/zun/issues/172) |
| `test-vm-global-setter.js`, `test-vm-global-property-interceptors.js`, `test-vm-global-property-prototype.js`, `test-vm-global-non-writable-properties.js`, `test-vm-strict-assign.js` | assertion/runtime | V8 global-proxy semantics: accessors, prototype chain and non-writable globals seen by bare names | engine | zun#172, zun#120 |
| `test-vm-createcacheddata.js`, `test-vm-module-cached-data.js` | runtime | no code cache | engine | - |
| `test-vm-dynamic-import-callback-missing-flag.js`, `test-vm-no-dynamic-import-callback.js`, `test-vm-module-dynamic-import*.js` | assertion/parse | `import()` inside compiled code | engine | - |
| `test-vm-function-declaration.js` | runtime | sloppy `this` in a plain call is `undefined` | engine | [zun#173](https://github.com/UrubuCode/zun/issues/173) |
| `test-vm-global-get-own.js` | runtime | `sym in obj` throws | engine | [zun#171](https://github.com/UrubuCode/zun/issues/171) |
| `test-vm-global-property-enumerator.js` | bundle failed | harness file `../common/globals` missing | library (harness) | - |
| `test-vm-measure-memory*.js` (3) | bundle failed | harness file `../common/measure-memory` missing; plus `--expose-gc` | library (harness) + engine | - |
| `test-vm-harmony-symbols.js`, `test-vm-proxies.js` | assertion | a new context must have its own `Symbol`/`Proxy` intrinsics; there are no realms | engine | - |
| `test-vm-inherited_properties.js` | compile | `Object.hasOwnProperty(...)` is a compile error | engine | [zun#174](https://github.com/UrubuCode/zun/issues/174) |
| `test-vm-low-stack-space.js` | timeout | no catchable stack-overflow `RangeError` | engine | [zun#96](https://github.com/UrubuCode/zun/issues/96) |
| `test-vm-module-after-evaluate.js`, `test-vm-script-after-evaluate.js` | assertion | `microtaskMode: 'afterEvaluate'` (per-context microtask queue) | engine | - |
| `test-vm-module-basic.js`, `test-vm-timeout*.js` (4), `test-vm-module-timeout-escape-promise-module.js` | assertion/timeout | `timeout` cannot interrupt a running frame | engine | zun#150 |
| `test-vm-module-link-shared-deps.js` | parse | `const { 0: a } = arr` | engine | zun#149 |
| `test-vm-module-referrer-realm.mjs` | bundle failed | `.mjs` not bundleable | library (harness) | - |
| `test-vm-new-script-new-context.js` | assertion | `foo.bar = 5` with `foo` absent must be `ReferenceError`; the read bridge answers `undefined` (a lexical `typeof` check could tell; needs care) | library | - |
| `test-vm-set-property-proxy.js` | assertion | Proxy sandbox's `getOwnPropertyDescriptor` trap must be consulted on a write | engine (#120) + library | - |

## Engine issues filed

- [zun#169](https://github.com/UrubuCode/zun/issues/169) `Function.prototype.call/apply` return `undefined` for a function return value
- [zun#170](https://github.com/UrubuCode/zun/issues/170) method call through an `any` receiver drops a function return value
- [zun#171](https://github.com/UrubuCode/zun/issues/171) `sym in obj` throws
- [zun#172](https://github.com/UrubuCode/zun/issues/172) accessor on `globalThis` invisible to free reads in compiled code
- [zun#173](https://github.com/UrubuCode/zun/issues/173) sloppy `this` is `undefined` in compiled code
- [zun#174](https://github.com/UrubuCode/zun/issues/174) `Object.hasOwnProperty(...)` compile error

Already known and confirmed: zun#120, zun#149, zun#150, zun#151, zun#96.

## Fix plan (ranked by tests unblocked)

1. **zun#151** (EvalHost under `--ext`), engine `crates/zun_vm/src/lib.rs`
   `execute_with_extensions`: lets vm run as `zun-ts+ext`, unblocking the 6
   `child_process` files (some still need #150).
2. **zun#120 + zun#172** (writes to and accessors on realm globals from
   compiled code): would let `vm` drop the copy bridge for a real contextified
   global; up to 8 files (accessors, setter, interceptors, prototype,
   non-writable, strict-assign, async-script, set-property-proxy).
3. **zun#150** (interruptible execution): 6 files.
4. `import()` in compiled code: 5 files.
5. Harness (library): add `../common/globals` and `../common/measure-memory`
   shims to `tools/harness/` (4 files, measure-memory also needs `gc`), and a
   runtime `require` for `test-vm-context.js`.
6. Small engine items, one file each: #169-#171, #173, #174, #96.
