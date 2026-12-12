# `readline` against Node.js v25's test corpus: study and fix report

Branch `feat/readline-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-readline*`
(22 files, `test-readline-promises-*` included), on Windows, release `zun` engine
(2026-11-18) plus `zun_node.dll`.

## Numbers

| Measurement | Passing |
|---|---|
| README before this branch | 12 / 22 (54.5%) |
| Re-measured at the branch point, same binaries | 12 / 22 (54.5%) |
| Final, this branch | **15 / 22 (68.2%)** |

Newly passing: `test-readline-csi.js`, `test-readline-keys.js`, `test-readline-tab-complete.js`.
No file regressed.

### How it was measured

Both runs used the full runner:

    TMPDIR=<scratch>/tmp tools/run_node_tests.sh --zun <zun.exe> --ext <zun_node.dll> \
        --module readline --jobs 4 --timeout 60 < /dev/null

The binaries were private copies in a scratch directory: `zun.exe` and `zun_runtime.dll` from
the engine's `target/release`, and `zun_node.dll` and `zun-node-run.exe` from
`zun-node/target/release`. That way, other agents rebuilding those directories could not change
them during a run. Nothing in this branch touches Rust, so the DLL did not need a rebuild.
`test/readline/RESULTS.md` and the README block are the final run's output.

Single files were run with a private copy of the runner's bundle-and-run steps: the same
`ZUN_NODE_*` environment, then `bundle_node_test.sh` and `zun run --ext`. To find failures, a
copy of the bundle had `console.error` markers inserted, or was cut down to the library plus one
test block.

## What was fixed (library side)

These are listed in the order they were found.

