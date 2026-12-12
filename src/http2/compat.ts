// The compatibility API of node:http2: `(request, response)` over an
// `Http2Stream`, after Node.js 25's `lib/internal/http2/compat.js` (MIT,
// Copyright Node.js contributors). See ./http2.ts for the module's map.

function __h2CompatName(value: any): string {
  if (typeof value !== "string") throw new ERR_INVALID_ARG_TYPE("name", "string", value);
  return String(value).trim().toLowerCase();
}

function __h2CompatHeader(name: any, value: any): void {
  if (name === "" || typeof name !== "string" || name.includes(" ")) {
    throw new __H2TypeError("ERR_INVALID_HTTP_TOKEN", 'Header name must be a valid HTTP token ["' + String(name) + '"]');
  }
  if (name === ":status" || name === ":method" || name === ":path" || name === ":authority" || name === ":scheme") {
    throw new __H2TypeError("ERR_HTTP2_PSEUDOHEADER_NOT_ALLOWED", "Cannot set HTTP/2 pseudo-headers");
  }
  if (value === undefined || value === null) {
    throw new __H2TypeError("ERR_HTTP2_INVALID_HEADER_VALUE", 'Invalid value "' + String(value) + '" for header "' + name + '"');
  }
  if (name === "connection" && value !== "trailers" && __h2Warned.connection !== true) {
    __h2Warned.connection = true;
    process.emitWarning(
      "The provided connection header is not valid, the value will be dropped from the header and will never be in use.",
      "UnsupportedWarning",
    );
  }
}

function __h2StatusMessageWarn(): void {
  if (__h2Warned.statusMessage === true) return;
  __h2Warned.statusMessage = true;
  process.emitWarning("Status message is not supported by HTTP/2 (RFC7540 8.1.2.4)", "UnsupportedWarning");
}

// `req.socket` / `res.socket`: the session's socket, with the members that
// concern one exchange answered by the stream.
function __h2CompatSocket(stream: any): any {
  const st: any = stream._h2;
  if (st.proxy !== null) return st.proxy;
  const own: any = __h2SetOf("on once end emit destroy");
  const barred: any = __h2SetOf("write read pause resume");
  const target = (): any => (stream.session !== undefined ? stream.session._h2.socket : stream);
  st.proxy = new Proxy(stream, {
    has(_: any, prop: any): any {
      return prop in stream || prop in target();
    },
    get(_: any, prop: any): any {
      if (own.has(prop)) return stream[prop].bind(stream);
      if (prop === "writable" || prop === "destroyed") return stream[prop];
      if (prop === "readable") {
        if (stream.destroyed === true) return false;
        return st.request !== undefined ? st.request.readable : stream.readable;
      }
      if (prop === "setTimeout") {
        const owner: any = stream.session !== undefined ? stream.session : stream;
        return owner.setTimeout.bind(owner);
      }
      if (barred.has(prop)) throw __h2Err("ERR_HTTP2_NO_SOCKET_MANIPULATION");
      const ref: any = target();
      const value: any = ref[prop];
      return __h2IsFn(value) ? value.bind(ref) : value;
    },
    getPrototypeOf(_: any): any {
      return Object.getPrototypeOf(target());
    },
    set(_: any, prop: any, value: any): any {
      if (own.has(prop) || prop === "writable" || prop === "readable" || prop === "destroyed") {
        stream[prop] = value;
        return true;
      }
      if (prop === "setTimeout") {
        const owner: any = stream.session !== undefined ? stream.session : stream;
        owner.setTimeout = value;
        return true;
      }
      if (barred.has(prop)) throw __h2Err("ERR_HTTP2_NO_SOCKET_MANIPULATION");
      const ref: any = target();
      ref[prop] = value;
      return true;
    },
  });
  return st.proxy;
}

// ---------------------------------------------------------------------------
// Http2ServerRequest
// ---------------------------------------------------------------------------

class Http2ServerRequest extends Readable {
  _h2r: any = null;

  constructor(stream?: any, headers?: any, options?: any, rawHeaders?: any) {
    super({ autoDestroy: false, ...options });
    __h2RequestInit(this, stream, headers, rawHeaders);
  }

