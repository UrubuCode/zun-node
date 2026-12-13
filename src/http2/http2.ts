// node:http2 — the Node-shaped `http2` module.
//
// Behavior is defined by Node.js 25's `lib/internal/http2/{core,compat,util}.js`
// (MIT, Copyright Node.js contributors) and measured against Node's own
// `test/parallel/test-http2-*.js` (see ../../test/http2/). The split is Node's:
//
//   * ./hpack.ts and ./protocol.ts are the framing layer, nghttp2's part;
//   * ./session.ts is the session and the request side;
//   * this file is the streams, the servers, `connect` and the module object;
//   * ./compat.ts is the `(req, res)` surface over a stream.

class Http2Stream extends Duplex {
  _h2: any = null;

  constructor(session: any) {
    super({ allowHalfOpen: true, decodeStrings: false, autoDestroy: false });
    __h2StreamInit(this, session);
  }

  get bufferSize(): any { return Number(this._h2.queued) + Number(this.writableLength); }
  get endAfterHeaders(): any { return this._h2.endAfterHeaders; }
  get sentHeaders(): any { return __h2SentHeaders(this); }
  get sentTrailers(): any { return this._h2.sentTrailers; }
  get sentInfoHeaders(): any { return this._h2.infoHeaders; }
  get pending(): any { return this._h2.record === undefined; }
  get id(): any { return this._h2.id; }
  get session(): any { return this._h2.session; }
  get headersSent(): any { return this._h2.headersSent; }
  get aborted(): any { return this._h2.aborted; }
  get headRequest(): any { return this._h2.head; }
  get rstCode(): any { return this._h2.rstCode; }
  get closed(): any { return this._h2.closed; }
  get state(): any { return __h2StreamState(this); }

  sendTrailers(headers?: any): void { __h2StreamTrailers(this, headers); }
  close(code?: any, callback?: any): void { __h2StreamClose(this, code, callback); }
  setTimeout(msecs?: any, callback?: any): any {
    return __h2SetTimeout(this, msecs, callback);
  }
  priority(options?: any): void {
    if (__h2Warned.priority !== true) {
      __h2Warned.priority = true;
      process.emitWarning(
        "http2Stream.priority is longer supported after priority signalling was deprecated in RFC 9113",
        "DeprecationWarning",
        "DEP0194",
      );
    }
    if (this.destroyed === true) throw __h2Err("ERR_HTTP2_INVALID_STREAM");
  }
}

const __h2Warned: any = { weight: false, priority: false, statusMessage: false, connection: false };

function __h2StreamInit(self: any, session: any): void {
  self._h2 = {
    session: session,
    id: undefined,
    record: undefined,
    origin: undefined,
    protocol: undefined,
    authority: undefined,
    sentHeaders: undefined,
    sentTrailers: undefined,
    infoHeaders: undefined,
    headersSent: false,
    endAfterHeaders: false,
    hasTrailers: false,
    trailersReady: false,
    head: false,
    closed: false,
    aborted: false,
    rstCode: 0,
    didRead: false,
    pushedEnd: false,
    queued: 0,
    timer: null,
    timeout: 0,
    request: undefined,
    response: undefined,
    proxy: null,
  };
  session._h2.pending.add(self);
  // What is written before the stream has an id leaves as one batch.
  self.cork();
  __sSetOptFn(self, "read", function (): void {
    __h2StreamRead(self);
  });
  __sSetOptFn(self, "write", function (chunk: any, encoding: any, cb: any): void {
    __h2StreamWrite(self, [__httpToBuffer(chunk, encoding)], cb);
  });
  __sSetOptFn(self, "writev", function (chunks: any, cb: any): void {
    const views: any[] = [];
    for (const one of chunks) views.push(__httpToBuffer(one.chunk, one.encoding));
    __h2StreamWrite(self, views, cb);
  });
  __sSetOptFn(self, "final", function (cb: any): void {
    __h2StreamFinal(self, cb);
  });
  __sSetOptFn(self, "destroy", function (err: any, cb: any): void {
    __h2StreamDestroy(self, err, cb);
  });
}

// Node's `kInit`. `submit` runs once the stream is registered and before the
// writes that were waiting for it.
function __h2StreamReady(self: any, record: any, submit: any): void {
  const st: any = self._h2;
  const s: any = st.session._h2;
  st.record = record;
  st.id = record.id;
  s.pending.delete(self);
  s.streams.set(record.id, self);
  if (submit !== undefined) submit();
  self.uncork();
  self.emit("ready");
}

function __h2SentHeaders(self: any): any {
  const sent: any = self._h2.sentHeaders;
  if (!Array.isArray(sent)) return sent;
  const out: any = Object.create(null);
  for (let i = 0; i < Number(sent.length); i += 2) {
    const existing: any = out[sent[i]];
    if (existing === undefined) out[sent[i]] = sent[i + 1];
    else if (Array.isArray(existing)) existing.push(sent[i + 1]);
    else out[sent[i]] = [existing, sent[i + 1]];
  }
  if (sent[__h2Sensitive] !== undefined) out[__h2Sensitive] = sent[__h2Sensitive];
  return out;
}

function __h2StreamState(self: any): any {
  const r: any = self._h2.record;
  if (self.destroyed === true || r === undefined) return {};
  // nghttp2_stream_proto_state: open 2, half-closed local 5, remote 6, closed 7.
  let state = 2;
  if (r.closed === true || (r.sentEnd === true && r.gotEnd === true)) state = 7;
  else if (r.sentEnd === true) state = 5;
  else if (r.gotEnd === true) state = 6;
  return {
    state: state,
    weight: 16,
    sumDependencyWeight: 0,
    localClose: r.sentEnd === true ? 1 : 0,
    remoteClose: r.gotEnd === true ? 1 : 0,
    localWindowSize: r.recvWindow,
  };
}

