// What the files of Node.js 25 compiled as they are (src/web/events.ts,
// src/web/streams.ts) stand on: a registry of internal modules, the
// `primordials` they name, and the parts of `internal/*` and of the C++
// bindings they ask for. See tools/port_node_lib.py for how those two files
// are made.

const __webMods: any = Object.create(null);
const __webLoaded: any = Object.create(null);

function __webDefine(id: string, body: any): void {
  __webMods[id] = body;
}

function __webRequire(id: string): any {
  const done: any = __webLoaded[id];
  if (done !== undefined) return done.exports;
  const body: any = __webMods[id];
  if (body === undefined) throw new Error("no internal module " + id);
  const module: any = { exports: {} };
  __webLoaded[id] = module;
  body(module, module.exports, __webRequire, __webBinding);
  return module.exports;
}

const __webBindings: any = Object.create(null);

function __webBinding(id: string): any {
  return __webBindings[id];
}

// ---------------------------------------------------------------------------
// primordials
// ---------------------------------------------------------------------------

class __WebWeakRef {
  held: WeakRef<any>;
  constructor(target: any) {
    this.held = new WeakRef(target);
  }
  deref(): any {
    return this.held.deref();
  }
}

// A descriptor that only carries attributes (`kEnumerableProperty`) leaves the
// member as it is. The engine would replace a class' method by `undefined`, so
// the value goes along.
function __webDefineProperty(o: any, k: any, d: any): any {
  if (d.value !== undefined || d.get !== undefined || d.set !== undefined) return Object.defineProperty(o, k, d);
  const held: any = Object.getOwnPropertyDescriptor(o, k);
  if (held === undefined) return Object.defineProperty(o, k, d);
  if (held.get !== undefined || held.set !== undefined) {
    return Object.defineProperty(o, k, { get: held.get, set: held.set, configurable: true, enumerable: d.enumerable === true });
  }
  return Object.defineProperty(o, k, { value: held.value, writable: true, configurable: true, enumerable: d.enumerable === true });
}

// `register` is only found on a registry the compiler knows the type of.
class __WebRegistry {
  held: FinalizationRegistry<any>;
  constructor(cleanup: any) {
    this.held = new FinalizationRegistry((value: any) => cleanup(value));
  }
  register(target: any, value: any, token?: any): void {
    if (token === undefined) this.held.register(target, value);
    else this.held.register(target, value, token);
  }
  unregister(token: any): void {
    this.held.unregister(token);
  }
}

// The promises of `PromiseWithResolvers` that nobody has settled.
const __webPending: WeakSet<any> = new WeakSet();

