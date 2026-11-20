# `node:test` against Node.js v25's test corpus: study and fix report

Branch `feat/test-runner-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-runner-*.js`
(42 CommonJS files), run on Windows with the release `zun` engine (2026-11-18) and `zun_node.dll`.

## Numbers

| Measurement | Passing |
|---|---|
| README before this branch | 21 / 42 (50.0%) |
| Re-measured at the branch point, same engine | 23 / 42 (54.8%) |
| Final, this branch | **26 / 42 (61.9%)** |

The branch-point run already passed `coverage-source-map` and `coverage-thresholds`; the README
was older than the engine.

### How it was measured

The full runner was used for both runs:

    tools/run_node_tests.sh --zun <zun.exe> --ext <zun_node.dll> --module test_runner --jobs 4 --timeout 240

It ran in three chunks of 14 files. Each chunk ran from a snapshot copy of `src/`+`tools/`+`test/`
made in a scratch directory, with `NODE_TESTS.txt` cut down to that chunk. The chunks are needed
because one full pass takes about 45 minutes on the shared machine, and no process here may be
waited on for more than 20 minutes.

Other details:

- The binaries were private copies, so a rebuild of the shared `target/` could not change them.
  `ZUN_NODE_EXT` was exported.
- The baseline used the snapshot of the branch point (`edf81a0`).
- The final run used `7af61a5`, with a `zun-node-run.exe` built from this branch
  (`cargo build --release --bin zun-node-run`). Anyone re-running needs that launcher: it carries
  the reporter-destination, glob and isolation-none changes.
- `README.md` and `test/test_runner/RESULTS.md` hold the final run's rows.

## What was fixed (library side)

