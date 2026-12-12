#!/usr/bin/env bash
# Download Node.js v25 tests for a module and validate them against Zun.
#
# The Node.js test suite is the compatibility oracle for zun-node (see
# ../PLAN.md). This runner never vendors the tests: it downloads each from the
# nodejs/node repository at a pinned tag, runs it through the built `zun`
# binary, tallies pass/fail, and renders a progress bar + percentage into the
# README and a results file.
#
# zun-node has two kinds of module, and this runner handles both:
#
#   * extension modules (`fs`) are a Rust `zun_abi` cdylib, because they need
#     syscalls. The downloaded test is run as `zun run --ext <lib> <test.js>`,
#     so `--ext` is required for them.
#   * Zun-TypeScript modules (`path`) are pure computation written in the
#     language the platform compiles (`src/path/path.ts`). The engine has no
#     CommonJS `require` (https://github.com/UrubuCode/zun/issues/4), so each
#     downloaded test is first passed through `tools/bundle_node_test.sh`, which
#     inlines the process/assert/path/common shims and rewrites the test's
#     `require` lines; the bundle then runs as `zun run <bundle.ts>`, with no
#     `--ext`.
#   * Zun-TypeScript-over-natives modules (`os`) are **both**: the Node-shaped
#     API is TypeScript (`src/os/os.ts`) but the facts under it are syscalls in
#     the cdylib, which the TypeScript reaches with
#     `import * as native from "node:os"`. Their tests are bundled like a
#     `zun-ts` module and then run as `zun run --ext <lib> <bundle.ts>`, so
#     `--ext` is required for them too. This is the kind `fs` will become once
#     its Node-API shaping is written in TypeScript over the existing natives.
#
# Tests are downloaded into `$WORK/test/parallel/<name>` because several of them
# assert their own location through `__dirname`.
#
# A test "passes" when the `zun run` invocation exits 0. For each failing test
# the results file records the first line of stderr, so a reader can see why
# without re-running anything.
#
# Usage:
#   tools/run_node_tests.sh --zun <path> [--ext <lib>] [--tag v25.0.0]
#       [--module fs|path|events|buffer|string_decoder|stream|readline] [--limit N] [--timeout 20]
#
# Selecting tests (tools/select_tests.sh drives these over several modules):
#   --filter REGEX     only the files whose name matches the extended regex
#   --failed           only the files the committed RESULTS.md records as failing
#   --shard I/N        the I-th of N interleaved slices of what is left
#   --list             print the selected names and stop
#   --node-src DIR     read tests and fixtures from a nodejs/node checkout at the
#                      same tag instead of downloading them one by one
#   --tsv FILE         append `module<TAB>name<TAB>pass|fail<TAB>row` lines to FILE
#   --from-tsv FILE    run nothing: render the report from such lines (of every
#                      shard, concatenated)
# RESULTS.md and the README block describe a whole corpus, so they are written
# only by a run that selected all of it.
set -u

ZUN=""; EXT=""; TAG="v25.0.0"; MODULE="fs"; LIMIT=0; TIMEOUT=20
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
JOBS="${JOBS:-}"
FILTER=""; FAILED=0; SHARD=""; LIST_ONLY=0; NODE_SRC="${ZUN_NODE_SRC:-}"; TSV=""; FROM_TSV=""
while [ $# -gt 0 ]; do
  case "$1" in
    --zun) ZUN="$2"; shift 2;;
    --ext) EXT="$2"; shift 2;;
    --tag) TAG="$2"; shift 2;;
    --module) MODULE="$2"; shift 2;;
    --limit) LIMIT="$2"; shift 2;;
    --timeout) TIMEOUT="$2"; shift 2;;
    --jobs) JOBS="$2"; shift 2;;
    --filter) FILTER="$2"; shift 2;;
    --failed) FAILED=1; shift;;
    --shard) SHARD="$2"; shift 2;;
    --list) LIST_ONLY=1; shift;;
    --node-src) NODE_SRC="$2"; shift 2;;
    --tsv) TSV="$2"; shift 2;;
    --from-tsv) FROM_TSV="$2"; shift 2;;
    *) echo "unknown argument: $1" >&2; exit 2;;
  esac
done
if [ -z "$JOBS" ]; then
  cores="$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)"
  JOBS=$(( cores / 2 )); [ "$JOBS" -ge 1 ] || JOBS=1
fi

