# `module` against Node.js v25's test corpus: study and fix report

Branch `feat/module-next`. Oracle: `nodejs/node@v25.0.0`,
`test/parallel/test-module-*|test-require-*` (54 files), on Windows. Engine: the
release `zun.exe` from 2026-11-18. Extension: `zun_node.dll` from 2026-11-19.

## Numbers

| Measurement | Passing |
|---|---|
| README before this branch | 22 / 54 (40.7%) |
| Re-measured at the branch point (full runner) | 22 / 54 (40.7%) |
| After this branch (per-test snapshot, see below) | **39 / 54 (72.2%)** |

### How it was measured

- **Before.** One full runner pass:
  `TMPDIR=<scratch>/tmp tools/run_node_tests.sh --zun <scratch>/bin/zun.exe --ext <scratch>/bin/zun_node.dll --module module --jobs 3 --timeout 60`.
  The binaries were private copies, so other agents rebuilding `target/` could
  not change them during the run.
- **After.** The full runner was started again, but the shared machine was too
  loaded: it reached only 9 of 54 files in about 7 minutes. It was stopped. Its
  first 9 rows agree with the snapshot below.
- The after number therefore comes from per-test runs that do the same thing the
  runner does:
  - same bundler, `ZUN_NODE_REQUIRE=1` and `ZUN_NODE_EXT`;
  - same launcher variables (`ZUN_NODE_SHIM` etc.);
  - `NODE_OPTIONS=--pending-deprecation` where the test's `// Flags:` line asks
    for it;
  - Node's tests and fixtures, downloaded into a scratch `test/parallel` and
    `test/fixtures`, as the runner lays them out.
- The snapshot covers:
  - every file that failed at the branch point;
  - every baseline pass that touches fixtures (`loading-error`, `require-cache`,
    `require-json`, `require-mjs`, `require-resolve-opts-paths-relative`,
    `require-symlink`, `module-cache`). All of these still pass.
- The snapshot used a `zun-node-run.exe` rebuilt from this branch
  (`cargo build --release --bin zun-node-run`). Two files need its
  MODULE_NOT_FOUND fix.
- `test/module/RESULTS.md` and the README block were **not** regenerated.
  Re-run the full runner on an idle machine before merging.

## What was fixed (library side)

Listed by number of files unblocked.

1. **Precompiled fixture bodies** (12 files: `module-children`, `require-dot`,
   `require-empty-main`, `require-exceptions`, `require-extension-over-directory`,
   `require-extensions-main`, both `require-extensions-same-filename-as-dir*`,
   `require-resolve`, `module-loading-deprecated`, plus the loads that
   `create-require*` do).
   - The engine cannot compile source at run time under `--ext` (zun#107), and
     every bundle in this corpus runs with `--ext`.
   - In `ZUN_NODE_REQUIRE` mode, `tools/bundle_node_test.sh` now compiles every
     downloaded `test/fixtures/**/*.js|*.cjs` ahead of time. Each one becomes the
     body of Node's CommonJS wrapper `(exports, require, module, __filename, __dirname)`.
   - Each body is registered with `__modRegisterCompiled(<absolute path>, fn)`.
     The key is lower-cased on Windows.
   - `Module._extensions['.js']` (`src/module/module.ts`) runs the registered
     body. Resolution, `_cache`, `module.children` and the parent chain are
     therefore the real ones.
   - In a fixture, `require('<...>/common')` becomes the inlined harness object.
   - A file the program writes at run time has no registered body. It still
     throws ERR_ZUN_NO_RUNTIME_COMPILER.
2. **`module.parent` / DEP0144 under `--pending-deprecation`** (2 files:
   `parent-deprecation`, `parent-setter-deprecation`).
   - The runner now forwards `--pending-deprecation` from a `// Flags:` line into
     `NODE_OPTIONS`.
   - The main record gets a `parent` accessor (`null` for the main module) that
     warns once.
   - The bundler also changed: a quoted `__zunRequire` that is not a call is
     spelled `require` again. DEP0144's text (`'Please use require.main ...'`)
     had been rewritten.
3. **`createRequire(URL-like)`** (2 files: `create-require`,
   `create-require-multibyte`).
   - The `href` of a URL-like object is converted, because `fileURLToPath`
     rejected the harness's plain `{href, pathname, protocol}`.
   - New fixtures: `experimental.json` and `copy/utf/新建文件夹/experimental.json`.
   - The runner now percent-encodes non-ASCII fixture URLs and writes the
     download through the shell. A native Windows `curl -o` cannot open a UTF-8
     path.
4. **Missing main module** (2 files: `main-fail`, `main-preserve-symlinks-fail`).
   `zun-node-run` now prints Node's `Error: Cannot find module '<abs>'` block
   with `code: 'MODULE_NOT_FOUND'` and exits 1. Before, it printed
   `zun-node-run: cannot read script`.
5. **`process.config.variables.node_module_version`** is 141, Node 25's ABI
   number (1 file: `module-version`). It was 0, which fails `> 0`.
6. **Smaller fixes inside the files above:**
   - `require('sys')` is `util`, as Node's alias is (`module-children`'s fixture).
   - `node:sqlite` is requirable, so `require.resolve.paths('node:sqlite')` is
     `null`. Its flag is on by default in Node 25; `quic`'s is not.
   - Harness `expectWarning(name, { CODE: /re/ })` accepts a code-to-message map
     and RegExp messages.
   - New `node_modules`, `nested-index` and `resolve-paths` fixtures for
     `require-resolve`.