const __webPrim: any = {
  Date: Date,
  Number: Number,
  SymbolAsyncDispose: Symbol.asyncDispose,
  MathFloor: (n: any): any => Math.floor(n),
  NumberIsFinite: (n: any): any => Number.isFinite(n),
  ObjectHasOwn: (o: any, k: any): any => Object.prototype.hasOwnProperty.call(o, k),
  ObjectPrototypeHasOwnProperty: (o: any, k: any): any => Object.prototype.hasOwnProperty.call(o, k),
  ArrayPrototypeFill: (a: any, v: any): any => a.fill(v),
  ArrayPrototypeIncludes: (a: any, v: any): any => a.includes(v),
  StringPrototypeTrim: (s: any): any => s.trim(),
  ObjectKeys: (o: any): any => Object.keys(o),
  decodeURIComponent: (text: any): any => decodeURIComponent(text),
  Array: Array,
  ArrayBuffer: ArrayBuffer,
  Boolean: Boolean,
  DataView: DataView,
  Error: Error,
  ErrorPrototype: Error.prototype,
  Promise: Promise,
  RangeError: RangeError,
  SafeFinalizationRegistry: __WebRegistry,
  SafeMap: Map,
  SafeSet: Set,
  SafeWeakMap: WeakMap,
  SafeWeakRef: __WebWeakRef,
  SafeWeakSet: WeakSet,
  String: String,
  Symbol: Symbol,
  SymbolAsyncIterator: Symbol.asyncIterator,
  SymbolDispose: Symbol.dispose,
  SymbolIterator: Symbol.iterator,
  SymbolToStringTag: Symbol.toStringTag,
  TypeError: TypeError,
  Uint8Array: Uint8Array,
  AsyncIteratorPrototype: Object.getPrototypeOf(Object.getPrototypeOf(Object.getPrototypeOf((async function* (): any {})()))),
  NumberMAX_SAFE_INTEGER: 9007199254740991,
  NumberMIN_SAFE_INTEGER: -9007199254740991,
  ArrayBufferPrototypeGetByteLength: (b: any): any => b.byteLength,
  ArrayBufferPrototypeGetDetached: (b: any): any => b.detached === true,
  ArrayBufferPrototypeSlice: (b: any, from: any, to: any): any => b.slice(from, to),
  ArrayBufferPrototypeTransfer: (b: any): any => b.transfer(),
  ArrayFrom: (v: any, f: any): any => (f === undefined ? Array.from(v) : Array.from(v, f)),
  ArrayIsArray: (v: any): any => Array.isArray(v),
  ArrayPrototypeFilter: (a: any, f: any): any => a.filter(f),
  ArrayPrototypeForEach: (a: any, f: any): any => a.forEach(f),
  ArrayPrototypeJoin: (a: any, s: any): any => a.join(s),
  ArrayPrototypeMap: (a: any, f: any): any => a.map(f),
  ArrayPrototypePush: (a: any, v: any): any => a.push(v),
  ArrayPrototypeReduce: (a: any, f: any, i: any): any => a.reduce(f, i),
  ArrayPrototypeShift: (a: any): any => a.shift(),
  ArrayPrototypeToSorted: (a: any, f: any): any => a.slice().sort(f),
  DateNow: (): any => Date.now(),
  FunctionPrototypeApply: (f: any, self: any, args: any): any => f.apply(self, args),
  FunctionPrototypeBind: (f: any, self: any, ...args: any[]): any => f.bind(self, ...args),
  FunctionPrototypeCall: (f: any, self: any, ...args: any[]): any => f.call(self, ...args),
  JSONParse: (text: any): any => JSON.parse(text),
  NumberParseInt: (text: any, radix: any): any => parseInt(text, radix === undefined ? 10 : radix),
  ObjectFreeze: (o: any): any => Object.freeze(o),
  MathAbs: (n: any): any => Math.abs(n),
  MathMax: (a: any, b: any): any => Math.max(a, b),
  MathMin: (a: any, b: any): any => Math.min(a, b),
  MathPow: (a: any, b: any): any => Math.pow(a, b),
  MathSign: (n: any): any => Math.sign(n),
  MathTrunc: (n: any): any => Math.trunc(n),
  NumberIsInteger: (n: any): any => Number.isInteger(n),
  NumberIsNaN: (n: any): any => Number.isNaN(n),
  ObjectAssign: (a: any, ...rest: any[]): any => Object.assign(a, ...rest),
  ObjectDefineProperties: (o: any, d: any): any => {
    for (const k of Reflect.ownKeys(d)) __webDefineProperty(o, k, d[k]);
    return o;
  },
  ObjectDefineProperty: (o: any, k: any, d: any): any => __webDefineProperty(o, k, d),
  ObjectEntries: (o: any): any => Object.entries(o),
  ObjectGetOwnPropertyDescriptor: (o: any, k: any): any => Object.getOwnPropertyDescriptor(o, k),
  ObjectGetOwnPropertyDescriptors: (o: any): any => Object.getOwnPropertyDescriptors(o),
  ObjectPrototypeIsPrototypeOf: (p: any, o: any): any => Object.prototype.isPrototypeOf.call(p, o),
  ObjectSetPrototypeOf: (o: any, p: any): any => Object.setPrototypeOf(o, p),
  ObjectValues: (o: any): any => Object.values(o),
  PromisePrototypeThen: (p: any, a: any, b: any): any => p.then(a, b),
  PromiseReject: (v: any): any => Promise.reject(v),
  PromiseResolve: (v: any): any => Promise.resolve(v),
  PromiseWithResolvers: (): any => {
    const out: any = {};
    out.promise = new Promise(function (resolve: any, reject: any): void {
      out.resolve = (value: any): void => {
        __webPending.delete(out.promise);
        resolve(value);
      };
      out.reject = (reason: any): void => {
        __webPending.delete(out.promise);
        reject(reason);
      };
    });
    __webPending.add(out.promise);
    return out;
  },
  RegExpPrototypeExec: (re: any, text: any): any => re.exec(text),
  RegExpPrototypeSymbolReplace: (re: any, text: any, by: any): any => String(text).replace(re, by),
  StringFromCharCodeApply: (codes: any): any => String.fromCharCode(...codes),
  StringPrototypeCharAt: (s: any, i: any): any => s.charAt(i),
  StringPrototypeCharCodeAt: (s: any, i: any): any => s.charCodeAt(i),
  StringPrototypeIndexOf: (s: any, what: any, from: any): any => s.indexOf(what, from),
  StringPrototypeSlice: (s: any, from: any, to: any): any => s.slice(from, to),
  StringPrototypeSplit: (s: any, by: any, most: any): any => s.split(by, most),
  StringPrototypeToLowerCase: (s: any): any => s.toLowerCase(),
  StringPrototypeToUpperCase: (s: any): any => s.toUpperCase(),
  StringPrototypeToWellFormed: (s: any): any => s.toWellFormed(),
  SafeStringPrototypeSearch: (s: any, re: any): any => String(s).search(re),
  ReflectApply: (f: any, self: any, args: any): any => f.apply(self, args),
  ReflectConstruct: (c: any, args: any, t: any): any =>
    t === undefined ? Reflect.construct(c, args) : Reflect.construct(c, args, t),
  ReflectGet: (o: any, k: any, r: any): any => (r === undefined ? Reflect.get(o, k) : Reflect.get(o, k, r)),
  SafePromiseAll: (list: any, f: any): any => Promise.all(f === undefined ? list : list.map(f)),
  SafePromisePrototypeFinally: (p: any, f: any): any => p.finally(f),
  SymbolFor: (k: any): any => Symbol.for(k),
  TypedArrayPrototypeGetBuffer: (v: any): any => v.buffer,
  TypedArrayPrototypeGetByteLength: (v: any): any => v.byteLength,
  TypedArrayPrototypeGetByteOffset: (v: any): any => v.byteOffset,
  TypedArrayPrototypeGetLength: (v: any): any => v.length,
  TypedArrayPrototypeSubarray: (v: any, a: any, b: any): any => v.subarray(a, b),
};

