# `fs` against Node.js v25's test corpus: study and fix report

Branch `feat/fs-next`. Oracle: `nodejs/node@v25.0.0`, `test/parallel/test-fs-*`
(227 files), on Windows 11, release `zun` engine (Nov 18 build) plus
`zun_node.dll` built from this branch.

## Numbers

| Measurement | Passing |
|---|---|
| Recorded in README before this branch | 139 / 227 (61.2%) |
| After this branch (see method) | **164 / 227 (72.2%)** |

Method. The machine was shared with other agents and ran at 100% CPU, so one
bundle took 70 s or more and a full `tools/run_node_tests.sh --module fs` run
did not fit in the 20-minute limit. The 88 files that failed before were
re-run at the final commit, in two batches with the same bundler, flags and
timeout the runner uses. 25 of them now pass. The 73 previously passing files
closest to the changed code (`writeFile`, `appendFile`, `mkdir`, `readFile`,
links, streams, `opendir`, `promises`, `statfs`, ...) were re-run too, to check
for regressions (see the end of this report). The other 66 passing files were
not re-run. `test/fs/RESULTS.md` was not regenerated; the next full run will.

Newly passing (25): `error-messages`, `exists`, `existssync-false`,
`filehandle-use-after-close`, `promises-file-handle-{dispose,read,stream,write}`,
`promises-writefile`, `promisified`, `read-file-sync`,
`read-promises-optional-params`, `readdir-recursive`, `readfile-flags`,
`readv-promisify`, `realpath-native`, `statfs`, `symlink-dir-junction`,
`symlink-dir-junction-relative`, `write-file-flush`, `write-file-typedarrays`,
`write-stream-file-handle`, `write-stream-file-handle-2`, `write-stream-flush`,
`write-stream-patch-open`.

`read-stream-concurrent-reads` passed in one batch and timed out in another.
The timeout is from load, so the file is counted as failing.

## What was fixed (library side)

`src/fs/fs.ts`:

- `FileHandle` is an `EventEmitter`, as Node's is. It unblocked 8 files, more than any other fix:
  - `close()` emits `'close'`, and two `close()` calls in flight share one promise.
  - It has `Symbol.asyncDispose`.
  - An operation on a closed handle rejects with `EBADF` and the syscall name `fsCall` reports (`fstat`, `read`, ...).
  - Handle streams (`createReadStream`/`createWriteStream` on a handle) can now listen for `'close'`.
- `Dir`: `ERR_DIR_CLOSED` after close, plus `Symbol.dispose` and `Symbol.asyncDispose`. Disposing twice does not throw.
- `fsPromises.writeFile` and `FileHandle.writeFile` accept sync and async iterables and streams. They validate each chunk and honor the abort signal after the open, as Node does.
- `util.promisify(fs.read | write | readv | writev)` resolves to `{ bytesRead|bytesWritten, buffer|buffers }` (`customPromisifyArgs`).
- `util.promisify(fs.exists)` has a custom form.
- `fs.existsSync` emits DEP0187 once for an invalid argument type. `fs.exists` does not.
- In string writes, an encoding that is not a string is utf8, as the binding defaults it. `fh.write(str, 0, str.length)` used to throw `ERR_UNKNOWN_ENCODING`.
- `readFile` honors a flag other than `r`: `a+` creates the file and `ax+` gives `EEXIST`.
- `fs.mkdir` validates its path and options synchronously.
- `flush: true` goes through the module object (`fs.fsyncSync`, and `fs.fsync(fd, cb)` in the callback form), so `t.mock.method(fs, 'fsync')` sees it.
- `writeFile` data can be any `ArrayBufferView` (`Int8Array`, `Float64Array`, `DataView`).

`src/fs/streams.ts`: an explicit `signal` given to a handle stream is validated.

`src/fs/*.rs` (Windows):

