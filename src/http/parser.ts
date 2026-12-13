// node:http — the Node-shaped `http` module, in Zun TypeScript over `node:net`
// and `node:stream`.
//
// Behavior is defined by Node.js 25: the module is measured against Node's own
// `test/parallel/test-http-*.js` files (see ../../test/http/). The shapes follow
// Node's `lib/_http_common.js`, `_http_incoming.js`, `_http_outgoing.js`,
// `_http_server.js`, `_http_client.js` and `_http_agent.js` (MIT, Copyright
// Joyent, Inc. and other Node contributors): the header-storage rules, the
// implicit-header logic (Content-Length vs chunked vs close), the keep-alive
// decision, the 100-continue handshake, the agent's socket pool, and the error
// codes and messages.
//
// ---------------------------------------------------------------------------
// Where this module sits
// ---------------------------------------------------------------------------
//
// Node parses HTTP with llhttp, a C state machine. There is no such thing here,
// and no syscall to add: the parser is a small incremental HTTP/1.1 state
// machine written in TypeScript (`__httpParse`), fed with the bytes a `net.Socket`
// delivers. It reads the start line, the header block, and then one of four body
// framings — none, `Content-Length`, `Transfer-Encoding: chunked` (with
// trailers), or "until the connection closes" (a response with neither). A
// message that completes resets the machine, which is what keep-alive and
// pipelining are.
//
// Bytes are kept as a *latin1 string* between the socket and the parser. HTTP
// framing is 7-bit ASCII and a body is opaque octets; latin1 maps one byte to one
// code unit in both directions, so slicing the string at byte offsets and turning
// a slice back into a `Buffer` is exact. Body bytes are never decoded as text
// here.
//
// There is deliberately no `src/http/*.rs`: everything http needs from the
// kernel is a socket, and `net` already owns that.
//
// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------
//
// One bundle is one Zun program, so every top-level name is shared with `net`,
// `stream` and `events`. `net` already declares `Server` and `Socket`; the http
// classes are therefore `__HttpServer` and so on internally and are published
// under Node's names on the module object only.
//
// Engine workarounds are the ones `src/net/net.ts` documents (zun#1, #3, #13,
// #17, #19, #37, #38, #58): `any` locals, `Number(x.length)`, object-literal
// methods as callbacks, stream hooks through `__sSetOptFn`, side-state in plain
// objects instead of function-typed class fields.

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const __HTTP_METHODS: string[] = [
  "ACL", "BIND", "CHECKOUT", "CONNECT", "COPY", "DELETE", "GET", "HEAD", "LINK",
  "LOCK", "M-SEARCH", "MERGE", "MKACTIVITY", "MKCALENDAR", "MKCOL", "MOVE",
  "NOTIFY", "OPTIONS", "PATCH", "POST", "PROPFIND", "PROPPATCH", "PURGE", "PUT",
  "QUERY", "REBIND", "REPORT", "SEARCH", "SOURCE", "SUBSCRIBE", "TRACE", "UNBIND",
  "UNLINK", "UNLOCK", "UNSUBSCRIBE",
];

const __HTTP_STATUS_CODES: any = {
  "100": "Continue",
  "101": "Switching Protocols",
  "102": "Processing",
  "103": "Early Hints",
  "200": "OK",
  "201": "Created",
  "202": "Accepted",
  "203": "Non-Authoritative Information",
  "204": "No Content",
  "205": "Reset Content",
  "206": "Partial Content",
  "207": "Multi-Status",
  "208": "Already Reported",
  "226": "IM Used",
  "300": "Multiple Choices",
  "301": "Moved Permanently",
  "302": "Found",
  "303": "See Other",
  "304": "Not Modified",
  "305": "Use Proxy",
  "307": "Temporary Redirect",
  "308": "Permanent Redirect",
  "400": "Bad Request",
  "401": "Unauthorized",
  "402": "Payment Required",
  "403": "Forbidden",
  "404": "Not Found",
  "405": "Method Not Allowed",
  "406": "Not Acceptable",
  "407": "Proxy Authentication Required",
  "408": "Request Timeout",
  "409": "Conflict",
  "410": "Gone",
  "411": "Length Required",
  "412": "Precondition Failed",
  "413": "Payload Too Large",
  "414": "URI Too Long",
  "415": "Unsupported Media Type",
  "416": "Range Not Satisfiable",
  "417": "Expectation Failed",
  "418": "I'm a Teapot",
  "421": "Misdirected Request",
  "422": "Unprocessable Entity",
  "423": "Locked",
  "424": "Failed Dependency",
  "425": "Too Early",
  "426": "Upgrade Required",
  "428": "Precondition Required",
  "429": "Too Many Requests",
  "431": "Request Header Fields Too Large",
  "451": "Unavailable For Legal Reasons",
  "500": "Internal Server Error",
  "501": "Not Implemented",
  "502": "Bad Gateway",
  "503": "Service Unavailable",
  "504": "Gateway Timeout",
  "505": "HTTP Version Not Supported",
  "506": "Variant Also Negotiates",
  "507": "Insufficient Storage",
  "508": "Loop Detected",
  "509": "Bandwidth Limit Exceeded",
  "510": "Not Extended",
  "511": "Network Authentication Required",
};

