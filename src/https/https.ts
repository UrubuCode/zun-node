// node:https — the Node-shaped `https` module: `node:http` over `node:tls`.
//
// Behavior is defined by Node.js 25's `lib/https.js` (MIT, Copyright Joyent,
// Inc. and other Node contributors) and measured against Node's own
// `test/parallel/test-https-*.js` (see ../../test/https/).
//
// Everything HTTP is `src/http/http.ts`; this file only changes where the
// bytes go:
//
//   * `Agent` is http's `Agent` with `defaultPort` 443, `protocol` 'https:',
//     a `createConnection` that is `tls.connect`, and Node's longer pool key
//     (every TLS option that changes the connection is part of it).
//   * `request`/`get` are http's `ClientRequest` with `_defaultAgent` set to
//     this module's global agent, which is how `lib/https.js` reuses it.
//   * `Server` is http's server whose `'connection'` sockets are wrapped in a
//     server-side `TLSSocket`; the HTTP connection is attached on
//     `'secureConnection'`, as Node's `https.Server` does.

class __HttpsAgent extends Agent {
  maxCachedSessions: any = 100;
  _sessionCache: any = null;

  constructor(options?: any) {
    super(options);
    this.defaultPort = 443;
    this.protocol = "https:";
    const opts: any = options === undefined || options === null ? {} : options;
    this.maxCachedSessions = opts.maxCachedSessions === undefined ? 100 : opts.maxCachedSessions;
    this._sessionCache = { map: {}, list: [] };
  }

  createConnection(port?: any, host?: any, options?: any): any {
    return __httpsCreateConnection(this, port, host, options);
  }

  getName(options?: any): any {
    return __httpsAgentGetName(options);
  }

  _getSession(key: any): any {
    return this._sessionCache.map[key];
  }

  _cacheSession(key: any, session: any): void {
    if (this.maxCachedSessions === 0) return;
    const cache: any = this._sessionCache;
    if (cache.map[key]) {
      cache.map[key] = session;
      return;
    }
    if (cache.list.length >= this.maxCachedSessions) delete cache.map[cache.list.shift()];
    cache.list.push(key);
    cache.map[key] = session;
  }

  _evictSession(key: any): void {
    const index: number = this._sessionCache.list.indexOf(key);
    if (index === -1) return;
    this._sessionCache.list.splice(index, 1);
    delete this._sessionCache.map[key];
  }
}

// The SNI name a request sends: `servername`, else the `Host` header's host,
// else `host` -- and none for an IP literal.
function __httpsServername(options: any): any {
  if (options.servername !== undefined && options.servername !== null) return options.servername;
  let host: string = options.host === undefined || options.host === null ? "localhost" : String(options.host);
  const headers: any = options.headers;
  if (headers !== undefined && headers !== null && !Array.isArray(headers) && typeof headers.host === "string") {
    host = String(headers.host);
    if (host.charAt(0) === "[") {
      const close: number = Number(host.indexOf("]"));
      host = close === -1 ? host.slice(1) : host.slice(1, close);
    } else {
      const colon: number = Number(host.indexOf(":"));
      if (colon !== -1) host = host.slice(0, colon);
    }
  }
  if (__netIsIP(host) !== 0) return "";
  return host;
}

// `Agent#createConnection(port[, host][, options])` or `(options)`, normalized
// as `lib/https.js` does: the caller's object is copied, never mutated, and a
// bare `port`/`host` wins over the same field in `options`.
function __httpsCreateConnection(agent: any, port: any, host: any, options: any): any {
  let opts: any = null;
  if (port !== null && typeof port === "object") {
    opts = __httpLikeMerge(port, null);
  } else if (host !== null && typeof host === "object") {
    opts = __httpLikeMerge(host, null);
  } else if (options === null || options === undefined || typeof options !== "object") {
    opts = {};
  } else {
    opts = __httpLikeMerge(options, null);
  }
  if (typeof port === "number") opts.port = port;
  if (typeof host === "string") opts.host = host;
  if (opts.servername === undefined || opts.servername === null) opts.servername = __httpsServername(opts);
  if (opts.servername === "") delete opts.servername;
  const key: any = opts._agentKey;
  if (!key) return __tlsConnect(opts, undefined, undefined, undefined);
  if (opts.session === undefined) {
    const session: any = agent._getSession(key);
    if (session) opts.session = session;
  }
  const socket: any = __tlsConnect(opts, undefined, undefined, undefined);
  socket.on("session", (session: any): void => agent._cacheSession(key, session));
  // A connection that failed takes its session with it.
  socket.once("close", (err: any): void => {
    if (err) agent._evictSession(key);
  });
  return socket;
}