// ---------------------------------------------------------------------------
// internal/errors
// ---------------------------------------------------------------------------

const __webArgType: any = function (name: any, expected: any, actual: any): any {
  return new ERR_INVALID_ARG_TYPE(name, expected, actual);
};
__webArgType.HideStackFramesError = __webArgType;
const __webOutOfRange: any = function (name: any, range: any, actual: any): any {
  return new ERR_OUT_OF_RANGE(name, range, actual);
};
__webOutOfRange.HideStackFramesError = __webOutOfRange;

const __webCodes: any = {
  $ERR_INVALID_ARG_TYPE: __webArgType,
  $ERR_OUT_OF_RANGE: __webOutOfRange,
};

// One error code as a constructor; the variants over another base class hang
// off it, as `ERR_INVALID_STATE.TypeError` does.
function __webCode(code: string, message: any, Base: any, ...others: any[]): void {
  const make = (B: any): any =>
    function (...args: any[]): any {
      return new B(code, message(...args));
    };
  const main: any = make(Base);
  for (const [name, B] of others) main[name] = make(B);
  // `hideStackFrames` validators throw through this alias.
  main.HideStackFramesError = main;
  __webCodes["$" + code] = main;
  __webCodes[code] = main;
}

__webCode("ERR_INVALID_ARG_VALUE",
  (name: any, value: any, reason: any): any =>
    __evInvalidArgValueMessage(name, value, reason === undefined ? "is invalid" : reason),
  NodeTypeError, ["RangeError", NodeRangeError]);
__webCode("ERR_INVALID_STATE", (what: any): any => "Invalid state: " + String(what),
  NodeError, ["TypeError", NodeTypeError], ["RangeError", NodeRangeError]);
__webCode("ERR_ARG_NOT_ITERABLE", (what: any): any => String(what) + " must be iterable", NodeTypeError);
__webCode("ERR_INVALID_MIME_SYNTAX", (production: any, text: any, at: any): any =>
  "The MIME syntax for a " + production + ' in "' + text + '" is invalid' + (at !== -1 ? " at " + String(at) : ""), NodeTypeError);
__webCode("ERR_ENCODING_NOT_SUPPORTED", (what: any): any => 'The "' + String(what) + '" encoding is not supported', NodeRangeError);
__webCode("ERR_EVENT_RECURSION", (what: any): any => 'The event "' + String(what) + '" is already being dispatched', NodeError);
__webCode("ERR_ILLEGAL_CONSTRUCTOR", (): any => "Illegal constructor", NodeTypeError);
__webCode("ERR_INVALID_THIS", (what: any): any => 'Value of "this" must be of type ' + String(what), NodeTypeError);
__webCode("ERR_MISSING_OPTION", (what: any): any => String(what) + " is required", NodeTypeError);
__webCode("ERR_STREAM_PREMATURE_CLOSE", (): any => "Premature close", NodeError);
__webCode("ERR_MISSING_ARGS", (...args: any[]): any => {
  const names: string[] = args.map((a: any): any =>
    Array.isArray(a) ? a.map((b: any): any => '"' + b + '"').join(" or ") : '"' + a + '"');
  return "The " + __evFormatList(names, "and") + " argument" + (names.length > 1 ? "s" : "") + " must be specified";
}, NodeTypeError);

