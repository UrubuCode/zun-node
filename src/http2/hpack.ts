// HPACK (RFC 7541), the header compression of `node:http2`.
//
// Pure computation, so it is Zun TypeScript rather than a native (PLAN.md,
// principle 2). Bytes travel as latin1 strings, one code unit per byte, as they
// do in ../http/http.ts. The two tables are generated from the RFC's
// appendices A and B; the Huffman lengths satisfy Kraft's equality.

const __h2StaticNames: string[] = [
  ":authority", ":method", ":method", ":path", ":path",
  ":scheme", ":scheme", ":status", ":status", ":status",
  ":status", ":status", ":status", ":status", "accept-charset",
  "accept-encoding", "accept-language", "accept-ranges", "accept", "access-control-allow-origin",
  "age", "allow", "authorization", "cache-control", "content-disposition",
  "content-encoding", "content-language", "content-length", "content-location", "content-range",
  "content-type", "cookie", "date", "etag", "expect",
  "expires", "from", "host", "if-match", "if-modified-since",
  "if-none-match", "if-range", "if-unmodified-since", "last-modified", "link",
  "location", "max-forwards", "proxy-authenticate", "proxy-authorization", "range",
  "referer", "refresh", "retry-after", "server", "set-cookie",
  "strict-transport-security", "transfer-encoding", "user-agent", "vary", "via",
  "www-authenticate",
];
const __h2StaticValues: string[] = [
  "", "GET", "POST", "/", "/index.html", "http", "https", "200",
  "204", "206", "304", "400", "404", "500", "", "gzip, deflate",
  "", "", "", "", "", "", "", "",
  "", "", "", "", "", "", "", "",
  "", "", "", "", "", "", "", "",
  "", "", "", "", "", "", "", "",
  "", "", "", "", "", "", "", "",
  "", "", "", "", "",
];
// Appendix B, indexed by symbol; 256 is EOS.
const __h2HuffCodes: number[] = [
  0x1ff8, 0x7fffd8, 0xfffffe2, 0xfffffe3, 0xfffffe4, 0xfffffe5, 0xfffffe6, 0xfffffe7, 0xfffffe8, 0xffffea,
  0x3ffffffc, 0xfffffe9, 0xfffffea, 0x3ffffffd, 0xfffffeb, 0xfffffec, 0xfffffed, 0xfffffee, 0xfffffef, 0xffffff0,
  0xffffff1, 0xffffff2, 0x3ffffffe, 0xffffff3, 0xffffff4, 0xffffff5, 0xffffff6, 0xffffff7, 0xffffff8, 0xffffff9,
  0xffffffa, 0xffffffb, 0x14, 0x3f8, 0x3f9, 0xffa, 0x1ff9, 0x15, 0xf8, 0x7fa,
  0x3fa, 0x3fb, 0xf9, 0x7fb, 0xfa, 0x16, 0x17, 0x18, 0x0, 0x1,
  0x2, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x5c, 0xfb,
  0x7ffc, 0x20, 0xffb, 0x3fc, 0x1ffa, 0x21, 0x5d, 0x5e, 0x5f, 0x60,
  0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a,
  0x6b, 0x6c, 0x6d, 0x6e, 0x6f, 0x70, 0x71, 0x72, 0xfc, 0x73,
  0xfd, 0x1ffb, 0x7fff0, 0x1ffc, 0x3ffc, 0x22, 0x7ffd, 0x3, 0x23, 0x4,
  0x24, 0x5, 0x25, 0x26, 0x27, 0x6, 0x74, 0x75, 0x28, 0x29,
  0x2a, 0x7, 0x2b, 0x76, 0x2c, 0x8, 0x9, 0x2d, 0x77, 0x78,
  0x79, 0x7a, 0x7b, 0x7ffe, 0x7fc, 0x3ffd, 0x1ffd, 0xffffffc, 0xfffe6, 0x3fffd2,
  0xfffe7, 0xfffe8, 0x3fffd3, 0x3fffd4, 0x3fffd5, 0x7fffd9, 0x3fffd6, 0x7fffda, 0x7fffdb, 0x7fffdc,
  0x7fffdd, 0x7fffde, 0xffffeb, 0x7fffdf, 0xffffec, 0xffffed, 0x3fffd7, 0x7fffe0, 0xffffee, 0x7fffe1,
  0x7fffe2, 0x7fffe3, 0x7fffe4, 0x1fffdc, 0x3fffd8, 0x7fffe5, 0x3fffd9, 0x7fffe6, 0x7fffe7, 0xffffef,
  0x3fffda, 0x1fffdd, 0xfffe9, 0x3fffdb, 0x3fffdc, 0x7fffe8, 0x7fffe9, 0x1fffde, 0x7fffea, 0x3fffdd,
  0x3fffde, 0xfffff0, 0x1fffdf, 0x3fffdf, 0x7fffeb, 0x7fffec, 0x1fffe0, 0x1fffe1, 0x3fffe0, 0x1fffe2,
  0x7fffed, 0x3fffe1, 0x7fffee, 0x7fffef, 0xfffea, 0x3fffe2, 0x3fffe3, 0x3fffe4, 0x7ffff0, 0x3fffe5,
  0x3fffe6, 0x7ffff1, 0x3ffffe0, 0x3ffffe1, 0xfffeb, 0x7fff1, 0x3fffe7, 0x7ffff2, 0x3fffe8, 0x1ffffec,
  0x3ffffe2, 0x3ffffe3, 0x3ffffe4, 0x7ffffde, 0x7ffffdf, 0x3ffffe5, 0xfffff1, 0x1ffffed, 0x7fff2, 0x1fffe3,
  0x3ffffe6, 0x7ffffe0, 0x7ffffe1, 0x3ffffe7, 0x7ffffe2, 0xfffff2, 0x1fffe4, 0x1fffe5, 0x3ffffe8, 0x3ffffe9,
  0xffffffd, 0x7ffffe3, 0x7ffffe4, 0x7ffffe5, 0xfffec, 0xfffff3, 0xfffed, 0x1fffe6, 0x3fffe9, 0x1fffe7,
  0x1fffe8, 0x7ffff3, 0x3fffea, 0x3fffeb, 0x1ffffee, 0x1ffffef, 0xfffff4, 0xfffff5, 0x3ffffea, 0x7ffff4,
  0x3ffffeb, 0x7ffffe6, 0x3ffffec, 0x3ffffed, 0x7ffffe7, 0x7ffffe8, 0x7ffffe9, 0x7ffffea, 0x7ffffeb, 0xffffffe,
  0x7ffffec, 0x7ffffed, 0x7ffffee, 0x7ffffef, 0x7fffff0, 0x3ffffee, 0x3fffffff,
];
const __h2HuffLengths: number[] = [
  13, 23, 28, 28, 28, 28, 28, 28, 28, 24, 30, 28, 28, 30, 28, 28, 28, 28, 28, 28, 28, 28, 30, 28,
  28, 28, 28, 28, 28, 28, 28, 28, 6, 10, 10, 12, 13, 6, 8, 11, 10, 10, 8, 11, 8, 6, 6, 6,
  5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 7, 8, 15, 6, 12, 10, 13, 6, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 8, 7, 8, 13, 19, 13, 14, 6,
  15, 5, 6, 5, 6, 5, 6, 6, 6, 5, 7, 7, 6, 6, 6, 5, 6, 7, 6, 5, 5, 6, 7, 7,
  7, 7, 7, 15, 11, 14, 13, 28, 20, 22, 20, 20, 22, 22, 22, 23, 22, 23, 23, 23, 23, 23, 24, 23,
  24, 24, 22, 23, 24, 23, 23, 23, 23, 21, 22, 23, 22, 23, 23, 24, 22, 21, 20, 22, 22, 23, 23, 21,
  23, 22, 22, 24, 21, 22, 23, 23, 21, 21, 22, 21, 23, 22, 23, 23, 20, 22, 22, 22, 23, 22, 22, 23,
  26, 26, 20, 19, 22, 23, 22, 25, 26, 26, 26, 27, 27, 26, 24, 25, 19, 21, 26, 27, 27, 26, 27, 24,
  21, 21, 26, 26, 28, 27, 27, 27, 20, 24, 20, 21, 22, 21, 21, 23, 22, 22, 25, 25, 24, 24, 26, 23,
  26, 27, 26, 26, 27, 27, 27, 27, 27, 28, 27, 27, 27, 27, 27, 26, 30,
];

