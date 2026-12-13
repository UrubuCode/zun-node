#!/usr/bin/env bash
# Turn one Node.js test file into a single Zun program.
#
# Node's tests are CommonJS: `require('assert')`, `require('node:events')`,
# `require('../common')`. The Zun engine has no `require` and no file-based
# module resolution (https://github.com/UrubuCode/zun/issues/4), so the bundler
# inlines this library's modules ahead of the test and rewrites the test's
# `require` calls to reference them.
#
# ---------------------------------------------------------------------------
# The require convention
# ---------------------------------------------------------------------------
#
# Every inlined module exposes exactly **one object**, named `__node_<module>`
# (`__node_events`, `__node_assert`, `__node_path`, `__node_util`, ...). The
# rewriting is then a single generic rule — `require('x')` and
# `require('node:x')` both become that object — plus one refinement: some
# modules are *already bound* in the bundle under the name the tests use, and a
# few of those bindings cannot be replaced by an object.
#
#   * `assert`, `path`, `process`, `common`, `fixtures` are plain bindings, so a
#     whole-line `const assert = require('assert');` is simply deleted and the
#     test's later uses resolve to the inlined module.
#   * `events` is the interesting one: its canonical binding is the **class**
#     `EventEmitter`, not an object. `new <identifier>()` only compiles in this
#     engine when the identifier is a statically known class, so
#     `const EventEmitter = require('events');`,
#     `const EventEmitter = require('events').EventEmitter;` and
#     `const { EventEmitter, once } = require('events');` must all leave the
#     name `EventEmitter` bound to that class; only the *other* destructured
#     names are taken from `__node_events`.
#
#   * `stream` is the same case six times over: `Stream`, `Readable`,
#     `Writable`, `Duplex`, `Transform` and `PassThrough` all have to stay
#     bound to their classes, so the canonical column is a comma-separated
#     **list**. Three further rewrites come with it, all of them engine
#     workarounds and all generic over that column: a member read through the
#     module alias (`stream.Readable` -> `Readable`, zun#18), a renamed
#     destructuring (`const { Readable: R } = require('stream')`, zun#21) and
#     the renamed member spelling (`const EE = require('events').EventEmitter`).
#     The last two are why `events` reads 12/35 rather than 6/35.
#
#   * `url`'s canonical binding is the legacy `Url` **class** (not `URL`, which
#     is a different thing and handled by its own rewrite further down): three
#     of Node's own files build their expectations with
#     `Object.assign(new url.Url(), …)`, and `new <object>.Ctor()` does not
#     reach a constructor in this engine (zun#18), so the member read through
#     the module alias becomes the top-level class name.
#
#   * `util`'s canonical column lists the functions src/util/util.ts declares
#     at top level under their exported name (`callbackify`, `inspect`, ...).
#     A test's `const { callbackify } = require('util')` would otherwise
#     declare a second top-level `callbackify`, and the module object's own
#     `{ callbackify }` shorthand then resolves to the test's still-unassigned
#     const -- so `util.callbackify` reads `undefined`. Dropping the binding
#     leaves the name bound to the function itself.
#   * `util/types` is the *same object* as `util.types`, and `internal/util` is
#     `util`'s own implementation surface (`sleep`, `emitExperimentalWarning`,
#     `pendingDeprecate`, `customPromisifyArgs`), which lives in
#     `src/util/util.ts` for the same reason it lives in `lib/internal/util.js`
#     in Node: it is the same module.
#   * `test` is the other canonical-binding case: `node:test` (src/test/) is
#     callable, and Node's files spell both `const test = require('node:test')`
#     -- where the module object is itself the function -- and
#     `const { test } = require('node:test')`, so the binding is the function
#     `test`, which carries `describe`/`it`/`mock`/`run`/... as properties.
#
# Anything else (`internal/event_target`, `net`, `v8`, `inspector`, ...) is
# reported as an unresolved module and the bundle fails, so a missing harness
# module is never mistaken for an engine bug.
#
# CommonJS also provides `__filename` and `__dirname`; they are injected as the
# test's own location (override the file name with ZUN_NODE_TEST_FILENAME, used
# when bundling a truncated copy of a test).

# ---------------------------------------------------------------------------
# ZUN_NODE_REQUIRE: the `module` corpus, where `require` is the subject
# ---------------------------------------------------------------------------
#
# Every rule above rewrites `require(...)` *away*, which is exactly wrong for
# the one corpus whose subject is `require` itself: `test-require-cache.js`
# writes `require.cache.fs` and then asks what `require('fs')` answers, and
# `test-module-cache.js` calls `require(<a path held in a variable>)`. Both
# need `require` to be a **function at run time**, not a name the bundler
# erased.
#
# `tools/run_node_tests.sh --module module` therefore exports
# ZUN_NODE_REQUIRE=1, and this bundler then does three things differently --
# and only for that corpus, so every other bundle stays byte-identical:
#
#   1. `src/fs/fs.ts` and `src/module/module.ts` are inlined unconditionally
#      (the resolver is file-system work), so the bundle runs with `--ext`.
#   2. the generic `require('<specifier>')` -> `__node_<specifier>` rewrite is
#      **not** emitted for a Node builtin specifier. The canonical-binding
#      rules still are, so `const assert = require('assert');` is still
#      deleted and `assert` is still the inlined module -- what changes is
#      that an *inline* `require('fs')` survives to run time.
#   3. every surviving `require` in the body becomes `__zunRequire`, the
#      `require` of the bundled file's own module record
#      (`src/module/module.ts`). That one rename carries `require(...)`,
#      `require.resolve(...)`, `require.cache`, `require.extensions` and
#      `require.main` at once, and the word boundary keeps it off
#      `createRequire`.
#
# The registry that makes step 3 answer anything is emitted with the bundle:
# one `__modRegisterBuiltin("<specifier>", __node_<specifier>)` call per module
# object the bundle actually declares, which is how `node:module` knows what
# this program carries. `builtinModules` and `isBuiltin` still answer *Node's*
# list, because that list is a fact about Node's API; requiring a builtin this
# library has not implemented throws rather than answering an empty object.
#
# The last line of the bundle is `__zunHarnessFinish();`, which starts the
# settle loop that emits `process` 'exit' and verifies the `common.mustCall`
# counts. See tools/harness/common.ts for why that statement has to be here.
#
# Usage: tools/bundle_node_test.sh <node-test.js> <output.ts>
set -eu

SRC="${1:?usage: bundle_node_test.sh <node-test.js> <output.ts>}"
OUT="${2:?usage: bundle_node_test.sh <node-test.js> <output.ts>}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

TEST_PATH="$(cd "$(dirname "$SRC")" && pwd)/$(basename "${ZUN_NODE_TEST_FILENAME:-$SRC}")"
# Native form on Windows, so `__filename` looks like what Node reports there.
if command -v cygpath >/dev/null 2>&1; then TEST_PATH="$(cygpath -w "$TEST_PATH")"; fi
TEST_DIR="$(dirname "$TEST_PATH")"
if command -v cygpath >/dev/null 2>&1; then TEST_DIR="$(cygpath -w "$(dirname "$(cygpath -u "$TEST_PATH")")")"; fi
json_string() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/^/"/' -e 's/$/"/'; }

