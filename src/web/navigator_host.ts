// The `locks`, `os` and `config` bindings under Node's `navigator`
// (src/web/navigator.ts). Locks are those of this process.

const __webLockStolen: string = "LOCK_STOLEN";
let __webLocksHeld: any[] = [];
let __webLocksPending: any[] = [];

function __webLockFree(want: any): boolean {
  for (const held of __webLocksHeld) {
    if (held.name === want.name && (held.mode === "exclusive" || want.mode === "exclusive")) return false;
  }
  return true;
}

function __webLockGrant(want: any): void {
  __webLocksHeld.push(want);
  Promise.resolve().then((): any => want.callback({ name: want.name, mode: want.mode, clientId: want.clientId })).then(
    (value: any): void => __webLockRelease(want, (): void => want.resolve(value)),
    (reason: any): void => __webLockRelease(want, (): void => want.reject(reason)),
  );
}

function __webLockRelease(lock: any, settle: any): void {
  const at: number = __webLocksHeld.indexOf(lock);
  // One that was stolen has been answered already.
  if (at === -1) return;
  __webLocksHeld.splice(at, 1);
  settle();
  __webLockServe();
}

// In the order asked: a request waits behind an earlier one of its name.
function __webLockServe(): void {
  const blocked: any = new Set();
  for (const want of __webLocksPending.slice()) {
    if (!blocked.has(want.name) && __webLockFree(want)) {
      __webLocksPending.splice(__webLocksPending.indexOf(want), 1);
      __webLockGrant(want);
    } else {
      blocked.add(want.name);
    }
  }
}

__webBindings.locks = {
  LOCK_MODE_SHARED: "shared",
  LOCK_MODE_EXCLUSIVE: "exclusive",
  LOCK_STOLEN_ERROR: __webLockStolen,
  request(name: any, clientId: any, mode: any, steal: any, ifAvailable: any, callback: any): any {
    return new Promise((resolve: any, reject: any): void => {
      const want: any = { name, clientId, mode, callback, resolve, reject };
      if (steal === true) {
        for (const held of __webLocksHeld.filter((one: any): any => one.name === name)) {
          __webLocksHeld.splice(__webLocksHeld.indexOf(held), 1);
          held.reject(new Error(__webLockStolen));
        }
        __webLockGrant(want);
        return;
      }
      const waits: boolean = !__webLockFree(want) || __webLocksPending.some((one: any): any => one.name === name);
      if (ifAvailable === true && waits) {
        Promise.resolve().then((): any => callback(null)).then(resolve, reject);
        return;
      }
      if (waits) __webLocksPending.push(want);
      else __webLockGrant(want);
    });
  },
  query(): any {
    const shown = (one: any): any => ({ name: one.name, mode: one.mode, clientId: one.clientId });
    return Promise.resolve({ held: __webLocksHeld.map(shown), pending: __webLocksPending.map(shown) });
  },
};
__webBindings.os = {
  getAvailableParallelism: (): any => (__libModules.os === undefined ? 1 : __libModules.os.availableParallelism()),
};
__webBindings.config.getDefaultLocale = (): any => "en-US";
__webDefine("internal/process/per_thread", function (module: any): void {
  module.exports = { platform: process.platform, arch: process.arch, version: process.version };
});
__webDefine("internal/worker", function (module: any): void {
  module.exports = { threadId: __libModules.threadId === undefined ? 0 : __libModules.threadId() };
});