// Canonical decoding: the codes of one length are consecutive, so a length maps
// to its first code and to where its symbols start in `symbols`.
const __h2HuffDecoder: any = __h2BuildHuffDecoder();

function __h2BuildHuffDecoder(): any {
  const first: number[] = [];
  const count: number[] = [];
  const start: number[] = [];
  const symbols: number[] = [];
  for (let length = 0; length <= 30; length++) {
    const of: number[] = [];
    for (let symbol = 0; symbol < 257; symbol++) {
      if (__h2HuffLengths[symbol] === length) of.push(symbol);
    }
    of.sort((a: number, b: number): number => __h2HuffCodes[a] - __h2HuffCodes[b]);
    start.push(Number(symbols.length));
    count.push(Number(of.length));
    first.push(Number(of.length) === 0 ? 0 : __h2HuffCodes[of[0]]);
    for (const symbol of of) symbols.push(symbol);
  }
  return { first: first, count: count, start: start, symbols: symbols };
}

function __h2HuffmanLength(text: string): number {
  let bits = 0;
  const n = Number(text.length);
  for (let i = 0; i < n; i++) bits += __h2HuffLengths[Number(text.charCodeAt(i)) & 255];
  return Math.ceil(bits / 8);
}

function __h2HuffmanEncode(text: string): string {
  const out: string[] = [];
  // At most 7 pending bits plus a 30-bit code: past 32 bits, hence arithmetic
  // instead of shifts.
  let pending = 0;
  let bits = 0;
  const n = Number(text.length);
  for (let i = 0; i < n; i++) {
    const symbol = Number(text.charCodeAt(i)) & 255;
    const length = __h2HuffLengths[symbol];
    pending = pending * Math.pow(2, length) + __h2HuffCodes[symbol];
    bits += length;
    while (bits >= 8) {
      const scale = Math.pow(2, bits - 8);
      const byte = Math.floor(pending / scale);
      out.push(String.fromCharCode(byte));
      pending -= byte * scale;
      bits -= 8;
    }
  }
  if (bits > 0) {
    const pad = 8 - bits;
    out.push(String.fromCharCode(pending * Math.pow(2, pad) + Math.pow(2, pad) - 1));
  }
  return out.join("");
}