function __h2PushEnd(self: any): void {
  const st: any = self._h2;
  if (self.destroyed === true || st.pushedEnd === true) return;
  st.pushedEnd = true;
  self.push(null);
  self.read(0);
}

function __h2StreamRead(self: any): void {
  const st: any = self._h2;
  if (self.destroyed === true) {
    self.push(null);
    return;
  }
  st.didRead = true;
  if (st.record === undefined || st.session === undefined) return;
  st.record.reading = true;
  if (Number(st.record.unacked) > 0) __h2Consume(st.session._h2.handle, st.record);
}

function __h2StreamWrite(self: any, views: any[], cb: any): void {
  const st: any = self._h2;
  if (st.record === undefined) {
    self.once("ready", function (): void {
      __h2StreamWrite(self, views, cb);
    });
    return;
  }
  if (self.destroyed === true) return;
  __h2Touch(self);
  if (st.headersSent !== true) self.respond();
  let size = 0;
  for (const view of views) size += Number(view.length);
  st.queued = Number(st.queued) + size;
  __h2SendData(st.session._h2.handle, st.record, views, function (): void {
    st.queued = Number(st.queued) - size;
    process.nextTick(function (): void {
      __h2Touch(self);
      cb();
    });
  });
  // Node decides a tick later, so that `write(x); end()` and `end(x)` put
  // END_STREAM on the last DATA frame instead of on an empty one after it.
  process.nextTick(function (): void {
    if (st.session === undefined) return;
    const w: any = self._writableState;
    if (w.ending === true && Number(w.bufferedRequestCount) === 0 && st.hasTrailers !== true) {
      st.record.endsWithQueue = true;
    }
    __h2Pump(st.session._h2.handle);
  });
}

function __h2StreamFinal(self: any, cb: any): void {
  const st: any = self._h2;
  if (st.record === undefined && self.destroyed !== true && st.closed !== true) {
    self.once("ready", function (): void {
      __h2StreamFinal(self, cb);
    });
    return;
  }
  if (st.session === undefined || st.record === undefined) {
    cb();
    return;
  }
  __h2Shutdown(st.session._h2.handle, st.record, function (): void {
    cb();
    process.nextTick(function (): void {
      __h2StreamMaybeDestroy(self);
    });
  });
}

function __h2StreamTrailers(self: any, given: any): void {
  const st: any = self._h2;
  if (self.destroyed === true || st.closed === true) throw __h2Err("ERR_HTTP2_INVALID_STREAM");
  if (st.sentTrailers !== undefined) throw __h2Err("ERR_HTTP2_TRAILERS_ALREADY_SENT");
  if (st.trailersReady !== true) throw __h2Err("ERR_HTTP2_TRAILERS_NOT_READY");
  __h2AssertObject(given, "headers");
  const headers: any = __h2Copy(given);
  __h2Touch(self);
  const fields: any[] = __h2BuildHeaders(headers, "none");
  st.sentTrailers = headers;
  setImmediate(function (): void {
    if (self.destroyed === true || st.session === undefined) return;
    st.hasTrailers = false;
    __h2SendTrailers(st.session._h2.handle, st.record, fields);
    __h2StreamMaybeDestroy(self);
  });
}

function __h2StreamClose(self: any, given: any, callback: any): void {
  const st: any = self._h2;
  const code: any = given === undefined ? 0 : given;
  __h2CheckInteger(code, "code", 0, 4294967295);
  if (callback !== undefined) __h2CheckCallback(callback, "callback");
  if (st.closed === true) return;
  if (callback !== undefined) self.once("close", callback);
  __h2CloseLocal(self, Number(code), "submit");
}

// Node's `closeStream`. `reset`: "submit" sends RST_STREAM once the writable
// side finished, "force" at once, "none" never.
function __h2CloseLocal(self: any, code: number, reset: string): void {
  const st: any = self._h2;
  const session: any = st.session;
  st.closed = true;
  st.rstCode = code;
  if (st.timer !== null) clearTimeout(st.timer);
  st.timer = null;
  self.removeAllListeners("timeout");
  const ending: boolean = self._writableState.ending === true;
  if (!ending) {
    if (st.aborted !== true) {
      st.aborted = true;
      self.emit("aborted");
    }
    self.end();
  }
  if (reset !== "none") {
    const send = function (): void {
      // A session that is going down says so with its GOAWAY.
      if (session._h2.destroyed === true || st.record === undefined) return;
      __h2SendReset(session._h2.handle, st.record, code);
    };
    const finish = function (): void {
      if (st.record === undefined) {
        self.push(null);
        self.once("ready", send);
        return;
      }
      send();
    };
    if (!ending || self.writableFinished === true || code !== 0 || reset === "force") finish();
    else self.once("finish", finish);
  }
  __dcBuiltinPublish(
    Number(session._h2.type) === 1 ? "http2.client.stream.close" : "http2.server.stream.close",
    { stream: self },
  );
}

// Node's `onStreamClose`: the framing layer is done with the stream.
function __h2OnStreamClose(self: any, code: number): void {
  const st: any = self._h2;
  if (self.destroyed === true) return;
  if (st.closed !== true) __h2CloseLocal(self, code, "none");
  __h2NextWaiting(st.session);
  if (self.readable !== true || code !== 0) {
    self.destroy();
    return;
  }
  self.on("end", function (): void {
    __h2StreamMaybeDestroy(self);
  });
  if (st.pushedEnd !== true) {
    st.pushedEnd = true;
    self.push(null);
  }
  if (Number(st.session._h2.type) === 0 && st.didRead !== true && self.readableFlowing === null) self.resume();
  else self.read(0);
}