# How this module is implemented, and the Node file-name prefix(es) that select
# its tests. A corpus is not always one prefix: `path`'s includes `test-path.js`
# itself, which does not match `test-path-`, and `events`' is split between
# `test-event-emitter-*` (the EventEmitter surface) and `test-events-*` (the
# module statics). PATTERNS is therefore a space-separated list, and PATTERN is
# the human-readable form used in the README block and the results header.
case "$MODULE" in
  # `path` is pure Zun TypeScript, but `test-path-resolve.js` re-executes itself
  # through `child_process.spawnSync`, whose syscalls live in the extension.
  path)   KIND="zun-ts+ext";     PATTERNS="test-path";                        PATTERN="test-path";;
  # `util` is pure Zun TypeScript, but its kind is `zun-ts+ext` for the same
  # reason `readline`'s is: the harness modules several files require
  # (`internal/test/binding`, `child_process`, `fs`) are syscalls, and without
  # `--ext` those bundles die on an undefined native rather than on their real
  # blocker. Nothing in src/util imports a native.
  util)   KIND="zun-ts+ext"; PATTERNS="test-util";                        PATTERN="test-util";;
  assert) KIND="zun-ts+ext";     PATTERNS="test-assert";                      PATTERN="test-assert";;
  events) KIND="zun-ts";     PATTERNS="test-event-emitter- test-events-"; PATTERN="test-event-emitter-*|test-events-";;
  os)     KIND="zun-ts+ext"; PATTERNS="test-os";                          PATTERN="test-os";;
  # `buffer` is pure Zun TypeScript, but several files in the corpus require a
  # module that is syscalls (`child_process`, `dns`, `fs`), so the kind is
  # `zun-ts+ext` for the same reason `util`'s is.
  buffer) KIND="zun-ts+ext"; PATTERNS="test-buffer";                      PATTERN="test-buffer";;
  string_decoder)
          KIND="zun-ts";     PATTERNS="test-string-decoder";              PATTERN="test-string-decoder";;
  querystring) KIND="zun-ts"; PATTERNS="test-querystring";                PATTERN="test-querystring";;
  punycode)    KIND="zun-ts"; PATTERNS="test-punycode";                   PATTERN="test-punycode";;
  # `url`'s corpus is two prefixes. `test-url*` also selects `test-urlpattern*`:
  # `URLPattern` is a `node:url` export in Node 25, so those files are part of
  # this module's bar rather than a different one's. `test-whatwg-url-*` is the
  # WHATWG `URL`/`URLSearchParams` surface, which `node:url` exports and
  # `src/url/whatwg.ts` implements -- so those 27 files are this module's bar
  # too, not the prelude's.
  # `url` is pure Zun TypeScript, but `test-url-parse-invalid-input.js` spawns a
  # child and `test-whatwg-url-canparse.js` loads `internal/test/binding`
  # (whose bundle pulls `dns`), both syscalls of the extension.
  url)         KIND="zun-ts+ext"; PATTERNS="test-url test-whatwg-url-";
               PATTERN="test-url*|test-whatwg-url-";;
  # `stream`'s corpus is five prefixes, and naming each one is the point:
  # `test-stream-` is the bulk, `test-stream2-` and `test-stream3-` are the two
  # historical rewrites Node still ships under their old names, `test-streams-`
  # is the one file about the module surface itself, and `test-readable-` covers
  # `Readable.from` and the async iterator -- that last one shares no prefix
  # with the others at all.
  stream)      KIND="zun-ts+ext"; PATTERNS="test-stream- test-stream2- test-stream3- test-streams- test-readable-";
               PATTERN="test-stream-*|test-stream2-*|test-stream3-*|test-streams-*|test-readable-";;
  fs)     KIND="zun-ts+ext"; PATTERNS="test-fs-";                         PATTERN="test-fs-";;
  # `timers`' corpus is `test-timers*`, which includes `test-timers.js` itself.
  # The module is pure Zun TypeScript: the VM already owns the event loop, so
  # there is nothing for a native extension to do (see src/timers/timers.ts).
  # The kind is nevertheless `zun-ts+ext`: two files build a `net` socket.
  timers) KIND="zun-ts+ext"; PATTERNS="test-timers";                      PATTERN="test-timers";;
  # `child_process` is TS over natives: `std::process::Command` in
  # src/child_process/*.rs, Node's shape in src/child_process/child_process.ts.
  child_process)
          KIND="zun-ts+ext"; PATTERNS="test-child-process";               PATTERN="test-child-process";;
  # `diagnostics_channel` and `console` are both pure Zun TypeScript: a channel
  # is a map and a list, and a console is formatting plus a `write` call, so
  # neither has a syscall of its own to put behind the ABI.
  #
  # The `diagnostics_channel` kind is nevertheless `zun-ts+ext`, as `domain`'s
  # is: the built-in-channel tests (`-net`, `-http`, `-udp`, `-process`,
  # `-worker-threads`) require modules that *are* syscalls, and without `--ext`
  # they die on "needs the zun-node native extension" instead of on what they
  # actually check about the channels.
  diagnostics_channel)
          KIND="zun-ts+ext";     PATTERNS="test-diagnostics-channel";         PATTERN="test-diagnostics-channel";;
  console) KIND="zun-ts";    PATTERNS="test-console";                     PATTERN="test-console";;
  # `domain` is pure Zun TypeScript: it is bookkeeping over `events`,
  # `process.nextTick` and `timers`, and the one capability Node's version
  # needs beyond them -- the async_hooks tier that re-enters a domain inside a
  # scheduled callback -- is reproduced by hook slots in those modules rather
  # than by a syscall. Nothing in src/domain imports a native.
  #
  # The kind is nevertheless `zun-ts+ext`, for the same reason `readline`'s is:
  # four files in the corpus require a module that *is* syscalls
  # (`test-domain-implicit-fs`, `-implicit-binding` and `-fs-enoent-stream`
  # require `fs`, `-crypto` requires `crypto`), and without `--ext` those
  # bundles fail to compile rather than failing on their real blocker. See
  # src/domain/domain.ts.
  domain) KIND="zun-ts+ext"; PATTERNS="test-domain-";                      PATTERN="test-domain-";;
  # `readline`'s corpus is `test-readline*`, which also selects the
  # `test-readline-promises-*` files: `readline/promises` is the same module's
  # second surface (src/readline/promises.ts), so those files are part of this
  # module's bar rather than a different one's.
  #
  # The module itself is pure Zun TypeScript -- the line editor is string
  # arithmetic over `stream`, `events` and `string_decoder`, and the one thing a
  # terminal would add, `setRawMode`, belongs to the input stream rather than to
  # readline. The kind is nevertheless `zun-ts+ext`, because three files in the
  # corpus read their input from a *file*
  # (`test-readline-async-iterators{,-destroy}.js` and
  # `test-readline-input-onerror.js` all build a `fs.createReadStream`), and
  # `fs` is syscalls. Nothing in src/readline imports a native.
  readline)
          KIND="zun-ts+ext"; PATTERNS="test-readline";                    PATTERN="test-readline";;
  # `process` is TS over natives too, and the one module every other bundle
  # stands on: src/process/process.ts is inlined everywhere, its natives live in
  # src/process/*.rs, and src/process/native.ts -- the only file that imports
  # them -- is inlined by the bundler just for the bundles that get `--ext`.
  process) KIND="zun-ts+ext"; PATTERNS="test-process-";                   PATTERN="test-process-";;
  # `perf_hooks`' corpus is two prefixes that share no stem: `test-perf-hooks-`
  # (the module surface) and `test-performance*` (the timeline, which also
  # covers `test-performanceobserver*`). The module is pure Zun TypeScript: its
  # one capability is a clock, and `src/process/process.ts` already answers it
  # in both of its forms. The kind is nevertheless `zun-ts+ext`, as `util`'s
  # is: three files build a `Worker` or `spawnSync(process.execPath)`, which
  # are child Zun processes and need the extension, and `--ext` also sharpens
  # `performance.now()` to the platform monotonic clock.
  perf_hooks)
          KIND="zun-ts+ext"; PATTERNS="test-perf-hooks- test-performance";
          PATTERN="test-perf-hooks-*|test-performance";;
  # `zlib` is TS over natives: the nine `Transform` classes and the whole
  # convenience surface are src/zlib/zlib.ts, and the compression engines
  # (zlib-rs and the Rust Brotli port) are src/zlib/*.rs. Its corpus is
  # `test-zlib*`, which includes `test-zlib.js` itself.
  zlib)   KIND="zun-ts+ext"; PATTERNS="test-zlib";                         PATTERN="test-zlib";;
  # `v8` is pure Zun TypeScript: V8's value-serialization wire format is byte
  # arithmetic over the engine's `Buffer` and a `DataView`, and every reading
  # `node:v8` gives about a heap belongs to a V8 isolate that does not exist
  # here -- so there is no syscall for a native to make. See the resolution
  # table in src/v8/v8.ts.
  # Its kind is `zun-ts+ext` all the same: the coverage tests read their
  # output through `fs`, which is syscalls.
  v8)     KIND="zun-ts+ext";   PATTERNS="test-v8-";                          PATTERN="test-v8-";;
  # `vm` is Zun TypeScript over the engine's own run-time compile path: the
  # checker lowers `new Function(...)` to the `functionConstruct` intrinsic and
  # the driver's `EvalHost` answers it with the project's compiler, so no
  # syscall is involved. The corpus is `test-vm-*`; its kind is `zun-ts+ext`
  # because several files spawn a child.
  vm)     KIND="zun-ts+ext";    PATTERNS="test-vm-";                          PATTERN="test-vm-";;
  # `tty`'s corpus is two prefixes: `test-tty-` (the module) and `test-ttywrap`
  # (the libuv handle under it, which Node's tests reach through
  # `internalBinding('tty_wrap')`). The module is pure Zun TypeScript -- the
  # colour-depth table is `process.env` arithmetic and the two terminal streams
  # are `Duplex`es -- over the one predicate src/process/process.ts already
  # answers, `isatty(fd)`.
  tty)    KIND="zun-ts+ext";        PATTERNS="test-tty- test-ttywrap";
          PATTERN="test-tty-*|test-ttywrap";;
  # `dns` is TS over natives: src/dns/*.rs holds the system resolver
  # (`getaddrinfo`/`getnameinfo`), the machine's resolver configuration and a
  # small DNS client for the `resolve*` family, while src/dns/dns.ts holds the
  # module Node exposes -- `isIP`, the two `Resolver` classes, the validation,
  # `DNSException` and the record shapes. Its corpus is `test-dns*`, which
  # includes `test-dns.js` itself.
  dns)    KIND="zun-ts+ext"; PATTERNS="test-dns";                          PATTERN="test-dns";;
  # `module` is the one corpus whose subject is `require` itself, and the
  # bundler has a mode for it: ZUN_NODE_REQUIRE (exported below) leaves a Node
  # builtin specifier for the run-time `require` to resolve and renames the
  # body's `require` to `__zunRequire`, the `require` of the bundled file's own
  # module record. See the ZUN_NODE_REQUIRE block in tools/bundle_node_test.sh.
  #
  # Its corpus is two prefixes: `test-module-` (the module surface) and
  # `test-require-` (the same module system exercised through `require`), which
  # is the split Node's own test names make. The kind is `zun-ts+ext` because
  # the resolver is file-system work -- `Module._stat`, `realpath`, reading a
  # package.json -- and `src/fs/fs.ts` is syscalls.
  module) KIND="zun-ts+ext"; PATTERNS="test-module- test-require-";
          PATTERN="test-module-*|test-require-";;
  # `crypto` is TS over natives: the `Hash`/`Hmac`/`Cipheriv`/`Decipheriv`
  # classes and the whole convenience surface are src/crypto/crypto.ts, and the
  # primitives (the RustCrypto hashes, AES, GHASH, Poly1305, scrypt and the OS
  # CSPRNG) are src/crypto/*.rs. Its corpus is `test-crypto*`, which includes
  # `test-crypto.js` itself.
  crypto) KIND="zun-ts+ext"; PATTERNS="test-crypto";                       PATTERN="test-crypto";;
  # `net` is TS over natives, and the first module here whose natives are not
  # its own. `src/io/*.rs` is the shared asynchronous-I/O readiness loop -- a
  # handle table of non-blocking sockets plus one `ioPoll` that blocks for at
  # most a requested timeout -- published under `node:io` rather than
  # `node:net`, because `dgram`, `child_process`' pipes, `fs`' streams and
  # `http` are meant to register with that same loop instead of starting a
  # second one. `src/io/io.ts` is its scheduling half (ref/unref, the pump, the
  # dispatch) and `src/net/net.ts` is the module Node exposes: `Socket` as a
  # `stream.Duplex`, `Server`, `isIP*`, `BlockList` and `SocketAddress`.
  net)    KIND="zun-ts+ext"; PATTERNS="test-net-";                         PATTERN="test-net-";;
  # `http` is Zun TypeScript over `net` (and so over the shared I/O loop): the
  # HTTP/1.1 parser, `Server`, `ClientRequest`, `Agent` and the message classes
  # are src/http/http.ts, with no natives of its own. The kind is `zun-ts+ext`
  # because the sockets underneath are the I/O loop's. The corpus is
  # `test-http-*`, which does not select `test-http2-*` or `test-https-*`.
  http)   KIND="zun-ts+ext"; PATTERNS="test-http-";                        PATTERN="test-http-";;
  # `tls` is Zun TypeScript over `net` and the rustls engine in src/tls/mod.rs
  # (a memory-BIO session per socket); `https` is `http` over `tls`, with no
  # natives of its own. Both corpora read Node's key fixtures, listed in
  # test/<module>/NODE_FIXTURES.txt.
  tls)    KIND="zun-ts+ext"; PATTERNS="test-tls-";                         PATTERN="test-tls-";;
  https)  KIND="zun-ts+ext"; PATTERNS="test-https-";                       PATTERN="test-https-";;
  # `http2` is Zun TypeScript over `net` and `tls`, framing and HPACK included
  # (src/http2), with no natives of its own.
  http2)  KIND="zun-ts+ext"; PATTERNS="test-http2-";                       PATTERN="test-http2-";;
  # `dgram` is the second consumer of the shared I/O loop (`src/io/`), which
  # grew the datagram verbs in `src/io/udp.rs`; `src/dgram/dgram.ts` is the
  # module Node exposes: `Socket` as an `EventEmitter` over a UDP handle.
  dgram)  KIND="zun-ts+ext"; PATTERNS="test-dgram-";                       PATTERN="test-dgram-";;
  # `node:test` (src/test). `+ext` because a third of the files spawn a child
  # `node --test <fixture>` through child_process, and the rest read fs.
  test_runner)
          KIND="zun-ts+ext"; PATTERNS="test-runner-";                      PATTERN="test-runner-";;

  # `worker_threads`' corpus is four prefixes: `test-worker-` (the bulk, which
  # also selects `test-worker.js` itself), plus `test-messagechannel`,
  # `test-messageport` and `test-broadcastchannel` -- the three files Node
  # names after the web classes rather than after the module.
  #
  # The module is pure Zun TypeScript: a channel is two queues and a dispatch
  # rule, and the one capability it needs beyond computation -- a later loop
  # turn to deliver on -- is the VM's macrotask tier, which
  # src/timers/timers.ts already publishes. Nothing in src/worker_threads
  # imports a native.
  #
  # The kind is nevertheless `zun-ts+ext`, for the same reason `readline`'s and
  # `domain`'s are: several files in the corpus require a module that *is*
  # syscalls (`fs` in the four `-transfer-fake-js-transferable`/`-filehandle`/
  # `-track-unmanaged-fds` files, `crypto` in `-crypto-sign-transfer-result`,
  # `child_process` in `-init-failure`, `-on-process-exit` and `-process-env`),
  # and without `--ext` those bundles fail to compile rather than failing on
  # their real blocker.
  worker_threads)
          KIND="zun-ts+ext"; PATTERNS="test-worker test-messagechannel test-messageport test-broadcastchannel";
          PATTERN="test-worker*|test-messagechannel*|test-messageport*|test-broadcastchannel";;
  # Four corpora that belong to no module of Node's library: the files are
  # named after a feature, so `NODE_TESTS.txt` is the selection. `web` is what
  # browsers share (events, streams, blobs, URLs), `core` the runtime itself
  # (promises, microtasks, standard streams, errors, globals).
  async_hooks) KIND="zun-ts+ext"; PATTERNS="test-a";                      PATTERN="async hooks";;
  webcrypto)   KIND="zun-ts+ext"; PATTERNS="test-webcrypto";              PATTERN="test-webcrypto-";;
  web)         KIND="zun-ts+ext"; PATTERNS="test-";                       PATTERN="web platform";;
  core)        KIND="zun-ts+ext"; PATTERNS="test-";                       PATTERN="runtime";;
  *)      KIND="extension";  PATTERNS="test-$MODULE-";                    PATTERN="test-$MODULE-";;