  get aborted(): any { return this._h2r.aborted; }
  get complete(): any {
    const r: any = this._h2r;
    return r.aborted === true || this.readableEnded === true || r.closed === true || r.stream.destroyed === true;
  }
  get stream(): any { return this._h2r.stream; }
  get headers(): any { return this._h2r.headers; }
  get rawHeaders(): any { return this._h2r.rawHeaders; }
  get trailers(): any { return this._h2r.trailers; }
  get rawTrailers(): any { return this._h2r.rawTrailers; }
  get httpVersionMajor(): any { return 2; }
  get httpVersionMinor(): any { return 0; }
  get httpVersion(): any { return "2.0"; }
  get socket(): any { return __h2CompatSocket(this._h2r.stream); }
  get connection(): any { return __h2CompatSocket(this._h2r.stream); }
  get method(): any { return this._h2r.headers[":method"]; }
  set method(value: any) {
    if (typeof value !== "string") throw new ERR_INVALID_ARG_TYPE("method", "string", value);
    if (value.trim() === "") throw new ERR_INVALID_ARG_VALUE("method", value, "is invalid");
    this._h2r.headers[":method"] = value;
  }
  get authority(): any { return __h2Authority(this._h2r.headers); }
  get scheme(): any { return this._h2r.headers[":scheme"]; }
  get url(): any { return this._h2r.headers[":path"]; }
  set url(value: any) { this._h2r.headers[":path"] = value; }

  setTimeout(msecs?: any, callback?: any): any {
    if (this._h2r.closed !== true) this._h2r.stream.setTimeout(msecs, callback);
    return this;
  }
}

function __h2RequestInit(self: any, stream: any, headers: any, rawHeaders: any): void {
  const r: any = {
    stream: stream,
    headers: headers,
    rawHeaders: rawHeaders,
    trailers: {},
    rawTrailers: [],
    aborted: false,
    closed: false,
    didRead: false,
    ended: false,
  };
  self._h2r = r;
  const st: any = stream._h2;
  st.proxy = null;
  st.request = self;
  const finish = function (): void {
    if (r.ended === true) return;
    r.ended = true;
    self.push(null);
  };
  __sSetOptFn(self, "read", function (): void {
    if (r.closed === true) return;
    if (r.didRead !== true) {
      r.didRead = true;
      stream.on("data", function (chunk: any): void {
        if (st.request === undefined || r.ended === true) return;
        if (self.push(chunk) !== true) stream.pause();
      });
      return;
    }
    process.nextTick(function (): void {
      stream.resume();
    });
  });
  stream.on("trailers", function (trailers: any, flags: any, raw: any): void {
    if (st.request === undefined) return;
    for (const key of Object.keys(trailers)) r.trailers[key] = trailers[key];
    for (const one of raw) r.rawTrailers.push(one);
  });
  stream.on("end", function (): void {
    if (st.request !== undefined) finish();
  });
  // The compat API reports an aborted exchange with 'aborted', not 'error'.
  stream.on("error", function (): void {});
  stream.on("aborted", function (): void {
    if (st.request === undefined || r.closed === true) return;
    r.aborted = true;
    self.emit("aborted");
  });
  stream.on("close", function (): void {
    if (st.request === undefined) return;
    r.closed = true;
    finish();
    if (r.didRead !== true && self._readableState.resumeScheduled !== true) self.resume();
    st.proxy = null;
    st.request = undefined;
    self.emit("close");
  });
  stream.on("timeout", function (): void {
    if (st.request !== undefined) self.emit("timeout");
  });
  self.on("pause", function (): void {
    stream.pause();
  });
  self.on("resume", function (): void {
    stream.resume();
  });
}

// ---------------------------------------------------------------------------
// Http2ServerResponse
// ---------------------------------------------------------------------------

class Http2ServerResponse extends Stream {
  _h2r: any = null;
  writable: any = true;
  req: any = undefined;

  constructor(stream?: any, options?: any) {
    super(options);
    __h2ResponseInit(this, stream);
  }

