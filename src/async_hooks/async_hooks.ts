// node:async_hooks — `AsyncLocalStorage`, `AsyncResource`, `createHook` and the
// execution ids, after `lib/async_hooks.js`, `lib/internal/async_hooks.js` and
// `lib/internal/async_local_storage/async_context_frame.js` (MIT, Copyright
// Joyent, Inc. and other Node contributors).
//
// ---------------------------------------------------------------------------
// What carries a context, and what does not yet
// ---------------------------------------------------------------------------
//
// Two things follow an asynchronous operation: the *frame* (what every
// `AsyncLocalStorage` holds) and the *execution scope* (async id, trigger id,
// resource). Both are captured when the operation is created and put back
// around its callback, for every edge this library owns: timers and
// immediates, `process.nextTick`, and the handles of the shared I/O loop
// (sockets, pipes, child processes). `__asyncScope` in ../events/events.ts is
// the seam; it is empty unless this file is in the bundle.
//
// A promise continuation belongs to the engine, which carries one opaque value
// through it (`hostHooks.asyncContextGet` / `asyncContextSet`): the current
// record, frame and scope together, lives there. So stores survive an `await`,
// while the ids seen after one are those of the operation that awaited -- the
// engine announces no promise, and no `PROMISE` resource exists.

import { hostHooks as __ahHost } from "zun:core";

// ---------------------------------------------------------------------------
// Ids and scopes
// ---------------------------------------------------------------------------

// The current record: `{ id, trigger, resource, frame, silent }`, never changed
// once it is current. `undefined` is the main script with no store entered,
// whose id is 1 and whose trigger is 0.
const __ahState: any = { nextId: 2, hooks: [], root: {} };

function __ahNewId(): number {
  const id: number = Number(__ahState.nextId);
  __ahState.nextId = id + 1;
  return id;
}

function __ahScope(): any {
  return __ahHost.asyncContextGet();
}

function __ahFrame(): any {
  const scope: any = __ahScope();
  return scope === undefined ? null : scope.frame;
}

// Enter `frame`, in the same scope.
function __ahSetFrame(frame: any): void {
  const scope: any = __ahScope();
  if (scope === undefined) {
    __ahHost.asyncContextSet(frame === null ? undefined : { id: 1, trigger: 0, resource: null, frame: frame, silent: true });
    return;
  }
  __ahHost.asyncContextSet({ id: scope.id, trigger: scope.trigger, resource: scope.resource, frame: frame, silent: scope.silent });
}

function executionAsyncId(): number {
  const scope: any = __ahScope();
  return scope === undefined ? 1 : Number(scope.id);
}

function triggerAsyncId(): number {
  const scope: any = __ahScope();
  return scope === undefined ? 0 : Number(scope.trigger);
}

function executionAsyncResource(): any {
  const scope: any = __ahScope();
  return scope === undefined || scope.resource === null ? __ahState.root : scope.resource;
}

// ---------------------------------------------------------------------------
// createHook
// ---------------------------------------------------------------------------

class AsyncHook {
  ahCallbacks: any = null;
  ahEnabled: boolean = false;

  constructor(callbacks: any) {
    this.ahCallbacks = callbacks;
  }

  enable(): any {
    if (!this.ahEnabled) {
      this.ahEnabled = true;
      __ahState.hooks.push(this);
    }
    return this;
  }

  disable(): any {
    if (this.ahEnabled) {
      this.ahEnabled = false;
      const index: number = Number(__ahState.hooks.indexOf(this));
      if (index !== -1) __ahState.hooks.splice(index, 1);
    }
    return this;
  }
}

function createHook(callbacks: any): any {
  if (callbacks === null || callbacks === undefined || typeof callbacks !== "object") {
    throw new ERR_INVALID_ARG_TYPE("callbacks", "Object", callbacks);
  }
  const names: string[] = ["init", "before", "after", "destroy", "promiseResolve"];
  for (const name of names) {
    const fn: any = callbacks[name];
    if (fn !== undefined && !__evIsFn(fn)) {
      throw new NodeTypeError("ERR_ASYNC_CALLBACK", "hook." + name + " must be a function");
    }
  }
  return new AsyncHook(callbacks);
}

// Call `name` of every enabled hook. The list is copied: a hook enabled or
// disabled by another one counts from the next event on. What a hook throws
// ends the process (`fatalError`).
function __ahEmit(name: string, args: any[]): void {
  if (Number(__ahState.hooks.length) === 0) return;
  const hooks: any[] = __ahState.hooks.slice();
  for (const hook of hooks) {
    const fn: any = hook.ahCallbacks[name];
    if (fn === undefined) continue;
    try {
      __evCallOn(fn, hook, args);
    } catch (error: any) {
      const stack: any = error !== null && typeof error === "object" ? error.stack : undefined;
      process._rawDebug(typeof stack === "string" ? stack : "Error: " + String(error));
      process.reallyExit(1);
    }
  }
}