function __h2StreamMaybeDestroy(self: any): void {
  const st: any = self._h2;
  if (self.destroyed === true || self.writableFinished !== true) return;
  if (self.readable !== true && st.closed === true) {
    self.destroy();
    return;
  }
  // A server stream that answered and never looked at the request is finished;
  // the immediate leaves room for push streams.
  if (
    st.headersSent === true && st.session !== undefined && Number(st.session._h2.type) === 0 &&
    st.hasTrailers !== true && st.didRead !== true && self.readableFlowing === null
  ) {
    setImmediate(function (): void {
      self.close();
    });
  }
}

function __h2StreamDestroy(self: any, given: any, cb: any): void {
  const st: any = self._h2;
  const session: any = st.session;
  const s: any = session._h2;
  const sessionCode: number = s.goawayCode !== null && Number(s.goawayCode) !== 0 ? Number(s.goawayCode) : Number(s.destroyCode);
  let error: any = given;
  let code: number = st.closed === true ? Number(st.rstCode) : sessionCode;
  if (error !== undefined && error !== null) {
    if (sessionCode !== 0) code = sessionCode;
    else if (error instanceof AbortError) code = 8;
    else code = 2;
  }
  if (st.closed !== true) __h2CloseLocal(self, code, st.record !== undefined ? "force" : "none");
  if (st.pushedEnd !== true) {
    st.pushedEnd = true;
    self.push(null);
  }
  if (st.record !== undefined) {
    if (st.record.closed !== true && s.destroyed !== true) __h2SendReset(s.handle, st.record, code);
    s.streams.delete(st.id);
    const r: any = st.record;
    s.handle.streamTime = Number(s.handle.streamTime) + performance.now() - Number(r.opened);
    if (__perfBuiltinWanted(__PERF_TYPE_HTTP2)) {
      __perfBuiltinPublish(__PERF_TYPE_HTTP2, "Http2Stream", r.opened, {
        bytesRead: r.bytesReceived,
        bytesWritten: r.bytesSent,
        id: r.id,
        timeToFirstByte: r.firstByte,
        timeToFirstByteSent: r.firstByteSent,
        timeToFirstHeader: r.firstHeader,
      });
    }
  } else {
    s.pending.delete(self);
  }
  if ((error === undefined || error === null) && code !== 0 && code !== 8) {
    const name: any = __h2ErrorNames[code];
    error = new __H2Error("ERR_HTTP2_STREAM_ERROR", "Stream closed with error code " + String(name === undefined ? code : name));
  }
  st.session = undefined;
  __h2NextWaiting(session);
  setImmediate(function (): void {
    __h2SessionMaybeDestroy(session);
  });
  if (error) {
    __dcBuiltinPublish(
      Number(s.type) === 1 ? "http2.client.stream.error" : "http2.server.stream.error",
      { stream: self, error: error },
    );
  }
  cb(error === undefined ? null : error);
}

class ClientHttp2Stream extends Http2Stream {
  constructor(session: any, record?: any) {
    super(session);
    const self: any = this;
    self._h2.headersSent = true;
    if (record !== undefined) __h2StreamReady(self, record, undefined);
    self.on("headers", function (headers: any): void {
      if (headers[":status"] === 100) self.emit("continue");
    });
  }
}

class ServerHttp2Stream extends Http2Stream {
  constructor(session: any, record: any, headers: any) {
    super(session);
    const self: any = this;
    self._h2.protocol = headers[":scheme"];
    self._h2.authority = __h2Authority(headers);
    __h2StreamReady(self, record, undefined);
  }

  get pushAllowed(): any {
    const session: any = this._h2.session;
    return this.destroyed !== true && this._h2.closed !== true && session.closed !== true &&
      session.destroyed !== true && session.remoteSettings.enablePush === true;
  }

  pushStream(headers?: any, options?: any, callback?: any): void { __h2PushStream(this, headers, options, callback); }
  respond(headers?: any, options?: any): void { __h2Respond(this, headers, options); }
  respondWithFD(fd?: any, headers?: any, options?: any): void { __h2RespondWithFD(this, fd, headers, options); }
  respondWithFile(path?: any, headers?: any, options?: any): void { __h2RespondWithFile(this, path, headers, options); }
  additionalHeaders(headers?: any): void { __h2AdditionalHeaders(this, headers); }
}

// `{ headers, status }` of a response, with `:status` and `date` filled in.
function __h2ResponseHeaders(given: any, options: any): any {
  let headers: any = given;
  let status = 0;
  if (Array.isArray(given)) {
    let dated = false;
    for (let i = 0; i < Number(given.length); i += 2) {
      const name: string = String(given[i]).toLowerCase();
      if (name === ":status") status = Number(given[i + 1]) | 0;
      else if (name === "date") dated = true;
    }
    if (status === 0) {
      status = 200;
      headers = [":status", status].concat(given);
      if (given[__h2Sensitive] !== undefined) headers[__h2Sensitive] = given[__h2Sensitive];
    }
    if (!dated && options.sendDate !== false) headers.push("date", new Date().toUTCString());
  } else {
    if (given !== null) __h2AssertObject(given, "headers", ["Object", "Array"]);
    headers = __h2Copy(given);
    status = Number(headers[":status"]) | 0;
    if (status === 0) status = 200;
    headers[":status"] = status;
    if (options.sendDate !== false && (headers.date === undefined || headers.date === null)) {
      headers.date = new Date().toUTCString();
    }
  }
  if (status < 200 || status > 599) throw new __H2RangeError("ERR_HTTP2_STATUS_INVALID", "Invalid status code: " + String(status));
  const never: any = headers[__h2Sensitive];
  if (never !== undefined && !Array.isArray(never)) throw new ERR_INVALID_ARG_VALUE("headers[http2.neverIndex]", never, "is invalid");
  return { headers: headers, status: status };
}

