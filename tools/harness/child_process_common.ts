// `test/common/child_process.js` — the helpers Node's child_process tests use
// to run a child that outlives a timeout and to assert a synchronous child's
// exit.
//
// Node's version reaches `child_process` through `require`; here it uses the
// bundled module binding. `cleanupStaleProcess` is Node's Windows Server 2008R2
// WMIC workaround and does nothing here: the async half kills the whole child.
// Output checks report a mismatch with `String()` rather than `util.inspect`,
// which is all the message is used for.

function __cpcCleanupStaleProcess(_filename: any): void {}

function __cpcLogAfterTime(time: any): void {
  setTimeout(() => {
    console.log("child stdout");
    console.error("child stderr");
  }, time);
}

function __cpcCheckOutput(str: any, check: any): any {
  if ((check instanceof RegExp && !check.test(str)) ||
    (typeof check === "string" && check !== str)) {
    return { passed: false, reason: "did not match " + String(check) };
  }
  if (typeof check === "function") {
    try {
      check(str);
    } catch (error) {
      return { passed: false, reason: "did not match expectation, checker throws:\n" + String(error) };
    }
  }
  return { passed: true, reason: "" };
}

function __cpcExpectSyncExit(spawnArgs: any, expect: any): any {
  const cp: any = __node_child_process;
  const child: any = cp.spawnSync(spawnArgs[0], spawnArgs[1], spawnArgs[2]);
  const failures: any = [];
  const status: any = expect.status;
  const signal: any = expect.signal;
  const trim: any = expect.trim === true;
  if (status !== undefined && child.status !== status) {
    failures.push("- process terminated with status " + String(child.status) + ", expected " + String(status));
  }
  if (signal !== undefined && child.signal !== signal) {
    failures.push("- process terminated with signal " + String(child.signal) + ", expected " + String(signal));
  }
  let stderrStr: any = undefined;
  let stdoutStr: any = undefined;
  if (failures.length === 0) {
    if (expect.stderr !== undefined) {
      stderrStr = child.stderr.toString();
      const r: any = __cpcCheckOutput(trim ? stderrStr.trim() : stderrStr, expect.stderr);
      if (!r.passed) failures.push("- stderr " + r.reason);
    }
    if (expect.stdout !== undefined) {
      stdoutStr = child.stdout.toString();
      const r: any = __cpcCheckOutput(trim ? stdoutStr.trim() : stdoutStr, expect.stdout);
      if (!r.passed) failures.push("- stdout " + r.reason);
    }
  }
  if (failures.length !== 0) {
    console.error("[process " + String(child.pid) + "]: --- stderr ---");
    console.error(child.stderr === null ? "" : child.stderr.toString());
    console.error("[process " + String(child.pid) + "]: --- stdout ---");
    console.error(child.stdout === null ? "" : child.stdout.toString());
    const error: any = new Error(failures.join("\n"));
    if (spawnArgs[2]) error.options = spawnArgs[2];
    let command: any = spawnArgs[0];
    if (Array.isArray(spawnArgs[1])) command = command + " " + spawnArgs[1].join(" ");
    error.command = command;
    throw error;
  }
  return { child: child, stderr: stderrStr, stdout: stdoutStr };
}

// `spawnSyncAndExit(file, args?, options?, expectations)`: the last argument
// is the expectation, whatever the arity.
function __cpcSplit(a: any, b: any, c: any, d: any): any {
  const all: any = [a, b, c, d];
  let n: number = 4;
  while (n > 0 && all[n - 1] === undefined) n = n - 1;
  const expect: any = all[n - 1];
  const spawnArgs: any = [];
  for (let i = 0; i < n - 1; i++) spawnArgs.push(all[i]);
  if (spawnArgs.length >= 2 && !Array.isArray(spawnArgs[1])) {
    spawnArgs.splice(1, 0, []);
  }
  if (spawnArgs.length === 1) spawnArgs.push([]);
  return { spawnArgs: spawnArgs, expect: expect };
}

function __cpcSpawnSyncAndExit(a: any, b?: any, c?: any, d?: any): any {
  const s: any = __cpcSplit(a, b, c, d);
  return __cpcExpectSyncExit(s.spawnArgs, s.expect);
}

function __cpcSpawnSyncAndAssert(a: any, b?: any, c?: any, d?: any): any {
  const s: any = __cpcSplit(a, b, c, d);
  const e: any = s.expect;
  return __cpcExpectSyncExit(s.spawnArgs, {
    status: e.status === undefined ? 0 : e.status,
    signal: e.signal === undefined ? null : e.signal,
    stderr: e.stderr, stdout: e.stdout, trim: e.trim,
  });
}

function __cpcSpawnSyncAndExitWithoutError(a: any, b?: any, c?: any): any {
  const spawnArgs: any = [a, b === undefined ? [] : b, c];
  if (b !== undefined && !Array.isArray(b)) { spawnArgs[1] = []; spawnArgs[2] = b; }
  return __cpcExpectSyncExit(spawnArgs, { status: 0, signal: null });
}

const __node_harness_child_process: any = {
  cleanupStaleProcess: __cpcCleanupStaleProcess,
  logAfterTime: __cpcLogAfterTime,
  // `common.platformTimeout(20 * 1000)`; `common` is bound after this file.
  kExpiringChildRunTime: 20 * 1000,
  kExpiringParentTimer: 1,
  spawnSyncAndAssert: __cpcSpawnSyncAndAssert,
  spawnSyncAndExit: __cpcSpawnSyncAndExit,
  spawnSyncAndExitWithoutError: __cpcSpawnSyncAndExitWithoutError,
};
