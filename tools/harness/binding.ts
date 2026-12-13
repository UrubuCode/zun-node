// `internal/test/binding` and `internal/errors` — the two internal surfaces the
// `dns` corpus opens under `--expose-internals`.
//
// This is a *harness* file, not a library module. Nine of the twenty-seven
// `test-dns*.js` files begin by replacing a method on
// `internalBinding('cares_wrap')` — `getaddrinfo`, `getnameinfo` or
// `ChannelWrap.prototype.queryA` — *before* requiring `dns`, so that they can
// drive the error paths (`ENOMEM`, `ENOENT`, `EPERM`) and the result shapes
// without a DNS server. That is only possible because `src/dns/dns.ts` is
// written against a binding object of the same shape as Node's; this file hands
// that object to `require('internal/test/binding')` and nothing else.
//
//   * `internalBinding('cares_wrap')` is `__dnsCares` itself, so a test's
//     replacement is seen by the module.
//   * `internalBinding('uv')` is the `UV_*` constant table, built by inverting
//     `util.getSystemErrorMap()` — which is already libuv's own errno table,
//     already selected for this platform (see `__UV_ERRNO_TABLE` in
//     `src/util/util.ts`). Restating the numbers here would be a second copy
//     that could disagree with the one `DNSException` reads back through
//     `util.getSystemErrorName`.
//   * `internal/errors` exposes `DNSException`, which `test-dns-memory-error.js`
//     constructs directly.
//
// Node's own `internal/test/binding.js` warns the moment it is loaded, and two
// files in the corpus assert that warning with `common.expectWarning`. The
// warning is emitted here for the same reason and with the same text; it is
// delivered on the next tick (as in Node), so a test that registers its
// expectation after the require still sees it.

const __harnessUvConstants: any = {};

// libuv's errno table, keyed by name. `util.getSystemErrorMap()` answers
// `errno -> [name, message]`, which is the same data read the other way round.
for (const __harnessUvEntry of util.getSystemErrorMap()) {
  __harnessUvConstants["UV_" + String(__harnessUvEntry[1][0])] = __harnessUvEntry[0];
}
__harnessUvConstants.errname = (err: any): string => {
  const entry: any = util.getSystemErrorMap().get(err);
  return entry === undefined ? "Unknown system error " + String(err) : entry[0];
};
__harnessUvConstants.getErrorMessage = (err: any): string => {
  const entry: any = util.getSystemErrorMap().get(err);
  return entry === undefined ? "Unknown system error " + String(err) : entry[1];
};

// `internalBinding('buffer')` — opened (and only opened) by
// `test-process-binding.js`. Each member is the realm `Buffer`'s own
// operation under the name Node's C++ binding gives it, never a stand-in.
const __harnessBufferBinding: any = {
  byteLengthUtf8(s: any): number {
    return Buffer.byteLength(String(s), "utf8");
  },
  compare(a: any, b: any): number {
    return Buffer.compare(a, b);
  },
};

// `internalBinding('timers')` — `test-timers-ordering.js` reads the loop clock
// as `getLibuvNow()`, libuv's integer millisecond count since the loop started.
// The scheduling toggles are accepted and ignored: this platform's loop is the
// engine's own, and `src/timers/timers.ts` keeps the ref accounting.
// The clock the engine's timers run on is the VM's *virtual* clock, which
// `Date.now()` follows and `performance.now()` does not (it is real time, and
// in this engine an epoch-based value). Measured from the start of the run and
// floored to whole milliseconds, like libuv's loop time: a 1 ms timer then
// always reads at least 1 later, and the value stays below 2^26
// (test-timers-now.js, test-timers-ordering.js).
const __harnessLoopStart: any = { ms: Number(Date.now()) };
const __harnessTimersBinding: any = {
  getLibuvNow(): number {
    return Math.floor(Number(Date.now()) - Number(__harnessLoopStart.ms));
  },
  scheduleTimer(duration: any): void {},
  toggleTimerRef(value: any): void {},
  toggleImmediateRef(value: any): void {},
};

const __node_internal_test_binding: any = {
  internalBinding(name: any): any {
    if (name === "cares_wrap") return __dnsCares;
    if (name === "uv") return __harnessUvConstants;
    if (name === "buffer") return __harnessBufferBinding;
    if (name === "udp_wrap") {
      const udpWrap: any = (globalThis as any).__zunNodeUdpWrap;
      if (udpWrap !== undefined && udpWrap !== null) return udpWrap;
    }
    if (name === "timers") return __harnessTimersBinding;
    if (name === "http2") {
      const http2Binding: any = (globalThis as any).__zunHttp2Binding;
      if (http2Binding !== undefined && http2Binding !== null) return http2Binding;
    }
    // `internalBinding('performance')` — `test-performanceobserver.js` reads
    // `observerCounts`, which src/perf_hooks/perf_hooks.ts publishes.
    if (name === "performance") {
      const perfBinding: any = (globalThis as any).__zunPerfBinding;
      if (perfBinding !== undefined && perfBinding !== null) return perfBinding;
    }
    if (__webBindings[name] !== undefined) return __webBindings[name];
    throw new Error("internalBinding: " + String(name) + " is not served by the harness");
  },
  primordials: {},
};

process.emitWarning(
  "These APIs are for internal testing only. Do not use them.",
  "internal/test/binding",
);