  get _header(): any { return this.headersSent; }
  get writableEnded(): any { return this._h2r.ending; }
  get finished(): any { return this._h2r.ending; }
  get socket(): any { return this._h2r.closed === true ? undefined : __h2CompatSocket(this._h2r.stream); }
  get connection(): any { return this.socket; }
  get stream(): any { return this._h2r.stream; }
  get headersSent(): any { return this._h2r.stream.headersSent; }
  get sendDate(): any { return this._h2r.sendDate; }
  set sendDate(value: any) { this._h2r.sendDate = Boolean(value); }
  get statusCode(): any { return this._h2r.statusCode; }
  set statusCode(value: any) {
    const code = Number(value) | 0;
    if (code >= 100 && code < 200) {
      throw new __H2RangeError("ERR_HTTP2_INFO_STATUS_NOT_ALLOWED", "Informational status codes cannot be used");
    }
    if (code < 100 || code > 599) throw new __H2RangeError("ERR_HTTP2_STATUS_INVALID", "Invalid status code: " + String(code));
    this._h2r.statusCode = code;
  }
  get statusMessage(): any {
    __h2StatusMessageWarn();
    return "";
  }
  set statusMessage(value: any) { __h2StatusMessageWarn(); }
  get writableCorked(): any { return this._h2r.stream.writableCorked; }
  get writableHighWaterMark(): any { return this._h2r.stream.writableHighWaterMark; }
  get writableFinished(): any { return this._h2r.stream.writableFinished; }
  get writableLength(): any { return this._h2r.stream.writableLength; }

  setTrailer(name?: any, value?: any): void {
    const key: string = __h2CompatName(name);
    __h2CompatHeader(key, value);
    this._h2r.trailers[key] = value;
  }
  addTrailers(headers?: any): void {
    for (const key of Object.keys(headers)) this.setTrailer(key, headers[key]);
  }
  getHeader(name?: any): any { return this._h2r.headers[__h2CompatName(name)]; }
  getHeaderNames(): any { return Object.keys(this._h2r.headers); }
  getHeaders(): any { return __h2Copy(this._h2r.headers); }
  hasHeader(name?: any): any { return Object.keys(this._h2r.headers).includes(__h2CompatName(name)); }
  removeHeader(name?: any): void {
    const key: string = __h2CompatName(name);
    if (this._h2r.stream.headersSent === true) throw __h2Err("ERR_HTTP2_HEADERS_SENT");
    if (key === "date") this._h2r.sendDate = false;
    else delete this._h2r.headers[key];
  }
  setHeader(name?: any, value?: any): void {
    const key: string = __h2CompatName(name);
    if (this._h2r.stream.headersSent === true) throw __h2Err("ERR_HTTP2_HEADERS_SENT");
    __h2ResponseSet(this, key, value, false);
  }
  appendHeader(name?: any, value?: any): void {
    const key: string = __h2CompatName(name);
    if (this._h2r.stream.headersSent === true) throw __h2Err("ERR_HTTP2_HEADERS_SENT");
    __h2ResponseSet(this, key, value, true);
  }
  flushHeaders(): void {
    if (this._h2r.closed !== true && this._h2r.stream.headersSent !== true) this.writeHead(this._h2r.statusCode);
  }
  writeHead(statusCode?: any, statusMessage?: any, headers?: any): any {
    return __h2ResponseHead(this, statusCode, statusMessage, headers);
  }
  cork(): void { this._h2r.stream.cork(); }
  uncork(): void { this._h2r.stream.uncork(); }
  write(chunk?: any, encoding?: any, cb?: any): any { return __h2ResponseWrite(this, chunk, encoding, cb); }
  end(chunk?: any, encoding?: any, cb?: any): any { return __h2ResponseEnd(this, chunk, encoding, cb); }
  destroy(err?: any): any {
    if (this._h2r.destroyed === true) return;
    this._h2r.destroyed = true;
    this._h2r.stream.destroy(err);
  }
  setTimeout(msecs?: any, callback?: any): any {
    if (this._h2r.closed !== true) this._h2r.stream.setTimeout(msecs, callback);
  }
  createPushResponse(headers?: any, callback?: any): void {
    __h2CheckCallback(callback, "callback");
    if (this._h2r.closed === true) {
      process.nextTick(function (): void {
        callback(__h2Err("ERR_HTTP2_INVALID_STREAM"));
      });
      return;
    }
    this._h2r.stream.pushStream(headers, {}, function (err: any, stream: any): void {
      if (err) callback(err);
      else callback(null, new Http2ServerResponse(stream));
    });
  }
  writeContinue(): any {
    if (this._h2r.stream.headersSent === true || this._h2r.closed === true) return false;
    this._h2r.stream.additionalHeaders({ ":status": 100 });
    return true;
  }
  writeEarlyHints(hints?: any): any { return __h2ResponseEarlyHints(this, hints); }
}

