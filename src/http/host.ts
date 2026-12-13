// What Node.js 25's lib/_http_*.js (src/http/node.ts, compiled as it is) asks of
// the rest: the `http_parser` binding over the parser of src/http/parser.ts, and
// the internal modules nothing else in this library needed yet.

// ---------------------------------------------------------------------------
// The `http_parser` binding
// ---------------------------------------------------------------------------

const __HTTP_ALL_METHODS: string[] = __HTTP_METHODS.slice();

class HTTPParser {
  static REQUEST: number = 1;
  static RESPONSE: number = 2;
  static kOnMessageBegin: number = 0;
  static kOnHeaders: number = 1;
  static kOnHeadersComplete: number = 2;
  static kOnBody: number = 3;
  static kOnMessageComplete: number = 4;
  static kOnExecute: number = 5;
  static kOnTimeout: number = 6;
  static kLenientNone: number = 0;
  static kLenientHeaders: number = 1;
  static kLenientChunkedLength: number = 2;
  static kLenientKeepAlive: number = 4;
  static kLenientTransferEncoding: number = 8;
  static kLenientVersion: number = 16;
  static kLenientDataAfterClose: number = 32;
  static kLenientOptionalLFAfterCR: number = 64;
  static kLenientOptionalCRLFAfterChunk: number = 128;
  static kLenientOptionalCRBeforeLF: number = 256;
  static kLenientSpacesAfterChunkSize: number = 512;
  static kLenientAll: number = 1023;

  __state: any = null;
  __failure: any = null;
  // How much of the input an upgrade left unread.
  __left: number = 0;
  __input: any = null;
  __list: any = null;
  // When the message in progress began; 0 between messages.
  __started: number = 0;
  __headersDone: boolean = false;
  __consumed: boolean = false;

  initialize(type: any, resource: any, maxHeaderSize?: any, lenient?: any, list?: any): void {
    const self: any = this;
    const p: any = __httpNewParser(type === HTTPParser.REQUEST ? 0 : 1, {
      headers(info: any): any {
        self.__headersDone = true;
        const request: boolean = type === HTTPParser.REQUEST;
        const answer: any = self.__call(HTTPParser.kOnHeadersComplete, [
          info.versionMajor, info.versionMinor, info.headers,
          request ? __HTTP_ALL_METHODS.indexOf(info.method) : undefined,
          request ? info.url : undefined,
          request ? undefined : info.statusCode,
          request ? undefined : info.statusMessage,
          info.upgrade, info.shouldKeepAlive,
        ]);
        return answer;
      },
      body(chunk: any): void {
        self.__call(HTTPParser.kOnBody, [chunk]);
        // Fed by the socket itself, the binding calls in from the event loop, and
        // the ticks run before the next callback.
        if (self.__consumed) __drainTicks();
      },
      complete(trailers: any): void {
        if (trailers.length > 0) self.__call(HTTPParser.kOnHeaders, [trailers, ""]);
        self.__started = 0;
        self.__headersDone = false;
        if (self.__list !== null) self.__list.active.delete(self);
        self.__call(HTTPParser.kOnMessageComplete, []);
        if (self.__state.buf.length > 0) self.__begin();
      },
      upgrade(info: any, rest: string): void {
        self.__left = rest.length;
      },
      error(err: any): void {
        self.__failure = err;
      },
      truncated(): void {
        const err: any = new Error("Parse Error");
        err.code = "HPE_INVALID_EOF_STATE";
        err.reason = "Invalid EOF state";
        err.bytesParsed = 0;
        self.__failure = err;
      },
    });
    p.lenient = (Number(lenient) & HTTPParser.kLenientHeaders) !== 0;
    if (maxHeaderSize) p.maxHeaderSize = Number(maxHeaderSize);
    this.__state = p;
    this.__failure = null;
    this.__left = 0;
    this.__started = 0;
    this.__headersDone = false;
    this.__consumed = false;
    this.__list = list === undefined ? null : list;
    if (this.__list !== null) {
      // A connection that never sends anything has to expire as well.
      this.__started = performance.now();
      this.__list.parsers.add(this);
      this.__list.active.add(this);
    }
  }

  __begin(): void {
    this.__started = performance.now();
    this.__headersDone = false;
    if (this.__list !== null) this.__list.active.add(this);
    this.__call(HTTPParser.kOnMessageBegin, []);
  }