esac

# A re-executed child is bundled first (about five seconds), so the
# `child_process` corpus gets a longer default budget than the 20 s of the rest.
if [ "$MODULE" = child_process ] && [ "$TIMEOUT" = 20 ]; then TIMEOUT=60; fi
# `test-path-resolve.js` re-executes a fixture on Windows the same way.
if [ "$MODULE" = path ] && [ "$TIMEOUT" = 20 ]; then TIMEOUT=60; fi
# A worker is a child Zun process that may bundle its own script first (see
# "The Worker process" in src/worker_threads/worker_threads.ts).
if [ "$MODULE" = worker_threads ] && [ "$TIMEOUT" = 20 ]; then TIMEOUT=240; fi
# Three `perf_hooks` files start a `Worker` or `spawnSync(process.execPath)`,
# a child that is bundled on demand the same way.
if [ "$MODULE" = perf_hooks ] && [ "$TIMEOUT" = 20 ]; then TIMEOUT=120; fi
# `node:test` files spawn `node --test` children, each bundled on demand.
if [ "$MODULE" = test_runner ] && [ "$TIMEOUT" = 20 ]; then TIMEOUT=300; fi
if [ "$LIST_ONLY" = 1 ] || [ -n "$FROM_TSV" ]; then ZUN="${ZUN:-none}"; EXT="${EXT:-none}"; fi
[ -n "$ZUN" ] || { echo "usage: --zun <path> [--ext <lib>] [--module fs|path|events|os|buffer|string_decoder]" >&2; exit 2; }
case "$KIND" in
  extension)
    if [ -z "$EXT" ]; then
      echo "module '$MODULE' is a zun_abi extension: --ext <lib> is required" >&2
      exit 2
    fi;;
  zun-ts+ext)
    if [ -z "$EXT" ]; then
      echo "module '$MODULE' is Zun TypeScript over a native extension: --ext <lib> is required" >&2
      exit 2
    fi;;