function __h2ResponseInit(self: any, stream: any): void {
  const r: any = {
    stream: stream,
    headers: Object.create(null),
    trailers: Object.create(null),
    closed: false,
    ending: false,
    destroyed: false,
    head: false,
    sendDate: true,
    statusCode: 200,
    close: null,
  };
  self._h2r = r;
  const st: any = stream._h2;
  st.proxy = null;
  st.response = self;
  self.writable = true;
  self.req = st.request;
  const trailers = function (): void {
    stream.sendTrailers(r.trailers);
  };
  r.close = function (): void {
    if (st.response === undefined || stream.headRequest !== r.head) return;
    r.closed = true;
    st.proxy = null;
    stream.removeListener("wantTrailers", trailers);
    st.response = undefined;
    self.emit("finish");
    self.emit("close");
  };
  stream.on("drain", function (): void {
    if (st.response !== undefined) self.emit("drain");
  });
  stream.on("close", function (): void {
    r.close();
  });
  stream.on("wantTrailers", trailers);
  stream.on("timeout", function (): void {
    if (st.response !== undefined) self.emit("timeout");
  });
}

function __h2ResponseSet(self: any, name: any, value: any, append: boolean): void {
  const key: string = String(name).trim().toLowerCase();
  __h2CompatHeader(key, value);
  if (key === "connection" && value !== "trailers") return;
  if (key.charAt(0) === ":") throw __h2PseudoError(key);
  if (!__httpCheckIsToken(key)) {
    self.destroy(new __H2TypeError("ERR_INVALID_HTTP_TOKEN", 'Header name must be a valid HTTP token ["' + key + '"]'));
  }
  const headers: any = self._h2r.headers;
  if (!append || !headers[key]) {
    headers[key] = value;
    return;
  }
  const list: any[] = Array.isArray(headers[key]) ? headers[key] : [headers[key]];
  if (Array.isArray(value)) for (const one of value) list.push(one);
  else list.push(value);
  headers[key] = list;
}

function __h2ResponseHead(self: any, statusCode: any, statusMessage: any, given: any): any {
  const r: any = self._h2r;
  const stream: any = r.stream;
  if (r.closed === true || stream.destroyed === true || stream.closed === true) return self;
  if (stream.headersSent === true) throw __h2Err("ERR_HTTP2_HEADERS_SENT");
  if (typeof statusMessage === "string") __h2StatusMessageWarn();
  const headers: any = given === undefined && typeof statusMessage === "object" ? statusMessage : given;
  if (Array.isArray(headers)) {
    const pairs: any[] = [];
    if (Number(headers.length) > 0 && Array.isArray(headers[0])) {
      for (const one of headers) pairs.push(one);
    } else {
      if (Number(headers.length) % 2 !== 0) throw new ERR_INVALID_ARG_VALUE("headers", headers, "is invalid");
      for (let i = 0; i < Number(headers.length); i += 2) pairs.push([headers[i], headers[i + 1]]);
    }
    for (const pair of pairs) self.removeHeader(pair[0]);
    for (const pair of pairs) __h2ResponseSet(self, pair[0], pair[1], true);
  } else if (headers !== null && typeof headers === "object") {
    for (const key of Object.keys(headers)) __h2ResponseSet(self, key, headers[key], false);
  }
  r.statusCode = statusCode;
  r.headers[":status"] = statusCode;
  stream.respond(r.headers, { endStream: r.ending, waitForTrailers: true, sendDate: r.sendDate });
  return self;
}

