// The `test/common` harness Node's own test files require, reduced to what the
// corpus actually uses — but with the call-count verification real, not stubbed.
//
// `common` and `fixtures` keep Node's names so the bundler can simply delete the
// `require` lines and let these bindings take over.
//
// ---------------------------------------------------------------------------
// How the counts are verified: the exit mechanism
// ---------------------------------------------------------------------------
//
// Node's `test/common/index.js` registers `process.on('exit', runCallChecks)` at
// load time, so every `mustCall` wrapper is checked once the event loop has
// drained. Reproducing that needs three things this harness now has:
//
//   1. `process` is an EventEmitter (../../src/process/process.ts), so
//      `process.on('exit')` and `process.emit('exit')` exist at all.
//   2. The harness registers its own 'exit' listener here, at load time — ahead
//      of any listener the test body adds, exactly as in Node.
//   3. Something has to decide that the loop is empty and emit 'exit'. The VM
//      drains its unified loop (timers + microtasks) after the main script
//      returns, but exposes no "about to exit" hook, so the bundler appends one
//      statement — `__zunHarnessFinish();` — as the last line of the program.
//      That starts a *settle loop*: a chain of engine timer turns, each of which
//      yields to the VM's timer and microtask queues. A turn counts as idle when
//      `process.nextTick` has nothing pending **and** `node:timers` has no
//      ref'd timer armed; after `__IDLE_ROUNDS` consecutive idle turns (or
//      `__MAX_ROUNDS` turns in all, the guard against a test that never settles)
//      the chain emits 'exit' and, if a check failed, exits non-zero.
//
// Pending timers used to be invisible to the loop, which made the exit decision
// a heuristic. They are not any more: `src/timers/timers.ts` owns every Node
// timer, so it can report how many ref'd ones are still armed
// (`__timerPendingRefs()`) and how long until the earliest is due
// (`__timerNextDelay()`). The loop uses the first to stay awake and the second
// to pick its own next delay, so a pending `setTimeout(fn, 1000)` neither ends
// the run early nor spends a thousand turns getting there — the VM's virtual
// clock jumps straight to the due time. What remains outside the loop's view is
// an `unref()`'d timer, which is exactly what Node also declines to wait for.
//
// The loop arms its own turn through the `zun:core` `timers` namespace rather
// than the global `setTimeout`, for two reasons: a harness turn is not Node
// work and must not count as a pending ref, and the global is
// `src/timers/timers.ts`' Node-shaped function, which would allocate a
// `Timeout` object per turn.

// ---------------------------------------------------------------------------
// Why every helper here hands back a *boxed* function
// ---------------------------------------------------------------------------
//
// A function value cannot be returned out of an object-literal method or a
// class method in this engine: the caller receives `null` (object literal) or
// `undefined` (class method). `common.mustCall(fn)` is exactly that shape, so
// the wrapper is handed back through `__evBox` (../../src/events/events.ts),
// which routes it through a one-element array and yields the `functionBox`
// record the engine itself uses on that lane. The record is an object, so it
// returns intact; it stays callable with the exact argument count; it keeps one
// identity even inside another array; and `events`, `assert` and `process` all
// unwrap it, so `ee.on('x', common.mustCall())` and
// `assert.strictEqual(listener, hello)` behave as written.

const __IDLE_ROUNDS: number = 24;
const __MAX_ROUNDS: number = 1024;

// The round budget is a count of settle turns, which is the right guard for a
// program whose only pending work is timers and ticks: those run on the VM's
// virtual clock, so a thousand turns cost no real time at all. Asynchronous
// I/O is the one kind of work that does not fit that measure — a turn with a
// live handle in it blocks inside `ioPoll` (see src/io/io.ts), so its turns are
// real milliseconds and a thousand of them is not a generous budget but a
// single second. While `__ioPendingRefs()` is positive the guard is therefore a
// *deadline* instead of a count, and this is it.
const __IO_DEADLINE_MS: number = 12000;

// Registered wrappers, checked when 'exit' fires.
const __mustCallChecks: any[] = [];
const __harnessState: any = { skipped: false, warningExpectations: [], failures: [] };

function __harnessFail(message: string): void {
  __harnessState.failures.push(message);
  host.stderrWrite("Mismatched function call: " + message + "\n");
  process.exitCode = 1;
}

// Read once at load: a test may replace `globalThis.process` before its first
// `mustCall` (test-timers-process-tampering.js).
const __commonTraceCalls: boolean = process.env.ZUN_NODE_MUSTCALL_TRACE !== undefined;

// `common.mustCall` / `common.mustCallAtLeast` share this wrapper.
function __mustCallInner(fn: any, criteria: any, field: string, bare?: any): any {
  let target: any = fn;
  let expected: any = criteria;
  if (typeof fn === "number") {
    expected = fn;
    target = undefined;
  }
  if (expected === undefined) expected = 1;
  if (typeof expected !== "number") {
    throw new TypeError('Invalid ' + field + ' value: ' + String(expected));
  }

  const record: any = { actual: 0, expected: expected, field: field, name: "<anonymous>" };
  if (target !== undefined && target !== null) {
    const named: any = target.name;
    if (typeof named === "string" && named !== "") record.name = named;
  }
  // Debugging aid: with ZUN_NODE_MUSTCALL_TRACE set, a mismatch also prints
  // where the wrapper was created (the engine's stack frames carry source
  // offsets into the bundle).
  if (__commonTraceCalls) record.site = String(new Error("site").stack);
  __mustCallChecks.push(record);

  // A function expression (not a declaration) with no declared parameters, so
  // `arguments` is available and the forwarded arity is exact.
  const wrapper: any = function (): any {
    record.actual = Number(record.actual) + 1;
    if (target === undefined || target === null) return undefined;
    const passed: any[] = [];
    const count = Number(arguments.length);
    for (let i = 0; i < count; i++) passed.push(arguments[i]);
    // The receiver passes through: `mustCall(function () { this.close(); })`.
    // `Reflect.apply`, because the other two spellings each lose something in
    // this engine: `apply` drops a function-valued result (zun#169), which
    // `mustCall((next) => () => ...)` in test-readline-keys.js returns, and a
    // plain call of a function declaration that mentions `this` shifts its
    // arguments (zun#117), as `handler` of test-fs-mkdtemp.js does. With fewer
    // arguments than parameters `Reflect.apply` is the one that shifts them
    // (`(err, res) => ...` called with the error alone), and `apply` is right.
    const receiver: any = this;
    const inner: any = __evUnbox(target);
    if (count < Number(inner.length)) return inner.apply(receiver, passed);
    return Reflect.apply(inner, receiver, passed);
  };
  // `bare` asks for the wrapper itself rather than the box -- see the
  // `__commonMustCall` family below for the one caller that needs it. That
  // caller is a promise reaction, whose receiver is always `undefined`, so its
  // wrapper does not read `this`: a function expression that reads both `this`
  // and `arguments` gets an empty `arguments` as a reaction (zun#116).
  if (bare === true) {
    return function (): any {
      record.actual = Number(record.actual) + 1;
      if (target === undefined || target === null) return undefined;
      const passed: any[] = [];
      const count = Number(arguments.length);
      for (let i = 0; i < count; i++) passed.push(arguments[i]);
      return __evCall(target, passed);
    };
  }
  return __evBox(wrapper);
}