function __h2CheckRespond(self: any): void {
  if (self.destroyed === true || self.closed === true) throw __h2Err("ERR_HTTP2_INVALID_STREAM");
  if (self.headersSent === true) throw __h2Err("ERR_HTTP2_HEADERS_SENT");
}

function __h2Respond(self: any, given: any, opts: any): void {
  __h2CheckRespond(self);
  __h2AssertObject(opts, "options");
  const options: any = { ...opts };
  __h2Touch(self);
  const prepared: any = __h2ResponseHeaders(given, options);
  const fields: any[] = __h2BuildHeaders(prepared.headers, "response");
  const status: number = Number(prepared.status);
  // A response that has no payload ends with its headers.
  if (status === 204 || status === 205 || status === 304 || self.headRequest === true) options.endStream = true;
  __h2SubmitResponse(self, prepared, fields, options);
  if (options.endStream) self.end();
  __dcBuiltinPublish("http2.server.stream.finish", { stream: self, headers: prepared.headers, flags: 0 });
}

function __h2SubmitResponse(self: any, prepared: any, fields: any[], options: any): void {
  const st: any = self._h2;
  const h: any = st.session._h2.handle;
  st.sentHeaders = prepared.headers;
  st.headersSent = true;
  if (options.waitForTrailers) {
    st.hasTrailers = true;
    // An empty payload ends with the headers, so no trailers are asked for.
    st.record.trailers = !options.endStream;
  }
  __h2SendHeaders(h, st.record, fields, !!options.endStream);
  __h2Pump(h);
}

function __h2AdditionalHeaders(self: any, given: any): void {
  if (self.destroyed === true || self.closed === true) throw __h2Err("ERR_HTTP2_INVALID_STREAM");
  if (self.headersSent === true) throw __h2Err("ERR_HTTP2_HEADERS_AFTER_RESPOND");
  __h2AssertObject(given, "headers");
  const st: any = self._h2;
  const headers: any = __h2Copy(given);
  if (headers[":status"] !== undefined && headers[":status"] !== null) {
    const status = Number(headers[":status"]) | 0;
    headers[":status"] = status;
    if (status === 101) throw __h2Err("ERR_HTTP2_STATUS_101");
    if (status < 100 || status >= 200) {
      throw new __H2RangeError("ERR_HTTP2_INVALID_INFO_STATUS", "Invalid informational status code: " + String(status));
    }
  }
  __h2Touch(self);
  const fields: any[] = __h2BuildHeaders(headers, "response");
  if (st.infoHeaders === undefined) st.infoHeaders = [headers];
  else st.infoHeaders.push(headers);
  const h: any = st.session._h2.handle;
  __h2SendBlock(h, 1, 0, Number(st.id), "", __h2EncodeHeaders(h.enc, fields));
}

function __h2PushStream(self: any, given: any, opts: any, cb: any): void {
  if (self.destroyed === true || self.pushAllowed !== true) throw __h2Err("ERR_HTTP2_PUSH_DISABLED");
  const st: any = self._h2;
  if (Number(st.id) % 2 === 0) throw __h2Err("ERR_HTTP2_NESTED_PUSH");
  const session: any = st.session;
  __h2Touch(self);
  let options: any = opts;
  let callback: any = cb;
  if (__h2IsFn(options)) {
    callback = options;
    options = undefined;
  }
  __h2CheckCallback(callback, "callback");
  __h2AssertObject(options, "options");
  options = { ...options };
  __h2AssertObject(given, "headers");
  const headers: any = __h2Copy(given);
  if (headers[":method"] === undefined) headers[":method"] = "GET";
  if (__h2Authority(headers) === undefined) headers[":authority"] = st.authority;
  if (headers[":scheme"] === undefined) headers[":scheme"] = st.protocol;
  if (headers[":path"] === undefined) headers[":path"] = "/";
  const head: boolean = headers[":method"] === "HEAD";
  const fields: any[] = __h2BuildHeaders(headers, "any");
  const h: any = session._h2.handle;
  const id = Number(h.nextId);
  if (id > 2147483647) {
    process.nextTick(function (): void {
      callback(__h2Err("ERR_HTTP2_OUT_OF_STREAMS"));
    });
    return;
  }
  h.nextId = id + 2;
  __h2SendBlock(h, 5, 0, Number(st.id), __h2U32(id), __h2EncodeHeaders(h.enc, fields));
  const record: any = __h2NewStream(h, id);
  record.gotHeaders = true;
  record.gotEnd = true;
  const stream: any = new ServerHttp2Stream(session, record, headers);
  stream._h2.sentHeaders = headers;
  stream._h2.pushedEnd = true;
  stream.push(null);
  if (options.endStream || head) stream.end();
  if (head) stream._h2.head = true;
  process.nextTick(function (): void {
    __dcBuiltinPublish("http2.server.stream.start", { stream: stream, headers: headers });
    callback(null, stream, headers, 0);
  });
  __dcBuiltinPublish("http2.server.stream.created", { stream: stream, headers: headers });
}

// ---------------------------------------------------------------------------
// Responding with a file
// ---------------------------------------------------------------------------

function __h2FileOptions(opts: any): any {
  __h2AssertObject(opts, "options");
  const options: any = { ...opts };
  for (const name of ["offset", "length"]) {
    if (options[name] !== undefined && typeof options[name] !== "number") {
      throw new ERR_INVALID_ARG_VALUE("options." + name, options[name], "is invalid");
    }
  }
  if (options.statCheck !== undefined && !__h2IsFn(options.statCheck)) {
    throw new ERR_INVALID_ARG_VALUE("options.statCheck", options.statCheck, "is invalid");
  }
  return options;
}