  // The callbacks sit under small integers, as in the binding.
  __call(slot: number, args: any[]): any {
    const callback: any = (this as any)[String(slot)];
    return typeof callback === "function" ? Reflect.apply(callback, this, args) : 0;
  }

  // The bytes taken in, or the error that stopped it.
  execute(chunk: any, offset?: any, length?: any): any {
    const data: any = offset === undefined ? chunk : chunk.subarray(offset, offset + length);
    const p: any = this.__state;
    this.__input = data;
    this.__failure = null;
    this.__left = 0;
    if (p.state === 0 && p.buf.length === 0 && data.length > 0) this.__begin();
    __httpParse(p, __httpLatin1(data));
    this.__input = null;
    if (this.__failure !== null) return this.__failure;
    return data.length - this.__left;
  }

  finish(): any {
    this.__failure = null;
    if (this.__state !== null) __httpParserEof(this.__state);
    return this.__failure === null ? undefined : this.__failure;
  }

  remove(): void {
    if (this.__list === null) return;
    this.__list.parsers.delete(this);
    this.__list.active.delete(this);
    this.__list = null;
  }

  free(): void {}
  close(): void {
    this.remove();
  }
  // Pausing takes effect after the chunk at hand, and the socket is paused too.
  pause(): void {}
  resume(): void {}
  // The socket's 'data' still brings the bytes; this only says so.
  consume(handle: any): void {
    this.__consumed = true;
  }
  unconsume(): void {
    this.__consumed = false;
  }

  getCurrentBuffer(): any {
    return this.__input;
  }

  duration(): number {
    return this.__started === 0 ? 0 : performance.now() - this.__started;
  }

  headersCompleted(): boolean {
    return this.__headersDone;
  }
}

class ConnectionsList {
  parsers: any = new Set();
  active: any = new Set();

  all(): any[] {
    return Array.from(this.parsers);
  }

  idle(): any[] {
    return this.all().filter((p: any): any => p.__started === 0);
  }

  // The messages that took too long, each answered once.
  expired(headersTimeout: any, requestTimeout: any): any[] {
    const now: number = performance.now();
    const out: any[] = [];
    for (const p of Array.from(this.active) as any[]) {
      const age: number = now - p.__started;
      if ((requestTimeout > 0 && age > requestTimeout) || (headersTimeout > 0 && !p.__headersDone && age > headersTimeout)) {
        out.push(p);
        this.active.delete(p);
      }
    }
    return out;
  }
}
// `active()` of the binding has the name of the set above.
(ConnectionsList.prototype as any).listActive = function (this: any): any[] {
  return Array.from(this.active);
};

__webBindings.http_parser = {
  HTTPParser: HTTPParser,
  ConnectionsList: ConnectionsList,
  methods: __HTTP_METHODS.slice(),
  allMethods: __HTTP_ALL_METHODS,
};
__webBindings.trace_events = {
  getCategoryEnabledBuffer: (name: any): any => new Uint8Array(1),
  trace: (): void => {},
};

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

__webCode("ERR_HTTP_BODY_NOT_ALLOWED", (): any => "Adding content for this request method or response status is not allowed.", NodeError);
__webCode("ERR_HTTP_CONTENT_LENGTH_MISMATCH", (a: any, b: any): any =>
  "Response body's content-length of " + a + " byte(s) does not match the content-length of " + b + " byte(s) set in header", NodeError);
__webCode("ERR_HTTP_HEADERS_SENT", (a: any): any => "Cannot " + a + " headers after they are sent to the client", NodeError);
__webCode("ERR_HTTP_INVALID_HEADER_VALUE", (a: any, b: any): any => 'Invalid value "' + String(a) + '" for header "' + String(b) + '"', NodeTypeError);
__webCode("ERR_HTTP_INVALID_STATUS_CODE", (a: any): any => "Invalid status code: " + format("%s", a), NodeRangeError);
__webCode("ERR_HTTP_REQUEST_TIMEOUT", (): any => "Request timeout", NodeError);
__webCode("ERR_HTTP_SOCKET_ASSIGNED", (): any => "ServerResponse has an already assigned socket", NodeError);
__webCode("ERR_HTTP_SOCKET_ENCODING", (): any => "Changing the socket encoding is not allowed per RFC7230 Section 3.", NodeError);
__webCode("ERR_HTTP_TRAILER_INVALID", (): any => "Trailers are invalid with this transfer encoding", NodeError);
__webCode("ERR_INVALID_CHAR", (name: any, field: any): any =>
  "Invalid character in " + name + (field === undefined ? "" : ' ["' + String(field) + '"]'), NodeTypeError);