// ---------------------------------------------------------------------------
// The un-boxed spellings: `common.mustCall` & co. as top-level functions
// ---------------------------------------------------------------------------
//
// A `functionBox` is invisible to `Promise.prototype.then`. `typeof box` is
// `"function"` and `box()` calls it, but `Promise.resolve(1).then(box)` never
// invokes it: `promiseThen`'s `callback_arg`
// (crates/zun_interp/src/collections.rs) accepts only a `Value::Function`, so
// an object-wrapped callable silently becomes `None` and the reaction is
// attached with no handler. That is what stops every test whose last line is
// `assert.rejects(...).then(common.mustCall())` -- 21 of the 227 files in the
// `fs` corpus alone.
//
// A *bare* function works there, and a bare function is what a **top-level
// function** can hand back: the value is lost only on the way out of an
// object-literal method (the caller reads `null`) or a class method
// (`undefined`), which is why the object above has to box. So the four
// helpers exist twice: as the object-literal methods, unchanged, and as these
// top-level functions, which `tools/bundle_node_test.sh` rewrites
// `.then(common.mustCall` and its siblings to.
//
// The rewrite is scoped to a *reaction position* -- `.then(`, `.catch(`,
// `.finally(` -- and not to every `common.mustCall` in a file, because the
// box is not a wart. A bare function handed to `src/domain/domain.ts`'
// `intercept` comes back boxed, so `test-domain-intercept.js`'
// `assert.strictEqual(err.domainBound, mustNotCall)` stops holding if the
// helper hands out a bare one everywhere. A reaction is the one position
// where the box buys nothing, since it is never invoked at all.
function __commonMustCall(fn?: any, exact?: any): any {
  return __mustCallInner(fn, exact, "exact", true);
}

function __commonMustCallAtLeast(fn?: any, minimum?: any): any {
  return __mustCallInner(fn, minimum, "minimum", true);
}

function __commonMustNotCall(message?: any): any {
  const label: string =
    message === undefined || message === null
      ? "function should not have been called"
      : String(message);
  const wrapper: any = function (): any {
    __harnessFail(label);
    throw new Error(label);
  };
  // Node's helper is `function mustNotCall(...)`, and messages such as
  // "Missing expected rejection (mustNotCall)." read that name.
  Object.defineProperty(wrapper, "name", { value: "mustNotCall" });
  return wrapper;
}

function __commonMustSucceed(fn?: any, exact?: any): any {
  const inner: any = function (): any {
    const err: any = arguments[0];
    if (err !== undefined && err !== null) {
      __harnessFail("mustSucceed received an error: " + String(err.message));
      throw err;
    }
    if (fn === undefined || fn === null) return undefined;
    const passed: any[] = [];
    const count = Number(arguments.length);
    for (let i = 1; i < count; i++) passed.push(arguments[i]);
    return __evCall(fn, passed);
  };
  return __mustCallInner(inner, exact, "exact", true);
}

function __runCallChecks(): void {
  if (__harnessState.skipped) return;
  for (const record of __mustCallChecks) {
    const actual = Number(record.actual);
    const expected = Number(record.expected);
    const ok =
      record.field === "minimum" ? actual >= expected : actual === expected;
    if (!ok) {
      __harnessFail(
        record.name +
          " called " +
          String(actual) +
          " times, expected " +
          (record.field === "minimum" ? "at least " : "exactly ") +
          String(expected) +
          (record.site === undefined ? "" : "\n" + String(record.site)),
      );
    }
  }
  for (const expectation of __harnessState.warningExpectations) {
    if (!expectation.seen) {
      __harnessFail("expected warning " + String(expectation.name) + " was never emitted");
    }
  }
}

// `common.hasIPv6`, probed rather than assumed: bind the IPv6 loopback through
// the shared I/O loop and throw the handle away. See the `hasIPv6` entry below
// for why this is a probe and not an interface enumeration.
function __zunHarnessHasIPv6(): boolean {
  if (!__ioAvailable()) return false;
  const ops: any = __ioOps();
  const payload: any = ops.listen("::1", 0, 1, 0);
  if (__ioFailed(payload)) return false;
  ops.close(Number(__ioFields(payload)[0]));
  return true;
}

// Registered at load time, so it runs ahead of any 'exit' listener the test adds
// — the same ordering Node's `test/common` gets from being required first.
process.on("exit", __runCallChecks);

// The VM's own macrotask tier, reached by namespace so the harness turn is not
// one of Node's timers. See the note at the top of this file.
import { timers as __harnessTimers } from "zun:core";