function __h2FileHeaders(self: any, given: any, options: any): any {
  const prepared: any = __h2ResponseHeaders(__h2Copy(given), options);
  const status = Number(prepared.status);
  if (status === 204 || status === 205 || status === 304 || self.headRequest === true) {
    throw new __H2Error("ERR_HTTP2_PAYLOAD_FORBIDDEN", "Responses with " + String(status) + " status must not have a payload");
  }
  return prepared;
}

function __h2RespondWithFD(self: any, given: any, headers: any, opts: any): void {
  __h2CheckRespond(self);
  const options: any = __h2FileOptions(opts);
  let fd: any = given;
  if (fd !== null && typeof fd === "object" && typeof fd.fd === "number") fd = fd.fd;
  else if (typeof fd !== "number") throw new ERR_INVALID_ARG_TYPE("fd", ["number", "FileHandle"], fd);
  const prepared: any = __h2FileHeaders(self, headers, options);
  if (options.statCheck === undefined) {
    __h2SendFile(self, fd, prepared, options, options.offset, options.length, false);
    return;
  }
  __h2StatThenSend(self, fd, prepared, options, false, function (err: any): void {
    self.destroy(err);
  });
}

function __h2RespondWithFile(self: any, path: any, headers: any, opts: any): void {
  __h2CheckRespond(self);
  const options: any = __h2FileOptions(opts);
  const prepared: any = __h2FileHeaders(self, headers, options);
  const files: any = __node_fs;
  // With `onError` the failure is the caller's to answer.
  const fail = function (err: any): void {
    if (options.onError) options.onError(err);
    else self.destroy(err);
  };
  files.open(path, "r", function (err: any, fd: any): void {
    if (err) {
      fail(err);
      return;
    }
    __h2StatThenSend(self, fd, prepared, options, true, fail);
  });
}

function __h2StatThenSend(self: any, fd: any, prepared: any, options: any, owned: boolean, fail: any): void {
  const files: any = __node_fs;
  const release = function (): void {
    if (owned) files.close(fd, function (): void {});
  };
  files.fstat(fd, function (err: any, stat: any): void {
    if (err) {
      release();
      fail(err);
      return;
    }
    if (self.destroyed === true || self.closed === true) {
      release();
      return;
    }
    const regular: boolean = stat.isFile() === true;
    if (owned && !regular) {
      const directory: boolean = stat.isDirectory() === true;
      if (directory || options.offset !== undefined || options.length !== undefined) {
        release();
        fail(__h2Err(directory ? "ERR_HTTP2_SEND_FILE" : "ERR_HTTP2_SEND_FILE_NOSEEK"));
        return;
      }
    }
    const range: any = {
      offset: options.offset === undefined ? 0 : options.offset,
      length: options.length === undefined ? -1 : options.length,
    };
    if (options.statCheck !== undefined) {
      const verdict: any = options.statCheck.call(self, stat, prepared.headers, range);
      if (verdict === false || self.headersSent === true) {
        release();
        return;
      }
    }
    if (owned && regular) {
      const size = Number(stat.size) - Number(range.offset);
      range.length = Number(range.length) < 0 ? size : Math.min(size, Number(range.length));
      prepared.headers["content-length"] = range.length;
    }
    __h2SendFile(self, fd, prepared, options, regular ? range.offset : undefined, range.length, owned);
  });
}

function __h2SendFile(self: any, fd: any, prepared: any, options: any, offset: any, length: any, owned: boolean): void {
  const files: any = __node_fs;
  let position = offset === undefined ? -1 : Number(offset);
  let left = length === undefined || Number(length) < 0 ? Infinity : Number(length);
  const finish = function (): void {
    if (owned) files.close(fd, function (): void {});
    if (self.destroyed !== true) self.end();
  };
  __h2SubmitResponse(self, prepared, __h2BuildHeaders(prepared.headers, "response"), options);
  const next = function (): void {
    if (self.destroyed === true || self.closed === true || left <= 0) {
      finish();
      return;
    }
    const chunk: any = Buffer.alloc(Math.min(16384, left));
    files.read(fd, chunk, 0, Number(chunk.length), position < 0 ? null : position, function (err: any, count: any): void {
      if (err) {
        if (owned) files.close(fd, function (): void {});
        self.destroy(err);
        return;
      }
      const n = Number(count);
      if (n === 0 || self.destroyed === true) {
        finish();
        return;
      }
      left -= n;
      if (position >= 0) position += n;
      self.write(chunk.subarray(0, n), next);
    });
  };
  next();
}

// ---------------------------------------------------------------------------
// Servers and connect
// ---------------------------------------------------------------------------

function __h2InitOptions(given: any): any {
  __h2AssertObject(given, "options");
  const options: any = { ...given };
  __h2AssertObject(options.settings, "options.settings");
  options.settings = { ...options.settings };
  const custom: any = options.remoteCustomSettings;
  if (custom !== undefined) {
    if (!Array.isArray(custom)) throw new ERR_INVALID_ARG_TYPE("options.remoteCustomSettings", "Array", custom);
    if (Number(custom.length) > 10) throw __h2Err("ERR_HTTP2_TOO_MANY_CUSTOM_SETTINGS");
  }
  for (const name of ["maxSessionInvalidFrames", "maxSessionRejectedStreams", "unknownProtocolTimeout"]) {
    if (options[name] !== undefined) __h2CheckInteger(options[name], name, 0, 4294967295);
  }
  if (options.unknownProtocolTimeout === undefined) options.unknownProtocolTimeout = 10000;
  if (!options.Http2ServerRequest) options.Http2ServerRequest = Http2ServerRequest;
  if (!options.Http2ServerResponse) options.Http2ServerResponse = Http2ServerResponse;
  return options;
}

