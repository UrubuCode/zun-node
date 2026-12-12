# `child_process` against Node.js v25's test corpus: study and fix report

Branch `feat/child-process-next`. Oracle: `nodejs/node@v25.0.0`,
`test/parallel/test-child-process*` (109 files). Run with
`tools/run_node_tests.sh --module child_process` on Windows, with the release
`zun` engine and `zun_node.dll` plus `zun-node-run.exe` from this branch.

## Numbers

| Measurement | Passing |
|---|---|
| README / `RESULTS.md` before this branch (`762fff0`, same engine) | 54 / 109 (49.5%) |
| First half re-measured at `762fff0` (43 of 55 rows done before the 20-minute cap) | 16 of those 43, the same rows as `RESULTS.md` |
| This branch, four snapshot chunks at `5879fdd`..`a38b9e3` | 71 / 109 |
| Plus six rows re-run at `a38b9e3` with `--jobs 3 --timeout 240` | **76 / 109 (69.7%)** |

How it was measured:

- A full run does not fit in 20 minutes on this machine, because each
  re-executed child is bundled first. So the corpus ran in four chunks, each
  from a snapshot copy of the branch (`git archive`), with its own copy of
  the dll and the launcher. Mid-run edits could not mix code states.
- Every row was appended to a file as it finished, so a chunk cut by the
  timeout keeps its rows.
- Rows that fail only by `timeout` under load were re-run with a longer
  timeout: `spawnsync-input`, `spawnsync-maxbuf`, `promisified`. So were the
  three rows fixed after their chunk had run: `exec-abortcontroller-promisified`,
  `execFile-promisified-abortController`, `send-type-error`.
- `test/child_process/RESULTS.md` and the README block were then built from
  those rows. Three rows (`bundle failed`) kept their old note, because the
  runner reports a bundle failure before the per-row hook.

Gained: 24 files. Lost: 2 files, both false passes before:

- `test-child-process-send-keep-open.js`. Before the patience fix (below), the
  harness exited 0 after its 12 s I/O deadline, before the forked child had
  even finished bundling, so nothing was checked. It now waits for the child,
  and the real cause shows: handle passing.
- `test-child-process-spawnsync-timeout.js` failed once under load during
  development. It passes in the final run.

## What was fixed (library side), by number of files unblocked

1. **A re-executed child holds the loop's patience** (`src/child_process/child_process.ts`).
   This was the biggest cause, behind about 12 "called 0 times" rows.
   - The harness gives up on a loop whose only live handles have shown no
     progress for 12 s (`__IO_DEADLINE_MS`).
   - A spawn of `process.execPath` spends that long bundling the child script,
     so the parent exited 0 before its `exec`/`execFile`/`fork` callbacks ran.
     The `mustCall` checks then failed.
   - A spawn that carries `ZUN_NODE_PPID` (every re-execution) now bumps
     `__ioPatience.holders` until it exits, as `Worker` already did. The
     runner's timeout stays the guard against a child that never ends.