// Started by the single statement the bundler appends after the test body.
//
// `__zunHarnessStep` is a top-level function declaration rather than a closure,
// because the checker only accepts a statically known function as a
// `setTimeout` callback — an `any`-typed binding holding a function is rejected
// with "`setTimeout` expects a function callback", so the loop state lives in a
// module-level object instead of being captured.
//
// `lastBeforeExit` is set when a `'beforeExit'` listener left nothing but ticks
// behind: they are drained, and the run then ends without a second event.
const __harnessLoop: any = { idle: 0, rounds: 0, deadline: 0, seen: 0, lastBeforeExit: false, timers: 0, started: false };

// A test that throws at its top level never reaches the epilogue.
__processResumeHooks.push(function (): void {
  __zunHarnessFinish();
});

// Read once: a test may replace `globalThis.process`
// (test-timers-process-tampering.js), and the loop must outlive it.
const __harnessProcess: any = process;

function __zunHarnessStep(): void {
  // Drive the shared I/O loop one turn.
  //
  // `src/io/io.ts` deliberately owns no macrotask chain of its own: a pump that
  // re-armed itself always won the queue (that file's header carries the probe)
  // and starved everything else, this loop included. So the settle loop is the
  // driver, and a turn with a live handle in it waits inside `ioPoll` rather
  // than returning at once — which is also what makes a `net` test's timers
  // advance at roughly real speed.
  //
  // The `try` is not defensive clutter. An exception raised inside a socket
  // callback — a failed assertion in a `'data'` listener, say — would otherwise
  // propagate out of this turn and kill the settle loop, and a program whose
  // settle loop is dead never emits `'exit'` and exits **0**: a failing test
  // would be scored as a pass. Node prints such an exception and exits 1, so
  // that is what this does, while keeping the loop alive long enough to report
  // it.
  try {
    __ioPumpOnce();
  } catch (error: any) {
    // With a `process.on('uncaughtException')` listener (or a capture
    // callback) the exception is that listener's, as in Node, and the loop
    // carries on: an `'response'` callback that throws must reach it.
    if (
      Number(__harnessProcess.listenerCount("uncaughtException")) > 0 ||
      (__processUncaught.callback !== undefined && __processUncaught.callback !== null)
    ) {
      __processReportUncaught(error);
    } else {
      const name: any = error === null || error === undefined ? "Error" : error.name;
      const message: any = error === null || error === undefined ? "" : error.message;
      host.stderrWrite("Uncaught " + String(name) + ": " + String(message) + "\n");
      __harnessProcess.exitCode = 1;
    }
  }

  // A turn spent waiting on a socket does not count against the round budget;
  // the deadline above is its guard instead. See `__IO_DEADLINE_MS`.
  const io: number = __ioPendingRefs();
  if (io > 0 && Number(__ioPatience.holders) > 0) {
    // A worker process is still starting (see `__ioPatience` in
    // src/io/io.ts): neither the deadline nor the round budget runs.
    __harnessLoop.deadline = 0;
  } else if (io > 0) {
    if (Number(__harnessLoop.deadline) === 0 || Number(__harnessLoop.seen) !== Number(__ioActivity.events)) {
      __harnessLoop.seen = Number(__ioActivity.events);
      const budget: number = Number(__ioDeadlineOverride.ms) > 0 ? Number(__ioDeadlineOverride.ms) : __IO_DEADLINE_MS;
      __harnessLoop.deadline = Number(Date.now()) + budget;
    }
  } else {
    __harnessLoop.rounds = Number(__harnessLoop.rounds) + 1;
    __harnessLoop.deadline = 0;
  }
  if (__processPendingTicks() > 0 || __timerPendingRefs() > 0 || io > 0) {
    __harnessLoop.idle = 0;
    if (__timerPendingRefs() > 0 || io > 0) __harnessLoop.lastBeforeExit = false;
  } else {
    __harnessLoop.idle = Number(__harnessLoop.idle) + 1;
  }
  const expired: boolean =
    Number(__harnessLoop.deadline) !== 0 &&
    Number(Date.now()) >= Number(__harnessLoop.deadline);
  if (
    Number(__harnessLoop.idle) >= __IDLE_ROUNDS ||
    Number(__harnessLoop.rounds) >= __MAX_ROUNDS ||
    expired
  ) {
    if (Number(__harnessLoop.rounds) < __MAX_ROUNDS) {
      let more: boolean = false;
      try {
        more = __zunHarnessBeforeExit();
      } catch (error: any) {
        // A throwing `'beforeExit'` listener is an uncaught exception.
        __processReportUncaught(error);
      }
      if (more) {
        __harnessLoop.idle = 0;
        __zunHarnessArm();
        return;
      }
    }
    __zunHarnessExit();
    return;
  }
  __zunHarnessArm();
}

// Node's `process` 'beforeExit', which fires when the loop has nothing left to
// do. A listener may schedule more work, and then the loop runs again and
// 'beforeExit' fires once more — so this returns whether that happened. Work
// that is only `unref()`'d does not count, which is exactly what
// `test-timers-unrefed-in-beforeexit.js` checks. The round budget is the guard
// against a listener that schedules forever, the same one Node lacks.
function __zunHarnessBeforeExit(): boolean {
  // `nextTick` work does not keep the loop alive, but it does run before the
  // loop is looked at again.
  // A timer or an immediate that came and went meanwhile was real work, though.
  const drained: boolean =
    __harnessLoop.lastBeforeExit === true && Number(__harnessLoop.timers) === Number(__timerState.nextId);
  __harnessLoop.lastBeforeExit = false;
  if (drained || Number(__harnessProcess.listenerCount("beforeExit")) === 0) return false;
  const code: any = __harnessProcess.exitCode;
  __harnessProcess.emit("beforeExit", code === undefined || code === null ? 0 : Number(code));
  if (__timerPendingRefs() > 0 || __ioPendingRefs() > 0) return true;
  if (__processPendingTicks() === 0) return false;
  __harnessLoop.lastBeforeExit = true;
  __harnessLoop.timers = Number(__timerState.nextId);
  return true;
}

// The longest a turn waits for a timer. The engine really sleeps until a timer
// is due, and a tick or a promise callback that runs after the turn was armed
// may register a handle, which must not sit unpolled for the rest of a long
// delay.
const __MAX_TURN_DELAY: number = 10;