# ES modules.
#
# A `.mjs` file (a test fixture `node --test` discovers, a file `run()` is
# handed) is lowered to the CommonJS spelling the rest of this bundler
# understands, one static `import` declaration per line:
#
#   import X from 'm';            ->  const X = require('m');
#   import * as X from 'm';       ->  const X = require('m');
#   import { a, b as c } from 'm' ->  const { a, b: c } = require('m');
#   import X, { a } from 'm';     ->  const X = require('m'); const { a } = require('m');
#   import 'm';                   ->  require('m');
#
# and a leading `export ` is dropped. Anything else ESM-only (`import.meta`,
# top-level `await`, minified multi-import lines) is left as written. The
# lowered copy is a temporary file; `__filename`, `__dirname` and the fixture
# directory were taken from the original above.
SRC_DIR="$(dirname "$SRC")"
case "$SRC" in
  *.mjs)
    ESM_SRC="$(mktemp)"
    perl -pe '
      if (/^\s*import\s/) {
        # `../common/index.mjs` is the ESM face of `../common`.
        s{(["\x27])\.\./common/index\.mjs\1}{\x27../common\x27};
        s/^(\s*)import\s+\*\s+as\s+([A-Za-z_\$][\w\$]*)\s+from\s+(["\x27][^"\x27]+["\x27])\s*;?/$1const $2 = require($3);/
        or s/^(\s*)import\s+([A-Za-z_\$][\w\$]*)\s*,\s*\{([^}]*)\}\s*from\s+(["\x27][^"\x27]+["\x27])\s*;?/my ($i,$d,$n,$m)=($1,$2,$3,$4); $n =~ s#\bas\b#:#g; "${i}const $d = require($m); const {$n} = require($m);"/e
        or s/^(\s*)import\s+\{([^}]*)\}\s*from\s+(["\x27][^"\x27]+["\x27])\s*;?/my ($i,$n,$m)=($1,$2,$3); $n =~ s#\bas\b#:#g; "${i}const {$n} = require($m);"/e
        or s/^(\s*)import\s+([A-Za-z_\$][\w\$]*)\s+from\s+(["\x27][^"\x27]+["\x27])\s*;?/$1const $2 = require($3);/
        or s/^(\s*)import\s+(["\x27][^"\x27]+["\x27])\s*;?/$1require($2);/;
        s/require\("([^"]*)"\)/require(\x27$1\x27)/g;
      }
      s/^(\s*)export\s+default\s+/$1module.exports = /;
      s/^(\s*)export\s+(?=(const|let|var|function|class|async)\b)/$1/;
    ' "$SRC" > "$ESM_SRC"
    SRC="$ESM_SRC";;
esac

# The source of an eval worker (`new Worker(`...`, { eval: true })`) is another
# program: the worker bundles it by itself, so nothing below may rewrite it. Its
# `require(` and `console` are masked here and put back once this bundle is done.
if grep -q 'new Worker(`' "$SRC"; then
  EVAL_SRC="$(mktemp)"
  perl -0pe 's{(new Worker\(`)((?:[^`\\]|\\.)*)`}{ my ($head, $text) = ($1, $2); $text =~ s/\brequire\(/__zunEvalRequire(/g; $text =~ s/\bconsole\b/__zunEvalConsole/g; "$head$text`" }ges' "$SRC" > "$EVAL_SRC"
  SRC="$EVAL_SRC"
fi
# Transpiler output (esbuild's `var import_node_test = require("node:test");`,
# e.g. fixtures/test-runner/coverage/stdin.test.js) spells the specifier in
# double quotes, which every rule below, written for Node's own style, misses.
# Only a whole-line declaration is normalised, so a `require("...")` inside a
# string literal (the source of a `-e` child) is left alone.
if grep -Eq '^[[:space:]]*(const|let|var)[[:space:]]+[A-Za-z_$][A-Za-z0-9_$]*[[:space:]]*=[[:space:]]*require\("[^"'"'"']*"\);?[[:space:]]*$' "$SRC"; then
  DQ_SRC="$(mktemp)"
  perl -pe 's/^(\s*(?:const|let|var)\s+[A-Za-z_\$][\w\$]*\s*=\s*require\()"([^"\x27]*)"(\);?\s*)$/$1\x27$2\x27$3/' "$SRC" > "$DQ_SRC"
  SRC="$DQ_SRC"
fi

# `require(fixtures.path('tls-connect'))` loads a *code* fixture that itself
# requires modules (`tls`, `util`, `assert`, `../common`). The late fixture
# inliner below runs after the require rewriting, so the fixture's own requires
# would be left unresolved. A `.js` code fixture named without its extension is
# therefore spliced in here, before anything else, as an IIFE returning its
# `module.exports`; its requires are then rewritten like the test's own.
#
# `require('../common/tls')` (and `process-exit-code-cases`) is Node's own
# `test/common/tls.js` (a module
# list `NODE_FIXTURES.txt` downloads next to the test), spliced in the same way:
# it is plain code over `crypto`/`net`/`assert`, so no Zun port is needed.
JS_FIXTURE_DIR="$(cd "$SRC_DIR/.." 2>/dev/null && pwd)/fixtures"
PRE_SPLICE_SRC="$SRC"
if grep -q "require(fixtures\.path('[^'.]*'))\|require('\.\./common/\(tls\|process-exit-code-cases\|http2\)')\|require('\./test-[A-Za-z0-9._-]*\.js')\|require('\.\./fixtures/crypto/[a-z0-9_-]*')" "$SRC" 2>/dev/null; then
  FIX_SRC="$(mktemp)"
  FIXTURE_DIR="$JS_FIXTURE_DIR" TEST_DIR="$(cd "$SRC_DIR" && pwd)" perl -0pe '
    sub __codefix {
      my ($name) = @_;
      # `../common/tls` resolves from the fixture directory to `test/common/tls.js`.
      my $file = "$ENV{FIXTURE_DIR}/$name.js";
      $file =~ s{/fixtures/\.\./common/}{/common/};
      # A sibling test lives in the directory of the test itself.
      $file = "$ENV{TEST_DIR}/$1.js" if $name =~ m{^\.\./parallel/(.*)$};
      return undef unless -f $file;
      open(my $fh, "<", $file) or return undef;
      local $/; my $text = <$fh>; close($fh);
      $text =~ s/^\x{FEFF}//;
      # A fixture one directory further down reaches the same helpers.
      $text =~ s{require\(\x27\.\./\.\./common}{require(\x27../common}g;
      $text =~ s/^\s*["\x27]use strict["\x27];?//m;
      # Engine workaround (UrubuCode/zun#178): inside a function expression a
      # parameter that is reassigned *and* captured reads undefined.
      # `tls-connect.js` does `callback = common.mustCall(callback)` in
      # `exports.connect = function connect(options, callback)`, so the
      # reassigned parameter becomes a `let` local, which captures correctly.
      $text =~ s#function (\w+)\(options, callback\) \{\s*callback = #function $1(options, __callback0) \{\n  let callback = __callback0;\n  callback = #g;
      # The fixture text stays at column 0 (the require rewrites are anchored
      # there); its returns do not count as top-level returns of the test,
      # because that scan reads PRE_SPLICE_SRC, the source before this pass.
      return "((function (): any {\nconst module: any = { exports: {} }; const exports: any = module.exports;\n" . $text . "\nreturn module.exports;\n})())";
    }
    # `require(\x27./test-tls-client-reject.js\x27)`: a sibling test, run here
    # under the defaults its caller set (the `-12` variants). First, so the
    # fixture requires inside the sibling are spliced by the next two rules.
    s{require\(\x27\./(test-[\w.-]+)\.js\x27\)}{ my $r = __codefix("../parallel/$1"); defined $r ? $r : $& }ge;
    # Engine workaround (UrubuCode/zun#34): names bound by a top-level
    # destructuring declaration are invisible to function declarations, and
    # `const { assert, connect, keys, tls } = require(fixtures.path(...))` is
    # how tests import tls-connect. It becomes one plain `const` per name.
    my $__n = 0;
    # `require(\x27../fixtures/crypto/rsa\x27)`: the WebCrypto test vectors.
    s{require\(\x27\.\./fixtures/(crypto/[\w-]+)\x27\)}{ my $r = __codefix($1); defined $r ? $r : $& }ge;
    # `const { assertEqualCerts } = require(\x27../common/tls\x27)` likewise.
    s{^const\s*\{([\w\s,]+)\}\s*=\s*require\((?:fixtures\.path\(\x27([^\x27.]*)\x27\)|\x27(\.\./common/(?:tls|process-exit-code-cases|http2))\x27)\);}{
      my ($names, $fix) = ($1, defined $2 ? $2 : $3);
      my $r = __codefix($fix);
      if (defined $r) {
        my $tmp = "__codeFixture" . $__n++;
        # Hoisted to module level after rewriting (see the prelude markers
        # where the body is written): spliced inside `__zunTestBody`, the
        # fixture leaves function declarations of the body reading the names
        # below as undefined (an engine capture bug, not yet minimized).
        my $out = "//\@\@zun-prelude-begin\nconst $tmp: any = $r;\n//\@\@zun-prelude-end";
        # `assert` is the module itself, which the bundle declares already.
        for my $n (grep { length && $_ ne "assert" } map { s/^\s+|\s+$//gr } split(/,/, $names)) { $out .= "\nconst $n = $tmp.$n;"; }
        $out;
      } else { $& }
    }gme;
    s{require\(fixtures\.path\(\x27([^\x27.]*)\x27\)\)}{ my $r = __codefix($1); defined $r ? $r : $& }ge;
    s{require\(\x27(\.\./common/(?:tls|process-exit-code-cases|http2))\x27\)}{ my $r = __codefix($1); defined $r ? $r : $& }ge;
  ' "$SRC" > "$FIX_SRC"
  SRC="$FIX_SRC"
fi

# ---------------------------------------------------------------------------
# The module table: <specifier> <module object> <canonical binding>
#
# A canonical binding of `-` means the module is only reachable through its
# object. The order is the bundle order, which is also the dependency order:
# util has no dependencies of its own (it raises events' `ERR_*` classes and
# calls `process.emitWarning`, but top-level declarations resolve across the
# whole program, so bundle order does not constrain that), events formats its
# messages with util.inspect,
# process is an EventEmitter over events, assert and path stand on process, os
# stands on events (for its ERR_* classes) and process (for `env`, which
# `os.tmpdir()` reads), and the harness stands on all of them.
#
# querystring is pure string computation with no dependency of its own, punycode
# likewise, and url stands on all four of events (its `ERR_*` bases), path (for
# `fileURLToPath`/`pathToFileURL` on both platforms), querystring (`url.parse`'s
# `parseQueryString`) and punycode (`domainToASCII`/`domainToUnicode`), so it is
# inlined last of the library modules.
#
# `timers` is inlined unconditionally, and it is the one module that has to be:
# `setTimeout`/`setInterval`/`setImmediate`/`clearTimeout`/`clearInterval` are
# *globals* in Node, and in Zun they are typed intrinsics that reject an `any`
# callback or a non-numeric handle at compile time
# (https://github.com/UrubuCode/zun/issues/29). `src/timers/timers.ts` declares
# them as top-level functions, which shadows the intrinsics program-wide and
# gives every bundle Node's signatures; it reaches the VM's macrotask tier through
# the `zun:core` `timers` namespace instead of the shadowed bare names. The
# harness settle loop stands on the same file (it asks it how many ref'd timers
# are still armed), so `timers` is inlined ahead of `tools/harness/common.ts` for
# every module, not only for `test-timers-*`.
#
# `src/io/io.ts` is inlined unconditionally for the same reason, one level
# down: it is the shared asynchronous-I/O readiness loop, and the harness
# settle loop asks it how many ref'd handles are live
# (`__ioPendingRefs()`) exactly as it asks `timers` how many ref'd timers are
# armed. That question has to compile in a bundle with no extension, so the
# `import * as native from "node:io"` lives in `src/io/native.ts` and is
# appended through EXT_FILES below — the split `src/process/native.ts`
# documents. Without it `__ioAvailable()` is false and the file costs a bundle
# nothing but its declarations.
#
# `os` is the first module whose bundle also needs `--ext`: the Node-shaped API
# is this TypeScript file, but the facts underneath it are syscalls in the
# `node:os` extension, which `src/os/os.ts` reaches with
# `import * as __osNative from "node:os"`. The bundle is therefore run as
# `zun run --ext <lib> <bundle.ts>`; see tools/run_node_tests.sh's `zun-ts+ext`.
# ---------------------------------------------------------------------------
MODULE_SPECS="
util __node_util callbackify,promisify,inspect,format,formatWithOptions,inherits,deprecate,isDeepStrictEqual,styleText,stripVTControlCharacters,parseEnv,getCallSites,debuglog
util/types __node_util_types -
internal/util __node_internal_util -
events __node_events EventEmitter
process __node_process process
assert __node_assert assert,Assert,strict
assert/strict __node_assert_strict -
internal/assert/myers_diff __node_internal_assert_myers_diff myersDiff
path __node_path path
os __node_os os
buffer __node_buffer Buffer
string_decoder __node_string_decoder StringDecoder
querystring __node_querystring -
punycode __node_punycode -
url __node_url Url
internal/url __node_internal_url -
fs __node_fs BigIntStats,Dirent,Dir,StatsFs,FSWatcher,StatWatcher
internal/fs/utils __node_internal_fs_utils -
fs/promises __node_fs_promises -
internal/fs/promises __node_internal_fs_promises -
timers __node_timers setTimeout
timers/promises __node_timers_promises -
child_process __node_child_process -
internal/child_process __node_internal_child_process -
diagnostics_channel __node_diagnostics_channel Channel,TracingChannel
async_hooks __node_async_hooks AsyncLocalStorage,AsyncResource
console __node_console Console
internal/util/debuglog __node_internal_util_debuglog -
[.][.]/common/hijackstdio __node_harness_hijackstdio -
domain __node_domain Domain
stream __node_stream Stream,Readable,Writable,Duplex,Transform,PassThrough
internal/streams/state __node_stream -
stream/promises __node_stream_promises -
stream/web __node_stream_web -
stream/consumers __node_stream_consumers -
internal/streams/add-abort-signal __node_internal_streams_add_abort_signal -
_stream_readable Readable Readable
_stream_writable Writable Writable
_stream_duplex Duplex Duplex
_stream_transform Transform Transform
_stream_passthrough PassThrough PassThrough
zlib __node_zlib -
readline __node_readline Interface
readline/promises __node_readline_promises Interface
internal/readline/utils __node_internal_readline_utils CSI
internal/readline/callbacks __node_internal_readline_callbacks -
internal/util/inspect __node_internal_util_inspect -
[.][.]/common/arraystream __node_harness_arraystream ArrayStream
[.][.]/common/countdown __node_harness_countdown Countdown
[.][.]/common/child_process __node_harness_child_process -
[.][.]/common/tick __node_harness_tick -
vm __node_vm Script,compileFunction,createContext,SourceTextModule,SyntheticModule
crypto __node_crypto Hash,Hmac,Cipheriv,Decipheriv,KeyObject,Sign,Verify,ECDH,DiffieHellman,DiffieHellmanGroup
[.][.]/common/crypto __node_harness_crypto -
internal/crypto/x509 __node_internal_crypto_x509 -
internal/crypto/util __node_internal_crypto_util -
test __node_test test
test/reporters __node_test_reporters -
internal/test_runner/utils __node_internal_test_runner_utils -
internal/timers __node_internal_timers -
internal/linkedlist __node_internal_linkedlist -
internal/event_target __node_internal_event_target -
internal/abort_controller __node_internal_abort_controller -
internal/webidl __node_internal_webidl -
internal/socketaddress __node_internal_socketaddress -
internal/blocklist __node_internal_blocklist -
internal/locks __node_internal_locks -
internal/navigator __node_internal_navigator -
internal/data_url __node_internal_data_url -
internal/encoding __node_internal_encoding -
internal/blob __node_internal_blob -
internal/worker/js_transferable __node_internal_js_transferable -
internal/webstreams/util __node_internal_webstreams_util -
internal/webstreams/adapters __node_internal_webstreams_adapters -
internal/webstreams/readablestream __node_internal_webstreams_readablestream -
internal/webstreams/writablestream __node_internal_webstreams_writablestream -
internal/webstreams/transformstream __node_internal_webstreams_transformstream -
v8 __node_v8 Serializer,Deserializer,DefaultSerializer,DefaultDeserializer,GCProfiler
trace_events __node_trace_events -
tty __node_tty ReadStream,WriteStream
internal/tty __node_internal_tty -
worker_threads __node_worker_threads MessagePort,MessageChannel,MessageEvent,BroadcastChannel,Worker,DOMException
dns __node_dns Resolver
dns/promises __node_dns_promises -
net __node_net Socket,Server,Stream,BlockList,SocketAddress
internal/net __node_net -
http __node_http Agent
_http_agent __node_http -
_http_client __node_http -
_http_common __node_http -
_http_incoming __node_http -
_http_outgoing __node_http -
_http_server __node_http -
internal/http __node_internal_http -
tls __node_tls TLSSocket,SecureContext
_tls_common __node_tls -
_tls_wrap __node_tls -
https __node_https -
http2 __node_http2 Http2ServerRequest,Http2ServerResponse
internal/http2/util __node_internal_http2_util -
internal/http2/core __node_internal_http2_core -
dgram __node_dgram -
internal/dgram __node_internal_dgram -
cluster __node_cluster -
[.][.]/common/udp __node_harness_udp -
[.][.]/common/dns __node_harness_dns -
[.][.]/common/net __node_harness_net -
internal/test/binding __node_internal_test_binding -
internal/errors __node_internal_errors -
internal/fixed_queue __node_internal_fixed_queue -
internal/priority_queue __node_internal_priority_queue -
internal/validators __node_internal_validators -
internal/freelist __node_internal_freelist -
internal/options __node_internal_options -
internal/async_hooks __node_internal_async_hooks -
[.][.]/common/internet __node_harness_internet -
[.][.]/common/gc __node_harness_gc -
[.][.]/common/v8 __node_harness_v8 -
[.][.]/common/measure-memory __node_harness_measure_memory -
[.][.]/common/wpt __node_harness_wpt -
perf_hooks __node_perf_hooks PerformanceEntry,PerformanceMark,PerformanceMeasure,PerformanceObserver,PerformanceObserverEntryList,PerformanceResourceTiming,Performance,createHistogram,monitorEventLoopDelay
module __node_module Module,builtinModules,isBuiltin,createRequire,SourceMap,stripTypeScriptTypes,findPackageJSON
"

# The modules inlined into every bundle, in dependency order.
BUNDLE_FILES="
src/util/util.ts
src/events/events.ts
src/web/runtime.ts
src/web/events.ts
src/process/process.ts
src/assert/assert.ts
src/path/path.ts
src/querystring/querystring.ts
src/punycode/punycode.ts
src/url/whatwg.ts
src/url/urlpattern.ts
src/url/url.ts
src/timers/timers.ts
src/io/io.ts
src/console/console.ts
"

# Files inlined only when the bundle will be run WITH the native extension.
#
# `src/process/process.ts` is in BUNDLE_FILES above, because every module in
# this library stands on `process` — and most of those bundles run as
# `zun run <bundle.ts>` with no `--ext` at all. So `process` cannot import its
# own natives: the import lives in `src/process/native.ts`, which is nothing but
# that import and one `__processInstallNative(...)` call, and is appended here
# only when an extension will actually be loaded. `process.ts` keeps a
# documented fallback for every native-backed value, so a bundle without this
# file still compiles and still runs.
#
# The gate is the environment variable ZUN_NODE_EXT, which
# `tools/run_node_tests.sh` sets whenever it passes `--ext` (its `zun-ts+ext`
# and `extension` kinds). It is a *list*, one file per line, so a later module
# in the same position needs no second mechanism.
EXT_FILES="
src/process/native.ts
src/io/native.ts
"

# Modules inlined **only when the test actually requires them**.
#
# Two reasons put a file here. The first is the native extension: `os`'s source
# calls into the cdylib, so inlining it unconditionally would make every `path`
# and `events` bundle fail to compile without one, which is exactly the coupling
# PLAN.md's principle 2 keeps out of a pure-computation module.
#
# The second is a **load-time side effect**. `punycode` emits its DEP0040
# deprecation warning when the module is first required (Node does it at the top
# of `lib/punycode.js`), and `test-punycode.js` asserts the warning with
# `common.expectWarning`. The algorithms themselves are always inlined, because
# `src/url/url.ts` stands on them for `domainToASCII`/`domainToUnicode`; only the
# `process.emitWarning` call is conditional, so requiring `node:url` does not
# emit a `punycode` warning — just as it does not in Node.
#
# `buffer` and `string_decoder` are conditional for a different reason: they
# need no `--ext`, but inlining them into every `path`/`events`/`util` bundle
# would put two more files in front of tests that never mention them. A module
# may list several files -- `string_decoder` reads `ERR_UNKNOWN_ENCODING` and
# `__bufNormalizeEncoding` out of `src/buffer/buffer.ts`, exactly as Node's
# `lib/string_decoder.js` does `require('buffer')` -- and a file already queued
# is not appended twice, so a test that requires both gets one copy of each.
#
# `readline` is here for a third reason, and it is the strongest one: the module
# is **three** files, and which of the last two is inlined decides what the name
# `Interface` means. `node:readline` and `node:readline/promises` both bind that
# name, to two different classes (a callback `question` and a promise-returning
# one), and the name has to be a top-level class rather than a module-object
# member because `new <object>.Ctor()` does not reach the constructor in this
# engine (zun#18) while Node's tests spell the constructor
# `new readline.Interface(...)`. Two top-level declarations of one name are a
# compile error in a single program, so `src/readline/callback.ts` and
# `src/readline/promises.ts` each declare `Interface` and the shared base lives
# in `src/readline/readline.ts`. No test in the corpus requires both modules, so
# exactly one of the two is ever inlined. `internal/readline/utils` and
# `internal/util/inspect` are two internal surfaces the readline corpus requires
# under `--expose-internals`; both are served by `src/readline/readline.ts`.
#
# `../common/arraystream` is `test/common/arraystream.js`, a fake stream three
# readline tests push lines into. It stands on `Stream`, so it is listed after
# `stream`'s own files.
#
# `tty` stands on `stream` (its two terminal streams are `Duplex`es) and on
# `readline` — `lib/tty.js` lazily requires `readline` for `cursorTo`,
# `moveCursor`, `clearLine` and `clearScreenDown`, and reaching them *through*
# the module object is observable behaviour (`test-tty-backwards-api.js`
# replaces them). Only `src/readline/readline.ts` is listed, which is the file
# that holds those four functions and `__node_readline`; the `Interface` half
# (`callback.ts` / `promises.ts`) comes along only when the test requires
# `readline` itself, and the `readline` block above is listed first so that a
# test requiring both gets one copy in dependency order.
#
# `v8` stands on `stream` for one member: `getHeapSnapshot()` answers a
# `Readable`. The serializer itself is pure computation over the engine's
# `Buffer` and a `DataView`.

# `vm` is conditional for the plainest of the reasons: two corpora other than
# its own require it (`querystring` for a second-realm object literal, `domain`
# for five files), and nothing else needs it, so there is no sense putting a
# module whose whole floor is `new Function` in front of every `path` bundle.
# It also declares a top-level `compileFunction`, which is its canonical
# binding in the table above -- `vm.compileFunction(...)` hands back a
# *closure*, and a closure returned through a dynamic member call reads as a
# non-callable box in this engine (zun#17/#19), so that call has to be static.
#
# `fs` is six files rather than one, and the split is the same argument
# `readline`'s is. `src/fs/fs.ts` is the Node API, `src/fs/streams.ts` is
# `ReadStream`/`WriteStream` and therefore needs `stream` (and `buffer` and
# `string_decoder` under it), and `src/fs/watchers.ts` is
# `watch`/`watchFile`, which needs nothing but `timers`. The reason `fs.ts`
# does not simply name those classes is `../common/tmpdir` below: 160 of the
# `fs` corpus' files reach `fs` *only* through it, as do tests in the `zlib`,
# `readline` and `domain` corpora, and a bundle that wants a temp directory
# must not grow a 5,000-line stream module. So `tmpdir` lists `fs.ts` and
# `watchers.ts` and stops there, and `fs.ts` reaches the two stream entry
# points through a hook table that keeps throwing
# `ERR_METHOD_NOT_IMPLEMENTED` until `streams.ts` overwrites it.
# `internal/fs/utils` is the same set plus `src/fs/internal.ts`.
#
# One line per module: `<specifier> <file>`. The files are appended in this
# order, after BUNDLE_FILES and before the harness.
CONDITIONAL_FILES="
os src/os/os.ts
buffer src/buffer/buffer.ts
string_decoder src/buffer/buffer.ts
string_decoder src/string_decoder/string_decoder.ts
stream src/buffer/buffer.ts
stream src/string_decoder/string_decoder.ts
stream src/stream/host.ts
stream src/stream/node.ts
stream src/stream/tail.ts
internal/streams/state src/buffer/buffer.ts
internal/streams/state src/string_decoder/string_decoder.ts
internal/streams/state src/stream/host.ts
internal/streams/state src/stream/node.ts
internal/streams/state src/stream/tail.ts
stream/promises src/buffer/buffer.ts
stream/promises src/string_decoder/string_decoder.ts
stream/promises src/stream/host.ts
stream/promises src/stream/node.ts
stream/promises src/stream/tail.ts
stream/web src/buffer/buffer.ts
stream/web src/string_decoder/string_decoder.ts
stream/web src/stream/host.ts
stream/web src/stream/node.ts
stream/web src/stream/tail.ts
stream/consumers src/buffer/buffer.ts
stream/consumers src/string_decoder/string_decoder.ts
stream/consumers src/stream/host.ts
stream/consumers src/stream/node.ts
stream/consumers src/stream/tail.ts
_stream_readable src/buffer/buffer.ts
_stream_readable src/string_decoder/string_decoder.ts
_stream_readable src/stream/host.ts
_stream_readable src/stream/node.ts
_stream_readable src/stream/tail.ts
internal/streams/add-abort-signal src/buffer/buffer.ts
internal/streams/add-abort-signal src/string_decoder/string_decoder.ts
internal/streams/add-abort-signal src/stream/host.ts
internal/streams/add-abort-signal src/stream/node.ts
internal/streams/add-abort-signal src/stream/tail.ts
crypto src/buffer/buffer.ts
crypto src/string_decoder/string_decoder.ts
crypto src/stream/host.ts
crypto src/stream/node.ts
crypto src/stream/tail.ts
crypto src/crypto/webcrypto.ts
crypto src/crypto/crypto.ts
internal/crypto/x509 src/buffer/buffer.ts
internal/crypto/x509 src/string_decoder/string_decoder.ts
internal/crypto/x509 src/stream/host.ts
internal/crypto/x509 src/stream/node.ts
internal/crypto/x509 src/stream/tail.ts
internal/crypto/x509 src/crypto/webcrypto.ts
internal/crypto/x509 src/crypto/crypto.ts
internal/crypto/util src/buffer/buffer.ts
internal/crypto/util src/string_decoder/string_decoder.ts
internal/crypto/util src/stream/host.ts
internal/crypto/util src/stream/node.ts
internal/crypto/util src/stream/tail.ts
internal/crypto/util src/crypto/webcrypto.ts
internal/crypto/util src/crypto/crypto.ts
[.][.]/common/crypto src/buffer/buffer.ts
[.][.]/common/crypto src/string_decoder/string_decoder.ts
[.][.]/common/crypto src/stream/host.ts
[.][.]/common/crypto src/stream/node.ts
[.][.]/common/crypto src/stream/tail.ts
[.][.]/common/crypto src/crypto/webcrypto.ts
[.][.]/common/crypto src/crypto/crypto.ts
[.][.]/common/crypto tools/harness/crypto_common.ts
zlib src/buffer/buffer.ts
zlib src/string_decoder/string_decoder.ts
zlib src/stream/host.ts
zlib src/stream/node.ts
zlib src/stream/tail.ts
zlib src/zlib/zlib.ts
test src/test/test.ts
test src/test/mock.ts
test/reporters src/test/test.ts
test/reporters src/test/mock.ts
internal/test_runner/utils src/test/test.ts
internal/test_runner/utils src/test/mock.ts
vm src/vm/vm.ts
punycode src/punycode/deprecation.ts
fs src/buffer/buffer.ts
fs src/string_decoder/string_decoder.ts
fs src/stream/host.ts
fs src/stream/node.ts
fs src/stream/tail.ts
fs src/fs/fs.ts
fs src/fs/streams_host.ts
fs src/fs/streams.ts
fs src/fs/watchers.ts
internal/fs/utils src/buffer/buffer.ts
internal/fs/utils src/string_decoder/string_decoder.ts
internal/fs/utils src/stream/host.ts
internal/fs/utils src/stream/node.ts
internal/fs/utils src/stream/tail.ts
internal/fs/utils src/fs/fs.ts
internal/fs/utils src/fs/streams_host.ts
internal/fs/utils src/fs/streams.ts
internal/fs/utils src/fs/watchers.ts
internal/fs/utils src/fs/internal.ts
internal/fs/promises src/buffer/buffer.ts
internal/fs/promises src/string_decoder/string_decoder.ts
internal/fs/promises src/stream/host.ts
internal/fs/promises src/stream/node.ts
internal/fs/promises src/stream/tail.ts
internal/fs/promises src/fs/fs.ts
internal/fs/promises src/fs/streams_host.ts
internal/fs/promises src/fs/streams.ts
internal/fs/promises src/fs/watchers.ts
fs/promises src/buffer/buffer.ts
fs/promises src/string_decoder/string_decoder.ts
fs/promises src/stream/host.ts
fs/promises src/stream/node.ts
fs/promises src/stream/tail.ts
fs/promises src/fs/fs.ts
fs/promises src/fs/streams_host.ts
fs/promises src/fs/streams.ts
fs/promises src/fs/watchers.ts
child_process src/buffer/buffer.ts
child_process src/string_decoder/string_decoder.ts
child_process src/stream/host.ts
child_process src/stream/node.ts
child_process src/stream/tail.ts
child_process src/child_process/child_process.ts
internal/child_process src/buffer/buffer.ts
internal/child_process src/string_decoder/string_decoder.ts
internal/child_process src/stream/host.ts
internal/child_process src/stream/node.ts
internal/child_process src/stream/tail.ts
internal/child_process src/child_process/child_process.ts
async_hooks src/async_hooks/async_hooks.ts
domain src/domain/domain.ts
diagnostics_channel src/async_hooks/async_hooks.ts
diagnostics_channel src/diagnostics_channel/diagnostics_channel.ts
[^']*common/tmpdir src/fs/fs.ts
[^']*common/tmpdir src/fs/watchers.ts
[^']*common/tmpdir tools/harness/tmpdir.ts
[.][.]/common/hijackstdio tools/harness/hijackstdio.ts
perf_hooks src/perf_hooks/perf_hooks.ts
readline src/buffer/buffer.ts
readline src/string_decoder/string_decoder.ts
readline src/readline/readline.ts
readline src/readline/callback.ts
readline/promises src/buffer/buffer.ts
readline/promises src/string_decoder/string_decoder.ts
readline/promises src/readline/readline.ts
readline/promises src/readline/promises.ts
internal/readline/utils src/buffer/buffer.ts
internal/readline/utils src/string_decoder/string_decoder.ts
internal/readline/utils src/readline/readline.ts
internal/readline/callbacks src/buffer/buffer.ts
internal/readline/callbacks src/string_decoder/string_decoder.ts
internal/readline/callbacks src/readline/readline.ts
internal/util/inspect src/buffer/buffer.ts
internal/util/inspect src/string_decoder/string_decoder.ts
internal/util/inspect src/readline/readline.ts
[.][.]/common/arraystream src/buffer/buffer.ts
[.][.]/common/arraystream src/string_decoder/string_decoder.ts
[.][.]/common/arraystream src/stream/host.ts
[.][.]/common/arraystream src/stream/node.ts
[.][.]/common/arraystream src/stream/tail.ts
[.][.]/common/arraystream tools/harness/arraystream.ts
[.][.]/common/countdown tools/harness/countdown.ts
[.][.]/common/child_process src/buffer/buffer.ts
[.][.]/common/child_process src/string_decoder/string_decoder.ts
[.][.]/common/child_process src/stream/host.ts
[.][.]/common/child_process src/stream/node.ts
[.][.]/common/child_process src/stream/tail.ts
[.][.]/common/child_process src/child_process/child_process.ts
[.][.]/common/child_process tools/harness/child_process_common.ts
internal/linkedlist tools/harness/linkedlist.ts
internal/event_target tools/harness/event_target.ts
[.][.]/common/tick tools/harness/tick.ts
trace_events src/trace_events/trace_events.ts
tty src/buffer/buffer.ts
tty src/string_decoder/string_decoder.ts
tty src/stream/host.ts
tty src/stream/node.ts
tty src/stream/tail.ts
tty src/readline/readline.ts
tty src/tty/tty.ts
internal/tty src/buffer/buffer.ts
internal/tty src/string_decoder/string_decoder.ts
internal/tty src/stream/host.ts
internal/tty src/stream/node.ts
internal/tty src/stream/tail.ts
internal/tty src/readline/readline.ts
internal/tty src/tty/tty.ts
v8 src/buffer/buffer.ts
v8 src/string_decoder/string_decoder.ts
v8 src/stream/host.ts
v8 src/stream/node.ts
v8 src/stream/tail.ts
v8 src/v8/v8.ts
worker_threads src/worker_threads/worker_threads.ts
dns src/dns/dns.ts
dns/promises src/dns/dns.ts
net src/buffer/buffer.ts
net src/string_decoder/string_decoder.ts
net src/stream/host.ts
net src/stream/node.ts
net src/stream/tail.ts
net src/net/addresses_host.ts
net src/net/addresses.ts
net src/net/net.ts
internal/net src/buffer/buffer.ts
internal/net src/string_decoder/string_decoder.ts
internal/net src/stream/host.ts
internal/net src/stream/node.ts
internal/net src/stream/tail.ts
internal/net src/net/addresses_host.ts
internal/net src/net/addresses.ts
internal/net src/net/net.ts
http src/buffer/buffer.ts
http src/string_decoder/string_decoder.ts
http src/stream/host.ts
http src/stream/node.ts
http src/stream/tail.ts
http src/net/addresses_host.ts
http src/net/addresses.ts
http src/net/net.ts
http src/http/parser.ts
http src/http/agent.ts
http src/http/host.ts
http src/http/node.ts
_http_agent src/buffer/buffer.ts
_http_agent src/string_decoder/string_decoder.ts
_http_agent src/stream/host.ts
_http_agent src/stream/node.ts
_http_agent src/stream/tail.ts
_http_agent src/net/addresses_host.ts
_http_agent src/net/addresses.ts
_http_agent src/net/net.ts
_http_agent src/http/parser.ts
_http_agent src/http/agent.ts
_http_agent src/http/host.ts
_http_agent src/http/node.ts
_http_client src/buffer/buffer.ts
_http_client src/string_decoder/string_decoder.ts
_http_client src/stream/host.ts
_http_client src/stream/node.ts
_http_client src/stream/tail.ts
_http_client src/net/addresses_host.ts
_http_client src/net/addresses.ts
_http_client src/net/net.ts
_http_client src/http/parser.ts
_http_client src/http/agent.ts
_http_client src/http/host.ts
_http_client src/http/node.ts
_http_common src/buffer/buffer.ts
_http_common src/string_decoder/string_decoder.ts
_http_common src/stream/host.ts
_http_common src/stream/node.ts
_http_common src/stream/tail.ts
_http_common src/net/addresses_host.ts
_http_common src/net/addresses.ts
_http_common src/net/net.ts
_http_common src/http/parser.ts
_http_common src/http/agent.ts
_http_common src/http/host.ts
_http_common src/http/node.ts
_http_incoming src/buffer/buffer.ts
_http_incoming src/string_decoder/string_decoder.ts
_http_incoming src/stream/host.ts
_http_incoming src/stream/node.ts
_http_incoming src/stream/tail.ts
_http_incoming src/net/addresses_host.ts
_http_incoming src/net/addresses.ts
_http_incoming src/net/net.ts
_http_incoming src/http/parser.ts
_http_incoming src/http/agent.ts
_http_incoming src/http/host.ts
_http_incoming src/http/node.ts
_http_outgoing src/buffer/buffer.ts
_http_outgoing src/string_decoder/string_decoder.ts
_http_outgoing src/stream/host.ts
_http_outgoing src/stream/node.ts
_http_outgoing src/stream/tail.ts
_http_outgoing src/net/addresses_host.ts
_http_outgoing src/net/addresses.ts
_http_outgoing src/net/net.ts
_http_outgoing src/http/parser.ts
_http_outgoing src/http/agent.ts
_http_outgoing src/http/host.ts
_http_outgoing src/http/node.ts
_http_server src/buffer/buffer.ts
_http_server src/string_decoder/string_decoder.ts
_http_server src/stream/host.ts
_http_server src/stream/node.ts
_http_server src/stream/tail.ts
_http_server src/net/addresses_host.ts
_http_server src/net/addresses.ts
_http_server src/net/net.ts
_http_server src/http/parser.ts
_http_server src/http/agent.ts
_http_server src/http/host.ts
_http_server src/http/node.ts
internal/http src/buffer/buffer.ts
internal/http src/string_decoder/string_decoder.ts
internal/http src/stream/host.ts
internal/http src/stream/node.ts
internal/http src/stream/tail.ts
internal/http src/net/addresses_host.ts
internal/http src/net/addresses.ts
internal/http src/net/net.ts
internal/http src/http/parser.ts
internal/http src/http/agent.ts
internal/http src/http/host.ts
internal/http src/http/node.ts
internal/freelist src/buffer/buffer.ts
internal/freelist src/string_decoder/string_decoder.ts
internal/freelist src/stream/host.ts
internal/freelist src/stream/node.ts
internal/freelist src/stream/tail.ts
internal/freelist src/net/addresses_host.ts
internal/freelist src/net/addresses.ts
internal/freelist src/net/net.ts
internal/freelist src/http/parser.ts
internal/freelist src/http/agent.ts
internal/freelist src/http/host.ts
internal/freelist src/http/node.ts
internal/options src/buffer/buffer.ts
internal/options src/string_decoder/string_decoder.ts
internal/options src/stream/host.ts
internal/options src/stream/node.ts
internal/options src/stream/tail.ts
internal/options src/net/addresses_host.ts
internal/options src/net/addresses.ts
internal/options src/net/net.ts
internal/options src/http/parser.ts
internal/options src/http/agent.ts
internal/options src/http/host.ts
internal/options src/http/node.ts
internal/async_hooks src/buffer/buffer.ts
internal/async_hooks src/string_decoder/string_decoder.ts
internal/async_hooks src/stream/host.ts
internal/async_hooks src/stream/node.ts
internal/async_hooks src/stream/tail.ts
internal/async_hooks src/net/addresses_host.ts
internal/async_hooks src/net/addresses.ts
internal/async_hooks src/net/net.ts
internal/async_hooks src/http/parser.ts
internal/async_hooks src/http/agent.ts
internal/async_hooks src/http/host.ts
internal/async_hooks src/http/node.ts
tls src/buffer/buffer.ts
tls src/string_decoder/string_decoder.ts
tls src/stream/host.ts
tls src/stream/node.ts
tls src/stream/tail.ts
tls src/net/addresses_host.ts
tls src/net/addresses.ts
tls src/net/net.ts
tls src/crypto/webcrypto.ts
tls src/crypto/crypto.ts
tls src/tls/tls.ts
_tls_common src/buffer/buffer.ts
_tls_common src/string_decoder/string_decoder.ts
_tls_common src/stream/host.ts
_tls_common src/stream/node.ts
_tls_common src/stream/tail.ts
_tls_common src/net/addresses_host.ts
_tls_common src/net/addresses.ts
_tls_common src/net/net.ts
_tls_common src/crypto/webcrypto.ts
_tls_common src/crypto/crypto.ts
_tls_common src/tls/tls.ts
_tls_wrap src/buffer/buffer.ts
_tls_wrap src/string_decoder/string_decoder.ts
_tls_wrap src/stream/host.ts
_tls_wrap src/stream/node.ts
_tls_wrap src/stream/tail.ts
_tls_wrap src/net/addresses_host.ts
_tls_wrap src/net/addresses.ts
_tls_wrap src/net/net.ts
_tls_wrap src/crypto/webcrypto.ts
_tls_wrap src/crypto/crypto.ts
_tls_wrap src/tls/tls.ts
https src/buffer/buffer.ts
https src/string_decoder/string_decoder.ts
https src/stream/host.ts
https src/stream/node.ts
https src/stream/tail.ts
https src/net/addresses_host.ts
https src/net/addresses.ts
https src/net/net.ts
https src/http/parser.ts
https src/http/agent.ts
https src/http/host.ts
https src/http/node.ts
https src/crypto/webcrypto.ts
https src/crypto/crypto.ts
https src/tls/tls.ts
https src/https/https.ts
http2 src/buffer/buffer.ts
http2 src/string_decoder/string_decoder.ts
http2 src/stream/host.ts
http2 src/stream/node.ts
http2 src/stream/tail.ts
http2 src/fs/fs.ts
http2 src/fs/streams_host.ts
http2 src/fs/streams.ts
http2 src/fs/watchers.ts
http2 src/net/addresses_host.ts
http2 src/net/addresses.ts
http2 src/net/net.ts
http2 src/http/parser.ts
http2 src/http/agent.ts
http2 src/http/host.ts
http2 src/http/node.ts
http2 src/crypto/webcrypto.ts
http2 src/crypto/crypto.ts
http2 src/tls/tls.ts
http2 src/http2/constants.ts
http2 src/http2/hpack.ts
http2 src/http2/protocol.ts
http2 src/http2/session.ts
http2 src/http2/http2.ts
http2 src/http2/compat.ts
internal/http2/util src/buffer/buffer.ts
internal/http2/util src/string_decoder/string_decoder.ts
internal/http2/util src/stream/host.ts
internal/http2/util src/stream/node.ts
internal/http2/util src/stream/tail.ts
internal/http2/util src/fs/fs.ts
internal/http2/util src/fs/streams_host.ts
internal/http2/util src/fs/streams.ts
internal/http2/util src/fs/watchers.ts
internal/http2/util src/net/addresses_host.ts
internal/http2/util src/net/addresses.ts
internal/http2/util src/net/net.ts
internal/http2/util src/http/parser.ts
internal/http2/util src/http/agent.ts
internal/http2/util src/http/host.ts
internal/http2/util src/http/node.ts
internal/http2/util src/crypto/webcrypto.ts
internal/http2/util src/crypto/crypto.ts
internal/http2/util src/tls/tls.ts
internal/http2/util src/http2/constants.ts
internal/http2/util src/http2/hpack.ts
internal/http2/util src/http2/protocol.ts
internal/http2/util src/http2/session.ts
internal/http2/util src/http2/http2.ts
internal/http2/util src/http2/compat.ts
internal/http2/core src/buffer/buffer.ts
internal/http2/core src/string_decoder/string_decoder.ts
internal/http2/core src/stream/host.ts
internal/http2/core src/stream/node.ts
internal/http2/core src/stream/tail.ts
internal/http2/core src/fs/fs.ts
internal/http2/core src/fs/streams_host.ts
internal/http2/core src/fs/streams.ts
internal/http2/core src/fs/watchers.ts
internal/http2/core src/net/addresses_host.ts
internal/http2/core src/net/addresses.ts
internal/http2/core src/net/net.ts
internal/http2/core src/http/parser.ts
internal/http2/core src/http/agent.ts
internal/http2/core src/http/host.ts
internal/http2/core src/http/node.ts
internal/http2/core src/crypto/webcrypto.ts
internal/http2/core src/crypto/crypto.ts
internal/http2/core src/tls/tls.ts
internal/http2/core src/http2/constants.ts
internal/http2/core src/http2/hpack.ts
internal/http2/core src/http2/protocol.ts
internal/http2/core src/http2/session.ts
internal/http2/core src/http2/http2.ts
internal/http2/core src/http2/compat.ts
dgram src/buffer/buffer.ts
dgram src/string_decoder/string_decoder.ts
dgram src/stream/host.ts
dgram src/stream/node.ts
dgram src/stream/tail.ts
dgram src/net/addresses_host.ts
dgram src/net/addresses.ts
dgram src/net/net.ts
dgram src/dgram/dgram.ts
internal/dgram src/buffer/buffer.ts
internal/dgram src/string_decoder/string_decoder.ts
internal/dgram src/stream/host.ts
internal/dgram src/stream/node.ts
internal/dgram src/stream/tail.ts
internal/dgram src/net/addresses_host.ts
internal/dgram src/net/addresses.ts
internal/dgram src/net/net.ts
internal/dgram src/dgram/dgram.ts
[.][.]/common/udp src/buffer/buffer.ts
[.][.]/common/udp src/string_decoder/string_decoder.ts
[.][.]/common/udp src/stream/host.ts
[.][.]/common/udp src/stream/node.ts
[.][.]/common/udp src/stream/tail.ts
[.][.]/common/udp src/net/addresses_host.ts
[.][.]/common/udp src/net/addresses.ts
[.][.]/common/udp src/net/net.ts
[.][.]/common/udp src/dgram/dgram.ts
[.][.]/common/udp tools/harness/udp.ts
[.][.]/common/dns src/buffer/buffer.ts
[.][.]/common/dns tools/harness/dns.ts
[.][.]/common/net tools/harness/net.ts
cluster tools/harness/cluster.ts
internal/test/binding src/dns/dns.ts
internal/test/binding tools/harness/binding.ts
internal/errors src/dns/dns.ts
internal/errors src/internal/host.ts
internal/errors tools/harness/internal_errors.ts
internal/fixed_queue src/internal/host.ts
internal/fixed_queue src/internal/node.ts
internal/priority_queue src/internal/host.ts
internal/priority_queue src/internal/node.ts
internal/validators src/internal/host.ts
internal/validators src/internal/node.ts
module src/fs/fs.ts
module src/module/module.ts
[.][.]/common/internet tools/harness/internet.ts
[.][.]/common/gc tools/harness/gc.ts
[.][.]/common/v8 src/buffer/buffer.ts
[.][.]/common/v8 src/string_decoder/string_decoder.ts
[.][.]/common/v8 src/stream/host.ts
[.][.]/common/v8 src/stream/node.ts
[.][.]/common/v8 src/stream/tail.ts
[.][.]/common/v8 src/v8/v8.ts
[.][.]/common/v8 tools/harness/v8.ts
[.][.]/common/measure-memory tools/harness/measure_memory.ts
[.][.]/common/wpt tools/harness/wpt.ts
"

# The harness, which stands on everything above it.
#
# `src/test/test.ts` (`node:test`) is *not* here: it declares a top-level
# `function test(...)`, which is the name several of Node's own test files give
# their local helper (`test-buffer-tostring-rangeerror.js`,
# `test-buffer-constructor-node-modules-paths.js`, `test-string-decoder.js`),
# and two top-level declarations of one name are a compile error in a single
# Zun program. It is in CONDITIONAL_FILES above instead, under the names it
# provides, so only a test that actually requires it gets it.
HARNESS_FILES="
tools/harness/common.ts
"

obj_of() { printf '%s\n' "$MODULE_SPECS" | awk -v m="$1" '$1 == m { print $2 }'; }
canon_of() { printf '%s\n' "$MODULE_SPECS" | awk -v m="$1" '$1 == m { print $3 }'; }

# Does the test require `<module>` (bare or `node:`-prefixed)? Single quotes
# only, which is exactly what the rewriting rules above match — if that ever
# grows, this grows with it, and until then a double-quoted require fails the
# unresolved-require check at the end rather than silently losing a module.
#
# A plain name is tested in-shell against the source read once (a `grep` per
# conditional file cost ~3 s per bundle on Windows); a name written as a regex
# (`[^']*common/tmpdir`) still goes through grep.
SRC_TEXT="$(<"$SRC")"
module_required() {
  case "$SRC_TEXT" in
    *"require('$1')"*|*"require('node:$1')"*|*"require('$1.js')"*) return 0;;
    # Already-rewritten source names the module object itself. That is what
    # a worker's `eval: true` text looks like: it sat inside a template string
    # of the parent test, so the parent's bundling rewrote its `require` lines
    # too, and the worker's bundle then has to carry what they now name.
    *"__node_$1."*|*"__node_$1;"*|*"__node_$1)"*) return 0;;
  esac
  return 1
}
requires_module() {
  case "$1" in
    *[][*?\\]*) grep -Eq "require\('(node:)?$1(\.js)?'\)" "$SRC";;
    *) module_required "$1";;
  esac
}

# ---------------------------------------------------------------------------
# Destructuring a module object (https://github.com/UrubuCode/zun/issues/34)
# ---------------------------------------------------------------------------
#
# A top-level destructuring binding is invisible to every function in the
# program:
#
#     const ns = { sep: "/" };
#     const { sep } = ns;
#     console.log(sep);                 // "/"
#     function f() { console.log(sep); }
#     f();                              // ReferenceError
#
# and `const { sep } = require('path')` is how Node's tests spell half of their
# imports, so a test that uses such a name inside *any* function fails with a
# ReferenceError that has nothing to do with what it is testing
# (`test-fs-make-callback.js` is one line of `${tmpdir.path}${sep}` inside a
# helper).
#
# A member read of the same object is visible everywhere, so the pattern is
# rewritten into one binding per name, on one line so that every later line
# keeps its number:
#
#     const { a, b: c } = __node_path;  ->  const a = __node_path.a; const c = __node_path.b;
#
# The right-hand side has to be a **bare reference** -- an identifier, or an
# identifier followed by a member path (`__node_fs.promises`, which is how
# `require('fs').promises` lands, or `fs.promises` through the test's own
# alias) -- and every entry in the brace list has to be a plain name or a
# `name: alias` pair. That is what makes the split safe: a bare reference is
# read the same way either side of the rewrite. A call, an `await`, a default,
# a rest element or a nested pattern is left exactly as written, because the
# point is to dodge one engine bug rather than to reimplement destructuring.
#
# This runs after the whole $REWRITE program, so it sees the module objects the
# `require` rules have already substituted in.
# Engine workaround: a derived class cannot introduce an instance field
# (https://github.com/UrubuCode/zun/issues/77) -- `class T extends Readable {
# constructor() { super(); this.n = 0; } }` is `no field or setter 'n' on this
# type`, because field inference from `this.x = ...` is gated on the class
# having no base. A *declared* field works, so for every `class X extends Y {`
# in the test body each `this.<name>` the class reads or writes (other than a
# call) and does not already declare is declared as a bare field (`n;`) right after the opening brace.
#
# A name the inlined library declares as a member anywhere (`_read`,
# `readable`, `destroyed`, ...) is skipped: redeclaring it in the subclass would
# shadow the base's accessor or field. The list is in $LIB_MEMBERS (one name a
# line). Line numbers do not move: the declarations share the brace's line.
DECLARE_DERIVED_FIELDS='
  my %lib;
  if (open(my $fh, "<", $ENV{LIB_MEMBERS})) { while (<$fh>) { chomp; $lib{$_} = 1; } close($fh); }
  my (%base, %mem);
  if (open(my $fh, "<", "$ENV{LIB_MEMBERS}.classes")) {
    while (<$fh>) {
      chomp; my ($k, $c, $v) = split /\t/;
      if ($k eq "E") { $base{$c} = $v // ""; } elsif (defined $v) { $mem{$c}{$v} = 1; }
    }
    close($fh);
  }
  my $src = do { local $/; <STDIN> };
  my @edits;
  while ($src =~ /\bclass\s+[A-Za-z_\$][\w\$]*\s+extends\s+([A-Za-z_\$][\w\$.]*)\s*\{/g) {
    my $open = pos($src) - 1;
    # Over a run-time value the fields are made as they are assigned.
    next if $1 =~ /^__node_stream\./;
    # A base that is a library class: skip only the members of its chain. Any other
    # base (a test class, a member expression) skips every library member name.
    my $skip = \%lib;
    if (exists $base{$1}) {
      my (%chain, %hops); my $b = $1;
      while ($b ne "" && exists $base{$b} && !$hops{$b}++) {
        $chain{$_} = 1 for keys %{ $mem{$b} || {} };
        $b = $base{$b};
      }
      $skip = \%chain if $b eq "";
    }
    my ($depth, $i, $len) = (0, $open, length($src));
    for (; $i < $len; $i++) {
      my $c = substr($src, $i, 1);
      if ($c eq "{") { $depth++; }
      elsif ($c eq "}") { $depth--; last if $depth == 0; }
    }
    my $body = substr($src, $open + 1, $i - $open - 1);
    my (%seen, @names);
    while ($body =~ /\bthis\.([A-Za-z_\$][\w\$]*)(?!\s*\(|[\w\$])/g) {
      my $n = $1;
      next if $seen{$n}++ || $skip->{$n};
      next if $body =~ /^\s*(?:static\s+|async\s+|get\s+|set\s+|\*\s*)*\Q$n\E\s*[(=;:]/m;
      push @names, $n;
    }
    push @edits, [$open + 1, " " . join(" ", map { "$_;" } @names)] if @names;
    pos($src) = $open + 1;
  }
  # A class without a base declares the fields it assigns.
  while ($src =~ /\bclass(?:\s+(?!extends\b)[A-Za-z_\$][\w\$]*)?\s*\{/g) {
    my $open = pos($src) - 1;
    my ($depth, $i, $len) = (0, $open, length($src));
    for (; $i < $len; $i++) {
      my $c = substr($src, $i, 1);
      if ($c eq "{") { $depth++; }
      elsif ($c eq "}") { $depth--; last if $depth == 0; }
    }
    my $body = substr($src, $open + 1, $i - $open - 1);
    my (%seen, @names);
    while ($body =~ /\bthis\.([A-Za-z_\$][\w\$]*)\s*(?:=(?!=)|\+\+|--|[-+]=)/g) {
      my $n = $1;
      next if $seen{$n}++;
      next if $body =~ /^\s*(?:static\s+|async\s+|get\s+|set\s+|\*\s*)*\Q$n\E\s*[(=;:]/m;
      push @names, $n;
    }
    push @edits, [$open + 1, " " . join(" ", map { "$_: any;" } @names)] if @names;
    pos($src) = $open + 1;
  }
  for my $e (sort { $b->[0] <=> $a->[0] } @edits) { substr($src, $e->[0], 0) = $e->[1]; }
  print $src;
'

# A closure that reads a block-scoped `const` declared *after* it, or inside
# that `const`'s own initializer, sees `undefined` in this engine
# (https://github.com/UrubuCode/zun/issues/147,
# https://github.com/UrubuCode/zun/issues/103):
#
#     const fn = () => clearImmediate(immediate);
#     const immediate = setImmediate(fn);   // fn sees undefined
#
# while a `let` declared *before* the closure and assigned afterwards is seen.
# So each indented `const NAME =` whose name is read earlier in its own block,
# or in its own multi-line initializer, becomes `NAME =`, and `let NAME: any;`
# is prepended to the first statement of that block that mentions it. Line
# numbers do not move. Top-level bindings are module globals and already work,
# so only indented declarations are touched.
HOIST_FORWARD_CONSTS='
  my @l = <STDIN>;
  for (my $i = 0; $i < @l; $i++) {
    next unless $l[$i] =~ /^(\s+)const\s+([A-Za-z_\$][\w\$]*)\s*(?::\s*any\s*)?=(?!=)/;
    my ($ind, $name, $head) = ($1, $2, length($&));
    my $first = -1;
    for (my $j = $i - 1; $j >= 0; $j--) {
      my $t = $l[$j];
      next if $t =~ m{^\s*(?://.*)?$};
      $t =~ s{\s//.*}{};
      $t =~ /^(\s*)/;
      last if length($1) < length($ind);
      $first = $j if $t =~ /(?<![.\w\$])\Q$name\E(?![\w\$])/;
    }
    if ($first < 0) {
      # The own initializer, which may span the deeper-indented lines below.
      my $self = substr($l[$i], $head) =~ /(?<![.\w\$])\Q$name\E(?![\w\$])/;
      for (my $j = $i + 1; !$self && $j < @l; $j++) {
        next if $l[$j] =~ /^\s*$/;
        $l[$j] =~ /^(\s*)/;
        last if length($1) <= length($ind);
        $self = 1 if $l[$j] =~ /(?<![.\w\$])\Q$name\E(?![\w\$])/;
      }
      # A hoisted `function` declaration later in the block that reads it.
      my $infn = 0;
      for (my $j = $i + 1; !$self && $j < @l; $j++) {
        next if $l[$j] =~ /^\s*$/;
        $l[$j] =~ /^(\s*)/;
        last if length($1) < length($ind);
        if (length($1) == length($ind)) { $infn = $l[$j] =~ /^\s*(?:async\s+)?function\b/; }
        $self = 1 if $infn && $l[$j] =~ /(?<![.\w\$])\Q$name\E(?![\w\$])/;
      }
      next unless $self;
      $first = $i;
    }
    my $cut = $first;
    while ($cut > 0) { $l[$cut] =~ /^(\s*)/; last if $l[$cut] !~ /^\s*(?:$|[}\])?:.&|+,])/ && length($1) <= length($ind); $cut--; }
    $l[$i] =~ s/^(\s+)const\s+([A-Za-z_\$][\w\$]*)\s*(?::\s*any\s*)?=/$1$2 =/;
    $l[$cut] =~ s/^(\s*)/$1let $name: any; /;
  }
  print @l;
'

# SELF_EXPORTS. A bundle is one program, so a test's top-level
# `const spawn = __node_child_process.spawn;` lands in the same scope as the
# inlined `function spawn` that `__node_child_process` exports as `spawn` (or
# `spawn: spawn`). The engine resolves both to the one binding, the `const`,
# and the module object literal built earlier in the file then reads it inside
# its temporal dead zone (`Cannot access 'spawn' before initialization`). When
# the name is one the inlined modules declare at top level and export as
# themselves (`selfx`, computed at emit time) and the binding reads that same
# key off a `__node_*` object, the two are the same value, so the test's
# binding is dropped and the inlined declaration serves it. The line is kept
# (blank) so every later line keeps its number.
UNPACK_MODULE_DESTRUCTURING='
# A pattern that spans lines (`const {` ... `} = os.constants.priority;`) is
# buffered and joined; the rewrite is printed on its first line and every
# other buffered line becomes empty, so later line numbers do not move.
function flush_pending(   k) {
  for (k = 1; k <= pending_n; k++) print pending[k];
  pending_n = 0;
}
pending_n > 0 {
  pending[++pending_n] = $0;
  if ($0 ~ /[{]/ || pending_n > 64) { flush_pending(); next; }
  if ($0 !~ /[}]/) next;
  joined = "";
  for (k = 1; k <= pending_n; k++) joined = joined " " pending[k];
  r = unpack(joined);
  if (r == "") { flush_pending(); next; }
  print r;
  for (k = 2; k <= pending_n; k++) print "";
  pending_n = 0;
  next;
}
/^[[:space:]]*(const|let|var)[[:space:]]*\{[^{}]*$/ {
  pending_n = 1; pending[1] = $0; next;
}
{
  if (selfalias($0)) { print ""; next; }
  r = unpack($0);
  if (r != "") print r; else print $0;
}
END { flush_pending(); }
#
# A `.../promises` module never qualifies: its `setTimeout` shares the name of
# another function, the callback one.
function selfexported(name, obj) {
  if (obj ~ /_promises$/) return 0;
  return obj ~ /^__node_[A-Za-z0-9_]*$/ && index(selfx, " " name " ") > 0;
}
# `const spawn = __node_child_process.spawn;` for a self-exported `spawn`.
function selfalias(line,   lhs, rhs, robj, rkey) {
  if (line !~ /^[[:space:]]*(const|let|var)[[:space:]]+[A-Za-z_$][A-Za-z0-9_$]*[[:space:]]*=[[:space:]]*__node_[A-Za-z0-9_]*\.[A-Za-z_$][A-Za-z0-9_$]*[[:space:]]*;[[:space:]]*$/) return 0;
  lhs = line; sub(/^[[:space:]]*(const|let|var)[[:space:]]+/, "", lhs); sub(/[[:space:]]*=.*$/, "", lhs);
  rhs = line; sub(/^.*=[[:space:]]*/, "", rhs); sub(/[[:space:]]*;[[:space:]]*$/, "", rhs);
  robj = rhs; sub(/\..*$/, "", robj);
  rkey = rhs; sub(/^[^.]*\./, "", rkey);
  return lhs == rkey && selfexported(lhs, robj);
}
function unpack(line,   kw, obj, inner, count, parts, out, ok, i, entry, key, name, dropped) {
  if (line ~ /^[[:space:]]*(const|let|var)[[:space:]]*\{[^{}]*\}[[:space:]]*=[[:space:]]*[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z0-9_$]+)*[[:space:]]*;[[:space:]]*$/) {
    kw = line; sub(/^[[:space:]]*/, "", kw); sub(/[[:space:]].*$/, "", kw);
    obj = line; sub(/^.*=[[:space:]]*/, "", obj); sub(/[[:space:]]*;[[:space:]]*$/, "", obj);
    inner = line; sub(/^[^{]*\{/, "", inner); sub(/\}[^}]*$/, "", inner);
    count = split(inner, parts, ",");
    out = ""; ok = 1; dropped = 0;
    for (i = 1; i <= count; i++) {
      entry = parts[i];
      gsub(/^[[:space:]]+/, "", entry); gsub(/[[:space:]]+$/, "", entry);
      if (entry == "") continue;
      if (entry == "__zunMessageChannel") { dropped = 1; continue; }
      if (entry ~ /^[A-Za-z_$][A-Za-z0-9_$]*$/) {
        # A canonical class binding of this module object (`Readable` of
        # `__node_stream`) is already the bundle-level class: redeclaring it
        # as a property read would shadow the class with an `any` value. The
        # one-line spelling is dropped by the require rewrite; this is the
        # same rule for a pattern that spans lines.
        if (index("," canon_of(obj) ",", "," entry ",") > 0) { out = out ";"; continue; }
        if (selfexported(entry, obj)) { dropped = 1; continue; }
        out = out kw " " entry " = " obj "." entry "; ";
      } else if (entry ~ /^[A-Za-z_$][A-Za-z0-9_$]*[[:space:]]*:[[:space:]]*[A-Za-z_$][A-Za-z0-9_$]*$/) {
        key = entry; sub(/[[:space:]]*:.*$/, "", key);
        name = entry; sub(/^[^:]*:[[:space:]]*/, "", name);
        out = out kw " " name " = " obj "." key "; ";
      } else { ok = 0; break; }
    }
    if (ok == 1 && out != "") return out;
    if (ok == 1 && dropped == 1) return " ";
  }
  # Any other right-hand side, at the top level only (column 0, which is where
  # a bundled test body puts its top-level statements): the value is
  # evaluated once into a plain top-level binding, which functions *can* see,
  # and the names are read off it. `const { port1, port2 } = new
  # MessageChannel();` is the corpus-wide case: worker_threads tests read the
  # ports inside function declarations.
  if (line ~ /^(const|let|var)[[:space:]]*\{[^{}]*\}[[:space:]]*=[^{}]*;[[:space:]]*$/) {
    kw = line; sub(/[[:space:]].*$/, "", kw); sub(/\{.*$/, "", kw);
    obj = line; sub(/^[^}]*\}[[:space:]]*=[[:space:]]*/, "", obj); sub(/[[:space:]]*;[[:space:]]*$/, "", obj);
    inner = line; sub(/^[^{]*\{/, "", inner); sub(/\}.*$/, "", inner);
    count = split(inner, parts, ",");
    tmp = "__zunUnpack" NR;
    out = "const " tmp " = " obj "; "; ok = 1; names = 0;
    for (i = 1; i <= count; i++) {
      entry = parts[i];
      gsub(/^[[:space:]]+/, "", entry); gsub(/[[:space:]]+$/, "", entry);
      if (entry == "" || entry == "__zunMessageChannel") continue;
      if (entry ~ /^[A-Za-z_$][A-Za-z0-9_$]*$/) {
        out = out kw " " entry " = " tmp "." entry "; "; names++;
      } else if (entry ~ /^[A-Za-z_$][A-Za-z0-9_$]*[[:space:]]*:[[:space:]]*[A-Za-z_$][A-Za-z0-9_$]*$/) {
        key = entry; sub(/[[:space:]]*:.*$/, "", key);
        name = entry; sub(/^[^:]*:[[:space:]]*/, "", name);
        out = out kw " " name " = " tmp "." key "; "; names++;
      } else { ok = 0; break; }
    }
    if (ok == 1 && names > 0) return out;
  }
  return "";
}
function canon_of(obj,   n, pairs, i, eq) {
  n = split(CANONS, pairs, ";");
  for (i = 1; i <= n; i++) {
    eq = index(pairs[i], "=");
    if (eq > 0 && substr(pairs[i], 1, eq - 1) == obj) return substr(pairs[i], eq + 1);
  }
  return "";
}
'

# ---------------------------------------------------------------------------
# A top-level `return`
# ---------------------------------------------------------------------------
#
# CommonJS runs a module body inside a function wrapper, so a top-level
# `return` is legal in a Node test, and it is how a dozen of them spell an
# early `common.skip`:
#
#     if (common.isWindows) { common.skip('...'); return; }
#
# A bundle is one *program*, where the parser rejects that outright -- the test
# then fails on a parse error rather than on whatever it is really about, or,
# as with the seven `fs` files that open this way, rather than skipping
# cleanly. So the test body -- and only the body, never the inlined modules --
# is wrapped in a function of its own when the source has such a `return`.
#
# The wrapper is conditional rather than unconditional on purpose: it turns
# every top-level declaration in the test into a function-local one. That is
# the scope CommonJS gives them, but it is *not* the scope the rest of this
# bundler's rewriting assumes (a deleted `const assert = require('assert')`
# resolves to the inlined top-level binding either way, but a test whose own
# declaration shadows an inlined name behaves differently inside a function),
# so a file that does not need the wrapper does not get it.
#
# The test is lexical, in two parts. First, a bare `return;` at an
# indentation shallow enough to be top-level in a Node test file: Node's style
# indents a nested `return` by at least four spaces inside a function, and the
# `if (...) { ...; return; }` skips above are at two. Second, any `return`
# (`return child();` inside a top-level `switch`, `return process.exit(100);`
# inside an `if`) none of whose enclosing blocks -- tracked by indentation --
# opens a function: a `function`, an arrow, a method (computed names
# included), or a call's argument list.
TOPLEVEL_RETURN_AWK='
function indent(s) { match(s, /^[ ]*/); return RLENGTH }
{
  line = $0
  if (line ~ /^[ ]*(\/\/|\*|\/\*)/ || line ~ /^[ ]*$/) next
  ind = indent(line)
  # Close every opener at this indentation or deeper.
  carried = 0
  while (n > 0 && ind <= ind_of[n] && line !~ /^[ ]*(case |default:)/) {
    # `}) {` closing a multi-line signature continues that opener.
    if (ind == ind_of[n] && line ~ /^[ ]*[})\]]/ && fn_of[n]) carried = 1
    n--
  }
  while (n > 0 && ind < ind_of[n]) n--
  if (line ~ /^[ ]*(case [^:]*:[ ]*)?return([ ;(]|$)/) {
    inside = 0
    for (k = 1; k <= n; k++) if (fn_of[k]) inside = 1
    if (!inside) { print 1; exit }
  }
  if (line ~ /[{:][ ]*$/ || line ~ /=>[ ]*\(?[ ]*$/ || line ~ /[(,][ ]*$/) {
    fn = carried
    if (line ~ /function[ *]*[A-Za-z0-9_$]*[ ]*\(/ || line ~ /=>/) fn = 1
    else if (line ~ /^[ ]*(async[ ]+)?(static[ ]+)?(get[ ]+|set[ ]+)?\*?(\[.*\]|[A-Za-z0-9_$]+)[ ]*\([^)]*\)[ ]*\{[ ]*$/ && line !~ /^[ ]*(if|for|while|switch|catch|with)[ ]*\(/) fn = 1
    else if (line ~ /[(,][ ]*$/) fn = 1
    n++; ind_of[n] = ind; fn_of[n] = fn
  }
}
'
# The scan reads the source from before code fixtures were spliced in: their
# `return`s sit at column 0 inside an IIFE, which the indentation-based scan
# would take for top-level returns of the test.
if grep -Eq '^[[:space:]]{0,3}return[[:space:]]*;' "$PRE_SPLICE_SRC" \
   || [ -n "$(awk "$TOPLEVEL_RETURN_AWK" "$PRE_SPLICE_SRC")" ]; then
  WRAP_BODY=1
else
  WRAP_BODY=0
fi
# Engine workaround (zun#94): a top-level `let` that a function declaration
# reassigns splits into two bindings, one for function declarations and one
# for module code and arrows (test-readline-keys.js: `let keys = []`, reset in
# `addTest`, pushed by a `keypress` arrow). And zun#81: a bare top-level
# `{ ... }` block is flattened into module scope, so a closure in a later
# block that reads `rl` resolves to an earlier block's `rl`
# (test-readline-interface.js' `_wordLeft` block). Inside a function neither
# happens, so every CommonJS readline body is wrapped. Only for the readline
# corpus, so every other bundle stays byte-identical; not for `.mjs`, whose
# top-level `await` cannot move into a plain function. Wrapped, the former
# top-level blocks become function blocks, where a closure reading a `const`
# declared later in the block sees nothing (zun#147), which is what
# HOIST_FORWARD_CONSTS repairs.
if [ "$WRAP_BODY" = 0 ] && [ -z "${ESM_SRC:-}" ] \
   && grep -Eq "require\('(node:)?readline(/promises)?'\)" "$SRC"; then
  WRAP_BODY=1
fi

# The final file list: the always-inlined modules, then the extension-backed
# ones this test actually requires, then the harness.
FILES="$BUNDLE_FILES"
if [ -n "${ZUN_NODE_EXT:-}" ]; then
  FILES="$FILES$EXT_FILES"
fi
while read -r name file; do
  [ -n "${name:-}" ] || continue
  requires_module "$name" || continue
  # One file can be named by several specifiers (`fs` and `fs/promises` are two
  # module objects in one source file), so each is appended at most once.
  case "
$FILES" in *"
$file
"*) continue;; esac
  FILES="$FILES$file
"
done <<EOF_CONDITIONAL
$CONDITIONAL_FILES
EOF_CONDITIONAL

# `node:test`'s `run()` (src/test/run.ts) stands on `child_process` (one child
# per test file) and `fs` (default file discovery), which a bundle that only
# declares tests should not pay for. It is appended when the bundle carries
# src/test/test.ts and the test names `run` at all -- the destructured
# `const { run } = require('node:test')` and the member read `test.run` both
# match -- with the same append-once rule as the loop.
case "
$FILES" in *"
src/test/test.ts
"*)
  # A child launched with a file `--test-reporter-destination` writes its
  # report through `fs` (src/bin/zun-node-run.rs sets ZUN_NODE_TEST_FS).
  if [ -n "${ZUN_NODE_TEST_FS:-}" ] || printf '%s' "$SRC_TEXT" | grep -Eq '(^|[^A-Za-z0-9_$.])run([^A-Za-z0-9_$]|$)|[.]run[(]'; then
    for required in src/buffer/buffer.ts src/string_decoder/string_decoder.ts src/stream/host.ts src/stream/node.ts src/stream/tail.ts         src/child_process/child_process.ts src/fs/fs.ts src/fs/streams_host.ts src/fs/streams.ts src/fs/watchers.ts src/test/run.ts; do
      case "
$FILES" in *"
$required
"*) continue;; esac
      FILES="$FILES$required
"
    done
  fi;;
esac

# A forked child (`ZUN_NODE_IPC` set by `child_process.fork` in the parent)
# talks back through `process.send`, which `child_process.ts` installs when it
# loads -- so it is appended even to a child script that never requires the
# module (`fixtures/child-process-spawn-node.js` and friends).
if [ -n "${ZUN_NODE_EXT:-}" ] && [ -n "${ZUN_NODE_IPC:-}" ]; then
  for required in src/buffer/buffer.ts src/string_decoder/string_decoder.ts src/stream/host.ts src/stream/node.ts src/stream/tail.ts       src/child_process/child_process.ts; do
    case "
$FILES" in *"
$required
"*) continue;; esac
    FILES="$FILES$required
"
  done
fi

# `process.stdin` is a stream over the I/O loop that `child_process.ts` builds
# (its pipes are the same machinery), so a script that names it carries it.
if [ -n "${ZUN_NODE_EXT:-}" ]; then
  case "$SRC_TEXT" in *process.stdin*|*openStdin*)
    for required in src/buffer/buffer.ts src/string_decoder/string_decoder.ts src/stream/host.ts src/stream/node.ts src/stream/tail.ts src/child_process/child_process.ts; do
      case "
$FILES" in *"
$required
"*) continue;; esac
      FILES="$FILES$required
"
    done;;
  esac
fi

# The web streams (src/web/streams.ts), in a script that names one. With them,
# `zlib` for the two compressing ones and the ports a transferred stream uses.
WANTS_WEB_STREAMS=no
if printf '%s' "$SRC_TEXT" | grep -Eq '(Readable|Writable|Transform|Compression|Encoder|Decoder)Stream([^A-Za-z]|$)|QueuingStrategy|internal/(webstreams|blob)|stream/web|stream/consumers|(^|[^A-Za-z0-9_.])(Blob|File)([^A-Za-z0-9_]|\$)|openAsBlob|ObjectURL|[.](toWeb|fromWeb)[^A-Za-z]'; then
  WANTS_WEB_STREAMS=yes
  WEB_FILES="src/buffer/buffer.ts src/string_decoder/string_decoder.ts src/stream/host.ts src/stream/node.ts src/stream/tail.ts"
  if [ -n "${ZUN_NODE_EXT:-}" ]; then
    case "$SRC_TEXT" in *ompressionStream*) WEB_FILES="$WEB_FILES src/zlib/zlib.ts";; esac
  fi
  # A stream that is transferred goes on over a pair of ports.
  if [ -n "${ZUN_NODE_EXT:-}" ]; then
    case "$SRC_TEXT" in *structuredClone*|*postMessage*|*MessageChannel*|*kTransfer*) WEB_FILES="$WEB_FILES src/worker_threads/worker_threads.ts";; esac
  fi
  for required in $WEB_FILES src/web/streams_host.ts src/web/streams.ts src/web/blob_host.ts src/web/blob.ts; do
    case "
$FILES" in *"
$required
"*) continue;; esac
    FILES="$FILES$required
"
  done
fi

# `navigator`, with its locks; and the two base64 functions, which the engine's
# own take for lenient.
if printf '%s' "$SRC_TEXT" | grep -Eq '(^|[^A-Za-z0-9_])([nN]avigator|LockManager)([^A-Za-z0-9_]|$)|internal/(navigator|locks)'; then
  FILES="$FILES
src/web/navigator_host.ts
src/web/navigator.ts
"
fi
if printf '%s' "$SRC_TEXT" | grep -Eq '(^|[^A-Za-z0-9_.])(atob|btoa)[(]'; then
  case "
$FILES" in *"
src/buffer/buffer.ts
"*) ;; *) FILES="${FILES}src/buffer/buffer.ts
";; esac
fi

# `globalThis.crypto.subtle` is this library's (src/crypto/webcrypto.ts), also in
# a script that never requires `crypto`.
if [ -n "${ZUN_NODE_EXT:-}" ]; then
  case "$SRC_TEXT" in *subtle*)
    for required in src/buffer/buffer.ts src/string_decoder/string_decoder.ts src/stream/host.ts src/stream/node.ts src/stream/tail.ts src/crypto/webcrypto.ts src/crypto/crypto.ts; do
      case "
$FILES" in *"
$required
"*) continue;; esac
      FILES="$FILES$required
"
    done;;
  esac
fi

# `fixtures.readSync` (tools/harness/common.ts) reads through `node:fs`, which
# a test calling only that helper never requires: the module is appended when
# the bundle runs with the extension, with the append-once rule.
if [ -n "${ZUN_NODE_EXT:-}" ]; then
  case "$SRC_TEXT" in *fixtures.readSync*)
    for required in src/buffer/buffer.ts src/string_decoder/string_decoder.ts src/stream/host.ts src/stream/node.ts src/stream/tail.ts         src/fs/fs.ts src/fs/streams_host.ts src/fs/streams.ts src/fs/watchers.ts; do
      case "
$FILES" in *"
$required
"*) continue;; esac
      FILES="$FILES$required
"
    done;;
  esac
fi

# `common.spawnPromisified` (tools/harness/common.ts) spawns through
# `child_process`, which a test calling only that helper never requires: the
# module is appended for any test that names it, with the append-once rule.
# `common.childShouldThrowAndAbort` (the `…-abort-on-uncaught-*` corpus) execs
# the test again the same way.
case "$SRC_TEXT" in *spawnPromisified*|*childShouldThrowAndAbort*)
  for required in src/buffer/buffer.ts src/string_decoder/string_decoder.ts src/stream/host.ts src/stream/node.ts src/stream/tail.ts \
      src/child_process/child_process.ts; do
    case "
$FILES" in *"
$required
"*) continue;; esac
    FILES="$FILES$required
"
  done;;
esac

# The `module` corpus always carries the resolver and the file system under it,
# whether or not the test in hand spells `require('module')`; see
# ZUN_NODE_REQUIRE above. The append-once rule is the loop's.
if [ -n "${ZUN_NODE_REQUIRE:-}" ]; then
  for required in src/fs/fs.ts src/module/module.ts; do
    case "
$FILES" in *"
$required
"*) continue;; esac
    FILES="$FILES$required
"
  done
fi

# The global `performance`.
#
# `performance` is a *global* in Node, so a test can reach it without ever
# writing `require('perf_hooks')` -- `test-performance-many-marks.js` does
# nothing else. The engine's prelude has a `performance` of its own with a
# single method, so such a test compiles and then fails on the second method it
# calls; the CONDITIONAL_FILES entry above cannot help it, because that gate is
# the `require` call. One in-shell substring test over the source already read
# therefore appends the module for any test that mentions `performance` or one
# of the `Performance*` classes, with the same append-once rule as the loop.
case "$SRC_TEXT" in *erformance*)
  case "
$FILES" in
    *"
src/perf_hooks/perf_hooks.ts
"*) :;;
    *) FILES="${FILES}src/perf_hooks/perf_hooks.ts
";;
  esac;;
esac

# The message-port globals.
#
# `MessageChannel`, `MessagePort`, `MessageEvent` and `BroadcastChannel` are
# *globals* in Node, so a test can reach them without ever writing
# `require('worker_threads')` -- `test-messagechannel.js` and
# `test-worker-message-event.js` do nothing else. The engine's prelude has a
# `MessageChannel` of its own (two dynamic objects delivering `{ data }` to
# `onmessage`, crates/zun_prelude/builtin/async.zun), so such a test compiles
# and then fails on the first member the real class has and that one does
# not; the CONDITIONAL_FILES entry above cannot help it, because that gate is
# the `require` call. One in-shell substring test over the source already
# read therefore appends the module for any test that mentions one of the
# four names (or constructs a `Worker`, which is how a worker's `eval: true`
# text spells it once the parent's bundling has rewritten its `require`), with
# the same append-once rule as the loop.
#
# `$WANTS_WORKER_THREADS` is the same decision, kept for the rewrite rules
# below: the `MessageChannel` rename and the `onmessage` rewrite are emitted
# for exactly the bundles that contain this module and for no others.
WANTS_WORKER_THREADS=no
case "$SRC_TEXT" in *MessageChannel*|*MessagePort*|*MessageEvent*|*BroadcastChannel*|*"new Worker("*) WANTS_WORKER_THREADS=yes;; esac
if requires_module "worker_threads"; then WANTS_WORKER_THREADS=yes; fi
if [ "$WANTS_WORKER_THREADS" = yes ]; then
  case "
$FILES" in
    *"
src/worker_threads/worker_threads.ts
"*) :;;
    *) FILES="${FILES}src/worker_threads/worker_threads.ts
";;
  esac
fi

# The script of a worker (`ZUN_NODE_WORKER` set by `new Worker` in the parent)
# may never mention worker_threads, but it is the module that connects back to
# the parent: without it the worker is not `'online'` until it exits.
if [ -n "${ZUN_NODE_EXT:-}" ] && [ -n "${ZUN_NODE_WORKER:-}" ]; then
  case "
$FILES" in
    *"
src/worker_threads/worker_threads.ts
"*) ;;
    *) FILES="${FILES}src/worker_threads/worker_threads.ts
";;
  esac
fi

# A real `Worker` is a child Zun process started through `child_process.spawn`
# (see "The Worker process" in src/worker_threads/worker_threads.ts), so a
# bundle that carries worker_threads and runs with the native extension also
# carries child_process and src/worker_threads/host.ts, the file that hands
# `spawn` to the module. Without the extension neither is appended, and
# `new Worker(...)` reports that it cannot start.
if [ -n "${ZUN_NODE_EXT:-}" ]; then
  case "
$FILES" in
    *"
src/worker_threads/worker_threads.ts
"*)
      for required in src/buffer/buffer.ts src/string_decoder/string_decoder.ts src/stream/host.ts src/stream/node.ts src/stream/tail.ts src/child_process/child_process.ts src/worker_threads/host.ts; do
        case "
$FILES" in *"
$required
"*) continue;; esac
        FILES="$FILES$required
"
      done;;
  esac
fi

# The global `console`.
#
# `src/console/console.ts` is in BUNDLE_FILES because `console` is a *global* in
# Node and the engine's own prelude `console` has only five of its nineteen
# methods (and a call to any other is a compile error, not a missing method), so
# every bundle needs the real one. The two bindings that shadow the prelude are
# in `src/console/global.ts`, split off for the same reason
# `src/test/test.ts` is conditional: `test-console-table.js` and
# `test-console-log-throw-primitive.js` declare their own top-level
# `const console = new Console(...)`, and two top-level declarations of one name
# are a compile error in a single Zun program. Such a test keeps its own
# binding (renamed, see below) and the global file is left out.
OWN_CONSOLE=no
if grep -Eq "^[[:space:]]*(const|let|var)[[:space:]]+console[[:space:]]*=" "$SRC"; then
  OWN_CONSOLE=yes
else
  FILES="${FILES}src/console/global.ts
"
fi

FILES="$FILES$HARNESS_FILES"

# `common.hasCrypto`.
#
# The flag has to track what this bundle contains rather than what the library
# can do, and the decision is only known after the conditional loop above has
# run -- so `tools/harness/crypto_flag.ts` sets it *after* the harness, which
# is the one position later than `common.ts`' own declaration. See that file.
case "
$FILES" in
  *"
src/crypto/crypto.ts
"*) FILES="${FILES}tools/harness/crypto_flag.ts
";;
esac

# ---------------------------------------------------------------------------
# Build the sed program that rewrites the test body.
# ---------------------------------------------------------------------------
# `$LATE` collects the rules that must be the *last* in the sed program: the
# body-wide alias renames, which may only run once every `require(...)` call
# has been rewritten. The loop below runs in a pipeline subshell, so a file is
# the only way to carry them out of it.
REWRITE="$(mktemp)"
LATE="$(mktemp)"
trap 'rm -f "$REWRITE" "$LATE" ${ESM_SRC:+"$ESM_SRC"}' EXIT

# Every per-module rule below matches only that module's own `require(...)`
# call, so a module the test never requires contributes nothing;
# `module_required` (defined with `requires_module` above) skips it with an
# in-shell string test. The rule generation spawns `sed`, `sort` and `tr` per
# module, which costs ~0.6 s each on Windows and made the bundler, not the
# engine, the slowest step of every tracker run.

{
  # Strip the CommonJS strict-mode pragma: the bundle is one program and the
  # inlined modules are not written against it.
  printf "s/^'use strict';[[:space:]]*$//\n"
  printf 's/^"use strict";[[:space:]]*$//\n'
  # `[].slice.call(arguments)`: a method read off an array literal is
  # `type Array has no fields` (https://github.com/UrubuCode/zun/issues/17).
  # `Array.from(arguments)` is the same copy (test-timers-args.js).
  printf 's/\\[\\]\\.slice\\.call(arguments)/Array.from(arguments)/g\n'
  # `eval('%%OptimizeFunctionOnNextCall(f)')` and friends are V8 natives
  # syntax (`--allow-natives-syntax`): optimisation hints with no observable
  # effect, and `eval` of a string is refused by this engine. They become
  # `undefined` (test-timers-now.js, test-timers-fast-calls.js).
  printf "s/eval('%%[A-Za-z]*([^()']*)')/undefined/g\n"

  # `../common` and `../common/fixtures` are bound by the harness itself.
  printf "s#^\\(const\\|let\\|var\\)[[:space:]]\\{1,\\}common[[:space:]]*=[[:space:]]*require('\\.\\./common')[[:space:]]*;[[:space:]]*\$##\n"
  # `fixtures` is spelled with any relative prefix, as `tmpdir` is below:
  # `test-util-parse-env.js` reaches it as `../../test/common/fixtures`.
  printf "s#^\(const\|let\|var\)[[:space:]]\{1,\}fixtures[[:space:]]*=[[:space:]]*require('[^']*common/fixtures\(\.m\{0,1\}js\)\{0,1\}')[[:space:]]*;[[:space:]]*\$##\n"
  printf "s|^require('\\.\\./common')[[:space:]]*;[[:space:]]*\$||\n"
  printf "s|require('[^']*common/fixtures\(\.m\{0,1\}js\)\{0,1\}')|fixtures|g\n"
  printf "s#^\(const\|let\|var\)[[:space:]]\{1,\}tmpdir[[:space:]]*=[[:space:]]*require('[^']*common/tmpdir\(\.js\)\{0,1\}')[[:space:]]*;[[:space:]]*\$##\n"
  printf "s|require('[^']*common/tmpdir\(\.js\)\{0,1\}')|tmpdir|g\n"
  printf "s|require('\\.\\./common')|common|g\n"

  # A `common` helper handed straight to `Promise.prototype.then` / `.catch` /
  # `.finally` is rewritten to the top-level spelling in
  # tools/harness/common.ts.
  #
  # An object-literal method cannot return a function value in this engine, so
  # `common.mustCall()` answers a `functionBox` -- and `then` drops a box
  # silently, because `promiseThen`'s `callback_arg` accepts only a
  # `Value::Function` (the full explanation is on `__commonMustCall` in that
  # file). The top-level functions hand back the bare wrapper, which `then`
  # does invoke; 21 of the 227 files in the `fs` corpus end in
  # `assert.rejects(...).then(common.mustCall())` and ran *none* of their
  # assertions before this.
  #
  # The rewrite is deliberately scoped to that one position rather than to
  # every `common.mustCall` in the file. The box is not a wart: a bare
  # function reaches `src/domain/domain.ts`' `intercept` and comes back
  # boxed, so `assert.strictEqual(err.domainBound, mustNotCall)` in
  # `test-domain-intercept.js` stops holding -- and a reaction position is
  # exactly where the box is useless, since it is never called at all.
  # `mustCallAtLeast` is listed before `mustCall` so that the longer name
  # wins.
  printf "s|\\.then(common\\.mustCallAtLeast|.then(__commonMustCallAtLeast|g\n"
  printf "s|\\.then(common\\.mustCall|.then(__commonMustCall|g\n"
  printf "s|\\.then(common\\.mustNotCall|.then(__commonMustNotCall|g\n"
  printf "s|\\.then(common\\.mustSucceed|.then(__commonMustSucceed|g\n"
  printf "s|\\.catch(common\\.mustCall|.catch(__commonMustCall|g\n"
  printf "s|\\.catch(common\\.mustNotCall|.catch(__commonMustNotCall|g\n"
  printf "s|\\.finally(common\\.mustCall|.finally(__commonMustCall|g\n"
  # A promise executor is the same position: `new Promise(box)` throws
  # "invalid argument to built-in function" (zun#142);
  # test-runner-root-after-with-refed-handles.js.
  printf "s|new Promise(common\\.mustCall|new Promise(__commonMustCall|g\n"
  # The rejection handler is a reaction too: `.then(common.mustNotCall(),
  # common.mustCall((err) => ...))` -- the shape of every "this promise must
  # reject" check -- has its second argument rewritten once the first one has
  # been (a first argument list with no nested parentheses).
  printf "s|\\(\\.then(__common[A-Za-z]*([^()]*), *\\)common\\.must|\\\\1__commonMust|g\n"

  # `path/posix` and `path/win32` are bound inside path.ts under those names.
  printf "s|require('\\(node:\\)\\{0,1\\}path/posix')|posix|g\n"
  printf "s|require('\\(node:\\)\\{0,1\\}path/win32')|win32|g\n"

  # The classes src/web declares under names the engine's prelude has too:
  # `new X`, `instanceof X` and `extends X` resolve to the prelude's class
  # whatever the name is bound to, so there they are read off `__web`.
  printf '%s\n' "s#\(\(^\|[^A-Za-z0-9_\$.]\)\(new\|instanceof\|extends\)[[:space:]]\{1,\}\)\(Event\|CustomEvent\|EventTarget\|AbortController\|AbortSignal\|DOMException\|TextEncoder\|TextDecoder\)\([^A-Za-z0-9_\$]\|\$\)#\1__web.\4\5#g"
  if [ "$WANTS_WEB_STREAMS" = yes ]; then
    printf '%s\n' "s#\(\(^\|[^A-Za-z0-9_\$.]\)\(new\|instanceof\|extends\)[[:space:]]\{1,\}\)\(ReadableStream\|ReadableStreamDefaultReader\|ReadableStreamBYOBReader\|ReadableStreamBYOBRequest\|ReadableByteStreamController\|ReadableStreamDefaultController\|WritableStream\|WritableStreamDefaultWriter\|WritableStreamDefaultController\|TransformStream\|TransformStreamDefaultController\|ByteLengthQueuingStrategy\|CountQueuingStrategy\|TextEncoderStream\|TextDecoderStream\|CompressionStream\|DecompressionStream\|Blob\|File\)\([^A-Za-z0-9_\$]\|\$\)#\1__web.\4\5#g"
    printf '%s\n' "s#\(^\|[^'\"\`A-Za-z0-9_\$.]\)\(ReadableStream\|ReadableStreamDefaultReader\|ReadableStreamBYOBReader\|ReadableStreamBYOBRequest\|ReadableByteStreamController\|ReadableStreamDefaultController\|WritableStream\|WritableStreamDefaultWriter\|WritableStreamDefaultController\|TransformStream\|TransformStreamDefaultController\|ByteLengthQueuingStrategy\|CountQueuingStrategy\|TextEncoderStream\|TextDecoderStream\|CompressionStream\|DecompressionStream\|Blob\|File\)\.\([A-Za-z]\)#\1__web.\2.\3#g"
  fi
  # The bare name is the engine's, the property this library's.
  if ! grep -Eq "(const|let|var|function)[[:space:]]+structuredClone|[{,][[:space:]]*structuredClone[[:space:]]*[},]" "$SRC"; then
    printf '%s\n' "s#\(^\|[^'\"\`A-Za-z0-9_\$.]\)structuredClone(#\1__webStructuredClone(#g"
  fi
  # So does a static member (`AbortSignal.abort()`).
  printf '%s\n' "s#\(^\|[^'\"\`A-Za-z0-9_\$.]\)\(Event\|CustomEvent\|EventTarget\|AbortController\|AbortSignal\|DOMException\|TextEncoder\|TextDecoder\)\.\([A-Za-z]\)#\1__web.\2.\3#g"
  # `const Agent = https.Agent`: the bare name is http's class in the bundle.
  if requires_module "https" && grep -qE '\bAgent = https\.Agent\b' "$SRC"; then
    printf '%s\n' "s#\bnew Agent\b#new __HttpsAgent#g"
  fi
  # Required again inside a block, it would be a constant made of itself.
  printf '%s\n' 's#^[[:space:]]*\(const\|let\|var\) tmpdir = tmpdir;##' >> "$LATE"
  # The message classes of Node's own http are values, not classes of the bundle:
  # a class over one names it as a member, or its methods are not found.
  if requires_module "http"; then
    printf '%s\n' "s#\(extends[[:space:]]\{1,\}\)\(OutgoingMessage\|IncomingMessage\|ServerResponse\|ClientRequest\)\b#\1__node_http.\2#g"
  fi
  # The bare global `crypto`, in a test that binds no `crypto` of its own: the
  # name belongs to the engine's prelude, the property to this library.
  case "$SRC_TEXT" in *subtle*)
    if ! grep -Eq "(const|let|var)[[:space:]]+crypto[[:space:]]*=|[{,][[:space:]]*crypto[[:space:]]*[},]" "$SRC"; then
      printf '%s\n' "s#^crypto\.\(subtle\|getRandomValues\|randomUUID\)#globalThis.crypto.\1#"
      printf '%s\n' "s#\([^'\"\`A-Za-z0-9_\$.]\)crypto\.\(subtle\|getRandomValues\|randomUUID\)#\1globalThis.crypto.\2#g"
    fi;;
  esac
  # `console` as a *receiver* becomes `__zunConsole`.
  #
  # The identifier `console` cannot carry a method call in this engine, for two
  # reasons that compound (both documented, with repros, in
  # ../test/console/README.md and at the declaration in src/console/global.ts):
  # eleven of the nineteen method names are intercepted by the checker and
  # lowered to the prelude's console with no user-declaration guard, and a
  # module-level `const console` is invisible to `console.<method>` from inside
  # a function. So `console.log(...)`, `console.table(...)` and
  # `console[method](...)` are rewritten to the second name
  # `src/console/global.ts` binds to the very same object — leaving every *other*
  # use of the word alone, so `const { Console } = console` and
  # `globalThis.console` still read the name Node programs expect.
  #
  # The match requires a method-access or index immediately after the name, and
  # refuses a quote immediately before it, so a `console.log` that is *data* —
  # `execNode('-e "console.log(1)"')` in the `child_process` corpus,
  # `eval('console.log("FOO");…')` in `test-assert.js`, a script written to a
  # file in `test-fs-realpath.js` — is left as written. The rule is emitted
  # twice because sed's `g` consumes the character it matched before the name,
  # so two occurrences sharing one separator would otherwise need a second pass.
  #
  # A test that declares its own `console` has that declaration renamed as well
  # (it owns the name, and `src/console/global.ts` is not in its bundle).
  # `printf '%s\n'` rather than a format string: a bare `\1` backreference in a
  # printf *format* is an octal escape, which would emit a U+0001 into the sed
  # program instead of the backreference.
  if [ "$OWN_CONSOLE" = yes ]; then
    printf '%s\n' "s#^\([[:space:]]*\)\(const\|let\|var\)\([[:space:]]\{1,\}\)console\([[:space:]]*=\)#\1\2\3__zunConsole\4#"
  fi
  for _pass in 1 2; do
    printf '%s\n' "s#^console\(\.[A-Za-z_\$]\|\[\)#__zunConsole\1#"
    printf '%s\n' "s#\([^'\"\`A-Za-z0-9_\$.]\)console\(\.[A-Za-z_\$]\|\[\)#\1__zunConsole\2#g"
  done

  # `performance` as a *receiver* becomes `__zunPerformance`, for the same
  # reason and by the same rules as `console` above: the engine's prelude has a
  # `performance` whose `now()` spelling the checker lowers to the prelude even
  # when a user declaration shadows it, so the real module is bound under a
  # second name that the checker has no opinion about (see the header of
  # src/perf_hooks/perf_hooks.ts). A member read through a dot
  # (`perf_hooks.performance`, `globalThis.performance`) is excluded by the
  # same character class the console rule uses, and a test that declares its
  # own `performance` keeps it -- the module object is still reachable as
  # `__node_perf_hooks.performance`.
  if ! grep -Eq "^[[:space:]]*(const|let|var)[[:space:]]+performance[[:space:]]*=" "$SRC"; then
    for _pass in 1 2; do
      printf '%s\n' "s#^performance\(\.[A-Za-z_\$]\|\[\)#__zunPerformance\1#"
      printf '%s\n' "s#\([^'\"\`A-Za-z0-9_\$.]\)performance\(\.[A-Za-z_\$]\|\[\)#\1__zunPerformance\2#g"
    done
    # A spread into a method call does not lower inside a function body (see
    # `__zunPerformanceMarkResourceTiming`); route that spelling to a free
    # function, where a spread does lower.
    # A spread with leading arguments does not lower into a free function
    # either, so the arguments are passed as one array instead:
    # `m(...xs)` -> `f(xs)`, `m(a, ...xs)` -> `f([a].concat(xs))`.
    printf '%s\n' "s#__zunPerformance\.markResourceTiming(\.\.\.\([A-Za-z_\$][A-Za-z0-9_\$]*\))#__zunPerformanceMarkResourceTiming(\1)#g"
    printf '%s\n' "s#__zunPerformance\.markResourceTiming(\(.*\), *\.\.\.\([A-Za-z_\$][A-Za-z0-9_\$]*\))#__zunPerformanceMarkResourceTiming([\1].concat(\2))#g"
  fi

  # V8's natives syntax (`--allow-natives-syntax`): a test such as
  # `test-perf-hooks-histogram-fast-calls.js` primes the optimizer with
  # `eval('%OptimizeFunctionOnNextCall(f)')`. Those intrinsics only steer V8's
  # tiering and have no observable result, and the engine rejects `eval` of a
  # string outright, so a whole-statement `eval('%Name(...)')` is dropped.
  printf '%s\n' "s#^\([[:space:]]*\)eval(['\"]%[A-Za-z]*([^)]*)['\"]);#\1/* V8 natives syntax dropped */;#"
  # `Function.call.bind(<fn>)` -- Node's idiom for a receiver-taking built-in,
  # e.g. `Function.call.bind(Object.prototype.propertyIsEnumerable)` -- dies on
  # `Function.call` being undefined (https://github.com/UrubuCode/zun/issues/166).
  # It is spelled as the arrow it denotes, with `.apply` because a spread into
  # a call does not lower (zun#92); `.apply` on the bound value works.
  printf '%s\n' "s#Function\.call\.bind(\([A-Za-z_\$][A-Za-z0-9_\$.]*\))#((__o: any, ...__a: any[]): any => (\1 as any).apply(__o, __a))#g"

  # `crypto` as a *receiver* becomes `__zunCrypto`, for the same reason and by
  # the same rules as `console` and `performance` above: the engine's prelude
  # has a `crypto` of its own (`crates/zun_prelude/builtin/crypto.zun`, the
  # WinterCG `getRandomValues`/`randomUUID` pair), and the checker lowers
  # `crypto.<member>` to it from inside a function body even when a user
  # declaration shadows the name. So
  #
  #     const crypto = require('crypto');
  #     function f() { return crypto.createHash('sha1'); }
  #
  # answers "createHash is not a function", while the same call at the top
  # level works. That is the second half of zun#85, filed for `console`, landing
  # on a second prelude namespace; the standalone repro is in
  # ../test/crypto/README.md. `src/crypto/crypto.ts` binds the second name to
  # the very same object; see its note.
  #
  # Emitted only for a test that actually requires `crypto`, so every other
  # corpus' bundle stays byte-identical, and the leading character class keeps
  # `require('crypto')`, `require('node:crypto')` and a member read such as
  # `webcrypto.crypto` as written.
  if requires_module "crypto"; then
    for _pass in 1 2; do
      printf '%s\n' "s#^crypto\(\.[A-Za-z_\$]\|\[\)#__zunCrypto\1#"
      printf '%s\n' "s#\([^'\"\`A-Za-z0-9_\$.]\)crypto\(\.[A-Za-z_\$]\|\[\)#\1__zunCrypto\2#g"
    done
  fi

  # `URL` / `URLSearchParams` as a *constructor*, a *static receiver*, an
  # `instanceof` right-hand side or a class base become `NodeURL` /
  # `NodeURLSearchParams`.
  #
  # Those two names are **prelude classes** in this engine
  # (crates/zun_prelude/builtin/url.zun, url_search_params.zun), and a user
  # class of the same name is rejected outright with "duplicate class" -- so the
  # WHATWG spec implementation in src/url/whatwg.ts cannot be *called* `URL`. It
  # is declared there as `NodeURL`/`NodeURLSearchParams` and exported as
  # `url.URL`/`url.URLSearchParams`, which is the spelling Node's own tests
  # reach for (`const { URL } = require('url')`); the three spellings a test
  # body uses to reach the class itself are rewritten here. That is the same
  # move the `console`, `performance` and `crypto` rules above make, for the
  # same reason: a prelude name the checker owns, bound to the real module under
  # a second name.
  #
  # Every *other* appearance of the word is left exactly as written -- a string,
  # `ERR_INVALID_URL`, `globalThis.URL`, a local called `fileURL` -- because
  # each rule needs either `new `/`instanceof `/`extends ` before the name or a
  # member access immediately after it, and the member rule refuses a word
  # character, a dot or a quote before the name (so `myURL.href`,
  # `require('url').URL` and `'url.canParse'` are untouched). Audited over the
  # whole `test-url*` + `test-whatwg-url-*` corpus: the only matches inside a
  # string literal are in `test-whatwg-url-canparse.js`, which needs `eval` and
  # V8 natives syntax and cannot run here at all.
  #
  # Emitted only for a test whose source mentions the word, so every other
  # corpus' bundle stays byte-identical. `\b` is what keeps `URL` from matching
  # the prefix of `URLSearchParams`, and `printf '%s\n'` rather than a format
  # string, because a bare `\1` in a printf *format* is an octal escape.
  case "$SRC_TEXT" in *URL*)
    printf '%s\n' "s#\bnew URLSearchParams\b#new NodeURLSearchParams#g"
    printf '%s\n' "s#\bnew URL\b#new NodeURL#g"
    # Not inside backquoted prose: `test-worker-unsupported-path.js` matches the
    # error hint "Wrap file:// URLs with `new URL`" with a regex literal.
    printf '%s\n' 's#`new NodeURL`#`new URL`#g'
    printf '%s\n' "s#\binstanceof URLSearchParams\b#instanceof NodeURLSearchParams#g"
    printf '%s\n' "s#\binstanceof URL\b#instanceof NodeURL#g"
    printf '%s\n' "s#\bextends URLSearchParams\b#extends NodeURLSearchParams#g"
    printf '%s\n' "s#\bextends URL\b#extends NodeURL#g"
    for _pass in 1 2; do
      printf '%s\n' "s#^URLSearchParams\(\.[A-Za-z_\$]\)#NodeURLSearchParams\1#"
      printf '%s\n' "s#\([^'\"\`A-Za-z0-9_\$.]\)URLSearchParams\(\.[A-Za-z_\$]\)#\1NodeURLSearchParams\2#g"
      printf '%s\n' "s#^URL\(\.[A-Za-z_\$]\)#NodeURL\1#"
      printf '%s\n' "s#\([^'\"\`A-Za-z0-9_\$.]\)URL\(\.[A-Za-z_\$]\)#\1NodeURL\2#g"
    done;;
  esac

  # A canonical binding recovered from an *aliased* module object.
  #
  # The canonical-binding rules below only see the `require(...)` call itself:
  # `const { Channel } = require('diagnostics_channel')` keeps `Channel` bound to
  # the top-level class, but `const dc = require('diagnostics_channel'); const
  # { Channel } = dc;` does not — the second line destructures a local alias, so
  # `Channel` becomes an `any` holding the class. That matters because
  # `x instanceof C` is a *runtime* failure in this engine when `C` is an
  # `any`-typed binding rather than a class name ("call did not resolve to a
  # method"; zun#72 is the compile-time half of the same gap, for
  # `x instanceof ns.Ctor`), and two of Node's own tests for this module assert
  # `channel instanceof Channel` through exactly that alias.
  #
  # So the one-name destructuring is dropped as well, leaving `Channel` bound to
  # the class — the same move the `events`/`EventEmitter` rule makes, one
  # indirection further along. It is emitted only for a test that actually
  # requires `diagnostics_channel`, so no other corpus can be touched by it.
  if requires_module "diagnostics_channel"; then
    printf "s#^\(const\|let\|var\)[[:space:]]\{1,\}{[[:space:]]*Channel[[:space:]]*}[[:space:]]*=[[:space:]]*[A-Za-z_\$][A-Za-z0-9_\$]*[[:space:]]*;[[:space:]]*\$##\n"
  fi

  # `http.Server` is published as a factory (a class cannot be called without
  # `new` here; see `Server` in src/http/http.ts), so `x instanceof http.Server`
  # -- test-diagnostics-channel-http.js' `isHTTPServer` -- tests against a plain
  # function. The class behind it is `__HttpServer`.
  if requires_module "http"; then
    printf "s#\\\\binstanceof http\\\\.Server\\\\b#instanceof __HttpServer#g\n"
  fi

  # `internal/util/inspect`'s `stripVTControlCharacters`, dropped from a
  # destructuring list.
  #
  # That name is already a top-level *function* in the always-inlined
  # src/util/util.ts, so a `const { stripVTControlCharacters } = ...` at the top
  # level of the test body is a second declaration of it, which is a compile
  # error. The canonical-binding machinery below removes such a name from the
  # brace list, but only when the whole destructuring sits on one line, and the
  # two readline tests that reach for this write it across four:
  #
  #     const {
  #       getStringWidth,
  #       stripVTControlCharacters
  #     } = require('internal/util/inspect');
  #
  # sed is line-based, so the name is dropped by deleting the line it is alone
  # on. `getStringWidth` is left to come out of the module object, where
  # src/readline/readline.ts puts it.
  if requires_module "internal/util/inspect"; then
    printf "s#^[[:space:]]*stripVTControlCharacters[[:space:]]*,\{0,1\}[[:space:]]*\$##\n"
  fi

  # Engine workaround (https://github.com/UrubuCode/zun/issues/19 and #10):
  # `x.m.apply(x, args)` becomes `__rlApply(x, "m", args)`.
  #
  # A method a class declared cannot be *read* as a value here -- `rl.write`
  # answers `undefined` while `rl.write(...)` works -- so `.apply` on one is
  # unreachable; a field holding the function instead reads back `undefined` as
  # well (a function stored in a class instance field is lost); and
  # `x.m(...args)` does not compile either ("spread arguments are not lowered
  # yet"). `__rlApply` in src/readline/readline.ts unrolls the argument list
  # into a dynamic method call of fixed arity, which does work.
  # `test-readline.js` sends every key sequence as `rl.write.apply(rl, key)`,
  # six times over.
  #
  # The rewrite is semantics-preserving wherever it applies, because the match
  # requires the *same identifier* as receiver and as `apply`'s first argument:
  # `x.m.apply(x, args)` and `x.m(args[0], ...)` call the same function with the
  # same `this` and the same arguments. It is emitted only for a test that
  # requires `readline` -- which is also what puts `__rlApply` in the bundle --
  # so every other corpus' bundle stays byte-identical.
  #
  # `printf '%s\n'`, not a format string: a bare `\1` backreference in a printf
  # *format* is an octal escape and would emit a U+0001 instead.
  # `globalThis.f(a, b, ...xs)` -> `__zunSpreadCall(globalThis.f, [a, b].concat(xs))`
  # (zun#92: a spread into a method call does not lower in a function body;
  # tools/harness/common.ts). Only for a `globalThis.<name>` callee, whose
  # `this` does not matter, and leading arguments without parentheses.
  printf '%s\n' "s#globalThis\.\([A-Za-z_\$][A-Za-z0-9_\$]*\)(\([^()]*\), *\.\.\.\([A-Za-z_\$][A-Za-z0-9_\$]*\))#__zunSpreadCall(globalThis.\1, [\2].concat(\3))#g"

  if requires_module "readline"; then
    printf '%s\n' "s#\([A-Za-z_\$][A-Za-z0-9_\$]*\)\.\([A-Za-z_\$][A-Za-z0-9_\$]*\)\.apply(\1,[[:space:]]*\([^()]*\))#__rlApply(\1, \"\2\", \3)#g"
  fi

  # Engine workaround (https://github.com/UrubuCode/zun/issues/18):
  # `<alias>.promises.Resolver` becomes the class `DnsPromiseResolver`.
  #
  # `node:dns` and `node:dns/promises` both bind the name `Resolver`, to two
  # different classes (callback-shaped queries and promise-shaped ones), and
  # `new <object>.Ctor()` does not reach a constructor in this engine -- while
  # two top-level declarations of one name are a compile error, so the two
  # classes cannot both be called `Resolver`. The promise one is therefore
  # declared as `DnsPromiseResolver` in src/dns/dns.ts, and the spelling
  # Node's own tests use for it is rewritten to that name. The rule is
  # semantics-preserving (the two denote the same class) and is emitted only
  # for a test that requires `dns`, which is also what puts the class in the
  # bundle.
  if requires_module "dns"; then
    printf '%s\n' "s#\([A-Za-z_\$][A-Za-z0-9_\$]*\)\.promises\.Resolver\b#DnsPromiseResolver#g"
  fi

  # Engine workaround: `MessageChannel` becomes `__zunMessageChannel`.
  #
  # The prelude owns the name (crates/zun_prelude/builtin/async.zun) and a
  # prelude *class* cannot be shadowed: a top-level `class MessageChannel` in
  # the program is rejected outright with `[SEM0001] duplicate class`, where
  # src/timers/timers.ts can shadow the timer *intrinsics* with top-level
  # functions. So src/worker_threads/worker_threads.ts binds the real class
  # to a second name the checker has no opinion about -- the same move the
  # `console`, `performance` and `crypto` rules above make for the three
  # prelude namespaces -- and the spelling Node programs use is rewritten to
  # it. The two names denote the same class, so the rewrite only changes the
  # lane the engine takes.
  #
  # `MessageChannel` is also a canonical binding in the module table, so the
  # name is already dropped from a `require('worker_threads')` destructuring
  # by the time this runs; the rename is deferred to $LATE for the same
  # reason the alias renames are, and no file in the corpus writes the word
  # inside a string literal.
  #
  # `MessagePort`, `MessageEvent` and `BroadcastChannel` get the module's class
  # names in RENAME_BLOCK_LOCALS, which can tell a reference from a string.
  if [ "$WANTS_WORKER_THREADS" = yes ]; then
    printf 's#\\bMessageChannel\\b#__zunMessageChannel#g\n' >> "$LATE"
  fi

  # Engine workaround: `x.onmessage = fn` becomes
  # `x.__wtHandlers.message = fn`.
  #
  # `onmessage` and `onmessageerror` are accessor pairs on `MessagePort` and
  # `BroadcastChannel` (Node installs them with `defineEventHandler`), and in
  # this engine a class accessor's **setter is not invoked** for an
  # assignment through an `any`-typed receiver -- the getter is, which is
  # what makes the asymmetry a bug rather than a missing feature:
  #
  #     class A { get x() { ... } set x(v) { ...never runs... } }
  #     const a: any = new A(); a.x = 1;
  #
  # The assignment is simply lost, and so is a function written into a
  # declared field or an expando of a class instance (both read back as
  # `null` / `undefined`), so there is no slot on the instance that plain
  # JavaScript can reach. The backing slot
  # src/worker_threads/worker_threads.ts keeps the handler in is a plain
  # object held by a declared field, which an assignment *does* reach, and
  # the accessors read and write that very slot -- so the two spellings agree
  # and the rewrite is semantics-preserving.
  #
  # Emitted only for a bundle that contains the module, so every other
  # corpus' bundle stays byte-identical.
  if [ "$WANTS_WORKER_THREADS" = yes ]; then
    printf '%s\n' "s#\.onmessage\b#.__wtHandlers.message#g"
    printf '%s\n' "s#\.onmessageerror\b#.__wtHandlers.messageerror#g"
  fi

  printf '%s\n' "$MODULE_SPECS" | while read -r name obj canons; do
    [ -n "${name:-}" ] || continue
    requires_module "$name" || continue
    pat="require('\\(node:\\)\\{0,1\\}$name')"

    # The canonical-binding column is a comma-separated **list**, because a
    # module may be bound several times over: `assert` three times -- as the
    # callable module object (`assert`), as the `Assert` class and as the
    # `strict` surface -- and `stream` six (`Stream`, `Readable`, `Writable`,
    # `Duplex`, `Transform`, `PassThrough`), where `events` has one. Each of
    # those names is a top-level declaration of its own in the inlined source
    # and each is a spelling Node's own test files use, so every rule below is
    # emitted once per name. The generic `require(...)` -> object rewrite is
    # emitted after the whole list, so a later binding's rules still see the
    # original `require` call.
    #
    # Every sed address here is delimited with `%` rather than `/`, because a
    # specifier may contain a slash (`internal/assert/myers_diff`,
    # `stream/promises`, `internal/streams/add-abort-signal`).
    for canon in $(printf '%s' "$canons" | tr ',' ' '); do
      [ "$canon" != "-" ] || continue

      # A **renamed** destructuring of a canonical binding --
      # `const { Readable: R } = require('stream')`, which four of the
      # `test-stream2-*` files open with -- cannot keep the new name: a class
      # base must be the original class's own identifier, so `class T extends R`
      # is rejected outright (https://github.com/UrubuCode/zun/issues/21) and
      # `new R()` over a class *value* answers undefined at run time. The two
      # names denote the same class, so the alias is collapsed back to the
      # canonical one: `Readable: R` in the brace list becomes `Readable`
      # (which the removal rules below then drop), and every later `R` becomes
      # `Readable`. That second, body-wide rename is deferred to the end of the
      # sed program (see $LATE): emitted here it would run *before* the generic
      # `require(...)` rewrites and could rewrite a specifier still spelled out
      # on another line -- `const { strict: assert } = require('assert')` would
      # turn every later `require('assert')` into `require('strict')`.
      for alias in $(sed -n "s%^[[:space:]]*\(const\|let\|var\)[[:space:]]*{[^}]*$canon[[:space:]]*:[[:space:]]*\([A-Za-z_][A-Za-z0-9_]*\)[^}]*}[[:space:]]*=[[:space:]]*require('\(node:\)\{0,1\}$name')[[:space:]]*;.*\$%\2%p" "$SRC" | sort -u); do
        [ "$alias" != "$canon" ] || continue
        printf "\%%%s%%{ s#%s[[:space:]]*:[[:space:]]*%s#%s#g; }\n" "$pat" "$canon" "$alias" "$canon"
        printf "s#\\\\b%s\\\\b#%s#g\n" "$alias" "$canon" >> "$LATE"
      done

      # The same collapse for the member spelling with a new name:
      # `const EE = require('events').EventEmitter;` -- `class T extends EE`
      # is the same rejected alias (zun#21).
      for alias in $(sed -n "s%^[[:space:]]*\(const\|let\|var\)[[:space:]]\{1,\}\([A-Za-z_][A-Za-z0-9_]*\)[[:space:]]*=[[:space:]]*require('\(node:\)\{0,1\}$name')\.$canon[[:space:]]*;.*\$%\2%p" "$SRC" | sort -u); do
        [ "$alias" != "$canon" ] || continue
        printf "s#^\(const\|let\|var\)[[:space:]]\{1,\}%s[[:space:]]*=[[:space:]]*%s\.%s[[:space:]]*;[[:space:]]*\$##\n" "$alias" "$pat" "$canon"
        printf "s#\\\\b%s\\\\b#%s#g\n" "$alias" "$canon" >> "$LATE"
      done

      # `const <canon> = require('<name>');`  -> the binding already exists.
      # Indented too: a test that requires inside its parent branch
      # (`} else { const assert = require('assert'); ... }`) would otherwise
      # bind the module through an `any` local, and a call through it panics
      # the interpreter on `assert`'s rest parameter
      # (https://github.com/UrubuCode/zun/issues/11). The deleted local named
      # the very value the outer binding holds.
      printf "s#^[[:space:]]*\(const\|let\|var\)[[:space:]]\{1,\}%s[[:space:]]*=[[:space:]]*%s[[:space:]]*;[[:space:]]*\$##\n" "$canon" "$pat"
      # `const <canon> = require('<name>').<canon>;`  (events' two spellings).
      printf "s#^[[:space:]]*\(const\|let\|var\)[[:space:]]\{1,\}%s[[:space:]]*=[[:space:]]*%s\.%s[[:space:]]*;[[:space:]]*\$##\n" "$canon" "$pat" "$canon"
      # A destructuring that names the canonical binding keeps that name bound
      # to the existing one; drop it from the brace list -- wherever it sits in
      # the list -- and let the rest come from the module object.
      printf "\%%%s%%{ s#,[[:space:]]*%s[[:space:]]*,#,#; }\n" "$pat" "$canon"
      printf "\%%%s%%{ s#{[[:space:]]*%s[[:space:]]*,[[:space:]]*#{ #; }\n" "$pat" "$canon"
      printf "\%%%s%%{ s#,[[:space:]]*%s[[:space:]]*}# }#; }\n" "$pat" "$canon"
      printf "\%%%s%%{ s#{[[:space:]]*%s[[:space:]]*}#{}#; }\n" "$pat" "$canon"
      # `const { } = require(...)` after that removal is a no-op line.
      printf "s#^\(const\|let\|var\)[[:space:]]\{1,\}{}[[:space:]]*=[[:space:]]*%s[[:space:]]*;[[:space:]]*\$##\n" "$pat"
      printf "s#^\(const\|let\|var\)[[:space:]]\{1,\}{[[:space:]]*}[[:space:]]*=[[:space:]]*%s[[:space:]]*;[[:space:]]*\$##\n" "$pat"
    done

    # A bare `require('<name>');` for its side effects only.
    printf "s#^%s[[:space:]]*;[[:space:]]*\$##\n" "$pat"
    # Everything else -- `const x = require('m')`, `require('m').member`,
    # `const { a, b } = require('m')` -- becomes the module object in place.
    #
    # Except in ZUN_NODE_REQUIRE mode, where every specifier but a harness
    # one (`../common/*`) is left for the run-time `require` to resolve (see
    # the header). That includes the `internal/*` surfaces, which are *not*
    # builtins in Node: `test-require-node-prefix.js` asserts that
    # `require('node:internal/test/binding')` throws
    # ERR_UNKNOWN_BUILTIN_MODULE, which it cannot do if the bundler has
    # already turned the call into the object.
    if [ -n "${ZUN_NODE_REQUIRE:-}" ]; then
      case "$name" in
        '[.][.]/'*) printf "s#%s#%s#g\n" "$pat" "$obj";;
        *) :;;
      esac
    else
      printf "s#%s#%s#g\n" "$pat" "$obj"
    fi
  done

  # Engine workaround (https://github.com/UrubuCode/zun/issues/18): `new
  # <object>.Ctor()` compiles but answers `undefined is not a function` at run
  # time, so a test that keeps the module object in a local and constructs
  # through it -- `const stream = require('stream'); new stream.Readable()`,
  # which 54 of the 204 files in the stream corpus do -- cannot reach the
  # class at all. Every canonical binding is already a top-level name in the
  # bundle, so a member read of one through the local alias is rewritten to
  # that name: `stream.Readable` becomes `Readable`, which denotes the same
  # object and only changes the lane the engine takes. The rule is skipped
  # when the alias *is* the canonical name (`const path = require('path')`
  # must keep `path.join` as it is).
  printf '%s\n' "$MODULE_SPECS" | while read -r name obj canons; do
    [ -n "${name:-}" ] || continue
    requires_module "$name" || continue
    [ "${canons:-}" != "-" ] || continue
    aliases="$(sed -n "s%^[[:space:]]*\(const\|let\|var\)[[:space:]]\{1,\}\([A-Za-z_][A-Za-z0-9_]*\)[[:space:]]*=[[:space:]]*require('\(node:\)\{0,1\}$name')[[:space:]]*;.*\$%\2%p" "$SRC" | sort -u)"
    for alias in $aliases; do
      for canon in $(printf '%s' "$canons" | tr ',' ' '); do
        [ "$alias" != "$canon" ] || continue
        # Not after a `.`: `'nodejs.util.inspect.custom'` (a symbol
        # description test-console.js spells out) is not a member read of the
        # `util` alias. Nor right after a quote: `'crypto.Hash constructor is
        # deprecated.'` is the DEP0179 text test-crypto-hash.js expects.
        printf "s#\\\\(^\\\\|[^.A-Za-z0-9_\$'\"]\\\\)%s\\.%s\\\\b#\\\\1%s#g\n" "$alias" "$canon" "$canon"
      done
    done
  done

  # Node's `http` classes are callable without `new` (`http.Agent(opts)` is
  # `new Agent(opts)` in `lib/_http_agent.js`), but a class cannot be invoked
  # as a function here. After the alias rewrite above, such a call is a bare
  # `Agent(`; prefix it with `new`. A preceding `new `, `.`, word character or
  # `class`/`extends` keyword (a declaration or a base) is left alone.
  if requires_module "http"; then
    for ctor in Agent ClientRequest IncomingMessage OutgoingMessage ServerResponse; do
      printf '%s\n' "s#\\(^\\|[^.A-Za-z0-9_\$ ]\\|[^.A-Za-z0-9_\$] \\)$ctor(#\\1new $ctor(#g"
    done
  fi

  # `net.Server(...)` and `net.Socket(...)` are callable without `new` in
  # Node as well (`lib/net.js` checks `new.target`). After the alias rewrite
  # they are a bare `Server(` / `Socket(`, which the engine refuses to call
  # ("Server is not defined"); prefix them with `new` the same way.
  if requires_module "net"; then
    for ctor in Server Socket; do
      printf '%s\n' "s#\\(^\\|[^.A-Za-z0-9_\$ ]\\|[^.A-Za-z0-9_\$] \\)$ctor(#\\1new $ctor(#g"
    done
    # `net.Stream` is the historical alias of `Socket`, and the alias rewrite
    # leaves a bare `Stream`, which is not bound unless `stream` is inlined.
    if ! requires_module "stream"; then
      printf '%s\n' "s#\\(^\\|[^.A-Za-z0-9_\$ ]\\|[^.A-Za-z0-9_\$] \\)Stream(#\\1new Socket(#g"
      printf '%s\n' "s#\\bnew Stream(#new Socket(#g"
    fi
  fi

  # The reverse case for `Server`: `http`, `https` and `tls` publish it as a
  # factory (Node lets it be called without `new`, and a class cannot be called
  # here), and `new <object>.<method>()` does not construct through an
  # object-literal method ("value is not a constructor"). The factory already
  # answers a new instance, so the `new` is dropped.
  for mod in http https tls; do
    if requires_module "$mod"; then
      printf '%s\n' "s#\bnew \($mod\.Server\)(#\1(#g"
    fi
  done

  # Engine workaround (https://github.com/UrubuCode/zun/issues/20): five of
  # `events`' module statics share a name with an `EventEmitter` *instance*
  # method -- `once`, `on`, `listenerCount`, `getMaxListeners` and
  # `setMaxListeners` -- and this engine's checker will not let one class carry
  # both ("duplicate method `once`"), nor resolve `EventEmitter.once(...)` to
  # anything but the instance method ("instance method `once` must be called
  # through an object"). In Node the two spellings are *literally the same
  # function*: `lib/events.js` is `module.exports = EventEmitter` with
  # `EventEmitter.once = once` and `exports.once = once`, so
  # `require('events').once === require('events').EventEmitter.once`. The static
  # spelling is therefore rewritten to the module-object one, which denotes the
  # same function and only changes the lane the engine takes -- the same move
  # the `stream.Readable` -> `Readable` rule above makes for zun#18.
  #
  # The match requires the call parenthesis immediately after the name, so
  # `EventEmitter.prototype.on.call(...)` (a different member read, served by
  # the prototype object `src/events/events.ts` installs) and
  # `EventEmitter.defaultMaxListeners` (a real class static) are left as
  # written.
  if requires_module "events"; then
    printf '%s\n' "s#\\bEventEmitter\\.\\(once\\|on\\|listenerCount\\|getMaxListeners\\|setMaxListeners\\)(#__node_events.\\1(#g"
  fi

  # The body-wide alias renames, last of all: by this point every
  # `require('<specifier>')` in the body has already become its module object,
  # so a one-letter alias (`R`, `W`, `D`, `EE`, `SD`) can no longer collide
  # with a specifier that is still spelled out. `__node_assert` and friends are
  # out of reach too, since `_` is a word character and `\b` does not match
  # inside them.
  cat "$LATE"
  printf '%s\n' 's#\(extends[[:space:]]\{1,\}\)\(Readable\|Writable\|Duplex\|Transform\|PassThrough\|Stream\)\b#\1__node_stream.\2#g'
  # Engine workaround, same shape as the stream rule below: a local bound to
  # `<controller>.signal` is typed `AbortSignal`, and the readline corpus
  # replaces a method on it (`signal.removeEventListener = common.mustCall(...)`),
  # which is `no field or setter` at compile time. Through `any` the write
  # works. Emitted only for a bundle that requires `readline`.
  if requires_module "readline" || requires_module "readline/promises"; then
    printf '%s\n' "s#\b\(const\|let\)[[:space:]]\{1,\}\([A-Za-z_\$][A-Za-z0-9_\$]*\)[[:space:]]*=[[:space:]]*\([A-Za-z_\$][A-Za-z0-9_\$]*\.signal\);#\1 \2: any = \3;#g"
    # Node's `Interface` is callable without `new` (it constructs itself); a
    # class here is not, and `readline.Interface({ input })` (already renamed
    # to `Interface(` above) dies with `ReferenceError: Interface is not
    # defined`. Every such call gets its `new`.
    printf '%s\n' "s#\(^\|[^A-Za-z0-9_\$.]\)Interface(#\1new Interface(#g"
    printf '%s\n' "s#\bnew[[:space:]]\{1,\}new Interface(#new Interface(#g"
    # Engine workaround (zun#118, which is not async-only): a `let [a, b] = f();`
    # whose names are later reassigned (`[a, b] = f();`) binds each name to
    # its binding box (`{ $value: ... }`) instead of the element, so `a.on`
    # is `not a function`. The reassignment does not even have to be in the
    # same scope: a later closure that reassigns `[rli, fi]` boxes an earlier,
    # unrelated top-level block's `const [rli, fi] = ...` as well. A
    # destructuring *assignment* binds correctly, so a one-line `let`/`const`
    # array pattern of plain names becomes a `let` declaration plus an
    # assignment on the same line.
    printf '%s\n' "s#^\([[:space:]]*\)\(const\|let\)[[:space:]]\{1,\}\[\([A-Za-z_\$][A-Za-z0-9_\$]*\([[:space:]]*,[[:space:]]*[A-Za-z_\$][A-Za-z0-9_\$]*\)*\)\][[:space:]]*=\(.*;\)[[:space:]]*\$#\1let \3; [\3] =\5#"
  fi
  # Engine workaround: a local bound to `new Readable(...)` (or any of the
  # stream classes) is typed as that class (this runs after $LATE, so a
  # renamed alias has already become the canonical class name), and an
  # expando written onto it --
  # `w.output = []`, `pt.state = ''`, `stream.end = fn`, which the stream
  # corpus does constantly -- is rejected at compile time as `no field or
  # setter 'x' on this type`. The same write through an `any` local works, so
  # such a local is declared `: any`. Emitted only for a bundle that requires
  # `stream`, so every other corpus' bundle stays byte-identical.
  if requires_module "stream"; then
    printf '%s\n' "s#\b\(const\|let\|var\)[[:space:]]\{1,\}\([A-Za-z_\$][A-Za-z0-9_\$]*\)[[:space:]]*=[[:space:]]*new[[:space:]]\{1,\}\(\(stream\.\)\{0,1\}\(Readable\|Writable\|Duplex\|Transform\|PassThrough\|Stream\|EventEmitter\|EventTarget\)\)\b#\1 \2: any = new \3#g"
    # `Function()` with no arguments is an empty function; through an `any`
    # receiver the engine compiles it as `new Function('')` and answers
    # `EvalError: code generation from strings disallowed`.
    printf '%s\n' "s#\([^A-Za-z0-9_\$.]\)Function()#\1(function () {})#g"
  fi

  # ZUN_NODE_REQUIRE, last of all: every `require` the rules above left in
  # the body becomes `__zunRequire`. It has to be last for the same reason
  # the alias renames do -- a specifier still spelled out must already have
  # been consumed.
  #
  # The match requires a `(`, `.` or `[` immediately after the name, and
  # refuses a word character, a `-` or a `.` immediately before it, so the
  # word has to be *used as the require function* to be renamed.
  # `createRequire` and `requires` are out of reach because the name is
  # case-sensitive and the trailing class is not a word character, and -- the
  # case that made the leading class necessary -- the fixture directory name
  # `'module-require'` keeps its spelling, where a bare word boundary turned
  # it into `module-__zunRequire` and sent
  # `test-require-resolve-opts-paths-relative.js` looking for a path that does
  # not exist.
  #
  # A quote is *not* excluded, unlike the `console` rule above. Three files in
  # this corpus write a tiny CommonJS module into a scratch file as a string
  # literal (`fs.writeFileSync(f, 'require("./other");')`), and leaving those
  # alone made the whole bundle fail the unresolved-require check at the end --
  # reporting "bundle failed" for a test whose real blocker is that this
  # platform cannot compile a file at run time at all. The rewrite inside such
  # a string changes data that is written to a file nothing here can load, so
  # it costs nothing and keeps the failure honest.
  #
  # The rule is emitted twice because sed's `g` consumes the character it
  # matched before the name.
  #
  # `printf '%s\n'` rather than a format string: a bare `\1` backreference in
  # a printf *format* is an octal escape, which would emit a U+0001 into the
  # sed program instead of the backreference.
  if [ -n "${ZUN_NODE_REQUIRE:-}" ]; then
    for _pass in 1 2; do
      printf '%s\n' "s#^require\([.([]\)#__zunRequire\1#"
      printf '%s\n' "s#\([^A-Za-z0-9_\$.-]\)require\([.([]\)#\1__zunRequire\2#g"
    done
  fi
} > "$REWRITE"

# A bare `{ ... }` block at module top level is flattened into module scope
# (https://github.com/UrubuCode/zun/issues/81): sibling blocks that each
# declare `const r = new Readable({ read() { r.push(...) } })` share one `r`,
# so the first block's callback runs against the last block's stream. Node's
# corpus is written almost entirely in that shape. A name that more than one
# top-level block declares therefore gets a block-unique spelling inside each
# block (`r__zb3`); quoted text, member reads and object keys are left alone.
# The test is untyped JavaScript, and the checker infers closed types from it.
# Three shapes a JavaScript program is free to use are spelled so that it keeps
# that freedom; line numbers do not move:
#   * a variable holding `new X(...)` (or `Object(...)`) that later gets a
#     member written (`err.code = 404`), and a `let` later assigned again
#     (`data = data.join(...)`), are declared `any`;
#   * a plain parameter after one with a default (`f(a, code = 0, data)`) gets
#     `= undefined`, which is what it is when omitted;
#   * an async method declares the `Promise` it returns.
LOOSEN_TYPES="$(cat <<'EOF_LOOSE'
local $/; my $src = <STDIN>;
my (%written, %assigned);
$written{$1} = 1 while $src =~ /(?<![.\w\$])([A-Za-z_\$][\w\$]*)\.[A-Za-z_\$][\w\$]*\s*=(?![=>])/g;
$assigned{$1} = 1 while $src =~ /(?:^|[;{)]|=>)\s*([A-Za-z_\$][\w\$]*)\s*=(?![=>])/mg;
$src =~ s{^(\s*(?:const|let|var)\s+)([A-Za-z_\$][\w\$]*)(\s*=\s*(?:new\s|Object\())}{$written{$2} ? "$1$2: any$3" : $&}gme;
$src =~ s{^(\s*(?:let|var)\s+)([A-Za-z_\$][\w\$]*)(\s*=(?!=))(?!\s*-?\d[\d_.]*\s*;)}{$assigned{$2} ? "$1$2: any$3" : $&}gme;
$src =~ s{\bfunction(\s*\*?\s*[\w\$]*\s*)\(([^(){}\n]*=[^(){}\n]*)\)(\s*\{)}{
  my ($name, $params, $end, $seen) = ($1, $2, $3, 0);
  my @out;
  for my $p (split /,/, $params) {
    if ($p =~ /=/) { $seen = 1; }
    elsif ($seen && $p =~ /^\s*[A-Za-z_\$][\w\$]*\s*$/) { $p =~ s/\s*$/ = undefined/; }
    push @out, $p;
  }
  "function$name(" . join(',', @out) . ")$end";
}ge;
$src =~ s{^(\s+(?:static\s+)?async\s+(?!function\b)[A-Za-z_\$][\w\$]*\s*\([^(){}\n]*\))(\s*\{\s*)$}{$1: Promise<any>$2}gm;
print $src;
EOF_LOOSE
)"

RENAME_BLOCK_LOCALS="$(cat <<'EOF_BLOCKS'
local $/; my $src = <STDIN>;
my @lines = split /\n/, $src, -1;
# Pass 0: `const R = Stream.Readable;` (any indentation) is an alias of a
# canonical class read off a module or class value. `new R()` over that `any`
# value is "value is not a constructor", so the alias is collapsed back to the
# class itself, as the require-level alias rule does for
# `const { Readable: R } = require('stream')`.
my %alias;
for my $l (@lines) {
  if ($l =~ /^\s*(?:const|let|var)\s+([A-Za-z_\$][\w\$]*)\s*=\s*(?:stream|Stream|__node_stream)\.(Readable|Writable|Duplex|Transform|PassThrough)\s*;\s*$/ && $1 ne $2) {
    $alias{$1} = $2; $l = '';
  }
}
if (%alias) {
  my $aalt = join '|', map { quotemeta } keys %alias;
  for my $l (@lines) {
    $l =~ s{(\x27(?:[^\x27\\]|\\.)*\x27|"(?:[^"\\]|\\.)*")|(?<![.\w\$])($aalt)\b(?!\s*:(?!:))}{defined $1 ? $1 : $alias{$2}}ge;
  }
}
# Names the inlined modules declare at module level. The test shares that scope,
# so a name it declares as well -- at its own top level, or in a bare block,
# which the engine flattens into module scope (zun#81) -- would be one binding
# with the module's: "duplicate class", or the module reading the test's
# `const` in its temporal dead zone.
my %taken = map { $_ => 1 } split ' ', ($ENV{TOP_DECLS} // '');
# `const { EventEmitter } = events;`, unpacked to `const EventEmitter =
# events.EventEmitter;`, names the module's own class again. The binding is
# dropped, not renamed: `new events.EventEmitter()` already reads the class by
# that name, possibly above the declaration. Classes only: `url.format` is not
# the `format` some other module declares.
my %module = map { $_ => 1 } grep { defined } map { /^\s*(?:const|let|var)\s+([A-Za-z_\$][\w\$]*)\s*=\s*__node_\w+\s*;/ ? $1 : undef } @lines;
for my $l (@lines) {
  $l =~ s{(?<![\w\$])(?:const|let|var)\s+([A-Z][\w\$]*)\s*=\s*([A-Za-z_\$][\w\$]*)\.\1\s*;}{($taken{$1} && ($taken{$2} || $module{$2} || $2 =~ /^__node_/)) ? '' : $&}ge;
}
# Names some function of the inlined modules declares locally. A top-level `let`
# of the test that is reassigned, or a top-level function, that shares such a
# name corrupts that function in this engine: `let max = 1; max = 2;` or
# `function read() {}` is enough for `events` to die on "Cannot access
# 'errorMonitor' before initialization".
my %local = map { $_ => 1 } split ' ', ($ENV{LOCAL_DECLS} // '');
# `const Writable = stream.Writable;` has become `const Writable = Writable;`
# once the require rules spelled the member as the class itself.
for my $l (@lines) { $l =~ s/(?<![\w\$.])(?:const|let|var)\s+([A-Za-z_\$][\w\$]*)\s*=\s*\1\s*;//g; }
# Pass 1: top-level blocks (a line that is exactly `{` .. exactly `}`), and the
# names each declares at its own indentation; and the top-level names.
my (@blocks, %count, $cur, %top, %mutable);
# Declarations are looked for outside template literals: the source of an eval
# worker declares names of its own.
my $scan = join "\n", @lines;
$scan =~ s{(\x27(?:[^\x27\\\n]|\\.)*\x27|"(?:[^"\\\n]|\\.)*"|//[^\n]*)|`((?:[^`\\]|\\.)*)`}{ if (defined $1) { $1 } else { (my $t = $2) =~ s/[^\n]//g; "`$t`" } }gse;
my @scan = split /\n/, $scan, -1;
for my $i (0 .. $#scan) {
  my $l = $scan[$i];
  if (!defined $cur && $l =~ /^\{\s*$/) { $cur = { from => $i, names => {} }; next; }
  if (defined $cur && $l =~ /^\}\s*$/) { $cur->{to} = $i; push @blocks, $cur; $count{$_}++ for keys %{$cur->{names}}; undef $cur; next; }
  if (defined $cur && $l =~ /^  (?:(?:const|let|var)\s+([A-Za-z_\$][\w\$]*)\s*[:=]|(?:async\s+)?function\s*\*?\s*([A-Za-z_\$][\w\$]*)\s*\(|class\s+([A-Za-z_\$][\w\$]*))/) { $cur->{names}{$1 // $2 // $3} = 1; }
  # `const { signal } = controller;` has become `const t = controller; const
  # signal = t.signal;` on the same line.
  if (defined $cur && $l =~ /^  (?:const|let|var)\s/) { $cur->{names}{$1} = 1 while $l =~ /;\s*(?:const|let|var)\s+([A-Za-z_\$][\w\$]*)\s*=/g; }
  if (!defined $cur && $l =~ /^(?:(?:const|let|var)\s+([A-Za-z_\$][\w\$]*)\s*[:=;]|(?:async\s+)?function\s*\*?\s*([A-Za-z_\$][\w\$]*)\s*\(|class\s+([A-Za-z_\$][\w\$]*))/) { $top{$1 // $2 // $3} = 1; }
  if (!defined $cur && $l =~ /^(?:let|var)\s+([^=;]+)/) { my $list = $1; $list =~ s/:.*//; $mutable{$_} = 1 for $list =~ /[A-Za-z_\$][\w\$]*/g; }
  if (!defined $cur && $l =~ /^(?:async\s+)?function\s*\*?\s*([A-Za-z_\$][\w\$]*)/) { $mutable{$1} = 1; }
}
# Names bound by a top-level object pattern, on one line or several.
{
  my $text = $scan;
  while ($text =~ /^(?:const|let|var)\s*\{([^{}]*)\}\s*=/mg) {
    for my $entry (split /,/, $1) {
      $entry =~ s/=.*//s;
      $top{$1} = 1 if $entry =~ /([A-Za-z_\$][\w\$]*)\s*$/;
    }
  }
  # Every name of a line that declares several.
  while ($text =~ /^((?:const|let|var)\s+[^\n]*;[^\n]*)$/mg) {
    my $line = $1;
    $top{$1} = 1 while $line =~ /(?:^|;\s*)(?:const|let|var)\s+([A-Za-z_\$][\w\$]*)\s*[:=]/g;
  }
}
# Give every name of @$names a suffix in lines $from..$to. Quoted text, regular
# expressions, template text (not its `${...}` holes), member reads and object
# keys are left alone. A shorthand property (`{ signal }`, also one per line)
# keeps its key and renames its value: `{ signal: signal__zb1 }`. Telling it
# from a call argument or an array element takes the innermost open bracket,
# tracked across lines.
sub rename_names {
  my ($from, $to, $names, $suffix, $prefix) = @_;
  $prefix //= '';
  my $alt = join '|', map { quotemeta } @$names;
  my (@open, $before);
  $before = '';
  for my $i ($from .. $to) {
    # A method shorthand (`write(chunk, enc, cb) {` inside
    # `const write = new Writable({ ... })`) is a property name, not a
    # reference: its leading name is shielded from the rename below.
    my $shield = '';
    if ($lines[$i] =~ s{^(\s*(?:(?:async|get|set|static)\s+)*\*?\s*)($alt)(\s*\([^;()]*\)\s*\{\s*)$}{$1\x00$3}) { $shield = $2; }
    # `class Agent extends Agent`: the base is the module's class.
    my $base = '';
    if ($lines[$i] =~ s{^(\s*class\s+($alt)\s+extends\s+)\2\b}{$1\x01}) { $base = $2; }
    my ($line, $out) = ($lines[$i], '');
    while ((pos($line) // 0) < length $line) {
      if (@open && $open[-1] eq '`') {
        if ($line =~ /\G(?:[^`\\\$]|\\.|\$(?!\{))+/gcs) { $out .= $&; next; }
        if ($line =~ /\G`/gc) { $out .= '`'; pop @open; $before = '`'; next; }
        if ($line =~ /\G\$\{/gc) { $out .= '${'; push @open, '${'; $before = '${'; next; }
        $line =~ /\G./gcs; $out .= $&; next;
      }
      if ($line =~ /\G\s+/gc) { $out .= $&; next; }
      if ($line =~ m{\G//.*}gc) { $out .= $&; next; }
      if ($line =~ /\G(?:\x27(?:[^\x27\\]|\\.)*\x27|"(?:[^"\\]|\\.)*")/gc) { $out .= $&; $before = 'x'; next; }
      if ($before =~ /^(?:[(,=:\[!&|?{};+]|return|)$/ && $line =~ m{\G/(?![*/])(?:[^/\\\[]|\\.|\[(?:[^\]\\]|\\.)*\])+/[a-z]*}gc) { $out .= $&; $before = 'x'; next; }
      if ($line =~ /\G[A-Za-z_\$][\w\$]*/gc) {
        my $word = $&;
        my $rest = substr($line, pos($line));
        if ($word =~ /^(?:$alt)$/ && !($before eq '.' && $out !~ /\.\.\.\s*$/) && ($before eq 'decl' || $rest !~ /^\s*:(?!:)/)) {
          # Between `{` or `,` and `,` or `}`; the closing brace may be on the
          # next line.
          my $short = @open && $open[-1] eq '{' && $before =~ /^[{,]$/
            && ($rest =~ /^\s*[,}]/ || $rest =~ /^\s*$/ && ($lines[$i + 1] // '') =~ /^\s*\}/);
          $out .= $short ? "$word: $prefix$word$suffix" : "$prefix$word$suffix";
        } elsif ($word =~ /^(?:$alt)$/ && $before eq '?' && $rest =~ /^\s*:(?!:)/) {
          # `cond ? name : other`.
          $out .= "$prefix$word$suffix";
        } else { $out .= $word; }
        # `const r: any = ...` is a declaration, not a key.
        $before = $word eq 'return' ? 'return' : $word =~ /^(?:const|let|var)$/ ? 'decl' : 'x';
        next;
      }
      $line =~ /\G./gcs; my $c = $&; $out .= $c; $before = $c;
      if ($c =~ /[\[({`]/) { push @open, $c; }
      elsif ($c =~ /[\])}]/) { pop @open; }
    }
    $out =~ s{\x00}{$shield} if $shield ne '';
    $out =~ s{\x01}{$base} if $base ne '';
    $lines[$i] = $out;
  }
}
# Pass 2: inside each block, a name another block or an inlined module declares
# too gets a block-unique spelling.
my $n = 0;
for my $b (@blocks) {
  $n++;
  my @names = sort grep { $count{$_} > 1 || $taken{$_} } keys %{$b->{names}};
  rename_names($b->{from} + 1, $b->{to} - 1, \@names, "__zb$n") if @names;
}
# Pass 3: the test's own top-level names that an inlined module declares.
my @mine = do { my %all = (%top, %mutable); sort grep { $taken{$_} || $mutable{$_} && $local{$_} } keys %all };
rename_names(0, $#lines, \@mine, '__zt') if @mine && !$ENV{WRAP_BODY};
# Pass 4: the prelude owns the bare names of these classes (or has none), while
# the module's own are what its ports and channels are instances of.
if ($ENV{WORKER_CLASSES}) {
  my @web = grep { !$top{$_} } qw(MessagePort MessageEvent BroadcastChannel);
  rename_names(0, $#lines, \@web, '', '__Wt') if @web;
}
print join "\n", @lines;
EOF_BLOCKS
)"

# Node's stream constructors are plain functions that construct when called
# without `new` (`Readable({ read() {} })`, `stream.Writable({...})`,
# `assert(Duplex() instanceof Duplex)`), and about a dozen files rely on it.
# Here they are classes, and a class called as a function throws (and the
# engine misreports it as `Readable is not defined`). The test body's calls are
# therefore spelled with `new`; a member access, an existing `new` and a
# `function Readable(` declaration are left alone.
CALL_STREAM_CLASSES='s/(?<![\w\$.])(?<!new )(?<!function )((?:stream\.)?(?:Readable|Writable|Duplex|Transform|PassThrough)\()/new $1/g'
CALL_STREAM_CLASSES="$CALL_STREAM_CLASSES"';s/(?<![\w\$.])(?<!new )(?<!function )((?:zlib\.)?(?:Deflate|Inflate|Gzip|Gunzip|DeflateRaw|InflateRaw|Unzip|BrotliCompress|BrotliDecompress|ZstdCompress|ZstdDecompress)\()/new $1/g'

# ---------------------------------------------------------------------------
# Emit the bundle.
# ---------------------------------------------------------------------------
{
  echo "// ==== zun-node bundle of $(basename "$SRC") ===="
  # One `cat` over the whole list (a `cat` per file was ~1.7 s on Windows).
  set --
  while read -r file; do
    [ -n "${file:-}" ] && set -- "$@" "$ROOT/$file"
  done <<EOF_FILES
$FILES
EOF_FILES
  # Over Node's own streams the classes are values, and a class over a value
  # names it as a member, or its methods are not found.
  cat "$@" | perl -pe 's/^(class \w+ extends )(Readable|Writable|Duplex|Transform|PassThrough|Stream)\b/$1__node_stream.$2/'
  # Every member name the inlined library declares (see DECLARE_DERIVED_FIELDS).
  LIB_MEMBERS="$OUT.members"
  perl -ne '$c = 1 if /^(?:export\s+)?(?:abstract\s+)?class\s/; $c = 0 if /^\}/; print "$1\n" if $c && /^ {2}(?:static\s+|async\s+|get\s+|set\s+|readonly\s+|private\s+|public\s+|protected\s+|\*\s*)*([A-Za-z_\$][\w\$]*)\s*[(:;=?!]/' "$@" | sort -u > "$LIB_MEMBERS"
  # The same scan per class: `E <class> <base>` and `M <class> <member>` lines,
  # so a test class extending a known library class only skips the members of
  # its own base chain (see DECLARE_DERIVED_FIELDS).
  perl -ne 'if (/^(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_\$][\w\$]*)(?:\s+extends\s+([A-Za-z_\$][\w\$]*))?/) { $c = $1; print "E\t$c\t" . ($2 // "") . "\n"; next; } $c = "" if /^\}/; print "M\t$c\t$1\n" if $c ne "" && /^ {2}(?:static\s+|async\s+|get\s+|set\s+|readonly\s+|private\s+|public\s+|protected\s+|\*\s*)*([A-Za-z_\$][\w\$]*)\s*[(:;=?!]/' "$@" > "$LIB_MEMBERS.classes"
  echo "const __filename: string = $(json_string "$TEST_PATH");"
  echo "const __dirname: string = $(json_string "$TEST_DIR");"
  # Node's `process.argv[1]` is the main script. Run directly, the engine
  # reports the bundle there, and a test that re-executes itself through
  # `fork(process.argv[1])` would hand the launcher a bundle to bundle again.
  # Under the launcher, ZUN_NODE_ARGV already carries the original path.
  echo "if (process.env.ZUN_NODE_ARGV === undefined && Number(process.argv.length) > 1) process.argv[1] = __filename;"
  # Node's `test/common/index.js` raises net's attempt timeout tenfold (through
  # `platformTimeout`) as soon as it loads, so the CI's slow machines do not
  # trip the happy-eyeballs race; two `test-net-autoselectfamily-*` files
  # assert the raised value. Done here because `common.ts` does not inline net.
  if grep -q '^const __node_net: any' "$@"; then
    echo "__node_net.setDefaultAutoSelectFamilyAttemptTimeout(common.platformTimeout(__node_net.getDefaultAutoSelectFamilyAttemptTimeout() * 10));"
  fi
  # The builtin registry and `require.main` (ZUN_NODE_REQUIRE only; see the
  # header). One declaration scan over the inlined files, then an in-shell
  # membership test per specifier -- a `grep` per specifier cost about a
  # second a bundle on Windows. Only a module object named `__node_<something>`
  # can be registered, and only under a specifier that is a Node builtin id: a
  # harness specifier (`../common/*`) is not a module `require` resolves, and
  # an `internal/*` surface is not a builtin in Node either.
  #
  # `__modInitMain()` is last, and it is here rather than in the library
  # because the module record it builds reads `__filename`, which is declared
  # just above. It is the position Node's own
  # `setOwnProperty(module.require, 'main', process.mainModule)` occupies.
  if [ -n "${ZUN_NODE_REQUIRE:-}" ]; then
    declared="$(grep -ho '^const __node_[A-Za-z0-9_]*' "$@" | sed 's/^const //' | sort -u)
"
    printf '%s\n' "$MODULE_SPECS" | while read -r name obj canons; do
      [ -n "${name:-}" ] || continue
      case "$name" in '[.][.]/'*|internal/*) continue;; esac
      case "$obj" in __node_*) ;; *) continue;; esac
      case "
$declared" in *"
$obj
"*) ;; *) continue;; esac
      printf '__modRegisterBuiltin("%s", %s);\n' "$name" "$obj"
    done
    echo "__modInitMain();"
    # Precompiled fixtures. The engine cannot compile a file at run time
    # under `--ext` (zun#107: `new Function` throws EvalError once an
    # extension is loaded), and every bundle of this corpus runs with `--ext`.
    # So each `.js`/`.cjs` file the runner downloaded under
    # `<test dir>/../fixtures` (test/module/NODE_FIXTURES.txt) is compiled
    # *ahead of time*, here, as the body of Node's CommonJS wrapper
    # `function (exports, require, module, __filename, __dirname)`, and
    # registered under its absolute path. `Module._extensions['.js']` runs the
    # registered body when the resolver lands on that file, so resolution,
    # the cache, `module.children` and the parent chain are the real ones; a
    # file the program writes at run time still has no compiled body and keeps
    # throwing ERR_ZUN_NO_RUNTIME_COMPILER.
    #
    # A fixture's `require('<...>/common')` is the harness, which is not a file
    # the resolver can find: it is spelled `__zunFixtureCommon`, an alias of
    # the inlined harness object (a bare `common` would read the fixture's own
    # `const common` in its temporal dead zone).
    fixture_root="$(cd "$SRC_DIR/.." 2>/dev/null && pwd)/fixtures"
    if [ -d "$fixture_root" ]; then
      echo "const __zunFixtureCommon: any = common;"
      find "$fixture_root" -type f \( -name '*.js' -o -name '*.cjs' \) | sort | while read -r fixture; do
        native="$fixture"
        if command -v cygpath >/dev/null 2>&1; then native="$(cygpath -w "$fixture")"; fi
        echo "__modRegisterCompiled($(json_string "$native"), function (exports: any, __zunFixtureRequire: any, module: any, __filename: any, __dirname: any): any {"
        perl -pe 's/^\x{FEFF}//; s/^\s*["\x27]use strict["\x27];?//; s/\brequire\(\s*["\x27](?:\.\.\/)+common["\x27]\s*\)/__zunFixtureCommon/g; s/(?<![\w\$.-])require(?=[.(\[])/__zunFixtureRequire/g' "$fixture"
        echo
        echo "});"
      done
    fi
  fi
  # Names an inlined module declares at top level *and* exports as themselves
  # (`name,` or `name: name,`); see SELF_EXPORTS.
  top_decls="$(grep -hoE '^(function|const|let|class) [A-Za-z_$][A-Za-z0-9_$]*' "$@" \
    | sed -E 's/^[a-z]+ //' | sort -u)"
  local_decls="$(grep -hoE '^[[:space:]]+(const|let|var) [A-Za-z_$][A-Za-z0-9_$]*' "$@" | sed -E 's/^ *[a-z]+ //' | sort -u)"
  self_exports=" $(grep -hoE '^[[:space:]]+[A-Za-z_$][A-Za-z0-9_$]*(: [A-Za-z_$][A-Za-z0-9_$]*)?,?[[:space:]]*$' "$@" \
    | sed -E 's/^[[:space:]]+//; s/,?[[:space:]]*$//' \
    | awk -F': ' 'NF == 1 || $1 == $2 { print $1 }' | sort -u \
    | comm -12 - <(printf '%s\n' "$top_decls") | tr '\n' ' ')"

  # The `console` receiver rule above is textual, so it also fires inside a
  # quoted string (`'Assertion failed: console.assert ...'` in
  # test-console.js). The perl pass puts the name back inside single- and
  # double-quoted literals; nothing a test writes spells `__zunConsole` itself.
  # Likewise a `require('...')` inside a double-quoted literal is the source of
  # a `-e`/`-pe` child (test-timers-immediate-promisified.js), which bundles it
  # itself: it is masked before the rewrite and put back after it.
  # The ZUN_NODE_REQUIRE rename is undone the same way where it is not a call
  # (`'Please use require.main ...'`, DEP0144's text); a quoted `require(` stays
  # renamed so the unresolved-require check below does not fire on data.
  #
  # The `.then(common.mustCall` rewrite in the sed script is per line, so a
  # reaction list that opens at the end of a line -- `p.then(\n
  # common.mustCall(...),\n  common.mustNotCall()\n)`, the shape of every
  # multi-line `tracePromise(...).then(` in the diagnostics_channel corpus --
  # kept the boxed helpers, which `then` never invokes. The second perl pass
  # tracks the open reaction list by parenthesis depth and rewrites each
  # argument that starts a line at depth one. Line numbers do not move.
  BODY_OUT="$OUT.body"
  perl -pe "$CALL_STREAM_CLASSES" "$SRC" \
    | perl -pe 's/("(?:[^"\\\n]|\\.)*")/my $t = $1; $t =~ s#\brequire\(#__zunStrRequire(#g; $t/ge' \
    | sed -f "$REWRITE" \
    | perl -ne 'if ($d > 0) { s/^(\s*)common\.must/$1__commonMust/ if $d == 1; my $o = () = /\(/g; my $c = () = /\)/g; $d += $o - $c; $d = 0 if $d < 0; print; next } print; $d = 1 if /\.(?:then|catch|finally)\(\s*$/;' \
    | perl -pe 's/(\x27(?:[^\x27\\\n]|\\.)*\x27|"(?:[^"\\\n]|\\.)*")/my $t = $1; $t =~ s#__zunConsole#console#g; $t =~ s#__zunStrRequire\(#require(#g; $t =~ s#__zunRequire(?!\()#require#g; $t/ge' \
    | awk -v selfx="$self_exports" -v CANONS="$(printf '%s\n' "$MODULE_SPECS" | awk 'NF >= 3 && $3 != "-" { printf "%s=%s;", $2, $3 }')" "$UNPACK_MODULE_DESTRUCTURING" | LIB_MEMBERS="$LIB_MEMBERS" perl -e "$DECLARE_DERIVED_FIELDS" \
    | perl -e "$HOIST_FORWARD_CONSTS" \
    | TOP_DECLS="$(tr '\n' ' ' <<< "$top_decls")" LOCAL_DECLS="$(tr '\n' ' ' <<< "$local_decls")" WRAP_BODY="${WRAP_BODY#0}" WORKER_CLASSES="${WANTS_WORKER_THREADS#no}" perl -e "$RENAME_BLOCK_LOCALS" \
    | perl -e "$LOOSEN_TYPES" > "$BODY_OUT"
  # A code fixture the pre-pass marked as a prelude (a destructured
  # `require(fixtures.path(...))`) is written at module level, before the
  # body and its wrapper, already rewritten like the body.
  perl -ne 'print if /^\/\/\@\@zun-prelude-begin/ .. /^\/\/\@\@zun-prelude-end/' "$BODY_OUT"
  if grep -qE '^// Flags:.*--expose[-_]gc' "$SRC"; then echo "__processExposeGc();"; fi
  echo "// ==== test body ===="
  if [ "$WRAP_BODY" = 1 ]; then echo "function __zunTestBody(): any {"; fi
  perl -ne 'print unless /^\/\/\@\@zun-prelude-begin/ .. /^\/\/\@\@zun-prelude-end/' "$BODY_OUT"
  rm -f "$BODY_OUT"
  if [ "$WRAP_BODY" = 1 ]; then echo "}"; echo "__zunTestBody();"; fi
  # Loading one of these warns; the warning comes on a later tick.
  for old in _stream_duplex _stream_passthrough _stream_readable _stream_transform _stream_wrap _stream_writable _tls_common _tls_wrap; do
    if grep -q "require('$old')" "$SRC"; then
      case $old in _stream_wrap) code=DEP0125;; _stream_*) code=DEP0193;; *) code=DEP0192;; esac
      family=${old#_}
      printf 'process.emitWarning("The %s module is deprecated. Use `node:%s` instead.", "DeprecationWarning", "%s");\n' "$old" "${family%%_*}" "$code"
    fi
  done
  echo "// ==== harness epilogue: settle the loop, emit 'exit', check call counts ===="
  echo "__zunHarnessFinish();"
} > "$OUT"
rm -f "$OUT.members"

# A module-scope declaration cannot shadow an engine global: `function
# setTimeout` (timers.ts) and `class Blob` (buffer.ts) are 'duplicate function
# declaration' / 'duplicate class' (https://github.com/UrubuCode/zun/issues/111,
# #108). Every such name the bundle declares is renamed to `__zunShadow_<name>`
# throughout the bundle, which keeps the shims' semantics: the test's bare
# `setTimeout(...)` still reaches the inlined implementation. Member reads
# (`globalThis.setTimeout`), explicit object keys (`{ setTimeout: ... }`) and
# quoted text are left alone.
for shadow in setTimeout setInterval clearTimeout clearInterval queueMicrotask Blob File; do
  if grep -qE "^(export )?(async )?(function|class) $shadow\b" "$OUT"; then
    # (`\\\$` reaches perl as `\$`: a bare `$'` inside the class would be
    # perl's postmatch variable, which silently dropped the quote from it.)
    perl -pi -e "s/(?<![.\\w\\\$'\"\`])$shadow\\b(?!\\s*:(?!:))/__zunShadow_$shadow/g" "$OUT"
  fi
done
# The rename above also hits a *class method* of the same name (`net.Socket`,
# `http.ClientRequest`, ... declare `setTimeout(msecs, cb) { ... }`), while
# its call sites (`socket.setTimeout(...)`) are member reads that keep the
# original name: restore the declarations. A method declaration is an indented
# `name(<params without parens>)[: type] {` line; a call that passes a callback
# has a nested `(` and is left renamed.
perl -pi -e 's/^(\s+(?:static\s+|async\s+)*)__zunShadow_(\w+)(\s*\([^()]*\)\s*(?::[^{;=]*)?\{\s*)$/$1$2$3/' "$OUT"

# `require(fixtures.path('a', 'b.js'))` loads a data fixture (the WHATWG URL
# tests' tables). There is no CommonJS loader, so a fixture that exists next to
# the test (`<test dir>/../fixtures/...`, where the runner downloads the ones a
# module lists in `test/<module>/NODE_FIXTURES.txt`) is inlined in place: a
# `.json` file as a parenthesized expression, a `.js` file as an IIFE that
# hands its `module.exports` back. A missing fixture is left alone and fails
# the unresolved-require check below.
FIXTURE_DIR="$(cd "$SRC_DIR/.." 2>/dev/null && pwd)/fixtures"
if grep -q "fixtures\.path" "$OUT"; then
  FIXTURE_DIR="$FIXTURE_DIR" perl -0pi -e '
    sub __fixture {
      my ($args) = @_;
      my @parts = ($args =~ /'"'"'([^'"'"']*)'"'"'/g);
      my $file = join("/", $ENV{FIXTURE_DIR}, @parts);
      return undef unless -f $file;
      open(my $fh, "<", $file) or return undef;
      local $/; my $text = <$fh>; close($fh);
      $text =~ s/^\x{FEFF}//;
      $text =~ s/^\s*["'"'"']use strict["'"'"'];?//m;
      return "(" . $text . ")" if $file =~ /\.json$/;
      return "((function (): any { const module: any = { exports: {} }; const exports: any = module.exports;\n" . $text . "\nreturn module.exports; })())";
    }
    s{require\(\s*fixtures\.path\(\s*((?:'"'"'[^'"'"']*'"'"'\s*,?\s*)+)\)\s*\)}{ my $r = __fixture($1); defined $r ? $r : $& }ge;
  ' "$OUT"
fi


# `mock.timers` and the bare `Date`.
#
# `MockTimers.enable({ apis: ['Date'] })` replaces `globalThis.Date`, as Node
# does, but a bare `Date` in a bundle is the engine's intrinsic and never reads
# the global, so `new Date()` and `Date.now()` would keep the real clock. In a
# test that enables mock timers, every bare `Date` of the *test body* is
# therefore spelled `globalThis.Date` (`new globalThis.Date(...)` reaches the
# replacement; member reads, object keys and quoted text are left alone).
if grep -q "timers\.enable" "$OUT" && grep -q "^// ==== test body ====" "$OUT"; then
  perl -pi -e '
    $body = 1 if /^\/\/ ==== test body ====/;
    $body = 0 if /^\/\/ ==== harness epilogue/;
    if ($body && !/^\s*\/\//) {
      s{(\x27(?:[^\x27\\]|\\.)*\x27|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|(?<![.\w\$])Date\b(?!\s*:(?!:))}{defined $1 ? $1 : "globalThis.Date"}ge;
    }
  ' "$OUT"
fi
# `Buffer()` / `new Buffer()` and DEP0005.
#
# Node emits the DEP0005 deprecation warning from `lib/buffer.js` the first
# time the legacy constructor is called from code outside `node_modules`
# (always, under `--pending-deprecation`). The constructor here is the
# engine's global, which knows nothing of `process`, so the warning is this
# library's to emit: every call of the legacy constructor in the *test body*
# (never in the inlined modules) goes through `__bufLegacyBuffer`, which emits
# the warning once and then calls the engine constructor. A test body is never
# inside `node_modules`, so the warning is unconditional. Member reads
# (`x.Buffer(`), names ending in `Buffer`, quoted text and the `<Buffer (`
# spelling of an inspected buffer inside a regular expression are left alone.
if grep -q "^// ==== test body ====" "$OUT" \
   && sed -n '/^\/\/ ==== test body ====/,/^\/\/ ==== harness epilogue/p' "$OUT" \
      | grep -vE '^\s*//' | grep -qP '(?<![.\w$])(?:new\s+)?Buffer\s*\('; then
  perl -pi -e '
    if (/^\/\/ ==== test body ====/) {
      $body = 1;
      $_ = "let __bufLegacyWarned: boolean = false;\n"
         . "function __bufLegacyBuffer(a?: any, b?: any, c?: any): Buffer {\n"
         . "  if (!__bufLegacyWarned) {\n"
         . "    __bufLegacyWarned = true;\n"
         . "    process.emitWarning(\x27Buffer() is deprecated due to security and usability issues. Please use the Buffer.alloc(), Buffer.allocUnsafe(), or Buffer.from() methods instead.\x27, \x27DeprecationWarning\x27, \x27DEP0005\x27);\n"
         . "  }\n"
         . "  return new Buffer(a, b, c);\n"
         . "}\n" . $_;
      next;
    }
    $body = 0 if /^\/\/ ==== harness epilogue/;
    if ($body && !/^\s*\/\//) {
      s{(\x27(?:[^\x27\\]|\\.)*\x27|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|(?<![.\w\$<])(?:new\s+)?Buffer(\s*\()}{defined $1 ? $1 : "__bufLegacyBuffer$2"}ge;
    }
  ' "$OUT"
fi

# Any `require` left over means the test needs a module the bundler does not
# know; fail loudly rather than letting the engine report a mystery.
# A `require(` inside a one-line string literal (the source text of a `-pe`
# child, as in test-timers-timeout-promisified.js) is text, not a call.
unresolved_requires() {
  perl -ne 'my $t = $_; $t =~ s{\x27(?:[^\x27\\\n]|\\.)*\x27|"(?:[^"\\\n]|\\.)*"}{""}g; print "$.:$_" if $t =~ /require\(/ && $t !~ m{^\s*[*/]};' "$OUT"
}
if [ -n "$(unresolved_requires)" ]; then
  echo "bundle_node_test.sh: unresolved require() in $(basename "$SRC"):" >&2
  unresolved_requires >&2 || true
  exit 1
fi
if [ -n "${EVAL_SRC:-}" ]; then
  perl -pi -e 's/__zunEvalRequire\(/require(/g; s/__zunEvalConsole/console/g' "$OUT"
fi