// The decoded text, or null for a malformed sequence: EOS inside the string, or
// padding that is longer than 7 bits or not the EOS prefix (section 5.2).
function __h2HuffmanDecode(text: string): any {
  const d: any = __h2HuffDecoder;
  const out: string[] = [];
  let code = 0;
  let length = 0;
  const n = Number(text.length);
  for (let i = 0; i < n; i++) {
    const byte = Number(text.charCodeAt(i));
    for (let bit = 7; bit >= 0; bit--) {
      code = code * 2 + ((byte >> bit) & 1);
      length++;
      if (length > 30) return null;
      const offset = code - Number(d.first[length]);
      if (offset >= 0 && offset < Number(d.count[length])) {
        const symbol = Number(d.symbols[Number(d.start[length]) + offset]);
        if (symbol === 256) return null;
        out.push(String.fromCharCode(symbol));
        code = 0;
        length = 0;
      }
    }
  }
  if (length > 7 || code !== Math.pow(2, length) - 1) return null;
  return out.join("");
}

// ---------------------------------------------------------------------------
// Primitives: integers with an N-bit prefix and string literals (section 5)
// ---------------------------------------------------------------------------

function __h2EncodeInt(value: number, prefix: number, flags: number): string {
  const max = Math.pow(2, prefix) - 1;
  if (value < max) return String.fromCharCode(flags | value);
  let out = String.fromCharCode(flags | max);
  let rest = value - max;
  while (rest >= 128) {
    out += String.fromCharCode((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  return out + String.fromCharCode(rest);
}

// `reader` is `{ text, pos, end }`. A negative answer is a malformed integer.
function __h2DecodeInt(reader: any, prefix: number): number {
  const max = Math.pow(2, prefix) - 1;
  if (Number(reader.pos) >= Number(reader.end)) return -1;
  let value = Number(reader.text.charCodeAt(reader.pos)) & max;
  reader.pos = Number(reader.pos) + 1;
  if (value < max) return value;
  let scale = 1;
  for (let i = 0; i < 5; i++) {
    if (Number(reader.pos) >= Number(reader.end)) return -1;
    const byte = Number(reader.text.charCodeAt(reader.pos));
    reader.pos = Number(reader.pos) + 1;
    value += (byte & 127) * scale;
    if (byte < 128) return value > 4294967295 ? -1 : value;
    scale *= 128;
  }
  return -1;
}

function __h2EncodeString(text: string): string {
  const raw = Number(text.length);
  const packed = __h2HuffmanLength(text);
  if (packed < raw) return __h2EncodeInt(packed, 7, 128) + __h2HuffmanEncode(text);
  return __h2EncodeInt(raw, 7, 0) + text;
}

function __h2DecodeString(reader: any): any {
  if (Number(reader.pos) >= Number(reader.end)) return null;
  const huffman = (Number(reader.text.charCodeAt(reader.pos)) & 128) !== 0;
  const length = __h2DecodeInt(reader, 7);
  if (length < 0 || Number(reader.pos) + length > Number(reader.end)) return null;
  const text: string = String(reader.text.slice(reader.pos, Number(reader.pos) + length));
  reader.pos = Number(reader.pos) + length;
  return huffman ? __h2HuffmanDecode(text) : text;
}

// ---------------------------------------------------------------------------
// The dynamic table (sections 2.3.2 and 4)
// ---------------------------------------------------------------------------

// One per direction per connection. `entries` is newest first. `limit` is the
// ceiling the SETTINGS allow; `max` is the size in force under it.
function __h2NewTable(limit: number): any {
  return { entries: [], size: 0, max: limit, limit: limit, update: -1 };
}

function __h2Evict(table: any, room: number): void {
  while (Number(table.size) > room) {
    const last: any = table.entries.pop();
    table.size = Number(table.size) - Number(last.name.length) - Number(last.value.length) - 32;
  }
}

function __h2TableAdd(table: any, name: string, value: string): void {
  const size = Number(name.length) + Number(value.length) + 32;
  // An entry larger than the table empties it and is not added (section 4.4).
  __h2Evict(table, Math.max(0, Number(table.max) - size));
  if (size > Number(table.max)) return;
  table.entries.unshift({ name: name, value: value });
  table.size = Number(table.size) + size;
}

// The peer's SETTINGS_HEADER_TABLE_SIZE, as it applies to our encoder: the new
// size is announced at the start of the next header block (section 4.2).
function __h2EncoderResize(table: any, size: number): void {
  const next = Math.min(size, 4096);
  table.limit = size;
  if (next === Number(table.max)) return;
  table.max = next;
  table.update = next;
  __h2Evict(table, next);
}

function __h2TableGet(table: any, index: number): any {
  if (index < 1) return null;
  if (index <= 61) return { name: __h2StaticNames[index - 1], value: __h2StaticValues[index - 1] };
  const at = index - 62;
  return at < Number(table.entries.length) ? table.entries[at] : null;
}

// ---------------------------------------------------------------------------
// Header blocks (sections 3 and 6)
// ---------------------------------------------------------------------------

// `fields` is a flat `[name, value, sensitive, ...]` list in wire order.
function __h2EncodeHeaders(table: any, fields: any[]): string {
  let out = "";
  if (Number(table.update) >= 0) {
    out += __h2EncodeInt(Number(table.update), 5, 32);
    table.update = -1;
  }
  const n = Number(fields.length);
  for (let i = 0; i < n; i += 3) {
    const name: string = String(fields[i]);
    const value: string = String(fields[i + 1]);
    let nameIndex = 0;
    let exact = 0;
    for (let k = 0; k < 61 && exact === 0; k++) {
      if (__h2StaticNames[k] !== name) continue;
      if (nameIndex === 0) nameIndex = k + 1;
      if (__h2StaticValues[k] === value) exact = k + 1;
    }
    const entries: any[] = table.entries;
    const count = Number(entries.length);
    for (let k = 0; k < count && exact === 0; k++) {
      const entry: any = entries[k];
      if (entry.name !== name) continue;
      if (nameIndex === 0) nameIndex = k + 62;
      if (entry.value === value) exact = k + 62;
    }
    // Short cookies and credentials are kept out of every table, as nghttp2
    // does, so that their size cannot be probed (section 7.1.3).
    const secret = name === "authorization" || (name === "cookie" && Number(value.length) < 20);
    if (fields[i + 2] === true || secret) {
      // Never indexed (section 6.2.3), so no intermediary stores it either.
      out += __h2EncodeInt(nameIndex, 4, 16);
      if (nameIndex === 0) out += __h2EncodeString(name);
      out += __h2EncodeString(value);
    } else if (exact !== 0) {
      out += __h2EncodeInt(exact, 7, 128);
    } else {
      out += __h2EncodeInt(nameIndex, 6, 64);
      if (nameIndex === 0) out += __h2EncodeString(name);
      out += __h2EncodeString(value);
      __h2TableAdd(table, name, value);
    }
  }
  return out;
}

// The flat `[name, value, sensitive, ...]` list, or null for a block that is a
// COMPRESSION_ERROR.
function __h2DecodeHeaders(table: any, block: string): any {
  const out: any[] = [];
  const reader: any = { text: block, pos: 0, end: Number(block.length) };
  while (Number(reader.pos) < Number(reader.end)) {
    const byte = Number(block.charCodeAt(reader.pos));
    if (byte >= 128) {
      const entry: any = __h2TableGet(table, __h2DecodeInt(reader, 7));
      if (entry === null) return null;
      out.push(entry.name, entry.value, false);
      continue;
    }
    if (byte >= 32 && byte < 64) {
      const size = __h2DecodeInt(reader, 5);
      // A size update comes before the first field, within the limit we set.
      if (size < 0 || size > Number(table.limit) || Number(out.length) > 0) return null;
      table.max = size;
      __h2Evict(table, size);
      continue;
    }
    const indexed = byte >= 64;
    const index = __h2DecodeInt(reader, indexed ? 6 : 4);
    if (index < 0) return null;
    let name: any = null;
    if (index === 0) {
      name = __h2DecodeString(reader);
    } else {
      const entry: any = __h2TableGet(table, index);
      if (entry !== null) name = entry.name;
    }
    const value: any = name === null ? null : __h2DecodeString(reader);
    if (value === null) return null;
    out.push(name, value, !indexed && (byte & 16) !== 0);
    if (indexed) __h2TableAdd(table, String(name), String(value));
  }
  return out;
}