// One settle turn, armed for whenever the next Node timer is due (1ms when none
// is).
function __zunHarnessArm(): void {
  const next: number = __timerNextDelay();
  // While a handle is registered the turn is armed one millisecond out whatever
  // the timers say, because the *virtual* clock must not be fast-forwarded past
  // a pending timer while a socket is still making progress in real time: one
  // turn per virtual millisecond, each blocking a real millisecond inside
  // `ioPoll`, keeps the two in step. See `src/io/io.ts`.
  if (__ioPending() > 0) {
    __harnessTimers.setTimeout(__zunHarnessStep, 1);
    return;
  }
  if (next > __MAX_TURN_DELAY) {
    // Waiting for a timer is not a round of the settle budget.
    __harnessLoop.rounds = Number(__harnessLoop.rounds) - 1;
    __harnessTimers.setTimeout(__zunHarnessStep, __MAX_TURN_DELAY);
    return;
  }
  __harnessTimers.setTimeout(__zunHarnessStep, next > 1 ? next : 1);
}

function __zunHarnessFinish(): void {
  if (__harnessLoop.started === true) return;
  __harnessLoop.started = true;
  __zunHarnessArm();
}

function __zunHarnessExit(): void {
  __processRunExit(undefined);
  // The 'exit' listeners have run, so the state they inspect is settled; now
  // drop whatever is still armed. An `unref()`'d interval is work Node would
  // have abandoned at this point, but the VM's timer heap keeps re-arming it,
  // which would hang the run.
  __timerShutdown();
  // The same for the I/O loop: a listening server is work Node would have
  // abandoned here, and the pump would otherwise keep re-arming.
  __ioShutdown();
  const code: any = __harnessProcess.exitCode;
  if (code !== undefined && code !== null && Number(code) !== 0) {
    host.exitProcess(Number(code));
  }
}

// `globalThis.f(a, ...xs)` does not compile inside a function body
// ("spread arguments are not lowered yet", zun#92); tools/bundle_node_test.sh
// rewrites it to `__zunSpreadCall(globalThis.f, [a].concat(xs))`, which
// unrolls the list into a fixed-arity dynamic call. `this` is not carried, so
// the rewrite is only made for a `globalThis.<name>` callee.
function __zunSpreadCall(f: any, a: any): any {
  const n = Number(a.length);
  if (n === 0) return f();
  if (n === 1) return f(a[0]);
  if (n === 2) return f(a[0], a[1]);
  if (n === 3) return f(a[0], a[1], a[2]);
  if (n === 4) return f(a[0], a[1], a[2], a[3]);
  if (n === 5) return f(a[0], a[1], a[2], a[3], a[4]);
  return f(a[0], a[1], a[2], a[3], a[4], a[5]);
}

function __commonArrayBufferViews(buf: any): any[] {
  const src: Uint8Array = buf;
  const ab: ArrayBuffer = src.buffer;
  const off = Number(src.byteOffset);
  const len = Number(src.byteLength);
  const out: any[] = [];
  out.push(new Int8Array(ab, off, len));
  out.push(new Uint8Array(ab, off, len));
  out.push(new Uint8ClampedArray(ab, off, len));
  if (len % 2 === 0) out.push(new Int16Array(ab, off, len / 2));
  if (len % 2 === 0) out.push(new Uint16Array(ab, off, len / 2));
  if (len % 4 === 0) out.push(new Int32Array(ab, off, len / 4));
  if (len % 4 === 0) out.push(new Uint32Array(ab, off, len / 4));
  if (len % 4 === 0) out.push(new Float32Array(ab, off, len / 4));
  if (len % 8 === 0) out.push(new Float64Array(ab, off, len / 8));
  if (len % 8 === 0) out.push(new BigInt64Array(ab, off, len / 8));
  if (len % 8 === 0) out.push(new BigUint64Array(ab, off, len / 8));
  out.push(new DataView(ab, off, len));
  return out;
}


