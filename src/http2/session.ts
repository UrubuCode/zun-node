// `Http2Session` of node:http2, and what sessions and streams share: errors,
// validation, header lists and timeouts. See ./http2.ts for the module's map.
//
// State lives in one plain object per session and per stream (`_h2`), because a
// function held by a class field is unreachable in places (see the header of
// ../stream/stream.ts).

class __H2Error extends NodeError {
  errno: any = undefined;
  constructor(code: string, message: string) {
    super(code, message);
  }
}

class __H2TypeError extends NodeTypeError {
  constructor(code: string, message: string) {
    super(code, message);
  }
}

class __H2RangeError extends NodeRangeError {
  actual: any = undefined;
  min: any = undefined;
  max: any = undefined;
  constructor(code: string, message: string) {
    super(code, message);
  }
}

const __h2Messages: any = {
  ERR_HTTP2_CONNECT_AUTHORITY: ":authority header is required for CONNECT requests",
  ERR_HTTP2_CONNECT_PATH: "The :path header is forbidden for CONNECT requests",
  ERR_HTTP2_CONNECT_SCHEME: "The :scheme header is forbidden for CONNECT requests",
  ERR_HTTP2_GOAWAY_SESSION: "New streams cannot be created after receiving a GOAWAY",
  ERR_HTTP2_HEADERS_AFTER_RESPOND: "Cannot specify additional headers after response initiated",
  ERR_HTTP2_HEADERS_SENT: "Response has already been initiated.",
  ERR_HTTP2_INVALID_SESSION: "The session has been destroyed",
  ERR_HTTP2_INVALID_STREAM: "The stream has been destroyed",
  ERR_HTTP2_MAX_PENDING_SETTINGS_ACK: "Maximum number of pending settings acknowledgements",
  ERR_HTTP2_NESTED_PUSH: "A push stream cannot initiate another push stream.",
  ERR_HTTP2_NO_SOCKET_MANIPULATION: "HTTP/2 sockets should not be directly manipulated (e.g. read and written)",
  ERR_HTTP2_OUT_OF_STREAMS: "No stream ID is available because maximum stream ID has been reached",
  ERR_HTTP2_PING_CANCEL: "HTTP2 ping cancelled",
  ERR_HTTP2_PUSH_DISABLED: "HTTP/2 client has disabled push streams",
  ERR_HTTP2_SEND_FILE: "Directories cannot be sent",
  ERR_HTTP2_SEND_FILE_NOSEEK: "Offset or length can only be specified for regular files",
  ERR_HTTP2_SETTINGS_CANCEL: "HTTP2 session settings canceled",
  ERR_HTTP2_SOCKET_BOUND: "The socket is already bound to an Http2Session",
  ERR_HTTP2_SOCKET_UNBOUND: "The socket has been disconnected from the Http2Session",
  ERR_HTTP2_STATUS_101: "HTTP status code 101 (Switching Protocols) is forbidden in HTTP/2",
  ERR_HTTP2_STREAM_SELF_DEPENDENCY: "A stream cannot depend on itself",
  ERR_HTTP2_TOO_MANY_CUSTOM_SETTINGS: "Number of custom settings exceeds MAX_ADDITIONAL_SETTINGS",
  ERR_HTTP2_TRAILERS_ALREADY_SENT: "Trailing headers have already been sent",
  ERR_HTTP2_TRAILERS_NOT_READY: "Trailing headers cannot be sent until after the wantTrailers event is emitted",
};

function __h2Err(code: string): any {
  return new __H2Error(code, String(__h2Messages[code]));
}

// `nghttp2_strerror`.
const __h2ErrnoText: any = {
  "0": "Success",
  "-501": "Invalid argument",
  "-504": "Operation would block",
  "-505": "Protocol error",
  "-507": "EOF",
  "-508": "Data transfer deferred",
  "-509": "No more Stream ID available",
  "-510": "Stream was already closed or invalid",
  "-515": "Stream was half-closed (local)",
  "-517": "GOAWAY has already been sent",
  "-521": "Callback returned a failure code",
  "-522": "The size of the received frame is invalid",
  "-523": "Header compression/decompression error",
  "-524": "Flow control error",
  "-526": "The user callback function failed",
  "-531": "Invalid HTTP header field was received",
  "-532": "Violation in HTTP messaging rule",
  "-901": "Out of memory",
  "-903": "Received bad client magic byte string",
};

function __h2Strerror(errno: any): string {
  const text: any = __h2ErrnoText[String(errno)];
  return text === undefined ? "Unknown error code" : String(text);
}

// Node's `NghttpError`, also reached through internal/http2/util.
class __H2NghttpError extends NodeError {
  errno: any = undefined;
  constructor(errno: any) {
    super("ERR_HTTP2_ERROR", __h2Strerror(errno));
    this.errno = errno;
  }
  toString(): string {
    return "Error [" + String(this.code) + "]: " + String(this.message);
  }
}

function __h2TooManyInvalid(errno: number): any {
  const err: any = new __H2Error("ERR_HTTP2_TOO_MANY_INVALID_FRAMES", "Too many invalid HTTP/2 frames");
  err.errno = errno;
  return err;
}

function __h2Nghttp(errno: number): any {
  return new __H2NghttpError(errno);
}

const __h2Sensitive: any = Symbol("sensitiveHeaders");
// `kSocket` of Node's internal/http2/util: the raw socket of a session.
const __h2kSocket: any = Symbol("socket");

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function __h2IsFn(value: any): boolean {
  return typeof value === "function";
}

function __h2AssertObject(value: any, name: string, types?: any): void {
  if (value === undefined) return;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ERR_INVALID_ARG_TYPE(name, types === undefined ? "Object" : types, value);
  }
}

function __h2CheckCallback(value: any, name: string): void {
  if (!__h2IsFn(value)) throw new ERR_INVALID_ARG_TYPE(name, "Function", value);
}

function __h2CheckBuffer(value: any, name: string): void {
  if (!ArrayBuffer.isView(value)) throw new ERR_INVALID_ARG_TYPE(name, ["Buffer", "TypedArray", "DataView"], value);
}