| Fix | Files unblocked |
|---|---|
| **`junit` reporter**, plus `--test-reporter`/`--test-reporter-destination` pairs for a test file run directly (not under `--test`). A file destination is written synchronously at the end, so `--test-force-exit` cannot lose it. `zun-node-run` sets `ZUN_NODE_TEST_FS` so that the bundler appends `fs` to such a child (`src/test/test.ts`, `src/bin/zun-node-run.rs`, `tools/bundle_node_test.sh`). | `force-exit-flush` |
| **`convertStringToRegExp` pre-escapes `/`** (workaround for zun#141). | `string-to-regexp` |
| **Bundler: whole-line `var x = require("m")` in double quotes** (esbuild output in the coverage `stdin.test.js` fixture) is normalised to single quotes. | `enable-source-maps-issue` |
| **Bundler: `new Promise(common.mustCall(...))`** now uses the bare helper, because `new Promise(box)` throws (zun#142). | `root-after-with-refed-handles` |
| **`run()` stream: each consumer gets its own cursor.** Two composed reporters (`--test-reporter dot --test-reporter spec`) used to take turns on events. | 1 of the remaining `reporters` cases |
| **Bundler: `globalThis.f(a, ...xs)` becomes the fixed-arity `__zunSpreadCall`** (zun#92). `test-runner-mock-timers.js` compiles again. | (mock-timers is now 2 cases from passing) |
| **`mock.timers` fixes:** the promisified mocks remove their `'abort'` listener and track it for `getEventListeners`; a mocked `setInterval` iterator delivers the ticks that fired before an abort; `globalThis.setTimeout` & co. are the `node:timers` functions. | 5 cases in mock-timers |
| **`mock.method` getter/setter** installs the raw mock as the accessor. **`mock.property`** treats an omitted value as a spy; assignment records a `set` access and is refused on a non-writable property. **Mock `name`/`length`** come from the original. | 9 cases in mocking |
| **CLI:** `--test` file arguments expand globs. `--experimental-strip-types`/`--experimental-transform-types` fail with `ERR_NO_TYPESCRIPT`, matching the absence of `process.config...node_use_amaro`. Under `--test-isolation=none`, a file that throws while loading is one failing test. `--experimental-test-coverage` emits Node's "coverage could not be collected" warning. | 4 more blocks of `cli` |

`test-runner-snapshot-file-tests.js` passed at the branch point and fails now. The failure path
is the same `ERR_METHOD_NOT_IMPLEMENTED` from `t.assert.fileSnapshot`. Snapshots are not
implemented, so the old pass was almost certainly false: the old stream lost events between
consumers, and the `run()` children's failures did not reach the assertions. This was not
re-verified on the old tree.

## Per-test table (every non-passing file)

| Test | Before | After | Cause | Issue |
|---|---|---|---|---|
| `test-runner-assert.js` | ❌ | ❌ | `t.assert.ok(1 === 2)` must quote its call-site source. Stack frames carry byte spans, not file:line:col. | zun#127 |
| `test-runner-cli.js` | ❌ | ❌ | Past 4 fixed blocks: under `--test-isolation=none` a file with no tests and only `console.log` (`invalid-tap.js`) is not reported as `ok N - <file>` when it follows other files. Library, still open. | zun-node#20 (follow-up) |
| `test-runner-coverage.js` | ❌ | ❌ | The fixture `require()`s relative files inside functions, which needs runtime module loading. Coverage itself needs V8 coverage. | zun#4 |
| `test-runner-enable-source-maps-issue.js` | ❌ | ✅ | double-quoted `require` in an esbuild fixture | |
| `test-runner-error-reporter.js` | ❌ | ❌ | custom reporter loaded by path | zun-node#20 |
| `test-runner-extraneous-async-activity.js` | ❌ | ❌ | needs `file:line:col` of each test, plus async attribution after a test ends | zun#127 |
| `test-runner-flag-propagation.js` | ❌ timeout | ❌ timeout | `internal/options.getOptionValue`, `--experimental-config-file`, `--env-file`, execArgv inheritance; 28 children | zun-node#20 |
| `test-runner-force-exit-flush.js` | ❌ | ✅ | junit reporter, file destination for a direct run | |
| `test-runner-import-no-scheme.js` | ❌ bundle | ❌ bundle | runtime `require`/`import()` of `node_modules/test` | zun#4 |
| `test-runner-mock-timers-scheduler.js` | ❌ | ❌ | `scheduler.wait(...).then(t.mock.fn())`: `then` ignores a boxed function | zun#71 (commented), zun#165 (commented) |
| `test-runner-mock-timers.js` | ❌ type error | ❌ 2 cases | same `.then(mockFn)` issue; everything else passes | zun#71, zun#165 |
| `test-runner-mocking.js` | ❌ | ❌ 10 cases | Class semantics: a typed instance ignores a redefined prototype method (zun#156); statics (zun#20); constructor mocks through `Reflect.construct` (zun#181). Also `mock.property(obj, k, undefined)` without `arguments.length` (zun#40). | zun#156, zun#20, zun#181, zun#40 |
| `test-runner-module-mocking.js` | ❌ bundle | ❌ bundle | `mock.module()` plus runtime module loading | zun#4 |
| `test-runner-reporters.js` | ❌ | ❌ 8 cases | Multiple reporters are fixed. Custom reporters by path, URL or package remain. | zun-node#20 |
| `test-runner-root-after-with-refed-handles.js` | ❌ | ✅ | `new Promise(box)` | zun#142 (workaround) |
| `test-runner-snapshot-file-tests.js` | ✅ (false pass) | ❌ | snapshots not implemented | zun-node#20 |
| `test-runner-snapshot-tests.js` | ❌ bundle | ❌ bundle | `internal/test_runner/snapshot` not served | zun-node#20 |
| `test-runner-string-to-regexp.js` | ❌ | ✅ | RegExp `source` escaping | zun#141 (workaround) |
| `test-runner-test-filepath.js` | ❌ bundle | ❌ bundle | `require()` of a file written at run time | zun#4 |
| `test-runner-test-rerun-failures.js` | ❌ | ❌ | the rerun state file is keyed by `file:line:col` | zun#127 |

## Engine reproductions

Commented (no new engine bug was found; every engine cause matched an open issue):

- [zun#71](https://github.com/UrubuCode/zun/issues/71#issuecomment-7043407955):
  `promise.then(t.mock.fn())` never calls the mock, because the mock is a boxed record
  (zun#139). Wrapping it in an arrow makes both mock-timers cases pass.
- [zun#165](https://github.com/UrubuCode/zun/issues/165#issuecomment-7043409403): reduced to
  this.

  ```ts
  const f: any = function (this: any, ...a: any[]): any { calls.push(a); };
  Promise.resolve(42).then(f); // a[0] is undefined; Node: 42
  ```

Unconfirmed: in a bundle, the engine prelude's `globalThis.setTimeout` rejected a
`common.mustCall()` callback ("Received an instance of Object"). A standalone repro passes, so
nothing was filed. The library now installs its own globals, which avoids the problem.

## Library issues filed

- [zun-node#20](https://github.com/UrubuCode/zun-node/issues/20) covers:
  - custom reporters by path;
  - snapshots;
  - flag propagation;
  - `mock.property(…, undefined)`.

No unfiled drafts. The `cli` isolation-none file-level test, found at the end, is described in
the table above and belongs under zun-node#20.

## Ranked fix plan (by files unblocked)

| Rank | Fix | Owner | Files |
|---|---|---|---|
| 1 | `then`/`new Promise` accept boxed functions (zun#71/#142), or no box for `mock.fn()` (zun#139) | engine | 2 (`mock-timers`, `mock-timers-scheduler`) |
| 2 | Source positions in stack frames | zun#127 | 3 (`assert`, `extraneous-async-activity`, `test-rerun-failures`) |
| 3 | Snapshot support: `internal/test_runner/snapshot`, `t.assert.snapshot`/`fileSnapshot` | zun-node#20 | 2 |
| 4 | Custom reporters in a child process fed with the JSON event stream | zun-node#20 | 2 (`reporters`, `error-reporter`) |
| 5 | Isolation-none file-level test for a file without tests; then re-check the rest of `cli` | library | 1 |
| 6 | Runtime module loading | zun#4 | 4 (`coverage`, `import-no-scheme`, `module-mocking`, `test-filepath`) |
| 7 | Class-model fixes (zun#156/#20/#181) | engine | 1 (`mocking`) |
| 8 | `internal/options`, config files, `--env-file`, execArgv inheritance | zun-node#20 | 1 (`flag-propagation`) |

## Files touched that may conflict with other branches

- `tools/bundle_node_test.sh`. Every branch edits it. This branch adds:
  - the double-quoted `require` normalisation, after the `.mjs` lowering;
  - the `ZUN_NODE_TEST_FS` condition on the `run.ts` append;
  - the `globalThis.f(..., ...xs)` rewrite, before the readline rule;
  - the `new Promise(common.mustCall` rule.
- `tools/harness/common.ts`: `__zunSpreadCall`.
- `src/timers/timers.ts`: `globalThis.setTimeout` & co. are now the library functions. This
  affects every corpus.
- `src/bin/zun-node-run.rs`:
  - `ZUN_NODE_TEST_FS` and the cache key;
  - glob expansion;
  - the TypeScript-flag refusal;
  - try/catch around each isolation-none file.
- `src/test/test.ts`, `src/test/mock.ts`, `src/test/run.ts`.
- `README.md` (test_runner block) and `test/test_runner/RESULTS.md`.
