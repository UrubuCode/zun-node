// ---------------------------------------------------------------------------
// Agent (`lib/_http_agent.js`)
// ---------------------------------------------------------------------------
//
// The socket pool. `sockets[name]` are the sockets with a request on them,
// `freeSockets[name]` the idle keep-alive ones, `requests[name]` the requests
// waiting for a slot; `name` is `host:port:localAddress[:family]`.

function __httpMerge(a: any, b: any): any {
  const out: any = {};
  if (a !== undefined && a !== null) {
    const ka: string[] = Object.keys(a);
    for (const key of ka) out[key] = a[key];
  }
  if (b !== undefined && b !== null) {
    const kb: string[] = Object.keys(b);
    for (const key of kb) out[key] = b[key];
  }
  return out;
}

// A pooled socket that fails while nobody uses it is simply discarded.
function __httpFreeSocketError(this: any): void {
  const socket: any = this;
  socket.destroy();
  socket.emit("agentRemove");
}

class Agent extends EventEmitter {
  defaultPort: any = 80;
  protocol: any = "http:";
  options: any = null;
  requests: any = null;
  sockets: any = null;
  freeSockets: any = null;
  keepAliveMsecs: any = 1000;
  keepAlive: any = false;
  maxSockets: any = Infinity;
  maxFreeSockets: any = 256;
  scheduling: any = "lifo";
  maxTotalSockets: any = Infinity;
  totalSocketCount: any = 0;
  agentKeepAliveTimeoutBuffer: any = 1000;
  static defaultMaxSockets: any = Infinity;

  constructor(options?: any) {
    super();
    const opts: any = __httpMerge(options, null);
    this.options = opts;
    this.defaultPort = opts.defaultPort || 80;
    this.protocol = opts.protocol || "http:";
    if (opts.noDelay === undefined) opts.noDelay = true;
    // Don't confuse net and make it think that we're connecting to a pipe.
    opts.path = null;
    this.requests = Object.create(null);
    this.sockets = Object.create(null);
    this.freeSockets = Object.create(null);
    this.keepAliveMsecs = opts.keepAliveMsecs || 1000;
    this.keepAlive = opts.keepAlive || false;
    this.maxSockets = opts.maxSockets || Agent.defaultMaxSockets;
    this.maxFreeSockets = opts.maxFreeSockets || 256;
    this.scheduling = opts.scheduling || "lifo";
    this.maxTotalSockets = opts.maxTotalSockets;
    const buffer: any = opts.agentKeepAliveTimeoutBuffer;
    this.agentKeepAliveTimeoutBuffer = typeof buffer === "number" && buffer >= 0 && Number.isFinite(buffer) ? buffer : 1000;
    if (this.scheduling !== "fifo" && this.scheduling !== "lifo") {
      throw new ERR_INVALID_ARG_VALUE("scheduling", this.scheduling, "must be one of: 'fifo', 'lifo'");
    }
    if (this.maxTotalSockets !== undefined) {
      const most: any = this.maxTotalSockets;
      if (typeof most !== "number") throw new ERR_INVALID_ARG_TYPE("maxTotalSockets", "number", most);
      if (Number.isNaN(most) || most < 1) throw new ERR_OUT_OF_RANGE("maxTotalSockets", ">= 1", most);
    } else {
      this.maxTotalSockets = Infinity;
    }
    const self: any = this;
    this.on("free", function (socket: any, opt: any): void {
      __httpAgentOnFree(self, socket, opt);
    });
    // Keylog events are only asked of the sockets once somebody listens.
    const watch: any = function (name: any): void {
      if (name !== "keylog") return;
      self.removeListener("newListener", watch);
      self.__httpOnKeylog = function (this: any, line: any): void {
        self.emit("keylog", line, this);
      };
      for (const list of Object.values(self.sockets) as any[]) {
        for (const socket of list) socket.on("keylog", self.__httpOnKeylog);
      }
    };
    this.on("newListener", watch);
  }

  // Set by the 'newListener' watch above.
  __httpOnKeylog: any = undefined;

  createConnection(options?: any, callback?: any): any {
    return __netConnect(options, undefined, undefined, undefined);
  }

  getName(options?: any): any {
    const o: any = options === undefined || options === null ? {} : options;
    let name: string = String(o.host || "localhost") + ":";
    if (o.port) name += String(o.port);
    name += ":";
    if (o.localAddress) name += String(o.localAddress);
    if (o.family === 4 || o.family === 6) name += ":" + String(o.family);
    if (o.socketPath) name += ":" + String(o.socketPath);
    return name;
  }

  addRequest(req: any, options?: any, port?: any, localAddress?: any): void {
    __httpAgentAddRequest(this, req, options, port, localAddress);
  }

  createSocket(req: any, options: any, cb: any): void {
    __httpAgentCreateSocket(this, req, options, cb);
  }