function __h2CheckNumber(value: any, name: string): void {
  if (typeof value !== "number") throw new ERR_INVALID_ARG_TYPE(name, "number", value);
}

function __h2CheckInteger(value: any, name: string, min: number, max: number): void {
  __h2CheckNumber(value, name);
  if (!Number.isInteger(value)) throw new ERR_OUT_OF_RANGE(name, "an integer", value);
  if (value < min || value > max) {
    throw new ERR_OUT_OF_RANGE(name, ">= " + String(min) + " && <= " + String(max), value);
  }
}

function __h2SettingError(name: string, actual: any, min?: any, max?: any): any {
  const text = 'Invalid value for setting "' + name + '": ' + String(actual);
  if (min === undefined) return new __H2TypeError("ERR_HTTP2_INVALID_SETTING_VALUE", text);
  const err: any = new __H2RangeError("ERR_HTTP2_INVALID_SETTING_VALUE", text);
  err.actual = actual;
  err.min = min;
  err.max = max;
  return err;
}

function __h2CheckRange(name: string, value: any, min: number, max: number): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !(value >= min && value <= max)) throw __h2SettingError(name, value, min, max);
}

function __h2CheckSettings(settings: any): void {
  if (settings === undefined) return;
  const custom: any = settings.customSettings;
  __h2AssertObject(custom, "customSettings", "Number");
  if (custom !== undefined) {
    const keys: any[] = Object.keys(custom);
    if (Number(keys.length) > 10) throw __h2Err("ERR_HTTP2_TOO_MANY_CUSTOM_SETTINGS");
    for (const key of keys) {
      __h2CheckRange("customSettings:id", Number(key), 0, 65535);
      __h2CheckRange("customSettings:value", Number(custom[key]), 0, 4294967295);
    }
  }
  __h2CheckRange("headerTableSize", settings.headerTableSize, 0, 4294967295);
  __h2CheckRange("initialWindowSize", settings.initialWindowSize, 0, 4294967295);
  __h2CheckRange("maxFrameSize", settings.maxFrameSize, 16384, 16777215);
  __h2CheckRange("maxConcurrentStreams", settings.maxConcurrentStreams, 0, 4294967295);
  __h2CheckRange("maxHeaderListSize", settings.maxHeaderListSize, 0, 4294967295);
  __h2CheckRange("maxHeaderSize", settings.maxHeaderSize, 0, 4294967295);
  for (const name of ["enablePush", "enableConnectProtocol"]) {
    if (settings[name] !== undefined && typeof settings[name] !== "boolean") throw __h2SettingError(name, settings[name]);
  }
}

// ---------------------------------------------------------------------------
// Header lists
// ---------------------------------------------------------------------------

function __h2SetOf(words: string): any {
  const out: any = new Set();
  for (const word of words.split(" ")) out.add(word);
  return out;
}

const __h2SingleValue: any = __h2SetOf(
  ":status :method :authority :scheme :path :protocol access-control-allow-credentials access-control-max-age " +
    "access-control-request-method age authorization content-encoding content-language content-length " +
    "content-location content-md5 content-range content-type date dnt etag expires from host if-match " +
    "if-modified-since if-none-match if-range if-unmodified-since last-modified location max-forwards " +
    "proxy-authorization range referer retry-after tk upgrade-insecure-requests user-agent x-content-type-options",
);

const __h2ConnectionOnly: any = __h2SetOf(
  "connection upgrade http2-settings keep-alive proxy-connection transfer-encoding",
);

function __h2PseudoError(name: string): any {
  return new __H2TypeError("ERR_HTTP2_INVALID_PSEUDOHEADER", '"' + name + '" is an invalid pseudoheader or is used incorrectly');
}

function __h2SingleError(key: string): any {
  return new __H2TypeError("ERR_HTTP2_HEADER_SINGLE_VALUE", 'Header field "' + key + '" must only have a single value');
}

// Header values are octets: the binding writes one byte per code unit, which
// keeps the low half of anything beyond latin1.
function __h2Octets(value: any): string {
  return Buffer.from(String(value), "latin1").toString("latin1");
}

// Node's `buildNgHeaderString`: the flat `[name, value, sensitive, ...]` list
// the encoder takes, pseudo-headers first. `pseudo` names which are allowed:
// "any", "response" (`:status` alone) or "none" (trailers).
function __h2BuildHeaders(headers: any, pseudo: string): any[] {
  const front: any[] = [];
  const rest: any[] = [];
  const singles: any = new Set();
  const never: any = new Set();
  const sensitive: any = headers[__h2Sensitive];
  if (sensitive !== undefined && sensitive !== null) {
    for (const name of sensitive) never.add(String(name).toLowerCase());
  }
  const pairs: any[] = [];
  if (Array.isArray(headers)) {
    for (let i = 0; i < Number(headers.length); i += 2) pairs.push([headers[i], headers[i + 1]]);
  } else {
    for (const key of Object.keys(headers)) pairs.push([key, headers[key]]);
  }
  for (const pair of pairs) {
    let value: any = pair[1];
    if (value === undefined || pair[0] === "") continue;
    const key: string = String(pair[0]).toLowerCase();
    const single: boolean = __h2SingleValue.has(key);
    if (Array.isArray(value)) {
      if (Number(value.length) === 0) continue;
      if (Number(value.length) === 1) value = value[0];
      else if (single) throw __h2SingleError(key);
    }
    if (single) {
      if (singles.has(key)) throw __h2SingleError(key);
      singles.add(key);
    }
    const flag: boolean = never.has(key);
    if (key.charAt(0) === ":") {
      const known = __h2SingleValue.has(key);
      if (!known || pseudo === "none" || (pseudo === "response" && key !== ":status")) throw __h2PseudoError(key);
      front.push(key, __h2Octets(value), flag);
      continue;
    }
    if (!__httpCheckIsToken(key)) {
      throw new __H2TypeError("ERR_INVALID_HTTP_TOKEN", 'Header name must be a valid HTTP token ["' + key + '"]');
    }
    if (__h2ConnectionOnly.has(key) || (key === "te" && value !== "trailers")) {
      throw new __H2TypeError("ERR_HTTP2_INVALID_CONNECTION_HEADERS", 'HTTP/1 Connection specific headers are forbidden: "' + key + '"');
    }
    if (Array.isArray(value)) {
      for (const one of value) rest.push(key, __h2Octets(one), flag);
    } else {
      rest.push(key, __h2Octets(value), flag);
    }
  }
  return front.concat(rest);
}