// Announce a resource and answer its record: what `__ahRunIn` needs to run a
// callback on its behalf.
function __ahCreate(type: string, resource: any, trigger?: any): any {
  const record: any = {
    id: __ahNewId(),
    trigger: trigger === undefined ? executionAsyncId() : Number(trigger),
    resource: resource,
    frame: __ahFrame(),
    silent: false,
  };
  __ahEmit("init", [record.id, type, record.trigger, resource]);
  return record;
}

// Run `fn` as the callback of `record`: inside its frame and its scope, between
// `before` and `after`.
function __ahRunIn(record: any, fn: any): any {
  const outer: any = __ahScope();
  __ahHost.asyncContextSet(record);
  if (!record.silent) __ahEmit("before", [record.id]);
  try {
    return __evCall(fn, []);
  } finally {
    if (!record.silent) __ahEmit("after", [record.id]);
    __ahHost.asyncContextSet(outer);
  }
}

// `destroy` hooks run from a later turn, as Node queues them.
const __ahDestroyed: any = { ids: [], armed: false };

function __ahDestroy(id: any): void {
  if (Number(__ahState.hooks.length) === 0) return;
  __ahDestroyed.ids.push(id);
  if (__ahDestroyed.armed) return;
  __ahDestroyed.armed = true;
  __asyncScope.later(__ahFlushDestroyed);
}

function __ahFlushDestroyed(): void {
  __ahDestroyed.armed = false;
  const ids: any[] = __ahDestroyed.ids;
  __ahDestroyed.ids = [];
  for (const id of ids) __ahEmit("destroy", [id]);
}

// The seam the other modules call. `type` is `null` for an operation that only
// inherits its creator's context: an I/O handle is announced by nobody, and its
// events run in the scope that registered it.
__asyncScope.capture = function (type: any, resource: any): any {
  if (type !== null) return __ahCreate(type, resource);
  const scope: any = __ahScope();
  if (scope === undefined) return null;
  return { id: scope.id, trigger: scope.trigger, resource: scope.resource, frame: scope.frame, silent: true };
};
__asyncScope.run = __ahRunIn;
__asyncScope.destroyed = function (record: any): void {
  if (record !== null && record !== undefined && record.silent !== true) __ahDestroy(record.id);
};

// `worker_threads` announces its ports and workers through `globalThis`, since
// it has to compile without this file.
function __zunAsyncInit(type: string, resource: any): number {
  return Number(__ahCreate(type, resource).id);
}

function __zunAsyncDestroy(id: number): void {
  __ahEmit("destroy", [id]);
}

const __zunAsyncGlobal: any = globalThis;
__zunAsyncGlobal.__zunAsyncInit = __zunAsyncInit;
__zunAsyncGlobal.__zunAsyncDestroy = __zunAsyncDestroy;

// ---------------------------------------------------------------------------
// AsyncResource
// ---------------------------------------------------------------------------

const __ahCollected: any = new FinalizationRegistry((held: any): void => __ahDestroy(held.id));

class AsyncResource {
  __ahRecord: any = null;

  constructor(type?: any, opts?: any) {
    if (typeof type !== "string") throw new ERR_INVALID_ARG_TYPE("type", "string", type);
    let trigger: any = opts;
    if (typeof opts !== "number") trigger = opts === undefined || opts === null ? undefined : opts.triggerAsyncId;
    if (trigger === undefined) trigger = executionAsyncId();
    if (!Number.isSafeInteger(trigger) || Number(trigger) < -1) {
      throw new NodeRangeError("ERR_INVALID_ASYNC_ID", "Invalid triggerAsyncId value: " + String(trigger));
    }
    if (type === "" && Number(__ahState.hooks.length) > 0) {
      throw new NodeTypeError("ERR_ASYNC_TYPE", 'Invalid name for async "type": ' + type);
    }
    this.__ahRecord = __ahCreate(type, this, trigger);
    // `registerDestroyHook`: collected with nobody having said it is over, it is
    // over. The registry holds the id and not the record, which leads back here.
    const manual: boolean = opts !== null && typeof opts === "object" && opts.requireManualDestroy === true;
    if (!manual && Number(__ahState.hooks.length) > 0) {
      this.__ahRecord.collected = { id: this.__ahRecord.id };
      __ahCollected.register(this, this.__ahRecord.collected, this.__ahRecord.collected);
    }
  }

  runInAsyncScope(fn: any, thisArg?: any, ...args: any[]): any {
    return __ahRunIn(this.__ahRecord, function (): any {
      return __evCallOn(fn, thisArg, args);
    });
  }

  emitDestroy(): any {
    if (this.__ahRecord.destroyed === true) {
      throw new NodeError("ERR_ASYNC_DESTROYED", "AsyncResource was already destroyed");
    }
    this.__ahRecord.destroyed = true;
    if (this.__ahRecord.collected !== undefined) __ahCollected.unregister(this.__ahRecord.collected);
    __ahDestroy(this.__ahRecord.id);
    return this;
  }