  keepSocketAlive(socket: any): any {
    socket.setKeepAlive(true, this.keepAliveMsecs);
    socket.unref();
    let idle: any = this.options.timeout || 0;
    let keep: boolean = true;
    const res: any = socket._httpMessage ? socket._httpMessage.res : undefined;
    const hint: any = res ? /^timeout=(\d+)/.exec(String(res.headers["keep-alive"])) : null;
    if (hint !== null) {
      // The timer runs out before the announced timeout, which makes an
      // ECONNRESET less likely.
      const announced: number = Math.max(0, parseInt(hint[1], 10) * 1000 - Number(this.agentKeepAliveTimeoutBuffer));
      if (announced === 0) keep = false;
      else if (announced < idle) idle = announced;
    }
    if (socket.timeout !== idle && !(socket.timeout === undefined && idle === 0)) socket.setTimeout(idle);
    return keep;
  }

  reuseSocket(socket: any, req: any): void {
    socket.removeListener("error", __httpFreeSocketError);
    req.reusedSocket = true;
    socket.ref();
  }

  removeSocket(s: any, options?: any): void {
    __httpAgentRemoveSocket(this, s, options);
  }

  destroy(): void {
    for (const group of [this.freeSockets, this.sockets] as any[]) {
      for (const name of Object.keys(group)) {
        for (const socket of group[name].slice()) socket.destroy();
      }
    }
  }
}

function __httpSetRequestSocket(agent: any, req: any, socket: any): void {
  req.onSocket(socket);
  const agentTimeout: any = agent.options.timeout || 0;
  if (req.timeout === undefined || req.timeout === agentTimeout) return;
  socket.setTimeout(req.timeout);
}

// The SNI name a request sends: `servername`, else the `Host` header's host,
// else `host` -- and none for an IP literal.
function __httpServerName(options: any, req: any): void {
  if (options.servername || options.servername === "") return;
  let name: any = options.host;
  const header: any = typeof req.getHeader === "function" ? req.getHeader("host") : undefined;
  if (header) {
    if (typeof header !== "string") throw new ERR_INVALID_ARG_TYPE("options.headers.host", "string", header);
    if (header.charAt(0) === "[") {
      const close: number = header.indexOf("]");
      name = close === -1 ? header : header.substring(1, close);
    } else {
      name = header.split(":")[0];
    }
  }
  options.servername = name !== undefined && name !== null && __netIsIP(String(name)) !== 0 ? "" : name;
}

function __httpAgentAddRequest(agent: any, req: any, opts: any, port: any, localAddress: any): void {
  let options: any = opts;
  if (typeof options === "string") options = { host: options, port: port, localAddress: localAddress };
  // Here the agent options will override per-request options.
  options = __httpMerge(options, agent.options);
  if (options.socketPath) options.path = options.socketPath;
  __httpServerName(options, req);
  const name: string = agent.getName(options);
  if (agent.sockets[name] === undefined) agent.sockets[name] = [];
  const free: any = agent.freeSockets[name];
  let socket: any = undefined;
  if (free !== undefined) {
    while (free.length > 0 && free[0].destroyed === true) free.shift();
    socket = agent.scheduling === "fifo" ? free.shift() : free.pop();
    if (free.length === 0) delete agent.freeSockets[name];
  }
  const inUse: number = (free === undefined ? 0 : Number(free.length)) + Number(agent.sockets[name].length);
  if (socket) {
    agent.reuseSocket(socket, req);
    __httpSetRequestSocket(agent, req, socket);
    agent.sockets[name].push(socket);
  } else if (inUse < agent.maxSockets && agent.totalSocketCount < agent.maxTotalSockets) {
    agent.createSocket(req, options, function (err: any, made: any): void {
      if (err) req.onSocket(made, err);
      else __httpSetRequestSocket(agent, req, made);
    });
  } else {
    // Over the limit: the request waits, with what it takes to make its socket
    // and with the async context it was made in.
    req._agentOptions = options;
    req._agentContext = __asyncCapture("QueuedRequest", req);
    if (agent.requests[name] === undefined) agent.requests[name] = [];
    agent.requests[name].push(req);
  }
}

function __httpAgentCreateSocket(agent: any, req: any, opts: any, cb: any): void {
  const options: any = __httpMerge(opts, agent.options);
  if (options.socketPath) options.path = options.socketPath;
  __httpServerName(options, req);
  const timeout: any = req.timeout || agent.options.timeout || undefined;
  if (timeout) options.timeout = timeout;
  const name: string = agent.getName(options);
  options._agentKey = name;
  options.encoding = null;
  let called: boolean = false;
  const oncreate: any = function (err: any, s: any): void {
    if (called) return;
    called = true;
    if (err) {
      cb(err);
      return;
    }
    if (agent.sockets[name] === undefined) agent.sockets[name] = [];
    agent.sockets[name].push(s);
    agent.totalSocketCount = Number(agent.totalSocketCount) + 1;
    __httpAgentInstall(agent, s, options);
    cb(null, s);
  };
  if (agent.keepAlive) {
    options.keepAlive = agent.keepAlive;
    options.keepAliveInitialDelay = agent.keepAliveMsecs;
  }
  const made: any = agent.createConnection(options, oncreate);
  if (made) oncreate(null, made);
}