const common: any = {
  isWindows: process.platform === "win32",
  isLinux: process.platform === "linux",
  isMacOS: process.platform === "darwin",
  isAIX: false,
  isIBMi: false,
  isSunOS: false,
  isFreeBSD: false,
  isOpenBSD: false,
  hasCrypto: false,
  hasIntl: false,
  isDumbTerminal: true,

  // A skipped test is a pass in Node's TAP output; exit 0 so the runner agrees.
  // The pending call counts are abandoned, because the test never ran.
  // Node's `common.spawnPromisified(...)`: `spawn` collecting both streams,
  // resolving `{ code, signal, stderr, stdout }` on 'close' (rejecting with
  // the same shape on 'error'). It reaches `child_process` through
  // `__libModules`, because the harness is inlined into bundles that do not
  // carry that module.
  spawnPromisified(file?: any, args?: any, options?: any): any {
    const cp: any = __libModules.child_process;
    if (cp === undefined || cp === null) {
      throw new Error("common.spawnPromisified: child_process is not in this bundle");
    }
    const state: any = { stdout: "", stderr: "" };
    const child: any = cp.spawn(file, args, options);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (data: any) => {
      state.stderr = state.stderr + String(data);
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (data: any) => {
      state.stdout = state.stdout + String(data);
    });
    // A child that re-runs a script through `process.execPath` is bundled
    // first, which on a loaded machine outlasts the settle loop's I/O deadline
    // (test-timers-immediate-promisified.js). It holds `__ioPatience` until it
    // ends, as a starting `Worker` does; the runner's timeout is the guard.
    const held: any = { on: true };
    __ioPatience.holders = Number(__ioPatience.holders) + 1;
    const release = (): void => {
      if (held.on) {
        held.on = false;
        __ioPatience.holders = Number(__ioPatience.holders) - 1;
      }
    };
    return new Promise((resolve: any, reject: any) => {
      child.on("close", (code: any, signal: any) => {
        release();
        resolve({ code: code, signal: signal, stderr: state.stderr, stdout: state.stdout });
      });
      child.on("error", (code: any, signal: any) => {
        release();
        reject({ code: code, signal: signal, stderr: state.stderr, stdout: state.stdout });
      });
    });
  },

  skip(message: string): void {
    __harnessState.skipped = true;
    console.log("1..0 # Skipped: " + message);
    process.exit(0);
  },

  printSkipMessage(message: string): void {
    console.log("1..0 # Skipped: " + message);
  },

  // Mirrors test/common/index.js: the suffix of an ERR_INVALID_ARG_TYPE message
  // describing what was received.
  invalidArgTypeHelper(input: any): string {
    if (input === null) return " Received null";
    if (input === undefined) return " Received undefined";
    if (typeof input === "function") {
      const name = input.name === undefined ? "" : String(input.name);
      return " Received function " + name;
    }
    if (typeof input === "object") {
      if (Array.isArray(input)) return " Received an instance of Array";
      const ctor: any = input.constructor;
      const name: any = ctor === undefined || ctor === null ? undefined : ctor.name;
      return (
        " Received an instance of " +
        (typeof name === "string" && name !== "" ? name : "Object")
      );
    }
    // `inspect`, not `JSON.stringify`: Node's own helper inspects, so a string
    // is reported in single quotes (`Received type string ('')`) and that is
    // the text the corpus compares an `ERR_INVALID_ARG_TYPE` message against.
    // The 28/25 truncation is Node's too.
    let inspected: string = inspect(input, { colors: false });
    if (Number(inspected.length) > 28) {
      inspected = inspected.slice(0, 25) + "...";
    }
    return " Received type " + typeof input + " (" + inspected + ")";
  },

  // `common.mustCall(fn?, exact = 1)` — verified when 'exit' fires.
  mustCall(fn?: any, exact?: any): any {
    return __mustCallInner(fn, exact, "exact");
  },

  // `common.mustCallAtLeast(fn?, minimum = 1)`.
  mustCallAtLeast(fn?: any, minimum?: any): any {
    return __mustCallInner(fn, minimum, "minimum");
  },

  mustNotCall(message?: any): any {
    const label: string =
      message === undefined || message === null
        ? "function should not have been called"
        : String(message);
    const wrapper: any = function (): any {
      __harnessFail(label);
      throw new Error(label);
    };
    Object.defineProperty(wrapper, "name", { value: "mustNotCall" });
    return __evBox(wrapper);
  },

  mustNotMutateObjectDeep(value: any): any {
    return value;
  },

  // `test/common/index.js`: every ArrayBufferView kind over the same bytes,
  // skipping the kinds whose element size does not divide the length. Spelled
  // out per constructor because a typed-array constructor held in an `any` is
  // opaque (zun#38).
  getArrayBufferViews(buf: any): any[] {
    return __commonArrayBufferViews(buf);
  },

  // `getArrayBufferViews` plus the backing ArrayBuffer itself.
  getBufferSources(buf: any): any[] {
    const out: any[] = __commonArrayBufferViews(buf);
    const src: Uint8Array = buf;
    out.push(new Uint8Array(src).buffer);
    return out;
  },

  // `common.mustSucceed(fn?, exact?)` — a callback that asserts `err` is falsy
  // and then forwards the remaining arguments.
  mustSucceed(fn?: any, exact?: any): any {
    const inner: any = function (): any {
      const err: any = arguments[0];
      if (err !== undefined && err !== null) {
        __harnessFail("mustSucceed received an error: " + String(err.message));
        throw err;
      }
      if (fn === undefined || fn === null) return undefined;
      const passed: any[] = [];
      const count = Number(arguments.length);
      for (let i = 1; i < count; i++) passed.push(arguments[i]);
      return __evCall(fn, passed);
    };
    return __mustCallInner(inner, exact, "exact");
  },

  // `common.expectsError(validator)` — a predicate for `assert.throws`, which
  // checks the fields of the thrown error and answers `true`.
  expectsError(validator: any, exact?: any): any {
    const predicate: any = (error: any): any => {
      if (validator === undefined || validator === null) return true;
      if (typeof validator === "function") {
        return __evCall(validator, [error]) === true;
      }
      for (const key of Object.keys(validator)) {
        const want: any = validator[key];
        const got: any = error === null || error === undefined ? undefined : error[key];
        if (want instanceof RegExp) {
          if (!__regexTest(want, String(got))) return false;
        } else if (!__isDeepStrictEqual(got, want)) {
          return false;
        }
      }
      return true;
    };
    return __evBox(predicate);
  },

  // `common.expectWarning(name, expected, code?)`. Accepts Node's three shapes:
  // a single (name, message), a map of name -> message, and an array of
  // messages for one name.
  expectWarning(name: any, expected?: any, code?: any): void {
    const wanted: any[] = [];
    if (typeof name === "object" && name !== null) {
      for (const key of Object.keys(name)) {
        const value: any = name[key];
        if (Array.isArray(value)) {
          // A list of messages, or of `[message, code]` pairs -- the shape
          // `test-crypto-hash.js` uses for its two DEP0179/DEP0198 entries.
          for (const entry of value) {
            if (Array.isArray(entry)) {
              wanted.push({ name: key, message: entry[0], code: entry[1] });
            } else {
              wanted.push({ name: key, message: entry });
            }
          }
        } else if (typeof value === "object" && value !== null) {
          // Node's `code -> message` map:
          // `expectWarning({ DeprecationWarning: { DEP0198: '...' } })`, which
          // `test/common/index.js` turns into `[message, code]` pairs. Without
          // this branch the whole map was taken as one expected *message*, so
          // the warning that did arrive was reported as unexpected.
          for (const code of Object.keys(value)) {
            wanted.push({ name: key, message: value[code], code: code });
          }
        } else {
          wanted.push({ name: key, message: value });
        }
      }
    } else if (Array.isArray(expected)) {
      for (const entry of expected) {
        if (Array.isArray(entry)) {
          wanted.push({ name: name, message: entry[0], code: entry[1] });
        } else {
          wanted.push({ name: name, message: entry });
        }
      }
    } else if (typeof expected === "object" && expected !== null && !(expected instanceof RegExp)) {
      // `expectWarning(name, { DEP0128: /message/ })`: a code -> message map.
      for (const key of Object.keys(expected)) {
        wanted.push({ name: name, message: expected[key], code: key });
      }
    } else {
      wanted.push({ name: name, message: expected, code: code });
    }
    for (const entry of wanted) {
      entry.seen = false;
      __harnessState.warningExpectations.push(entry);
    }
    if (Number(__harnessState.warningExpectations.length) === Number(wanted.length)) {
      process.on("warning", __checkWarning);
    }
  },

  platformTimeout(ms: number): number {
    return ms;
  },

  // `test/common/index.js`' `pwdCommand`: the `[file, args]` pair that prints
  // the working directory on this platform, which ten `child_process` tests
  // spread into `spawnSync(...common.pwdCommand, { cwd })`.
  pwdCommand: process.platform === "win32" ? ["cmd.exe", ["/d", "/c", "cd"]] : ["pwd", []],

  // `test/common/index.js`' `nodeProcessAborted(exitCode, signal)`: did a child
  // die the way `--abort-on-uncaught-exception` makes it die? On Windows that
  // is the breakpoint status 0x80000003 or `_exit(134)`; elsewhere 132/133/134
  // or one of SIGILL/SIGTRAP/SIGABRT.
  nodeProcessAborted(exitCode: any, signal: any): boolean {
    const codes: number[] = process.platform === "win32" ? [0x80000003, 134] : [132, 133, 134];
    const signals: string[] = ["SIGILL", "SIGTRAP", "SIGABRT"];
    if (signal !== null && signal !== undefined) return signals.indexOf(String(signal)) >= 0;
    return codes.indexOf(Number(exitCode)) >= 0;
  },

  // `test/common/index.js`' `childShouldThrowAndAbort()`: run this test again as
  // `<execPath> --abort-on-uncaught-exception <script> child` and assert that
  // the child aborted. `child_process` is reached through `__libModules`, which
  // the bundler fills for any test naming this helper.
  childShouldThrowAndAbort(): void {
    const cp: any = __libModules.child_process;
    if (cp === undefined || cp === null) {
      throw new Error("common.childShouldThrowAndAbort: child_process is not in this bundle");
    }
    const command: string =
      '"' + String(process.argv[0]) + '" --abort-on-uncaught-exception "' + String(process.argv[1]) + '" child';
    const child: any = cp.exec(command);
    const self: any = common;
    child.on("exit", (exitCode: any, signal: any) => {
      const message: string =
        "Test should have aborted but instead exited with exit code " + String(exitCode) +
        " and signal " + String(signal);
      if (self.nodeProcessAborted(exitCode, signal) !== true) {
        __harnessFail(message);
      }
    });
  },

  // `test/common/index.js`' `escapePOSIXShell`, a tagged template that builds a
  // `[command, options]` pair safe to hand to a shell. On Windows the
  // substitutions go in literally (a Windows path cannot contain a `"`); on
  // POSIX each one is passed through an `ESCAPED_<n>` environment variable, so
  // nothing in it is ever re-parsed by the shell.
  escapePOSIXShell(parts: any, ...args: any[]): any[] {
    const count: number = Number(args.length);
    if (process.platform === "win32") {
      let command: string = String(parts[0]);
      for (let i = 0; i < count; i++) {
        command = command + String(args[i]) + String(parts[i + 1]);
      }
      return [command];
    }
    const env: any = {};
    const keys: any[] = Object.keys(process.env);
    const keyCount: number = Number(keys.length);
    for (let i = 0; i < keyCount; i++) {
      const key: string = String(keys[i]);
      env[key] = process.env[key];
    }
    let command: string = String(parts[0]);
    for (let i = 0; i < count; i++) {
      const name: string = "ESCAPED_" + String(i);
      env[name] = String(args[i]);
      command = command + "${" + name + "}" + String(parts[i + 1]);
    }
    return [command, { env: env }];
  },

  // Node's `common.getTTYfd()` finds a tty among fds 0/1/2/4/5 and otherwise
  // opens `/dev/tty`, returning -1 when neither works. There is no way to
  // *open* `/dev/tty` here, so the search is over fds 0/1/2 with the real
  // predicate from `src/tty/tty.ts`' `isatty` — which answers `false` for all
  // three under the test runner, where the three standard streams are pipes.
  // -1 is then the same answer Node's own `common` gives when it cannot open
  // `/dev/tty`, and a test that needs a real TTY takes its `common.skip`
  // branch rather than a fabricated one.
  getTTYfd(): number {
    for (const fd of [0, 1, 2]) {
      if (__processIsTty(fd) === true) return fd;
    }
    return -1;
  },

  allowGlobals(): void {},

  // `common.skipIf32Bits()`. Every target the engine builds for is 64-bit, so
  // this never skips.
  skipIf32Bits(): void {},

  // `common.skipIfInspectorDisabled()`. There is no inspector in this runtime
  // (`process.features.inspector` is false), so the test takes its skip, as it
  // does on a Node built `--without-inspector`.
  skipIfInspectorDisabled(): void {
    common.skip("V8 inspector is disabled");
  },

  // `common.runWithInvalidFD(func)`. Node probes downward from `1 << 30` with
  // `fs.fstatSync` for a descriptor that is not open; this harness cannot name
  // `fs` (it is inlined into bundles that have no `--ext`), and the
  // extension's descriptor table never reaches that range, so the first probe
  // Node would make is the answer.
  runWithInvalidFD(func: any): any {
    return __evCall(func, [(1 << 30) - 1]);
  },

  // `common.canCreateSymLink()`. On POSIX anyone may create a symlink; on
  // Windows it needs the SeCreateSymbolicLinkPrivilege (an elevated shell or
  // Developer Mode), which Node detects by shelling out to `whoami`. There is
  // no `child_process` here, so the answer is `true` and the `fs` corpus's
  // symlink tests fail on an unprivileged Windows with the `EPERM` the
  // extension reports — which is also what Node does when its own detection is
  // wrong. On Linux (where CI runs) the answer is simply correct.
  canCreateSymLink(): boolean {
    return process.platform !== "win32";
  },

  // `test/common/index.js`' loopback name, which 20 files in the `net` corpus
  // connect to. Node resolves `localhost` for it on POSIX and hardcodes
  // `127.0.0.1` on Windows; the resolved answer is the same on every machine
  // the corpus is meant to run on, so this is the constant.
  localhostIPv4: "127.0.0.1",

  // `common.hasIPv6`. Node reads `os.networkInterfaces()` for it; this harness
  // cannot, because `node:os` is only inlined for a test that requires it. So
  // the answer is a **real probe** through the I/O loop — bind `::1:0`, and
  // throw the handle away — which is a sharper test than enumerating
  // interfaces anyway (it is exactly what a test is about to do). A bundle with
  // no extension has no loop and answers `false`, which is what makes those
  // tests `common.skip` instead of failing on a missing capability.
  hasIPv6: __zunHarnessHasIPv6(),

  // `common.PIPE`. Pipes are a named gap of `node:net` (see
  // ../../test/net/README.md), so this exists to let such a test reach the
  // honest error instead of failing on an undefined path.
  PIPE:
    process.platform === "win32"
      ? "\\\\?\\pipe\\zun-node-test-" + String(process.pid)
      : "/tmp/zun-node-test-" + String(process.pid) + ".sock",

  // Node's own default for `autoSelectFamilyAttemptTimeout` in the test
  // harness, read by two files in the `net` corpus.
  defaultAutoSelectFamilyAttemptTimeout: 2500,

  inFreeBSDJail: false,

  // `common.hasFipsCrypto` and friends are read as plain flags by a few tests.
  hasFipsCrypto: false,
  hasOpenSSL3: false,
  rootDir: process.platform === "win32" ? "C:\\" : "/",
};

