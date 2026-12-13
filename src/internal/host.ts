// `internal/errors` as the rest of Node's lib sees it: the parts of it that are
// about making error classes, for the files of src/internal/node.ts and for a
// script run with `--expose-internals`.

const __intIsNodeError: any = Symbol("kIsNodeError");
const __intMessages: any = new Map();

function __intMessage(key: any, args: any[], self: any): any {
  const message: any = __intMessages.get(key);
  if (typeof message === "function") return Reflect.apply(message, self, args);
  return args.length === 0 ? message : (format as any)(message, ...args);
}

class __IntSystemError extends Error {
  code: any;
  constructor(key: any, context: any) {
    super();
    let message: string =
      __intMessage(key, [], this) + ": " + context.syscall + " returned " + context.code + " (" + context.message + ")";
    if (context.path !== undefined) message += " " + String(context.path);
    if (context.dest !== undefined) message += " => " + String(context.dest);
    this.code = key;
    const own = (name: any, value: any, enumerable: boolean, writable: boolean): void => {
      Object.defineProperty(this, name, { value: value, enumerable: enumerable, writable: writable, configurable: true });
    };
    own(__intIsNodeError, true, false, false);
    // Assigned: a `name` defined on an error ignores what is assigned later.
    this.name = "SystemError";
    own("message", message, false, true);
    own("info", context, true, false);
    for (const name of ["errno", "syscall"]) {
      Object.defineProperty(this, name, {
        get: (): any => context[name],
        set: (value: any): void => {
          context[name] = value;
        },
        enumerable: true,
        configurable: true,
      });
    }
    for (const name of ["path", "dest"]) {
      if (context[name] === undefined) continue;
      Object.defineProperty(this, name, {
        get: (): any => (context[name] === null ? context[name] : context[name].toString()),
        set: (value: any): void => {
          context[name] = value ? Buffer.from(value.toString()) : undefined;
        },
        enumerable: true,
        configurable: true,
      });
    }
  }

  toString(): string {
    return this.name + " [" + this.code + "]: " + this.message;
  }
}

// `E(code, message, Base, ...others)`: registers an error class.
function __intE(key: any, message: any, Base: any, ...others: any[]): void {
  __intMessages.set(key, message);
  const make = (Parent: any): any => {
    if (Parent === __IntSystemError) return (context: any): any => new __IntSystemError(key, context);
    return (...args: any[]): any => {
      const error: any = new Parent(__intMessage(key, args, undefined));
      error.code = key;
      Object.defineProperty(error, __intIsNodeError, { value: true, configurable: true });
      return error;
    };
  };
  const main: any = function (...args: any[]): any {
    return Reflect.apply(make(Base), undefined, args);
  };
  main.HideStackFramesError = main;
  for (const other of others) main[other.name] = make(other);
  __webCodes[key] = main;
}

function __intAggregate(inner: any, outer: any): any {
  if (!inner || !outer || inner === outer) return inner || outer;
  if (Array.isArray(outer.errors)) {
    outer.errors.push(inner);
    return outer;
  }
  const error: any = new AggregateError([outer, inner], outer.message);
  error.code = outer.code;
  return error;
}

if (__webCodes.ERR_SOCKET_BAD_PORT === undefined) {
  __webCode("ERR_SOCKET_BAD_PORT", (name: any, port: any, zero: any): any =>
    name + " should be " + (zero === false ? ">" : ">=") + " 0 and < 65536. Received " + __evReceived(port) + ".", NodeRangeError);
}
if (__webCodes.ERR_UNKNOWN_SIGNAL === undefined) {
  __webCode("ERR_UNKNOWN_SIGNAL", (signal: any): any => "Unknown signal: " + signal, NodeTypeError);
}

// `validators.js` checks a signal's name against it.
if (__webBindings.constants === undefined) __webBindings.constants = {};
if (__webBindings.constants.os === undefined) __webBindings.constants.os = { signals: __processSignalTable() };

const __intErrors: any = {
  codes: __webCodes,
  E: __intE,
  SystemError: __IntSystemError,
  kIsNodeError: __intIsNodeError,
  AbortError: AbortError,
  aggregateTwoErrors: __intAggregate,
  hideStackFrames(f: any): any {
    f.withoutStackTrace = f;
    return f;
  },
};