// Node's `toHeaderObject`.
function __h2ToObject(fields: any[]): any {
  const out: any = Object.create(null);
  const sensitive: any[] = [];
  // Not read back from `out`: "constructor" is a legal header name.
  const names: any = new Set();
  for (let i = 0; i < Number(fields.length); i += 3) {
    const name: string = String(fields[i]);
    const value: any = name === ":status" ? Number(fields[i + 1]) : fields[i + 1];
    if (fields[i + 2] === true) sensitive.push(name);
    const existing: any = names.has(name) ? out[name] : undefined;
    names.add(name);
    if (existing === undefined) out[name] = name === "set-cookie" ? [value] : value;
    else if (__h2SingleValue.has(name)) continue;
    else if (name === "cookie") out[name] = String(existing) + "; " + String(value);
    else if (name === "set-cookie") existing.push(value);
    else out[name] = String(existing) + ", " + String(value);
  }
  out[__h2Sensitive] = sensitive;
  return out;
}

function __h2RawHeaders(fields: any[]): any[] {
  const out: any[] = [];
  for (let i = 0; i < Number(fields.length); i += 3) out.push(fields[i], fields[i + 1]);
  return out;
}

function __h2Authority(headers: any): any {
  return headers[":authority"] !== undefined ? headers[":authority"] : headers.host;
}

function __h2Copy(source: any): any {
  const out: any = Object.create(null);
  if (source === undefined || source === null) return out;
  for (const key of Object.keys(source)) out[key] = source[key];
  if (source[__h2Sensitive] !== undefined) out[__h2Sensitive] = source[__h2Sensitive];
  return out;
}

// ---------------------------------------------------------------------------
// Timeouts, shared by sessions and streams
// ---------------------------------------------------------------------------

function __h2SetTimeout(self: any, msecs: any, callback: any): any {
  const s: any = self._h2;
  if (self.destroyed === true && msecs !== 0) return self;
  __h2CheckNumber(msecs, "msecs");
  if (!(msecs >= 0 && msecs < Infinity)) throw new ERR_OUT_OF_RANGE("msecs", "a non-negative finite number", msecs);
  if (callback !== undefined) __h2CheckCallback(callback, "callback");
  if (s.timer !== null) clearTimeout(s.timer);
  s.timer = null;
  s.timeout = msecs;
  if (msecs === 0) {
    if (callback !== undefined) self.removeListener("timeout", callback);
    return self;
  }
  __h2Arm(self);
  if (callback !== undefined) self.once("timeout", callback);
  return self;
}

function __h2Arm(self: any): void {
  const s: any = self._h2;
  const timer: any = setTimeout(function (): void {
    s.timer = null;
    if (self.destroyed !== true) self.emit("timeout");
  }, Number(s.timeout));
  timer.unref();
  s.timer = timer;
}