__webCode("ERR_INVALID_HTTP_TOKEN", (a: any, b: any): any => a + ' must be a valid HTTP token ["' + String(b) + '"]', NodeTypeError);
__webCode("ERR_INVALID_PROTOCOL", (a: any, b: any): any => 'Protocol "' + a + '" not supported. Expected "' + b + '"', NodeTypeError);
__webCode("ERR_METHOD_NOT_IMPLEMENTED", (a: any): any => "The " + a + " method is not implemented", NodeError);
__webCode("ERR_PROXY_INVALID_CONFIG", (a: any): any => String(a), NodeError);
__webCode("ERR_STREAM_ALREADY_FINISHED", (a: any): any => "Cannot call " + a + " after a stream was finished", NodeError);
__webCode("ERR_STREAM_CANNOT_PIPE", (): any => "Cannot pipe, not readable", NodeError);
__webCode("ERR_STREAM_DESTROYED", (a: any): any => "Cannot call " + a + " after a stream was destroyed", NodeError);
__webCode("ERR_STREAM_NULL_VALUES", (): any => "May not write null values to stream", NodeTypeError);
__webCode("ERR_STREAM_WRITE_AFTER_END", (): any => "write after end", NodeError);
__webCode("ERR_UNESCAPED_CHARACTERS", (a: any): any => a + " contains unescaped characters", NodeTypeError);
__webRequire("internal/errors").ConnResetException = function (message: any): any {
  return __httpConnReset(message);
};

// `getTimerDuration`: what a timeout option may be.
function __httpTimerDuration(msecs: any, name: any): any {
  if (typeof msecs !== "number") throw new ERR_INVALID_ARG_TYPE(name, "number", msecs);
  if (msecs < 0 || !Number.isFinite(msecs)) throw new ERR_OUT_OF_RANGE(name, "a non-negative finite number", msecs);
  if (msecs > 2147483647) {
    process.emitWarning(msecs + " does not fit into a 32-bit signed integer.\nTimer duration was truncated to 2147483647.", "TimeoutOverflowWarning");
    return 2147483647;
  }
  return msecs;
}