esac

# The bundler inlines `src/process/native.ts` -- the one file that imports the
# `node:process` extension -- only for a bundle that will actually be run with
# one. Every bundle inlines `src/process/process.ts`, and the `zun-ts` kinds run
# without `--ext`, so the gate cannot live in the module table; see
# EXT_FILES in tools/bundle_node_test.sh.
# Only for a kind that actually runs with `--ext`: a `zun-ts` module given an
# `--ext` (convenient when looping over every module) must still bundle and run
# without the extension.
if [ -n "$EXT" ] && [ "$KIND" != "zun-ts" ]; then
  export ZUN_NODE_EXT="$EXT"
  # `process.execPath` re-execution (src/bin/zun-node-run.rs): Node's tests run
  # themselves, or `-e`/`-p` text, through `process.execPath`. The launcher built
  # next to the extension turns that into "bundle it, then `zun run` it". It is
  # configured through these variables, which child processes inherit; without
  # the launcher binary `process.execPath` stays the `zun` binary.
  for shim in "$(dirname "$EXT")/zun-node-run.exe" "$(dirname "$EXT")/zun-node-run"; do
    if [ -f "$shim" ]; then
      export ZUN_NODE_SHIM="$shim"
      export ZUN_NODE_ZUN="$ZUN"
      export ZUN_NODE_BUNDLER="$ROOT/tools/bundle_node_test.sh"
      export ZUN_NODE_BASH="$(command -v bash)"
      break
    fi
  done