// Activity on a stream counts for its session too.
function __h2Touch(self: any): void {
  if (self === undefined || self === null || self.destroyed === true) return;
  const s: any = self._h2;
  if (s.timer !== null) {
    clearTimeout(s.timer);
    __h2Arm(self);
  }
  if (s.session !== undefined) __h2Touch(s.session);
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

class Http2Session extends EventEmitter {
  _h2: any = null;

  constructor(type: any, options: any, socket: any) {
    super();
    __h2SessionInit(this, Number(type), options, socket);
  }

  get encrypted(): any { return this._h2.encrypted; }
  get alpnProtocol(): any { return this._h2.alpn; }
  get originSet(): any {
    if (this._h2.encrypted !== true || this._h2.destroyed === true) return undefined;
    return Array.from(__h2OriginSet(this));
  }
  get connecting(): any { return this._h2.ready !== true; }
  get closed(): any { return this._h2.closed; }
  get destroyed(): any { return this._h2.destroyed; }
  get type(): any { return this._h2.type; }
  get goawayCode(): any { return this._h2.goawayCode === null ? 0 : this._h2.goawayCode; }
  get goawayLastStreamID(): any { return this._h2.goawayLast; }
  get pendingSettingsAck(): any { return Number(this._h2.pendingAck) > 0; }
  get socket(): any { return __h2SessionSocket(this); }
  get state(): any { return __h2SessionState(this); }
  get localSettings(): any { return __h2SettingsView(this, "local"); }
  get remoteSettings(): any { return __h2SettingsView(this, "remote"); }

  setNextStreamID(id: any): void {
    if (this._h2.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_SESSION");
    __h2CheckNumber(id, "id");
    if (id <= 0 || id > 4294967295) throw new ERR_OUT_OF_RANGE("id", "> 0 and <= 4294967295", id);
    this._h2.handle.nextId = id;
  }

  setLocalWindowSize(size: any): void {
    if (this._h2.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_SESSION");
    __h2CheckInteger(size, "windowSize", 0, 2147483647);
    __h2SetLocalWindow(this._h2.handle, Number(size));
  }

  ping(payload?: any, callback?: any): any { return __h2Ping(this, payload, callback); }
  settings(settings?: any, callback?: any): void { __h2Settings(this, settings, callback); }
  goaway(code?: any, lastStreamID?: any, opaqueData?: any): void { __h2Goaway(this, code, lastStreamID, opaqueData); }
  destroy(error?: any, code?: any): void { __h2SessionDestroy(this, error, code); }
  close(callback?: any): void { __h2SessionClose(this, callback); }
  setTimeout(msecs?: any, callback?: any): any {
    return __h2SetTimeout(this, msecs, callback);
  }
  // The transport may be any Duplex, which has neither.
  ref(): void {
    const socket: any = this._h2.socket;
    if (socket !== undefined && __h2IsFn(socket.ref)) socket.ref();
  }
  unref(): void {
    const socket: any = this._h2.socket;
    if (socket !== undefined && __h2IsFn(socket.unref)) socket.unref();
  }
}

(Http2Session.prototype as any)[captureRejectionSymbol] = function (this: any, err: any, event: any, ...args: any[]): void {
  if (event === "stream") args[0].destroy(err);
  else this.destroy(err);
};

// `type` is nghttp2's: 0 server, 1 client.
function __h2SessionInit(self: any, type: number, options: any, socket: any): void {
  if (socket.__h2Bound !== undefined && socket.__h2Bound !== null) throw __h2Err("ERR_HTTP2_SOCKET_BOUND");
  socket.__h2Bound = self;
  const s: any = {
    type: type,
    options: options,
    socket: socket,
    proxy: null,
    handle: undefined,
    ready: false,
    closed: false,
    destroyed: false,
    destroyCode: 0,
    goawayCode: null,
    goawayLast: 0,
    pendingAck: 0,
    streams: new Map(),
    pending: new Set(),
    waiting: [],
    // Requests made before the session connected, or null.
    early: null,
    encrypted: undefined,
    alpn: undefined,
    origins: undefined,
    timer: null,
    timeout: 0,
    server: undefined,
    authority: "",
    protocol: "",
    out: [],
    flushing: false,
    rejected: 0,
    views: {},
    started: performance.now(),
    bytesWritten: 0,
    bytesRead: 0,
  };
  self._h2 = s;
  Object.defineProperty(self, __h2kSocket, {
    configurable: true,
    get(): any {
      return s.socket;
    },
  });
  socket.on("error", function (error: any): void {
    // After a GOAWAY the peer may drop the connection under a last write.
    const dropped: boolean = error.code === "ECONNRESET" || error.code === "EPIPE" || error.code === "ECONNABORTED";
    if (dropped && s.goawayCode !== null) self.destroy();
    else self.destroy(error);
  });
  socket.on("close", function (): void {
    __h2SocketClosed(self);
  });
  if (__h2IsFn(socket.setNoDelay)) socket.setNoDelay();
  const setup = function (): void {
    __h2SetupHandle(self);
  };
  if (socket.connecting === true || socket.secureConnecting === true) {
    socket.once(socket.encrypted === true ? "secureConnect" : "connect", setup);
  } else {
    setup();
  }
}

function __h2SetupHandle(self: any): void {
  const s: any = self._h2;
  const socket: any = s.socket;
  const emitConnect = function (): void {
    self.emit("connect", self, socket);
  };
  if (s.destroyed === true) {
    process.nextTick(emitConnect);
    return;
  }
  s.ready = true;
  s.encrypted = socket.encrypted === true;
  s.alpn = s.encrypted === true ? socket.alpnProtocol : "h2c";
  const h: any = __h2NewHandle(Number(s.type) === 0, __h2Hooks(self), s.options);
  s.handle = h;
  if (Number(s.type) === 1) __h2Write(self, __H2_PREFACE);
  socket.on("data", function (chunk: any): void {
    if (s.destroyed === true) return;
    s.bytesRead = Number(s.bytesRead) + Number(chunk.length);
    __h2Receive(h, __httpLatin1(chunk));
  });
  self.settings(typeof s.options.settings === "object" ? s.options.settings : {});
  if (Number(s.type) === 0 && Array.isArray(s.options.origins)) __h2SendOrigins(self, s.options.origins);
  process.nextTick(emitConnect);
}

// Frames written in one turn leave in one socket write.
function __h2Write(self: any, text: string): void {
  const s: any = self._h2;
  s.out.push(text);
  if (s.flushing === true) return;
  s.flushing = true;
  process.nextTick(function (): void {
    __h2Flush(self, undefined);
  });
}

function __h2Flush(self: any, done: any): void {
  const s: any = self._h2;
  s.flushing = false;
  const text: string = s.out.join("");
  s.out = [];
  s.bytesWritten = Number(s.bytesWritten) + Number(text.length);
  const socket: any = s.socket;
  if (Number(text.length) === 0 || socket === undefined || socket.destroyed === true || socket.writable !== true) {
    if (done !== undefined) done();
    return;
  }
  if (done === undefined) socket.write(__httpFromLatin1(text));
  else socket.write(__httpFromLatin1(text), done);
}

// What ./protocol.ts reports.
function __h2Hooks(self: any): any {
  const s: any = self._h2;
  return {
    write(text: string): void {
      __h2Write(self, text);
    },
    discard(): void {
      s.out = s.out[0] === __H2_PREFACE ? [__H2_PREFACE] : [];
    },
    headers(id: any, category: any, flags: any, fields: any): void {
      __h2OnHeaders(self, Number(id), Number(category), Number(flags), fields);
    },
    data(id: any, text: any): void {
      const stream: any = s.streams.get(id);
      if (stream === undefined || stream.destroyed === true) return;
      __h2Touch(stream);
      const record: any = stream._h2.record;
      // While the stream reads, its window is returned as bytes arrive; until
      // the first read, and after a push that filled it, they stay owed.
      const full: boolean = stream.push(__httpFromLatin1(text)) !== true;
      if (record.reading === true) __h2Consume(s.handle, record);
      if (full) record.reading = false;
    },
    end(id: any): void {
      const stream: any = s.streams.get(id);
      if (stream !== undefined) __h2PushEnd(stream);
    },
    streamClose(id: any, code: any): void {
      const stream: any = s.streams.get(id);
      if (stream !== undefined) __h2OnStreamClose(stream, Number(code));
    },
    wantTrailers(id: any): void {
      const stream: any = s.streams.get(id);
      if (stream === undefined) return;
      process.nextTick(function (): void {
        stream._h2.trailersReady = true;
        if (stream.destroyed === true || stream.closed === true) return;
        if (stream.emit("wantTrailers") !== true) stream.sendTrailers({});
      });
    },
    settings(): void {
      if (s.destroyed === true) return;
      __h2Touch(self);
      s.views.remote = undefined;
      self.emit("remoteSettings", self.remoteSettings);
      __h2NextWaiting(self);
    },
    goaway(code: any, last: any, opaque: any): void {
      if (s.destroyed === true) return;
      s.goawayCode = code;
      s.goawayLast = last;
      self.emit("goaway", code, last, Number(opaque.length) === 0 ? undefined : __httpFromLatin1(opaque));
      if (code === 0) self.close();
      else self.destroy(__h2SessionError(Number(code)), 0);
    },
    ping(payload: any): void {
      if (s.destroyed === true) return;
      __h2Touch(self);
      self.emit("ping", __httpFromLatin1(payload));
    },
    altsvc(id: any, origin: any, value: any): void {
      if (s.destroyed === true) return;
      __h2Touch(self);
      self.emit("altsvc", value, origin, id);
    },
    origin(list: any): void {
      if (s.destroyed === true || s.encrypted !== true) return;
      __h2Touch(self);
      const set: any = __h2OriginSet(self);
      for (const one of list) set.add(one);
      self.emit("origin", list);
    },
    // A peer that keeps opening streams that are refused is cut off.
    rejected(): void {
      s.rejected = Number(s.rejected) + 1;
      const limit = s.options.maxSessionRejectedStreams === undefined ? 100 : Number(s.options.maxSessionRejectedStreams);
      if (Number(s.rejected) > limit) self.destroy(__h2Nghttp(-505), 11);
    },
    frameError(id: any, type: any, code: any): void {
      process.nextTick(function (): void {
        if (s.destroyed === true) return;
        const stream: any = s.streams.get(id);
        const emitter: any = stream === undefined ? self : stream;
        __h2Touch(emitter);
        emitter.emit("frameError", type, code, id);
        setImmediate(function (): void {
          if (stream !== undefined) stream.close(code);
          self.close();
        });
      });
    },
    error(errno: any, tooMany: any): void {
      if (s.destroyed === true) return;
      self.destroy(tooMany === true ? __h2TooManyInvalid(Number(errno)) : __h2Nghttp(Number(errno)));
    },
  };
}

function __h2SessionError(code: number): any {
  return new __H2Error("ERR_HTTP2_SESSION_ERROR", "Session closed with error code " + String(code));
}

function __h2SettingsView(self: any, side: string): any {
  const s: any = self._h2;
  if (s.views[side] !== undefined) return s.views[side];
  if (s.destroyed === true || s.ready !== true) return {};
  const from: any = s.handle[side];
  const out: any = Object.create(null);
  for (const key of Object.keys(from)) out[key] = from[key];
  if (out.customSettings === undefined) out.customSettings = {};
  s.views[side] = out;
  return out;
}

function __h2SessionState(self: any): any {
  const s: any = self._h2;
  if (s.ready !== true || s.destroyed === true) return {};
  const h: any = s.handle;
  return {
    effectiveLocalWindowSize: h.localWindow,
    effectiveRecvDataLength: h.unacked,
    nextStreamID: h.nextId,
    localWindowSize: h.recvWindow,
    lastProcStreamID: h.lastPeerId,
    remoteWindowSize: h.sendWindow,
    outboundQueueSize: Number(s.out.length),
    deflateDynamicTableSize: h.enc.size,
    inflateDynamicTableSize: h.dec.size,
  };
}

function __h2OriginSet(self: any): any {
  const s: any = self._h2;
  if (s.origins !== undefined) return s.origins;
  s.origins = new Set();
  const socket: any = s.socket;
  let name: any = socket.servername;
  if (name === undefined || name === null || name === false) {
    const host: any = socket.remoteAddress;
    name = __netIsIP(String(host)) === 6 ? "[" + String(host) + "]" : host;
  }
  let origin = "https://" + String(name);
  if (socket.remotePort !== undefined && Number(socket.remotePort) !== 443) origin += ":" + String(socket.remotePort);
  s.origins.add(origin);
  return s.origins;
}

// A method read off an object and called later with it. Not `bind`, which this
// engine does not answer for a class method read through `any`.
function __h2Bind(target: any, prop: any): any {
  return function (...args: any[]): any {
    const fn: any = target[prop];
    return fn.apply(target, args);
  };
}

function __h2Member(target: any, prop: any): any {
  const value: any = target[prop];
  return __h2IsFn(value) ? __h2Bind(target, prop) : value;
}

// `session.socket`: the socket, minus everything that would break the framing.
function __h2SessionSocket(self: any): any {
  const s: any = self._h2;
  if (s.proxy !== null) return s.proxy;
  const own: any = __h2SetOf("setTimeout ref unref");
  const barred: any = __h2SetOf("destroy emit end pause read resume write setEncoding setKeepAlive setNoDelay");
  const target = (): any => {
    if (s.socket === undefined) throw __h2Err("ERR_HTTP2_SOCKET_UNBOUND");
    return s.socket;
  };
  s.proxy = new Proxy(self, {
    get(_: any, prop: any): any {
      if (own.has(prop)) return __h2Bind(self, prop);
      if (barred.has(prop)) throw __h2Err("ERR_HTTP2_NO_SOCKET_MANIPULATION");
      return __h2Member(target(), prop);
    },
    getPrototypeOf(_: any): any {
      return Object.getPrototypeOf(target());
    },
    set(_: any, prop: any, value: any): any {
      if (own.has(prop)) {
        self[prop] = value;
        return true;
      }
      if (barred.has(prop)) throw __h2Err("ERR_HTTP2_NO_SOCKET_MANIPULATION");
      const socket: any = target();
      socket[prop] = value;
      return true;
    },
  });
  return s.proxy;
}

function __h2ViewBytes(view: any): string {
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("latin1");
}

function __h2Ping(self: any, first: any, second: any): any {
  const s: any = self._h2;
  if (s.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_SESSION");
  let payload: any = first;
  let callback: any = second;
  if (__h2IsFn(payload)) {
    callback = payload;
    payload = undefined;
  }
  if (payload) {
    __h2CheckBuffer(payload, "payload");
    if (Number(payload.byteLength) !== 8) throw new __H2RangeError("ERR_HTTP2_PING_LENGTH", "HTTP2 ping payload must be 8 bytes");
  }
  __h2CheckCallback(callback, "callback");
  const done = function (ack: any, duration: any, bytes: any): void {
    if (ack === true) callback(null, duration, __httpFromLatin1(bytes));
    else callback(__h2Err("ERR_HTTP2_PING_CANCEL"));
  };
  const cancel = function (): void {
    done(false, 0, "");
  };
  if (s.ready !== true || s.closed === true) {
    process.nextTick(cancel);
    return undefined;
  }
  const now = Math.floor(performance.now() * 1000);
  const bytes: string = payload ? __h2ViewBytes(payload) : __h2U32(Math.floor(now / 4294967296)) + __h2U32(now % 4294967296);
  if (__h2SendPing(s.handle, bytes, done)) return true;
  process.nextTick(cancel);
  return false;
}

function __h2Settings(self: any, settings: any, callback: any): void {
  const s: any = self._h2;
  if (s.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_SESSION");
  __h2AssertObject(settings, "settings");
  __h2CheckSettings(settings);
  if (callback) __h2CheckCallback(callback, "callback");
  s.pendingAck = Number(s.pendingAck) + 1;
  const copy: any = { ...settings };
  const submit = function (): void {
    if (s.destroyed === true) return;
    const accepted: boolean = __h2SendSettings(s.handle, copy, function (ack: any, duration: any): void {
      s.pendingAck = Number(s.pendingAck) - 1;
      if (ack !== true) {
        if (callback) callback(__h2Err("ERR_HTTP2_SETTINGS_CANCEL"));
        return;
      }
      s.views.local = undefined;
      if (callback) callback(null, self.localSettings, duration);
      self.emit("localSettings", self.localSettings);
    });
    if (!accepted) self.destroy(__h2Err("ERR_HTTP2_MAX_PENDING_SETTINGS_ACK"));
  };
  if (s.ready !== true) self.once("connect", submit);
  else submit();
}

function __h2Goaway(self: any, code: any, last: any, opaque: any): void {
  const s: any = self._h2;
  if (s.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_SESSION");
  if (opaque !== undefined) __h2CheckBuffer(opaque, "opaqueData");
  const errorCode: any = code === undefined ? 0 : code;
  const lastId: any = last === undefined ? 0 : last;
  __h2CheckNumber(errorCode, "code");
  __h2CheckNumber(lastId, "lastStreamID");
  const bytes: string = opaque === undefined ? "" : __h2ViewBytes(opaque);
  const submit = function (): void {
    if (s.destroyed !== true) __h2SendGoaway(s.handle, Number(errorCode), Number(lastId), bytes);
  };
  if (s.ready !== true) self.once("connect", submit);
  else submit();
}

function __h2SessionClose(self: any, callback: any): void {
  const s: any = self._h2;
  if (s.closed === true || s.destroyed === true) return;
  s.closed = true;
  if (__h2IsFn(callback)) self.once("close", callback);
  self.goaway();
  __h2SessionMaybeDestroy(self);
}

function __h2SessionMaybeDestroy(self: any): void {
  const s: any = self._h2;
  if (s.destroyed === true || s.closed !== true) return;
  if (Number(s.streams.size) > 0 || Number(s.pending.size) > 0) return;
  self.destroy();
}

function __h2SessionDestroy(self: any, first: any, second: any): void {
  if (self._h2.destroyed === true) return;
  let error: any = first === undefined ? 0 : first;
  let code: any = second;
  if (typeof error === "number") {
    code = error;
    error = code !== 0 ? __h2SessionError(Number(code)) : undefined;
  }
  if (code === undefined && error !== undefined && error !== null) code = 2;
  __h2CloseSession(self, code === undefined ? 0 : Number(code), error);
}

function __h2CloseSession(self: any, code: number, error: any): void {
  const s: any = self._h2;
  if (s.destroyed === true) return;
  s.destroyed = true;
  s.destroyCode = code;
  if (s.timer !== null) clearTimeout(s.timer);
  s.timer = null;
  self.removeAllListeners("timeout");
  const open: any[] = Array.from(s.streams.values());
  const pending: any[] = Array.from(s.pending);
  if (Number(pending.length) > 0) {
    let text = "The pending stream has been canceled";
    if (error && typeof error.message === "string") text += " (caused by: " + String(error.message) + ")";
    const cancel: any = new __H2Error("ERR_HTTP2_STREAM_CANCEL", text);
    if (error) cancel.cause = error;
    for (const stream of pending) stream.destroy(cancel);
  }
  for (const stream of open) stream.destroy(error);
  const h: any = s.handle;
  const finish = function (): void {
    __h2FinishClose(self, error);
  };
  if (h === undefined) {
    finish();
    return;
  }
  // What is in flight will never be answered.
  const pings: any[] = h.pings;
  const sent: any[] = h.settingsQueue;
  h.pings = [];
  h.settingsQueue = [];
  for (const ping of pings) ping.done(false, 0, "");
  for (const one of sent) one.done(false, 0);
  __h2SendGoaway(h, code, 0, "");
  h.dead = true;
  __h2Flush(self, finish);
  if (!__perfBuiltinWanted(__PERF_TYPE_HTTP2)) return;
  const count = Number(h.streamCount);
  __perfBuiltinPublish(__PERF_TYPE_HTTP2, "Http2Session", s.started, {
    bytesRead: s.bytesRead,
    bytesWritten: s.bytesWritten,
    framesReceived: h.framesReceived,
    framesSent: h.framesSent,
    maxConcurrentStreams: h.maxOpen,
    pingRTT: h.pingRtt,
    streamAverageDuration: count === 0 ? 0 : Number(h.streamTime) / count,
    streamCount: count,
    type: Number(s.type) === 0 ? "server" : "client",
  });
}

function __h2FinishClose(self: any, error: any): void {
  const s: any = self._h2;
  const socket: any = s.socket;
  if (socket !== undefined) socket.__h2Bound = undefined;
  s.socket = undefined;
  if (s.server !== undefined) s.server._h2Sessions.delete(self);
  const emitClose = function (): void {
    if (error) self.emit("error", error);
    self.emit("close");
  };
  if (socket === undefined || socket.destroyed === true) {
    process.nextTick(emitClose);
    return;
  }
  socket.on("close", emitClose);
  if (s.closed === true) socket.resume();
  socket.end(function (): void {
    if (s.closed === true) return;
    setImmediate(function (): void {
      socket.destroy(error);
    });
  });
}

function __h2SocketClosed(self: any): void {
  const s: any = self._h2;
  if (s.socket === undefined || s.destroyed === true) return;
  const error: any = s.ready === true ? undefined : new ERR_SOCKET_CLOSED();
  for (const stream of Array.from(s.streams.values()) as any[]) stream.close(8);
  for (const stream of Array.from(s.pending) as any[]) stream.close(8);
  self.close();
  __h2CloseSession(self, 0, error);
}

// Node's `onSessionHeaders`.
function __h2OnHeaders(self: any, id: number, category: number, flags: number, fields: any[]): void {
  const s: any = self._h2;
  if (s.destroyed === true) return;
  __h2Touch(self);
  const record: any = s.handle.streams.get(id);
  const end = (flags & 1) !== 0;
  const headers: any = __h2ToObject(fields);
  const raw: any[] = __h2RawHeaders(fields);
  let stream: any = s.streams.get(id);
  if (stream === undefined) {
    if (s.closed === true) {
      __h2SendReset(s.handle, record, 7);
      return;
    }
    const side: string = Number(s.type) === 0 ? "http2.server.stream." : "http2.client.stream.";
    stream = Number(s.type) === 0 ? new ServerHttp2Stream(self, record, headers) : new ClientHttp2Stream(self, record);
    __dcBuiltinPublish(side + "created", { stream: stream, headers: headers });
    __dcBuiltinPublish(side + "start", { stream: stream, headers: headers });
    if (Number(s.type) === 1) stream.end();
    else if (headers[":method"] === "HEAD") {
      // No body may follow the headers.
      stream.end();
      stream._h2.head = true;
    }
    if (end) stream._h2.endAfterHeaders = true;
    process.nextTick(function (): void {
      self.emit("stream", stream, headers, flags, raw);
    });
    return;
  }
  const status: any = headers[":status"];
  let event = "response";
  if (category === 1) event = !end && status >= 100 && status < 200 ? "headers" : "response";
  else if (category === 2) event = "push";
  else if (status === undefined || status < 200) event = end ? "trailers" : "headers";
  if (status === 421 && s.encrypted === true) __h2OriginSet(self).delete(stream._h2.origin);
  process.nextTick(function (): void {
    stream.emit(event, headers, flags, raw);
  });
  if (event === "response" || event === "push") {
    __dcBuiltinPublish("http2.client.stream.finish", { stream: stream, headers: headers, flags: flags });
  }
}

class ServerHttp2Session extends Http2Session {
  constructor(options: any, socket: any, server: any) {
    super(0, options, socket);
    const self: any = this;
    self._h2.server = server;
    if (server !== undefined) server._h2Sessions.add(self);
  }

  get server(): any { return this._h2.server; }
  altsvc(alt?: any, originOrStream?: any): void { __h2Altsvc(this, alt, originOrStream); }
  origin(...origins: any[]): void { __h2SendOrigins(this, origins); }
}

function __h2UrlOrigin(text: string): string {
  return String(new URL(text).origin);
}

function __h2Altsvc(self: any, alt: any, where: any): void {
  if (self.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_SESSION");
  const invalid = (): any => new __H2TypeError("ERR_HTTP2_ALTSVC_INVALID_ORIGIN", "HTTP/2 ALTSVC frames require a valid origin");
  let id = 0;
  let origin: any = undefined;
  if (typeof where === "string") {
    origin = __h2UrlOrigin(where);
    if (origin === "null") throw invalid();
  } else if (typeof where === "number") {
    if (!Number.isInteger(where) || where <= 0 || where > 4294967295) {
      throw new ERR_OUT_OF_RANGE("originOrStream", "> 0 && < 4294967296", where);
    }
    id = where;
  } else if (where !== undefined) {
    if (where !== null && typeof where === "object") origin = where.origin;
    if (typeof origin !== "string") throw new ERR_INVALID_ARG_TYPE("originOrStream", ["string", "number", "URL", "object"], where);
    if (origin === "null" || Number(origin.length) === 0) throw invalid();
  }
  if (typeof alt !== "string") throw new ERR_INVALID_ARG_TYPE("alt", "string", alt);
  for (let i = 0; i < Number(alt.length); i++) {
    const c = Number(alt.charCodeAt(i));
    if (!(c === 9 || (c >= 32 && c !== 127 && c <= 255))) throw new __H2TypeError("ERR_INVALID_CHAR", "Invalid character in alt");
  }
  const name: string = origin === undefined ? "" : String(origin);
  if (Number(alt.length) + Number(name.length) > 16382) {
    throw new __H2TypeError("ERR_HTTP2_ALTSVC_LENGTH", "HTTP/2 ALTSVC frames are limited to 16382 bytes");
  }
  __h2Frame(self._h2.handle, 10, 0, id, __h2U16(Number(name.length)) + name + String(alt));
}

function __h2SendOrigins(self: any, origins: any[]): void {
  if (self.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_SESSION");
  if (Number(origins.length) === 0) return;
  let payload = "";
  let length = 0;
  for (const one of origins) {
    let origin: any = one;
    if (typeof origin === "string") origin = __h2UrlOrigin(origin);
    else if (origin !== undefined && origin !== null && typeof origin === "object") origin = origin.origin;
    if (typeof origin !== "string") throw new ERR_INVALID_ARG_TYPE("origin", "string", origin);
    if (origin === "null") throw new __H2TypeError("ERR_HTTP2_INVALID_ORIGIN", "HTTP/2 ORIGIN frames require a valid origin");
    payload += __h2U16(Number(origin.length)) + origin;
    length += Number(origin.length);
  }
  if (length > 16382) throw new __H2TypeError("ERR_HTTP2_ORIGIN_LENGTH", "HTTP/2 ORIGIN frames are limited to 16382 bytes");
  __h2Frame(self._h2.handle, 12, 0, 0, payload);
}

class ClientHttp2Session extends Http2Session {
  constructor(options: any, socket: any) {
    super(1, options, socket);
  }

  request(headers?: any, options?: any): any { return __h2Request(this, headers, options); }
}

// The request's headers with Node's defaults filled in.
function __h2RequestHeaders(session: any, given: any): any {
  const s: any = session._h2;
  const isArray = Array.isArray(given);
  let lookup: any = given;
  if (isArray) {
    lookup = Object.create(null);
    for (let i = 0; i < Number(given.length); i += 2) lookup[String(given[i]).toLowerCase()] = given[i + 1];
  }
  const missing: any[] = [];
  const method: any = lookup[":method"] === undefined ? "GET" : lookup[":method"];
  if (lookup[":method"] === undefined) missing.push(":method", method);
  let scheme: any = lookup[":scheme"];
  let authority: any = __h2Authority(lookup);
  if (method !== "CONNECT" || lookup[":protocol"] !== undefined) {
    if (authority === undefined) {
      authority = s.authority;
      missing.push(":authority", authority);
    }
    if (scheme === undefined) {
      scheme = String(s.protocol).slice(0, -1);
      missing.push(":scheme", scheme);
    }
    if (lookup[":path"] === undefined) missing.push(":path", "/");
  } else {
    if (lookup[":authority"] === undefined) throw __h2Err("ERR_HTTP2_CONNECT_AUTHORITY");
    if (scheme !== undefined) throw __h2Err("ERR_HTTP2_CONNECT_SCHEME");
    if (lookup[":path"] !== undefined) throw __h2Err("ERR_HTTP2_CONNECT_PATH");
  }
  let headers: any = null;
  if (isArray) {
    headers = missing.concat(given);
    if (given[__h2Sensitive] !== undefined) headers[__h2Sensitive] = given[__h2Sensitive];
  } else {
    headers = __h2Copy(given);
    for (let i = 0; i < Number(missing.length); i += 2) headers[missing[i]] = missing[i + 1];
  }
  return {
    headers: headers,
    fields: __h2BuildHeaders(headers, "any"),
    method: method,
    origin: String(scheme) + "://" + String(authority),
  };
}

function __h2RequestOptions(opts: any, method: any): any {
  __h2AssertObject(opts, "options");
  const options: any = { ...opts };
  if (options.weight !== undefined && __h2Warned.weight !== true) {
    __h2Warned.weight = true;
    process.emitWarning("Priority signaling has been deprecated as of RFC 9113.", "DeprecationWarning", "DEP0194");
  }
  for (const name of ["exclusive", "silent"]) {
    if (options[name] !== undefined && typeof options[name] !== "boolean") {
      throw new ERR_INVALID_ARG_TYPE("options." + name, "boolean", options[name]);
    }
  }
  if (options.parent !== undefined) __h2CheckNumber(options.parent, "options.parent");
  if (options.endStream === undefined) {
    options.endStream = method === "GET" || method === "HEAD" || method === "DELETE";
  } else if (typeof options.endStream !== "boolean") {
    throw new ERR_INVALID_ARG_TYPE("options.endStream", "boolean", options.endStream);
  }
  return options;
}

function __h2Request(self: any, given: any, opts: any): any {
  const s: any = self._h2;
  if (s.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_SESSION");
  if (s.closed === true) throw __h2Err("ERR_HTTP2_GOAWAY_SESSION");
  __h2Touch(self);
  if (given !== undefined && (given === null || typeof given !== "object")) {
    throw new ERR_INVALID_ARG_TYPE("headers", ["Object", "Array"], given);
  }
  const prepared: any = __h2RequestHeaders(self, given === undefined ? {} : given);
  const options: any = __h2RequestOptions(opts, prepared.method);
  const stream: any = new ClientHttp2Stream(self, undefined);
  const st: any = stream._h2;
  st.sentHeaders = prepared.headers;
  st.origin = prepared.origin;
  if (options.endStream === true) stream.end();
  if (options.waitForTrailers) st.hasTrailers = true;
  const signal: any = options.signal;
  if (signal) {
    if (typeof signal !== "object" || typeof signal.aborted !== "boolean") {
      throw new ERR_INVALID_ARG_TYPE("options.signal", "AbortSignal", signal);
    }
    const abort = function (): void {
      stream.destroy(new AbortError(undefined, { cause: signal.reason }));
    };
    if (signal.aborted === true) abort();
    else {
      signal.addEventListener("abort", abort, { once: true });
      stream.once("close", function (): void {
        signal.removeEventListener("abort", abort);
      });
    }
  }
  const submit = function (): void {
    __h2SubmitRequest(self, stream, prepared, options, submit);
  };
  // One listener for all of them: any number of requests may precede 'connect'.
  if (s.ready === true) submit();
  else if (s.early !== null) s.early.push(submit);
  else {
    s.early = [submit];
    self.once("connect", function (): void {
      const early: any[] = s.early;
      s.early = null;
      for (const one of early) one();
    });
  }
  __dcBuiltinPublish("http2.client.stream.created", { stream: stream, headers: st.sentHeaders });
  return stream;
}

function __h2SubmitRequest(self: any, stream: any, prepared: any, options: any, retry: any): void {
  const s: any = self._h2;
  const st: any = stream._h2;
  if (stream.destroyed === true || s.destroyed === true) return;
  if (s.closed === true) {
    stream.destroy(__h2Err("ERR_HTTP2_GOAWAY_SESSION"));
    return;
  }
  const h: any = s.handle;
  const id = Number(h.nextId);
  if (id > 2147483647) {
    stream.destroy(__h2Err("ERR_HTTP2_OUT_OF_STREAMS"));
    return;
  }
  if (Number(options.parent) === id) {
    stream.destroy(__h2Err("ERR_HTTP2_STREAM_SELF_DEPENDENCY"));
    return;
  }
  // Over the peer's limit the request waits for a slot, as in nghttp2.
  if (Number(h.streams.size) >= Number(h.remote.maxConcurrentStreams)) {
    s.waiting.push(retry);
    return;
  }
  h.nextId = id + 2;
  const record: any = __h2NewStream(h, id);
  record.head = prepared.method === "HEAD";
  record.trailers = st.hasTrailers === true && options.endStream !== true;
  __h2StreamReady(stream, record, function (): void {
    __h2SendHeaders(h, record, prepared.fields, options.endStream === true);
  });
  __dcBuiltinPublish("http2.client.stream.start", { stream: stream, headers: st.sentHeaders });
}

// A slot may have opened for a request that waits for one.
function __h2NextWaiting(session: any): void {
  if (session === undefined) return;
  const waiting: any[] = session._h2.waiting;
  if (Number(waiting.length) === 0) return;
  const next: any = waiting.shift();
  next();
}