## Per-test table (failures at the branch point)

| Test | Status | Cause | Issue |
|---|---|---|---|
| test-module-children | pass now | precompiled fixtures + `sys` alias | — |
| test-module-circular-dependency-warning | fail | circular-require exports Proxy warning not implemented; `cycles/` fixtures absent | zun-node#21, zun#204 |
| test-module-create-require-multibyte | pass now | URL-like `createRequire` + UTF-8 fixture download | — |
| test-module-create-require | pass now | URL-like `createRequire` | — |
| test-module-loading-deprecated | pass now | precompiled fixtures + harness regex warning | — |
| test-module-loading-globalpaths | fail | harness `../common/shared-lib-util` missing; copies node binary | zun-node#21 |
| test-module-main-extension-lookup | fail | launcher cannot run an `.mjs` or extensionless ESM main | zun-node#21 |
| test-module-main-fail | pass now | launcher MODULE_NOT_FOUND | — |
| test-module-main-preserve-symlinks-fail | pass now | launcher MODULE_NOT_FOUND | — |
| test-module-multi-extensions | fail | run-time compile of tmpdir files under `--ext` | zun#107 |
| test-module-parent-deprecation | pass now | DEP0144 accessor + flag forwarding | — |
| test-module-parent-setter-deprecation | pass now | same | — |
| test-module-print-timing.mjs | fail | harness `../common/child_process.js` missing; no `module_timer` trace | zun-node#21 |
| test-module-prototype-mutation | fail | `import(<non-literal>)` does not compile (SEM0001) | zun#209 |
| test-module-readonly | fail | run-time compile of a tmpdir file | zun#107 |
| test-module-run-main-monkey-patch | fail | launcher `--require` preload unsupported; `join is not a function` | zun-node#21 |
| test-module-version | pass now | `node_module_version` 141 | — |
| test-module-wrap | fail | `Module.wrapper` mutation needs run-time compile; fixture absent | zun#107 |
| test-module-wrapper | fail | same | zun#107 |
| test-require-delete-array-iterator | fail | `import('../fixtures/...mjs')` never settles | zun#209 |
| test-require-dot | pass now | precompiled fixtures | — |
| test-require-empty-main | pass now | precompiled fixtures | — |
| test-require-enoent-dir | fail | run-time compile of tmpdir `.cjs` | zun#107 |
| test-require-exceptions | pass now | precompiled `throws_error.js` | — |
| test-require-extension-over-directory | pass now | precompiled fixtures | — |
| test-require-extensions-main | pass now | precompiled fixtures | — |
| test-require-extensions-same-filename-as-dir-trailing-slash | pass now | precompiled fixtures | — |
| test-require-extensions-same-filename-as-dir | pass now | precompiled fixtures | — |
| test-require-invalid-main-no-exports | fail | `package-main-enoent` fixtures + child bundle resolving through node_modules | zun-node#21 |
| test-require-long-path | fail | run-time compile of a tmpdir file | zun#107 |
| test-require-resolve | pass now | precompiled fixtures, new fixtures, `node:sqlite` | — |
| test-require-unicode | fail | run-time compile of a tmpdir file | zun#107 |

The 22 baseline passes are unchanged. The 7 that touch fixtures were re-run.

## Engine repros

- **zun#107** (commented): `new Function('module', 'module.exports = 1')` under
  `zun run --ext <lib>` gives `EvalError: code generation from strings disallowed`.
  Without `--ext`, a five-parameter CommonJS wrapper compiles, but calling it
  fails with `SyntaxError: type Float(F64) has no fields` (eval host v1 typing).
  A CommonJS loader over `new Function` therefore also needs `any`-typed wrapper
  parameters. 7 files.
- **zun#209** (new): `import(u)` with a non-literal `u` gives
  `[SEM0001] import() specifier must be a string`. Also, an `import()` of an
  `.mjs` outside the compiled program never settles. 2 files.

## Ranked fix plan

1. **zun#107 (engine): install the eval host under `--ext`, with `any` wrapper
   params.** Unblocks 7 files. `__modLoadJavaScript` can then fall back to
   `new Function(...Module.wrapper)` when no precompiled body exists. This also
   gives the `Module.wrapper` mutation that `module-wrap*` checks.
2. **zun#209 (engine): run-time dynamic `import()`.** 2 files.
3. **zun-node#21 (library):**
   - launcher `--require` preloads and ESM mains (2 files);
   - `package-main-enoent` fixtures plus the child require mode (1);
   - harness `shared-lib-util` and `common/child_process.js` (2);
   - the circular-exports Proxy warning (1, needs zun#204).

## Files that may conflict on merge

- `tools/bundle_node_test.sh` (ZUN_NODE_REQUIRE block, the string-restore perl line)
- `tools/run_node_tests.sh` (fixture download, `// Flags:` forwarding)
- `tools/harness/common.ts` (`expectWarning`, `__checkWarning`)
- `src/process/process.ts` (`node_module_version`)
- `src/bin/zun-node-run.rs`
- `src/module/module.ts`
- `test/module/NODE_FIXTURES.txt`