// `http.maxHeaderSize`, the `--max-http-header-size` default.
const __HTTP_MAX_HEADER_SIZE: number = 16384;

// `--insecure-http-parser`: every parser is lenient unless an option says
// otherwise. The `zun` CLI has no Node flags, so it is read from
// `NODE_OPTIONS` and the engine's option vector, as `dns` reads its order.
const __httpInsecureDefault: boolean = __httpNodeFlag("--insecure-http-parser");

function __httpNodeFlag(flag: string): boolean {
  const raw: any = __processEnvGet("NODE_OPTIONS");
  if (typeof raw === "string" && raw !== "") {
    for (const word of raw.split(" ")) if (word === flag) return true;
  }
  for (const word of process.execArgv) if (String(word) === flag) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function __httpIsFn(value: any): boolean {
  return __evIsFn(value);
}

function __httpIsObj(value: any): boolean {
  return value !== null && typeof value === "object";
}

function __httpInvoke(fn: any, args: any[]): any {
  if (fn === undefined || fn === null) return undefined;
  return __evCall(fn, args);
}

function __httpTick(fn: any, a?: any, b?: any): void {
  if (fn === undefined || fn === null) return;
  if (b !== undefined) {
    __processNextTick(fn, a, b);
  } else if (a !== undefined) {
    __processNextTick(fn, a);
  } else {
    __processNextTick(fn);
  }
}

function __httpTruthy(value: any): boolean {
  if (value === undefined || value === null) return false;
  return value ? true : false;
}

function __httpLower(text: any): string {
  return String(text).toLowerCase();
}

function __httpCc(text: string, index: number): number {
  if (index < 0 || index >= Number(text.length)) return -1;
  return Number(text.charCodeAt(index));
}

// A string's byte length, as it would go on the wire.
function __httpByteLen(chunk: any, encoding: any): number {
  if (typeof chunk === "string") {
    const text: string = chunk;
    let name: string = encoding === undefined || encoding === null ? "utf8" : String(encoding);
    if (name === "" || name === "buffer") name = "utf8";
    return Number(Buffer.byteLength(text, name));
  }
  const view: Buffer = chunk;
  return Number(view.length);
}

// A chunk as a `Buffer`, whatever the caller handed in.
function __httpToBuffer(chunk: any, encoding: any): Buffer {
  if (typeof chunk === "string") {
    const text: string = chunk;
    let name: string = encoding === undefined || encoding === null ? "utf8" : String(encoding);
    if (name === "" || name === "buffer") name = "utf8";
    return Buffer.from(text, name);
  }
  const view: Buffer = chunk;
  return view;
}

function __httpLatin1(chunk: any): string {
  const view: Buffer = chunk;
  return view.toString("latin1");
}

function __httpFromLatin1(text: string): Buffer {
  return Buffer.from(text, "latin1");
}

// A Node `Buffer`/`Uint8Array`-like argument, as opposed to a string.
function __httpIsBytes(value: any): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return false;
  if (typeof value !== "object") return false;
  return ArrayBuffer.isView(value);
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

class __HttpError extends NodeError {
  constructor(code: string, message: string) {
    super(code, message);
  }
}

class __HttpTypeError extends NodeTypeError {
  constructor(code: string, message: string) {
    super(code, message);
  }
}

class __HttpRangeError extends NodeRangeError {
  constructor(code: string, message: string) {
    super(code, message);
  }
}

// A transport-level error: the fields Node's `uvException` and llhttp errors
// carry. Declared up front for the reason every error class here declares its
// `code` (zun#37).
class __HttpSocketError extends NodeError {
  syscall: any = undefined;
  reason: any = undefined;
  bytesParsed: any = undefined;
  rawPacket: any = undefined;
  constructor(code: string, message: string) {
    super(code, message);
  }
}

// Node's `connResetException`: a plain `Error`, whose constructor the corpus
// reads (test-http-client-close-event.js).
function __httpConnReset(message: string): any {
  const err: any = new Error(message);
  err.code = "ECONNRESET";
  return err;
}

// `ERR_INVALID_HTTP_TOKEN`, `Header name must be a valid HTTP token ["x"]`.
function __httpBadToken(label: string, value: any): any {
  return new __HttpTypeError(
    "ERR_INVALID_HTTP_TOKEN",
    label + ' must be a valid HTTP token ["' + __httpShow(value) + '"]',
  );
}

function __httpShow(value: any): string {
  if (typeof value === "string") return value;
  return __evInspect(value);
}

function __httpHeadersSent(action: string): any {
  return new __HttpError(
    "ERR_HTTP_HEADERS_SENT",
    "Cannot " + action + " headers after they are sent to the client",
  );
}

// ---------------------------------------------------------------------------
// Header validation (`lib/_http_common.js`)
// ---------------------------------------------------------------------------

// RFC 7230 `tchar`.
function __httpIsTokenChar(c: number): boolean {
  if (c >= 48 && c <= 57) return true; // 0-9
  if (c >= 65 && c <= 90) return true; // A-Z
  if (c >= 97 && c <= 122) return true; // a-z
  switch (c) {
    case 33: // !
    case 35: // #
    case 36: // $
    case 37: // %
    case 38: // &
    case 39: // '
    case 42: // *
    case 43: // +
    case 45: // -
    case 46: // .
    case 94: // ^
    case 95: // _
    case 96: // `
    case 124: // |
    case 126: // ~
      return true;
  }
  return false;
}

function __httpCheckIsToken(value: any): boolean {
  if (typeof value !== "string") return false;
  const text: string = value;
  const n: number = Number(text.length);
  if (n === 0) return false;
  let i = 0;
  while (i < n) {
    if (!__httpIsTokenChar(__httpCc(text, i))) return false;
    i = i + 1;
  }
  return true;
}

// `checkInvalidHeaderChar`: true when the value holds something illegal.
function __httpInvalidHeaderChar(value: string): boolean {
  const n: number = Number(value.length);
  let i = 0;
  while (i < n) {
    const c: number = __httpCc(value, i);
    if (c === 9) {
      i = i + 1;
      continue;
    }
    if (c < 32 || c === 127 || c > 255) return true;
    i = i + 1;
  }
  return false;
}

function __httpValidateHeaderName(name: any, label?: any): void {
  if (typeof name !== "string" || name === "" || !__httpCheckIsToken(name)) {
    const what: string = label === undefined || label === null ? "Header name" : String(label);
    throw __httpBadToken(what, name);
  }
}

function __httpValidateHeaderValue(name: any, value: any): void {
  if (value === undefined) {
    throw new __HttpTypeError(
      "ERR_HTTP_INVALID_HEADER_VALUE",
      'Invalid value "undefined" for header "' + String(name) + '"',
    );
  }
  if (__httpInvalidHeaderChar(String(value))) {
    throw new __HttpTypeError(
      "ERR_INVALID_CHAR",
      'Invalid character in header content ["' + String(name) + '"]',
    );
  }
}

// ---------------------------------------------------------------------------
// The parser
// ---------------------------------------------------------------------------
//
// One parser per connection direction. `kind` 0 reads requests, 1 reads
// responses. The state is a plain object; the consumer is a handler *object*
// with `headers`, `body`, `complete`, `error` methods (an object-literal method
// survives every path through an `any`, zun#17).
//
// States: 0 start line, 1 body by length, 2 chunk-size line, 3 chunk data,
// 4 chunk CRLF, 5 trailers, 6 body until close, 7 stopped (upgrade / error).

function __httpNewParser(kind: number, handler: any): any {
  return {
    kind: kind,
    handler: handler,
    buf: "",
    state: 0,
    remaining: 0,
    maxHeaderSize: __HTTP_MAX_HEADER_SIZE,
    // Client side: the response to a HEAD (or a 304) has no body whatever its
    // headers claim.
    skipBody: false,
    chunkedBody: false,
    // The pieces of the message in progress.
    trailers: [],
    consumed: 0,
    lenient: false,
    // Node's `parser.incoming`: the request being received or read.
    incoming: null,
    // The chunk handed to the last `__httpParse` (for errors' `rawPacket`).
    lastInput: "",
    errAt: -1,
  };
}

function __httpParserError(p: any, code: string, reason: string): void {
  p.state = 7;
  const err: any = new __HttpSocketError(code, "Parse Error: " + reason);
  err.reason = reason;
  // Node reports the chunk being executed and how far into it parsing got.
  const input: string = p.lastInput;
  let parsed: number = Number(input.length) - Number(p.buf.length);
  if (parsed < 0) parsed = 0;
  // An error found at a known byte of the buffer (llhttp stops just past it).
  if (Number(p.errAt) >= 0) parsed = parsed + Number(p.errAt);
  p.errAt = -1;
  err.bytesParsed = parsed;
  err.rawPacket = __httpFromLatin1(input);
  p.handler.error(err);
}

// Feed more bytes (as latin1) into the parser.
function __httpParse(p: any, input: string): void {
  if (Number(p.state) === 7) return;
  p.lastInput = input;
  p.buf = p.buf + input;
  __httpDrive(p);
}

// The chunks of a chunked body, walked by position and over bytes: the engine
// goes through a whole string to cut or search it, so doing that at every chunk
// costs the buffer's size each time. Answers whether there is more to drive.
function __httpDriveChunks(p: any): boolean {
  const buf: Buffer = __httpFromLatin1(p.buf);
  const have: number = Number(buf.length);
  let pos: number = 0;
  const leave = (more: boolean): boolean => {
    p.buf = pos >= have ? "" : buf.subarray(pos).toString("latin1");
    return more;
  };
  const fail = (code: string, reason: string): boolean => {
    leave(false);
    __httpParserError(p, code, reason);
    return false;
  };
  while (true) {
    const st: number = Number(p.state);
    if (st === 2) {
      // Node caps chunk extensions at 16 KiB (`kMaxChunkExtensionsSize`).
      const limit: number = Math.min(have, pos + 16386);
      let eol: number = pos;
      while (eol + 1 < limit && !(buf[eol] === 13 && buf[eol + 1] === 10)) eol++;
      if (eol + 1 >= limit) {
        if (have - pos > 16384) return fail("HPE_CHUNK_EXTENSIONS_OVERFLOW", "Chunk extensions overflow");
        return leave(false);
      }
      let line: string = buf.subarray(pos, eol).toString("latin1");
      if (line.indexOf("\r") >= 0 || line.indexOf("\n") >= 0) {
        // A bare CR or LF inside the size line (smuggling).
        return fail("HPE_LF_EXPECTED", "Expected LF after chunk size");
      }
      const semi: number = Number(line.indexOf(";"));
      if (semi >= 0) line = line.slice(0, semi);
      line = line.trim();
      if (line === "" || !__httpIsHex(line)) return fail("HPE_INVALID_CHUNK_SIZE", "Invalid character in chunk size");
      pos = eol + 2;
      const size: number = parseInt(line, 16);
      if (size === 0) {
        p.state = 5;
        p.trailers = [];
        return leave(true);
      }
      p.remaining = size;
      p.state = 3;
    } else if (st === 3) {
      if (pos >= have) return leave(false);
      const end: number = Math.min(have, pos + Number(p.remaining));
      const piece: Buffer = buf.subarray(pos, end);
      p.remaining = Number(p.remaining) - (end - pos);
      pos = end;
      p.handler.body(piece);
      if (Number(p.state) === 7) return leave(false);
      if (Number(p.remaining) === 0) p.state = 4;
    } else if (st === 4) {
      if (have - pos < 2) return leave(false);
      if (buf[pos] !== 13 || buf[pos + 1] !== 10) return fail("HPE_STRICT", "Expected LF after chunk data");
      pos = pos + 2;
      p.state = 2;
    } else {
      return leave(true);
    }
  }
}

function __httpDrive(p: any): void {
  while (true) {
    const st: number = Number(p.state);
    if (st === 7) return;
    if (st === 0) {
      if (!__httpParseHead(p)) return;
      continue;
    }
    const buf: string = p.buf;
    const have: number = Number(buf.length);
    if (st === 1) {
      if (have === 0) return;
      let take: number = Number(p.remaining);
      if (take > have) take = have;
      const slice: string = buf.slice(0, take);
      p.buf = buf.slice(take);
      p.remaining = Number(p.remaining) - take;
      p.handler.body(__httpFromLatin1(slice));
      if (Number(p.state) === 7) return;
      if (Number(p.remaining) === 0) __httpFinishMessage(p);
      continue;
    }
    if (st === 2 || st === 3 || st === 4) {
      if (!__httpDriveChunks(p)) return;
      continue;
    }
    if (st === 5) {
      const eol: number = Number(buf.indexOf("\r\n"));
      if (eol < 0) return;
      const line: string = buf.slice(0, eol);
      p.buf = buf.slice(eol + 2);
      if (line === "") {
        __httpFinishMessage(p);
        continue;
      }
      const colon: number = Number(line.indexOf(":"));
      if (colon <= 0) {
        __httpParserError(p, "HPE_INVALID_HEADER_TOKEN", "Invalid header token");
        return;
      }
      p.trailers.push(line.slice(0, colon));
      p.trailers.push(line.slice(colon + 1).trim());
      continue;
    }
    if (st === 6) {
      if (have === 0) return;
      p.buf = "";
      p.handler.body(__httpFromLatin1(buf));
      return;
    }
    return;
  }
}

function __httpIsHex(text: string): boolean {
  const n: number = Number(text.length);
  let i = 0;
  while (i < n) {
    const c: number = __httpCc(text, i);
    const ok: boolean =
      (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
    if (!ok) return false;
    i = i + 1;
  }
  return true;
}

// The message is complete: hand it over and rearm for the next one.
function __httpFinishMessage(p: any): void {
  const trailers: any = p.trailers;
  p.trailers = [];
  p.state = 0;
  p.skipBody = false;
  p.handler.complete(trailers);
}

// Parse a start line and the header block. Returns true when a message head was
// consumed and driving should continue.
function __httpParseHead(p: any): boolean {
  let buf: string = p.buf;
  // Empty lines before a start line are ignored (RFC 7230 3.5).
  while (buf.length >= 2 && buf.slice(0, 2) === "\r\n") {
    buf = buf.slice(2);
  }
  p.buf = buf;
  if (Number(buf.length) === 0) return false;
  // llhttp knows its methods and fails on the first byte that cannot start
  // one, without waiting for the rest of the head.
  if (Number(p.kind) === 0 && buf.slice(0, 3) === "PRI") {
    // The HTTP/2 connection preface. llhttp recognises it and stops after it.
    const preface = "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";
    const have = Math.min(Number(buf.length), Number(preface.length));
    if (buf.slice(0, have) === preface.slice(0, have)) {
      if (have < Number(preface.length)) return false;
      p.errAt = have;
      __httpParserError(p, "HPE_PAUSED_H2_UPGRADE", "Pause on PRI/Upgrade");
      return false;
    }
  }
  if (Number(p.kind) === 0 && !__httpMethodPrefixOk(buf)) {
    p.errAt = __httpMethodMatchLen(buf);
    __httpParserError(p, "HPE_INVALID_METHOD", "Invalid method encountered");
    return false;
  }
  if (Number(p.kind) === 1) {
    const n: number = Number(buf.length) < 5 ? Number(buf.length) : 5;
    if (buf.slice(0, n) !== "HTTP/".slice(0, n)) {
      __httpParserError(p, "HPE_INVALID_CONSTANT", "Expected HTTP/, RTSP/ or ICE/");
      return false;
    }
  }
  const end: number = Number(buf.indexOf("\r\n\r\n"));
  if (end < 0) {
    if (Number(buf.length) > Number(p.maxHeaderSize)) {
      __httpParserError(p, "HPE_HEADER_OVERFLOW", "Header overflow");
    }
    return false;
  }
  if (end + 4 > Number(p.maxHeaderSize)) {
    __httpParserError(p, "HPE_HEADER_OVERFLOW", "Header overflow");
    return false;
  }
  const head: string = buf.slice(0, end);
  p.buf = buf.slice(end + 4);
  const lines: string[] = head.split("\r\n");
  const first: string = lines[0];

  const info: any = {
    method: undefined,
    url: undefined,
    versionMajor: 1,
    versionMinor: 1,
    statusCode: 0,
    statusMessage: "",
    headers: [],
    shouldKeepAlive: true,
    upgrade: false,
  };

  if (Number(p.kind) === 0) {
    const sp1: number = Number(first.indexOf(" "));
    if (sp1 <= 0) {
      __httpParserError(p, "HPE_INVALID_METHOD", "Invalid method encountered");
      return false;
    }
    const method: string = first.slice(0, sp1);
    if (__HTTP_METHODS.indexOf(method) < 0) {
      __httpParserError(p, "HPE_INVALID_METHOD", "Invalid method encountered");
      return false;
    }
    const rest: string = first.slice(sp1 + 1);
    const sp2: number = Number(rest.lastIndexOf(" "));
    if (sp2 < 0) {
      __httpParserError(p, "HPE_INVALID_URL", "Invalid URL");
      return false;
    }
    const url: string = rest.slice(0, sp2);
    const version: string = rest.slice(sp2 + 1);
    if (url === "") {
      __httpParserError(p, "HPE_INVALID_URL", "Invalid URL");
      return false;
    }
    if (!__httpParseVersion(info, version)) {
      __httpParserError(p, "HPE_INVALID_VERSION", "Invalid HTTP version");
      return false;
    }
    info.method = method;
    info.url = url;
  } else {
    if (first.slice(0, 5) !== "HTTP/") {
      __httpParserError(p, "HPE_INVALID_CONSTANT", "Expected HTTP/, RTSP/ or ICE/");
      return false;
    }
    const sp1: number = Number(first.indexOf(" "));
    if (sp1 < 0) {
      __httpParserError(p, "HPE_INVALID_VERSION", "Invalid HTTP version");
      return false;
    }
    if (!__httpParseVersion(info, first.slice(0, sp1))) {
      __httpParserError(p, "HPE_INVALID_VERSION", "Invalid HTTP version");
      return false;
    }
    const rest: string = first.slice(sp1 + 1);
    const sp2: number = Number(rest.indexOf(" "));
    const codeText: string = sp2 < 0 ? rest : rest.slice(0, sp2);
    const code: number = parseInt(codeText, 10);
    if (Number.isNaN(code) || Number(codeText.length) !== 3) {
      __httpParserError(p, "HPE_INVALID_STATUS", "Invalid status code");
      return false;
    }
    info.statusCode = code;
    info.statusMessage = sp2 < 0 ? "" : rest.slice(sp2 + 1);
  }

  // Header lines.
  let contentLength: number = -1;
  let chunked = false;
  let hasTE = false;
  let connection: string = "";
  let upgradeHeader = false;
  let i = 1;
  const nlines: number = Number(lines.length);
  while (i < nlines) {
    const line: string = lines[i];
    i = i + 1;
    if (line === "") continue;
    const c0: number = __httpCc(line, 0);
    if (c0 === 32 || c0 === 9) {
      // obs-fold: continuation of the previous value.
      const count: number = Number(info.headers.length);
      if (count >= 2) {
        info.headers[count - 1] = String(info.headers[count - 1]) + " " + line.trim();
        continue;
      }
      __httpParserError(p, "HPE_INVALID_HEADER_TOKEN", "Invalid header token");
      return false;
    }
    const colon: number = Number(line.indexOf(":"));
    if (colon <= 0) {
      __httpParserError(p, "HPE_INVALID_HEADER_TOKEN", "Invalid header token");
      return false;
    }
    const name: string = line.slice(0, colon);
    if (!__httpCheckIsToken(name)) {
      __httpParserError(p, "HPE_INVALID_HEADER_TOKEN", "Invalid header token");
      return false;
    }
    const value: string = line.slice(colon + 1).trim();
    // llhttp is strict about line endings and control characters in values: a
    // bare CR or LF is how header smuggling hides a second header.
    const badValue: number = __httpBadValueChar(line.slice(colon + 1));
    if (badValue === 13) {
      __httpParserError(p, "HPE_LF_EXPECTED", "Missing expected LF after header value");
      return false;
    }
    if (badValue === 10) {
      __httpParserError(p, "HPE_CR_EXPECTED", "Missing expected CR after header value");
      return false;
    }
    // `insecureHTTPParser` (llhttp's lenient headers) lets other CTLs through.
    if (badValue > 0 && p.lenient !== true) {
      __httpParserError(p, "HPE_INVALID_HEADER_TOKEN", "Invalid header value char");
      return false;
    }
    info.headers.push(name);
    info.headers.push(value);
    const lname: string = name.toLowerCase();
    if (lname === "content-length") {
      const n: number = parseInt(value, 10);
      if (Number.isNaN(n) || n < 0 || !__httpAllDigits(value)) {
        __httpParserError(p, "HPE_INVALID_CONTENT_LENGTH", "Invalid character in Content-Length");
        return false;
      }
      if (contentLength >= 0 && contentLength !== n) {
        __httpParserError(p, "HPE_UNEXPECTED_CONTENT_LENGTH", "Duplicate Content-Length");
        return false;
      }
      contentLength = n;
    } else if (lname === "transfer-encoding") {
      hasTE = true;
    } else if (lname === "connection") {
      connection = connection === "" ? value.toLowerCase() : connection + "," + value.toLowerCase();
    } else if (lname === "upgrade") {
      upgradeHeader = true;
    }
  }

  // Transfer codings, read after the loop so that an obs-fold continuation
  // counts: `chunked` must be the final one.
  let h = 0;
  while (hasTE && h + 1 < Number(info.headers.length)) {
    if (String(info.headers[h]).toLowerCase() === "transfer-encoding") {
      const parts: string[] = String(info.headers[h + 1]).toLowerCase().split(",");
      for (const part of parts) {
        if (chunked) {
          __httpParserError(p, "HPE_INVALID_TRANSFER_ENCODING", "Invalid `Transfer-Encoding` header value");
          return false;
        }
        if (part.trim() === "chunked") chunked = true;
      }
    }
    h = h + 2;
  }
  if (hasTE && contentLength >= 0) {
    __httpParserError(p, "HPE_INVALID_TRANSFER_ENCODING", "Transfer-Encoding can't be present with Content-Length");
    return false;
  }

  // Keep-alive, per RFC 7230 6.3.
  const hasClose: boolean = __httpTokenIn(connection, "close");
  const hasKeep: boolean = __httpTokenIn(connection, "keep-alive");
  if (Number(info.versionMajor) === 1 && Number(info.versionMinor) >= 1) {
    info.shouldKeepAlive = !hasClose;
  } else {
    info.shouldKeepAlive = hasKeep;
  }
  // In a response the two headers only announce what the server offers, unless the
  // status says the switch is happening.
  const hasUpgrade: boolean = __httpTokenIn(connection, "upgrade") && upgradeHeader &&
    (Number(p.kind) === 0 || Number(info.statusCode) === 101);
  info.upgrade = hasUpgrade || (Number(p.kind) === 0 && info.method === "CONNECT");
  info.contentLength = contentLength;
  info.chunked = chunked;

  // The handler decides what the head means: 0 normal, 1 this response has no
  // body (the answer to a HEAD), 2 the connection is being upgraded and parsing
  // stops here.
  const action: number = Number(p.handler.headers(info));
  if (action === 2) {
    p.state = 7;
    const rest: string = p.buf;
    p.buf = "";
    p.handler.upgrade(info, rest);
    return false;
  }
  if (Number(p.state) === 7) return false;
  if (hasTE && !chunked && Number(p.kind) === 0) {
    // llhttp reports this after the head callback: the request is emitted,
    // its body never arrives.
    __httpParserError(p, "HPE_INVALID_TRANSFER_ENCODING", "Request has invalid `Transfer-Encoding`");
    return false;
  }

  const status: number = Number(info.statusCode);
  let noBody = false;
  if (Number(p.kind) === 1) {
    if (action === 1 || (status >= 100 && status < 200) || status === 204 || status === 304) {
      noBody = true;
    }
  }
  if (noBody) {
    __httpFinishMessage(p);
    return true;
  }
  if (chunked) {
    p.state = 2;
    return true;
  }
  if (contentLength >= 0) {
    if (contentLength === 0) {
      __httpFinishMessage(p);
      return true;
    }
    p.remaining = contentLength;
    p.state = 1;
    return true;
  }
  if (Number(p.kind) === 0) {
    // A request without a length has no body.
    __httpFinishMessage(p);
    return true;
  }
  // A response without a length runs until the connection closes.
  p.state = 6;
  return true;
}

// How many leading bytes of `buf` some known method still matches.
function __httpMethodMatchLen(buf: string): number {
  let best = 0;
  for (const m of __HTTP_METHODS) {
    let i = 0;
    const n: number = Number(m.length) < Number(buf.length) ? Number(m.length) : Number(buf.length);
    while (i < n && m.charAt(i) === buf.charAt(i)) i = i + 1;
    if (i > best) best = i;
  }
  return best;
}

// `maxHeadersCount`: null/undefined is Node's default of 2000, 0 is no limit.
function __httpLimitHeaders(raw: any, max: any): any {
  let limit: number = max === null || max === undefined ? 2000 : Number(max);
  if (!(limit > 0)) return raw;
  if (Number(raw.length) <= limit * 2) return raw;
  return raw.slice(0, limit * 2);
}

// Whether the start of a request buffer can still be (or is) a known method.
function __httpMethodPrefixOk(buf: string): boolean {
  const sp: number = Number(buf.indexOf(" "));
  const head: string = sp >= 0 ? buf.slice(0, sp) : buf;
  if (sp >= 0) return __HTTP_METHODS.indexOf(head) >= 0;
  if (Number(head.length) > 24) return false;
  for (const m of __HTTP_METHODS) {
    if (m.slice(0, Number(head.length)) === head) return true;
  }
  return false;
}

// The first character a header value may not hold (a CTL other than HTAB), or 0.
function __httpBadValueChar(text: string): number {
  const n: number = Number(text.length);
  let i = 0;
  while (i < n) {
    const c: number = __httpCc(text, i);
    if ((c < 32 && c !== 9) || c === 127) return c;
    i = i + 1;
  }
  return 0;
}

function __httpAllDigits(text: string): boolean {
  const n: number = Number(text.length);
  if (n === 0) return false;
  let i = 0;
  while (i < n) {
    const c: number = __httpCc(text, i);
    if (c < 48 || c > 57) return false;
    i = i + 1;
  }
  return true;
}

function __httpParseVersion(info: any, text: string): boolean {
  if (text.slice(0, 5) !== "HTTP/") return false;
  const rest: string = text.slice(5);
  const dot: number = Number(rest.indexOf("."));
  if (dot < 1) return false;
  const major: string = rest.slice(0, dot);
  const minor: string = rest.slice(dot + 1);
  if (!__httpAllDigits(major) || !__httpAllDigits(minor)) return false;
  info.versionMajor = parseInt(major, 10);
  info.versionMinor = parseInt(minor, 10);
  return true;
}

// Is `token` one of the comma separated words in `list`?
function __httpTokenIn(list: string, token: string): boolean {
  if (list === "") return false;
  const parts: string[] = list.split(",");
  for (const part of parts) {
    if (part.trim() === token) return true;
  }
  return false;
}

// The peer closed the connection: finish a body that runs until close, or
// report a message cut short.
function __httpParserEof(p: any): void {
  const st: number = Number(p.state);
  if (st === 6) {
    __httpFinishMessage(p);
  } else if (st === 7) {
    // nothing
  } else if (st === 0 && Number(p.buf.length) === 0) {
    // clean end between messages
  } else {
    p.state = 7;
    p.handler.truncated();
  }
}
