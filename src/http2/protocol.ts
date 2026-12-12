// The HTTP/2 framing layer (RFC 9113) under `node:http2`: what nghttp2 is to
// Node. It owns the frames, HPACK state, flow control and stream states, knows
// nothing of sockets or Node streams, and reports through a table of hooks.
// Bytes are latin1 strings, one code unit per byte, as in ../http/http.ts.

const __H2_PREFACE: string = "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";
const __H2_MAX_WINDOW: number = 2147483647;

// RFC 9113, section 7, indexed by code.
const __h2ErrorNames: string[] = [
  "NGHTTP2_NO_ERROR", "NGHTTP2_PROTOCOL_ERROR", "NGHTTP2_INTERNAL_ERROR", "NGHTTP2_FLOW_CONTROL_ERROR",
  "NGHTTP2_SETTINGS_TIMEOUT", "NGHTTP2_STREAM_CLOSED", "NGHTTP2_FRAME_SIZE_ERROR", "NGHTTP2_REFUSED_STREAM",
  "NGHTTP2_CANCEL", "NGHTTP2_COMPRESSION_ERROR", "NGHTTP2_CONNECT_ERROR", "NGHTTP2_ENHANCE_YOUR_CALM",
  "NGHTTP2_INADEQUATE_SECURITY", "NGHTTP2_HTTP_1_1_REQUIRED",
];

// nghttp2's library errors, which is what `error` reports.
const __H2_ERR_PROTO: number = -505;
const __H2_ERR_STREAM_CLOSED: number = -510;
const __H2_ERR_FRAME_SIZE: number = -522;
const __H2_ERR_HEADER_COMP: number = -523;
const __H2_ERR_FLOW_CONTROL: number = -524;
const __H2_ERR_BAD_MAGIC: number = -903;

function __h2U16(value: number): string {
  return String.fromCharCode(Math.floor(value / 256) % 256, value % 256);
}

function __h2U32(value: number): string {
  return __h2U16(Math.floor(value / 65536)) + __h2U16(value % 65536);
}

function __h2ReadU16(text: string, at: number): number {
  return Number(text.charCodeAt(at)) * 256 + Number(text.charCodeAt(at + 1));
}

function __h2ReadU32(text: string, at: number): number {
  return __h2ReadU16(text, at) * 65536 + __h2ReadU16(text, at + 2);
}

function __h2DefaultSettings(): any {
  return {
    headerTableSize: 4096,
    enablePush: true,
    initialWindowSize: 65535,
    maxFrameSize: 16384,
    maxConcurrentStreams: 4294967295,
    maxHeaderListSize: 65535,
    maxHeaderSize: 65535,
    enableConnectProtocol: false,
  };
}

function __h2OptionOr(value: any, fallback: number, min: number): number {
  return typeof value === "number" ? Math.max(min, Number(value)) : fallback;
}

// `hooks`: write(text), headers(id, category, flags, fields), data(id, text),
// end(id), streamClose(id, code), wantTrailers(id), settings(), goaway(code,
// lastId, opaque), ping(payload), altsvc(id, origin, value), origin(list),
// discard(), rejected(), frameError(id, type, code), error(errno, tooMany). Any of them may call back into this layer.
function __h2NewHandle(server: boolean, hooks: any, options: any): any {
  return {
    server: server,
    hooks: hooks,
    buf: "",
    preface: server ? __H2_PREFACE : "",
    gotSettings: false,
    enc: __h2NewTable(4096),
    dec: __h2NewTable(4096),
    local: __h2DefaultSettings(),
    remote: __h2DefaultSettings(),
    // SETTINGS and PING sent and not acknowledged yet, oldest first.
    settingsQueue: [],
    pings: [],
    maxPings: __h2OptionOr(options.maxOutstandingPings, 10, 0),
    maxSettings: __h2OptionOr(options.maxOutstandingSettings, 10, 1),
    maxPairs: __h2OptionOr(options.maxHeaderListPairs, 128, server ? 4 : 1),
    maxSendHeaders: __h2OptionOr(options.maxSendHeaderBlockLength, 65536, 0),
    // Pushed streams whose response has not begun.
    reserved: 0,
    maxReserved: __h2OptionOr(options.maxReservedRemoteStreams, 200, 0),
    invalid: 0,
    maxInvalid: __h2OptionOr(options.maxSessionInvalidFrames, 1000, 0),
    goawayLast: 4294967295,
    // Entries accepted in one SETTINGS frame.
    maxEntries: __h2OptionOr(options.maxSettings, 32, 1),
    strictSpace: options.strictFieldWhitespaceValidation !== false,
    remoteCustom: options.remoteCustomSettings === undefined ? [] : options.remoteCustomSettings,
    sendWindow: 65535,
    recvWindow: 65535,
    localWindow: 65535,
    unacked: 0,
    nextId: server ? 2 : 1,
    lastPeerId: 0,
    // Streams over our limit are refused as soon as it is sent, acknowledged or not.
    pendingMaxStreams: 4294967295,
    streams: new Map(),
    // The header block being continued: { id, flags, text, promised }.
    block: null,
    dead: false,
    // For the performance timeline.
    framesSent: 0,
    framesReceived: 0,
    streamCount: 0,
    streamTime: 0,
    maxOpen: 0,
    pingRtt: 0,
  };
}