- **`Readline` (`readline/promises`)**
  - `cursorTo`, `moveCursor` and `clearLine` accept a trailing argument the test passes
    (`clearLine(0, null)`). A call with more arguments than a method declares is a compile error
    here (zun#61).
  - The constructor now uses Node's `isWritableNodeStream` check, so `() => {}` throws.
- **Bundler: derived-class field declarations** (`test-readline-csi.js`).
  `DECLARE_DERIVED_FIELDS` used to skip every name that *any* library class declares, so
  `this.data` in a `class extends Writable` was never declared (`data` is a member somewhere
  else). The member scan now also writes `<file>.members.classes` (class to base, class to
  members). A test class whose base is a library class skips only the members of its own base
  chain. Any other base keeps the old global list.
- **`Interface#question({ signal })`** (callback flavour) now adds and removes its listener
  through `signal.addEventListener` and `signal.removeEventListener`, as Node does. The listener
  is named `onAbort` through `Object.defineProperty`, because a function expression's `.name`
  reads back empty (zun#146).
- **Bundler, gated on `readline` and `readline/promises`:**
  - `const signal = ac.signal;` becomes `: any`, so the test can replace `removeEventListener`.
  - `Interface(...)` without `new` gets its `new`.
  - One-line `let`/`const [a, b] = x;` becomes `let a, b; [a, b] = x;`. This works around
    zun#118, which turned out not to be async-only (see the comment there).
  - Every CommonJS readline body is wrapped in `__zunTestBody` (zun#94, zun#81). The wrapped
    bodies also get `HOIST_FORWARD_CONSTS` (zun#147), the pass from `feat/timers-next`, copied
    verbatim and gated by `HOIST_CONSTS`.
  - `.mjs` bodies are never wrapped, because of their top-level `await`. They are detected
    through `ESM_SRC`.
- **Harness `common.mustCall`**: without a receiver, the wrapper makes a spread call instead of
  `apply`, because `apply` drops a function-valued result (zun#169). This is what
  `mustCall((next) => () => ...)` in `test-readline-keys.js` needs. **This touches every
  corpus.**
- **`process.stdin`** answers `listenerCount()` and `listeners()`. `createInterface({ input:
  process.stdin })` calls `emitKeypressEvents`, which needs them.
- **Speed over 1e6-character lines** (`test-readline-interface.js`'s `_wordLeft` block took more
  than 300 s; it now takes about 30 ms):
  - `_wordLeft` and `_deleteWordLeft` scan backwards instead of reversing the string.
  - `_getDisplayPos` has a printable-ASCII fast path.
  - `util.stripVTControlCharacters` returns early when the text has no ESC or CSI character,
    and otherwise copies runs of text, not one character at a time. The root cause is zun#12:
    `charCodeAt` is O(i).
- **Tab completion.** In the callback `Interface`, a synchronous completer's value is now applied
  synchronously, matching Node's `(v, cb) => cb(null, completer(v))`. Before, it was always
  deferred through `Promise.resolve`. `readline/promises` still awaits the completer
  (`_awaitCompleter`).

## Per-test table (final run)

| Test | Status | Cause | Issue |
|---|---|---|---|
| async-iterators-backpressure | fail | Not investigated. It uses `for await` over an `fs.createReadStream`-backed interface, and the strictEqual mismatch is in the line sequence. | - |
| async-iterators-destroy | fail | Not investigated. The iteration never reaches the `mustCall` callbacks; same `fs` stream path. | - |
| async-iterators | fail | Not investigated. Same shape as `-destroy`. | - |
| carriage-return-between-chunks | pass | | |
| csi | **pass** (was a type error) | Bundler derived-field skip list | - |
| emit-keypress-events | pass | | |
| input-onerror | pass | | |
| interface-escapecodetimeout | pass | | |
| interface-no-trailing-newline | pass | | |
| interface-recursive-writes | pass | | |
| interface | fail (was a type error) | Unblocked through several layers. It now fails only on the promisified `question`: `rli.question` has no `[util.promisify.custom]`, and `promisify(rli.question).bind(rli)` hands `'hello?'` to the method as its receiver (`Cannot read properties of type string ('hello?') (reading 'closed')`), giving `TypeError` instead of `AbortError`. The other `mustCall` mismatches follow from that. | library, plus a method-value receiver bug (zun#160 area) |
| keys | **pass** (was an assertion) | zun#94 (body wrap) and zun#169 (harness) | #94, #169 |
| line-separators | pass | | |
| position | pass | | |
| promises-csi | fail (was a type error) | Top-level `await` of a non-promise (`await rl.clearScreenDown().rollback()`) | **zun#210** (new) |
| promises-interface | fail (was a type error) | Same promisify and `AbortError` path as `interface`, in the promises flavour | library |
| promises-tab-complete | fail | The microtask ordering of the awaited completer: the second tab's output is not written before the third queued assertion. Not root-caused. | library or engine |
| reopen | pass | | |
| set-raw-mode | pass | | |
| tab-complete | **pass** (was an assertion) | Sync completer deferred | - |
| undefined-columns | pass | | |
| readline | pass | | |

## Engine repros

New: **zun#210**.

```ts
await 1;            // panics: expected object, found Float(1.0, F64)
class R { m(): number { return 1; } }
await new R();      // call did not resolve to a method
```

Comments with new shapes:
- zun#118: a sync `let [a, b] = f()` plus a reassignment binds the box. A block `const [a, b]`
  is also boxed when an unrelated later closure reassigns the same names.
- zun#146: named function expressions have an empty `.name`.

Existing issues this corpus hits, with no comment added:
- zun#12: O(i) `charCodeAt`
- zun#61: extra arguments are a compile error
- zun#81: top-level blocks are flattened
- zun#94: a top-level `let` splits into two bindings
- zun#147: a closure cannot see a const declared later
- zun#169: `apply` loses a function-valued result

## Ranked fix plan

1. **The promisified `question`** (`interface`, `promises-interface`): give the callback
   `Interface`'s `question` a `[util.promisify.custom]` that works on a method value, or
   special-case readline's `question` in `util.promisify`. The method-value receiver bug
   (`bind` passes the receiver as the first argument) may need its own engine issue. Expected
   gain: 1 or 2 files.
2. **zun#210** (engine): `promises-csi.mjs`. A bundler workaround is possible but awkward
   (rewrite `await X` to `await Promise.resolve(X)` in `.mjs` bodies).
3. **async-iterators trio**: investigate `Symbol.asyncIterator` over an `fs` read stream
   (`events.on` / `readline`'s `[kLineObjectStream]`). Up to 3 files.
4. **promises-tab-complete**: compare our tick count with Node's `await` in `kTabComplete`.

## Files that may conflict

- `tools/bundle_node_test.sh`: the `DECLARE_DERIVED_FIELDS` change, the member-scan addition,
  the readline-gated rules, the `WRAP_BODY`/`HOIST_CONSTS` block, and a copy of
  `HOIST_FORWARD_CONSTS` that is identical to `feat/timers-next`'s. When both branches merge,
  keep one copy and drop the `HOIST_CONSTS` gate if timers applies the pass everywhere.
- `tools/harness/common.ts`: the `mustCall` wrapper. It affects all corpora.
- `src/util/util.ts`: `stripVTControlCharacters`.
- `src/process/process.ts`: `process.stdin` methods.
- `src/readline/*`, `README.md` and `test/readline/RESULTS.md`.