function __h2ResponseWrite(self: any, chunk: any, enc: any, done: any): any {
  const r: any = self._h2r;
  let encoding: any = enc;
  let cb: any = done;
  if (__h2IsFn(encoding)) {
    cb = encoding;
    encoding = "utf8";
  }
  let err: any = undefined;
  if (r.ending === true) err = new ERR_STREAM_WRITE_AFTER_END();
  else if (r.closed === true) err = __h2Err("ERR_HTTP2_INVALID_STREAM");
  else if (r.destroyed === true) return false;
  if (err !== undefined) {
    if (__h2IsFn(cb)) {
      process.nextTick(function (): void {
        cb(err);
      });
    }
    self.destroy(err);
    return false;
  }
  if (r.stream.headersSent !== true) self.writeHead(r.statusCode);
  return r.stream.write(chunk, encoding, cb);
}

function __h2ResponseEnd(self: any, first: any, enc: any, done: any): any {
  const r: any = self._h2r;
  const stream: any = r.stream;
  let chunk: any = first;
  let encoding: any = enc;
  let cb: any = done;
  if (__h2IsFn(chunk)) {
    cb = chunk;
    chunk = null;
  } else if (__h2IsFn(encoding)) {
    cb = encoding;
    encoding = "utf8";
  }
  if ((r.closed === true || r.ending === true) && r.head === stream.headRequest) {
    if (__h2IsFn(cb)) {
      process.nextTick(function (): void {
        cb();
      });
    }
    return self;
  }
  if (chunk !== null && chunk !== undefined) self.write(chunk, encoding);
  r.head = stream.headRequest;
  r.ending = true;
  if (__h2IsFn(cb)) {
    if (stream.writableEnded === true) self.once("finish", cb);
    else stream.once("finish", cb);
  }
  if (stream.headersSent !== true) self.writeHead(r.statusCode);
  if (r.closed === true || stream.destroyed === true) r.close();
  else stream.end();
  return self;
}

function __h2ResponseEarlyHints(self: any, hints: any): any {
  if (hints === null || typeof hints !== "object") throw new ERR_INVALID_ARG_TYPE("hints", "object", hints);
  const links: any[] = Array.isArray(hints.link) ? hints.link : [hints.link];
  for (const link of links) {
    if (typeof link !== "string" || !/^(?:<[^>]*>)(?:\s*;\s*[^;"\s]+(?:=(")?[^;"\s]*\1)?)*$/.test(link)) {
      throw new ERR_INVALID_ARG_VALUE(
        "hints",
        hints.link,
        'must be an array or string of format "</styles.css>; rel=preload; as=style"',
      );
    }
  }
  if (Number(links.length) === 0) return false;
  const stream: any = self._h2r.stream;
  if (stream.headersSent === true || self._h2r.closed === true) return false;
  const headers: any = Object.create(null);
  for (const key of Object.keys(hints)) if (key !== "link") headers[key] = hints[key];
  headers[":status"] = 103;
  headers.Link = links.join(", ");
  stream.additionalHeaders(headers);
  return true;
}

// Node's `onServerStream`.
function __h2ServeRequest(server: any, stream: any, headers: any, raw: any): void {
  const options: any = server._h2Options;
  const RequestClass: any = options.Http2ServerRequest;
  const ResponseClass: any = options.Http2ServerResponse;
  const request: any = RequestClass === Http2ServerRequest
    ? new Http2ServerRequest(stream, headers, undefined, raw)
    : new RequestClass(stream, headers, undefined, raw);
  const response: any = ResponseClass === Http2ServerResponse ? new Http2ServerResponse(stream) : new ResponseClass(stream);
  if (headers[":method"] === "CONNECT") {
    if (server.emit("connect", request, response) !== true) {
      response.statusCode = 405;
      response.end();
    }
    return;
  }
  if (headers.expect === "100-continue") {
    if (Number(server.listenerCount("checkContinue")) > 0) {
      server.emit("checkContinue", request, response);
      return;
    }
    response.writeContinue();
  } else if (headers.expect !== undefined) {
    if (Number(server.listenerCount("checkExpectation")) > 0) {
      server.emit("checkExpectation", request, response);
    } else {
      response.statusCode = 417;
      response.end();
    }
    return;
  }
  server.emit("request", request, response);
}
