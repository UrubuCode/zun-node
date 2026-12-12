# `process` against Node.js v25's test corpus: study and fix report

Branch `feat/process-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-process-*` (96 files). Run with `tools/run_node_tests.sh --module process` on Windows, with the release `zun` engine (unchanged) and `zun_node.dll` plus `zun-node-run.exe` built from this branch.

## Numbers

| Measurement | Passing |
|---|---|
| README / RESULTS.md before (`edf81a0`) | 58 / 96 (60.4%) |
| Re-measured at `edf81a0` (three chunks: 47 + 43 + 6 rows) | 58 / 96, same failing set |
| This branch at `0271bb2`, one full run, `--jobs 4`, 20 s per test | **65 / 96 (67.7%)** |
| Expected after `feat/child-process-next` merges (each test checked alone with its patience hunk) | 68-69 / 96 |

How it was measured:
- Each run used a `git archive` snapshot, its own copy of the binaries, and a private `TMPDIR`. Rows were saved as they finished.
- The baseline did not fit in 20 minutes on the shared machine, so it ran in chunks, each with a reduced `NODE_TESTS.txt` in the snapshot. The last 6 rows ran with `--timeout 60`.
- The `warnings.mjs` row was taken from the old RESULTS.md, because it fails at bundling, which does not depend on load.
- No row passed before and failed after.

Gained 7 files. Five are library fixes: `getactiverequests`, `getactiveresources-track-active-handles`, `getactiveresources-track-active-requests`, `redirect-warnings` and `title-cli`. Two were load-dependent timeouts in the baseline: `ppid` and `really-exit`.

## What was fixed (library side)
1. **fs callbacks are `FSReqCallback` requests.** Files: `fs.ts`, `process.ts`. Unblocks 2 files.
2. **Network handles are listed by provider name in `getActiveResourcesInfo()`.** Files: `process.ts`, `net.ts`. Unblocks 1 file.
3. **`--redirect-warnings` and `NODE_REDIRECT_WARNINGS`.** Files: `process.ts`, plus the new `procAppendFile` native and the `warnings.js` fixture. Unblocks 1 file.
4. **The runner forwards `--title=`.** Unblocks 1 file.
5. **Worker `execArgv` drops `--`.** Fixes the worker half of `exec-argv`; its child-process half needs the patience fix.
6. **`_rawDebug` formats like `util.format` and uses the platform EOL.** It needs the patience fix as well.

## Per-test table (every file that failed before or fails now; the other 58 pass both times)

| Test | Before | After | Cause | Issue |
|---|---|---|---|---|
| binding-internalbinding-allowlist | fail | fail | Asks for 20 internal bindings; only `util` and the harness `buffer` projection exist (deviation 8) | resource |
| default | fail | fail | `import('node:process')`: no dynamic import | engine |
| dlopen-error-message-crash | fail | fail | Needs Node's built `test/addons` tree | resource |
| emitwarning | fail | fail | `super()` with no arguments, then `captureStackTrace` and spread arguments | zun#115, zun#88, zun#92 |
| env-allowed-flags-are-documented | fail | fail | Reads Node's `doc/api/cli.md` | resource |
| env-allowed-flags | fail | fail | Expects Node's flag list (deviation 5), plus `Set.prototype.add.call` | deviation, zun#25 |
| env-delete, env-deprecation, env-ignore-getter-setter, env-symbols | fail | fail | `process.env` cannot be a Proxy | zun#6, zun#204 |
| env | fail | fail | Same, plus inherited-method identity | zun#6, zun#114 |
| env-sideeffects | fail | fail | Needs `inspector` | resource |
| exception-capture (3 files) | fail | fail | No hook for a top-level throw | zun#203 |
| exec-argv | fail | fail | Worker half fixed; child-process half needs the patience fix (passes alone) | fixed + cp-branch |
| exit-code-validation | fail | fail | Error message says `#<Object>`, expected `#<process>` | zun#145 |
| exit-code | fail | fail | Missing harness module `process-exit-code-cases`; behind it, top-level throws | zun#203 |
| external-stdio-close, external-stdio-close-spawn | fail | fail | Re-executed child does not hold the loop's patience; fixed on `feat/child-process-next` (verified) | cp-branch |
| finalization.mjs | fail | fail | ESM `node:test` plus `FinalizationRegistry` | engine |
| get-builtin.mjs, warnings.mjs | fail | fail | ESM over `common/index.mjs` / `node:test` | resource |
| getactiverequests, track-active-requests | fail | **pass** | fs requests now tracked | fixed |
| track-active-handles | fail | **pass** | Handle provider names | fixed |
| hrtime-bigint | fail | fail | BigInt `-` over `any`, then `eval('%...')` | zun#105, zun#151 |
| hrtime | fail | fail | `eval` under `--ext` | zun#151 |
| ppid, really-exit | fail | **pass** | Load-dependent timeout in the baseline | load |
| raw-debug | fail | fail | Formatting and EOL fixed; still needs the patience fix | fixed + cp-branch |
| redirect-warnings-env | fail | fail | `require.resolve` outside require mode (bundler); the variable itself is implemented | harness |
| redirect-warnings | fail | **pass** | Implemented | fixed |
| threadCpuUsage-worker-threads | fail | fail | A 100 MB sha256 per interval in 3 workers; does not finish in 160 s | perf |
| title-cli | fail | **pass** | Runner forwards `--title` | fixed |
| uncaught-exception-monitor | fail | fail | Top-level throw, plus the `uncaught-exceptions/` fixtures | zun#203 |
| versions | fail | fail | Reads `deps/*/package.json` and expects many component versions (deviation 4) | deviation |
| warning | fail | fail | `err.toString = 1` does not compile | zun#112 |

## Engine repros
- zun#203: an exception escaping the main script ends the program before any JavaScript can observe it.
- zun#204:
  ```ts
  const proto: any = new Proxy({}, { has(): boolean { return false; } });
  "q" in Object.create(proto); // node: false   zun: true
  ```
  The get/set/has traps never fire through the prototype chain.

## Issues
- Filed: https://github.com/UrubuCode/zun/issues/203, https://github.com/UrubuCode/zun/issues/204
- Commented: https://github.com/UrubuCode/zun/issues/112#issuecomment-7041154917, https://github.com/UrubuCode/zun/issues/105#issuecomment-7041155988

## Ranked fix plan
1. Merge `feat/child-process-next` (patience fix): +3 to +4 files.
2. zun#203: 5 files, plus `exit-code` once the harness module is added.
3. zun#6 / zun#204: 5 `env` files (`env` also needs zun#114).
4. `require.resolve` in the default bundling mode: 1 file. This changes how every corpus is bundled, so it was not done here.
5. Compile-time gaps: zun#115/#88/#92, zun#112, zun#105, zun#151.
6. Out of scope or deliberate: the internal-binding allowlist, the addon tree, `cli.md`, the `deps/` tree, `inspector`, the ESM files, deviation 5, and the threadCpuUsage performance budget.