__webDefine("internal/errors", function (module: any): void {
  module.exports = {
    $AbortError: AbortError,
    codes: __webCodes,
    $ERR_ILLEGAL_CONSTRUCTOR: __webCodes.ERR_ILLEGAL_CONSTRUCTOR,
    $ERR_INVALID_THIS: __webCodes.ERR_INVALID_THIS,
    hideStackFrames: (f: any): any => {
      f.withoutStackTrace = f;
      return f;
    },
  };
});

// ---------------------------------------------------------------------------
// internal/util, internal/validators and the rest
// ---------------------------------------------------------------------------

const __WEB_EMPTY: any = Object.freeze({ __proto__: null });

__webDefine("internal/assert", function (module: any): void {
  module.exports = function (value: any, message: any): void {
    if (!value) throw new NodeError("ERR_INTERNAL_ASSERTION", message === undefined ? "This is caused by either a bug in Node.js or incorrect usage of Node.js internals." : String(message));
  };
});

__webDefine("internal/util", function (module: any): void {
  module.exports = {
    customInspectSymbol: Symbol.for("nodejs.util.inspect.custom"),
    kEmptyObject: __WEB_EMPTY,
    kEnumerableProperty: { __proto__: null, enumerable: true },
    SideEffectFreeRegExpPrototypeSymbolReplace: (re: any, text: any, by: any): any => String(text).replace(re, by),
    getConstructorOf: (o: any): any => {
      while (o) {
        const d: any = Object.getOwnPropertyDescriptor(o, "constructor");
        if (d !== undefined && typeof d.value === "function" && d.value.name !== "") return d.value;
        o = Object.getPrototypeOf(o);
      }
    },
    lazyDOMException: (message: any, name: any): any => new (__webRequire("internal/per_context/domexception").DOMException)(message, name),
  };
});

__webDefine("util", function (module: any): void {
  module.exports = { inspect: inspect };
});
__webDefine("internal/util/inspect", function (module: any): void {
  module.exports = { inspect: inspect };
});

__webDefine("internal/util/types", function (module: any): void {
  module.exports = {
    isAnyArrayBuffer: (v: any): any => v instanceof ArrayBuffer || Object.prototype.toString.call(v) === "[object ArrayBuffer]" || Object.prototype.toString.call(v) === "[object SharedArrayBuffer]",
    isArrayBufferView: (v: any): any => ArrayBuffer.isView(v),
    isDataView: (v: any): any => v instanceof DataView,
    isUint8Array: (v: any): any => __utilIsU8(v),
  };
});

__webDefine("internal/perf/utils", function (module: any): void {
  // The prelude's `performance.now()` counts from the epoch.
  const origin: number = performance.now();
  module.exports = { now: (): any => performance.now() - origin };
});

__webDefine("internal/url", function (module: any): void {
  module.exports = { URL: URL };
});

__webDefine("internal/process/task_queues", function (module: any): void {
  module.exports = { queueMicrotask: (f: any): any => queueMicrotask(f) };
});