fi

# The `module` corpus needs the bundler's require mode; see the case entry
# above and the ZUN_NODE_REQUIRE block in tools/bundle_node_test.sh.
if [ "$MODULE" = module ]; then
  export ZUN_NODE_REQUIRE=1
fi

LIST="$ROOT/test/$MODULE/NODE_TESTS.txt"
# Some corpora open files from Node's `test/fixtures/` rather than only
# computing over their paths (`fs` does; `path` needs one, for its re-executed child). Those files are no
# more vendored than the tests are: the module lists the ones it needs in
# `test/<module>/NODE_FIXTURES.txt`, as repository-relative paths, and they are
# downloaded next to the test file so that the harness's
# `path.join(__dirname, "..", "fixtures")` -- which is exactly what Node's own
# test/common/fixtures.js computes -- finds them.
FIXTURES="$ROOT/test/$MODULE/NODE_FIXTURES.txt"
RESULTS="$ROOT/test/$MODULE/RESULTS.md"
README="$ROOT/README.md"
BUNDLER="$ROOT/tools/bundle_node_test.sh"
RAW="https://raw.githubusercontent.com/nodejs/node/$TAG/test/parallel"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/test/parallel" "$WORK/bundles" "$WORK/test/fixtures"

# One file of the Node checkout, by repository-relative path. A non-ASCII path
# (`copy/utf/新建文件夹/`) is percent-encoded in the URL, and the body is written
# by the shell: a native Windows curl cannot open a UTF-8 `-o` path.
fetch_node_file() {
  if [ -n "$NODE_SRC" ]; then
    cat "$NODE_SRC/$1" > "$2" 2>/dev/null
  else
    curl -fsSL --max-time "$TIMEOUT" \
      "https://raw.githubusercontent.com/nodejs/node/$TAG/$(printf '%s' "$1" | LC_ALL=C perl -pe 's/([\x80-\xff])/sprintf("%%%02X", ord($1))/ge')" > "$2" 2>/dev/null
  fi
}