function __httpsAgentGetName(options?: any): any {
  const o: any = options === undefined || options === null ? {} : options;
  let name: string = o.host !== undefined && o.host !== null && o.host !== "" ? String(o.host) : "localhost";
  name = name + ":";
  if (o.port) name = name + String(o.port);
  name = name + ":";
  if (o.localAddress) name = name + String(o.localAddress);
  if (o.family === 4 || o.family === 6) name = name + ":" + String(o.family);
  if (o.socketPath) name = name + ":" + String(o.socketPath);
  name = name + ":";
  if (o.ca) name = name + String(o.ca);
  name = name + ":";
  if (o.cert) name = name + String(o.cert);
  name = name + ":";
  if (o.clientCertEngine) name = name + String(o.clientCertEngine);
  name = name + ":";
  if (o.ciphers) name = name + String(o.ciphers);
  name = name + ":";
  if (o.key) name = name + String(o.key);
  name = name + ":";
  if (o.pfx) name = name + String(o.pfx);
  name = name + ":";
  if (o.rejectUnauthorized !== undefined) name = name + String(o.rejectUnauthorized);
  name = name + ":";
  if (o.servername && o.servername !== o.host) name = name + String(o.servername);
  name = name + ":";
  if (o.minVersion) name = name + String(o.minVersion);
  name = name + ":";
  if (o.maxVersion) name = name + String(o.maxVersion);
  name = name + ":";
  if (o.secureProtocol) name = name + String(o.secureProtocol);
  name = name + ":";
  if (o.crl) name = name + String(o.crl);
  name = name + ":";
  if (o.honorCipherOrder !== undefined) name = name + String(o.honorCipherOrder);
  name = name + ":";
  if (o.ecdhCurve) name = name + String(o.ecdhCurve);
  name = name + ":";
  if (o.dhparam) name = name + String(o.dhparam);
  name = name + ":";
  if (o.secureOptions !== undefined) name = name + String(o.secureOptions);
  name = name + ":";
  if (o.sessionIdContext) name = name + String(o.sessionIdContext);
  name = name + ":";
  if (o.sigalgs) name = name + JSON.stringify(o.sigalgs);
  name = name + ":";
  if (o.privateKeyIdentifier) name = name + String(o.privateKeyIdentifier);
  name = name + ":";
  if (o.privateKeyEngine) name = name + String(o.privateKeyEngine);
  return name;
}

let __httpsGlobalAgent: any = null;

function __httpsDefaultAgent(): any {
  if (__httpsGlobalAgent === null) {
    __httpsGlobalAgent = new __HttpsAgent({ keepAlive: true, scheduling: "lifo", timeout: 5000 });
  }
  return __httpsGlobalAgent;
}

// `https.request(input[, options][, cb])`, as `lib/https.js` reduces it.
function __httpsRequest(...args: any[]): any {
  let options: any = {};
  const internal: any = __webRequire("internal/url");
  if (typeof args[0] === "string") options = internal.urlToHttpOptions(new (internal.URL)(args.shift()));
  else if (internal.isURL(args[0])) options = internal.urlToHttpOptions(args.shift());
  if (args[0] && typeof args[0] !== "function") options = Object.assign(options, args.shift());
  options._defaultAgent = __httpsDefaultAgent();
  return new ClientRequest(options, args[0]);
}

function __httpsGet(input?: any, options?: any, cb?: any): any {
  const req: any = __httpsRequest(input, options, cb);
  req.end();
  return req;
}

// `lib/https.js`' Server: a TLS server whose connections speak HTTP.
class __HttpsServer extends __TlsServer {
  timeout: any = 0;
  maxHeadersCount: any = null;
  httpAllowHalfOpen: any = false;

  constructor(options?: any, requestListener?: any) {
    let opts: any = options;
    let listener: any = requestListener;
    if (typeof opts === "function") {
      listener = opts;
      opts = {};
    } else if (opts === undefined || opts === null) {
      opts = {};
    } else if (typeof opts !== "object" || Array.isArray(opts)) {
      throw new ERR_INVALID_ARG_TYPE("options", "Object", options);
    }
    const tlsOpts: any = Object.assign({ noDelay: true }, opts);
    // 'http/1.1' is only offered when neither ALPN option is given.
    if (!tlsOpts.ALPNProtocols && !tlsOpts.ALPNCallback) tlsOpts.ALPNProtocols = ["http/1.1"];
    super(tlsOpts, undefined);
    const self: any = this;
    __httpWebServer.storeHTTPOptions.call(self, opts);
    this.on("secureConnection", (socket: any): void => __httpServerAttach(self, socket));
    if (listener) this.on("request", listener);
    this.on("tlsClientError", (err: any, conn: any): void => {
      if (!self.emit("clientError", err, conn)) conn.destroy(err);
    });
    this.on("listening", (): void => __httpWebServer.setupConnectionsTracking.call(self));
  }

  closeAllConnections(): void {
    __HttpServer.prototype.closeAllConnections.call(this);
  }

  closeIdleConnections(): void {
    __HttpServer.prototype.closeIdleConnections.call(this);
  }

  setTimeout(msecs: any, callback?: any): any {
    return __HttpServer.prototype.setTimeout.call(this, msecs, callback);
  }

  close(callback?: any): any {
    __httpWebServer.httpServerPreClose(this);
    return super.close(callback);
  }
}

function __httpsCreateServer(options?: any, listener?: any): any {
  return new __HttpsServer(options, listener);
}

const __node_https: any = {
  Agent: __HttpsAgent,
  Server(options?: any, listener?: any): any {
    return __httpsCreateServer(options, listener);
  },
  createServer(options?: any, listener?: any): any {
    return __httpsCreateServer(options, listener);
  },
  request(input?: any, options?: any, cb?: any): any {
    return __httpsRequest(input, options, cb);
  },
  get(input?: any, options?: any, cb?: any): any {
    return __httpsGet(input, options, cb);
  },
  get globalAgent(): any {
    return __httpsDefaultAgent();
  },
  set globalAgent(value: any) {
    __httpsGlobalAgent = value;
  },
};