__webDefine("internal/validators", function (module: any): void {
  const allowArray: number = 1;
  const allowFunction: number = 2;
  const allowNullable: number = 4;
  module.exports = {
    kValidateObjectNone: 0,
    kValidateObjectAllowNullable: allowNullable,
    kValidateObjectAllowArray: allowArray,
    kValidateObjectAllowFunction: allowFunction,
    kValidateObjectAllowObjects: allowArray | allowFunction,
    kValidateObjectAllowObjectsAndNull: allowArray | allowFunction | allowNullable,
    validateAbortSignal(signal: any, name: any): void {
      if (signal !== undefined && (signal === null || typeof signal !== "object" || !("aborted" in signal))) {
        throw new ERR_INVALID_ARG_TYPE(name, "AbortSignal", signal);
      }
    },
    validateBoolean(value: any, name: any): void {
      if (typeof value !== "boolean") throw new ERR_INVALID_ARG_TYPE(name, "boolean", value);
    },
    validateBuffer(value: any, name: any): void {
      if (!ArrayBuffer.isView(value)) {
        throw new ERR_INVALID_ARG_TYPE(name === undefined ? "buffer" : name, ["Buffer", "TypedArray", "DataView"], value);
      }
    },
    validateDictionary(value: any, name: any): void {
      if (value !== null && value !== undefined && typeof value !== "object" && typeof value !== "function") {
        throw new ERR_INVALID_ARG_TYPE(name, "a dictionary", value);
      }
    },
    validateFunction(value: any, name: any): void {
      if (typeof value !== "function") throw new ERR_INVALID_ARG_TYPE(name, "Function", value);
    },
    validateObject(value: any, name: any, options: any): void {
      const o: number = options === undefined ? 0 : options;
      if ((value === null && (o & allowNullable) === 0) ||
          (Array.isArray(value) && (o & allowArray) === 0) ||
          (typeof value !== "object" && (typeof value !== "function" || (o & allowFunction) === 0))) {
        throw new ERR_INVALID_ARG_TYPE(name, "Object", value);
      }
    },
    validateString(value: any, name: any): void {
      if (typeof value !== "string") throw new ERR_INVALID_ARG_TYPE(name, "string", value);
    },
    validateThisInternalField(object: any, field: any, className: any): void {
      if (typeof object !== "object" || object === null || !(field in object)) {
        throw new __webCodes.ERR_INVALID_THIS(className);
      }
    },
    validateInt32(value: any, name: any, min: any, max: any): void {
      const low: number = min === undefined ? -2147483648 : min;
      const high: number = max === undefined ? 2147483647 : max;
      if (typeof value !== "number") throw new ERR_INVALID_ARG_TYPE(name, "number", value);
      if (!Number.isInteger(value)) throw new ERR_OUT_OF_RANGE(name, "an integer", value);
      if (value < low || value > high) throw new ERR_OUT_OF_RANGE(name, ">= " + low + " && <= " + high, value);
    },
    validatePort(port: any, name: any, allowZero: any): any {
      if ((typeof port !== "number" && typeof port !== "string") || (typeof port === "string" && port.trim().length === 0) ||
          +port !== (+port >>> 0) || (port as any) > 0xffff || (port === 0 && allowZero === false)) {
        throw new NodeRangeError("ERR_SOCKET_BAD_PORT", (name === undefined ? "Port" : name) + " should be >= 0 and < 65536. Received " + __evReceived(port).replace(/^ Received /, "") + ".");
      }
      return (port as any) | 0;
    },
    validateUint32(value: any, name: any, positive: any): void {
      if (typeof value !== "number") throw new ERR_INVALID_ARG_TYPE(name, "number", value);
      if (!Number.isInteger(value)) throw new ERR_OUT_OF_RANGE(name, "an integer", value);
      const min: number = positive ? 1 : 0;
      if (value < min || value > 4294967295) throw new ERR_OUT_OF_RANGE(name, ">= " + min + " && <= 4294967295", value);
    },
  };
});

__webDefine("events", function (module: any): void {
  const out: any = EventEmitter;
  out.kMaxEventTargetListeners = __kWebMaxListeners;
  out.listenerCount = (emitter: any, type: any): any => __eventsListenerCount(emitter, type);
  out.kMaxEventTargetListenersWarned = __kWebMaxListenersWarned;
  module.exports = out;
});

__webDefine("timers", function (module: any): void {
  module.exports = {
    clearTimeout: (t: any): any => clearTimeout(t),
    setTimeout: (f: any, ms: any): any => setTimeout(f, ms),
    setImmediate: (f: any, ...args: any[]): any => setImmediate(f, ...args),
    setInterval: (f: any, ms: any): any => setInterval(f, ms),
    clearInterval: (id: any): any => clearInterval(id),
  };
});

__webDefine("internal/constants", function (module: any): void {
  module.exports = { EOL: process.platform === "win32" ? "\r\n" : "\n" };
});

// ---------------------------------------------------------------------------
// Bindings
// ---------------------------------------------------------------------------

const __kWebMaxListeners: any = Symbol("events.maxEventTargetListeners");
const __kWebMaxListenersWarned: any = Symbol("events.maxEventTargetListenersWarned");

// V8 keeps its private symbols out of every reflection; here the property is
// written through `__webPrivate`, which hides it from enumeration.
const __kWebTransferMode: any = Symbol("transfer_mode");

function __webPrivate(target: any, key: any, value: any): void {
  Object.defineProperty(target, key, { value: value, writable: true, configurable: true, enumerable: false });
}