2. **`../common/child_process`** (`tools/harness/child_process_common.ts`, plus
   the bundler table). It provides `logAfterTime`, `kExpiringChildRunTime`,
   `cleanupStaleProcess` and the `spawnSync*` helpers. This fixed
   `exec-timeout-expire`, `-kill` and `-not-expired` (zun-node#6, commented).
3. **A fork's last message is delivered before it exits.** This is the
   `process.send('x'); process.exit()` pattern.
   - Child side: a new process exit hook (`__processExitHooks` in
     `src/process/process.ts`) drives the loop until the IPC queue drains.
     The channel's connect could still be in flight.
   - Parent side: when the child's exit arrives before the accept, the parent
     now accepts and reads the pending connection instead of closing the
     channel unopened.
   - Fixed `fork-close`.
4. **`exec`/`execFile` join each stream by its own encoding.** A maxBuffer
   overflow used to hand `Buffer.concat` a string. Fixed `exec-maxbuf` and
   `execfile-maxbuf`.
5. **`spawnSync`'s `maxBuffer` keeps the chunk that crossed the limit**, as
   libuv's `spawn_sync` does, instead of truncating at `maxBuffer`
   (`src/child_process/spawn.rs`). Fixed `spawnsync-maxbuf`,
   `execsync-maxbuf` and `execfilesync-maxbuf`.
6. **`options.argv0`**:
   - `spawnSync` used to execute `argv0` itself; the request now carries the
     file.
   - A re-executed child gets `process.argv0` through `ZUN_NODE_ARGV0`.
   - Fixed `spawn-argv0`.
7. **Null-byte validation**: `options.env` names and values, and `argv0` in
   `exec`/`execFile`. Fixed `reject-null-bytes`.
8. **`process.env` over IPC is spread before `JSON.stringify`.** Works around
   zun#196, filed here. Fixed `fork-args`.
9. **Promisified `exec`/`execFile` start the child outside the promise
   executor**, as Node's `customPromiseExecFunction` does, so invalid options
   throw synchronously. Fixed `exec-abortcontroller-promisified` and
   `execFile-promisified-abortController`.
10. **`send()` refuses a primitive handle** with `ERR_INVALID_HANDLE_TYPE`.
    Fixed `send-type-error`.
11. **`spawn`'s AbortSignal listener is visible to `events.getEventListeners`**
    (tracked like the events module's own). Fixed `spawn-timeout-kill-signal`.
12. **`spawnSync({ input })` accepts any ArrayBufferView**, not only Buffer.
    Fixed `spawnsync-input`.
13. **`ChildProcess.prototype[Symbol.dispose]`**. Fixed `destroy`.
14. **`process.openStdin()`** (`src/process/process.ts`). It removed the child's
    error in `ipc.js`; that test still fails, see below.
15. **The launcher's descendants die with it** (`src/bin/zun-node-run.rs`).
    - The launcher puts itself in a kill-on-close Windows job. Breakaway is
      allowed: detached spawns use `CREATE_BREAKAWAY_FROM_JOB`, and retry
      inside the job when it is refused.
    - Killing or timing out `process.execPath` used to leave the bundler and
      `zun` running with the parent's pipes open.
    - The launcher's bundler also no longer inherits the child's stdin. No
      corpus row was observed to change from this.

## Per-test table (the 33 failures)

All 76 other files pass. See `test/child_process/RESULTS.md`.

| Test | Status | Cause | Issue |
|---|---|---|---|
| advanced-serialization.js | assertion | no `serialization: 'advanced'` | zun-node#12 |
| advanced-serialization-largebuffer.js | timeout | same | zun-node#12 |
| advanced-serialization-splitted-length-field.js | timeout | same | zun-node#12 |
| cwd.js | compile | untyped param after a default param is rejected | zun#197 (new) |
| exec-any-shells-windows.js | runtime | `process.env.SystemRoot` undefined (Windows env is case-sensitive here); also needs symlink privilege | zun-node#13 |
| exec-encoding.js | engine panic | `value.rs:228 expected object, found Bool(true)`; not reduced | draft E1 |
| exec-kill-throws.js | runtime | patched `ChildProcess.prototype.kill` not used by instances | zun#51 (commented) |
| fork-exec-path.js | bundle failed | `../common/shared-lib-util` not in the harness; the test also copies the node binary | harness, not filed |
| fork-getconnections.js | assertion | handle passing | zun-node#12 |
| fork-net.js | runtime | handle passing; `closeEmitted` ReferenceError from a closure capture | zun-node#12 |
| fork-net-server.js | runtime | handle passing; `const onReady` used in its own initializer's closure | zun-node#12, zun#103 (commented) |
| fork-net-socket.js | runtime | same | zun-node#12, zun#103 |
| fork-stdio.js | runtime | stdio slots beyond `ipc` (`child.stdio[4]`, `net.Socket({ fd: 4 })`) | zun-node#13 |
| fork-timeout-kill-signal.js | compile | `new EventTarget().aborted = false` is `no field or setter` | zun#143 (commented) |
| fork-url.mjs | compile | ESM `import.meta` | engine (ESM) |
| http-socket-leak.js | mustCall | handle passing (server socket sent to child) | zun-node#12 |
| ipc.js | mustCall | child `process.stdin` echoes the first line but never the second | library, open (suspected stdin pipe in a re-executed child) |
| net-reuseport.js | bundle failed | `../common/net` (`checkSupportReusePort`) not in the harness | harness, not filed |
| promisified.js | timeout | many sequential re-executions; times out at 240 s under load | load |
| prototype-tampering.mjs | bundle failed | ESM | engine (ESM) |
| recv-handle.js | runtime | handle passing (`_handle.readStop`) | zun-node#12 |
| send-keep-open.js | timeout | handle passing (was a false pass before) | zun-node#12 |
| send-returns-boolean.js | assertion | handle passing and IPC backpressure (`send` returning `false`) | zun-node#12 |
| send-utf8.js | timeout | a megabyte-sized JSON line over the loop is too slow | library perf, not filed |
| server-close.js | timeout | `net.Socket` as a stdio entry | zun-node#13 |
| spawn-args.mjs | runtime | "async turn went idle with the entry point still suspended" (ESM top-level await) | engine (ESM) |
| spawn-windows-batch-file.js | runtime | `.bat`/`.cmd` spawning and quoting rules of Node on Windows | library, not filed |
| spawnsync-kill-signal.js | mustCall | `t.mock.method(internalCp, 'spawnSync')`; `spawnSync` does not call through `internal/child_process` | zun#51 + library |
| spawnsync-shell.js | mustCall | same | zun#51 + library |
| stdio-big-write-end.js | runtime | `write EPIPE` into a re-executed child's stdin before it reads | library, open |
| stdio-merge-stdouts-into-cat.js | runtime | another child's stream as a stdio entry | zun-node#13 |
| uid-gid.js | assertion | POSIX-only expectations (`uid`/`gid` throw `ENOTSUP` differently) | platform |
| windows-hide.js | assertion | `t.mock.method(internalCp.ChildProcess.prototype, 'spawn')` | zun#51 + library |

## Engine repros

- **zun#196 (new): `JSON.stringify` returns `{}` for accessors defined inside
  a function.**

  ```ts
  const state: any = { values: {} };
  function define(env: any, name: string, value: string): void {
    state.values[name] = value;
    Object.defineProperty(env, name, { configurable: true, enumerable: true,
      get(): any { return state.values[name]; },
      set(v: any): void { state.values[name] = String(v); } });
  }
  const proc: any = { env: {} };
  function rebuild(): void { const fresh: any = {}; define(fresh, "A", "vA"); proc.env = fresh; }
  rebuild();
  console.log(JSON.stringify(proc.env), proc.env.A); // {} vA   (Node: {"A":"vA"} vA)
  ```

- **zun#197 (new): an untyped parameter after a default parameter is rejected.**

  ```ts
  function g(a, b = 0, c) { return [a, b, c].join(","); }
  // error: [SEM0001] a required parameter cannot follow a default parameter
  ```

- **zun#103 (existing):** `const onReady = mustCall(() => { x.removeListener('message', onReady); })`
  fails with `onReady is not defined`.
- **zun#51 (existing):** patching `ChildProcess.prototype.kill` or `.spawn`
  does not reach instances.
- **zun#143 (existing):** an expando on a host-class instance
  (`new EventTarget().aborted = false`) is a compile error.

## Drafts not filed

**E1: interpreter panic in `test-child-process-exec-encoding.js`.** The test
dies with `crates\zun_interp\src\value.rs:228:22: expected object, found
Bool(true)`. Not reduced. The obvious suspects run fine in isolation: the
`const [cmd, opts] = ...` destructuring and `{ ...options, env: { ...opts?.env,
...options.env } }`. The rest of the test is `[undefined, null, 'buffer',
'invalid'].forEach(encoding => run({ encoding }, ...))`, with
`assert(stdout instanceof Buffer)` inside a `mustSucceed` callback. Needs a
reduction before filing.

**E2: a closure added inside `spawn` made `spawn` reject its own `file`.**
Adding `__eventsTrackTargetListener(...)` calls to the `signal` block inside
the large `spawn()` function made every `spawn(execPath, [...])` throw
`The "file" argument must be of type string. Received an instance of Array`,
as if the parameters had shifted. Moving the same code into a separate
function (`__cpWireAbortSignal`) fixed it. Not reduced: worth a look by
whoever owns closure capture or parameter slots.

## Ranked fix plan (remaining)

1. **IPC handle passing** (zun-node#12). This is 9 files: `fork-net*`,
   `fork-getconnections`, `recv-handle`, `send-keep-open`,
   `send-returns-boolean`, `http-socket-leak`, plus `server-close` partly.
   - Windows: `WSADuplicateSocket` with the protocol-info blob sent over the
     channel.
   - POSIX: SCM_RIGHTS on a Unix socket.
   - Two of these also need zun#103.
2. **`serialization: 'advanced'`** (zun-node#12). 3 files. It is v8's
   serializer framing over the existing channel; `v8.serialize` already
   exists in `src/v8`.
3. **Stream or extra stdio entries** (zun-node#13). 3 files: inherit
   another child's pipe or socket handle, and stdio slots past 2.
4. **Engine: prototype patching** (zun#51), plus making `child_process.spawnSync`
   call through a patchable `internal/child_process.spawnSync`. 4 files.
5. **Engine: zun#197, ESM, E1.** 5 files.
6. **Harness:** `../common/shared-lib-util` and `../common/net`. 2 files.
7. **Child stdin in a re-executed child** (`ipc.js`, `stdio-big-write-end.js`):
   find why the second write never reaches the child.

## Files touched that may conflict with other branches

- `README.md`: the child_process scoreboard block only.
- `tools/bundle_node_test.sh`: two table entries for `../common/child_process`.
- `src/process/process.ts`: the `__processExitHooks` list in
  `__processRunExit`, `ZUN_NODE_ARGV0` in `__processInstallNative`, and
  `openStdin`.
- `src/bin/zun-node-run.rs`: the job object and the bundler's stdin.
- `Cargo.toml`: the `Win32_System_JobObjects` feature.
- New: `tools/harness/child_process_common.ts`, `docs/reports/child_process.md`.
- Module-local: `src/child_process/{child_process.ts,spawn.rs,asyncp.rs,tests.rs}`,
  `test/child_process/RESULTS.md`.

## Note on unit tests

`cargo test --release` is green (219 passed). `async_tests::a_large_output_is_delivered_whole_under_backpressure` failed once while the corpus was running alongside (a 20 s run on a loaded machine) and passes alone and in every later run; it is timing-sensitive, not affected by these changes.