function __httpAgentInstall(agent: any, s: any, options: any): void {
  const onFree: any = function (): void {
    agent.emit("free", s, options);
  };
  // The only place where sockets get removed from the agent: every error of a
  // socket ends in a close.
  const onClose: any = function (): void {
    agent.totalSocketCount = Number(agent.totalSocketCount) - 1;
    agent.removeSocket(s, options);
  };
  const onTimeout: any = function (): void {
    for (const list of Object.values(agent.freeSockets) as any[]) {
      if (list.includes(s)) {
        s.destroy();
        return;
      }
    }
  };
  // An upgrade takes the socket out of the pool for good.
  const onRemove: any = function (): void {
    agent.totalSocketCount = Number(agent.totalSocketCount) - 1;
    agent.removeSocket(s, options);
    s.removeListener("close", onClose);
    s.removeListener("free", onFree);
    s.removeListener("timeout", onTimeout);
    s.removeListener("agentRemove", onRemove);
  };
  s.on("free", onFree);
  s.on("close", onClose);
  s.on("timeout", onTimeout);
  s.on("agentRemove", onRemove);
  if (agent.__httpOnKeylog !== undefined) s.on("keylog", agent.__httpOnKeylog);
}

function __httpAgentOnFree(agent: any, socket: any, options: any): void {
  const name: string = agent.getName(options);
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const waiting: any = agent.requests[name];
  if (waiting !== undefined && waiting.length > 0) {
    const next: any = waiting.shift();
    const context: any = next._agentContext;
    next._agentContext = undefined;
    if (context !== undefined && context !== null) {
      __evCall(__asyncScope.run, [context, (): void => __httpSetRequestSocket(agent, next, socket)]);
    } else {
      __httpSetRequestSocket(agent, next, socket);
    }
    if (waiting.length === 0) delete agent.requests[name];
    return;
  }
  // With nobody waiting it joins the free sockets, if it may.
  const req: any = socket._httpMessage;
  if (!req || !req.shouldKeepAlive || !agent.keepAlive) {
    socket.destroy();
    return;
  }
  const free: any = agent.freeSockets[name] || [];
  let count: number = Number(free.length);
  if (agent.sockets[name] !== undefined) count += Number(agent.sockets[name].length);
  if (
    agent.totalSocketCount > agent.maxTotalSockets ||
    count > agent.maxSockets ||
    free.length >= agent.maxFreeSockets ||
    !agent.keepSocketAlive(socket)
  ) {
    socket.destroy();
    return;
  }
  agent.freeSockets[name] = free;
  socket._httpMessage = null;
  agent.removeSocket(socket, options);
  socket.once("error", __httpFreeSocketError);
  free.push(socket);
}

function __httpAgentRemoveSocket(agent: any, s: any, given: any): void {
  let options: any = given;
  const name: string = agent.getName(options);
  // One that was destroyed leaves the free sockets too.
  const sets: any[] = s.writable ? [agent.sockets] : [agent.sockets, agent.freeSockets];
  for (const set of sets) {
    const list: any = set[name];
    if (list === undefined) continue;
    const at: number = list.indexOf(s);
    if (at === -1) continue;
    list.splice(at, 1);
    if (list.length === 0) delete set[name];
  }
  let req: any = undefined;
  const waiting: any = agent.requests[name];
  if (waiting !== undefined && waiting.length > 0) {
    req = waiting[0];
  } else {
    // A request to somewhere else may have been waiting for the total to drop.
    for (const other of Object.keys(agent.requests)) {
      if (agent.sockets[other] !== undefined && agent.sockets[other].length > 0) break;
      req = agent.requests[other][0];
      options = req._agentOptions;
      break;
    }
  }
  if (req === undefined || !options) return;
  req._agentOptions = undefined;
  agent.createSocket(req, options, function (err: any, made: any): void {
    if (err) {
      req.onSocket(null, err);
      return;
    }
    made.emit("free");
  });
}

let __httpGlobalAgent: any = null;

function __httpDefaultAgent(): any {
  if (__httpGlobalAgent === null) {
    __httpGlobalAgent = new Agent({ keepAlive: true, scheduling: "lifo", timeout: 5000 });
  }
  return __httpGlobalAgent;
}

function __httpIsUrlObject(value: any): boolean {
  return (
    __httpIsObj(value) &&
    typeof value.href === "string" &&
    typeof value.protocol === "string" &&
    typeof value.hostname === "string" &&
    typeof value.pathname === "string" &&
    // Node's `isURL`: a legacy `url.parse()` object has `path` and `auth`
    // (possibly `null`), so it is read as a plain options object instead.
    value.path === undefined &&
    value.auth === undefined
  );
}