function __h2Frame(h: any, type: number, flags: number, id: number, payload: string): void {
  if (h.dead === true) return;
  h.framesSent = Number(h.framesSent) + 1;
  const n = Number(payload.length);
  const head: string = String.fromCharCode(Math.floor(n / 65536), Math.floor(n / 256) % 256, n % 256, type, flags);
  h.hooks.write(head + __h2U32(id) + payload);
}

function __h2NewStream(h: any, id: number): any {
  const r: any = {
    id: id,
    sendWindow: Number(h.remote.initialWindowSize),
    recvWindow: Number(h.local.initialWindowSize),
    unacked: 0,
    // The stream is being read: what arrives is consumed at once.
    reading: false,
    // Queued DATA: { view, size, offset, done }. Views rather than text, because
    // a slice of a long string costs its whole length in this engine.
    queue: [],
    shutdown: null,
    // The queue ends the stream, though its shutdown was not asked for yet.
    endsWithQueue: false,
    trailers: false,
    trailersAsked: false,
    sentHeaders: false,
    sentEnd: false,
    gotHeaders: false,
    gotEnd: false,
    closed: false,
    opened: performance.now(),
    firstHeader: 0,
    firstByte: 0,
    firstByteSent: 0,
    bytesSent: 0,
    bytesReceived: 0,
    head: false,
    // The header limit is the one in force when the stream opened.
    maxHeaderSize: Number(h.local.maxHeaderListSize),
    // Declared content-length still owed by the peer, or -1.
    expect: -1,
  };
  h.streams.set(id, r);
  h.streamCount = Number(h.streamCount) + 1;
  h.maxOpen = Math.max(Number(h.maxOpen), Number(h.streams.size));
  return r;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

function __h2SendSettings(h: any, settings: any, done: any): boolean {
  if (Number(h.settingsQueue.length) >= Number(h.maxSettings)) return false;
  h.settingsQueue.push({ settings: settings, done: done, at: Date.now() });
  // Custom settings are ours to define, so they hold without an acknowledgement.
  if (settings.customSettings) h.local.customSettings = settings.customSettings;
  if (settings.maxConcurrentStreams !== undefined) h.pendingMaxStreams = Number(settings.maxConcurrentStreams);
  __h2Frame(h, 4, 0, 0, __h2PackSettings(settings));
  return true;
}

// The SETTINGS payload, in the order Node packs it.
function __h2PackSettings(settings: any): string {
  const pairs: any[] = [
    [1, settings.headerTableSize],
    [2, settings.enablePush === undefined ? undefined : settings.enablePush === true ? 1 : 0],
    [3, settings.maxConcurrentStreams],
    [4, settings.initialWindowSize],
    [5, settings.maxFrameSize],
    [6, settings.maxHeaderSize === undefined ? settings.maxHeaderListSize : settings.maxHeaderSize],
    [8, settings.enableConnectProtocol === undefined ? undefined : settings.enableConnectProtocol === true ? 1 : 0],
  ];
  const custom: any = settings.customSettings;
  if (custom !== undefined && custom !== null) {
    for (const key of Object.keys(custom)) pairs.push([Number(key), custom[key]]);
  }
  let out = "";
  for (const pair of pairs) {
    if (pair[1] !== undefined) out += __h2U16(Number(pair[0])) + __h2U32(Number(pair[1]));
  }
  return out;
}

function __h2SendHeaders(h: any, r: any, fields: any[], end: boolean): void {
  // Over the limit the frame is reported instead of sent.
  let size = 0;
  for (const field of fields) size += typeof field === "string" ? Number(field.length) : 0;
  if (size > Number(h.maxSendHeaders)) {
    h.hooks.frameError(r.id, 1, 6);
    return;
  }
  r.sentHeaders = true;
  if (end) r.sentEnd = true;
  __h2SendBlock(h, 1, end ? 1 : 0, Number(r.id), "", __h2EncodeHeaders(h.enc, fields));
  if (end) __h2ShutdownDone(h, r);
}

// A header block as HEADERS/PUSH_PROMISE plus as many CONTINUATIONs as needed.
function __h2SendBlock(h: any, type: number, flags: number, id: number, prefix: string, block: string): void {
  const max = Number(h.remote.maxFrameSize);
  const total = Number(block.length);
  let at = max - Number(prefix.length);
  if (total <= at) {
    __h2Frame(h, type, flags + 4, id, prefix + block);
    return;
  }
  __h2Frame(h, type, flags, id, prefix + block.slice(0, at));
  while (at < total) {
    __h2Frame(h, 9, at + max >= total ? 4 : 0, id, block.slice(at, at + max));
    at += max;
  }
}

// `views` are byte views; `done` runs once the last of them is on its way. The
// caller pumps, once it knows whether this was the last write.
function __h2SendData(h: any, r: any, views: any[], done: any): void {
  if (r.closed === true || r.sentEnd === true) {
    done();
    return;
  }
  const count = Number(views.length);
  for (let i = 0; i < count; i++) {
    r.queue.push({ view: views[i], size: Number(views[i].length), offset: 0, done: i === count - 1 ? done : null });
  }
}

// No more DATA: END_STREAM goes out after what is queued, or the trailers do.
function __h2Shutdown(h: any, r: any, done: any): void {
  if (r.closed === true || r.sentEnd === true) {
    done();
    return;
  }
  r.shutdown = done;
  __h2Pump(h);
}

// Write what the windows allow, one frame per stream per round so that streams
// share the connection window.
function __h2Pump(h: any): void {
  let progress = true;
  while (progress && h.dead !== true) {
    progress = false;
    const open: any[] = Array.from(h.streams.values());
    for (const r of open) {
      if (__h2PumpStream(h, r)) progress = true;
    }
  }
}

function __h2PumpStream(h: any, r: any): boolean {
  if (r.closed === true || r.sentEnd === true || r.sentHeaders !== true) return false;
  if (Number(r.queue.length) > 0) {
    // As much of the queue as one frame and the windows hold.
    const window = Math.max(0, Math.min(Number(r.sendWindow), Number(h.sendWindow)));
    let room = Math.min(Number(h.remote.maxFrameSize), window);
    const parts: string[] = [];
    const finished: any[] = [];
    let size = 0;
    while (Number(r.queue.length) > 0) {
      const entry: any = r.queue[0];
      const from = Number(entry.offset);
      const take = Math.min(room, Number(entry.size) - from);
      if (take > 0) parts.push(__httpLatin1(entry.view.subarray(from, from + take)));
      entry.offset = from + take;
      room -= take;
      size += take;
      if (Number(entry.offset) < Number(entry.size)) break;
      finished.push(entry);
      r.queue.shift();
    }
    if (size === 0 && Number(finished.length) === 0) return false;
    const last = Number(r.queue.length) === 0 && (r.shutdown !== null || r.endsWithQueue === true) && r.trailers !== true;
    if (last) r.sentEnd = true;
    if (Number(r.firstByteSent) === 0) r.firstByteSent = performance.now() - Number(r.opened);
    r.bytesSent = Number(r.bytesSent) + size;
    r.sendWindow = Number(r.sendWindow) - size;
    h.sendWindow = Number(h.sendWindow) - size;
    if (size > 0 || last) __h2Frame(h, 0, last ? 1 : 0, Number(r.id), parts.join(""));
    for (const entry of finished) if (entry.done !== null) entry.done();
    if (last) __h2ShutdownDone(h, r);
    return true;
  }
  if (r.shutdown === null) return false;
  if (r.trailers === true) {
    if (r.trailersAsked === true) return false;
    r.trailersAsked = true;
    h.hooks.wantTrailers(r.id);
    const done: any = r.shutdown;
    r.shutdown = null;
    done();
    return true;
  }
  r.sentEnd = true;
  __h2Frame(h, 0, 1, Number(r.id), "");
  __h2ShutdownDone(h, r);
  return true;
}

function __h2ShutdownDone(h: any, r: any): void {
  const done: any = r.shutdown;
  r.shutdown = null;
  if (done !== null) done();
  __h2MaybeClosed(h, r);
}

function __h2SendTrailers(h: any, r: any, fields: any[]): void {
  if (r.closed === true || r.sentEnd === true) return;
  r.trailers = false;
  if (Number(fields.length) > 0) {
    __h2SendHeaders(h, r, fields, true);
    return;
  }
  r.sentEnd = true;
  __h2Frame(h, 0, 1, Number(r.id), "");
  __h2MaybeClosed(h, r);
}

function __h2SendReset(h: any, r: any, code: number): void {
  if (r.closed === true) return;
  // What was written before the reset still goes out, as far as it fits.
  while (Number(r.queue.length) > 0 && __h2PumpStream(h, r)) continue;
  if (r.closed === true) return;
  __h2Frame(h, 3, 0, Number(r.id), __h2U32(code));
  __h2CloseStream(h, r, code);
}

function __h2SendGoaway(h: any, code: number, lastId: number, opaque: string): void {
  __h2Frame(h, 7, 0, 0, __h2U32(lastId > 0 ? lastId : Number(h.lastPeerId)) + __h2U32(code) + opaque);
}

function __h2SendPing(h: any, payload: string, done: any): boolean {
  if (Number(h.pings.length) >= Number(h.maxPings)) return false;
  h.pings.push({ payload: payload, done: done, at: performance.now() });
  __h2Frame(h, 6, 0, 0, payload);
  return true;
}

// The reader took what it was given: return the credit (section 6.9.1).
function __h2Consume(h: any, r: any): void {
  const owed = Number(r.unacked);
  r.unacked = 0;
  if (h.dead === true || owed === 0 || r.closed === true || r.gotEnd === true) return;
  r.recvWindow = Number(r.recvWindow) + owed;
  __h2Frame(h, 8, 0, Number(r.id), __h2U32(owed));
}

function __h2SetLocalWindow(h: any, size: number): void {
  const delta = size - Number(h.localWindow);
  h.localWindow = size;
  if (delta <= 0) return;
  h.recvWindow = Number(h.recvWindow) + delta;
  __h2Frame(h, 8, 0, 0, __h2U32(delta));
}

// ---------------------------------------------------------------------------
// Stream states
// ---------------------------------------------------------------------------

// An idle stream id is one neither side has opened yet.
function __h2IsIdle(h: any, id: number): boolean {
  const peers = id % 2 === (h.server === true ? 1 : 0);
  return peers ? id > Number(h.lastPeerId) : id >= Number(h.nextId);
}

function __h2MaybeClosed(h: any, r: any): void {
  if (r.sentEnd === true && r.gotEnd === true) __h2CloseStream(h, r, 0);
}

function __h2CloseStream(h: any, r: any, code: number): void {
  if (r.closed === true) return;
  r.closed = true;
  h.streams.delete(r.id);
  const queue: any[] = r.queue;
  r.queue = [];
  for (const entry of queue) if (entry.done !== null) entry.done();
  const shutdown: any = r.shutdown;
  r.shutdown = null;
  if (shutdown !== null) shutdown();
  process.nextTick(function (): void {
    h.hooks.streamClose(r.id, code);
  });
}

// ---------------------------------------------------------------------------
// Receiving
// ---------------------------------------------------------------------------

// A connection error: GOAWAY, and the session is told with nghttp2's number.
function __h2Fatal(h: any, code: number, errno: number): void {
  if (h.dead === true) return;
  // What is queued and not on its way yet is moot, as in nghttp2.
  h.hooks.discard();
  __h2SendGoaway(h, code, 0, "");
  h.dead = true;
  h.hooks.error(errno);
}

function __h2ProtocolError(h: any): void {
  __h2Fatal(h, 1, __H2_ERR_PROTO);
}

function __h2SizeError(h: any): void {
  __h2Fatal(h, 6, __H2_ERR_FRAME_SIZE);
}

function __h2Receive(h: any, text: string): void {
  h.buf = h.buf + text;
  if (Number(h.preface.length) > 0) {
    const n = Math.min(Number(h.preface.length), Number(h.buf.length));
    if (h.preface.slice(0, n) !== h.buf.slice(0, n)) {
      h.dead = true;
      h.hooks.error(__H2_ERR_BAD_MAGIC);
      return;
    }
    h.preface = h.preface.slice(n);
    h.buf = h.buf.slice(n);
    if (Number(h.preface.length) > 0) return;
  }
  // The buffer is local while frames are dispatched: a hook may re-enter.
  const buf: string = h.buf;
  const total = Number(buf.length);
  let at = 0;
  while (h.dead !== true && total - at >= 9) {
    const length = Number(buf.charCodeAt(at)) * 65536 + __h2ReadU16(buf, at + 1);
    if (length > Number(h.local.maxFrameSize)) {
      __h2SizeError(h);
      return;
    }
    if (total - at < 9 + length) break;
    const type = Number(buf.charCodeAt(at + 3));
    const flags = Number(buf.charCodeAt(at + 4));
    const id = __h2ReadU32(buf, at + 5) % 2147483648;
    const payload: string = buf.slice(at + 9, at + 9 + length);
    at += 9 + length;
    __h2OnFrame(h, type, flags, id, payload);
  }
  h.buf = buf.slice(at);
}

function __h2OnFrame(h: any, type: number, flags: number, id: number, raw: string): void {
  h.framesReceived = Number(h.framesReceived) + 1;
  if (h.block !== null) {
    // Nothing may interleave with a header block.
    if (type !== 9 || id !== Number(h.block.id)) {
      __h2ProtocolError(h);
      return;
    }
    h.block.text = h.block.text + raw;
    if ((flags & 4) !== 0) __h2OnBlock(h);
    return;
  }
  if (h.gotSettings !== true && type !== 4) {
    __h2ProtocolError(h);
    return;
  }
  let payload: string = raw;
  if ((type === 0 || type === 1 || type === 5) && (flags & 8) !== 0) {
    const pad = Number(raw.length) > 0 ? Number(raw.charCodeAt(0)) : 0;
    if (pad >= Number(raw.length)) {
      __h2ProtocolError(h);
      return;
    }
    payload = raw.slice(1, Number(raw.length) - pad);
  }
  if (type === 0) __h2OnData(h, flags, id, payload, Number(raw.length));
  else if (type === 1) {
    if (id === 0) {
      __h2ProtocolError(h);
      return;
    }
    h.block = { id: id, flags: flags, text: (flags & 32) !== 0 ? payload.slice(5) : payload, promised: 0 };
    if ((flags & 4) !== 0) __h2OnBlock(h);
  } else if (type === 3) __h2OnReset(h, id, payload);
  else if (type === 4) __h2OnSettings(h, flags, payload);
  else if (type === 5) {
    if (h.server === true || id === 0 || Number(payload.length) < 4) {
      __h2ProtocolError(h);
      return;
    }
    h.block = { id: id, flags: flags, text: payload.slice(4), promised: __h2ReadU32(payload, 0) % 2147483648 };
    if ((flags & 4) !== 0) __h2OnBlock(h);
  } else if (type === 6) __h2OnPing(h, flags, id, payload);
  else if (type === 7) __h2OnGoaway(h, payload);
  else if (type === 8) __h2OnWindowUpdate(h, id, payload);
  else if (type === 9) __h2ProtocolError(h);
  else if (type === 10 && h.server !== true && Number(payload.length) >= 2) {
    const n = __h2ReadU16(payload, 0);
    const origin: string = payload.slice(2, 2 + n);
    // An origin belongs to stream 0 and only there (RFC 7838, section 4).
    if ((id === 0) !== (origin === "") && (id === 0 || h.streams.has(id))) h.hooks.altsvc(id, origin, payload.slice(2 + n));
  } else if (type === 12 && h.server !== true && id === 0) {
    const list: string[] = [];
    let at = 0;
    while (at + 2 <= Number(payload.length)) {
      const n = __h2ReadU16(payload, at);
      list.push(payload.slice(at + 2, at + 2 + n));
      at += 2 + n;
    }
    h.hooks.origin(list);
  }
}

function __h2OnReset(h: any, id: number, payload: string): void {
  if (id === 0 || __h2IsIdle(h, id)) {
    __h2ProtocolError(h);
    return;
  }
  if (Number(payload.length) !== 4) {
    __h2SizeError(h);
    return;
  }
  const r: any = h.streams.get(id);
  if (r !== undefined) __h2CloseStream(h, r, __h2ReadU32(payload, 0));
}

function __h2OnPing(h: any, flags: number, id: number, payload: string): void {
  if (id !== 0) {
    __h2ProtocolError(h);
    return;
  }
  if (Number(payload.length) !== 8) {
    __h2SizeError(h);
    return;
  }
  if ((flags & 1) === 0) {
    __h2Frame(h, 6, 1, 0, payload);
    h.hooks.ping(payload);
    return;
  }
  const sent: any = h.pings.shift();
  if (sent === undefined) __h2ProtocolError(h);
  else {
    h.pingRtt = performance.now() - Number(sent.at);
    sent.done(true, h.pingRtt, payload);
  }
}

function __h2OnGoaway(h: any, payload: string): void {
  if (Number(payload.length) < 8) {
    __h2SizeError(h);
    return;
  }
  const last = __h2ReadU32(payload, 0) % 2147483648;
  // It names one of our streams, and never a later one than before.
  if ((last > 0 && last % 2 === (h.server === true ? 1 : 0)) || last > Number(h.goawayLast)) {
    __h2ProtocolError(h);
    return;
  }
  h.goawayLast = last;
  // Streams of ours the peer never processed are refused.
  const open: any[] = Array.from(h.streams.values());
  for (const r of open) {
    if (Number(r.id) > last && Number(r.id) % 2 === (h.server === true ? 0 : 1)) __h2CloseStream(h, r, 7);
  }
  h.hooks.goaway(__h2ReadU32(payload, 4), last, payload.slice(8));
}

function __h2OnData(h: any, flags: number, id: number, payload: string, size: number): void {
  if (id === 0) {
    __h2ProtocolError(h);
    return;
  }
  h.recvWindow = Number(h.recvWindow) - size;
  if (Number(h.recvWindow) < 0) {
    __h2Fatal(h, 3, __H2_ERR_FLOW_CONTROL);
    return;
  }
  // The connection window is returned as the bytes arrive; the stream window is
  // the reader's backpressure.
  h.unacked = Number(h.unacked) + size;
  if (Number(h.unacked) * 2 >= Number(h.localWindow)) {
    h.recvWindow = Number(h.recvWindow) + Number(h.unacked);
    __h2Frame(h, 8, 0, 0, __h2U32(Number(h.unacked)));
    h.unacked = 0;
  }
  const r: any = h.streams.get(id);
  if (r === undefined) {
    if (__h2IsIdle(h, id)) __h2ProtocolError(h);
    return;
  }
  if (r.gotEnd === true) {
    __h2SendReset(h, r, 5);
    return;
  }
  r.recvWindow = Number(r.recvWindow) - size;
  if (Number(r.recvWindow) < 0) {
    __h2SendReset(h, r, 3);
    return;
  }
  const end = (flags & 1) !== 0;
  if (size === 0 && !end) {
    // Legal and pointless: Node counts them against `maxSessionInvalidFrames`.
    h.invalid = Number(h.invalid) + 1;
    if (Number(h.invalid) > Number(h.maxInvalid)) {
      __h2SendGoaway(h, 11, 0, "");
      h.dead = true;
      h.hooks.error(__H2_ERR_PROTO, true);
    }
    return;
  }
  if (Number(r.expect) >= 0) {
    r.expect = Number(r.expect) - Number(payload.length);
    if (Number(r.expect) < 0 || (end && Number(r.expect) !== 0)) {
      __h2SendReset(h, r, 1);
      return;
    }
  }
  if (Number(r.firstByte) === 0) r.firstByte = performance.now() - Number(r.opened);
  r.bytesReceived = Number(r.bytesReceived) + Number(payload.length);
  r.unacked = Number(r.unacked) + size;
  if (end) r.gotEnd = true;
  if (Number(payload.length) > 0) h.hooks.data(id, payload);
  if (end) {
    h.hooks.end(id);
    __h2MaybeClosed(h, r);
  }
}

function __h2OnWindowUpdate(h: any, id: number, payload: string): void {
  if (Number(payload.length) !== 4) {
    __h2SizeError(h);
    return;
  }
  const delta = __h2ReadU32(payload, 0) % 2147483648;
  if (id === 0) {
    h.sendWindow = Number(h.sendWindow) + delta;
    if (delta === 0) __h2ProtocolError(h);
    else if (Number(h.sendWindow) > __H2_MAX_WINDOW) __h2Fatal(h, 3, __H2_ERR_FLOW_CONTROL);
  } else {
    const r: any = h.streams.get(id);
    if (r === undefined) {
      if (__h2IsIdle(h, id)) __h2ProtocolError(h);
      return;
    }
    r.sendWindow = Number(r.sendWindow) + delta;
    if (delta === 0) __h2SendReset(h, r, 1);
    else if (Number(r.sendWindow) > __H2_MAX_WINDOW) __h2SendReset(h, r, 3);
  }
  __h2Pump(h);
}

function __h2OnSettings(h: any, flags: number, payload: string): void {
  if (Number(payload.length) % 6 !== 0 || ((flags & 1) !== 0 && Number(payload.length) !== 0)) {
    __h2SizeError(h);
    return;
  }
  if ((flags & 1) !== 0) {
    const sent: any = h.settingsQueue.shift();
    if (sent === undefined) {
      __h2ProtocolError(h);
      return;
    }
    __h2ApplyLocal(h, sent.settings);
    sent.done(true, Date.now() - Number(sent.at));
    return;
  }
  if (Number(payload.length) / 6 > Number(h.maxEntries)) {
    __h2Fatal(h, 11, __H2_ERR_PROTO);
    return;
  }
  h.gotSettings = true;
  const s: any = h.remote;
  for (let at = 0; at < Number(payload.length); at += 6) {
    const id = __h2ReadU16(payload, at);
    const value = __h2ReadU32(payload, at + 2);
    // RFC 8441: once offered, extended CONNECT cannot be withdrawn.
    if ((id === 8 && (value > 1 || (value === 0 && s.enableConnectProtocol === true))) || (id === 2 && value > 1) || (id === 5 && (value < 16384 || value > 16777215))) {
      __h2ProtocolError(h);
      return;
    }
    if (id === 4 && value > __H2_MAX_WINDOW) {
      __h2Fatal(h, 3, __H2_ERR_FLOW_CONTROL);
      return;
    }
    if (id === 1) {
      s.headerTableSize = value;
      __h2EncoderResize(h.enc, value);
    } else if (id === 2) s.enablePush = value === 1;
    else if (id === 3) s.maxConcurrentStreams = value;
    else if (id === 4) {
      const delta = value - Number(s.initialWindowSize);
      s.initialWindowSize = value;
      const open: any[] = Array.from(h.streams.values());
      for (const r of open) r.sendWindow = Number(r.sendWindow) + delta;
    } else if (id === 5) s.maxFrameSize = value;
    else if (id === 6) {
      s.maxHeaderListSize = value;
      s.maxHeaderSize = value;
    } else if (id === 8) s.enableConnectProtocol = value === 1;
    else if (h.remoteCustom.includes(id)) {
      if (s.customSettings === undefined) s.customSettings = {};
      s.customSettings[String(id)] = value;
    }
  }
  __h2Frame(h, 4, 1, 0, "");
  h.hooks.settings();
  __h2Pump(h);
}

// Our SETTINGS take effect when the peer acknowledges them.
function __h2ApplyLocal(h: any, settings: any): void {
  const s: any = h.local;
  for (const key of Object.keys(settings)) {
    const value: any = settings[key];
    if (value === undefined) continue;
    if (key === "initialWindowSize") {
      const delta = Number(value) - Number(s.initialWindowSize);
      const open: any[] = Array.from(h.streams.values());
      for (const r of open) r.recvWindow = Number(r.recvWindow) + delta;
    }
    if (key === "headerTableSize") {
      h.dec.limit = Number(value);
      if (Number(h.dec.max) > Number(value)) {
        h.dec.max = Number(value);
        __h2Evict(h.dec, Number(value));
      }
    }
    if (key === "maxHeaderSize") s.maxHeaderListSize = value;
    if (key === "maxHeaderListSize" && settings.maxHeaderSize === undefined) s.maxHeaderSize = value;
    s[key] = value;
  }
}

// A complete header block. Categories are nghttp2's: 0 request, 1 response,
// 2 push response, 3 anything after those.
function __h2OnBlock(h: any): void {
  const b: any = h.block;
  h.block = null;
  const decoded: any = __h2DecodeHeaders(h.dec, String(b.text));
  if (decoded === null) {
    __h2Fatal(h, 9, __H2_ERR_HEADER_COMP);
    return;
  }
  const fields: any[] = __h2UsableFields(h, decoded);
  const flags = Number(b.flags);
  const end = (flags & 1) !== 0;
  const id = Number(b.id);
  if (Number(b.promised) !== 0) {
    const promised = Number(b.promised);
    if (h.local.enablePush !== true || promised % 2 !== 0 || promised <= Number(h.lastPeerId)) {
      __h2ProtocolError(h);
      return;
    }
    h.lastPeerId = promised;
    if (Number(h.reserved) >= Number(h.maxReserved)) {
      __h2Frame(h, 3, 0, promised, __h2U32(8));
      return;
    }
    h.reserved = Number(h.reserved) + 1;
    const pushed: any = __h2NewStream(h, promised);
    pushed.sentHeaders = true;
    pushed.sentEnd = true;
    h.hooks.headers(promised, 0, flags & 4, fields);
    return;
  }
  let r: any = h.streams.get(id);
  let category = 3;
  if (r === undefined) {
    if (h.server !== true || id % 2 === 0) {
      // A block may still arrive for a stream that was just reset.
      if (h.server === true || __h2IsIdle(h, id)) __h2ProtocolError(h);
      return;
    }
    if (id <= Number(h.lastPeerId)) {
      __h2Fatal(h, 5, __H2_ERR_STREAM_CLOSED);
      return;
    }
    h.lastPeerId = id;
    if (Number(h.streams.size) >= Number(h.pendingMaxStreams)) {
      __h2Frame(h, 3, 0, id, __h2U32(7));
      h.hooks.rejected();
      return;
    }
    r = __h2NewStream(h, id);
    category = 0;
  } else if (r.gotEnd === true) {
    __h2SendReset(h, r, 5);
    return;
  } else if (r.gotHeaders !== true) {
    category = id % 2 === 0 ? 2 : 1;
    if (category === 2) h.reserved = Number(h.reserved) - 1;
  }
  const verdict = __h2CheckFields(h, r, fields, category, end);
  if (verdict !== 0) {
    if (category !== 0) {
      __h2SendReset(h, r, verdict);
      return;
    }
    r.closed = true;
    h.streams.delete(id);
    __h2Frame(h, 3, 0, id, __h2U32(verdict));
    h.hooks.rejected();
    return;
  }
  if (end) r.gotEnd = true;
  if (Number(r.firstHeader) === 0) r.firstHeader = performance.now() - Number(r.opened);
  h.hooks.headers(id, category, flags & 5, fields);
  if (end) {
    h.hooks.end(id);
    __h2MaybeClosed(h, r);
  }
}

// `nghttp2_check_path`: no control character, space or DEL.
function __h2PathOk(path: string): boolean {
  for (let i = 0; i < Number(path.length); i++) {
    const c = Number(path.charCodeAt(i));
    if (c <= 32 || c === 127) return false;
  }
  return true;
}

// nghttp2 ignores a regular field whose name or value holds an octet that is
// not allowed, instead of failing the message over it.
function __h2UsableFields(h: any, fields: any[]): any[] {
  const out: any[] = [];
  for (let i = 0; i < Number(fields.length); i += 3) {
    const name: string = String(fields[i]);
    const value: string = String(fields[i + 1]);
    if (name.charAt(0) !== ":") {
      if (name === "" || !__httpCheckIsToken(name) || __httpInvalidHeaderChar(value)) continue;
      if (h.strictSpace === true && value !== "") {
        const first: string = value.charAt(0);
        const last: string = value.charAt(Number(value.length) - 1);
        if (first === " " || first === "\t" || last === " " || last === "\t") continue;
      }
    }
    out.push(fields[i], fields[i + 1], fields[i + 2]);
  }
  return out;
}

// HTTP messaging rules (RFC 9113, section 8), the subset nghttp2 enforces: the
// error code to reset the stream with, or 0.
function __h2CheckFields(h: any, r: any, fields: any[], category: number, end: boolean): number {
  const n = Number(fields.length);
  if (n / 3 > Number(h.maxPairs)) return 11;
  let size = 0;
  let regular = false;
  let status = 0;
  const seen: any = {};
  for (let i = 0; i < n; i += 3) {
    const name: string = String(fields[i]);
    const value: string = String(fields[i + 1]);
    size += Number(name.length) + Number(value.length) + 32;
    if (name === "" || name !== name.toLowerCase()) return 1;
    if (name.charAt(0) === ":") {
      if (regular || seen[name] !== undefined || category === 3) return 1;
      seen[name] = value;
      if (name === ":status") status = Number(value);
      continue;
    }
    regular = true;
    if (__h2ConnectionOnly.has(name) || (name === "te" && value.toLowerCase() !== "trailers")) return 1;
    if (name === "content-length" && category !== 3) {
      const length = Number(value);
      if (value === "" || !Number.isInteger(length) || length < 0) return 1;
      r.expect = length;
    }
  }
  if (size > Number(r.maxHeaderSize)) return 11;
  if (category === 0) {
    const method: any = seen[":method"];
    if (method === undefined || status !== 0) return 1;
    const tunnel = method === "CONNECT" && seen[":protocol"] === undefined;
    const path: any = seen[":path"];
    if (tunnel ? path !== undefined || seen[":scheme"] !== undefined : !path || seen[":scheme"] === undefined) return 1;
    if (path !== undefined && !__h2PathOk(String(path))) return 1;
    if (end && Number(r.expect) > 0) return 1;
    r.gotHeaders = true;
  } else if (category !== 3) {
    if (status === 0 || seen[":method"] !== undefined) return 1;
    // An informational response leaves the final one still to come.
    if (status >= 200) r.gotHeaders = true;
    if (end || status < 200 || status === 204 || status === 304 || r.head === true) r.expect = -1;
  } else if (!end) {
    return 1;
  }
  return 0;
}