function __checkWarning(warning: any): void {
  const warningName: any = warning.name;
  const warningMessage: any = warning.message;
  for (const expectation of __harnessState.warningExpectations) {
    if (expectation.seen === true) continue;
    if (String(expectation.name) !== String(warningName)) continue;
    // Node's expectWarning also takes a RegExp for the message
    // (`test-module-loading-deprecated.js`'s DEP0128).
    const wantedMessage: any = expectation.message;
    if (wantedMessage instanceof RegExp) {
      if (!wantedMessage.test(String(warningMessage))) continue;
    } else if (
      wantedMessage !== undefined &&
      String(wantedMessage) !== String(warningMessage)
    ) {
      continue;
    }
    expectation.seen = true;
    return;
  }
  __harnessFail(
    "unexpected warning " + String(warningName) + ": " + String(warningMessage),
  );
}

// `test/common/fixtures`.
//
// The directory is `<test file's directory>/../fixtures`, which is exactly what
// Node's own test/common/fixtures.js computes (`path.join(__dirname, "..",
// "fixtures")`) and is the only base that can be right for both kinds of
// consumer: the `path` and `util` tests only ever *compute* over the string,
// but an `fs` test opens the file, so the base has to be the directory the
// runner actually downloaded the fixtures into.
// `tools/run_node_tests.sh` populates it from
// `test/<module>/NODE_FIXTURES.txt` beside the downloaded test file; see
// ../../test/fs/README.md.
//
// It is computed **per call**, not once into a `const`: `__dirname` is emitted
// by the bundler *after* every harness file (it is the test's own location), and
// a top-level `const` initialized from it runs before that declaration and
// throws.
function __fixturesDir(): string {
  return path.join(__dirname, "..", "fixtures");
}

