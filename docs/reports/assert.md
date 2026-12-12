# `assert` corpus study

Oracle: Node v25.0.0 `test/parallel/test-assert*.js` (14 files), run with
`tools/run_node_tests.sh --module assert` against the engine at
`../target/release/zun.exe`.

## Numbers

| | Passing |
|---|---|
| README before this work | 3 / 14 (stale) |
| Measured baseline on the current engine | 4 / 14 |
| After this work | 4 / 14 |

The four passing files are `test-assert-checktag.js`,
`test-assert-deep-with-error.js`, `test-assert-fail.js` and
`test-assert-myers-diff.js`. The README bar was stale at 3; remeasuring alone
moved it to 4.

## What was fixed (library)

* **`rejects` failures now carry a `rejects` stack frame.** An engine stack
  names closures `<closure@N>`, and the validation step of `assert.rejects` ran
  inside the promise callbacks, so `assert.match(err.stack, /rejects/)` (three
  sites in `test-assert-async.js`) failed. The step now runs in a named
  top-level function, `__as_rejects`, in `src/assert/assert.ts`. The file still
  fails on zun#123 (below), so the count does not move.

## Per-test classification

| Test | Status | Root cause | Side | Issue |
|---|---|---|---|---|
| `test-assert.js` | type error | `err.code = 404` on an engine `TypeError` is a compile error; then `new TypeError(nonString)` and expando-on-error (#37) | engine | expando issue (draft A below), [zun#37](https://github.com/UrubuCode/zun/issues/37) |
| `test-assert-async.js` | assertion | `const validate = () => …` has `name === ''`, so the message loses `"validate"`; follow-on `mustCall` count mismatch | engine | [zun#123](https://github.com/UrubuCode/zun/issues/123) |
| `test-assert-checktag.js` | pass | | | |
| `test-assert-class.js` | assertion, then timeout | `Assert()` without `new` is `ReferenceError: Assert is not defined`; class method values are not identical (`equal !== strictEqual` in strict mode) and inspect as `[class equal]`; `equal(null, undefined)` reads as one argument because optional parameters cannot tell an explicit `undefined` from a missing one (rest parameters on class methods would fix it, but abort on a function argument) | engine | draft C below, [zun#122](https://github.com/UrubuCode/zun/issues/122), [zun#100](https://github.com/UrubuCode/zun/issues/100) |
| `test-assert-class-destructuring.js` | type error | `const f = instance.strictEqual; f(x, y)`: the method value keeps the receiver as first parameter | engine | [zun#122](https://github.com/UrubuCode/zun/issues/122) |
| `test-assert-deep.js` | type error | `s1.x = 5` on Set/Map, `boxedString.slow = true`, `arr[symbol] = true` are compile errors; also `class extends RegExp`, `super(...args)`, typed arrays | engine | draft A below, [zun#38](https://github.com/UrubuCode/zun/issues/38), [zun#21](https://github.com/UrubuCode/zun/issues/21) |
| `test-assert-deep-with-error.js` | pass | | | |
| `test-assert-esm-cjs-message-verify.js` | bundle failed | spawns `process.execPath` (child process + ESM); the bundler's unresolved-`require` check trips on a `require` inside a string literal | engine + harness | [zun#4](https://github.com/UrubuCode/zun/issues/4) |
| `test-assert-fail.js` | pass | | | |
| `test-assert-first-line.js` | bundle failed | `require()` of a fixture module at run time; needs source text behind the failing `ok` | engine | [zun#4](https://github.com/UrubuCode/zun/issues/4) |
| `test-assert-if-error.js` | type error | `error.stack = '…'` is a compile error | engine | [zun#74](https://github.com/UrubuCode/zun/issues/74) |
| `test-assert-myers-diff.js` | pass | | | |
| `test-assert-partial-deep-equal.js` | type error | `array[Symbol.for('test')] = …` ("array index must be an integer") and `array.extra = …` ("type Array has no fields"); typed arrays | engine | draft A below, [zun#38](https://github.com/UrubuCode/zun/issues/38) |
| `test-assert-typedarray-deepequal.js` | runtime | `Float16Array is not defined`; then typed arrays through `any`, one-argument `subarray` | engine | [zun#168](https://github.com/UrubuCode/zun/issues/168), [zun#38](https://github.com/UrubuCode/zun/issues/38) |

No remaining failure has a library-side cause, so no zun-node issue was filed.

## Ranked fix plan (all engine-side)

1. **Expando properties on built-in typed values** (draft A): unblocks the
   first compile barrier of `test-assert.js`, `test-assert-deep.js` and
   `test-assert-partial-deep-equal.js`. Lives in the checker's member-assignment
   path (the `type X has no fields` / `no field or setter` diagnostics and the
   integer-only array index check).
2. **zun#38 typed arrays through `any`** + **zun#168 `Float16Array`**:
   `test-assert-typedarray-deepequal.js`, and the second barrier of
   `test-assert-deep.js` / `test-assert-partial-deep-equal.js`.
3. **zun#122 method value receiver** and class-method identity:
   `test-assert-class-destructuring.js` and half of `test-assert-class.js`.
4. **zun#123 function name inference**: `test-assert-async.js` should pass with
   it alone (its stack check is fixed here).
5. **zun#74 `err.stack` setter**: `test-assert-if-error.js`.
6. **Draft C direct class call** + zun#100 rest parameters on class methods:
   the rest of `test-assert-class.js`. Once zun#100 is fixed, the library
   should switch `Assert`'s methods to rest parameters so `equal(null,
   undefined)` counts two arguments.
7. **zun#4 module loading / child process**: the two bundle failures.

## Issues

* Filed: https://github.com/UrubuCode/zun/issues/168 (`Float16Array is not defined`).
* Not filed — the issue-creation call was refused by the session's permission
  layer; the bodies below are ready to submit as-is.

### Draft A — "Writing an expando property onto a Set, Map, Array or engine Error is a compile error (type X has no fields / array index must be an integer)"

```ts
const s = new Set(); s.x = 5;                   // [SEM0001] type Set has no fields
const m = new Map(); m.x = 5;                   // [SEM0001] type Map has no fields
const arr = [1]; arr.extra = "e";               // [SEM0001] type Array has no fields
arr[Symbol.for("t")] = true;                    // [SEM0001] array index must be an integer
const err = new TypeError("w"); err.code = 404; // [SEM0001] no field or setter `code` on this type
```

Expected (Node): compiles and the values read back. Blocks `test-assert.js`,
`test-assert-deep.js`, `test-assert-partial-deep-equal.js`. Related: #37, #74.

### Draft C — "Calling a class without new through its own identifier throws 'ReferenceError: A is not defined' instead of a TypeError"

```ts
class A { constructor() {} }
try { A(); } catch (e) { console.log(e.name, e.message); }
// actual:   ReferenceError A is not defined
// expected: TypeError Class constructor A cannot be invoked without 'new'
```

Through an `any` binding (`const f: any = A; f()`) the right `TypeError` is
already thrown. Blocks `test-assert-class.js` ("Assert constructor requires new").