__webBindings.util = {
  constants: { kDisallowCloneAndTransfer: 0, kTransferable: 1, kCloneable: 2, kPending: 0 },
  privateSymbols: { transfer_mode_private_symbol: __kWebTransferMode },
};
__webBindings.symbols = {
  owner_symbol: Symbol("owner_symbol"),
  messaging_clone_symbol: Symbol("messaging_clone_symbol"),
  messaging_deserialize_symbol: Symbol("messaging_deserialize_symbol"),
  messaging_transfer_symbol: Symbol("messaging_transfer_symbol"),
  messaging_transfer_list_symbol: Symbol("messaging_transfer_list_symbol"),
};
__webBindings.messaging = {
  get DOMException(): any {
    return __webRequire("internal/per_context/domexception").DOMException;
  },
};

__webDefine("internal/worker/io", function (module: any): void {
  const Channel: any = __libModules.MessageChannel;
  module.exports = { MessageChannel: Channel !== undefined ? Channel : MessageChannel };
});

__webDefine("internal/worker/js_transferable", function (module: any): void {
  const s: any = __webBindings.symbols;
  module.exports = {
    markTransferMode(target: any, cloneable: any, transferable: any): void {
      if (target === null || (typeof target !== "object" && typeof target !== "function")) return;
      __webPrivate(target, __kWebTransferMode, (cloneable ? 2 : 0) | (transferable ? 1 : 0));
    },
    kClone: s.messaging_clone_symbol,
    kDeserialize: s.messaging_deserialize_symbol,
    kTransfer: s.messaging_transfer_symbol,
    kTransferList: s.messaging_transfer_list_symbol,
  };
});

// `target.onabort = f`: the engine passes over an inherited setter when the
// value is a function and writes the property itself. At the next dispatch that
// property is handed to the accessor it hides.
function __webAdoptHandler(target: any, name: string): void {
  const own: any = Object.getOwnPropertyDescriptor(target, name);
  if (own === undefined || typeof own.value !== "function") return;
  let proto: any = Object.getPrototypeOf(target);
  while (proto !== null && proto !== undefined) {
    const d: any = Object.getOwnPropertyDescriptor(proto, name);
    if (d !== undefined) {
      if (d.set === undefined) return;
      delete target[name];
      d.set.call(target, own.value);
      return;
    }
    proto = Object.getPrototypeOf(proto);
  }
}

// The engine's `structuredClone` knows nothing of the classes of this library.
// A value that holds one, or that comes with a transfer list, is walked here:
// `kClone`, `kTransfer` and `kDeserialize` say what becomes of such an object.
const __webEngineClone: any = (globalThis as any).structuredClone;

function __webCloneError(message: string): any {
  return new __web.DOMException(message, "DataCloneError");
}