- `symlink(target, path, 'junction')` creates an `IO_REPARSE_TAG_MOUNT_POINT` junction (libuv's `fs__create_junction`). It needs no privilege.
- `readlink` strips the `\??\` and `\\?\` prefixes.
- `unlink` removes a dangling directory link.
- `symlink` requests `SYMBOLIC_LINK_FLAG_ALLOW_UNPRIVILEGED_CREATE` (it works in Developer Mode).
- `symlink` reports `EEXIST` for an existing link path before the privilege check.
- `copyfile` reports a missing source before `COPYFILE_EXCL`.
- Reading a directory is `EISDIR: illegal operation on a directory, read`, not `ENOENT`.
- Paths of 248 characters or more get the `\\?\` prefix (`toNamespacedPath`).
- `statfs` of a file asks about its directory.

`tools/run_node_tests.sh`: `fs` tests run with the scratch root as the working
directory, which is what Node's runner does (`test-fs-realpath-native.js`
resolves `./test/parallel/<itself>`). Other modules are unchanged.

## Remaining failures (63)

Cause key:
- **E** is an engine bug (UrubuCode/zun).
- **L** is library or harness (UrubuCode/zun-node).
- **ENV** is this machine: an unprivileged Windows account without Developer Mode cannot create symlinks, and the test does not check `canCreateSymLink()`.
- **PERF** is a timeout under load (engine allocation and string costs, zun#93 and zun#12).

| Test | Kind | Cause | Issue |
|---|---|---|---|
| test-fs-access.js | E | no `at async` frames in `err.stack` | zun#190 |
| test-fs-promises.js | E | same (`/at async assert\.rejects/`) | zun#190 |
| test-fs-append-file-flush.js | L | callback-form flush: the file reads `'foofoo'` inside the test, but `'foo'` when run alone; not resolved | — |
| test-fs-chmod.js | E | `fs._openSync.apply(fs, arguments)` wrapper; the open sees a bad path | zun#1/#169 family |
| test-fs-chmod-mask.js | ENV | symlink EPERM | — |
| test-fs-cp-sync-dereference.js | ENV | symlink EPERM | — |
| test-fs-lchown-negative-one.js | ENV | symlink EPERM | — |
| test-fs-rm.js | ENV | symlink EPERM | — |
| test-fs-symlink-longpath.js | ENV | symlink EPERM | — |
| test-fs-utimes.js | ENV | symlink EPERM | — |
| test-fs-mkdir-recursive-eaccess.js | ENV | `icacls ... everyone` fails on a pt-BR Windows (the group has a localized name) | — |
| test-fs-existssync-memleak-longpath.js | E | `../common/gc` (no forced GC) | zun#184 |
| test-fs-write-reuse-callback.js | E | `gc` is not a function | zun#184 |
| test-fs-filehandle.js | L | `internalBinding('fs')` and `internal/fs/utils` are not served | zun-node#8 |
| test-fs-promises-readfile.js | L | patches `internalBinding('fs')` | zun-node#8 |
| test-fs-readdir-types.js | L | patches `binding.readdir` | zun-node#8 |
| test-fs-sync-fd-leak.js | L | patches `binding.fstat` / `writeFileUtf8` | zun-node#8 |
| test-fs-utils-get-dirents.js | L | `internal/fs/utils`, `internalBinding('constants')` | zun-node#8 |
| test-fs-promises-file-handle-aggregate-errors.js | L | `internal/fs/promises` | zun-node#8 |
| test-fs-promises-file-handle-close-errors.js | L | `internal/fs/promises` | zun-node#8 |
| test-fs-promises-file-handle-op-errors.js | L | `internal/fs/promises` | zun-node#8 |
| test-fs-readfilesync-enoent.js | L | `process.env` is case-sensitive on Windows (`windir`) | zun-node#8 |
| test-fs-syncwritestream.js | L | `child_process` rejects an fd number above 2 in `stdio` | zun-node#8 |
| test-fs-writesync-crash.js | L | `__FsUvError` declares `errno` instead of assigning it, so an `Object.prototype` setter is not hit | zun-node#8 |
| test-fs-mkdir.js | L | another `TypeError` validation order case remains after the sync-validation fix | — |
| test-fs-open.js | E | spread arguments are not lowered | zun#92 |
| test-fs-read-optional-params.js | E | same | zun#92 |
| test-fs-write-sync-optional-params.js | E | same | zun#92 |
| test-fs-stream-construct-compat-error-read.js | E | same | zun#92 |
| test-fs-stream-construct-compat-error-write.js | E | same | zun#92 |
| test-fs-stream-construct-compat-graceful-fs.js | E | same | zun#92 |
| test-fs-stream-construct-compat-old-node.js | E | same | zun#92 |
| test-fs-promises-write-optional-params.js | E | `fh.write(...params)` after `params[1] = ...` on a rest array: "write is not a function" (a minimal spread-through-`any` repro works, so the trigger is narrower) | zun#11/#92 family |
| test-fs-write-optional-params.js | E | same shape, callback form | zun#11/#92 family |
| test-fs-opendir.js | E | getter read off `Class.prototype` | zun#134 |
| test-fs-write-stream-autoclose-option.js | E | same | zun#134 |
| test-fs-read-empty-buffer.js | E | `Uint8Array` inspects as `<Buffer >` | zun#113 |
| test-fs-readv-promises.js | E | `let` destructuring from `await` reads `{ $value }` | zun#118 |
| test-fs-writev-promises.js | E | same | zun#118 |
| test-fs-read-stream.js | E | `new fs.createReadStream(...)`: `new` on a function value | zun#25 |
| test-fs-promises-watch-iterator.js | E | unannotated `async` class method is a compile error | zun#187 |
| test-fs-realpath-buffer-encoding.js | E | `for (x in o)` over an existing binding | zun#188 |
| test-fs-write-file-buffer.js | E | `let data = [...]; data = data.join()` | zun#189 |
| test-fs-stat-bigint.js | E | BigInt arithmetic through `any` | zun#105 |
| test-fs-stat.js | E | "type Any has no methods" (compile) | not reduced |
| test-fs-null-bytes.js | E | "call did not resolve to a method" at module level | not reduced |
| test-fs-readfile-error.js | L/PERF | child via `process.execPath` (`zun-node-run`) re-bundles the fixture: about 70 s per child under load | — |
| test-fs-realpath.js | L | Windows-specific realpath cases (`lstat '\this'`) | — |
| test-fs-realpath-on-substed-drive.js | L | `realpath` does not keep a `subst` drive letter (`B:\`) | — |
| test-fs-read-stream-file-handle.js | L | handle read stream still reads after the handle closes (EBADF surfaces) | — |
| test-fs-read-stream-inherit.js | L | `bytesRead`/position bookkeeping (`undefined !== 1`) | — |
| test-fs-watch-encoding.js | L | poller watcher: `unregisterWatcher` hook never called | — |
| test-fs-watch-enoent.js | L | `onchange` handle hook missing | — |
| test-fs-watch-ref-unref.js | L | watcher handle has no `unref` | — |
| test-fs-watchfile.js | L | ReferenceError `interval` in `watchers.ts` path | — |
| test-fs-watch-recursive-symlink.js | ENV/L | symlink plus recursive watch | — |
| test-fs-whatwg-url.js | L | Windows UNC / `file:` URL with host cases | — |
| test-fs-promises-writefile-typedarray.js | PERF | timeout | zun#93 |
| test-fs-readfile.js | PERF | timeout | zun#93 |
| test-fs-readdir-stack-overflow.js | PERF | timeout (deep recursion) | zun#96 |
| test-fs-write-buffer-large.js | PERF | timeout | zun#93 |
| test-fs-read-stream-pos.js | PERF | timeout | zun#93 |
| test-fs-read-stream-concurrent-reads.js | PERF | flaky timeout | zun#93 |

## Engine repros filed

- zun#187. An unannotated async class method is a compile error:
  `class R { async run() { await 1; return 2; } }` gives `async functions must declare a Promise return type`.
- zun#188. A `for...in` over an existing binding is rejected:
  `let k; for (k in o) ...` gives `OXC adapter supports declared for-in bindings only`.
- zun#189. An unannotated `let` cannot change type:
  `let d = ["a"]; d = d.join("\n");` gives `cannot assign String to Array`.
- zun#190. `Error.stack` has no async frames: an error rethrown across `await` lists only the innermost frame.
- zun#92 got a comment listing its 7 `fs` files.

## Library issue filed

- zun-node#8 covers several gaps:
  - `internalBinding('fs')`, `internal/fs/utils` and `internal/fs/promises` (8 files).
  - `process.env` is case-sensitive on Windows.
  - `stdio` fds above 2 are rejected.
  - The `errno` field is defined, not assigned.

## Ranked fix plan

1. Engine: zun#92 (spread lowering). 7 files, plus the 2 optional-params files.
2. Library: `fs.ts` performs its syscalls through a patchable `internalBinding('fs')`-shaped object, and the harness serves `internal/fs/{utils,promises}` (zun-node#8). 8 files.
3. Environment: run the corpus with Developer Mode or elevated. This is 6 to 7 symlink files, and the `ALLOW_UNPRIVILEGED_CREATE` flag is already in place. Alternatively, a real `common.canCreateSymLink()` probe would make those tests skip as on Node CI.
4. Library: the watcher hooks (`unregisterWatcher`, `onchange`, `unref`, the `interval` ReferenceError). 4 files in `src/fs/watchers.ts`.
5. Engine: zun#118 and zun#134 (2 files each), then zun#187/#188/#189 (1 each).
6. Performance (zun#93): 5 to 6 timeouts.

## Regression check

The 73 previously passing files closest to the changed code were re-run at the
final commit. All 73 still pass: no regressions.