function __fixturesJoin(segments: any[]): string {
  // Built with repeated two-argument joins, for two reasons that both still
  // hold. `apply` is unusable: on an object-literal method it threads the
  // receiver correctly, but on any other function value it *shifts* —
  // `f.apply(recv, [a, b])` arrives as `f(recv, a)`
  // (https://github.com/UrubuCode/zun/issues/1). And a call on an `any`
  // receiver still fails to compile past six arguments
  // (https://github.com/UrubuCode/zun/issues/10), which a fixtures path can
  // easily exceed. The fold has no such ceiling.
  let result: string = __fixturesDir();
  for (const segment of segments) result = path.join(result, String(segment));
  return result;
}

const fixtures: any = {
  // `test/common/fixtures.js`' literal (the text of `utf8_test_text.txt`).
  utf8TestText:
    "永和九年，嵗在癸丑，暮春之初，會於會稽山隂之蘭亭，脩稧事也。" +
    "羣賢畢至，少長咸集。此地有崇山峻領，茂林脩竹；又有清流激湍，" +
    "暎帶左右。引以為流觴曲水，列坐其次。雖無絲竹管弦之盛，一觴一詠，" +
    "亦足以暢敘幽情。是日也，天朗氣清，恵風和暢；仰觀宇宙之大，" +
    "俯察品類之盛；所以遊目騁懐，足以極視聽之娛，信可樂也。夫人之相與，" +
    "俯仰一世，或取諸懐抱，悟言一室之內，或因寄所託，放浪形骸之外。" +
    "雖趣舎萬殊，靜躁不同，當其欣扵所遇，暫得扵己，怏然自足，" +
    "不知老之將至。及其所之既惓，情隨事遷，感慨係之矣。向之所欣，" +
    "俛仰之閒以為陳跡，猶不能不以之興懐；況脩短隨化，終期扵盡。" +
    "古人云：「死生亦大矣。」豈不痛哉！每攬昔人興感之由，若合一契，" +
    "未嘗不臨文嗟悼，不能喻之扵懐。固知一死生為虛誕，齊彭殤為妄作。" +
    "後之視今，亦由今之視昔，悲夫！故列敘時人，錄其所述，雖世殊事異，" +
    "所以興懐，其致一也。後之攬者，亦將有感扵斯文。",

  path(...segments: any[]): string {
    return __fixturesJoin(segments);
  },

  // Node returns a `URL`; this returns the three members every consumer here
  // reads off one (`href`, `pathname`, `protocol`), which is also what `fs`'s
  // `getValidatedPath` needs to turn one back into a path.
  fileURL(...segments: any[]): any {
    let pathname: string = __fixturesJoin(segments).split("\\").join("/");
    if (pathname.charAt(0) !== "/") pathname = "/" + pathname;
    return { href: "file://" + pathname, pathname: pathname, protocol: "file:" };
  },

  // Not `__node_fs.readFileSync`: this file is inlined into every bundle,
  // including the `path`/`events`/`util` ones that do not inline `node:fs` and
  // must keep compiling without `--ext`. A test that reads a fixture requires
  // `fs` itself.
  // `test/fixtures/utf8_test_text.txt` at v25.0.0, inlined: Node reads it with
  // `fs.readFileSync`, which this file cannot reach (see `readSync`).
  utf8TestText: "永和九年，嵗在癸丑，暮春之初，會於會稽山隂之蘭亭，脩稧事也。羣賢畢至，少長咸集。此地有崇山峻領，茂林脩竹；又有清流激湍，暎帶左右。引以為流觴曲水，列坐其次。雖無絲竹管弦之盛，一觴一詠，亦足以暢敘幽情。是日也，天朗氣清，恵風和暢；仰觀宇宙之大，俯察品類之盛；所以遊目騁懐，足以極視聽之娛，信可樂也。夫人之相與，俯仰一世，或取諸懐抱，悟言一室之內，或因寄所託，放浪形骸之外。雖趣舎萬殊，靜躁不同，當其欣扵所遇，暫得扵己，怏然自足，不知老之將至。及其所之既惓，情隨事遷，感慨係之矣。向之所欣，俛仰之閒以為陳跡，猶不能不以之興懐；況脩短隨化，終期扵盡。古人云：「死生亦大矣。」豈不痛哉！每攬昔人興感之由，若合一契，未嘗不臨文嗟悼，不能喻之扵懐。固知一死生為虛誕，齊彭殤為妄作。後之視今，亦由今之視昔，悲夫！故列敘時人，錄其所述，雖世殊事異，所以興懐，其致一也。後之攬者，亦將有感扵斯文。",

  // Through `__libModules.fs`, which `src/fs/fs.ts` fills in: a bundle that
  // does not inline `fs` cannot read a fixture, and says so.
  readSync(args?: any, enc?: any): any {
    const fsModule: any = __libModules.fs;
    if (fsModule === undefined || fsModule === null) {
      throw new Error("fixtures.readSync needs node:fs in the bundle");
    }
    const segments: any[] = Array.isArray(args) ? args : [args];
    return fsModule.readFileSync(__fixturesJoin(segments), enc);
  },
};