function __h2InitTlsOptions(given: any, servername?: any): any {
  const options: any = __h2InitOptions(given);
  if (!options.ALPNCallback) options.ALPNProtocols = options.allowHTTP1 === true ? ["h2", "http/1.1"] : ["h2"];
  if (servername !== undefined && !options.servername) options.servername = servername;
  return options;
}

const __h2kOptions: any = Symbol("options");

function __h2ServerSetup(server: any, options: any, listener: any): void {
  server._h2Options = options;
  // Node keeps them under `Symbol(options)`, which test-http2-update-settings.js
  // looks up by its description.
  Object.defineProperty(server, __h2kOptions, {
    configurable: true,
    get(): any {
      return server._h2Options;
    },
  });
  server._h2Sessions = new Set();
  server.timeout = 0;
  const compat = function (event: any): void {
    if (event !== "request") return;
    server.removeListener("newListener", compat);
    server.on("stream", function (stream: any, headers: any, flags: any, raw: any): void {
      __h2ServeRequest(server, stream, headers, raw);
    });
  };
  server.on("newListener", compat);
  if (__h2IsFn(listener)) server.on("request", listener);
}

function __h2ServerConnection(server: any, socket: any): void {
  const options: any = server._h2Options;
  if (socket.alpnProtocol === false || socket.alpnProtocol === "http/1.1") {
    if (options.allowHTTP1 === true) {
      __httpServerAttach(server, socket);
      return;
    }
    if (server.emit("unknownProtocol", socket) === true) return;
    const timer: any = setTimeout(function (): void {
      if (socket.destroyed !== true) socket.destroy();
    }, Number(options.unknownProtocolTimeout));
    timer.unref();
    socket.once("close", function (): void {
      clearTimeout(timer);
    });
    socket.end(
      "HTTP/1.0 403 Forbidden\r\nContent-Type: text/plain\r\n\r\n" +
        "Missing ALPN Protocol, expected `h2` to be available.\n" +
        "If this is a HTTP request: The server was not configured with the `allowHTTP1` option or a " +
        "listener for the `unknownProtocol` event.\n",
    );
    return;
  }
  const session: any = new ServerHttp2Session(options, socket, server);
  session.on("stream", function (stream: any, headers: any, flags: any, raw: any): void {
    server.emit("stream", stream, headers, flags, raw);
  });
  session.on("error", function (error: any): void {
    server.emit("sessionError", error, session);
  });
  if (Number(server.timeout) > 0) {
    session.setTimeout(server.timeout, function (): void {
      if (session.destroyed === true || session.closed === true) return;
      if (server.emit("timeout", session) !== true) session.destroy();
    });
  }
  server.emit("session", session);
}

function __h2ServerTimeout(server: any, msecs: any, callback: any): any {
  server.timeout = msecs;
  if (callback !== undefined) {
    __h2CheckCallback(callback, "callback");
    server.on("timeout", callback);
  }
  return server;
}

function __h2UpdateSettings(server: any, settings: any): void {
  __h2AssertObject(settings, "settings");
  __h2CheckSettings(settings);
  server._h2Options.settings = { ...server._h2Options.settings, ...settings };
}

function __h2CloseSessions(server: any): void {
  for (const session of Array.from(server._h2Sessions) as any[]) session.close();
}

class Http2Server extends Server {
  _h2Options: any = null;
  _h2Sessions: any = null;
  timeout: any = 0;

  constructor(options?: any, requestListener?: any) {
    const opts: any = __h2InitOptions(options);
    super(opts);
    const self: any = this;
    __h2ServerSetup(self, opts, requestListener);
    self.on("connection", function (socket: any): void {
      __h2ServerConnection(self, socket);
    });
  }

  setTimeout(msecs?: any, callback?: any): any {
    return __h2ServerTimeout(this, msecs, callback);
  }
  updateSettings(settings?: any): void { __h2UpdateSettings(this, settings); }
  close(callback?: any): any {
    const out: any = super.close(callback);
    __h2CloseSessions(this);
    return out;
  }
}

// What a rejected async listener of an HTTP/2 server does, as `lib/internal/http2/core.js`
// has it: a 500 while nothing was sent, the end of the stream otherwise.
function __h2ServerRejection(this: any, err: any, event: any, ...args: any[]): void {
  if (event === "stream") {
    const stream: any = args[0];
    if (stream.sentHeaders) {
      stream.destroy(err);
    } else {
      stream.respond({ ":status": 500 });
      stream.end();
    }
  } else if (event === "request") {
    const res: any = args[1];
    if (!res.headersSent && !res.finished) {
      for (const name of res.getHeaderNames()) res.removeHeader(name);
      res.statusCode = 500;
      res.end("Internal Server Error");
    } else {
      res.destroy();
    }
  } else {
    (Server.prototype as any)[captureRejectionSymbol].call(this, err, event, ...args);
  }
}
(Http2Server.prototype as any)[captureRejectionSymbol] = __h2ServerRejection;

// With `allowHTTP1` the secure server also is an HTTP/1 one, with Node's
// defaults.
function __h2SetupHttp1(server: any, options: any): void {
  const http1: any = Object.assign({}, options.http1Options);
  if (options.Http1IncomingMessage !== undefined) http1.IncomingMessage = options.Http1IncomingMessage;
  if (options.Http1ServerResponse !== undefined) http1.ServerResponse = options.Http1ServerResponse;
  __httpWebServer.storeHTTPOptions.call(server, http1);
  server.maxHeadersCount = null;
  server._httpState = true;
  server.on("listening", (): void => __httpWebServer.setupConnectionsTracking.call(server));
}