if [ -f "$FIXTURES" ] && [ "$LIST_ONLY" = 0 ] && [ -z "$FROM_TSV" ]; then
  while IFS= read -r fixture; do
    fixture="$(printf '%s' "$fixture" | tr -d '[:space:]')"
    [ -n "$fixture" ] || continue
    case "$fixture" in \#*) continue;; esac
    mkdir -p "$(dirname "$WORK/$fixture")"
    # Fetched concurrently: `crypto` lists over a hundred key files.
    ( fetch_node_file "$fixture" "$WORK/$fixture" \
        || echo "warning: could not download fixture $fixture" >&2 ) &
  done < "$FIXTURES"
  wait
fi
# The engine reports the native form of the path it was given, so the scratch
# directory is stripped from failure notes in both spellings.
WORK_NATIVE="$WORK"
if command -v cygpath >/dev/null 2>&1; then WORK_NATIVE="$(cygpath -m "$WORK")"; fi

# `timeout` guards a hung test where available (Linux CI, git-bash); otherwise
# run directly.
#
# Node's own runner starts every test with the checkout root as the working
# directory, and some `fs` tests depend on it (`test-fs-realpath-native.js`
# resolves `./test/parallel/<itself>`). For `fs` the scratch tree plays that
# root, so the test runs from `$WORK`; the binaries are made absolute first.
RUN_CWD="$PWD"
if [ "$MODULE" = fs ]; then
  RUN_CWD="$WORK"
  case "$ZUN" in /*|[A-Za-z]:*) ;; *) ZUN="$PWD/$ZUN";; esac
  case "$EXT" in /*|[A-Za-z]:*|"") ;; *) EXT="$PWD/$EXT";; esac
fi
runner() {
  if command -v timeout >/dev/null 2>&1; then
    (cd "$RUN_CWD" && timeout "$TIMEOUT" "$@")
  else
    (cd "$RUN_CWD" && "$@")
  fi
}

# Reduce one stderr blob to a single short, table-safe markdown cell: the scratch
# directory and the compiler's diagnostic wrapper carry no information, so they
# are dropped before truncating. The machine's host and user names are redacted,
# because tests such as test-os.js print them and RESULTS.md is published.
HOST_NAME="$(hostname 2>/dev/null || true)"
USER_NAME="${USER:-${USERNAME:-}}"
note_of() {
  printf '%s\n' "$1" \
    | tr -d '\r' \
    | grep -m1 . \
    | sed -e "s|$WORK_NATIVE/||g" -e "s|$WORK/||g" -e "s|$ROOT/||g" \
          -e 's/0x[0-9a-fA-F]\{6,\}/0x…/g' \
          ${HOST_NAME:+-e "s|$HOST_NAME|<hostname>|g"} \
          ${USER_NAME:+-e "s|$USER_NAME|<user>|g"} \
          -e 's/OxcDiagnostic *{ *inner: *OxcDiagnosticInner *{ *message: /parse error: /' \
          -e 's/|/\\|/g' -e 's/`/'"'"'/g' \
    | cut -c1-110
}

NAMES=()
while IFS= read -r line; do
  line="$(printf '%s' "$line" | tr -d '[:space:]')"
  [ -n "$line" ] || continue
  for prefix in $PATTERNS; do
    case "$line" in *"$prefix"*) NAMES+=("$line"); break;; esac
  done
done < "$LIST"
FULL_TOTAL=${#NAMES[@]}
if [ "$LIMIT" -gt 0 ] && [ "${#NAMES[@]}" -gt "$LIMIT" ]; then
  NAMES=("${NAMES[@]:0:$LIMIT}")
fi
if [ -n "$FILTER" ] || [ "$FAILED" = 1 ]; then
  picked=()
  for name in ${NAMES[@]+"${NAMES[@]}"}; do
    if [ -n "$FILTER" ] && ! [[ "$name" =~ $FILTER ]]; then continue; fi
    if [ "$FAILED" = 1 ] && grep -qF "| \`$name\` | ✅" "$RESULTS" 2>/dev/null; then continue; fi
    picked+=("$name")
  done
  NAMES=(${picked[@]+"${picked[@]}"})
fi
if [ -n "$SHARD" ]; then
  [[ "$SHARD" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] && [ "${BASH_REMATCH[1]}" -le "${BASH_REMATCH[2]}" ] \
    || { echo "bad --shard '$SHARD': expected I/N with 1 <= I <= N" >&2; exit 2; }
  part="${BASH_REMATCH[1]}"; parts="${BASH_REMATCH[2]}"; picked=(); k=0
  for name in ${NAMES[@]+"${NAMES[@]}"}; do
    [ $(( k % parts )) -eq $(( part - 1 )) ] && picked+=("$name")
    k=$((k + 1))
  done
  NAMES=(${picked[@]+"${picked[@]}"})
fi
TOTAL=${#NAMES[@]}
if [ "$LIST_ONLY" = 1 ]; then
  [ "$TOTAL" -eq 0 ] || printf '%s\n' "${NAMES[@]}"
  exit 0
fi
if [ "$TOTAL" -eq 0 ] && [ "$FULL_TOTAL" -gt 0 ]; then
  echo "$MODULE: nothing selected"; exit 0
fi
[ "$TOTAL" -gt 0 ] || { echo "no tests matching $PATTERN in $LIST" >&2; exit 2; }

# Each test runs in its own job and writes one result file; the rows are joined
# in corpus order afterwards, so RESULTS.md is identical to a serial run. JOBS
# defaults to half the cores (each run is single-threaded, and the timeout must
# not fire just because the machine is oversubscribed); --jobs 1 is serial.
mkdir -p "$WORK/rows"
run_one() {
  local i="$1" name="$2" src bundle bundle_err err code low short
  src="$WORK/test/parallel/$name"
  if ! fetch_node_file "test/parallel/$name" "$src"; then
    printf 'fail\t| `%s` | ⚠️ download failed | %s |\n' "$name" "$RAW/$name" > "$WORK/rows/$i"
    echo "[$i/$TOTAL] $name: download failed" >&2
    return
  fi
  # A test that runs a sibling under different defaults
  # (`require('./test-tls-client-reject.js')` after setting TLS 1.2) needs that
  # sibling next to it; the bundler splices it in.
  local sibling
  for sibling in $(grep -o "require('\./test-[A-Za-z0-9._-]*\.js')" "$src" | sed "s|require('\./||; s|')||"); do
    [ -f "$WORK/test/parallel/$sibling" ] && continue
    fetch_node_file "test/parallel/$sibling" "$WORK/test/parallel/$sibling.part" \
      && mv -f "$WORK/test/parallel/$sibling.part" "$WORK/test/parallel/$sibling"
  done

  # A `// Flags:` line is Node's per-test command line. The `zun` CLI takes no
  # Node options, so the few this library honours from `NODE_OPTIONS` are
  # forwarded that way (each job is its own subshell, so the export stays in
  # this test). `--dns-result-order` seeds `dns`' default order;
  # `--test-udp-no-try-send` makes `dgram` queue every send;
  # `--title=<name>` is read by `process.title`; `--insecure-http-parser` makes
  # `http`'s parser lenient by default; `--pending-deprecation` arms
  # `module.parent`'s DEP0144;
  # `--[no-]network-family-autoselection[-attempt-timeout=N]` seed `net`'s
  # happy-eyeballs defaults.
  local forwarded
  forwarded="$(grep -m1 '^// Flags:' "$src" | grep -o -- '--dns-result-order=[a-z0-9]*\|--test-udp-no-try-send\|--title=[^ ]*\|--pending-deprecation\|--insecure-http-parser\|--unhandled-rejections=[a-z-]*\|--network-family-autoselection-attempt-timeout=[0-9]*\|--no-network-family-autoselection' | tr '\n' ' ')"
  if [ -n "$forwarded" ]; then export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }$forwarded"; fi

  case "$KIND" in
    zun-ts|zun-ts+ext)
      bundle="$WORK/bundles/${name%.*}.ts"
      if ! bundle_err="$(bash "$BUNDLER" "$src" "$bundle" 2>&1 >/dev/null)"; then
        printf 'fail\t| `%s` | ❌ bundle failed | %s |\n' "$name" "$(note_of "$bundle_err")" > "$WORK/rows/$i"
        echo "[$i/$TOTAL] $name: bundle failed" >&2
        return
      fi
      # A `zun-ts+ext` module is TypeScript whose own facts are syscalls in the
      # extension, so its bundle needs the bundler *and* --ext.
      if [ "$KIND" = "zun-ts+ext" ] && [ "$MODULE" = worker_threads ]; then
        # Node runs its tests from the repository root, and
        # `test-worker-unsupported-path.js` builds a relative path from the
        # working directory that must not start with `../`.
        err="$(cd "$WORK" && runner "$ZUN" run --ext "$EXT" "$bundle" 2>&1 >/dev/null)"; code=$?
      elif [ "$KIND" = "zun-ts+ext" ]; then
        err="$(runner "$ZUN" run --ext "$EXT" "$bundle" 2>&1 >/dev/null)"; code=$?
      else
        err="$(runner "$ZUN" run "$bundle" 2>&1 >/dev/null)"; code=$?
      fi;;
    *)
      err="$(runner "$ZUN" run --ext "$EXT" "$src" 2>&1 >/dev/null)"; code=$?;;
  esac

  if [ "$code" -eq 0 ]; then
    short="pass"
    printf 'pass\t| `%s` | ✅ pass | |\n' "$name" > "$WORK/rows/$i"
  else
    low="$(printf '%s' "$err" | tr '[:upper:]' '[:lower:]')"
    case "$low" in
      *panic*) short="engine panic";;
      *assertionerror*|*"assertion failed"*) short="assertion";;
      *syn*|*expected*) short="parse";;
      *require*|*import*|*"not found"*|*external*) short="unsupported import/require";;
      *sem*) short="type error";;
      *) short="runtime";;
    esac
    [ "$code" -eq 124 ] && short="timeout"
    printf 'fail\t| `%s` | ❌ %s | %s |\n' "$name" "$short" "$(note_of "$err")" > "$WORK/rows/$i"
  fi
  echo "[$i/$TOTAL] $name: $short" >&2
}

i=0
for name in "${NAMES[@]}"; do
  i=$((i + 1))
  if [ -n "$FROM_TSV" ]; then
    awk -F'\t' -v m="$MODULE" -v t="$name" '$1 == m && $2 == t { print $3 "\t" $4; exit }' "$FROM_TSV" > "$WORK/rows/$i"
    [ -s "$WORK/rows/$i" ] || { echo "$MODULE: $FROM_TSV has no result for $name" >&2; exit 1; }
    continue
  fi
  while [ "$(jobs -rp | wc -l)" -ge "$JOBS" ]; do wait -n 2>/dev/null || true; done
  run_one "$i" "$name" &
done
wait

PASS=0
ROWS=""
i=0
while [ "$i" -lt "$TOTAL" ]; do
  i=$((i + 1))
  [ -f "$WORK/rows/$i" ] || continue
  IFS=$'\t' read -r status row < "$WORK/rows/$i"
  [ "$status" = "pass" ] && PASS=$((PASS + 1))
  ROWS+="$row"$'\n'
  [ -z "$TSV" ] || printf '%s\t%s\t%s\t%s\n' "$MODULE" "${NAMES[$((i - 1))]}" "$status" "$row" >> "$TSV"
done
if [ "$TOTAL" -ne "$FULL_TOTAL" ]; then
  echo "$MODULE: $PASS/$TOTAL selected tests passing ($FULL_TOTAL in the corpus; report not rewritten)"
  exit 0
fi

# Percentage to one decimal and a 24-cell bar, with integer arithmetic.
PCT10=$((PASS * 1000 / TOTAL)); WHOLE=$((PCT10 / 10)); FRAC=$((PCT10 % 10))
FILLED=$((PASS * 24 / TOTAL)); EMPTY=$((24 - FILLED))
bar=""; c=0
while [ "$c" -lt "$FILLED" ]; do bar+="█"; c=$((c + 1)); done
c=0
while [ "$c" -lt "$EMPTY" ]; do bar+="░"; c=$((c + 1)); done

read -r -d '' BLOCK <<EOF
<!-- node-$MODULE:start -->
### Node.js v25 \`$MODULE\` compatibility

\`$bar\` **$WHOLE.$FRAC%** — $PASS / $TOTAL Node \`$PATTERN*\` tests passing
<!-- node-$MODULE:end -->
EOF

case "$KIND" in
  zun-ts)     HOW="\`tools/bundle_node_test.sh\` + \`zun run <bundle.ts>\`";;
  zun-ts+ext) HOW="\`tools/bundle_node_test.sh\` + \`zun run --ext <lib> <bundle.ts>\`";;
  *)          HOW="\`zun run --ext <lib> <test.js>\`";;
esac

mkdir -p "$(dirname "$RESULTS")"
{
  echo "# Node.js v25 \`$MODULE\` test results"
  echo
  echo "Oracle: \`nodejs/node@$TAG\` \`test/parallel/$PATTERN*.js\`. Generated by"
  echo "\`tools/run_node_tests.sh --module $MODULE\`, which runs each test through $HOW."
  echo
  echo "$BLOCK"
  echo
  echo "The \"Why\" column is the first line of the failing run's stderr, truncated."
  echo
  echo "| Test | Result | Why |"
  echo "|---|---|---|"
  printf '%s' "$ROWS"
} > "$RESULTS"

# Splice the block into the README between its markers (create the file with a
# title + markers on first run).
if [ ! -f "$README" ] || ! grep -q "<!-- node-$MODULE:start -->" "$README"; then
  {
    [ -f "$README" ] && cat "$README" && echo
    [ -f "$README" ] || { echo "# zun-node"; echo; echo "Node.js-compatible library for the Zun platform."; echo; }
    echo "$BLOCK"
  } > "$README.tmp"
  mv "$README.tmp" "$README"
else
  printf '%s\n' "$BLOCK" > "$WORK/block.md"
  awk -v f="$WORK/block.md" '
    $0 ~ /<!-- node-'"$MODULE"':start -->/ { while ((getline line < f) > 0) print line; close(f); skip = 1; next }
    $0 ~ /<!-- node-'"$MODULE"':end -->/ { skip = 0; next }
    !skip { print }
  ' "$README" > "$README.tmp" && mv "$README.tmp" "$README"
fi

echo
echo "$MODULE: $PASS/$TOTAL passing ($WHOLE.$FRAC%)"