const __httpLinkRe: RegExp = /^(?:<[^>]*>)(?:\s*;\s*[^;"\s]+(?:=(")?[^;"\s]*\1)?)*$/;

function __httpLinkHeaderValue(hints: any): any {
  const reason: string = 'must be an array or string of format "</styles.css>; rel=preload; as=style"';
  const check = (value: any, name: string): void => {
    if (typeof value !== "string" || !__httpLinkRe.test(value)) throw new __webCodes.ERR_INVALID_ARG_VALUE(name, value, reason);
  };
  if (typeof hints === "string") {
    check(hints, "hints");
    return hints;
  }
  if (!Array.isArray(hints)) throw new __webCodes.ERR_INVALID_ARG_VALUE("hints", hints, reason);
  for (const link of hints) check(link, "hints");
  return hints.join(", ");
}

// ---------------------------------------------------------------------------
// Internal modules
// ---------------------------------------------------------------------------

__webDefine("stream", function (module: any): void {
  module.exports = __node_stream;
});
__webDefine("net", function (module: any): void {
  module.exports = __node_net;
});
__webDefine("internal/net", function (module: any): void {
  module.exports = { isIPv4: (text: any): any => __netIsIP(String(text)) === 4 };
});
__webDefine("_http_agent", function (module: any): void {
  module.exports = {
    Agent: Agent,
    get globalAgent(): any {
      return __httpDefaultAgent();
    },
    set globalAgent(value: any) {
      __httpGlobalAgent = value;
    },
  };
});
__webDefine("diagnostics_channel", function (module: any): void {
  module.exports = {
    channel: (name: any): any => ({
      get hasSubscribers(): any {
        const held: any = __dcBuiltinChannel(name);
        return held !== null && held !== undefined && held.hasSubscribers === true;
      },
      publish: (message: any): void => __dcBuiltinPublish(name, message),
    }),
  };
});
__webDefine("internal/async_hooks", function (module: any): void {
  module.exports = {
    symbols: { async_id_symbol: Symbol("async_id_symbol") },
    defaultTriggerAsyncIdScope: (id: any, f: any, ...args: any[]): any => f(...args),
    getOrSetAsyncId: (o: any): any => 0,
  };
});
__webDefine("internal/options", function (module: any): void {
  module.exports = {
    getOptionValue(name: any): any {
      if (name === "--max-http-header-size") return __HTTP_MAX_HEADER_SIZE;
      if (name === "--insecure-http-parser") return __httpInsecureDefault;
      return undefined;
    },
  };
});
__webDefine("internal/perf/observe", function (module: any): void {
  const wanted = (type: any): boolean => type === "http" && __perfBuiltinWanted(__PERF_TYPE_HTTP);
  module.exports = {
    hasObserver: wanted,
    startPerf(target: any, key: any, context: any): void {
      target[key] = { name: context.name, detail: context.detail, start: performance.now() };
    },
    stopPerf(target: any, key: any, context: any): void {
      const held: any = target[key];
      if (held === undefined) return;
      __perfBuiltinPublish(__PERF_TYPE_HTTP, held.name, held.start, Object.assign({}, held.detail, context.detail));
    },
  };
});
__webDefine("internal/streams/state", function (module: any): void {
  module.exports = { getDefaultHighWaterMark: (objectMode: any): any => __sGetDefaultHighWaterMark(objectMode) };
});
__webDefine("internal/timers", function (module: any): void {
  module.exports = {
    getTimerDuration: (msecs: any, name: any): any => __httpTimerDuration(msecs, name),
    setUnrefTimeout: (f: any, ms: any): any => setTimeout(f, ms).unref(),
  };
});
__webDefine("internal/util/debuglog", function (module: any): void {
  module.exports = {
    debuglog: (name: any, ready: any): any => __node_util.debuglog(name, ready),
  };
});
{
  const u: any = __webRequire("internal/util");
  u.assignFunctionName = (name: any, f: any): any => {
    Object.defineProperty(f, "name", {
      value: typeof name === "symbol" ? "[" + String(name.description) + "]" : String(name), configurable: true, enumerable: false, writable: false,
    });
    return f;
  };
  u.deprecate = (f: any, message: any, code: any): any => deprecate(f, message, code);
  u.promisify = (f: any): any => promisify(f);
  u.getLazy = (make: any): any => {
    let held: any;
    let done: boolean = false;
    return (): any => {
      if (!done) {
        held = make();
        done = true;
      }
      return held;
    };
  };
  u.once = (f: any): any => {
    let called: boolean = false;
    return function (this: any, ...args: any[]): any {
      if (called) return undefined;
      called = true;
      return Reflect.apply(f, this, args);
    };
  };
  const url: any = __webRequire("internal/url");
  url.URL = NodeURL;
  url.isURL = (value: any): any => __node_internal_url.isURL(value);
  url.urlToHttpOptions = (value: any): any => __node_url.urlToHttpOptions(value);
  const c: any = __webRequire("internal/constants");
  c.CHAR_LOWERCASE_B = 98;
  c.CHAR_LOWERCASE_E = 101;
  const v: any = __webRequire("internal/validators");
  v.validateInteger = (value: any, name: any, min: any, max: any): void => {
    const low: number = min === undefined ? -9007199254740991 : min;
    const high: number = max === undefined ? 9007199254740991 : max;
    if (typeof value !== "number") throw new ERR_INVALID_ARG_TYPE(name, "number", value);
    if (!Number.isInteger(value)) throw new ERR_OUT_OF_RANGE(name, "an integer", value);
    if (value < low || value > high) throw new ERR_OUT_OF_RANGE(name, ">= " + low + " && <= " + high, value);
  };
  v.validateNumber = (value: any, name: any, min: any, max: any): void => {
    if (typeof value !== "number") throw new ERR_INVALID_ARG_TYPE(name, "number", value);
    if ((min !== undefined && value < min) || (max !== undefined && value > max) || Number.isNaN(value)) {
      throw new ERR_OUT_OF_RANGE(name, (min === undefined ? "" : ">= " + min) + (min !== undefined && max !== undefined ? " && " : "") + (max === undefined ? "" : "<= " + max), value);
    }
  };
  v.validateLinkHeaderValue = (hints: any): any => __httpLinkHeaderValue(hints);
}