function __h2CloseIdleHttp1(server: any): void {
  if (server._httpState === true) __HttpServer.prototype.closeIdleConnections.call(server);
}

class Http2SecureServer extends __TlsServer {
  _h2Options: any = null;
  _h2Sessions: any = null;
  _httpState: any = null;
  keepAliveTimeout: any = undefined;
  keepAliveTimeoutBuffer: any = undefined;
  headersTimeout: any = undefined;
  requestTimeout: any = undefined;
  connectionsCheckingInterval: any = undefined;
  maxHeadersCount: any = undefined;
  maxRequestsPerSocket: any = undefined;
  requireHostHeader: any = undefined;
  timeout: any = 0;

  constructor(options?: any, requestListener?: any) {
    const opts: any = __h2InitTlsOptions(options);
    super(opts);
    const self: any = this;
    __h2ServerSetup(self, opts, requestListener);
    self.on("secureConnection", function (socket: any): void {
      __h2ServerConnection(self, socket);
    });
    self.on("tlsClientError", function (error: any, socket: any): void {
      if (self.emit("clientError", error, socket) !== true) socket.destroy();
    });
    if (opts.allowHTTP1 === true) __h2SetupHttp1(self, opts);
  }

  setTimeout(msecs?: any, callback?: any): any {
    return __h2ServerTimeout(this, msecs, callback);
  }
  updateSettings(settings?: any): void { __h2UpdateSettings(this, settings); }
  close(callback?: any): any {
    const out: any = super.close(callback);
    __h2CloseIdleHttp1(this);
    __h2CloseSessions(this);
    return out;
  }
  closeIdleConnections(): void { __h2CloseIdleHttp1(this); }
}

(Http2SecureServer.prototype as any)[captureRejectionSymbol] = __h2ServerRejection;

function __h2CreateServer(options?: any, handler?: any): any {
  if (__h2IsFn(options)) return new Http2Server({}, options);
  return new Http2Server(options, handler);
}

function __h2CreateSecureServer(options?: any, handler?: any): any {
  return new Http2SecureServer(options, handler);
}

function __h2Connect(target: any, opts?: any, cb?: any): any {
  let options: any = opts;
  let listener: any = cb;
  if (__h2IsFn(options)) {
    listener = options;
    options = undefined;
  }
  __h2AssertObject(options, "options");
  options = { ...options };
  __h2AssertObject(options.settings, "options.settings");
  const authority: any = typeof target === "string" ? new URL(target) : target;
  if (authority === null || typeof authority !== "object" || Array.isArray(authority)) {
    throw new ERR_INVALID_ARG_TYPE("authority", ["string", "Object", "URL"], target);
  }
  const protocol: string = String(authority.protocol || options.protocol || "https:");
  const given: any = authority.port;
  const port: any = given !== undefined && given !== null && given !== "" ? given : protocol === "http:" ? 80 : 443;
  let host = "localhost";
  if (authority.hostname) {
    host = String(authority.hostname);
    if (host.charAt(0) === "[") host = host.slice(1, -1);
  } else if (authority.host) {
    host = String(authority.host);
  }
  let socket: any = undefined;
  if (__h2IsFn(options.createConnection)) {
    socket = options.createConnection(authority, options);
  } else if (protocol === "http:") {
    socket = __node_net.connect({ port: String(port), host: host, ...options });
  } else if (protocol === "https:") {
    socket = __node_tls.connect(port, host, __h2InitTlsOptions(options, __netIsIP(host) !== 0 ? undefined : host));
  } else {
    throw new __H2Error("ERR_HTTP2_UNSUPPORTED_PROTOCOL", 'protocol "' + protocol + '" is unsupported.');
  }
  const session: any = new ClientHttp2Session(options, socket);
  const name: string = options.servername ? String(options.servername) : __netIsIP(host) === 6 ? "[" + host + "]" : host;
  session._h2.authority = name + ":" + String(port);
  session._h2.protocol = protocol;
  if (__h2IsFn(listener)) session.once("connect", listener);
  return session;
}

function __h2GetDefaultSettings(): any {
  const out: any = Object.create(null);
  const from: any = __h2DefaultSettings();
  for (const key of Object.keys(from)) out[key] = from[key];
  return out;
}

function __h2GetPackedSettings(settings?: any): any {
  __h2AssertObject(settings, "settings");
  __h2CheckSettings(settings);
  return __httpFromLatin1(__h2PackSettings(settings === undefined ? {} : settings));
}

function __h2GetUnpackedSettings(buf?: any, options?: any): any {
  if (!ArrayBuffer.isView(buf) || buf.length === undefined) {
    throw new ERR_INVALID_ARG_TYPE("buf", ["Buffer", "TypedArray"], buf);
  }
  if (Number(buf.length) % 6 !== 0) {
    throw new __H2RangeError("ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH", "Packed settings length must be a multiple of six");
  }
  const out: any = {};
  const names: any = { "1": "headerTableSize", "3": "maxConcurrentStreams", "4": "initialWindowSize", "5": "maxFrameSize" };
  for (let at = 0; at < Number(buf.length); at += 6) {
    const id = Number(buf[at]) * 256 + Number(buf[at + 1]);
    const value = Number(buf[at + 2]) * 16777216 + Number(buf[at + 3]) * 65536 + Number(buf[at + 4]) * 256 + Number(buf[at + 5]);
    const name: any = names[String(id)];
    if (name !== undefined) out[name] = value;
    else if (id === 2) out.enablePush = value !== 0;
    else if (id === 6) {
      out.maxHeaderListSize = value;
      out.maxHeaderSize = value;
    } else if (id === 8) out.enableConnectProtocol = value !== 0;
    else {
      if (out.customSettings === undefined) out.customSettings = {};
      out.customSettings[String(id)] = value;
    }
  }
  if (options !== undefined && options !== null && options.validate) __h2CheckSettings(out);
  return out;
}

