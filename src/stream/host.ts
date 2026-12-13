// What Node 25's lib/stream.js and lib/internal/streams/*.js (src/stream/node.ts,
// compiled as they are) ask of the rest.

// The ones other modules raise by name.
class ERR_STREAM_WRITE_AFTER_END extends NodeError {
  constructor() {
    super("ERR_STREAM_WRITE_AFTER_END", "write after end");
  }
}
class ERR_STREAM_ALREADY_FINISHED extends NodeError {
  constructor(name: string) {
    super("ERR_STREAM_ALREADY_FINISHED", "Cannot call " + name + " after a stream was finished");
  }
}
class ERR_STREAM_DESTROYED extends NodeError {
  constructor(name: string) {
    super("ERR_STREAM_DESTROYED", "Cannot call " + name + " after a stream was destroyed");
  }
}
class ERR_STREAM_NULL_VALUES extends NodeTypeError {
  constructor() {
    super("ERR_STREAM_NULL_VALUES", "May not write null values to stream");
  }
}
class ERR_STREAM_CANNOT_PIPE extends NodeError {
  constructor() {
    super("ERR_STREAM_CANNOT_PIPE", "Cannot pipe, not readable");
  }
}
class ERR_STREAM_PREMATURE_CLOSE extends NodeError {
  constructor() {
    super("ERR_STREAM_PREMATURE_CLOSE", "Premature close");
  }
}
class ERR_ILLEGAL_CONSTRUCTOR extends NodeTypeError {
  constructor() {
    super("ERR_ILLEGAL_CONSTRUCTOR", "Illegal constructor");
  }
}

for (const [code, message, Base] of [
  ["ERR_STREAM_ALREADY_FINISHED", (a: any): any => "Cannot call " + a + " after a stream was finished", NodeError],
  ["ERR_STREAM_CANNOT_PIPE", (): any => "Cannot pipe, not readable", NodeError],
  ["ERR_STREAM_DESTROYED", (a: any): any => "Cannot call " + a + " after a stream was destroyed", NodeError],
  ["ERR_STREAM_NULL_VALUES", (): any => "May not write null values to stream", NodeTypeError],
  ["ERR_STREAM_PUSH_AFTER_EOF", (): any => "stream.push() after EOF", NodeError],
  ["ERR_STREAM_UNABLE_TO_PIPE", (): any => "Cannot pipe to a closed or destroyed stream", NodeError],
  ["ERR_STREAM_UNSHIFT_AFTER_END_EVENT", (): any => "stream.unshift() after end event", NodeError],
  ["ERR_STREAM_WRITE_AFTER_END", (): any => "write after end", NodeError],
  ["ERR_MULTIPLE_CALLBACK", (): any => "Callback called multiple times", NodeError],
  ["ERR_METHOD_NOT_IMPLEMENTED", (a: any): any => "The " + a + " method is not implemented", NodeError],
  ["ERR_UNKNOWN_ENCODING", (a: any): any => "Unknown encoding: " + format("%s", a), NodeTypeError],
  ["ERR_INVALID_RETURN_VALUE", (input: any, name: any, value: any): any =>
    "Expected " + input + ' to be returned from the "' + name + '" function but got ' + __streamKind(value) + ".", NodeTypeError],
] as any[]) {
  if (__webCodes[code] === undefined) __webCode(code, message, Base);
}

// `determineSpecificType`
function __streamKind(value: any): string {
  return __evReceived(value).replace(/^ ?Received /, "");
}

{
  const prims: any = __webPrim;
  prims.ArrayPrototypeIndexOf ??= (a: any, v: any, from: any): any => a.indexOf(v, from);
  prims.ArrayPrototypePop ??= (a: any): any => a.pop();
  prims.ArrayPrototypeSlice ??= (a: any, from: any, to: any): any => a.slice(from, to);
  prims.FunctionPrototypeSymbolHasInstance ??= (C: any, o: any): any => {
    if (o === null || (typeof o !== "object" && typeof o !== "function")) return false;
    const wanted: any = C.prototype;
    for (let p: any = Object.getPrototypeOf(o); p !== null && p !== undefined; p = Object.getPrototypeOf(p)) {
      if (p === wanted) return true;
    }
    return false;
  };
  prims.ReflectOwnKeys ??= (o: any): any => Reflect.ownKeys(o);
  prims.SymbolHasInstance ??= Symbol.hasInstance;
  prims.SymbolSpecies ??= Symbol.species;
  prims.TypedArrayPrototypeSet ??= (a: any, b: any, at: any): any => a.set(b, at);
}

__webDefine("buffer", function (module: any): void {
  module.exports = { Buffer: Buffer };
});
__webDefine("string_decoder", function (module: any): void {
  module.exports = { StringDecoder: StringDecoder };
});
// Without async_hooks in the program there is no context to carry.
class __StreamNoResource {
  runInAsyncScope(f: any, self: any, ...args: any[]): any {
    return Reflect.apply(f, self, args);
  }
}
__webDefine("async_hooks", function (module: any): void {
  module.exports = __libModules.async_hooks !== undefined ? __libModules.async_hooks : { AsyncResource: __StreamNoResource };
});
__webDefine("internal/blob", function (module: any): void {
  module.exports = { isBlob: (b: any): any => __libModules.blob !== undefined && b instanceof __libModules.blob.Blob };
});
__webDefine("internal/buffer", function (module: any): void {
  module.exports = {
    // A function and not a method: those are not for `new`.
    FastBuffer: function (bytes: any, from: any, length: any): any {
      return bytes === undefined ? Buffer.alloc(0) : Buffer.from(bytes, from, length);
    },
  };
});
__webDefine("internal/events/abort_listener", function (module: any): void {
  module.exports = { addAbortListener: (signal: any, f: any): any => __eventsAddAbortListener(signal, f) };
});
__webDefine("internal/util/debuglog", function (module: any): void {
  module.exports = { debuglog: (name: any, ready: any): any => __node_util.debuglog(name, ready) };
});

{
  const u: any = __webRequire("internal/util");
  if (u.promisify === undefined) {
    const p: any = (f: any): any => promisify(f);
    p.custom = Symbol.for("nodejs.util.promisify.custom");
    u.promisify = p;
  }
  u.once ??= (f: any): any => {
    let called: boolean = false;
    return function (this: any, ...args: any[]): any {
      if (called) return undefined;
      called = true;
      return Reflect.apply(f, this, args);
    };
  };
  __webRequire("internal/errors").aggregateTwoErrors = (inner: any, outer: any): any => {
    if (!inner || !outer || inner === outer) return inner || outer;
    if (Array.isArray(outer.errors)) {
      outer.errors.push(inner);
      return outer;
    }
    const error: any = new AggregateError([outer, inner], outer.message);
    error.code = outer.code;
    return error;
  };
  __webRequire("internal/validators").validateInteger ??= (value: any, name: any, min: any = Number.MIN_SAFE_INTEGER, max: any = Number.MAX_SAFE_INTEGER): void => {
    if (typeof value !== "number") throw new ERR_INVALID_ARG_TYPE(name, "number", value);
    if (!Number.isInteger(value)) throw new ERR_OUT_OF_RANGE(name, "an integer", value);
    if (value < min || value > max) throw new ERR_OUT_OF_RANGE(name, ">= " + min + " && <= " + max, value);
  };
}

// A Duplex takes from Readable its prototype and not its constructor, which a
// class cannot skip: it hands Readable this instead of the options.
const __streamBare: any = { options: undefined };