  asyncId(): number {
    return Number(this.__ahRecord.id);
  }

  triggerAsyncId(): number {
    return Number(this.__ahRecord.trigger);
  }

  bind(fn?: any, thisArg?: any): any {
    if (!__evIsFn(fn)) throw new ERR_INVALID_ARG_TYPE("fn", "function", fn);
    const record: any = this.__ahRecord;
    const fixed: boolean = thisArg !== undefined;
    const bound: any = function (this: any, ...args: any[]): any {
      const receiver: any = fixed ? thisArg : this;
      return __ahRunIn(record, function (): any {
        return __evCallOn(fn, receiver, args);
      });
    };
    Object.defineProperty(bound, "length", { value: fn.length, configurable: true, enumerable: false, writable: false });
    return bound;
  }

  static bind(fn?: any, type?: any, thisArg?: any): any {
    let name: any = type;
    if (name === undefined || name === null || name === "") name = __evIsFn(fn) ? fn.name : undefined;
    if (name === undefined || name === null || name === "") name = "bound-anonymous-fn";
    return new AsyncResource(name).bind(fn, thisArg);
  }
}

// ---------------------------------------------------------------------------
// AsyncLocalStorage
// ---------------------------------------------------------------------------
//
// A frame is an immutable list of `{ als, store }`; entering a store makes a new
// one, so whoever captured the old frame keeps seeing what it captured.

function __alsEntry(als: any): any {
  const frame: any = __ahFrame();
  if (frame === null) return undefined;
  for (const entry of frame) if (entry.als === als) return entry;
  return undefined;
}

function __alsFrameWithout(als: any): any[] {
  const out: any[] = [];
  const frame: any = __ahFrame();
  if (frame !== null) for (const entry of frame) if (entry.als !== als) out.push(entry);
  return out;
}

// Put back what `als` held. Only its own entry: another store entered meanwhile
// with `enterWith` outlives the `run`.
function __alsRestore(als: any, entry: any): void {
  if (entry === undefined) als.disable();
  else als.enterWith(entry.store);
}

class AsyncLocalStorage {
  __alsDefault: any = undefined;
  __alsName: any = "";

  constructor(options?: any) {
    if (options === undefined) return;
    if (options === null || typeof options !== "object" || Array.isArray(options)) {
      throw new ERR_INVALID_ARG_TYPE("options", "Object", options);
    }
    this.__alsDefault = options.defaultValue;
    if (options.name !== undefined) this.__alsName = String(options.name);
  }

  get name(): any {
    return this.__alsName;
  }

  static bind(fn?: any): any {
    return AsyncResource.bind(fn);
  }

  static snapshot(): any {
    return AsyncResource.bind(function (callback: any, ...args: any[]): any {
      return __evCall(callback, args);
    });
  }

  getStore(): any {
    const entry: any = __alsEntry(this);
    return entry === undefined ? this.__alsDefault : entry.store;
  }

  // What `enterWith` sets is inherited by everything scheduled from here on,
  // until the running callback returns.
  enterWith(store: any): void {
    const frame: any[] = __alsFrameWithout(this);
    frame.push({ als: this, store: store });
    __ahSetFrame(frame);
  }

  run(store: any, callback: any, ...args: any[]): any {
    const previous: any = __alsEntry(this);
    this.enterWith(store);
    try {
      return __evCall(callback, args);
    } finally {
      __alsRestore(this, previous);
    }
  }

  exit(callback: any, ...args: any[]): any {
    const previous: any = __alsEntry(this);
    this.disable();
    try {
      return __evCall(callback, args);
    } finally {
      __alsRestore(this, previous);
    }
  }

  disable(): void {
    const frame: any[] = __alsFrameWithout(this);
    __ahSetFrame(Number(frame.length) === 0 ? null : frame);
  }
}

// A copy of a rest parameter, for callees that may change it.
function __alsSpread(args: any[]): any[] {
  const passed: any[] = [];
  if (args === undefined || args === null) return passed;
  const count = Number(args.length);
  for (let i = 0; i < count; i++) passed.push(args[i]);
  return passed;
}

const __node_async_hooks: any = {
  AsyncLocalStorage: AsyncLocalStorage,
  AsyncResource: AsyncResource,
  createHook: createHook,
  executionAsyncId: executionAsyncId,
  triggerAsyncId: triggerAsyncId,
  executionAsyncResource: executionAsyncResource,
  asyncWrapProviders: Object.freeze({
    __proto__: null,
    NONE: 0, DIRHANDLE: 1, DNSCHANNEL: 2, ELDHISTOGRAM: 3, FILEHANDLE: 4, FILEHANDLECLOSEREQ: 5, BLOBREADER: 6,
    FSEVENTWRAP: 7, FSREQCALLBACK: 8, FSREQPROMISE: 9, GETADDRINFOREQWRAP: 10, GETNAMEINFOREQWRAP: 11,
  }),
};