function __h2PerformServerHandshake(socket: any, options?: any): any {
  return new ServerHttp2Session(__h2InitOptions(options === undefined ? {} : options), socket, undefined);
}

// `util.promisify(http2.connect)` resolves with the session once it connects.
{
  const connectFn: any = __h2Connect;
  connectFn[Symbol.for("nodejs.util.promisify.custom")] = function (authority: any, options?: any): any {
    return new Promise(function (resolve: any, reject: any): void {
      const session: any = __h2Connect(authority, options, function (): void {
        session.removeListener("error", reject);
        resolve(session);
      });
      session.once("error", reject);
    });
  };
}

const __node_http2: any = {
  connect: __h2Connect,
  constants: __h2Constants,
  createServer: __h2CreateServer,
  createSecureServer: __h2CreateSecureServer,
  getDefaultSettings: __h2GetDefaultSettings,
  getPackedSettings: __h2GetPackedSettings,
  getUnpackedSettings: __h2GetUnpackedSettings,
  performServerHandshake: __h2PerformServerHandshake,
  sensitiveHeaders: __h2Sensitive,
  Http2ServerRequest: Http2ServerRequest,
  Http2ServerResponse: Http2ServerResponse,
};

// Symbol-keyed methods go on the prototypes here, because a class computed key
// must be a well-known symbol the checker recognises (zun#31).
{
  const custom: any = Symbol.for("nodejs.util.inspect.custom");
  const rejection: any = Symbol.for("nodejs.rejection");
  (Http2Stream as any).prototype[custom] = function (depth: any, options: any, inspect: any): any {
    const self: any = this;
    if (typeof depth === "number" && depth < 0) return self;
    return "Http2Stream " + __node_util.format({
      id: self.id === undefined ? "<pending>" : self.id,
      closed: self.closed,
      destroyed: self.destroyed,
      state: self.state,
      readableState: self._readableState,
      writableState: self._writableState,
    });
  };
  (Http2Session as any).prototype[custom] = function (depth: any, options: any, inspect: any): any {
    const self: any = this;
    if (typeof depth === "number" && depth < 0) return self;
    return "Http2Session " + __node_util.format({
      type: self.type,
      closed: self.closed,
      destroyed: self.destroyed,
      state: self.state,
      localSettings: self.localSettings,
      remoteSettings: self.remoteSettings,
    });
  };
  (Http2Session as any).prototype[rejection] = function (err: any, event: any, ...args: any[]): void {
    const self: any = this;
    if (event === "stream") args[0].destroy(err);
    else self.destroy(err);
  };
  const serverRejection = function (err: any, event: any, ...args: any[]): void {
    if (event === "stream") {
      const stream: any = args[0];
      if (stream.sentHeaders) stream.destroy(err);
      else {
        stream.respond({ ":status": 500 });
        stream.end();
      }
      return;
    }
    if (event !== "request") return;
    const res: any = args[1];
    if (res.headersSent === true || res.finished === true) {
      res.destroy();
      return;
    }
    for (const name of res.getHeaderNames()) res.removeHeader(name);
    res.statusCode = 500;
    res.end("Internal Server Error");
  };
  (Http2Server as any).prototype[rejection] = serverRejection;
  (Http2SecureServer as any).prototype[rejection] = serverRejection;
}

// ---------------------------------------------------------------------------
// `--expose-internals`: what Node's own http2 tests reach for
// ---------------------------------------------------------------------------

const __node_internal_http2_core: any = {
  ServerHttp2Session: ServerHttp2Session,
  ClientHttp2Session: ClientHttp2Session,
};

const __node_internal_http2_util: any = {
  kSocket: __h2kSocket,
  NghttpError: __H2NghttpError,
  getAuthority: __h2Authority,
  assertIsObject: __h2AssertObject,
  assertIsArray(value: any, name: any, types?: any): void {
    if (value !== undefined && !Array.isArray(value)) {
      throw new ERR_INVALID_ARG_TYPE(name, types === undefined ? "Array" : types, value);
    }
  },
  assertWithinRange(name: any, value: any, min?: any, max?: any): void {
    __h2CheckRange(name, value, min === undefined ? 0 : min, max === undefined ? Infinity : max);
  },
  sessionName(type: any): string {
    return type === 0 ? "server" : type === 1 ? "client" : "<invalid>";
  },
  // The binding's own spelling of a header list: NUL-separated, flag last.
  buildNgHeaderString(headers: any): any {
    const fields: any[] = __h2BuildHeaders(headers, "any");
    let out = "";
    for (let i = 0; i < Number(fields.length); i += 3) {
      out += String(fields[i]) + "\0" + String(fields[i + 1]) + "\0" + (fields[i + 2] === true ? "\x01" : "\0");
    }
    return [out, Number(fields.length) / 3];
  },
  toHeaderObject(headers: any, sensitive?: any): any {
    const fields: any[] = [];
    for (let i = 0; i < Number(headers.length); i += 2) fields.push(headers[i], headers[i + 1], false);
    const out: any = __h2ToObject(fields);
    out[__h2Sensitive] = sensitive;
    return out;
  },
};

{
  const g: any = globalThis;
  g.__zunHttp2Binding = { constants: __h2Constants, nghttp2ErrorString: __h2Strerror, Http2Session: Http2Session, Http2Stream: Http2Stream };
}