// `fixtures.fixturesDir` is a getter for the same reason `__fixturesDir` is a
// function: its value is not knowable until `__dirname` exists.
Object.defineProperty(fixtures, "fixturesDir", {
  configurable: true,
  enumerable: true,
  get(): string {
    return __fixturesDir();
  },
});

// `child_process` used to be stubbed here, for `test-path-resolve.js`'s
// Windows-only tail. It is a real module now
// (`src/child_process/child_process.ts`), inlined by the bundler for any test
// that requires it — so the stub is gone rather than shadowing it. The one cost
// is that the real module imports its natives, so a bundle that requires
// `child_process` now needs `--ext`; a `path` or `util` bundle that does so
// fails to compile without one, where before it compiled and threw.

// `node:domain` used to be stubbed here, throwing. It is a real module now
// (`src/domain/domain.ts`), inlined by the bundler for any test that requires
// it -- so the stub is gone rather than shadowing it: a second declaration of
// `__node_domain` in one program is a compile error.

// `node:tty` used to be stubbed here. It is a real module now
// (`src/tty/tty.ts`), inlined by the bundler for any test that requires it —
// so the stub is gone rather than shadowing it.

// `node:worker_threads` used to be stubbed here -- `isMainThread: true`,
// `threadId: 0` and no `Worker` -- because nineteen files in the `process`
// corpus require the module for `isMainThread` alone and failed to *bundle*
// without a binding. It is a real module now
// (`../../src/worker_threads/worker_threads.ts`), inlined by the bundler for
// any test that requires it or that mentions one of the message-port globals,
// so the stub is gone rather than shadowing it: a second declaration of
// `__node_worker_threads` in one program is a compile error.

// `node:vm` used to be stubbed here, throwing, because a second realm is a VM
// facility rather than something a library can synthesize. It is a real module
// now (`src/vm/vm.ts`), built on the engine's own run-time compile path
// (`new Function` -> `EvalHost` -> the project's compiler), and the bundler
// inlines it for any test that requires it. So the stub is gone: a second
// declaration of `__node_vm` in one program is a compile error. What the real
// module cannot do is *isolate* a context -- this engine has one realm global
// -- and that is stated at its own use sites rather than hidden behind a throw.

// `node:crypto` used to be stubbed here, throwing, with `common.hasCrypto`
// left `false` — the shape a `--without-ssl` Node build has. It is a real
// module now (`src/crypto/crypto.ts`), inlined by the bundler for any test
// that requires it, and `tools/harness/crypto_flag.ts` flips `hasCrypto` to
// `true` for exactly those bundles. So the stub is gone: a second declaration
// of `__node_crypto` in one program is a compile error, and the guarded blocks
// in `test-assert-deep.js` and `test-assert-partial-deep-equal.js` now run
// against the real thing.

// `--expose-externalize-string`, which `test-fs-write.js` runs under. V8's
// four helpers exist to force a string into its external representation; this
// engine has one string representation, so creating and externalizing are the
// identity and `isOneByteString` answers whether every code unit is Latin-1 --
// which is what V8's one-byte check means for a string written this way.
(globalThis as any).createExternalizableString = function (text: any): any {
  return text;
};
(globalThis as any).createExternalizableTwoByteString = function (text: any): any {
  return text;
};
(globalThis as any).externalizeString = function (text: any): any {
  return text;
};
(globalThis as any).isOneByteString = function (text: any): boolean {
  const value: string = String(text);
  const count: number = Number(value.length);
  for (let i = 0; i < count; i++) {
    if (value.charCodeAt(i) > 255) return false;
  }
  return true;
};