function __webHasMarked(value: any, seen: any): boolean {
  if (value === null || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (value[__kWebTransferMode] !== undefined) return true;
  if (value instanceof Map) {
    for (const [k, v] of value as any) if (__webHasMarked(k, seen) || __webHasMarked(v, seen)) return true;
    return false;
  }
  if (value instanceof Set) {
    for (const v of value as any) if (__webHasMarked(v, seen)) return true;
    return false;
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return false;
  for (const k of Object.keys(value)) if (__webHasMarked(value[k], seen)) return true;
  return false;
}

// `module:Constructor`, as a `deserializeInfo` names what rebuilds an object.
function __webDeserialize(info: string, data: any): any {
  const at: number = info.indexOf(":");
  const id: string = info.slice(0, at);
  const lib: any = id === "internal/worker/clone_dom_exception" ? __web : __webRequire(id);
  const Target: any = lib[info.slice(at + 1)];
  const copy: any = new Target();
  copy[__webBindings.symbols.messaging_deserialize_symbol](data);
  return copy;
}

function __webCloneInto(value: any, done: any): any {
  if (value === null || (typeof value !== "object" && typeof value !== "function" && typeof value !== "symbol")) return value;
  if (typeof value === "symbol" || typeof value === "function") throw __webCloneError(String(value) + " could not be cloned.");
  if (done.has(value)) return done.get(value);
  const s: any = __webBindings.symbols;
  const mode: any = value[__kWebTransferMode];
  if (mode !== undefined) {
    if ((mode & 2) === 0) {
      throw __webCloneError(mode === 0 ? "Cannot clone object of unsupported type." : "Object that needs transfer was found in message but not listed in transferList");
    }
    const { data, deserializeInfo } = value[s.messaging_clone_symbol]();
    const copy: any = __webDeserialize(deserializeInfo, data);
    done.set(value, copy);
    return copy;
  }
  let out: any = undefined;
  if (Array.isArray(value)) {
    out = new Array(value.length);
  } else if (value instanceof Map) {
    out = new Map();
    done.set(value, out);
    for (const [k, v] of value as any) out.set(__webCloneInto(k, done), __webCloneInto(v, done));
    return out;
  } else if (value instanceof Set) {
    out = new Set();
    done.set(value, out);
    for (const v of value as any) out.add(__webCloneInto(v, done));
    return out;
  } else if (ArrayBuffer.isView(value)) {
    const buffer: any = __webCloneInto(value.buffer, done);
    const Kind: any = (globalThis as any)[Object.prototype.toString.call(value).slice(8, -1)];
    out = new Kind(buffer, value.byteOffset, value instanceof DataView ? value.byteLength : (value as any).length);
    done.set(value, out);
    return out;
  } else if (Object.prototype.toString.call(value) !== "[object Object]" && !(value instanceof Error && __webHasMarked(value, new Set()))) {
    out = __webEngineClone(value);
    done.set(value, out);
    return out;
  } else {
    out = {};
  }
  done.set(value, out);
  for (const k of Object.keys(value)) out[k] = __webCloneInto(value[k], done);
  return out;
}

function __webStructuredClone(...args: any[]): any {
  if (args.length === 0) throw new __webCodes.ERR_MISSING_ARGS("The value argument must be specified");
  const value: any = args[0];
  const webidl: any = __webRequire("internal/webidl");
  if (webidl.converters.StructuredSerializeOptions === undefined) {
    webidl.converters.StructuredSerializeOptions = webidl.createDictionaryConverter([
      { key: "transfer", converter: webidl.converters["sequence<object>"], defaultValue: (): any => [] },
    ]);
  }
  const { transfer } = webidl.converters.StructuredSerializeOptions(args[1], {
    __proto__: null,
    prefix: "Failed to execute 'structuredClone'",
    context: "Options",
  });
  // A Proxy here, which nothing clones; in Node an object like any other.
  if (value === process.env) return { ...value };
  if (transfer.length === 0 && !__webHasMarked(value, new Set())) return __webEngineClone(value);
  const s: any = __webBindings.symbols;
  const done: any = new Map();
  const given: any = new Set();
  for (const one of transfer) {
    if (given.has(one)) throw __webCloneError("ArrayBuffer occurs in the transfer list more than once");
    given.add(one);
    const mode: any = one[__kWebTransferMode];
    if (mode !== undefined) {
      if ((mode & 1) === 0) throw __webCloneError("Value not transferable");
    } else if (one instanceof ArrayBuffer) {
      if ((one as any).detached === true) throw __webCloneError("An ArrayBuffer is detached and could not be cloned.");
    } else if (!__webIsPort(one)) {
      throw __webCloneError("Found invalid object in transferList");
    }
  }
  for (const one of transfer) {
    if (one[__kWebTransferMode] !== undefined) {
      if (typeof one[s.messaging_transfer_list_symbol] === "function") one[s.messaging_transfer_list_symbol]();
      const { data, deserializeInfo } = one[s.messaging_transfer_symbol]();
      done.set(one, __webDeserialize(deserializeInfo, data));
    } else if (!(one instanceof ArrayBuffer)) {
      done.set(one, one);
    }
  }
  // The buffers last: what is walked before may still look into one.
  const buffers: any[] = transfer.filter((one: any): any => one instanceof ArrayBuffer);
  for (const one of buffers) done.set(one, one.slice(0));
  const out: any = __webCloneInto(value, done);
  for (const one of buffers) one.transfer();
  return out;
}

function __webIsPort(value: any): boolean {
  return Object.prototype.toString.call(value) === "[object MessagePort]" || value instanceof MessagePort ||
    (value !== null && typeof value === "object" && value.constructor !== undefined && String(value.constructor.name).endsWith("MessagePort"));
}

// `port.onmessage = f`, which the engine writes past the accessor of a port.
function __webOnMessage(port: any, type: string, listener: any): void {
  if (port.__wtHandlers === undefined) {
    port["on" + type] = listener;
    return;
  }
  port.__wtHandlers[type] = listener === undefined ? null : listener;
  if (listener !== undefined) port.ref();
}

// ---------------------------------------------------------------------------
// The bindings under `TextEncoder` and `TextDecoder`
// ---------------------------------------------------------------------------

let __webNativeDecode: any = null;

// src/io/native.ts, in a bundle that runs with the extension.
function __webInstallDecoder(decode: any): void {
  __webNativeDecode = decode;
}

// What the engine's own decoder reads; the rest goes to the extension.
function __webEngineReads(encoding: string): boolean {
  return encoding === "utf-8" || encoding === "utf-16le" || encoding === "utf-16be";
}

function __webBytesOf(input: any): any {
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer as any, input.byteOffset, input.byteLength);
  const tag: string = Object.prototype.toString.call(input);
  if (tag === "[object ArrayBuffer]" || tag === "[object SharedArrayBuffer]") return new Uint8Array(input);
  throw new NodeTypeError(
    "ERR_INVALID_ARG_TYPE",
    'The "list" argument must be an instance of SharedArrayBuffer, ArrayBuffer or ArrayBufferView.',
  );
}

function __webInvalidData(encoding: string): any {
  return new NodeTypeError("ERR_ENCODING_INVALID_ENCODED_DATA", "The encoded data was not valid for encoding " + encoding);
}

function __webDecodeStep(handle: any, input: any, last: boolean): string {
  const bytes: any = __webBytesOf(input);
  if (handle.engine !== null) {
    try {
      return handle.engine.decode(bytes, { stream: !last });
    } catch (err: any) {
      throw __webInvalidData(handle.encoding);
    }
  }
  const answer: string = __webNativeDecode(handle.id, handle.encoding, handle.fatal, handle.ignoreBOM, __webEngineBtoa(__webLatin1(bytes)), last);
  if (answer === "E") {
    handle.id = 0;
    throw __webInvalidData(handle.encoding);
  }
  const at: number = answer.indexOf(":");
  handle.id = Number(answer.slice(0, at));
  const text: string = answer.slice(at + 1);
  return text.includes("\\") ? text.replace(/\\(.)/g, (_: any, c: any): any => (c === "0" ? "\0" : c)) : text;
}

function __webLatin1(bytes: any): string {
  const parts: string[] = [];
  for (let i: number = 0; i < bytes.length; i += 4096) parts.push(String.fromCharCode(...bytes.subarray(i, i + 4096)));
  return parts.join("");
}

function __webOpenDecoder(encoding: string, fatal: boolean, ignoreBOM: boolean): any {
  // The engine's fatal decoder lets a sequence cut short at the end through.
  const own: boolean = __webEngineReads(encoding) && (!fatal || __webNativeDecode === null);
  if (!own && __webNativeDecode === null) return undefined;
  return {
    encoding: encoding,
    fatal: fatal,
    ignoreBOM: ignoreBOM,
    id: 0,
    engine: own ? new TextDecoder(encoding, { fatal: fatal, ignoreBOM: ignoreBOM }) : null,
  };
}

const __webEngineBtoa: any = (globalThis as any).btoa;
const __webEngineEncoder: any = new TextEncoder();

__webBindings.config = { hasIntl: true };
__webBindings.icu = {
  getConverter: (encoding: any, flags: any): any => __webOpenDecoder(encoding, (flags & 2) !== 0, (flags & 4) !== 0),
  decode: (handle: any, input: any, flags: any): any => __webDecodeStep(handle, input, (flags & 1) !== 0),
};
__webBindings.encoding_binding = {
  encodeIntoResults: [0, 0],
  encodeInto(source: any, target: any): void {
    const done: any = __webEngineEncoder.encodeInto(source, target);
    __webBindings.encoding_binding.encodeIntoResults[0] = done.read;
    __webBindings.encoding_binding.encodeIntoResults[1] = done.written;
  },
  encodeUtf8String: (text: any): any => __webEngineEncoder.encode(text),
  decodeUTF8: (input: any, ignoreBOM: any, fatal: any): any =>
    __webDecodeStep(__webOpenDecoder("utf-8", fatal === true, ignoreBOM === true), input, true),
  decodeLatin1(input: any, ignoreBOM: any, fatal: any): any {
    const handle: any = __webOpenDecoder("windows-1252", fatal === true, ignoreBOM === true);
    return __webDecodeStep(handle === undefined ? { encoding: "windows-1252", engine: new TextDecoder("windows-1252") } : handle, input, true);
  },
};

// The engine has no `Error.isError` yet.
if (typeof (Error as any).isError !== "function") {
  Object.defineProperty(Error, "isError", {
    value: (value: any): boolean => value instanceof Error || Object.prototype.toString.call(value) === "[object Error]",
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

// `getProxyDetails(value, showProxy)`: target and handler, or the target alone.
__webBindings.util.getProxyDetails = (value: any, both: any): any => {
  const details: any = __processHostHooks.proxyDetails(value);
  if (details === undefined) return undefined;
  return both === false ? details[0] : details;
};
