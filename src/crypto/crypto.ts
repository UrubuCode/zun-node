// node:crypto — the Node-shaped `crypto` module, in Zun TypeScript over the
// native `node:crypto` extension.
//
// Behavior is defined by Node.js 25: this module is finished when it passes
// Node's own `test/parallel/test-crypto*.js` files (see ../../test/crypto/).
// The API shaping follows Node's `lib/crypto.js` and `lib/internal/crypto/*`
// (MIT, Copyright Joyent, Inc. and other Node contributors) instruction for
// instruction — `hash.js`' `Hash`/`Hmac` `Transform` wrappers and their
// `ERR_CRYPTO_HASH_FINALIZED` bookkeeping, `cipher.js`' `update`/`final`
// encoding rules and its single-`StringDecoder` "Cannot change encoding"
// assertion, `pbkdf2.js`/`scrypt.js`/`hkdf.js`' argument normalisation,
// `random.js`' `randomInt` rejection sampling and `randomUUID` layout, and
// `util.js`' `getCipherInfo` — because the observable contract of Node's
// `crypto` *is* that code: which error a bad encoding produces, when a
// deprecation warning is emitted, and what `getCipherInfo` leaves out are
// pinned by the corpus and not derivable from any general rule.
//
// ---------------------------------------------------------------------------
// Why this module is split in two
// ---------------------------------------------------------------------------
//
// `crypto` is a *TS-over-natives* module, the shape `node:os` established and
// `node:fs`/`node:zlib` repeated, and the line is PLAN.md principle 2:
//
//   * `src/crypto/*.rs` answers only what needs a cryptographic primitive: one
//     hash/HMAC state or one cipher per handle, the three KDFs, the OS random
//     source, the constant-time compare and the algorithm catalogue. It knows
//     nothing about streams, option objects, encodings or Node errors.
//   * this file is everything that is shape rather than cryptography — the
//     `Hash`/`Hmac`/`Cipheriv`/`Decipheriv` `Transform` classes, the `create*`
//     factories, the sync and callback KDF forms, the `random*` family,
//     `KeyObject`, `constants`, the encoding handling and every `ERR_*` error.
//
// Nothing structured crosses ABI v1, whose carrier is one scalar word, so the
// natives hand this file status-prefixed, separator-delimited strings and this
// file parses them; the grammar is documented in `src/crypto/mod.rs`:
//
//     result  := "+" payload | "-"        payload := field (US field)*
//     US = U+001F     RS = U+001E
//
// A leading "-" means the call failed, and the two error slots
// (`cryptoErrorCode`, `cryptoErrorMessage`) then hold exactly what Node's
// error reports — which is why a last block with no PKCS#7 padding here raises
// the same `ERR_OSSL_BAD_DECRYPT` with the same
// `error:1C800064:Provider routines::bad decrypt` message it raises in Node.
// Failure is reported in band rather than through the ABI status for the
// reason `src/fs/fs.ts` gives (https://github.com/UrubuCode/zun/issues/33).
//
// Keys, data, digests and ciphertexts cross as **base64**, the convention
// `node:fs` set: the `Str` carrier is a NUL-terminated C string and none of
// those is either NUL-free or UTF-8. The engine's prelude `Buffer` implements
// that codec on both sides.
//
// ---------------------------------------------------------------------------
// Engine workarounds in this file, each tied to an open zun issue
// (https://github.com/UrubuCode/zun/issues)
// ---------------------------------------------------------------------------
//   * `__cAsBuffer` before anything is read off a byte view that arrived
//     through an `any`: a typed array is *opaque* through `any` in this engine
//     (zun#38) — no `length`, no indexing, no `toString` — so every key, IV,
//     AAD and data chunk this module receives is re-typed first. The same bug
//     caps what the corpus can observe: a `Buffer` this module *returns*
//     (`createHash('sha1').update(x).digest()`, `randomBytes(16)`) reaches the
//     test through an `any` binding, where `.length` reads `undefined` and
//     `.toString()` throws. That is why the tests this module passes are the
//     ones that ask for a *string* digest (`digest('hex')`, `digest('base64')`)
//     or assert on errors, and not the ones that compare raw buffers. See
//     ../../test/crypto/README.md.
//   * `Buffer.from(value)` does not compile when `value` is an `any` (zun#58),
//     so every call site copies the value into a local of declared type first.
//   * `Number(x.length)` throughout: `.length` is typed `u64` at the type
//     level (zun#3), so it can be neither compared nor arithmetic'd as is.
//   * the stream hooks are installed through `__sSetOptFn` (the store
//     `src/stream/stream.ts` keeps for `options.transform` and friends) rather
//     than by assigning `this._transform = …`: `_transform` and `_flush` are
//     *accessors* on `Transform`, and assigning to an accessor through an `any`
//     receiver panics the interpreter (see that file's header note).
//   * every class field is declared `any`, including the numbers and booleans:
//     with them declared `number`/`boolean` the interpreter panics on a read
//     back through an `any` receiver, which is the only kind they ever have
//     (the free functions below take the stream as `any`, because a class
//     method is unreachable as a value — zun#19). `src/zlib/zlib.ts` documents
//     the same finding at `ZlibBase`.
//   * a class cannot be called without `new` (that is ES semantics, not an
//     engine gap), so the nine constructors Node lets a caller invoke plainly
//     -- `crypto.Hash('sha256')`, the DEP0179 form -- are plain functions over
//     `__C<Name>Class`; see "Constructors callable without `new`".
//
// ---------------------------------------------------------------------------
// The one deviation that is scheduling, not behaviour
// ---------------------------------------------------------------------------
//
// The natives are **synchronous**: Node hands a KDF or a cipher job to libuv's
// threadpool, and this engine has no threadpool to hand one to. So
// `pbkdf2(...)`, `scrypt(...)`, `hkdf(...)`, `randomBytes(size, cb)` and
// `generateKey(...)` compute their answer immediately and deliver it through
// `process.nextTick`, which keeps the *callback ordering* Node's tests assert
// (the callback never runs before the call returns) while losing the
// concurrency. Nothing observable changes for a consumer that waits for the
// callback.
//
// ---------------------------------------------------------------------------
// What is not here
// ---------------------------------------------------------------------------
//
// The asymmetric half covers RSA, RSA-PSS, EC (P-256/P-384/P-521/secp256k1),
// Ed25519, Ed448, X25519, X448, DSA and `dh` keys, sign/verify, RSA
// encryption, ECDH and classic Diffie-Hellman, `checkPrime` /
// `generatePrime`, `Certificate` (SPKAC) and the `subtle` operations over
// those (see `src/crypto/asym.rs` and `src/crypto/ff.rs`). Absent:
// SLH-DSA (ML-DSA and ML-KEM are `src/crypto/pqc.rs`). The symmetric gaps are
// the CCM, OCB and XTS modes, 3DES key wrap and the legacy block ciphers (DES,
// Camellia, ARIA, SM4), which `getCiphers()` still lists because that function
// describes algorithms rather than capability — see `src/crypto/ciphers.rs`.
// A call into any of those raises `ERR_CRYPTO_UNSUPPORTED_OPERATION` rather
// than being absent, so a program that merely *reaches* for one gets a
// diagnosable error. See ../../test/crypto/README.md for the per-test table.

import * as __cNative from "node:crypto";

// ---------------------------------------------------------------------------
// The carrier
// ---------------------------------------------------------------------------

// Record and unit separators: between the records of a list result, and
// between the fields of one record. See `src/crypto/mod.rs`.
const __C_RS: string = "\u001e";
const __C_US: string = "\u001f";

// Re-type an `any` known to hold a byte view (zun#38). Not style: without it
// `value.length` reads `undefined` and `value.toString("base64")` throws.
function __cAsBuffer(value: any): Buffer {
  if (Buffer.isBuffer(value)) return value;
  // Any other ArrayBufferView (Uint16Array, Float64Array, DataView, ...) is
  // read as the bytes it spans, as Node does.
  const backing: any = value.buffer;
  const offset: number = value.byteOffset;
  const length: number = value.byteLength;
  const bytes: Buffer = Buffer.from(backing, offset, length);
  return bytes;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------
//
// The `ERR_INVALID_ARG_TYPE` / `ERR_INVALID_ARG_VALUE` / `ERR_OUT_OF_RANGE`
// carriers live in `src/events/events.ts` and `ERR_UNKNOWN_ENCODING` in
// `src/buffer/buffer.ts`, where the `NodeTypeError` / `NodeRangeError` /
// `NodeError` bases with a **declared** `code` field live; writing `code` onto
// a plain `TypeError` through an `any` alias poisons the instance (zun#37).
// The ones below are new with this module.

class ERR_CRYPTO_HASH_FINALIZED extends NodeError {
  constructor() {
    super("ERR_CRYPTO_HASH_FINALIZED", "Digest already called");
  }
}

class ERR_CRYPTO_INVALID_DIGEST extends NodeTypeError {
  constructor(name: any) {
    super("ERR_CRYPTO_INVALID_DIGEST", "Invalid digest: " + String(name));
  }
}

class ERR_CRYPTO_INVALID_KEYLEN extends NodeRangeError {
  constructor() {
    super("ERR_CRYPTO_INVALID_KEYLEN", "Invalid key length");
  }
}

class ERR_CRYPTO_INVALID_IV extends NodeTypeError {
  constructor() {
    super("ERR_CRYPTO_INVALID_IV", "Invalid initialization vector");
  }
}

class ERR_CRYPTO_INVALID_AUTH_TAG extends NodeTypeError {
  constructor(detail: string) {
    super("ERR_CRYPTO_INVALID_AUTH_TAG", "Invalid authentication tag" + detail);
  }
}

class ERR_CRYPTO_INVALID_SCRYPT_PARAMS extends NodeRangeError {
  constructor() {
    super("ERR_CRYPTO_INVALID_SCRYPT_PARAMS", "Invalid scrypt params");
  }
}

class ERR_CRYPTO_INVALID_STATE extends NodeError {
  constructor(what: string) {
    super("ERR_CRYPTO_INVALID_STATE", "Invalid state for operation " + what);
  }
}

class ERR_CRYPTO_UNKNOWN_CIPHER extends NodeError {
  constructor() {
    super("ERR_CRYPTO_UNKNOWN_CIPHER", "Unknown cipher");
  }
}

class ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH extends NodeRangeError {
  constructor() {
    super(
      "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH",
      "Input buffers must have the same byte length",
    );
  }
}

class ERR_CRYPTO_UNSUPPORTED_OPERATION extends NodeError {
  constructor() {
    super("ERR_CRYPTO_UNSUPPORTED_OPERATION", "Unsupported crypto operation");
  }
}

class ERR_CRYPTO_FIPS_UNAVAILABLE extends NodeError {
  constructor() {
    super(
      "ERR_CRYPTO_FIPS_UNAVAILABLE",
      "Cannot set FIPS mode in a non-FIPS build.",
    );
  }
}

// An OpenSSL failure, as Node surfaces it: a plain `Error` whose `message` is
// OpenSSL's own `error:<hex>:<library>::<reason>` string, carrying `code`
// plus the `library`, `reason` and `function` own properties the corpus
// matches (`test-crypto-padding.js` asserts all three).
class __CryptoOsslError extends NodeError {
  library: string = "";
  reason: string = "";
  constructor(code: string, message: string, library: string, reason: string) {
    super(code, message);
    this.library = library;
    this.reason = reason;
  }
}

// The AEAD tag check failure, which in Node carries no `code` at all.
class __CryptoAuthError extends Error {
  constructor(message: string) {
    super(message);
  }
}

// Split an OpenSSL message into its `library` and `reason` halves. The shape
// is `error:<8 hex digits>:<library>:<function>:<reason>`, with the function
// field empty in OpenSSL 3.
function __cOsslParts(message: string): string[] {
  const parts: string[] = message.split(":");
  if (Number(parts.length) < 5 || parts[0] !== "error") return ["", ""];
  return [parts[2], parts[4]];
}

// Build the error the per-thread slots describe, after a native answered `-`.
// The code decides the class, because Node's `crypto` errors are a mix of
// `TypeError`, `RangeError` and `Error` and the distinction is asserted.
function __cTakeError(): any {
  const code: string = String(__cNative.cryptoErrorCode());
  const message: string = String(__cNative.cryptoErrorMessage());
  if (code === "") return new __CryptoAuthError(message);
  if (code === "ERR_CRYPTO_INVALID_DIGEST" && message.indexOf("Invalid digest: ") !== 0) {
    // `Invalid MGF1 digest: <name>` keeps its own text.
    return new NodeTypeError(code, message);
  }
  if (code === "ERR_CRYPTO_INVALID_DIGEST") {
    // The message is `Invalid digest: <name>`; the name is what the error
    // carrier wants.
    return new ERR_CRYPTO_INVALID_DIGEST(message.slice(Number("Invalid digest: ".length)));
  }
  if (code === "ERR_CRYPTO_INVALID_KEYLEN") return new ERR_CRYPTO_INVALID_KEYLEN();
  if (code === "ERR_CRYPTO_INVALID_IV") return new ERR_CRYPTO_INVALID_IV();
  if (code === "ERR_CRYPTO_UNKNOWN_CIPHER") return new ERR_CRYPTO_UNKNOWN_CIPHER();
  if (code === "ERR_CRYPTO_UNSUPPORTED_OPERATION") {
    return new ERR_CRYPTO_UNSUPPORTED_OPERATION();
  }
  if (code === "ERR_CRYPTO_INVALID_SCRYPT_PARAMS") {
    return new ERR_CRYPTO_INVALID_SCRYPT_PARAMS();
  }
  if (code === "ERR_CRYPTO_INVALID_AUTH_TAG") return new ERR_CRYPTO_INVALID_AUTH_TAG("");
  if (code === "ERR_CRYPTO_INVALID_STATE") return new ERR_CRYPTO_INVALID_STATE("update");
  // Node raises these as `TypeError`s.
  if (
    code === "ERR_CRYPTO_INVALID_CURVE" ||
    code === "ERR_CRYPTO_INVALID_JWK" ||
    code === "ERR_CRYPTO_INVALID_KEYTYPE" ||
    code === "ERR_MISSING_PASSPHRASE" && message.indexOf("error:") !== 0
  ) {
    return new NodeTypeError(code, message);
  }
  if (code.indexOf("ERR_OSSL_") === 0) {
    const parts: string[] = __cOsslParts(message);
    const library: string = parts[0];
    const reason: string = parts[1];
    return new __CryptoOsslError(code, message, library, reason);
  }
  return new NodeError(code, message);
}

// The payload of a `+`-prefixed native result, or the stashed error thrown.
function __cPayload(result: any): string {
  const text: string = String(result);
  if (text.charAt(0) !== "+") throw __cTakeError();
  return text.slice(1);
}

// The payload of a result whose failure means "no such thing" rather than an
// error — `getCipherInfo` of an unknown name answers `undefined`, not a throw.
function __cMaybePayload(result: any): any {
  const text: string = String(result);
  if (text.charAt(0) !== "+") return undefined;
  return text.slice(1);
}

// ---------------------------------------------------------------------------
// Validation (`lib/internal/validators.js`)
// ---------------------------------------------------------------------------

function __cValidateString(value: any, name: string): void {
  if (typeof value !== "string") throw new ERR_INVALID_ARG_TYPE(name, "string", value);
}

function __cValidateFunction(value: any, name: string): void {
  if (!__evIsFn(value)) throw new ERR_INVALID_ARG_TYPE(name, "Function", value);
}

function __cValidateNumber(value: any, name: string): void {
  if (typeof value !== "number") throw new ERR_INVALID_ARG_TYPE(name, "number", value);
}

function __cValidateObject(value: any, name: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ERR_INVALID_ARG_TYPE(name, "Object", value);
  }
}

// `validateInteger(value, name, min, max)`.
function __cValidateInteger(value: any, name: string, min: number, max: number): number {
  __cValidateNumber(value, name);
  if (!Number.isInteger(value)) throw new ERR_OUT_OF_RANGE(name, "an integer", value);
  const n: number = value;
  if (n < min || n > max) {
    throw new ERR_OUT_OF_RANGE(name, ">= " + min + " && <= " + max, value);
  }
  return n;
}

function __cValidateInt32(value: any, name: string): number {
  return __cValidateInteger(value, name, -2147483648, 2147483647);
}

function __cValidateUint32(value: any, name: string): number {
  return __cValidateInteger(value, name, 0, 4294967295);
}

// `validateEncoding(data, encoding)`: a hex string must have an even length,
// which is the only shape check Node makes here. The message is the one
// `test-crypto.js` matches as a literal.
function __cValidateEncoding(data: string, encoding: any): void {
  if (__bufNormalizeEncoding(encoding) === "hex" && Number(data.length) % 2 !== 0) {
    throw new ERR_INVALID_ARG_VALUE(
      "encoding",
      encoding,
      "is invalid for data of length " + Number(data.length),
    );
  }
}

// ---------------------------------------------------------------------------
// Bytes in, bytes out
// ---------------------------------------------------------------------------

// Is this a byte view this module can read? `Buffer.isBuffer` answers `true`
// for every `Uint8Array`-family view (they share one runtime type in this
// engine) and `false` for a string, a number, `null` and a plain object — so
// it is both the test and the only one available, since a view's own
// `byteLength` is unreadable through `any` (zun#38).
function __cIsByteView(value: any): boolean {
  if (value === null || value === undefined) return false;
  return (value instanceof Uint8Array) || ArrayBuffer.isView(value);
}

// A data argument as base64, accepting what Node's `update()` accepts: a
// string in the given encoding, or any byte view (whose presence makes the
// encoding irrelevant, as in Node).
function __cToBase64(data: any, encoding: any, name: string): string {
  if (typeof data === "string") {
    const text: string = data;
    __cValidateEncoding(text, encoding);
    // The local has a declared type because `Buffer.from` of an `any` does
    // not compile (zun#58).
    const bytes: Buffer = Buffer.from(text, __cInputEncoding(encoding));
    return bytes.toString("base64");
  }
  if (__cIsByteView(data)) {
    const view: Buffer = __cAsBuffer(data);
    return view.toString("base64");
  }
  throw new ERR_INVALID_ARG_TYPE(
    name,
    ["string", "Buffer", "TypedArray", "DataView"],
    data,
  );
}

// A KDF input (`password`, `salt`, `info`): Node's `getArrayBufferOrView`,
// which also takes a bare `ArrayBuffer` / `SharedArrayBuffer`.
function __cKdfToBase64(data: any, name: string): string {
  if (data instanceof ArrayBuffer || data instanceof SharedArrayBuffer) {
    const bytes: Buffer = Buffer.from(data);
    return bytes.toString("base64");
  }
  return __cToBase64(data, undefined, name);
}

// The encoding a string data argument is decoded with: Node's default is
// utf8, and `'buffer'` means the same thing for a string input.
function __cInputEncoding(encoding: any): string {
  if (encoding === undefined || encoding === null) return "utf8";
  const name: string = String(encoding);
  if (name === "" || name === "buffer") return "utf8";
  const normalized: string = __bufNormalizeEncoding(name);
  if (normalized === "") throw new ERR_UNKNOWN_ENCODING(encoding);
  return normalized;
}

// A key argument as base64. Node accepts a string (in `encoding`), any byte
// view, or a `KeyObject` of type `'secret'`.
function __cKeyToBase64(key: any, encoding: any, name: string): string {
  if (key !== null && key !== undefined && __cIsKeyObject(key)) {
    const held: any = key;
    if (String(held.type) !== "secret") {
      throw new ERR_INVALID_ARG_TYPE(name, "KeyObject of type secret", key);
    }
    return String(held.__cBase64);
  }
  if (typeof key === "string") {
    const text: string = key;
    const bytes: Buffer = Buffer.from(text, __cInputEncoding(encoding));
    return bytes.toString("base64");
  }
  if (key instanceof ArrayBuffer || key instanceof SharedArrayBuffer) {
    const bytes: Buffer = Buffer.from(key);
    return bytes.toString("base64");
  }
  if (key instanceof CryptoKey) {
    const crypto_key: any = key;
    return String(crypto_key.__cKeyObject.__cBase64);
  }
  if (__cIsByteView(key)) {
    const view: Buffer = __cAsBuffer(key);
    return view.toString("base64");
  }
  throw new ERR_INVALID_ARG_TYPE(
    name,
    [
      "string",
      "ArrayBuffer",
      "Buffer",
      "TypedArray",
      "DataView",
      "KeyObject",
      "CryptoKey",
    ],
    key,
  );
}

// base64 bytes as the value Node answers: a `Buffer` when no encoding (or
// `'buffer'`) was asked for, otherwise the string in that encoding.
//
// `String(encoding)` is deliberate rather than defensive: Node calls
// `toString()` on the encoding argument, so an object whose `toString` throws
// propagates that error — which is exactly what `test-crypto-hash.js` and
// `test-crypto-hmac.js` assert after the segfault of nodejs/node#9819.
function __cFromBase64(base64: string, encoding: any): any {
  const bytes: Buffer = Buffer.from(base64, "base64");
  if (encoding === undefined || encoding === null) return bytes;
  const name: string = String(encoding);
  if (name === "buffer") return bytes;
  const normalized: string = __bufNormalizeEncoding(name);
  if (normalized === "") throw new ERR_UNKNOWN_ENCODING(name);
  return bytes.toString(normalized);
}

// ---------------------------------------------------------------------------
// Deprecation warnings
// ---------------------------------------------------------------------------
//
// Node emits each of these once per process, through `internal/util`'s
// `deprecate`, and three corpus files assert them with `common.expectWarning`.
// The emitted-once bookkeeping is a module-level table rather than a closure
// so that every call site shares it.

const __cWarned: any = { DEP0179: false, DEP0181: false, DEP0182: false, DEP0198: false };

function __cEmitWarning(code: string, message: string): void {
  if (__cWarned[code] === true) return;
  __cWarned[code] = true;
  process.emitWarning(message, "DeprecationWarning", code);
}

// DEP0198: a SHAKE digest with no explicit `options.outputLength`.
function __cWarnDefaultShakeLength(alg: string): void {
  const lowered: string = alg.toLowerCase();
  if (lowered !== "shake128" && lowered !== "shake256") return;
  __cEmitWarning(
    "DEP0198",
    "Creating SHAKE128/256 digests without an explicit options.outputLength is deprecated.",
  );
}

// `options.outputLength` as the native wants it: `-1` for absent.
function __cOutputLength(options: any): number {
  if (options === undefined || options === null) return -1;
  if (typeof options !== "object") return -1;
  const requested: any = options.outputLength;
  if (requested === undefined) return -1;
  __cValidateUint32(requested, "options.outputLength");
  return Number(requested);
}

// ---------------------------------------------------------------------------
// Hash and Hmac
// ---------------------------------------------------------------------------
//
// Both are `Transform` streams in Node: writing feeds `update()` and the end
// of the writable side pushes the digest. The hooks are installed through
// `src/stream/stream.ts`' option store rather than by assigning to the
// `_transform` / `_flush` accessors, for the reason the header note gives.

// `Hash.prototype._transform` / `Hmac.prototype._transform`.
// Synchronous callback, as Node's `Hash.prototype._transform` has: see
// `__cCipherTransformHook`.
function __cDigestTransformHook(self: any, chunk: any, encoding: any, cb: any): void {
  let failure: any = null;
  try {
    self.update(chunk, encoding);
  } catch (error) {
    failure = error;
  }
  cb(failure === null ? undefined : failure);
}

// The finalized digest, computed once and cached on the object.
//
// Both `digest()` and the stream's `_flush` need it, and either can run first:
// a write completes on a later tick here, so `hash.end(x); hash.digest('hex')`
// finalizes through `digest()` and the flush follows. Caching makes the two
// answer the same bytes from one native finalization, and releases the handle
// as soon as it can no longer be needed.
function __cFinalizeDigest(self: any): string {
  if (self._digest === null) {
    self._digest = __cPayload(__cNative.cryptoHashDigest(Number(self._handle)));
    __cNative.cryptoHashFree(Number(self._handle));
  }
  return String(self._digest);
}

// `Hash.prototype._flush`: the end of the writable side is the digest.
//
// This finalizes the *handle* rather than calling `digest()`, which is what
// Node's own `_flush` does — and the difference is observable: after piping
// into a hash, `hash.digest('hex')` still answers the digest instead of
// `ERR_CRYPTO_HASH_FINALIZED`, because the `finalized` flag lives in the JS
// layer and `_flush` never sets it. `test-crypto-hash-stream-pipe.js` asserts
// exactly that (it is the regression test for nodejs/node#28245).
function __cDigestFlushHook(self: any, cb: any): void {
  let failure: any = null;
  try {
    self.push(Buffer.from(__cFinalizeDigest(self), "base64"));
  } catch (error) {
    failure = error;
  }
  cb(failure === null ? undefined : failure);
}

// `process.nextTick`, through `../process/process.ts`' FIFO queue — which is
// also what the harness watches to decide the loop has gone quiet.
function __cTick(fn: any, a?: any, b?: any): void {
  if (fn === undefined || fn === null) return;
  if (a === undefined) {
    __processNextTick(fn);
  } else if (b === undefined) {
    __processNextTick(fn, a);
  } else {
    __processNextTick(fn, a, b);
  }
}

// Invoke a callback that has no receiver of its own, unboxing it first: a
// callable that crossed the `any` lane arrives as a `functionBox` record
// (zun#17/#50) which carries no `call` of its own.
function __cInvoke(fn: any, args: any[]): any {
  if (fn === undefined || fn === null) return undefined;
  const target: any = __evUnbox(fn);
  return target(...args);
}

// The shared half of `Hash` and `Hmac`: a native handle plus the
// `finalized` flag Node keeps in JavaScript (the native state survives a
// digest, and `ERR_CRYPTO_HASH_FINALIZED` is this layer's rule, not
// OpenSSL's).
class __CryptoDigestBase extends Transform {
  // Every field is `any`, not laziness — see the header note.
  _handle: any = 0;
  _finalized: any = false;
  _algorithm: any = "";
  _outputLength: any = -1;
  _isHmac: any = false;
  // The finalized digest as base64, or `null` while the state is still open.
  // See `__cFinalizeDigest`.
  _digest: any = null;

  constructor(options: any) {
    super(options);
    const self: any = this;
    __sSetOptFn(self, "transform", function (chunk: any, encoding: any, cb: any): void {
      __cDigestTransformHook(self, chunk, encoding, cb);
    });
    __sSetOptFn(self, "flush", function (cb: any): void {
      __cDigestFlushHook(self, cb);
    });
  }

  update(data: any, inputEncoding?: any): any {
    if (this._finalized === true) throw new ERR_CRYPTO_HASH_FINALIZED();
    const base64: string = __cToBase64(data, inputEncoding, "data");
    __cPayload(__cNative.cryptoHashUpdate(Number(this._handle), base64));
    return this;
  }

  digest(outputEncoding?: any): any {
    if (this._finalized === true) {
      // A second `hmac.digest()` answers an empty digest in Node (the
      // context is gone); a second `hash.digest()` is an error.
      if (this._isHmac === true) return __cFromBase64("", outputEncoding);
      throw new ERR_CRYPTO_HASH_FINALIZED();
    }
    // The encoding is resolved *before* the object is marked finalized, so an
    // encoding whose `toString` throws leaves it usable, as in Node.
    const answer: any = __cFromBase64(__cFinalizeDigest(this), outputEncoding);
    this._finalized = true;
    return answer;
  }
}

class __CHashClass extends __CryptoDigestBase {
  constructor(algorithm: any, options?: any) {
    super(options);
    __cValidateString(algorithm, "algorithm");
    const name: string = algorithm;
    const requested: number = __cOutputLength(options);
    if (requested < 0) __cWarnDefaultShakeLength(name);
    // `createHash('xyzzy')` is a code-less `Error` in Node ("Digest method not
    // supported"), while every *other* consumer of a digest name reports
    // `ERR_CRYPTO_INVALID_DIGEST`. The native answers the latter, so this is
    // the one place that rewrites it.
    const result: any = __cNative.cryptoHashInit(name, requested);
    if (String(result).charAt(0) !== "+") {
      const error: any = __cTakeError();
      if (String(error.code) === "ERR_CRYPTO_INVALID_DIGEST") {
        throw new Error("Digest method not supported");
      }
      throw error;
    }
    this._handle = Number(String(result).slice(1));
    this._algorithm = name;
    this._outputLength = requested;
  }

  // `Hash.prototype.copy([options])`: a duplicate of the state, optionally
  // with a different XOF output length.
  copy(options?: any): any {
    if (this._finalized === true) throw new ERR_CRYPTO_HASH_FINALIZED();
    // A copy without `options.outputLength` takes the algorithm's default
    // XOF length, not the original's (`createHash('shake256', {
    // outputLength: 0 }).copy()` digests 32 bytes in Node).
    let requested: number = __cOutputLength(options);
    if (requested < 0) requested = __cDefaultXofLength(String(this._algorithm));
    const payload: string = __cPayload(
      __cNative.cryptoHashCopy(Number(this._handle), requested),
    );
    const copy: any = new __CHashClass(String(this._algorithm), options);
    // The fresh `Hash` allocated a handle of its own in its constructor;
    // replace it with the cloned state and release the unused one.
    __cNative.cryptoHashFree(Number(copy._handle));
    copy._handle = Number(payload);
    return copy;
  }
}

// `Hash` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function Hash(algorithm?: any, options?: any): any {
  __cEmitWarning("DEP0179", "crypto.Hash constructor is deprecated.");
  return new __CHashClass(algorithm, options);
}
(Hash as any).prototype = __CHashClass.prototype;

// The default output length of an XOF digest (`shake128`/`shake256`), or -1
// for a fixed-length one, which keeps the length the native already has.
function __cDefaultXofLength(name: string): number {
  const lower: string = name.toLowerCase();
  if (lower === "shake128") return 16;
  if (lower === "shake256") return 32;
  return -1;
}

class __CHmacClass extends __CryptoDigestBase {
  constructor(algorithm: any, key: any, options?: any) {
    super(options);
    this._isHmac = true;
    __cValidateString(algorithm, "hmac");
    const name: string = algorithm;
    const keyBase64: string = __cKeyToBase64(key, __cOptionEncoding(options), "key");
    this._handle = Number(__cPayload(__cNative.cryptoHmacInit(name, keyBase64)));
    this._algorithm = name;
  }
}

// `Hmac` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function Hmac(hmac?: any, key?: any, options?: any): any {
  __cEmitWarning("DEP0181", "crypto.Hmac constructor is deprecated.");
  return new __CHmacClass(hmac, key, options);
}
(Hmac as any).prototype = __CHmacClass.prototype;

// `options.encoding`, which is how a string key's encoding reaches
// `createHmac`.
function __cOptionEncoding(options: any): any {
  if (options === undefined || options === null) return undefined;
  if (typeof options !== "object") return undefined;
  return options.encoding;
}

// ---------------------------------------------------------------------------
// Cipheriv and Decipheriv
// ---------------------------------------------------------------------------

// `Cipher.prototype._transform`. Like Node's, the callback runs
// synchronously: a deferred one leaves `end(data); read()` reading only the
// `update()` output, because `_flush` (and so `final()`'s block) would come a
// tick later (`test-crypto-cipheriv-decipheriv.js`' streaming case).
function __cCipherTransformHook(self: any, chunk: any, encoding: any, cb: any): void {
  let failure: any = null;
  try {
    self.push(self.update(chunk, encoding));
  } catch (error) {
    failure = error;
  }
  cb(failure === null ? undefined : failure);
}

// `Cipher.prototype._flush`.
function __cCipherFlushHook(self: any, cb: any): void {
  let failure: any = null;
  try {
    self.push(self.final());
  } catch (error) {
    failure = error;
  }
  cb(failure === null ? undefined : failure);
}

class __CryptoCipherBase extends Transform {
  _handle: any = 0;
  _encrypt: any = true;
  _finalized: any = false;
  // The single `StringDecoder` Node keeps for the output encoding. Its
  // presence is what makes a *second*, different output encoding the
  // "Cannot change encoding" assertion `test-crypto-encoding-validation-error`
  // asserts.
  _decoderEncoding: any = null;
  _decoder: any = null;

  constructor(encrypt: boolean, handle: number, options: any) {
    super(options);
    this._handle = handle;
    this._encrypt = encrypt;
    const self: any = this;
    __sSetOptFn(self, "transform", function (chunk: any, encoding: any, cb: any): void {
      __cCipherTransformHook(self, chunk, encoding, cb);
    });
    __sSetOptFn(self, "flush", function (cb: any): void {
      __cCipherFlushHook(self, cb);
    });
  }

  update(data: any, inputEncoding?: any, outputEncoding?: any): any {
    if (this._finalized === true) throw new ERR_CRYPTO_INVALID_STATE("update");
    // OpenSSL's `EVP_CipherUpdate` takes an `int` length and the output may
    // be a block longer than the input, so Node refuses an input within a
    // block of INT_MAX (nodejs/node#45757) -- before it is ever copied.
    if (__cIsByteView(data) && Number(data.byteLength) > 2147483647 - 32) {
      throw new NodeRangeError("ERR_OUT_OF_RANGE", "The value of \"data.byteLength\" is out of range.");
    }
    const base64: string = __cToBase64(data, inputEncoding, "data");
    // The output encoding is resolved before the cipher runs, so a bad one
    // leaves the state untouched — the order Node's `getDecoder` imposes.
    const wanted: any = __cResolveOutputEncoding(this, outputEncoding);
    const produced: string = __cPayload(
      __cNative.cryptoCipherUpdate(Number(this._handle), base64),
    );
    return __cCipherOut(this, produced, wanted);
  }

  final(outputEncoding?: any): any {
    if (this._finalized === true) throw new ERR_CRYPTO_INVALID_STATE("final");
    // Unlike `update`, Node's `final` runs the cipher *before* it resolves
    // the output encoding, so an AEAD tag failure wins over a changed
    // encoding (`test-crypto-authenticated.js`' tampered vectors).
    const payload: string = __cPayload(__cNative.cryptoCipherFinal(Number(this._handle)));
    const wanted: any = __cResolveOutputEncoding(this, outputEncoding);
    const fields: string[] = payload.split(__C_US);
    this._finalized = true;
    // A member of a `string[]` reads back as an `any`, and `Buffer.from` of
    // an `any` does not compile (zun#58), so each field goes through a local
    // of declared type.
    const produced: string = fields[0];
    if (Number(fields.length) > 1) {
      const tag: string = fields[1];
      if (tag !== "") this._authTag = Buffer.from(tag, "base64");
    }
    return __cCipherOut(this, produced, wanted);
  }

  setAutoPadding(value?: any): any {
    const on: boolean = value === undefined ? true : value ? true : false;
    __cPayload(__cNative.cryptoCipherSetAutoPadding(Number(this._handle), on));
    return this;
  }

  setAAD(aad: any, options?: any): any {
    const encoding: any = __cOptionEncoding(options);
    const base64: string = __cToBase64(aad, encoding, "aad");
    __cPayload(__cNative.cryptoCipherSetAAD(Number(this._handle), base64));
    return this;
  }

  getAuthTag(): any {
    if (this._encrypt !== true || this._authTag === null) {
      throw new ERR_CRYPTO_INVALID_STATE("getAuthTag");
    }
    return this._authTag;
  }

  setAuthTag(tag: any, encoding?: any): any {
    // Only a *decrypting* AEAD takes a tag; Node reports anything else as a
    // state error rather than letting the length check speak first.
    if (this._encrypt === true || Number(__cNative.cryptoCipherTagLength(Number(this._handle))) === 0) {
      throw new ERR_CRYPTO_INVALID_STATE("setAuthTag");
    }
    const base64: string = __cToBase64(tag, encoding, "buffer");
    const bytes: Buffer = Buffer.from(base64, "base64");
    const length: number = Number(bytes.length);
    const explicit: number = Number(this._explicitTagLength);
    if (explicit >= 0) {
      // With `options.authTagLength` given, the tag must be exactly that long.
      if (length !== explicit) {
        throw new ERR_CRYPTO_INVALID_AUTH_TAG(" length: " + length);
      }
    } else if (!__cValidTagLength(String(this._mode), length)) {
      throw new ERR_CRYPTO_INVALID_AUTH_TAG(" length: " + length);
    } else if (String(this._mode) === "gcm" && length < 16) {
      // DEP0182: a short GCM tag accepted without having been declared.
      __cEmitWarning(
        "DEP0182",
        "Using AES-GCM authentication tags of less than 128 bits without " +
          "specifying the authTagLength option when initializing decryption " +
          "is deprecated.",
      );
    }
    __cPayload(__cNative.cryptoCipherSetAuthTag(Number(this._handle), base64));
    return this;
  }

  // Node's `Cipheriv` has no `_authTag`, `_mode` or `_explicitTagLength` of
  // its own; the fields are declared here because an undeclared write on a
  // class instance is a compile error in this engine. `_mode` is the
  // catalogue's mode name and `_explicitTagLength` is `options.authTagLength`
  // or `-1`, which together decide what `setAuthTag` accepts.
  _authTag: any = null;
  _mode: any = "";
  _explicitTagLength: any = -1;
}

// The tag lengths an AEAD accepts when none was declared: OpenSSL's GCM set,
// and 16 for ChaCha20-Poly1305 (whose tag is always a full Poly1305 output).
function __cValidTagLength(mode: string, length: number): boolean {
  if (mode === "gcm") {
    return length === 4 || length === 8 || (length >= 12 && length <= 16);
  }
  return length === 16;
}

// The catalogue's mode name for a cipher, which `setAuthTag` needs and the
// native already knows.
function __cCipherMode(cipher: any): string {
  const record: any = __cMaybePayload(__cNative.cryptoCipherSpec(String(cipher)));
  if (record === undefined) return "";
  const fields: string[] = String(record).split(__C_US);
  return fields[6];
}

// `options.authTagLength`, or `-1` when it was not given.
function __cExplicitTagLength(options: any): number {
  if (options === undefined || options === null) return -1;
  if (typeof options !== "object") return -1;
  const requested: any = options.authTagLength;
  if (requested === undefined) return -1;
  return Number(requested);
}

// `getDecoder(this._decoder, encoding)`: the normalised output encoding, or
// `null` for "answer a Buffer". Changing a chosen encoding is the assertion
// failure Node's `assert(decoder.encoding === encoding)` produces.
function __cResolveOutputEncoding(self: any, encoding: any): any {
  if (encoding === undefined || encoding === null) return null;
  const name: string = String(encoding);
  if (name === "buffer") return null;
  const normalized: string = __bufNormalizeEncoding(name);
  if (normalized === "") throw new ERR_UNKNOWN_ENCODING(name);
  const current: any = self._decoderEncoding;
  if (current !== null && String(current) !== normalized) {
    throw new Error("Cannot change encoding");
  }
  return normalized;
}

// The value a `update()` / `final()` answers: raw bytes, or the string the
// per-stream `StringDecoder` produces (which is stateful, so a multi-byte
// character split across two chunks still comes out whole).
function __cCipherOut(self: any, base64: string, encoding: any): any {
  const bytes: Buffer = Buffer.from(base64, "base64");
  if (encoding === null) return bytes;
  const name: string = String(encoding);
  if (self._decoderEncoding === null) {
    self._decoderEncoding = name;
    self._decoder = new StringDecoder(name);
  }
  const decoder: any = self._decoder;
  return decoder.write(bytes);
}

class __CCipherivClass extends __CryptoCipherBase {
  constructor(cipher: any, key: any, iv: any, options?: any) {
    super(true, __cCipherInit(cipher, true, key, iv, options), options);
    this._mode = __cCipherMode(cipher);
    this._explicitTagLength = __cExplicitTagLength(options);
  }
}

// `Cipheriv` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function Cipheriv(cipher?: any, key?: any, iv?: any, options?: any): any {
  return new __CCipherivClass(cipher, key, iv, options);
}
(Cipheriv as any).prototype = __CCipherivClass.prototype;

class __CDecipherivClass extends __CryptoCipherBase {
  constructor(cipher: any, key: any, iv: any, options?: any) {
    super(false, __cCipherInit(cipher, false, key, iv, options), options);
    this._mode = __cCipherMode(cipher);
    this._explicitTagLength = __cExplicitTagLength(options);
  }
}

// `Decipheriv` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function Decipheriv(cipher?: any, key?: any, iv?: any, options?: any): any {
  return new __CDecipherivClass(cipher, key, iv, options);
}
(Decipheriv as any).prototype = __CDecipherivClass.prototype;

// The native `init`, with Node's argument validation in front of it. Runs as
// an argument expression of the `super(...)` call, because nothing may precede
// `super` in a TypeScript constructor.
function __cCipherInit(
  cipher: any,
  encrypt: boolean,
  key: any,
  iv: any,
  options: any,
): number {
  __cValidateString(cipher, "cipher");
  const name: string = cipher;
  const encoding: any = __cOptionEncoding(options);
  const keyBase64: string = __cKeyToBase64(key, encoding, "key");
  // `null` is how a caller says "no IV" (ECB, or a mode that rejects it);
  // `undefined` is a missing argument, `ERR_INVALID_ARG_TYPE` in Node.
  if (iv === undefined) throw new ERR_INVALID_ARG_TYPE("iv", ["string", "ArrayBuffer", "Buffer", "TypedArray", "DataView"], iv);
  let ivBase64: string = "";
  if (iv !== null) {
    ivBase64 = __cToBase64(iv, encoding, "iv");
  }
  let authTagLength: number = -1;
  if (options !== undefined && options !== null && typeof options === "object") {
    const requested: any = options.authTagLength;
    if (requested !== undefined) {
      authTagLength = __cValidateUint32(requested, "options.authTagLength");
    }
  }
  return Number(
    __cPayload(__cNative.cryptoCipherInit(name, encrypt, keyBase64, ivBase64, authTagLength)),
  );
}

// ---------------------------------------------------------------------------
// KeyObject
// ---------------------------------------------------------------------------
//
// One class for all three types. A `'secret'` key holds its bytes; a
// `'private'` key holds its PKCS#8 document and a `'public'` key its SPKI
// document, both DER, both base64 — the one canonical form `src/crypto/asym.rs`
// parses on every call, so a key needs no native handle and no lifetime. Every
// other encoding (PEM, PKCS#1, SEC1, encrypted PKCS#8, JWK) is converted on
// the way in (`__cImportKey`) and on the way out (`export`).

class ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE extends NodeTypeError {
  constructor(actual: string, expected: string) {
    super(
      "ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE",
      "Invalid key object type " + actual + ", expected " + expected + ".",
    );
  }
}

class ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS extends NodeError {
  constructor(message: string) {
    super("ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS", message);
  }
}

class __CErrIncompatibleOptionPair extends NodeTypeError {
  constructor(a: string, b: string) {
    super(
      "ERR_INCOMPATIBLE_OPTION_PAIR",
      'Option "' + a + '" cannot be used in combination with option "' + b + '"',
    );
  }
}

function __cNewKeyObject(type: string, base64: any): any {
  return new KeyObject(type, { __cDer: base64 });
}

class KeyObject {
  type: any = "secret";
  // The bytes (secret) or the DER document (asymmetric), base64. Named with
  // the module prefix because it is not part of Node's surface.
  __cBase64: any = "";
  __cInfo: any = undefined;
  // Node's `new KeyObject(type, handle)`: the handle is an internal object,
  // here `{ __cDer: base64 }` (see `__cNewKeyObject`).
  constructor(type: any, handle: any) {
    if (type !== "secret" && type !== "public" && type !== "private") {
      throw new ERR_INVALID_ARG_VALUE("type", type, "is invalid");
    }
    if (handle === null || typeof handle !== "object") {
      throw new ERR_INVALID_ARG_TYPE("handle", "object", handle);
    }
    this.type = type;
    this.__cBase64 = handle.__cDer;
  }

  // `Symbol.toStringTag` is `'KeyObject'` in Node.
  toString(): string {
    return "[object KeyObject]";
  }

  // `KeyObject.from(cryptoKey)`.
  static from(key: any): any {
    if (!(key instanceof CryptoKey)) {
      throw new ERR_INVALID_ARG_TYPE("key", "CryptoKey", key);
    }
    const held: any = key;
    return held.__cKeyObject;
  }

  get symmetricKeySize(): any {
    if (String(this.type) !== "secret") return undefined;
    const bytes: Buffer = Buffer.from(String(this.__cBase64), "base64");
    return Number(bytes.length);
  }

  get asymmetricKeyType(): any {
    if (String(this.type) === "secret") return undefined;
    return __cKeyInfo(this)[0];
  }

  get asymmetricKeyDetails(): any {
    if (String(this.type) === "secret") return undefined;
    const info: string[] = __cKeyInfo(this);
    if (info[0] === "rsa" || (info[0] === "rsa-pss" && info[4] === "")) {
      return {
        modulusLength: Number(info[1]),
        publicExponent: __cBigInt(info[2]),
      };
    }
    if (info[0] === "rsa-pss") {
      return {
        modulusLength: Number(info[1]),
        publicExponent: __cBigInt(info[2]),
        hashAlgorithm: info[4],
        mgf1HashAlgorithm: info[5],
        saltLength: Number(info[6]),
      };
    }
    if (info[0] === "ec") return { namedCurve: info[3] };
    if (info[0] === "dsa") {
      return { modulusLength: Number(info[1]), divisorLength: Number(info[2]) };
    }
    return {};
  }

  export(options?: any): any {
    const kind: string = String(this.type);
    if (kind === "secret") {
      const bytes: Buffer = Buffer.from(String(this.__cBase64), "base64");
      if (options !== undefined && options !== null && typeof options === "object") {
        const format: any = options.format;
        if (format !== undefined && String(format) === "jwk") {
          return { kty: "oct", k: __cBase64Url(String(this.__cBase64)) };
        }
        if (format !== undefined && String(format) !== "buffer") {
          throw new ERR_INVALID_ARG_VALUE("options.format", format, "must be one of: 'buffer', 'jwk'");
        }
      }
      return bytes;
    }
    // An asymmetric key has no default encoding: `export()` with no options
    // object is `ERR_INVALID_ARG_TYPE`, as `parseKeyEncoding` makes it.
    __cValidateObject(options, "options");
    return __cExportKey(this, options, "options");
  }

  // The structured clone `MessagePort.postMessage` takes.
  __zunClone(): any {
    return __cNewKeyObject(String(this.type), this.__cBase64);
  }

  // `keyObject.toCryptoKey(algorithm, extractable, keyUsages)`.
  toCryptoKey(algorithm: any, extractable: any, keyUsages: any): any {
    const alg: any = __cAlgorithm(algorithm);
    return __cMakeCryptoKey(this, alg, __cKeyAlgorithmName(alg), Boolean(extractable), keyUsages);
  }

  equals(other: any): boolean {
    if (!__cIsKeyObject(other)) {
      throw new ERR_INVALID_ARG_TYPE("otherKeyObject", "KeyObject", other);
    }
    const held: any = other;
    if (String(held.type) !== String(this.type)) return false;
    const a: string = String(this.__cBase64);
    const b: string = String(held.__cBase64);
    if (String(this.type) !== "secret") return a === b;
    const left: Buffer = Buffer.from(a, "base64");
    const right: Buffer = Buffer.from(b, "base64");
    if (Number(left.length) !== Number(right.length)) return false;
    return Boolean(__cNative.cryptoTimingSafeEqual(a, b));
  }
}

// `asymmetricKeyType`, modulus length, public exponent, curve — cached, since
// a key is immutable.
function __cKeyInfo(key: any): string[] {
  if (key.__cInfo === undefined) {
    const payload: string = __cPayload(
      __cNative.cryptoKeyInfo(String(key.type), String(key.__cBase64)),
    );
    key.__cInfo = payload.split(__C_US);
  }
  const info: string[] = key.__cInfo;
  return info;
}

function __cBigInt(decimal: string): any {
  if (typeof BigInt === "function") return BigInt(decimal);
  return Number(decimal);
}

// base64 → base64url without padding (JWK), and back.
function __cBase64Url(base64: string): string {
  return base64.split("+").join("-").split("/").join("_").split("=").join("");
}

function __cFromBase64Url(text: string): string {
  return text.split("-").join("+").split("_").join("/");
}

// A key's bytes (`key`, possibly in `encoding`) as base64, for the import.
function __cKeyBytes(data: any, encoding: any, name: string): string {
  if (typeof data === "string") {
    const text: string = data;
    const bytes: Buffer = Buffer.from(text, __cInputEncoding(encoding));
    return bytes.toString("base64");
  }
  if (data instanceof ArrayBuffer) {
    const bytes: Buffer = Buffer.from(data);
    return bytes.toString("base64");
  }
  if (__cIsByteView(data)) {
    const view: Buffer = __cAsBuffer(data);
    return view.toString("base64");
  }
  throw new ERR_INVALID_ARG_TYPE(
    name,
    ["string", "ArrayBuffer", "Buffer", "TypedArray", "DataView"],
    data,
  );
}

// Import any key input Node accepts, answering `[kind, der]`. With
// `wantPrivate` false a private input still answers its own (private)
// document: every native that takes a public key derives it.
function __cImportKey(input: any, wantPrivate: boolean, name: string): string[] {
  if (__cIsKeyObject(input)) {
    const held: any = input;
    const kind: string = String(held.type);
    if (kind === "secret") {
      throw new ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE(
        "secret",
        wantPrivate ? "private" : "private or public",
      );
    }
    if (wantPrivate && kind !== "private") {
      throw new ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE(kind, "private");
    }
    return [kind, String(held.__cBase64)];
  }
  let data: any = input;
  let format: string = "pem";
  let type: string = "";
  let passphrase: string = "";
  let hasPassphrase: boolean = false;
  let encoding: any = undefined;
  if (
    input !== null &&
    typeof input === "object" &&
    !__cIsByteView(input) &&
    !(input instanceof ArrayBuffer)
  ) {
    data = input.key;
    if (__cIsKeyObject(data)) return __cImportKey(data, wantPrivate, name);
    if (input.format !== undefined) format = String(input.format);
    if (input.type !== undefined) type = String(input.type);
    encoding = input.encoding;
    if (input.passphrase !== undefined && input.passphrase !== null) {
      passphrase = __cKeyBytes(input.passphrase, undefined, "options.passphrase");
      hasPassphrase = true;
    }
    if (format === "jwk") {
      __cValidateObject(data, name + ".key");
      return __cImportJwk(data, wantPrivate);
    }
    if (format !== "pem" && format !== "der") {
      throw new ERR_INVALID_ARG_VALUE(name + ".format", input.format, "must be one of: 'pem', 'der', 'jwk'");
    }
    if (format === "der" && type === "") {
      throw new ERR_INVALID_ARG_VALUE(name + ".type", input.type, "must be one of: 'pkcs1', 'spki', 'pkcs8', 'sec1'");
    }
    // A private key cannot be read as SPKI; Node's `parseKeyFormatAndType`
    // rejects the encoding before any parsing (nodejs/node#29904).
    if (wantPrivate && type === "spki") {
      throw new ERR_INVALID_ARG_VALUE("options.type", input.type, "is invalid");
    }
  } else if (
    typeof input !== "string" &&
    !__cIsByteView(input) &&
    !(input instanceof ArrayBuffer)
  ) {
    throw new ERR_INVALID_ARG_TYPE(
      name,
      ["string", "ArrayBuffer", "Buffer", "TypedArray", "DataView", "KeyObject", "CryptoKey"],
      input,
    );
  }
  const bytes: string = __cKeyBytes(data, encoding, name);
  const payload: string = __cPayload(
    __cNative.cryptoKeyImport(bytes, format, type, passphrase, hasPassphrase, wantPrivate),
  );
  return payload.split(__C_US);
}

function __cJwkField(jwk: any, field: string): string {
  const value: any = jwk[field];
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new ERR_INVALID_ARG_TYPE("key." + field, "string", value);
  }
  const text: string = value;
  return text;
}

// The ML-DSA / ML-KEM `asymmetricKeyType`s (`src/crypto/pqc.rs`).
const __C_PQC_TYPES: string[] = [
  "ml-dsa-44", "ml-dsa-65", "ml-dsa-87", "ml-kem-512", "ml-kem-768", "ml-kem-1024",
];

// The JWK members, in the order of the native's field list. An `AKP` key
// (draft-ietf-cose-dilithium) carries `alg`, `pub` and `priv` in the `crv`,
// `x` and `d` slots.
const __C_JWK_NAMES: string[] = ["kty", "crv", "n", "e", "d", "p", "q", "dp", "dq", "qi", "x", "y"];
const __C_AKP_NAMES: string[] = ["kty", "alg", "n", "e", "priv", "p", "q", "dp", "dq", "qi", "pub", "y"];

function __cImportJwk(jwk: any, wantPrivate: boolean): string[] {
  const kty: any = jwk.kty;
  if (kty !== "RSA" && kty !== "EC" && kty !== "OKP" && kty !== "AKP") {
    throw new ERR_INVALID_ARG_VALUE("key.kty", kty, "must be one of: 'RSA', 'EC', 'OKP', 'AKP'");
  }
  if (kty === "AKP") {
    const alg: any = jwk.alg;
    if (alg !== "ML-DSA-44" && alg !== "ML-DSA-65" && alg !== "ML-DSA-87") {
      throw new ERR_INVALID_ARG_VALUE("key.alg", alg, "must be one of: 'ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'");
    }
    if (typeof jwk.pub !== "string") throw new ERR_INVALID_ARG_TYPE("key.pub", "string", jwk.pub);
    if (wantPrivate && typeof jwk.priv !== "string") {
      throw new ERR_INVALID_ARG_TYPE("key.priv", "string", jwk.priv);
    }
    const akp: string[] = [];
    for (const field of __C_AKP_NAMES) {
      const raw: string = __cJwkField(jwk, field);
      akp.push(field === "kty" || field === "alg" ? raw : __cFromBase64Url(raw));
    }
    const out: string = __cPayload(__cNative.cryptoKeyImportJwk(akp.join(__C_US), wantPrivate));
    return out.split(__C_US);
  }
  const names: string[] = __C_JWK_NAMES;
  const fields: string[] = [];
  for (const field of names) {
    const raw: string = __cJwkField(jwk, field);
    fields.push(field === "kty" || field === "crv" ? raw : __cFromBase64Url(raw));
  }
  if (wantPrivate && fields[4] === "") {
    throw new ERR_INVALID_ARG_VALUE("key.d", undefined, "must be a string");
  }
  const payload: string = __cPayload(
    __cNative.cryptoKeyImportJwk(fields.join(__C_US), wantPrivate),
  );
  return payload.split(__C_US);
}

// `keyObject.export(options)` (and the `*KeyEncoding` options of
// `generateKeyPair`) for an asymmetric key.
function __cExportKey(key: any, options: any, name: string): any {
  const kind: string = String(key.type);
  const format: any = options.format === undefined ? "pem" : options.format;
  if (format === "jwk") {
    if (options.passphrase !== undefined || options.cipher !== undefined) {
      throw new ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS("The selected key encoding jwk does not support encryption.");
    }
    const payload: string = __cPayload(
      __cNative.cryptoKeyJwk(kind, String(key.__cBase64)),
    );
    const f: string[] = payload.split(__C_US);
    const names: string[] = f[0] === "AKP" ? __C_AKP_NAMES : __C_JWK_NAMES;
    const jwk: any = {};
    for (let i: number = 0; i < names.length; i++) {
      if (f[i] !== "") jwk[names[i]] = f[i];
    }
    if (kind === "public") {
      delete jwk.d;
      delete jwk.priv;
    }
    return jwk;
  }
  if (format !== "pem" && format !== "der") {
    throw new ERR_INVALID_ARG_VALUE(name + ".format", format, "must be one of: 'pem', 'der', 'jwk'");
  }
  let type: any = options.type;
  if (type === undefined) type = kind === "public" ? "spki" : "pkcs8";
  if (kind === "public" && type !== "spki" && type !== "pkcs1") {
    throw new ERR_INVALID_ARG_VALUE(name + ".type", type, "must be one of: 'pkcs1', 'spki'");
  }
  if (kind === "private" && type !== "pkcs8" && type !== "pkcs1" && type !== "sec1") {
    throw new ERR_INVALID_ARG_VALUE(name + ".type", type, "must be one of: 'pkcs1', 'pkcs8', 'sec1'");
  }
  let cipher: string = "";
  let passphrase: string = "";
  // A passphrase without a cipher is an error, not an unencrypted export.
  if (
    kind === "private" &&
    (options.cipher === undefined || options.cipher === null) &&
    options.passphrase !== undefined && options.passphrase !== null
  ) {
    throw new ERR_INVALID_ARG_VALUE(name + ".cipher", options.cipher, "is invalid");
  }
  if (kind === "private" && options.cipher !== undefined && options.cipher !== null) {
    __cValidateString(options.cipher, name + ".cipher");
    cipher = options.cipher;
    if (options.passphrase === undefined || options.passphrase === null) {
      throw new ERR_INVALID_ARG_VALUE(name + ".passphrase", options.passphrase, "must be a string or a buffer");
    }
    passphrase = __cKeyBytes(options.passphrase, undefined, name + ".passphrase");
  }
  const payload: string = __cPayload(
    __cNative.cryptoKeyExport(kind, String(key.__cBase64), String(type), String(format), cipher, passphrase),
  );
  const bytes: Buffer = Buffer.from(payload, "base64");
  if (format === "pem") return bytes.toString("utf8");
  return bytes;
}

function __cCreatePrivateKey(key: any): any {
  if (__cIsKeyObject(key)) {
    const held: any = key;
    throw new ERR_INVALID_ARG_TYPE("key", ["string", "ArrayBuffer", "Buffer", "TypedArray", "DataView"], held);
  }
  const parts: string[] = __cImportKey(key, true, "key");
  return __cNewKeyObject("private", parts[1]);
}

function __cCreatePublicKey(key: any): any {
  if (__cIsKeyObject(key)) {
    const held: any = key;
    if (String(held.type) !== "private") {
      throw new ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE(String(held.type), "private");
    }
    return __cNewKeyObject(
      "public",
      __cPayload(__cNative.cryptoKeyDerivePublic(String(held.__cBase64))),
    );
  }
  const parts: string[] = __cImportKey(key, false, "key");
  if (parts[0] === "private") {
    return __cNewKeyObject("public", __cPayload(__cNative.cryptoKeyDerivePublic(parts[1])));
  }
  return __cNewKeyObject("public", parts[1]);
}

// ---------------------------------------------------------------------------
// generateKeyPair
// ---------------------------------------------------------------------------

function __cKeyEncoding(options: any, field: string, kind: string): any {
  const encoding: any = options[field];
  if (encoding === undefined || encoding === null) return undefined;
  // Node reports a non-object encoding as an invalid value, not a type.
  if (typeof encoding !== "object") {
    throw new ERR_INVALID_ARG_VALUE("options." + field, encoding, "is invalid");
  }
  const format: any = encoding.format;
  if (format !== "pem" && format !== "der" && format !== "jwk") {
    throw new ERR_INVALID_ARG_VALUE("options." + field + ".format", format, "is invalid");
  }
  if (format !== "jwk") {
    const type: any = encoding.type;
    const allowed: boolean = kind === "public"
      ? type === "spki" || type === "pkcs1"
      : type === "pkcs8" || type === "pkcs1" || type === "sec1";
    if (!allowed) {
      throw new ERR_INVALID_ARG_VALUE("options." + field + ".type", type, "is invalid");
    }
  }
  // The encryption half of a private encoding is checked here too, before a
  // (possibly 4096-bit) key is generated, as `parseKeyEncoding` does.
  if (kind === "private" && encoding.cipher !== undefined && encoding.cipher !== null) {
    const cipher: any = encoding.cipher;
    if (typeof cipher !== "string") {
      throw new ERR_INVALID_ARG_VALUE("options." + field + ".cipher", cipher, "is invalid");
    }
    if (__node_crypto.getCipherInfo(cipher) === undefined) throw new ERR_CRYPTO_UNKNOWN_CIPHER();
    const passphrase: any = encoding.passphrase;
    if (typeof passphrase !== "string" && !__cIsByteView(passphrase)) {
      throw new ERR_INVALID_ARG_VALUE("options." + field + ".passphrase", passphrase, "is invalid");
    }
  }
  return encoding;
}

function __cGenerateKeyPair(type: any, options: any): any {
  __cValidateString(type, "type");
  const kind: string = type;
  let opts: any = options;
  // The parameterised types have no defaults, so their options object is
  // required; the OKP types take none and may omit it.
  const needsOptions: boolean =
    kind === "rsa" || kind === "rsa-pss" || kind === "dsa" || kind === "ec" || kind === "dh";
  if (opts === undefined && !needsOptions) opts = {};
  __cValidateObject(opts, "options");
  let bits: number = 0;
  let exponent: number = 65537;
  let curve: string = "";
  if (kind === "rsa" || kind === "rsa-pss") {
    bits = __cValidateUint32(opts.modulusLength, "options.modulusLength");
    if (opts.publicExponent !== undefined) {
      exponent = __cValidateUint32(opts.publicExponent, "options.publicExponent");
    }
    if (kind === "rsa-pss") {
      // The native reads `hash US mgf1 US saltLength` from the curve slot.
      let hash: string = "";
      let mgf1: string = "";
      let saltLength: string = "";
      if (opts.hashAlgorithm !== undefined) {
        __cValidateString(opts.hashAlgorithm, "options.hashAlgorithm");
        hash = opts.hashAlgorithm;
      }
      if (opts.mgf1HashAlgorithm !== undefined) {
        __cValidateString(opts.mgf1HashAlgorithm, "options.mgf1HashAlgorithm");
        mgf1 = opts.mgf1HashAlgorithm;
      }
      if (opts.saltLength !== undefined) {
        const n: number = __cValidateInteger(opts.saltLength, "options.saltLength", 0, 2147483647);
        saltLength = "" + n;
      }
      curve = hash + __C_US + mgf1 + __C_US + saltLength;
    }
  } else if (kind === "ec") {
    __cValidateString(opts.namedCurve, "options.namedCurve");
    curve = opts.namedCurve;
    // `paramEncoding` is `named` (the only one this build writes) or
    // `explicit`; anything else is rejected as in `lib/internal/crypto/keygen.js`.
    const paramEncoding: any = opts.paramEncoding;
    if (paramEncoding !== undefined && paramEncoding !== "named" && paramEncoding !== "explicit") {
      throw new ERR_INVALID_ARG_VALUE("options.paramEncoding", paramEncoding, "is invalid");
    }
    if (curve === "Oakley-EC2N-3" || curve === "Oakley-EC2N-4") {
      const error: any = new Error("error:1C800082:Provider routines::missing OID");
      error.code = "ERR_OSSL_MISSING_OID";
      throw error;
    }
  } else if (
    kind === "ed25519" || kind === "x25519" || kind === "ed448" || kind === "x448" ||
    __C_PQC_TYPES.indexOf(kind) >= 0
  ) {
    // No parameters.
  } else if (kind === "dsa") {
    bits = __cValidateUint32(opts.modulusLength, "options.modulusLength");
    // The native reads divisorLength from the curve slot ("" for default).
    if (opts.divisorLength !== undefined && opts.divisorLength !== null) {
      const n: number = __cValidateInteger(opts.divisorLength, "options.divisorLength", 0, 2147483647);
      curve = "" + n;
    }
  } else if (kind === "dh") {
    // The native reads `prime(base64) US generator` from the curve slot.
    const group: any = opts.group;
    const prime: any = opts.prime;
    const primeLength: any = opts.primeLength;
    const generator: any = opts.generator;
    let primeBase64: string = "";
    let gen: number = 2;
    if (group !== undefined && group !== null) {
      if (prime !== undefined && prime !== null) throw new __CErrIncompatibleOptionPair("group", "prime");
      if (primeLength !== undefined && primeLength !== null) throw new __CErrIncompatibleOptionPair("group", "primeLength");
      if (generator !== undefined && generator !== null) throw new __CErrIncompatibleOptionPair("group", "generator");
      __cValidateString(group, "options.group");
      const name: string = group;
      if (__C_DH_GROUPS.indexOf(name) < 0) {
        throw new NodeError("ERR_CRYPTO_UNKNOWN_DH_GROUP", "Unknown DH group");
      }
      primeBase64 = __cPayload(__cNative.cryptoDhGroup(name));
    } else {
      if (prime !== undefined && prime !== null) {
        if (primeLength !== undefined && primeLength !== null) {
          throw new __CErrIncompatibleOptionPair("prime", "primeLength");
        }
        if (!__cIsByteView(prime)) {
          throw new ERR_INVALID_ARG_TYPE("options.prime", ["Buffer", "TypedArray", "DataView"], prime);
        }
        primeBase64 = __cToBase64(prime, undefined, "options.prime");
      } else if (primeLength !== undefined && primeLength !== null) {
        const n: number = __cValidateInteger(primeLength, "options.primeLength", 0, 2147483647);
        primeBase64 = __cPayload(__cNative.cryptoGeneratePrime(n));
      } else {
        // `ERR_MISSING_OPTION` is a TypeError in Node.
        throw new NodeTypeError(
          "ERR_MISSING_OPTION",
          "At least one of the group, prime, or primeLength options is required",
        );
      }
      if (generator !== undefined && generator !== null) {
        gen = __cValidateInteger(generator, "options.generator", 0, 2147483647);
      }
    }
    curve = primeBase64 + __C_US + gen;
  } else {
    throw new ERR_INVALID_ARG_VALUE("type", type, "must be a supported key type");
  }
  const publicEncoding: any = __cKeyEncoding(opts, "publicKeyEncoding", "public");
  const privateEncoding: any = __cKeyEncoding(opts, "privateKeyEncoding", "private");
  // JWK names only four Weierstrass curves; any other is refused at export.
  if (
    kind === "ec" &&
    ((publicEncoding !== undefined && publicEncoding.format === "jwk") ||
      (privateEncoding !== undefined && privateEncoding.format === "jwk")) &&
    ["prime256v1", "P-256", "secp256r1", "secp384r1", "P-384", "secp521r1", "P-521", "secp256k1"]
      .indexOf(curve) < 0
  ) {
    throw new NodeError("ERR_CRYPTO_JWK_UNSUPPORTED_CURVE", "Unsupported JWK EC curve: " + curve + ".");
  }
  const payload: string = __cPayload(__cNative.cryptoKeyGenerate(kind, bits, exponent, curve));
  const parts: string[] = payload.split(__C_US);
  const privateKey: any = __cNewKeyObject("private", parts[0]);
  const publicKey: any = __cNewKeyObject("public", parts[1]);
  const pub: any = publicEncoding === undefined
    ? publicKey
    : __cExportKey(publicKey, publicEncoding, "options.publicKeyEncoding");
  const priv: any = privateEncoding === undefined
    ? privateKey
    : __cExportKey(privateKey, privateEncoding, "options.privateKeyEncoding");
  return { publicKey: pub, privateKey: priv };
}

// ---------------------------------------------------------------------------
// Signatures
// ---------------------------------------------------------------------------

// `padding US saltLength US dsaEncoding`, from a key options object.
function __cSignOptions(key: any): string {
  let padding: string = "";
  let salt: string = "";
  let p1363: number = 0;


  if (
    key !== null &&
    typeof key === "object" &&
    !__cIsKeyObject(key) &&
    !__cIsByteView(key)
  ) {
    if (key.padding !== undefined) {
      const n: number = __cValidateInt32(key.padding, "key.padding");
      padding = "" + n;
    }
    if (key.saltLength !== undefined) {
      const n: number = __cValidateInt32(key.saltLength, "key.saltLength");
      salt = "" + n;
    }
    const encoding: any = key.dsaEncoding;
    if (encoding !== undefined) {
      if (encoding === "ieee-p1363") {
        p1363 = 1;
      } else if (encoding !== "der") {
        throw new ERR_INVALID_ARG_VALUE("options.dsaEncoding", encoding, "is invalid");
      }
    }
  }
  let context: string = "";
  if (
    key !== null &&
    typeof key === "object" &&
    !__cIsKeyObject(key) &&
    !__cIsByteView(key) &&
    key.context !== undefined
  ) {
    context = __cToBase64(key.context, undefined, "options.context");
  }
  return padding + __C_US + salt + __C_US + String(p1363) + __C_US + context;
}

function __cDigestName(algorithm: any): string {
  if (algorithm === undefined || algorithm === null) return "";
  __cValidateString(algorithm, "algorithm");
  const name: string = algorithm;
  return name;
}

function __cSignBytes(algorithm: string, dataBase64: string, key: any): string {
  const parts: string[] = __cImportKey(key, true, "key");
  return __cPayload(
    __cNative.cryptoSign(algorithm, parts[1], dataBase64, __cSignOptions(key)),
  );
}

function __cVerifyBytes(
  algorithm: string,
  dataBase64: string,
  key: any,
  signatureBase64: string,
): boolean {
  const parts: string[] = __cImportKey(key, false, "key");
  const payload: string = __cPayload(
    __cNative.cryptoVerify(
      algorithm,
      parts[0],
      parts[1],
      dataBase64,
      signatureBase64,
      __cSignOptions(key),
    ),
  );
  return payload === "1";
}

function __cSignData(data: any): string {
  if (!__cIsByteView(data) && typeof data !== "string") {
    throw new ERR_INVALID_ARG_TYPE("data", ["Buffer", "TypedArray", "DataView"], data);
  }
  return __cToBase64(data, undefined, "data");
}

// `Sign` / `Verify`: the data is buffered (as base64 chunks) and the one-shot
// natives run at `sign()` / `verify()`.
class __CSignClass {
  __cAlgorithm: string = "";
  __cChunks: string[] = [];
  constructor(algorithm: any, options?: any) {
    __cValidateString(algorithm, "algorithm");
    const name: string = algorithm;
    if (__cMaybePayload(__cNative.cryptoHashOne(name, "", -1)) === undefined) {
      throw new Error("Invalid digest: " + name);
    }
    this.__cAlgorithm = name;
  }
  update(data: any, encoding?: any): any {
    this.__cChunks.push(__cToBase64(data, encoding, "data"));
    return this;
  }
  write(data: any, encoding?: any): boolean {
    this.update(data, encoding);
    return true;
  }
  end(data?: any, encoding?: any): any {
    if (data !== undefined && data !== null) this.update(data, encoding);
    return this;
  }
  sign(privateKey: any, outputEncoding?: any): any {
    if (privateKey === undefined || privateKey === null) {
      throw new ERR_CRYPTO_SIGN_KEY_REQUIRED();
    }
    const signature: string = __cSignBytes(this.__cAlgorithm, __cJoinChunks(this.__cChunks), privateKey);
    return __cFromBase64(signature, outputEncoding);
  }
}

// `Sign` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function Sign(algorithm?: any, options?: any): any {
  return new __CSignClass(algorithm, options);
}
(Sign as any).prototype = __CSignClass.prototype;

class __CVerifyClass {
  __cAlgorithm: string = "";
  __cChunks: string[] = [];
  constructor(algorithm: any, options?: any) {
    __cValidateString(algorithm, "algorithm");
    const name: string = algorithm;
    if (__cMaybePayload(__cNative.cryptoHashOne(name, "", -1)) === undefined) {
      throw new Error("Invalid digest: " + name);
    }
    this.__cAlgorithm = name;
  }
  update(data: any, encoding?: any): any {
    this.__cChunks.push(__cToBase64(data, encoding, "data"));
    return this;
  }
  write(data: any, encoding?: any): boolean {
    this.update(data, encoding);
    return true;
  }
  end(data?: any, encoding?: any): any {
    if (data !== undefined && data !== null) this.update(data, encoding);
    return this;
  }
  verify(publicKey: any, signature: any, signatureEncoding?: any): boolean {
    const sig: string = __cToBase64(signature, signatureEncoding, "signature");
    return __cVerifyBytes(this.__cAlgorithm, __cJoinChunks(this.__cChunks), publicKey, sig);
  }
}

// `Verify` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function Verify(algorithm?: any, options?: any): any {
  return new __CVerifyClass(algorithm, options);
}
(Verify as any).prototype = __CVerifyClass.prototype;

class ERR_CRYPTO_SIGN_KEY_REQUIRED extends NodeError {
  constructor() {
    super("ERR_CRYPTO_SIGN_KEY_REQUIRED", "No key provided to sign");
  }
}

function __cJoinChunks(chunks: string[]): string {
  if (chunks.length === 1) return chunks[0];
  const views: Buffer[] = [];
  for (const chunk of chunks) {
    const bytes: Buffer = Buffer.from(chunk, "base64");
    views.push(bytes);
  }
  const joined: Buffer = Buffer.concat(views);
  return joined.toString("base64");
}

// ---------------------------------------------------------------------------
// RSA encryption
// ---------------------------------------------------------------------------

function __cRsaCrypt(op: string, key: any, buffer: any, defaultPadding: number): any {
  const wantPrivate: boolean = op === "privateDecrypt" || op === "privateEncrypt";
  let padding: number = defaultPadding;
  let hash: string = "";
  let label: string = "";
  if (
    key !== null &&
    typeof key === "object" &&
    !__cIsKeyObject(key) &&
    !__cIsByteView(key)
  ) {
    if (key.padding !== undefined) {
      const n: number = __cValidateInt32(key.padding, "key.padding");
      padding = n;
    }
    if (key.oaepHash !== undefined) {
      __cValidateString(key.oaepHash, "key.oaepHash");
      hash = key.oaepHash;
    }
    if (key.oaepLabel !== undefined) label = __cKeyBytes(key.oaepLabel, key.encoding, "key.oaepLabel");
  }
  // The options -- including whether `oaepHash` names a digest at all -- are
  // checked before the key is parsed, as in Node, so a bad digest with a key
  // of the wrong kind is `ERR_OSSL_EVP_INVALID_DIGEST` (test-crypto-rsa-dsa).
  if (hash !== "") {
    const probe: string = String(__cNative.cryptoHashInit(hash, -1));
    if (probe.charAt(0) !== "+") {
      __cTakeError();
      throw new NodeError("ERR_OSSL_EVP_INVALID_DIGEST", "Invalid digest");
    }
    __cNative.cryptoHashFree(Number(probe.slice(1)));
  }
  const parts: string[] = __cImportKey(key, wantPrivate, "key");
  // A string `buffer` is decoded with the key object's `encoding`, as Node's
  // `getArrayBufferOrView(buffer, 'buffer', options.encoding)` does.
  let dataEncoding: any = undefined;
  if (key !== null && typeof key === "object" && !__cIsKeyObject(key) && !__cIsByteView(key)) {
    dataEncoding = key.encoding;
  }
  let data: string = "";
  if (buffer instanceof ArrayBuffer) {
    const bytes: Buffer = Buffer.from(buffer);
    data = bytes.toString("base64");
  } else {
    data = __cToBase64(buffer, dataEncoding, "buffer");
  }
  const opts: string = String(padding) + __C_US + hash + __C_US + label;
  const payload: string = __cPayload(
    __cNative.cryptoRsaCrypt(op, parts[0], parts[1], data, opts),
  );
  return Buffer.from(payload, "base64");
}

// ---------------------------------------------------------------------------
// ECDH
// ---------------------------------------------------------------------------

class ERR_CRYPTO_ECDH_INVALID_FORMAT extends NodeTypeError {
  constructor(format: any) {
    super("ERR_CRYPTO_ECDH_INVALID_FORMAT", "Invalid ECDH format: " + String(format));
  }
}

const __C_ECDH_CURVES: string[] = ["prime256v1", "secp256r1", "secp384r1", "secp521r1", "secp256k1"];

function __cEcdhFormat(format: any): string {
  if (format === undefined || format === null) return "uncompressed";
  if (format === "compressed" || format === "uncompressed" || format === "hybrid") {
    const text: string = format;
    return text;
  }
  throw new ERR_CRYPTO_ECDH_INVALID_FORMAT(format);
}

// An uncompressed point (base64) re-encoded in `format`.
function __cEcdhPoint(curve: string, uncompressed: string, format: string): string {
  if (format === "uncompressed") return uncompressed;
  if (format === "compressed") {
    return __cPayload(__cNative.cryptoEcdhConvert(curve, uncompressed, true));
  }
  const bytes: Buffer = Buffer.from(uncompressed, "base64");
  const last: number = Number(bytes[Number(bytes.length) - 1]);
  bytes[0] = (last & 1) === 1 ? 7 : 6;
  return bytes.toString("base64");
}

class __CECDHClass {
  __cCurve: string = "";
  __cPrivate: string = "";
  __cPublic: string = "";
  constructor(curve: any) {
    __cValidateString(curve, "curve");
    const name: string = curve;
    // Any curve `getCurves()` lists is accepted here, as in Node; the ones
    // with no implementation behind them fail at their first operation.
    if (
      __C_ECDH_CURVES.indexOf(name) < 0 &&
      __cNames(__cPayload(__cNative.cryptoCurveNames())).indexOf(name) < 0
    ) {
      throw new NodeTypeError("ERR_CRYPTO_INVALID_CURVE", "Invalid EC curve name");
    }
    this.__cCurve = name;
  }
  generateKeys(encoding?: any, format?: any): any {
    const parts: string[] = __cPayload(__cNative.cryptoEcdhKeys(this.__cCurve, "")).split(__C_US);
    this.__cPrivate = parts[0];
    this.__cPublic = parts[1];
    return this.getPublicKey(encoding, format);
  }
  computeSecret(key: any, inputEncoding?: any, outputEncoding?: any): any {
    const peer: string = __cToBase64(key, inputEncoding, "key");
    // OpenSSL's `EC_KEY_check_key`: a public key set by `setPublicKey` must
    // still belong to the private key.
    if (this.__cPrivate !== "") {
      const own: string[] = __cPayload(
        __cNative.cryptoEcdhKeys(this.__cCurve, this.__cPrivate),
      ).split(__C_US);
      if (own[1] !== this.__cPublic) throw new Error("Invalid key pair");
    }
    const secret: string = __cPayload(
      __cNative.cryptoEcdhCompute(this.__cCurve, this.__cPrivate, peer),
    );
    return __cFromBase64(secret, outputEncoding);
  }
  getPublicKey(encoding?: any, format?: any): any {
    if (this.__cPublic === "") {
      throw new Error("Failed to get ECDH public key");
    }
    const point: string = __cEcdhPoint(this.__cCurve, this.__cPublic, __cEcdhFormat(format));
    return __cFromBase64(point, encoding);
  }
  getPrivateKey(encoding?: any): any {
    if (this.__cPrivate === "") {
      throw new Error("Failed to get ECDH private key");
    }
    return __cFromBase64(this.__cPrivate, encoding);
  }
  setPrivateKey(key: any, encoding?: any): any {
    const raw: string = __cToBase64(key, encoding, "key");
    const parts: string[] = __cPayload(__cNative.cryptoEcdhKeys(this.__cCurve, raw)).split(__C_US);
    this.__cPrivate = parts[0];
    this.__cPublic = parts[1];
    return this;
  }
  setPublicKey(key: any, encoding?: any): any {
    __cEmitWarning("DEP0031", "ecdh.setPublicKey() is deprecated.");
    const point: string = __cToBase64(key, encoding, "key");
    const converted: any = __cMaybePayload(__cNative.cryptoEcdhConvert(this.__cCurve, point, false));
    if (converted === undefined) {
      throw new NodeError("ERR_CRYPTO_OPERATION_FAILED", "Failed to convert Buffer to EC_POINT");
    }
    this.__cPublic = converted;
    return this;
  }
  static convertKey(key: any, curve: any, inEnc?: any, outEnc?: any, format?: any): any {
    __cValidateString(curve, "curve");
    const name: string = curve;
    const point: string = __cToBase64(key, inEnc, "key");
    const shape: string = __cEcdhFormat(format);
    // An undecodable point is Node's generic `ERR_CRYPTO_OPERATION_FAILED`
    // here (`ECDH::ConvertKey`), as it is in `setPublicKey` above.
    // An unknown curve keeps its own `ERR_CRYPTO_INVALID_CURVE`.
    const converted: string = String(__cNative.cryptoEcdhConvert(name, point, false));
    if (converted.charAt(0) !== "+") {
      const error: any = __cTakeError();
      if (String(error.code) === "ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY") {
        throw new NodeError("ERR_CRYPTO_OPERATION_FAILED", "Failed to convert Buffer to EC_POINT");
      }
      throw error;
    }
    return __cFromBase64(__cEcdhPoint(name, converted.slice(1), shape), outEnc);
  }
}

// `ECDH` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function ECDH(curve?: any): any {
  return new __CECDHClass(curve);
}
(ECDH as any).prototype = __CECDHClass.prototype;
(ECDH as any).convertKey = function (key: any, curve: any, inEnc?: any, outEnc?: any, format?: any): any {
  return __CECDHClass.convertKey(key, curve, inEnc, outEnc, format);
};

// ---------------------------------------------------------------------------
// Finite-field Diffie-Hellman
// ---------------------------------------------------------------------------

const __C_DH_GROUPS: string[] = [
  "modp1", "modp2", "modp5", "modp14", "modp15", "modp16", "modp17", "modp18",
];

// A non-negative integer as minimal big-endian bytes, base64.
function __cIntBytes(value: number): string {
  const bytes: number[] = [];
  let rest: number = value;
  while (rest > 0) {
    bytes.unshift(rest % 256);
    rest = Math.floor(rest / 256);
  }
  if (bytes.length === 0) bytes.push(0);
  const out: Buffer = Buffer.from(bytes);
  return out.toString("base64");
}

// Strip leading zero bytes, as OpenSSL's `BN_bn2bin` writes a number.
function __cTrimBase64(base64: string): string {
  const bytes: Buffer = Buffer.from(base64, "base64");
  let start: number = 0;
  const length: number = Number(bytes.length);
  while (start < length - 1 && Number(bytes[start]) === 0) start++;
  const out: Buffer = bytes.subarray(start, length);
  return out.toString("base64");
}

class __CryptoDhBase {
  __cPrime: string = "";
  __cGenerator: string = "";
  __cPrivate: string = "";
  __cPublic: string = "";
  verifyError: number = 0;
  generateKeys(encoding?: any): any {
    if (this.__cPrivate === "") {
      const length: number = Number(Buffer.from(this.__cPrime, "base64").length);
      this.__cPrivate = __cTrimBase64(__cPayload(__cNative.cryptoRandomBytes(length)));
    }
    this.__cPublic = __cTrimBase64(
      __cPayload(__cNative.cryptoModPow(this.__cGenerator, this.__cPrivate, this.__cPrime)),
    );
    return this.getPublicKey(encoding);
  }
  computeSecret(key: any, inputEncoding?: any, outputEncoding?: any): any {
    const peer: string = __cToBase64(key, inputEncoding, "key");
    // OpenSSL's `DH_check_pub_key`: a peer key of 0 or 1 is rejected.
    const peerHex: string = Buffer.from(peer, "base64").toString("hex").replace(/^(00)+/, "");
    if (peerHex === "" || peerHex === "01") throw new Error("Supplied key is too small");
    const secret: string = __cPayload(
      __cNative.cryptoModPow(peer, this.__cPrivate, this.__cPrime),
    );
    return __cFromBase64(secret, outputEncoding);
  }
  getPrime(encoding?: any): any {
    return __cFromBase64(this.__cPrime, encoding);
  }
  getGenerator(encoding?: any): any {
    return __cFromBase64(this.__cGenerator, encoding);
  }
  getPublicKey(encoding?: any): any {
    if (this.__cPublic === "") {
      throw new NodeError("ERR_CRYPTO_INVALID_STATE", "No public key - did you forget to generate one?");
    }
    return __cFromBase64(this.__cPublic, encoding);
  }
  getPrivateKey(encoding?: any): any {
    if (this.__cPrivate === "") {
      throw new NodeError("ERR_CRYPTO_INVALID_STATE", "No private key - did you forget to generate one?");
    }
    return __cFromBase64(this.__cPrivate, encoding);
  }
}

class __CDiffieHellmanClass extends __CryptoDhBase {
  constructor(sizeOrKey: any, keyEncoding?: any, generator?: any, genEncoding?: any) {
    super();
    let gen: any = generator;
    let genEnc: any = genEncoding;
    let keyEnc: any = keyEncoding;
    // `(prime, generator, genEncoding)`: Node shifts a second argument that
    // is not an encoding name into the generator slot.
    if (
      keyEnc !== undefined &&
      keyEnc !== null &&
      (typeof keyEnc !== "string" ||
        (keyEnc !== "buffer" && __bufNormalizeEncoding(keyEnc) === ""))
    ) {
      genEnc = gen;
      gen = keyEnc;
      keyEnc = undefined;
    }
    if (typeof sizeOrKey === "number") {
      const bits: number = __cValidateInt32(sizeOrKey, "sizeOrKey");
      if (bits < 2) {
        throw new __CryptoOsslError(
          "ERR_OSSL_DH_MODULUS_TOO_SMALL",
          "error:0280007E:Diffie-Hellman routines::modulus too small",
          "Diffie-Hellman routines",
          "modulus too small",
        );
      }
      this.__cPrime = __cPayload(__cNative.cryptoGeneratePrimeEx(bits, true, "", ""));
    } else {
      this.__cPrime = __cToBase64(sizeOrKey, keyEnc, "sizeOrKey");
    }
    if (gen === undefined || gen === null) {
      this.__cGenerator = __cIntBytes(2);
    } else if (typeof gen === "number") {
      // Through a fluke of history, a generator of 0 means DH_GENERATOR (2).
      const g: number = Number(gen) === 0 ? 2 : __cValidateInt32(gen, "generator");
      if (g < 2) {
        throw new __CryptoOsslError(
          "ERR_OSSL_DH_BAD_GENERATOR",
          "error:028000B6:Diffie-Hellman routines::bad generator",
          "Diffie-Hellman routines",
          "bad generator",
        );
      }
      this.__cGenerator = __cIntBytes(g);
    } else {
      this.__cGenerator = __cToBase64(gen, genEnc, "generator");
      const bytes: Buffer = Buffer.from(this.__cGenerator, "base64");
      let small: boolean = true;
      const length: number = Number(bytes.length);
      for (let i: number = 0; i < length; i++) {
        const byte: number = Number(bytes[i]);
        if (i < length - 1 ? byte !== 0 : byte > 1) small = false;
      }
      if (small) {
        throw new __CryptoOsslError(
          "ERR_OSSL_DH_BAD_GENERATOR",
          "error:028000B6:Diffie-Hellman routines::bad generator",
          "Diffie-Hellman routines",
          "bad generator",
        );
      }
    }
    // OpenSSL's `DH_check` result. A generated prime is not checked: it is
    // prime by construction, but not a *safe* prime (generating one of
    // those is minutes of work), so checking it would report a flag Node's
    // own generated groups never carry.
    if (typeof sizeOrKey !== "number") {
      this.verifyError = Number(
        __cPayload(__cNative.cryptoDhCheck(this.__cPrime, this.__cGenerator)),
      );
    }
  }
  setPublicKey(key: any, encoding?: any): any {
    this.__cPublic = __cToBase64(key, encoding, "key");
    return this;
  }
  setPrivateKey(key: any, encoding?: any): any {
    this.__cPrivate = __cToBase64(key, encoding, "key");
    return this;
  }
}

// `DiffieHellman` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function DiffieHellman(sizeOrKey?: any, keyEncoding?: any, generator?: any, genEncoding?: any): any {
  return new __CDiffieHellmanClass(sizeOrKey, keyEncoding, generator, genEncoding);
}
(DiffieHellman as any).prototype = __CDiffieHellmanClass.prototype;

class __CDiffieHellmanGroupClass extends __CryptoDhBase {
  constructor(name: any) {
    super();
    __cValidateString(name, "name");
    const group: string = name;
    if (__C_DH_GROUPS.indexOf(group) < 0) {
      throw new NodeError("ERR_CRYPTO_UNKNOWN_DH_GROUP", "Unknown DH group");
    }
    this.__cPrime = __cPayload(__cNative.cryptoDhGroup(group));
    this.__cGenerator = __cIntBytes(2);
    // `dhg.constructor === crypto.DiffieHellmanGroup` (test-crypto-dh-group-
    // setters): the exported name is the plain-function wrapper, and a class
    // prototype's `constructor` cannot be redefined here, so the instance
    // carries it, non-enumerable.
    Object.defineProperty(this, "constructor", {
      value: DiffieHellmanGroup,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  }
}

// `DiffieHellmanGroup` is callable without `new`, as Node's ES5 constructor is;
// see "Constructors callable without `new`" below.
function DiffieHellmanGroup(name?: any): any {
  return new __CDiffieHellmanGroupClass(name);
}
(DiffieHellmanGroup as any).prototype = __CDiffieHellmanGroupClass.prototype;

// ---------------------------------------------------------------------------
// Primes (`lib/internal/crypto/random.js`)
// ---------------------------------------------------------------------------

const __C_PRIME_TYPES: string[] = ["ArrayBuffer", "TypedArray", "Buffer", "DataView", "bigint"];

// A `bigint` as unsigned big-endian bytes, base64.
function __cBigIntBase64(value: any, name: string): string {
  if (value < 0) throw new ERR_OUT_OF_RANGE(name, ">= 0", value);
  let hex: string = value.toString(16);
  if (Number(hex.length) % 2 === 1) hex = "0" + hex;
  const bytes: Buffer = Buffer.from(hex, "hex");
  return bytes.toString("base64");
}

// A prime-shaped input (bigint or any byte container) as base64.
function __cPrimeBytes(value: any, name: string): string {
  if (typeof value === "bigint") return __cBigIntBase64(value, name);
  if (value instanceof ArrayBuffer) {
    const bytes: Buffer = Buffer.from(value);
    return bytes.toString("base64");
  }
  if (__cIsByteView(value)) {
    const view: Buffer = __cAsBuffer(value);
    return view.toString("base64");
  }
  throw new ERR_INVALID_ARG_TYPE(name, __C_PRIME_TYPES, value);
}

function __cPrimeCandidate(candidate: any): string {
  return __cPrimeBytes(candidate, "candidate");
}

function __cCheckPrime(candidate: string, options: any): boolean {
  let opts: any = options;
  if (opts === undefined) opts = {};
  __cValidateObject(opts, "options");
  let checks: number = 0;
  if (opts.checks !== undefined) {
    checks = __cValidateInteger(opts.checks, "options.checks", 0, 2147483647);
  }
  return __cPayload(__cNative.cryptoCheckPrime(candidate, checks)) === "1";
}

function __cGeneratePrime(size: number, options: any): any {
  let opts: any = options;
  if (opts === undefined) opts = {};
  __cValidateObject(opts, "options");
  const safe: any = opts.safe === undefined ? false : opts.safe;
  const bigint: any = opts.bigint === undefined ? false : opts.bigint;
  if (typeof safe !== "boolean") throw new ERR_INVALID_ARG_TYPE("options.safe", "boolean", safe);
  if (typeof bigint !== "boolean") throw new ERR_INVALID_ARG_TYPE("options.bigint", "boolean", bigint);
  const add: string = opts.add === undefined ? "" : __cPrimeBytes(opts.add, "options.add");
  const rem: string = opts.rem === undefined ? "" : __cPrimeBytes(opts.rem, "options.rem");
  const result: string = String(__cNative.cryptoGeneratePrimeEx(size, Boolean(safe), add, rem));
  if (result.charAt(0) !== "+") {
    throw new ERR_OUT_OF_RANGE("options.add", "a value smaller than 2 ** size and greater than rem", opts.add);
  }
  const bytes: Buffer = Buffer.from(result.slice(1), "base64");
  if (bigint) return BigInt("0x" + bytes.toString("hex"));
  const out: ArrayBuffer = new ArrayBuffer(Number(bytes.length));
  new Uint8Array(out).set(bytes);
  return out;
}

// Is `error` what a crypto job (rather than argument validation) raised?
// Node runs those jobs asynchronously and hands their failure to the
// callback; their codes are OpenSSL's.
function __cIsJobError(error: any): boolean {
  if (error === null || typeof error !== "object") return false;
  const code: any = error.code;
  return typeof code === "string" && code.indexOf("ERR_OSSL") === 0;
}

// The `key` argument check of `encapsulate` / `decapsulate`.
function __cValidateKemKey(key: any): void {
  if (key === undefined || key === null || typeof key === "number" || typeof key === "boolean") {
    throw new ERR_INVALID_ARG_TYPE(
      "key",
      ["string", "ArrayBuffer", "Buffer", "TypedArray", "DataView", "KeyObject", "CryptoKey"],
      key,
    );
  }
}

// `crypto.diffieHellman({ privateKey, publicKey })`.
function __cStatelessDh(options: any): any {
  __cValidateObject(options, "options");
  const privateKey: any = options.privateKey;
  const publicKey: any = options.publicKey;
  if (!__cIsKeyObject(privateKey)) {
    throw new ERR_INVALID_ARG_VALUE("options.privateKey", privateKey, "is invalid");
  }
  if (!__cIsKeyObject(publicKey)) {
    throw new ERR_INVALID_ARG_VALUE("options.publicKey", publicKey, "is invalid");
  }
  const priv: any = privateKey;
  const pub: any = publicKey;
  if (String(priv.type) !== "private") {
    throw new ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE(String(priv.type), "private");
  }
  if (String(pub.type) !== "public" && String(pub.type) !== "private") {
    throw new ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE(String(pub.type), "private or public");
  }
  let spki: string = String(pub.__cBase64);
  if (String(pub.type) === "private") {
    spki = __cPayload(__cNative.cryptoKeyDerivePublic(spki));
  }
  const privType: any = priv.asymmetricKeyType;
  const pubType: any = pub.asymmetricKeyType;
  if (privType !== pubType) {
    throw new NodeError(
      "ERR_CRYPTO_INCOMPATIBLE_KEY",
      "Incompatible key types for Diffie-Hellman: " + String(privType) + " and " + String(pubType),
    );
  }
  const secret: string = __cPayload(
    __cNative.cryptoDiffieHellmanKeys(String(priv.__cBase64), spki),
  );
  return Buffer.from(secret, "base64");
}

// Is this a `KeyObject`? `x instanceof KeyObject` is a *runtime* failure in
// this engine when the receiver came through an `any` (zun#26 / zun#72), so
// the test is the module-private field every `KeyObject` carries.
function __cIsKeyObject(value: any): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value !== "object") return false;
  return value.__cBase64 !== undefined;
}

// ---------------------------------------------------------------------------
// The module surface
// ---------------------------------------------------------------------------

// `getHashes()` / `getCiphers()` / `getCurves()` each answer a *fresh* array,
// because `test-crypto.js` pushes onto the result and then checks the next
// call is unchanged.
function __cNames(payload: string): string[] {
  const out: string[] = [];
  if (payload === "") return out;
  for (const name of payload.split(__C_RS)) out.push(name);
  return out;
}

// `getCipherInfo(nameOrNid, options)`, `lib/internal/crypto/util.js`.
function __cCipherInfo(nameOrNid: any, options?: any): any {
  if (typeof nameOrNid !== "string" && typeof nameOrNid !== "number") {
    throw new ERR_INVALID_ARG_TYPE("nameOrNid", ["string", "number"], nameOrNid);
  }
  let keyLength: any = undefined;
  let ivLength: any = undefined;
  if (options !== undefined) {
    __cValidateObject(options, "options");
    keyLength = options.keyLength;
    ivLength = options.ivLength;
    if (keyLength !== undefined) __cValidateInt32(keyLength, "options.keyLength");
    if (ivLength !== undefined) __cValidateInt32(ivLength, "options.ivLength");
  }

  let record: any = undefined;
  if (typeof nameOrNid === "string") {
    record = __cMaybePayload(__cNative.cryptoCipherSpec(nameOrNid));
  } else {
    __cValidateInt32(nameOrNid, "nameOrNid");
    record = __cMaybePayload(__cNative.cryptoCipherSpecByNid(Number(nameOrNid)));
  }
  if (record === undefined) return undefined;

  const fields: string[] = String(record).split(__C_US);
  const lookupName: string = fields[0];
  const canonical: string = fields[1];
  const mode: string = fields[6];
  const blockSize: number = Number(fields[3]);
  const nativeIvLength: number = Number(fields[4]);
  const nativeKeyLength: number = Number(fields[5]);

  if (keyLength !== undefined && Number(keyLength) !== nativeKeyLength) return undefined;
  if (
    ivLength !== undefined &&
    !Boolean(__cNative.cryptoCipherIvOk(lookupName, Number(ivLength)))
  ) {
    return undefined;
  }

  const info: any = { name: canonical, nid: Number(fields[2]) };
  // A `-1` means Node's info object leaves the key out: a stream cipher has no
  // block size and ECB has no IV.
  if (blockSize >= 0) info.blockSize = blockSize;
  if (nativeIvLength >= 0) {
    info.ivLength = ivLength === undefined ? nativeIvLength : Number(ivLength);
  }
  info.keyLength = nativeKeyLength;
  info.mode = mode;
  return info;
}

// ---------------------------------------------------------------------------
// Key derivation
// ---------------------------------------------------------------------------

// The shared argument normalisation of `pbkdf2` and `pbkdf2Sync`.
function __cPbkdf2(
  password: any,
  salt: any,
  iterations: any,
  keylen: any,
  digest: any,
): string {
  const passwordBase64: string = __cKdfToBase64(password, "password");
  const saltBase64: string = __cKdfToBase64(salt, "salt");
  __cValidateInteger(iterations, "iterations", 1, 2147483647);
  __cValidateInteger(keylen, "keylen", 0, 2147483647);
  if (digest === undefined || digest === null) {
    throw new ERR_INVALID_ARG_TYPE("digest", "string", digest);
  }
  __cValidateString(digest, "digest");
  return __cPayload(
    __cNative.cryptoPbkdf2(
      String(digest),
      passwordBase64,
      saltBase64,
      Number(iterations),
      Number(keylen),
    ),
  );
}

// `scrypt`'s option normalisation: the defaults and the two spellings of each
// parameter (`N`/`cost`, `r`/`blockSize`, `p`/`parallelization`).
function __cScryptParams(options: any): any {
  let cost: number = 16384;
  let blockSize: number = 8;
  let parallelization: number = 1;
  let maxmem: number = 32 * 1024 * 1024;
  if (options !== undefined && options !== null) {
    __cValidateObject(options, "options");
    if (options.N !== undefined) cost = __cValidateUint32(options.N, "N");
    if (options.cost !== undefined) cost = __cValidateUint32(options.cost, "cost");
    if (options.r !== undefined) blockSize = __cValidateUint32(options.r, "r");
    if (options.blockSize !== undefined) {
      blockSize = __cValidateUint32(options.blockSize, "blockSize");
    }
    if (options.p !== undefined) parallelization = __cValidateUint32(options.p, "p");
    if (options.parallelization !== undefined) {
      parallelization = __cValidateUint32(options.parallelization, "parallelization");
    }
    if (options.maxmem !== undefined) maxmem = Number(options.maxmem);
  }
  return { cost: cost, blockSize: blockSize, parallelization: parallelization, maxmem: maxmem };
}

function __cScrypt(password: any, salt: any, keylen: any, options: any): string {
  const passwordBase64: string = __cKdfToBase64(password, "password");
  const saltBase64: string = __cKdfToBase64(salt, "salt");
  __cValidateInteger(keylen, "keylen", 0, 2147483647);
  const params: any = __cScryptParams(options);
  // `128 * r * (N + p)` is the memory scrypt needs, and exceeding `maxmem` is
  // `ERR_CRYPTO_INVALID_SCRYPT_PARAMS` in Node rather than an allocation
  // failure.
  const needed: number =
    128 * Number(params.blockSize) * (Number(params.cost) + Number(params.parallelization));
  if (needed > Number(params.maxmem)) throw new ERR_CRYPTO_INVALID_SCRYPT_PARAMS();
  return __cPayload(
    __cNative.cryptoScrypt(
      passwordBase64,
      saltBase64,
      Number(params.cost),
      Number(params.blockSize),
      Number(params.parallelization),
      Number(keylen),
    ),
  );
}

// `argon2` / `argon2Sync` (`lib/internal/crypto/argon2.js`): Node's argument
// checks, in its order, then RFC 9106 in the native.
function __cArgon2(algorithm: any, parameters: any): string {
  __cValidateString(algorithm, "algorithm");
  const variant: string = algorithm;
  if (variant !== "argon2d" && variant !== "argon2i" && variant !== "argon2id") {
    throw new ERR_INVALID_ARG_VALUE("algorithm", algorithm, "must be one of: 'argon2d', 'argon2i', 'argon2id'");
  }
  __cValidateObject(parameters, "parameters");
  const message: string = __cKdfToBase64(parameters.message, "parameters.message");
  const nonce: string = __cKdfToBase64(parameters.nonce, "parameters.nonce");
  __cValidateInteger(Buffer.from(nonce, "base64").length, "parameters.nonce.byteLength", 8, 4294967295);
  let secret: string = "";
  if (parameters.secret !== undefined) secret = __cKdfToBase64(parameters.secret, "parameters.secret");
  let associatedData: string = "";
  if (parameters.associatedData !== undefined) {
    associatedData = __cKdfToBase64(parameters.associatedData, "parameters.associatedData");
  }
  const parallelism: number = __cValidateInteger(parameters.parallelism, "parameters.parallelism", 1, 16777215);
  const tagLength: number = __cValidateInteger(parameters.tagLength, "parameters.tagLength", 4, 4294967295);
  const memory: number = __cValidateInteger(parameters.memory, "parameters.memory", 8 * parallelism, 4294967295);
  const passes: number = __cValidateInteger(parameters.passes, "parameters.passes", 1, 4294967295);
  return __cPayload(
    __cNative.cryptoArgon2(variant, message, nonce, secret, associatedData, parallelism, tagLength, memory, passes),
  );
}

function __cHkdf(digest: any, key: any, salt: any, info: any, keylen: any): string {
  __cValidateString(digest, "digest");
  const keyBase64: string = __cKeyToBase64(key, undefined, "ikm");
  const saltBase64: string = __cKdfToBase64(salt, "salt");
  const infoBase64: string = __cKdfToBase64(info, "info");
  __cValidateInteger(keylen, "length", 0, 4294967295);
  // OpenSSL caps the HKDF info at 1024 bytes; Node checks it before the digest.
  const infoBytes: number = Buffer.from(infoBase64, "base64").length;
  if (infoBytes > 1024) {
    throw new ERR_OUT_OF_RANGE("info", "must not contain more than 1024 bytes", infoBytes);
  }
  return __cPayload(
    __cNative.cryptoHkdf(String(digest), keyBase64, saltBase64, infoBase64, Number(keylen)),
  );
}

// The callback form of a KDF: Node computes on the threadpool and calls back
// on a later tick. There is no threadpool here, so the answer is computed now
// and *delivered* on the next tick, which preserves the ordering the corpus
// asserts (see the header). Every error `run` can raise is an argument
// check -- an out-of-range length, an unknown digest, scrypt parameters over
// `maxmem` -- and Node raises those synchronously from the call itself rather
// than through the callback, so they propagate here too.
function __cDeferred(callback: any, run: any): void {
  // Node checks the callback last, after the arguments it guards.
  const answer: any = run();
  __cValidateFunction(callback, "callback");
  __cTick(callback, null, answer);
}

// ---------------------------------------------------------------------------
// Random
// ---------------------------------------------------------------------------

function __cRandomBytes(size: any): any {
  __cValidateInteger(size, "size", 0, 281474976710655);
  const payload: string = __cPayload(__cNative.cryptoRandomBytes(Number(size)));
  return Buffer.from(payload, "base64");
}

// `randomFillSync(buffer, offset, size)`: the bytes are written *into* the
// caller's view, so the view is re-typed first (zun#38) and then indexed.
function __cRandomFill(buffer: any, offset: any, size: any): any {
  if (!__cIsByteView(buffer)) {
    throw new ERR_INVALID_ARG_TYPE(
      "buf",
      ["ArrayBuffer", "ArrayBufferView"],
      buffer,
    );
  }
  const view: Buffer = __cAsBuffer(buffer);
  const total: number = Number(view.length);
  let start: number = 0;
  if (offset !== undefined && offset !== null) {
    start = __cValidateInteger(offset, "offset", 0, total);
  }
  let count: number = total - start;
  if (size !== undefined && size !== null) {
    count = __cValidateInteger(size, "size", 0, total - start);
  }
  if (count > 0) {
    const payload: string = __cPayload(__cNative.cryptoRandomBytes(count));
    const bytes: Buffer = Buffer.from(payload, "base64");
    for (let index = 0; index < count; index++) {
      view[start + index] = Number(bytes[index]);
    }
  }
  return buffer;
}

// `randomInt(min, max)`, `lib/internal/crypto/random.js`: uniform over
// `[min, max)` by rejection sampling over whole bytes, so no modulo bias.
const __C_RANDOM_INT_MAX: number = 281474976710655; // 2 ** 48 - 1

function __cRandomInt(minOrMax: any, maxOrCb: any, maybeCb: any): any {
  let min: any = minOrMax;
  let max: any = maxOrCb;
  let callback: any = maybeCb;
  if (__evIsFn(max)) {
    callback = max;
    max = min;
    min = 0;
  } else if (max === undefined) {
    max = min;
    min = 0;
  }
  if (callback !== undefined && callback !== null) {
    __cValidateFunction(callback, "callback");
  }
  __cValidateInteger(min, "min", -__C_RANDOM_INT_MAX, __C_RANDOM_INT_MAX);
  __cValidateInteger(max, "max", -__C_RANDOM_INT_MAX, __C_RANDOM_INT_MAX);
  if (Number(max) <= Number(min)) {
    throw new ERR_OUT_OF_RANGE(
      "max",
      "greater than the value of \"min\" (" + Number(min) + ")",
      max,
    );
  }
  const range: number = Number(max) - Number(min);
  if (range > __C_RANDOM_INT_MAX) {
    throw new ERR_OUT_OF_RANGE("max - min", "<= " + __C_RANDOM_INT_MAX, range);
  }

  const run: any = function (): number {
    // The smallest number of bytes that covers the range, and the largest
    // multiple of `range` those bytes can hold; a draw above it is rejected.
    let bytes: number = 1;
    while (Math.pow(256, bytes) <= range) bytes = bytes + 1;
    const span: number = Math.pow(256, bytes);
    const limit: number = span - (span % range);
    for (;;) {
      const payload: string = __cPayload(__cNative.cryptoRandomBytes(bytes));
      const drawn: Buffer = Buffer.from(payload, "base64");
      let value: number = 0;
      for (let index = 0; index < bytes; index++) {
        value = value * 256 + Number(drawn[index]);
      }
      if (value < limit) return Number(min) + (value % range);
    }
  };

  if (callback === undefined || callback === null) return run();
  __cDeferred(callback, run);
  return undefined;
}

// `randomUUID()`: RFC 4122 version 4, from 16 OS random bytes with the version
// and variant bits forced.
const __C_HEX: string = "0123456789abcdef";

function __cByteHex(byte: number): string {
  return __C_HEX.charAt((byte >> 4) & 0xf) + __C_HEX.charAt(byte & 0xf);
}

function __cRandomUUID(options?: any): string {
  if (options !== undefined) {
    __cValidateObject(options, "options");
    const cache: any = options.disableEntropyCache;
    if (cache !== undefined && typeof cache !== "boolean") {
      throw new ERR_INVALID_ARG_TYPE("options.disableEntropyCache", "boolean", cache);
    }
  }
  const payload: string = __cPayload(__cNative.cryptoRandomBytes(16));
  const bytes: Buffer = Buffer.from(payload, "base64");
  const octets: number[] = [];
  for (let index = 0; index < 16; index++) octets.push(Number(bytes[index]));
  octets[6] = (octets[6] & 0x0f) | 0x40;
  octets[8] = (octets[8] & 0x3f) | 0x80;
  let out: string = "";
  for (let index = 0; index < 16; index++) {
    if (index === 4 || index === 6 || index === 8 || index === 10) out = out + "-";
    out = out + __cByteHex(octets[index]);
  }
  return out;
}

// `timingSafeEqual(a, b)`: the length check throws, the comparison itself is
// the native's constant-time one.
function __cTimingSafeEqual(a: any, b: any): boolean {
  if (!__cIsByteView(a)) {
    throw new ERR_INVALID_ARG_TYPE("a", ["ArrayBuffer", "ArrayBufferView"], a);
  }
  if (!__cIsByteView(b)) {
    throw new ERR_INVALID_ARG_TYPE("b", ["ArrayBuffer", "ArrayBufferView"], b);
  }
  const left: Buffer = __cAsBuffer(a);
  const right: Buffer = __cAsBuffer(b);
  if (Number(left.length) !== Number(right.length)) {
    throw new ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH();
  }
  return Boolean(
    __cNative.cryptoTimingSafeEqual(left.toString("base64"), right.toString("base64")),
  );
}

// The byte length `generateKey(type, options)` asks for, with Node's
// validation: an HMAC key is any bit length from 8 up, truncated to whole
// bytes, while an AES key is one of three exact sizes — and the two report
// different errors, `ERR_OUT_OF_RANGE` and `ERR_INVALID_ARG_VALUE`.
function __cGenerateKeyBytes(type: any, options: any): number {
  __cValidateString(type, "type");
  const kind: string = type;
  if (kind !== "hmac" && kind !== "aes") {
    throw new ERR_INVALID_ARG_VALUE("type", type, "must be a supported key type");
  }
  __cValidateObject(options, "options");
  const length: any = options.length;
  if (kind === "hmac") {
    const bits: number = __cValidateInteger(length, "options.length", 8, 2147483647);
    return Math.floor(bits / 8);
  }
  __cValidateInteger(length, "options.length", 0, 4294967295);
  const bits: number = Number(length);
  if (bits !== 128 && bits !== 192 && bits !== 256) {
    throw new ERR_INVALID_ARG_VALUE(
      "options.length",
      length,
      "must be one of: 128, 192, 256",
    );
  }
  return bits / 8;
}

function __cGenerateKey(bytes: number): any {
  return __cNewKeyObject("secret", __cPayload(__cNative.cryptoRandomBytes(bytes)));
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
//
// `crypto.constants`, the numeric table `lib/internal/crypto/util.js` copies
// out of OpenSSL. Only the padding, point-conversion and RSA-PSS values are
// meaningful here (the TLS `SSL_OP_*` half belongs to `node:tls`, which this
// library does not have); the names are kept because `crypto.constants` is
// observable on its own.
const __cConstants: any = {
  OPENSSL_VERSION_NUMBER: 0x30500000,
  RSA_PKCS1_PADDING: 1,
  RSA_NO_PADDING: 3,
  RSA_PKCS1_OAEP_PADDING: 4,
  RSA_X931_PADDING: 5,
  RSA_PKCS1_PSS_PADDING: 6,
  RSA_PSS_SALTLEN_DIGEST: -1,
  RSA_PSS_SALTLEN_MAX_SIGN: -2,
  RSA_PSS_SALTLEN_AUTO: -2,
  POINT_CONVERSION_COMPRESSED: 2,
  POINT_CONVERSION_UNCOMPRESSED: 4,
  POINT_CONVERSION_HYBRID: 6,
  defaultCoreCipherList:
    "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:" +
    "ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:" +
    "ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:" +
    "DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:" +
    "DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:" +
    "ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:" +
    "!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA",
};

// Every asymmetric entry point this module does not implement answers the same
// diagnosable error rather than being absent, so a program that reaches for
// one gets `ERR_CRYPTO_UNSUPPORTED_OPERATION` instead of
// `undefined is not a function`. See the header for the list.
function __cUnsupported(): any {
  throw new ERR_CRYPTO_UNSUPPORTED_OPERATION();
}

// ---------------------------------------------------------------------------
// Certificate (SPKAC, `lib/internal/crypto/certificate.js`)
// ---------------------------------------------------------------------------
//
// A plain function rather than a class, because Node allows `Certificate()`
// without `new` and a class cannot be called that way in this engine
// (zun#25). Every method is both static and on the prototype, as in Node.

function __cSpkacInput(spkac: any, encoding: any): string {
  if (typeof spkac === "string") {
    const text: string = spkac;
    const bytes: Buffer = Buffer.from(text, __cInputEncoding(encoding));
    return bytes.toString("base64");
  }
  if (spkac instanceof ArrayBuffer) {
    const bytes: Buffer = Buffer.from(spkac);
    return bytes.toString("base64");
  }
  if (__cIsByteView(spkac)) {
    const view: Buffer = __cAsBuffer(spkac);
    if (Number(view.length) > 2147483647) {
      throw new ERR_OUT_OF_RANGE("spkac", "<= 2147483647", Number(view.length));
    }
    return view.toString("base64");
  }
  throw new ERR_INVALID_ARG_TYPE("spkac", ["string", "ArrayBuffer", "Buffer", "TypedArray", "DataView"], spkac);
}

function __cSpkacVerify(spkac: any, encoding?: any): boolean {
  return __cPayload(__cNative.cryptoSpkac("verify", __cSpkacInput(spkac, encoding))) === "1";
}

function __cSpkacPublicKey(spkac: any, encoding?: any): any {
  const der: string = __cPayload(__cNative.cryptoSpkac("publicKey", __cSpkacInput(spkac, encoding)));
  if (der === "") return "";
  const key: any = __cNewKeyObject("public", der);
  return key.export({ format: "pem", type: "spki" });
}

function __cSpkacChallenge(spkac: any, encoding?: any): any {
  const bytes: string = __cPayload(__cNative.cryptoSpkac("challenge", __cSpkacInput(spkac, encoding)));
  if (bytes === "") return "";
  return Buffer.from(bytes, "base64");
}

function Certificate(this: any): any {
  if (!(this instanceof Certificate)) return new (Certificate as any)();
  return undefined;
}
(Certificate as any).verifySpkac = function (this: any, spkac: any, encoding?: any): any {
  return __cSpkacVerify(spkac, encoding);
};
(Certificate as any).exportPublicKey = function (this: any, spkac: any, encoding?: any): any {
  return __cSpkacPublicKey(spkac, encoding);
};
(Certificate as any).exportChallenge = function (this: any, spkac: any, encoding?: any): any {
  return __cSpkacChallenge(spkac, encoding);
};
// The prototype copies take `this` explicitly: a free function stored on a
// prototype receives the instance as its first argument in this engine.
(Certificate as any).prototype.verifySpkac = function (this: any, spkac: any, encoding?: any): any {
  return __cSpkacVerify(spkac, encoding);
};
(Certificate as any).prototype.exportPublicKey = function (this: any, spkac: any, encoding?: any): any {
  return __cSpkacPublicKey(spkac, encoding);
};
(Certificate as any).prototype.exportChallenge = function (this: any, spkac: any, encoding?: any): any {
  return __cSpkacChallenge(spkac, encoding);
};

// ---------------------------------------------------------------------------
// X509Certificate (`lib/internal/crypto/x509.js`)
// ---------------------------------------------------------------------------
//
// The certificate is parsed once, natively (`cryptoX509`, see
// `src/tls/x509.rs`'s `x509_fields` for the field order), and every getter
// reads the resulting record. Signature checks go through `crypto.verify`
// over the TBS bytes, and the public key through `createPublicKey`, so they
// share the key code everything else uses.

const __C_X509_ABSENT: string = "\u0001";

function __cX509Der(buffer: any): Buffer {
  let bytes: Buffer;
  if (typeof buffer === "string") bytes = Buffer.from(String(buffer), "utf8");
  else bytes = Buffer.from(__cAsBuffer(buffer));
  const text: string = bytes.toString("latin1");
  const begin: number = Number(text.indexOf("-----BEGIN CERTIFICATE-----"));
  if (begin === -1) return bytes;
  const bodyStart: number = begin + 27;
  const end: number = Number(text.indexOf("-----END CERTIFICATE-----", bodyStart));
  if (end === -1) return Buffer.alloc(0);
  const body: string = text.slice(bodyStart, end).replace(/[^A-Za-z0-9+\/=]/g, "");
  return Buffer.from(body, "base64");
}

function __cX509NameObject(lines: string): any {
  const out: any = Object.create(null);
  if (lines === "") return out;
  for (const line of lines.split("\n")) {
    const eq: number = Number(line.indexOf("="));
    if (eq === -1) continue;
    const key: string = line.slice(0, eq);
    const value: string = line.slice(eq + 1);
    const prev: any = out[key];
    if (prev === undefined) out[key] = value;
    else if (Array.isArray(prev)) prev.push(value);
    else out[key] = [prev, value];
  }
  return out;
}

function __cX509Opt(text: string): any {
  return text === __C_X509_ABSENT ? undefined : text;
}

function __cX509HasNul(text: string): boolean {
  return text.indexOf("\u0000") !== -1;
}

// The `subjectAltName` entries of one kind (`DNS`, `email`, `IP Address`).
function __cX509AltNames(san: string, kind: string): string[] {
  const out: string[] = [];
  if (san === __C_X509_ABSENT || san === "") return out;
  for (const part of san.split(", ")) {
    if (part.startsWith(kind + ":")) out.push(part.slice(Number(kind.length) + 1));
  }
  return out;
}

function __cX509SubjectValues(lines: string, key: string): string[] {
  const out: string[] = [];
  if (lines === "") return out;
  for (const line of lines.split("\n")) {
    if (line.startsWith(key + "=")) out.push(line.slice(Number(key.length) + 1));
  }
  return out;
}

function __cX509CheckOptions(options: any): any {
  if (options === undefined) return {};
  if (options === null || typeof options !== "object") {
    throw new ERR_INVALID_ARG_TYPE("options", "object", options);
  }
  if (options.subject !== undefined) {
    const subject: any = options.subject;
    if (typeof subject !== "string") throw new ERR_INVALID_ARG_TYPE("options.subject", "string", subject);
    if (subject !== "default" && subject !== "always" && subject !== "never") {
      throw new ERR_INVALID_ARG_VALUE("options.subject", subject, "is invalid");
    }
  }
  for (const key of ["wildcards", "partialWildcards", "multiLabelWildcards", "singleLabelSubdomains"]) {
    const value: any = options[key];
    if (value !== undefined && typeof value !== "boolean") {
      throw new ERR_INVALID_ARG_TYPE("options." + key, "boolean", value);
    }
  }
  return options;
}

function __cX509HostMatches(host: string, pattern: string, wildcards: boolean): boolean {
  const h: string[] = host.toLowerCase().split(".");
  const p: string[] = pattern.toLowerCase().split(".");
  if (Number(h.length) !== Number(p.length)) return false;
  let i: number = Number(h.length) - 1;
  while (i > 0) {
    if (h[i] !== p[i]) return false;
    i = i - 1;
  }
  if (h[0] === p[0]) return true;
  if (!wildcards || p[0] !== "*" || Number(p.length) < 3) return false;
  return h[0] !== "";
}

function __cX509IsIP(text: string): boolean {
  if (/^(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])){3}$/.test(text)) return true;
  if (!/^[0-9A-Fa-f:.]+$/.test(text) || text.indexOf(":") === -1) return false;
  return __cX509ExpandV6(text) !== "";
}

// OpenSSL's spelling of an IPv6 address: every group, upper case, no
// leading zeros, no `::` compression. Empty when `text` is not an address.
function __cX509ExpandV6(text: string): string {
  const halves: string[] = text.split("::");
  if (Number(halves.length) > 2) return "";
  const head: string[] = halves[0] === "" ? [] : halves[0].split(":");
  const tail: string[] = Number(halves.length) === 2 && halves[1] !== "" ? halves[1].split(":") : [];
  const groups: string[] = [];
  for (const g of head) groups.push(g);
  if (Number(halves.length) === 2) {
    let missing: number = 8 - Number(head.length) - Number(tail.length);
    if (missing < 1) return "";
    while (missing > 0) {
      groups.push("0");
      missing = missing - 1;
    }
  }
  for (const g of tail) groups.push(g);
  if (Number(groups.length) !== 8) return "";
  const out: string[] = [];
  for (const g of groups) {
    if (!/^[0-9A-Fa-f]{1,4}$/.test(g)) return "";
    out.push(parseInt(g, 16).toString(16).toUpperCase());
  }
  return out.join(":");
}

class X509Certificate {
  __cFields: any = undefined;
  __cDer: any = undefined;
  __cKey: any = undefined;

  constructor(buffer: any) {
    if (typeof buffer !== "string" && !__cIsByteView(buffer)) {
      throw new ERR_INVALID_ARG_TYPE("buffer", ["string", "Buffer", "TypedArray", "DataView"], buffer);
    }
    const der: Buffer = __cX509Der(buffer);
    const payload: string = __cPayload(__cNative.cryptoX509(der.toString("base64")));
    if (payload === "") {
      const error: any = new Error("error:0680007B:asn1 encoding routines::header too long");
      error.code = "ERR_OSSL_ASN1_HEADER_TOO_LONG";
      throw error;
    }
    this.__cFields = payload.split(__C_US);
    this.__cDer = der;
  }

  __zunClone(): any {
    return new X509Certificate(Buffer.from(this.__cDer));
  }

  get subject(): any {
    return this.__cFields[0];
  }
  get issuer(): any {
    return this.__cFields[1];
  }
  get subjectAltName(): any {
    return __cX509Opt(this.__cFields[10]);
  }
  get infoAccess(): any {
    return __cX509Opt(this.__cFields[11]);
  }
  get validFrom(): any {
    return this.__cFields[2];
  }
  get validTo(): any {
    return this.__cFields[3];
  }
  get validFromDate(): any {
    return new Date(Number(this.__cFields[4]) * 1000);
  }
  get validToDate(): any {
    return new Date(Number(this.__cFields[5]) * 1000);
  }
  get fingerprint(): any {
    return this.__cFields[7];
  }
  get fingerprint256(): any {
    return this.__cFields[8];
  }
  get fingerprint512(): any {
    return this.__cFields[9];
  }
  get keyUsage(): any {
    const eku: string = this.__cFields[13];
    if (eku === __C_X509_ABSENT) return undefined;
    return eku === "" ? [] : eku.split(",");
  }
  get serialNumber(): any {
    return this.__cFields[6];
  }
  get signatureAlgorithm(): any {
    const name: string = this.__cFields[15];
    return name === "" ? undefined : name;
  }
  get signatureAlgorithmOid(): any {
    return this.__cFields[14];
  }
  get raw(): any {
    return Buffer.from(this.__cDer);
  }
  // OpenSSL's `X509_check_ca`: a CA basic constraint only counts when a
  // keyUsage extension, if present, allows certificate signing.
  get ca(): any {
    const usage: number = Number(this.__cFields[22]);
    return this.__cFields[12] === "1" && (usage === -1 || (usage & 4) !== 0);
  }
  get issuerCertificate(): any {
    return undefined;
  }
  get publicKey(): any {
    if (this.__cKey !== undefined) return this.__cKey;
    let key: any = undefined;
    try {
      key = __node_crypto.createPublicKey({
        key: Buffer.from(String(this.__cFields[19]), "base64"),
        format: "der",
        type: "spki",
      });
    } catch (cause) {
      const error: any = new Error("error:05800088:x509 certificate routines::decode error");
      error.code = "ERR_OSSL_X509_DECODE_ERROR";
      throw error;
    }
    this.__cKey = key;
    return key;
  }

  checkHost(name: any, options?: any): any {
    __cValidateString(name, "name");
    const host: string = String(name);
    if (__cX509HasNul(host)) throw new ERR_INVALID_ARG_VALUE("name", name, "must not contain null bytes");
    const opts: any = __cX509CheckOptions(options);
    const wildcards: boolean = opts.wildcards !== false;
    const dns: string[] = __cX509AltNames(String(this.__cFields[10]), "DNS");
    for (const pattern of dns) if (__cX509HostMatches(host, pattern, wildcards)) return pattern;
    const mode: any = opts.subject === undefined ? "default" : opts.subject;
    if (mode === "never" || (mode === "default" && Number(dns.length) > 0)) return undefined;
    for (const cn of __cX509SubjectValues(String(this.__cFields[0]), "CN")) {
      if (__cX509HostMatches(host, cn, wildcards)) return cn;
    }
    return undefined;
  }

  checkEmail(email: any, options?: any): any {
    __cValidateString(email, "email");
    const text: string = String(email);
    if (__cX509HasNul(text)) throw new ERR_INVALID_ARG_VALUE("email", email, "must not contain null bytes");
    const opts: any = __cX509CheckOptions(options);
    const lower: string = text.toLowerCase();
    const emails: string[] = __cX509AltNames(String(this.__cFields[10]), "email");
    for (const e of emails) if (e.toLowerCase() === lower) return e;
    const mode: any = opts.subject === undefined ? "default" : opts.subject;
    if (mode === "never" || (mode === "default" && Number(emails.length) > 0)) return undefined;
    for (const e of __cX509SubjectValues(String(this.__cFields[0]), "emailAddress")) {
      if (e.toLowerCase() === lower) return e;
    }
    return undefined;
  }

  checkIP(ip: any): any {
    __cValidateString(ip, "ip");
    const text: string = String(ip);
    if (!__cX509IsIP(text)) throw new ERR_INVALID_ARG_VALUE("ip", ip, "is not a valid IP address");
    const want: string = text.indexOf(":") === -1 ? text : __cX509ExpandV6(text);
    for (const entry of __cX509AltNames(String(this.__cFields[10]), "IP Address")) {
      if (entry === want) return text;
    }
    return undefined;
  }

  checkIssued(otherCert: any): any {
    if (!(otherCert instanceof X509Certificate)) {
      throw new ERR_INVALID_ARG_TYPE("otherCert", "X509Certificate", otherCert);
    }
    const other: any = otherCert;
    if (other.__cFields[21] !== this.__cFields[20]) return false;
    const usage: number = Number(other.__cFields[22]);
    if (usage !== -1 && (usage & 4) === 0) return false;
    const akid: string = this.__cFields[24];
    const skid: string = other.__cFields[23];
    if (akid !== "" && skid !== "" && akid !== skid) return false;
    return true;
  }

  checkPrivateKey(pkey: any): any {
    if (!(pkey instanceof KeyObject)) throw new ERR_INVALID_ARG_TYPE("pkey", "KeyObject", pkey);
    const key: any = pkey;
    if (String(key.type) !== "private") throw new ERR_INVALID_ARG_VALUE("pkey", pkey, "is invalid");
    try {
      const spki: any = __node_crypto.createPublicKey(key).export({ format: "der", type: "spki" });
      return spki.toString("base64") === String(this.__cFields[19]);
    } catch (error) {
      return false;
    }
  }

  verify(pkey: any): any {
    if (!(pkey instanceof KeyObject)) throw new ERR_INVALID_ARG_TYPE("pkey", "KeyObject", pkey);
    const key: any = pkey;
    if (String(key.type) !== "public") throw new ERR_INVALID_ARG_VALUE("pkey", pkey, "is invalid");
    const digest: string = this.__cFields[16];
    try {
      return __node_crypto.verify(
        digest === "" ? null : digest,
        Buffer.from(String(this.__cFields[17]), "base64"),
        key,
        Buffer.from(String(this.__cFields[18]), "base64"),
      ) === true;
    } catch (error) {
      return false;
    }
  }

  toString(): string {
    const b64: string = this.__cDer.toString("base64");
    let out: string = "-----BEGIN CERTIFICATE-----\n";
    let i = 0;
    const n: number = Number(b64.length);
    while (i < n) {
      out = out + b64.slice(i, i + 64) + "\n";
      i = i + 64;
    }
    return out + "-----END CERTIFICATE-----\n";
  }

  toJSON(): any {
    return this.toString();
  }

  toLegacyObject(): any {
    const f: any = this.__cFields;
    const cert: any = {};
    cert.subject = __cX509NameObject(f[0]);
    cert.issuer = __cX509NameObject(f[1]);
    if (f[10] !== __C_X509_ABSENT) cert.subjectaltname = f[10];
    if (f[11] !== __C_X509_ABSENT) {
      const info: any = Object.create(null);
      for (const line of String(f[11]).split("\n")) {
        const colon: number = Number(line.indexOf(":"));
        if (colon === -1) continue;
        const key: string = line.slice(0, colon);
        const value: string = line.slice(colon + 1);
        if (info[key] === undefined) info[key] = [value];
        else info[key].push(value);
      }
      cert.infoAccess = info;
    }
    cert.ca = f[12] === "1";
    if (f[26] !== "") {
      cert.modulus = f[26];
      cert.bits = Number(f[25]);
      cert.exponent = f[27];
    } else if (f[25] !== "") {
      cert.bits = Number(f[25]);
      if (f[28] !== "") cert.asn1Curve = f[28];
      if (f[29] !== "") cert.nistCurve = f[29];
    }
    cert.pubkey = Buffer.from(String(f[19]), "base64");
    cert.valid_from = f[2];
    cert.valid_to = f[3];
    cert.fingerprint = f[7];
    cert.fingerprint256 = f[8];
    cert.fingerprint512 = f[9];
    if (f[13] !== __C_X509_ABSENT) cert.ext_key_usage = f[13] === "" ? [] : String(f[13]).split(",");
    cert.serialNumber = f[6];
    cert.raw = Buffer.from(this.__cDer);
    return cert;
  }
}

function __cIsX509Certificate(value: any): boolean {
  return value instanceof X509Certificate;
}

const __node_internal_crypto_x509: any = {
  X509Certificate: X509Certificate,
  isX509Certificate: __cIsX509Certificate,
};

// `internal/crypto/util`, the part `test-crypto-sec-level.js` reaches
// (`--expose-internals`). There is no OpenSSL here; the answer is the default
// security level of the OpenSSL 3.5 the harness reports (`SSL_CTX_new`'s
// `OPENSSL_TLS_SECURITY_LEVEL`, 2 since 3.2).
const __node_internal_crypto_util: any = {
  getOpenSSLSecLevel(): number {
    return 2;
  },
};

// ---------------------------------------------------------------------------
// WebCrypto
// ---------------------------------------------------------------------------
//
// `crypto.subtle` is a thin layer over the Node-shaped functions above, the
// same delegation Node's `lib/internal/crypto/webcrypto.js` performs onto its
// `*Job`s: a `CryptoKey` wraps a `KeyObject`, and each operation normalises
// its algorithm object and calls `sign`/`verify`/`publicEncrypt`/
// `createCipheriv`/`hkdfSync`/`pbkdf2Sync`/`diffieHellman`. The algorithms
// are RSASSA-PKCS1-v1_5, RSA-PSS, RSA-OAEP, ECDSA, ECDH, Ed25519, Ed448,
// X25519, X448, HMAC, AES-CBC/CTR/GCM, HKDF and PBKDF2; `generateKey`,
// `deriveKey`, `wrapKey` and `unwrapKey` compose those. Every result is
// computed synchronously and delivered as a settled promise.

class CryptoKey {
  type: any = "secret";
  extractable: any = false;
  algorithm: any = undefined;
  usages: any = undefined;
  __cKeyObject: any = undefined;
  constructor(keyObject: any, algorithm: any, extractable: any, usages: any) {
    this.__cKeyObject = keyObject;
    this.type = keyObject.type;
    this.algorithm = algorithm;
    this.extractable = extractable;
    this.usages = usages;
  }
  __zunClone(): any {
    return new CryptoKey(this.__cKeyObject.__zunClone(), this.algorithm, this.extractable, this.usages);
  }
}

function __cDomError(name: string, message: string): any {
  return new DOMException(message, name);
}

function __cToArrayBuffer(bytes: Buffer): ArrayBuffer {
  const out: ArrayBuffer = new ArrayBuffer(Number(bytes.length));
  new Uint8Array(out).set(bytes);
  return out;
}

// Any BufferSource as a Buffer.
function __cSourceBuffer(data: any, name: string): Buffer {
  if (data instanceof ArrayBuffer) {
    const bytes: Buffer = Buffer.from(data);
    return bytes;
  }
  if (__cIsByteView(data)) return __cAsBuffer(data);
  throw new ERR_INVALID_ARG_TYPE(name, ["ArrayBuffer", "Buffer", "TypedArray", "DataView"], data);
}

function __cAlgorithm(algorithm: any): any {
  if (typeof algorithm === "string") return { name: algorithm };
  if (algorithm === null || typeof algorithm !== "object") {
    throw __cDomError("NotSupportedError", "Unrecognized algorithm name");
  }
  return algorithm;
}

const __C_WEB_ALGORITHMS: string[] = [
  "RSASSA-PKCS1-v1_5", "RSA-PSS", "RSA-OAEP", "ECDSA", "ECDH", "Ed25519", "Ed448",
  "X25519", "X448", "HMAC", "AES-CBC", "AES-CTR", "AES-GCM", "AES-KW", "HKDF", "PBKDF2",
  "ChaCha20-Poly1305", "KMAC128", "KMAC256",
];

function __cAlgorithmName(algorithm: any): string {
  const name: string = String(__cAlgorithm(algorithm).name);
  const upper: string = name.toUpperCase();
  for (const known of __C_WEB_ALGORITHMS) {
    if (known.toUpperCase() === upper) return known;
  }
  throw __cDomError("NotSupportedError", "Unrecognized algorithm name");
}

// The ML-DSA parameter sets Node 25's `keyObject.toCryptoKey` accepts
// (`test-crypto-key-objects-to-crypto-key.js`). Only `toCryptoKey` knows
// them: the `subtle` operations here do not implement ML-DSA yet.
const __C_WEB_PQC_ALGORITHMS: string[] = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"];

function __cKeyAlgorithmName(algorithm: any): string {
  const upper: string = String(__cAlgorithm(algorithm).name).toUpperCase();
  for (const known of __C_WEB_PQC_ALGORITHMS) {
    if (known === upper) return known;
  }
  return __cAlgorithmName(algorithm);
}

function __cHashName(hash: any): string {
  if (hash === undefined) throw new ERR_INVALID_ARG_TYPE("algorithm.hash", "string", hash);
  const name: any = typeof hash === "string" ? hash : hash.name;
  const upper: string = String(name).toUpperCase();
  if (upper === "SHA-1" || upper === "SHA-256" || upper === "SHA-384" || upper === "SHA-512") return upper;
  throw __cDomError("NotSupportedError", "Unrecognized algorithm name");
}

// `SHA-256` as the Node digest name `sha256`.
function __cNodeHash(webName: string): string {
  return webName.toLowerCase().split("-").join("");
}

const __C_WEB_CURVES: string[] = ["P-256", "P-384", "P-521"];

function __cWebPromise(fn: any): any {
  return new Promise(function (resolve: any, reject: any): void {
    let value: any = undefined;
    try {
      value = __cInvoke(fn, []);
    } catch (error) {
      reject(error);
      return;
    }
    resolve(value);
  });
}

function __cCheckUsage(key: any, usage: string): void {
  if (!(key instanceof CryptoKey)) {
    throw new ERR_INVALID_ARG_TYPE("key", "CryptoKey", key);
  }
  const held: any = key;
  const usages: any[] = held.usages;
  if (usages.indexOf(usage) < 0) {
    throw __cDomError("InvalidAccessError", "The requested operation is not valid for the provided key");
  }
}

function __cImportCryptoKey(format: any, keyData: any, algorithm: any, extractable: any, usages: any): any {
  const alg: any = __cAlgorithm(algorithm);
  const name: string = __cAlgorithmName(alg);
  const fmt: string = String(format);
  let keyObject: any = undefined;
  if (
    name === "HMAC" || name.indexOf("AES-") === 0 || name === "HKDF" || name === "PBKDF2" ||
    name === "ChaCha20-Poly1305" || name === "KMAC128" || name === "KMAC256"
  ) {
    if (fmt === "raw") {
      keyObject = __node_crypto.createSecretKey(__cSourceBuffer(keyData, "keyData"));
    } else if (fmt === "jwk") {
      keyObject = __node_crypto.createSecretKey(Buffer.from(__cFromBase64Url(String(keyData.k)), "base64"));
    } else {
      throw __cDomError("NotSupportedError", "Unable to import " + name + " key with format " + fmt);
    }
  } else if (fmt === "spki") {
    keyObject = __node_crypto.createPublicKey({ key: __cSourceBuffer(keyData, "keyData"), format: "der", type: "spki" });
  } else if (fmt === "pkcs8") {
    keyObject = __node_crypto.createPrivateKey({ key: __cSourceBuffer(keyData, "keyData"), format: "der", type: "pkcs8" });
  } else if (fmt === "jwk") {
    if (keyData.d !== undefined) {
      keyObject = __node_crypto.createPrivateKey({ key: keyData, format: "jwk" });
    } else {
      keyObject = __node_crypto.createPublicKey({ key: keyData, format: "jwk" });
    }
  } else if (fmt === "raw" && (name === "Ed25519" || name === "X25519" || name === "Ed448" || name === "X448")) {
    const raw: Buffer = __cSourceBuffer(keyData, "keyData");
    keyObject = __node_crypto.createPublicKey({
      key: { kty: "OKP", crv: name, x: __cBase64Url(raw.toString("base64")) },
      format: "jwk",
    });
  } else {
    throw __cDomError("NotSupportedError", "Unable to import " + name + " key with format " + fmt);
  }
  return __cMakeCryptoKey(keyObject, alg, name, extractable, usages);
}

const __C_EC_WEB_CURVE: any = { prime256v1: "P-256", secp384r1: "P-384", secp521r1: "P-521" };

// The `CryptoKey` over `keyObject` for the normalised algorithm, with the
// WebCrypto import checks (`lib/internal/crypto/keys.js`'s `toCryptoKey`).
function __cMakeCryptoKey(keyObject: any, alg: any, name: string, extractable: any, usages: any): any {
  const list: any[] = usages === undefined ? [] : usages;
  const out: any = { name: name };
  const type: string = String(keyObject.type);
  if (type === "secret") {
    const bits: number = Number(keyObject.symmetricKeySize) * 8;
    if (name === "HKDF" || name === "PBKDF2") {
      if (extractable) throw __cDomError("SyntaxError", name + " keys are not extractable");
      for (const usage of list) {
        if (usage !== "deriveBits" && usage !== "deriveKey") {
          throw __cDomError("SyntaxError", "Unsupported key usage for a " + name + " key");
        }
      }
    } else if (Number(list.length) === 0) {
      throw __cDomError("SyntaxError", "Usages cannot be empty when importing a secret key.");
    }
    if (name === "HMAC" || name === "KMAC128" || name === "KMAC256") {
      if (bits === 0) throw __cDomError("DataError", "Zero-length key is not supported");
      if (alg.length !== undefined && Number(alg.length) === 0) {
        throw __cDomError("DataError", (name === "HMAC" ? "Hmac" : "Kmac") + "ImportParams.length cannot be 0");
      }
      if (name === "HMAC") out.hash = { name: __cHashName(alg.hash) };
      out.length = alg.length === undefined ? bits : Number(alg.length);
    } else if (name.indexOf("AES-") === 0) {
      out.length = bits;
    }
  } else {
    if (type === "private" && Number(list.length) === 0) {
      throw __cDomError("SyntaxError", "Usages cannot be empty when importing a private key.");
    }
    const keyType: string = String(keyObject.asymmetricKeyType);
    if (
      name === "Ed25519" || name === "Ed448" || name === "X25519" || name === "X448" ||
      __C_WEB_PQC_ALGORITHMS.indexOf(name) >= 0
    ) {
      if (keyType !== name.toLowerCase()) throw __cDomError("DataError", "Invalid key type");
    } else if (name.indexOf("RSA") === 0) {
      if (keyType !== "rsa" && keyType !== "rsa-pss") throw __cDomError("DataError", "Invalid key type");
      const details: any = keyObject.asymmetricKeyDetails;
      out.modulusLength = details.modulusLength;
      out.publicExponent = new Uint8Array([1, 0, 1]);
      out.hash = { name: __cHashName(alg.hash) };
    } else if (name === "ECDSA" || name === "ECDH") {
      const curve: any = alg.namedCurve;
      if (__C_WEB_CURVES.indexOf(String(curve)) < 0) {
        throw __cDomError("NotSupportedError", "Unrecognized namedCurve");
      }
      if (keyType !== "ec") throw __cDomError("DataError", "Invalid key type");
      const details: any = keyObject.asymmetricKeyDetails;
      const own: any = __C_EC_WEB_CURVE[String(details.namedCurve)];
      if (own !== undefined && own !== curve) throw __cDomError("DataError", "Named curve mismatch");
      out.namedCurve = curve;
    }
  }
  return new CryptoKey(keyObject, out, Boolean(extractable), list);
}

function __cSignOpts(alg: any, key: any): any {
  const name: string = String(key.algorithm.name);
  const opts: any = { key: key.__cKeyObject };
  if (name === "RSA-PSS") {
    opts.padding = 6;
    opts.saltLength = alg.saltLength;
  } else if (name === "ECDSA") {
    opts.dsaEncoding = "ieee-p1363";
  } else if (name === "Ed448" && alg.context !== undefined) {
    opts.context = alg.context;
  }
  return opts;
}

function __cSignHash(alg: any, key: any): any {
  const name: string = String(key.algorithm.name);
  if (name === "Ed25519" || name === "Ed448") return null;
  if (name === "ECDSA") return __cNodeHash(__cHashName(alg.hash));
  return __cNodeHash(String(key.algorithm.hash.name));
}

// KMAC128 / KMAC256 (NIST SP 800-185): `algorithm.length` is the output
// length in bits, `algorithm.customization` the optional `S` string.
function __cWebKmac(alg: any, key: any, bytes: Buffer): Buffer {
  const name: string = String(key.algorithm.name);
  const bits: number = alg.length === undefined ? (name === "KMAC128" ? 256 : 512) : Number(alg.length);
  if (bits % 8 !== 0) throw __cDomError("NotSupportedError", "Unsupported KMAC length");
  const custom: Buffer = alg.customization === undefined
    ? Buffer.alloc(0)
    : __cSourceBuffer(alg.customization, "algorithm.customization");
  const raw: Buffer = key.__cKeyObject.export();
  return Buffer.from(
    __cPayload(__cNative.cryptoKmac(
      name === "KMAC256", raw.toString("base64"), bytes.toString("base64"), bits / 8, custom.toString("base64"),
    )),
    "base64",
  );
}

function __cWebSign(algorithm: any, key: any, data: any): any {
  const alg: any = __cAlgorithm(algorithm);
  __cCheckUsage(key, "sign");
  const bytes: Buffer = __cSourceBuffer(data, "data");
  if (String(key.algorithm.name) === "HMAC") {
    const mac: any = __node_crypto.createHmac(__cNodeHash(String(key.algorithm.hash.name)), key.__cKeyObject);
    return __cToArrayBuffer(mac.update(bytes).digest());
  }
  if (String(key.algorithm.name).indexOf("KMAC") === 0) return __cToArrayBuffer(__cWebKmac(alg, key, bytes));
  return __cToArrayBuffer(__node_crypto.sign(__cSignHash(alg, key), bytes, __cSignOpts(alg, key)));
}

function __cWebVerify(algorithm: any, key: any, signature: any, data: any): any {
  const alg: any = __cAlgorithm(algorithm);
  __cCheckUsage(key, "verify");
  const bytes: Buffer = __cSourceBuffer(data, "data");
  const sig: Buffer = __cSourceBuffer(signature, "signature");
  if (String(key.algorithm.name) === "HMAC") {
    const mac: any = __node_crypto.createHmac(__cNodeHash(String(key.algorithm.hash.name)), key.__cKeyObject);
    const expected: Buffer = mac.update(bytes).digest();
    return expected.toString("hex") === sig.toString("hex");
  }
  if (String(key.algorithm.name).indexOf("KMAC") === 0) {
    const expected: Buffer = __cWebKmac(alg, key, bytes);
    if (Number(expected.length) !== Number(sig.length)) return false;
    return __node_crypto.timingSafeEqual(expected, sig);
  }
  if (String(key.algorithm.name) === "ECDSA") {
    // A P1363 signature of the wrong length is simply invalid in WebCrypto.
    const curve: string = String(key.algorithm.namedCurve);
    const size: number = curve === "P-521" ? 132 : curve === "P-384" ? 96 : 64;
    if (Number(sig.length) !== size) return false;
  }
  return __node_crypto.verify(__cSignHash(alg, key), bytes, __cSignOpts(alg, key), sig);
}

function __cAesCipher(key: any, mode: string): string {
  const bits: number = Number(key.__cKeyObject.symmetricKeySize) * 8;
  return "aes-" + bits + "-" + mode;
}

function __cOperationError(): any {
  return __cDomError("OperationError", "The operation failed for an operation-specific reason");
}

function __cWebCrypt(encrypt: boolean, algorithm: any, key: any, data: any): any {
  const alg: any = __cAlgorithm(algorithm);
  __cCheckUsage(key, encrypt ? "encrypt" : "decrypt");
  const bytes: Buffer = __cSourceBuffer(data, "data");
  const name: string = String(key.algorithm.name);
  if (name === "RSA-OAEP") {
    const opts: any = {
      key: key.__cKeyObject,
      padding: 4,
      oaepHash: __cNodeHash(String(key.algorithm.hash.name)),
    };
    if (alg.label !== undefined) opts.oaepLabel = __cSourceBuffer(alg.label, "algorithm.label");
    let out: any = undefined;
    try {
      out = encrypt ? __node_crypto.publicEncrypt(opts, bytes) : __node_crypto.privateDecrypt(opts, bytes);
    } catch (error) {
      throw __cOperationError();
    }
    return __cToArrayBuffer(out);
  }
  if (name === "AES-GCM") {
    const tagLength: number = alg.tagLength === undefined ? 128 : Number(alg.tagLength);
    if ([32, 64, 96, 104, 112, 120, 128].indexOf(tagLength) < 0) {
      throw __cDomError("OperationError", tagLength + " is not a valid AES-GCM tag length");
    }
    const tagBytes: number = tagLength / 8;
    const iv: Buffer = __cSourceBuffer(alg.iv, "algorithm.iv");
    const options: any = { authTagLength: tagBytes };
    if (encrypt) {
      const cipher: any = __node_crypto.createCipheriv(__cAesCipher(key, "gcm"), key.__cKeyObject, iv, options);
      if (alg.additionalData !== undefined) cipher.setAAD(__cSourceBuffer(alg.additionalData, "algorithm.additionalData"));
      const head: Buffer = cipher.update(bytes);
      const tail: Buffer = cipher.final();
      const tag: Buffer = cipher.getAuthTag();
      return __cToArrayBuffer(Buffer.concat([head, tail, tag]));
    }
    if (Number(bytes.length) < tagBytes) {
      throw __cDomError("OperationError", "The provided data is too small.");
    }
    const body: Buffer = bytes.subarray(0, Number(bytes.length) - tagBytes);
    const tag: Buffer = bytes.subarray(Number(bytes.length) - tagBytes);
    const decipher: any = __node_crypto.createDecipheriv(__cAesCipher(key, "gcm"), key.__cKeyObject, iv, options);
    if (alg.additionalData !== undefined) decipher.setAAD(__cSourceBuffer(alg.additionalData, "algorithm.additionalData"));
    decipher.setAuthTag(tag);
    let plain: any = undefined;
    try {
      const head: Buffer = decipher.update(body);
      const tail: Buffer = decipher.final();
      plain = Buffer.concat([head, tail]);
    } catch (error) {
      throw __cOperationError();
    }
    return __cToArrayBuffer(plain);
  }
  if (name === "AES-KW") {
    // RFC 3394 with the default IV, through the `id-aesN-wrap` cipher.
    const bits: number = Number(key.__cKeyObject.symmetricKeySize) * 8;
    const iv: Buffer = Buffer.from("a6a6a6a6a6a6a6a6", "hex");
    if (Number(bytes.length) % 8 !== 0) throw __cOperationError();
    const c: any = encrypt
      ? __node_crypto.createCipheriv("id-aes" + bits + "-wrap", key.__cKeyObject, iv)
      : __node_crypto.createDecipheriv("id-aes" + bits + "-wrap", key.__cKeyObject, iv);
    let out: any = undefined;
    try {
      out = Buffer.concat([c.update(bytes), c.final()]);
    } catch (error) {
      throw __cOperationError();
    }
    return __cToArrayBuffer(out);
  }
  if (name === "ChaCha20-Poly1305") {
    const iv: Buffer = __cSourceBuffer(alg.iv, "algorithm.iv");
    if (Number(iv.length) !== 12) throw __cDomError("OperationError", "algorithm.iv must contain exactly 12 bytes");
    if (alg.tagLength !== undefined && Number(alg.tagLength) !== 128) {
      throw __cDomError("OperationError", alg.tagLength + " is not a valid ChaCha20-Poly1305 tag length");
    }
    const options: any = { authTagLength: 16 };
    if (encrypt) {
      const cipher: any = __node_crypto.createCipheriv("chacha20-poly1305", key.__cKeyObject, iv, options);
      if (alg.additionalData !== undefined) cipher.setAAD(__cSourceBuffer(alg.additionalData, "algorithm.additionalData"));
      const head: Buffer = cipher.update(bytes);
      const tail: Buffer = cipher.final();
      return __cToArrayBuffer(Buffer.concat([head, tail, cipher.getAuthTag()]));
    }
    if (Number(bytes.length) < 16) throw __cDomError("OperationError", "The provided data is too small.");
    const body: Buffer = bytes.subarray(0, Number(bytes.length) - 16);
    const tag: Buffer = bytes.subarray(Number(bytes.length) - 16);
    const decipher: any = __node_crypto.createDecipheriv("chacha20-poly1305", key.__cKeyObject, iv, options);
    if (alg.additionalData !== undefined) decipher.setAAD(__cSourceBuffer(alg.additionalData, "algorithm.additionalData"));
    decipher.setAuthTag(tag);
    let plain: any = undefined;
    try {
      plain = Buffer.concat([decipher.update(body), decipher.final()]);
    } catch (error) {
      throw __cOperationError();
    }
    return __cToArrayBuffer(plain);
  }
  if (name === "AES-CBC" || name === "AES-CTR") {
    const mode: string = name === "AES-CBC" ? "cbc" : "ctr";
    const iv: Buffer = __cSourceBuffer(name === "AES-CBC" ? alg.iv : alg.counter, "algorithm.iv");
    const c: any = encrypt
      ? __node_crypto.createCipheriv(__cAesCipher(key, mode), key.__cKeyObject, iv)
      : __node_crypto.createDecipheriv(__cAesCipher(key, mode), key.__cKeyObject, iv);
    let out: any = undefined;
    try {
      const head: Buffer = c.update(bytes);
      const tail: Buffer = c.final();
      out = Buffer.concat([head, tail]);
    } catch (error) {
      throw __cOperationError();
    }
    return __cToArrayBuffer(out);
  }
  throw __cDomError("NotSupportedError", "Unrecognized algorithm name");
}

function __cWebDeriveBits(algorithm: any, baseKey: any, length: any): any {
  const alg: any = __cAlgorithm(algorithm);
  const name: string = __cAlgorithmName(alg);
  __cCheckUsage(baseKey, "deriveBits");
  let bytes: Buffer = Buffer.alloc(0);
  if (name === "ECDH" || name === "X25519" || name === "X448") {
    const peer: any = alg.public;
    if (!(peer instanceof CryptoKey)) throw new ERR_INVALID_ARG_TYPE("algorithm.public", "CryptoKey", peer);
    bytes = __node_crypto.diffieHellman({ privateKey: baseKey.__cKeyObject, publicKey: peer.__cKeyObject });
    if (length === undefined || length === null) return __cToArrayBuffer(bytes);
  } else if (name === "HKDF") {
    const out: any = __node_crypto.hkdfSync(
      __cNodeHash(__cHashName(alg.hash)),
      baseKey.__cKeyObject,
      __cSourceBuffer(alg.salt, "algorithm.salt"),
      __cSourceBuffer(alg.info, "algorithm.info"),
      Number(length) / 8,
    );
    bytes = __cSourceBuffer(out, "bits");
  } else if (name === "PBKDF2") {
    const password: Buffer = Buffer.from(String(baseKey.__cKeyObject.__cBase64), "base64");
    bytes = __node_crypto.pbkdf2Sync(
      password,
      __cSourceBuffer(alg.salt, "algorithm.salt"),
      Number(alg.iterations),
      Number(length) / 8,
      __cNodeHash(__cHashName(alg.hash)),
    );
  } else {
    throw __cDomError("NotSupportedError", "Unrecognized algorithm name");
  }
  const bits: number = Number(length);
  const wanted: number = Math.ceil(bits / 8);
  if (wanted > Number(bytes.length)) {
    throw __cDomError("OperationError", "derived bit length is too large");
  }
  const cut: Buffer = Buffer.from(bytes.subarray(0, wanted));
  if (bits % 8 !== 0) {
    const last: number = Number(cut[wanted - 1]);
    cut[wanted - 1] = last & ((0xff << (8 - (bits % 8))) & 0xff);
  }
  return __cToArrayBuffer(cut);
}

function __cWebExportKey(format: any, key: any): any {
  if (!(key instanceof CryptoKey)) throw new ERR_INVALID_ARG_TYPE("key", "CryptoKey", key);
  const held: any = key;
  if (!held.extractable) {
    throw __cDomError("InvalidAccessError", "key is not extractable");
  }
  const fmt: string = String(format);
  const keyObject: any = held.__cKeyObject;
  if (fmt === "raw" && String(keyObject.type) === "secret") {
    return __cToArrayBuffer(Buffer.from(String(keyObject.__cBase64), "base64"));
  }
  if (fmt === "spki" || fmt === "pkcs8") {
    return __cToArrayBuffer(keyObject.export({ format: "der", type: fmt }));
  }
  if (fmt === "jwk") {
    const jwk: any = keyObject.export({ format: "jwk" });
    jwk.ext = held.extractable;
    jwk.key_ops = held.usages;
    return jwk;
  }
  throw __cDomError("NotSupportedError", "Unable to export a key with format " + fmt);
}

// A copy of `key` that also allows `usage`: `deriveKey`, `wrapKey` and
// `unwrapKey` run the `deriveBits`/`encrypt`/`decrypt` step over the key the
// caller authorised for the composite operation.
function __cWithUsage(key: any, usage: string): any {
  const held: any = key;
  const list: any[] = held.usages.slice();
  if (list.indexOf(usage) < 0) list.push(usage);
  return new CryptoKey(held.__cKeyObject, held.algorithm, held.extractable, list);
}

// `subtle.generateKey`: the Node generators, wrapped. A key pair resolves
// `{ publicKey, privateKey }`, each half holding the usages that apply to it.
const __C_PUBLIC_USAGES: string[] = ["encrypt", "verify", "wrapKey"];

function __cWebGenerateKey(algorithm: any, extractable: any, usages: any): any {
  const alg: any = __cAlgorithm(algorithm);
  const name: string = __cAlgorithmName(alg);
  const list: any[] = usages === undefined ? [] : usages;
  if (name === "HMAC" || name.indexOf("AES-") === 0 || name === "ChaCha20-Poly1305" || name.indexOf("KMAC") === 0) {
    let length: number = 0;
    if (name === "ChaCha20-Poly1305") {
      length = 256;
    } else if (name.indexOf("KMAC") === 0) {
      length = alg.length === undefined ? (name === "KMAC128" ? 128 : 256) : Number(alg.length);
    } else if (name === "HMAC") {
      const hash: string = __cHashName(alg.hash);
      length = alg.length === undefined ? (hash === "SHA-384" || hash === "SHA-512" ? 1024 : 512) : Number(alg.length);
    } else {
      length = Number(alg.length);
      if (length !== 128 && length !== 192 && length !== 256) {
        throw __cDomError("OperationError", "AES key length must be 128, 192, or 256 bits");
      }
    }
    if (Number(list.length) === 0) {
      throw __cDomError("SyntaxError", "Usages cannot be empty when creating a key.");
    }
    const secret: any = __node_crypto.createSecretKey(__node_crypto.randomBytes(Math.ceil(length / 8)));
    return __cMakeCryptoKey(secret, alg, name, extractable, list);
  }
  let pair: any = undefined;
  if (name.indexOf("RSA") === 0) {
    const exponentBytes: any = alg.publicExponent === undefined ? new Uint8Array([1, 0, 1]) : alg.publicExponent;
    let exponent: number = 0;
    for (let i = 0; i < Number(exponentBytes.length); i++) exponent = exponent * 256 + Number(exponentBytes[i]);
    pair = __node_crypto.generateKeyPairSync(name === "RSA-PSS" ? "rsa-pss" : "rsa", {
      modulusLength: Number(alg.modulusLength),
      publicExponent: exponent,
    });
  } else if (name === "ECDSA" || name === "ECDH") {
    if (__C_WEB_CURVES.indexOf(String(alg.namedCurve)) < 0) {
      throw __cDomError("NotSupportedError", "Unrecognized namedCurve");
    }
    pair = __node_crypto.generateKeyPairSync("ec", { namedCurve: String(alg.namedCurve) });
  } else if (name === "Ed25519" || name === "Ed448" || name === "X25519" || name === "X448") {
    pair = __node_crypto.generateKeyPairSync(name.toLowerCase());
  } else {
    throw __cDomError("NotSupportedError", "Unrecognized algorithm name");
  }
  const publicUsages: any[] = [];
  const privateUsages: any[] = [];
  for (const usage of list) {
    if (__C_PUBLIC_USAGES.indexOf(String(usage)) >= 0) publicUsages.push(usage);
    else privateUsages.push(usage);
  }
  if (Number(privateUsages.length) === 0) {
    throw __cDomError("SyntaxError", "Usages cannot be empty when creating a key.");
  }
  return {
    publicKey: __cMakeCryptoKey(pair.publicKey, alg, name, true, publicUsages),
    privateKey: __cMakeCryptoKey(pair.privateKey, alg, name, extractable, privateUsages),
  };
}

const __cSubtle: any = {
  digest(algorithm: any, data: any): any {
    return __cWebPromise(function (): any {
      const alg: any = __cAlgorithm(algorithm);
      const resolved: string = __cWebCryptoDigest(alg.name);
      const bytes: Buffer = __cSourceBuffer(data, "data");
      let length: number = -1;
      if (resolved === "shake128" || resolved === "shake256") {
        // cSHAKE with neither a function name nor a customization is SHAKE.
        if (alg.length === undefined) throw new NodeTypeError("ERR_MISSING_OPTION", "algorithm.length is required");
        for (const name of ["functionName", "customization"]) {
          if (alg[name] !== undefined && Number(__cSourceBuffer(alg[name], name).length) > 0) {
            throw __cDomError("NotSupportedError", "Non zero-length " + name + " is not supported");
          }
        }
        if (Number(alg.length) % 8 !== 0) throw __cDomError("NotSupportedError", "Unsupported CShakeParams length");
        length = Number(alg.length) / 8;
      }
      return __cToArrayBuffer(Buffer.from(__cPayload(__cNative.cryptoHashOne(resolved, bytes.toString("base64"), length)), "base64"));
    });
  },
  importKey(format: any, keyData: any, algorithm: any, extractable: any, usages: any): any {
    return __cWebPromise(function (): any {
      return __cImportCryptoKey(format, keyData, algorithm, extractable, usages);
    });
  },
  exportKey(format: any, key: any): any {
    return __cWebPromise(function (): any {
      return __cWebExportKey(format, key);
    });
  },
  sign(algorithm: any, key: any, data: any): any {
    return __cWebPromise(function (): any {
      return __cWebSign(algorithm, key, data);
    });
  },
  verify(algorithm: any, key: any, signature: any, data: any): any {
    return __cWebPromise(function (): any {
      return __cWebVerify(algorithm, key, signature, data);
    });
  },
  encrypt(algorithm: any, key: any, data: any): any {
    return __cWebPromise(function (): any {
      return __cWebCrypt(true, algorithm, key, data);
    });
  },
  decrypt(algorithm: any, key: any, data: any): any {
    return __cWebPromise(function (): any {
      return __cWebCrypt(false, algorithm, key, data);
    });
  },
  deriveBits(algorithm: any, baseKey: any, length?: any): any {
    return __cWebPromise(function (): any {
      return __cWebDeriveBits(algorithm, baseKey, length);
    });
  },
  generateKey(algorithm: any, extractable: any, usages: any): any {
    return __cWebPromise(function (): any {
      return __cWebGenerateKey(algorithm, extractable, usages);
    });
  },
  deriveKey(algorithm: any, baseKey: any, derivedKeyAlgorithm: any, extractable: any, usages: any): any {
    return __cWebPromise(function (): any {
      __cCheckUsage(baseKey, "deriveKey");
      const target: any = __cAlgorithm(derivedKeyAlgorithm);
      const targetName: string = __cAlgorithmName(target);
      let length: any = target.length;
      if (targetName === "HMAC" && length === undefined) {
        const hash: string = __cHashName(target.hash);
        length = hash === "SHA-384" || hash === "SHA-512" ? 1024 : 512;
      }
      if (length === undefined && (targetName === "HKDF" || targetName === "PBKDF2")) length = null;
      return __cImportCryptoKey("raw", __cWebDeriveBits(algorithm, __cWithUsage(baseKey, "deriveBits"), length), target, extractable, usages);
    });
  },
  wrapKey(format: any, key: any, wrappingKey: any, wrapAlgorithm: any): any {
    return __cWebPromise(function (): any {
      __cCheckUsage(wrappingKey, "wrapKey");
      const exported: any = __cWebExportKey(format, key);
      const bytes: any = String(format) === "jwk" ? Buffer.from(JSON.stringify(exported), "utf8") : exported;
      return __cWebCrypt(true, wrapAlgorithm, __cWithUsage(wrappingKey, "encrypt"), bytes);
    });
  },
  unwrapKey(
    format: any,
    wrappedKey: any,
    unwrappingKey: any,
    unwrapAlgorithm: any,
    unwrappedKeyAlgorithm: any,
    extractable: any,
    usages: any,
  ): any {
    return __cWebPromise(function (): any {
      __cCheckUsage(unwrappingKey, "unwrapKey");
      const plain: any = __cWebCrypt(false, unwrapAlgorithm, __cWithUsage(unwrappingKey, "decrypt"), wrappedKey);
      let keyData: any = plain;
      if (String(format) === "jwk") keyData = JSON.parse(Buffer.from(plain).toString("utf8"));
      return __cImportCryptoKey(format, keyData, unwrappedKeyAlgorithm, extractable, usages);
    });
  },
};

// WebCrypto spells its digests `SHA-1`, `SHA-256`, `SHA-384`, `SHA-512`; the
// natives want OpenSSL's names.
function __cWebCryptoDigest(name: any): string {
  const upper: string = String(name).toUpperCase();
  if (upper === "SHA-1") return "sha1";
  if (upper === "SHA-256") return "sha256";
  if (upper === "SHA-384") return "sha384";
  if (upper === "SHA-512") return "sha512";
  if (upper === "SHA3-256" || upper === "SHA3-384" || upper === "SHA3-512") return upper.toLowerCase();
  if (upper === "CSHAKE128") return "shake128";
  if (upper === "CSHAKE256") return "shake256";
  throw __cDomError("NotSupportedError", "Unrecognized algorithm name");
}

const __cWebcrypto: any = {
  subtle: __cSubtle,
  getRandomValues(view: any): any {
    return __cRandomFill(view, undefined, undefined);
  },
  randomUUID(): string {
    return __cRandomUUID(undefined);
  },
};

// ---------------------------------------------------------------------------
// Constructors callable without `new`
// ---------------------------------------------------------------------------
//
// Node's `Hash`, `Hmac`, `Cipheriv`, `Decipheriv`, `Sign`, `Verify`, `ECDH`,
// `DiffieHellman` and `DiffieHellmanGroup` are ES5 functions that answer
// `new X(...)` when called plainly (`crypto.Hash('sha256')`), and the corpus
// asserts both forms. A class constructor cannot be called, so each class is
// declared as `__C<Name>Class` and `<Name>` is a plain function that
// constructs it and shares its prototype: `instanceof <Name>` stays true, and
// `new <Name>(...)` answers the same object. The plain names are what the
// module object exports and what the bundler binds a destructured import to.
// The wrappers declare no `this` parameter on purpose: a function declared
// with one loses its first argument when it is called through an `any` value
// (zun engine bug, see docs/reports/crypto.md).

// ---------------------------------------------------------------------------
// The module object
// ---------------------------------------------------------------------------

const __node_crypto: any = {
  // Classes, so that `crypto.Hash`, `crypto.Hmac`, `crypto.Cipheriv` and
  // `crypto.Decipheriv` are the names `instanceof` is written against.
  Hash: Hash,
  Hmac: Hmac,
  Cipheriv: Cipheriv,
  Decipheriv: Decipheriv,
  KeyObject: KeyObject,

  createHash(algorithm: any, options?: any): any {
    return new __CHashClass(algorithm, options);
  },
  createHmac(algorithm: any, key: any, options?: any): any {
    return new __CHmacClass(algorithm, key, options);
  },

  // `crypto.hash(algorithm, data, outputEncoding | options)`, Node 21's
  // one-shot. The default output encoding is `'hex'`, not a Buffer — the one
  // place in this module where that is so — and the third argument may also
  // be an options object carrying `outputEncoding` and `outputLength` (which
  // is how an XOF's length is asked for without a `Hash` object).
  hash(algorithm: any, data: any, options?: any): any {
    __cValidateString(algorithm, "algorithm");
    const name: string = algorithm;

    let outputEncoding: any = "hex";
    let outputLength: number = -1;
    if (options !== undefined && options !== null && typeof options === "object") {
      if (options.outputEncoding !== undefined) outputEncoding = options.outputEncoding;
      outputLength = __cOutputLength(options);
    } else if (options !== undefined) {
      outputEncoding = options;
    }
    // Node validates the encoding before it hashes anything: a non-string is
    // `ERR_INVALID_ARG_TYPE` and an unknown name `ERR_INVALID_ARG_VALUE` — not
    // the `ERR_UNKNOWN_ENCODING` the Buffer layer would raise.
    if (typeof outputEncoding !== "string") {
      throw new ERR_INVALID_ARG_TYPE("outputEncoding", "string", outputEncoding);
    }
    if (
      String(outputEncoding) !== "buffer" &&
      __bufNormalizeEncoding(outputEncoding) === ""
    ) {
      throw new ERR_INVALID_ARG_VALUE("outputEncoding", outputEncoding, "is invalid");
    }

    if (outputLength < 0) __cWarnDefaultShakeLength(name);
    const base64: string = __cToBase64(data, undefined, "data");
    const result: any = __cNative.cryptoHashOne(name, base64, outputLength);
    if (String(result).charAt(0) !== "+") {
      const error: any = __cTakeError();
      if (String(error.code) === "ERR_CRYPTO_INVALID_DIGEST") {
        throw new Error("Digest method not supported");
      }
      // The one-shot reports a rejected `outputLength` in its own words rather
      // than with OpenSSL's `ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH`, which is
      // what `createHash` answers for the same mistake.
      if (String(error.code) === "ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH") {
        throw new Error(
          "Output length " + outputLength + " is invalid for " + name +
            ", which does not support XOF",
        );
      }
      throw error;
    }
    return __cFromBase64(String(result).slice(1), outputEncoding);
  },

  createCipheriv(cipher: any, key: any, iv: any, options?: any): any {
    return new Cipheriv(cipher, key, iv, options);
  },
  createDecipheriv(cipher: any, key: any, iv: any, options?: any): any {
    return new Decipheriv(cipher, key, iv, options);
  },

  createSecretKey(key: any, encoding?: any): any {
    return __cNewKeyObject("secret", __cKeyToBase64(key, encoding, "key"));
  },

  generateKeySync(type: any, options: any): any {
    return __cGenerateKey(__cGenerateKeyBytes(type, options));
  },
  generateKey(type: any, options: any, callback: any): void {
    // The validation runs synchronously, as in Node: a bad `type`, `options`
    // or `length` *throws* rather than reaching the callback, and a missing
    // callback is itself an `ERR_INVALID_ARG_TYPE`.
    const bytes: number = __cGenerateKeyBytes(type, options);
    __cValidateFunction(callback, "callback");
    __cDeferred(callback, function (): any {
      return __cGenerateKey(bytes);
    });
  },

  getHashes(): string[] {
    return __cNames(__cPayload(__cNative.cryptoHashNames()));
  },
  getCiphers(): string[] {
    return __cNames(__cPayload(__cNative.cryptoCipherNames()));
  },
  getCurves(): string[] {
    return __cNames(__cPayload(__cNative.cryptoCurveNames()));
  },
  getCipherInfo(nameOrNid: any, options?: any): any {
    return __cCipherInfo(nameOrNid, options);
  },

  // This build is not FIPS-capable, which is the shape Node reports for a
  // non-FIPS OpenSSL: `getFips()` is 0 and setting it throws.
  getFips(): number {
    return 0;
  },
  setFips(value: any): void {
    if (value) throw new ERR_CRYPTO_FIPS_UNAVAILABLE();
  },
  get fips(): boolean {
    return false;
  },

  pbkdf2Sync(password: any, salt: any, iterations: any, keylen: any, digest: any): any {
    return Buffer.from(__cPbkdf2(password, salt, iterations, keylen, digest), "base64");
  },
  pbkdf2(
    password: any,
    salt: any,
    iterations: any,
    keylen: any,
    digest: any,
    callback: any,
  ): void {
    // `pbkdf2(password, salt, iterations, keylen, callback)`: Node shifts a
    // function in the digest position into the callback, leaving no digest.
    if (__evIsFn(digest)) {
      callback = digest;
      digest = undefined;
    }
    __cDeferred(callback, function (): any {
      return Buffer.from(__cPbkdf2(password, salt, iterations, keylen, digest), "base64");
    });
  },

  argon2Sync(algorithm: any, parameters: any): any {
    return Buffer.from(__cArgon2(algorithm, parameters), "base64");
  },
  argon2(algorithm: any, parameters: any, callback: any): void {
    __cDeferred(callback, function (): any {
      return Buffer.from(__cArgon2(algorithm, parameters), "base64");
    });
  },

  scryptSync(password: any, salt: any, keylen: any, options?: any): any {
    return Buffer.from(__cScrypt(password, salt, keylen, options), "base64");
  },
  scrypt(password: any, salt: any, keylen: any, options?: any, callback?: any): void {
    let opts: any = options;
    let cb: any = callback;
    if (__evIsFn(opts)) {
      cb = opts;
      opts = undefined;
    }
    __cDeferred(cb, function (): any {
      return Buffer.from(__cScrypt(password, salt, keylen, opts), "base64");
    });
  },

  // Node answers an `ArrayBuffer` from `hkdf`/`hkdfSync` rather than a
  // Buffer. A byte view here has no fields at all (`type BufferView(U8) has
  // no fields`, zun#38), so its backing `ArrayBuffer` is unreachable and this
  // answers the view itself — the same bytes, one wrapper short. Every
  // consumer in the corpus immediately writes `Buffer.from(result)`, which
  // accepts either.
  hkdfSync(digest: any, key: any, salt: any, info: any, keylen: any): any {
    return __cToArrayBuffer(Buffer.from(__cHkdf(digest, key, salt, info, keylen), "base64"));
  },
  hkdf(digest: any, key: any, salt: any, info: any, keylen: any, callback?: any): void {
    __cDeferred(callback, function (): any {
      return __cToArrayBuffer(Buffer.from(__cHkdf(digest, key, salt, info, keylen), "base64"));
    });
  },

  randomBytes(size: any, callback?: any): any {
    if (callback === undefined || callback === null) return __cRandomBytes(size);
    __cDeferred(callback, function (): any {
      return __cRandomBytes(size);
    });
    return undefined;
  },
  pseudoRandomBytes(size: any, callback?: any): any {
    return __node_crypto.randomBytes(size, callback);
  },
  prng(size: any, callback?: any): any {
    return __node_crypto.randomBytes(size, callback);
  },
  rng(size: any, callback?: any): any {
    return __node_crypto.randomBytes(size, callback);
  },
  randomFillSync(buffer: any, offset?: any, size?: any): any {
    return __cRandomFill(buffer, offset, size);
  },
  randomFill(buffer: any, offset?: any, size?: any, callback?: any): void {
    let start: any = offset;
    let count: any = size;
    let cb: any = callback;
    if (__evIsFn(start)) {
      cb = start;
      start = undefined;
      count = undefined;
    } else if (__evIsFn(count)) {
      cb = count;
      count = undefined;
    }
    __cDeferred(cb, function (): any {
      return __cRandomFill(buffer, start, count);
    });
  },
  randomInt(minOrMax: any, maxOrCb?: any, maybeCb?: any): any {
    return __cRandomInt(minOrMax, maxOrCb, maybeCb);
  },
  randomUUID(options?: any): string {
    return __cRandomUUID(options);
  },
  getRandomValues(view: any): any {
    return __cRandomFill(view, undefined, undefined);
  },

  timingSafeEqual(a: any, b: any): boolean {
    return __cTimingSafeEqual(a, b);
  },

  webcrypto: __cWebcrypto,
  subtle: __cSubtle,

  // `crypto.secureHeapUsed()`: the secure heap is an OpenSSL allocator
  // feature, and this build has none, which Node reports as a zero-sized one.
  secureHeapUsed(): any {
    return { total: 0, min: 0, used: 0, utilization: 0 };
  },

  // ---------------------------------------------------------------------
  // The asymmetric surface
  // ---------------------------------------------------------------------
  Certificate: Certificate,
  X509Certificate: X509Certificate,
  CryptoKey: CryptoKey,
  Sign: Sign,
  Verify: Verify,
  ECDH: ECDH,
  DiffieHellman: DiffieHellman,
  DiffieHellmanGroup: DiffieHellmanGroup,

  createSign(algorithm: any, options?: any): any {
    return new Sign(algorithm, options);
  },
  createVerify(algorithm: any, options?: any): any {
    return new Verify(algorithm, options);
  },
  sign(algorithm: any, data: any, key: any, callback?: any): any {
    const name: string = __cDigestName(algorithm);
    const bytes: string = __cSignData(data);
    if (key === undefined || key === null) throw new ERR_CRYPTO_SIGN_KEY_REQUIRED();
    if (callback !== undefined) {
      // Node validates and parses the key synchronously and runs the
      // signature as a job, whose failure reaches the callback.
      __cValidateFunction(callback, "callback");
      __cImportKey(key, true, "key");
      let result: any = undefined;
      try {
        result = Buffer.from(__cSignBytes(name, bytes, key), "base64");
      } catch (error) {
        __cTick(callback, error);
        return undefined;
      }
      __cTick(callback, null, result);
      return undefined;
    }
    const signature: string = __cSignBytes(name, bytes, key);
    const answer: Buffer = Buffer.from(signature, "base64");
    return answer;
  },
  verify(algorithm: any, data: any, key: any, signature: any, callback?: any): any {
    const name: string = __cDigestName(algorithm);
    const bytes: string = __cSignData(data);
    if (!__cIsByteView(signature)) {
      throw new ERR_INVALID_ARG_TYPE("signature", ["Buffer", "TypedArray", "DataView"], signature);
    }
    const sig: string = __cToBase64(signature, undefined, "signature");
    if (callback !== undefined) {
      __cValidateFunction(callback, "callback");
      __cImportKey(key, false, "key");
      let result: boolean = false;
      try {
        result = __cVerifyBytes(name, bytes, key, sig);
      } catch (error) {
        __cTick(callback, error);
        return undefined;
      }
      __cTick(callback, null, result);
      return undefined;
    }
    const answer: boolean = __cVerifyBytes(name, bytes, key, sig);
    return answer;
  },
  createPublicKey(key: any): any {
    return __cCreatePublicKey(key);
  },
  createPrivateKey(key: any): any {
    return __cCreatePrivateKey(key);
  },
  generateKeyPairSync(type: any, options?: any): any {
    return __cGenerateKeyPair(type, options);
  },
  generateKeyPair(type: any, options: any, callback?: any): void {
    let opts: any = options;
    let cb: any = callback;
    if (__evIsFn(opts)) {
      cb = opts;
      opts = undefined;
    }
    __cValidateFunction(cb, "callback");
    const fn: any = cb;
    let pair: any = undefined;
    try {
      pair = __cGenerateKeyPair(type, opts);
    } catch (error) {
      // A failure of the generation job itself (an OpenSSL-coded error)
      // reaches the callback; argument validation still throws.
      if (!__cIsJobError(error)) throw error;
      __cTick(fn, error);
      return;
    }
    __processNextTick(function (): void {
      __cInvoke(fn, [null, pair.publicKey, pair.privateKey]);
    });
  },
  publicEncrypt(key: any, buffer: any): any {
    return __cRsaCrypt("publicEncrypt", key, buffer, 4);
  },
  publicDecrypt(key: any, buffer: any): any {
    return __cRsaCrypt("publicDecrypt", key, buffer, 1);
  },
  privateEncrypt(key: any, buffer: any): any {
    return __cRsaCrypt("privateEncrypt", key, buffer, 1);
  },
  privateDecrypt(key: any, buffer: any): any {
    return __cRsaCrypt("privateDecrypt", key, buffer, 4);
  },
  createDiffieHellman(sizeOrKey: any, keyEncoding?: any, generator?: any, genEncoding?: any): any {
    return new DiffieHellman(sizeOrKey, keyEncoding, generator, genEncoding);
  },
  createDiffieHellmanGroup(name: any): any {
    return new DiffieHellmanGroup(name);
  },
  getDiffieHellman(name: any): any {
    return new DiffieHellmanGroup(name);
  },
  // `crypto.encapsulate(key[, callback])` / `crypto.decapsulate(key,
  // ciphertext[, callback])`: ML-KEM, RSASVE and DHKEM (see asym.rs).
  encapsulate(key: any, callback?: any): any {
    __cValidateKemKey(key);
    if (callback !== undefined) __cValidateFunction(callback, "callback");
    const parts: string[] = __cImportKey(key, false, "key");
    let result: any = undefined;
    try {
      const fields: string[] = __cPayload(__cNative.cryptoEncapsulate(parts[0], parts[1])).split(__C_US);
      result = {
        sharedKey: Buffer.from(fields[0], "base64"),
        ciphertext: Buffer.from(fields[1], "base64"),
      };
    } catch (error) {
      if (callback === undefined) throw error;
      __cTick(callback, error);
      return undefined;
    }
    if (callback === undefined) return result;
    __cTick(callback, null, result);
    return undefined;
  },
  decapsulate(key: any, ciphertext: any, callback?: any): any {
    __cValidateKemKey(key);
    if (callback !== undefined) __cValidateFunction(callback, "callback");
    const parts: string[] = __cImportKey(key, true, "key");
    const ct: Buffer = __cSourceBuffer(ciphertext, "ciphertext");
    let shared: any = undefined;
    try {
      shared = Buffer.from(
        __cPayload(__cNative.cryptoDecapsulate(parts[0], parts[1], ct.toString("base64"))),
        "base64",
      );
    } catch (error) {
      if (callback === undefined) throw error;
      // The async job reports Node's generic job failure.
      __cTick(callback, new NodeError("ERR_CRYPTO_OPERATION_FAILED", "Deriving bits failed"));
      return undefined;
    }
    if (callback === undefined) return shared;
    __cTick(callback, null, shared);
    return undefined;
  },
  diffieHellman(options: any, callback?: any): any {
    if (callback !== undefined) {
      __cValidateFunction(callback, "callback");
      let secret: any = undefined;
      try {
        secret = __cStatelessDh(options);
      } catch (error) {
        if (!__cIsJobError(error)) throw error;
        __cTick(callback, error);
        return undefined;
      }
      __cTick(callback, null, secret);
      return undefined;
    }
    return __cStatelessDh(options);
  },
  createECDH(curve: any): any {
    return new ECDH(curve);
  },
  checkPrime(candidate: any, options?: any, callback?: any): any {
    let opts: any = options;
    let cb: any = callback;
    if (__evIsFn(opts)) {
      cb = opts;
      opts = undefined;
    }
    const prepared: string = __cPrimeCandidate(candidate);
    __cValidateFunction(cb, "callback");
    const result: boolean = __cCheckPrime(prepared, opts);
    __cTick(cb, null, result);
    return undefined;
  },
  checkPrimeSync(candidate: any, options?: any): any {
    return __cCheckPrime(__cPrimeCandidate(candidate), options);
  },
  generatePrime(size: any, options?: any, callback?: any): any {
    __cValidateInteger(size, "size", 1, 2147483647);
    let opts: any = options;
    let cb: any = callback;
    if (__evIsFn(opts)) {
      cb = opts;
      opts = undefined;
    }
    __cValidateFunction(cb, "callback");
    const prime: any = __cGeneratePrime(size, opts);
    __cTick(cb, null, prime);
    return undefined;
  },
  generatePrimeSync(size: any, options?: any): any {
    __cValidateInteger(size, "size", 1, 2147483647);
    return __cGeneratePrime(size, options);
  },
};

// `constants` is a read-only property in Node, as in `node:zlib`.
// `util.promisify(generateKeyPair)` resolves `{ publicKey, privateKey }`
// rather than the callback's first value, through `promisify.custom`.
const __cGenerateKeyPairFn: any = __node_crypto.generateKeyPair;
__cGenerateKeyPairFn[Symbol.for("nodejs.util.promisify.custom")] = function (
  type: any,
  options: any,
): any {
  return new Promise(function (resolve: any, reject: any): void {
    let pair: any = undefined;
    try {
      pair = __cGenerateKeyPair(type, options);
    } catch (error) {
      reject(error);
      return;
    }
    resolve(pair);
  });
};

Object.defineProperty(__node_crypto, "constants", {
  configurable: false,
  enumerable: true,
  value: __cConstants,
});

// ---------------------------------------------------------------------------
// The second name the bundler rewrites `crypto` as a receiver to
// ---------------------------------------------------------------------------
//
// The engine's prelude has a `crypto` of its own (`crates/zun_prelude/builtin/
// crypto.zun`, the WinterCG `getRandomValues`/`randomUUID` pair), and the
// checker lowers `crypto.<member>` to it from *inside a function body* even
// when a user declaration shadows the name — exactly the shape
// `src/console/global.ts` and `src/perf_hooks/perf_hooks.ts` document for
// `console` and `performance`. So
//
//     const crypto = require('crypto');
//     function encrypt(v) { return crypto.createCipheriv(...); }
//
// reads `createCipheriv` off the prelude object. This is the second half of
// https://github.com/UrubuCode/zun/issues/85, filed for `console`, landing on
// a second prelude namespace; the standalone repro is in
// ../../test/crypto/README.md.
//
// `tools/bundle_node_test.sh` therefore rewrites `crypto` *as a receiver* to
// this second name, which the checker has no opinion about, leaving every
// other use of the word alone. It denotes the same object.
const __zunCrypto: any = __node_crypto;

// `globalThis.crypto.subtle` is this module's `SubtleCrypto`. The engine's
// prelude `crypto` object does not take a new `subtle` property, so the
// global is replaced by one that forwards the WinterCG pair to the prelude.
const __cPreludeCrypto: any = (globalThis as any).crypto;
(globalThis as any).crypto = {
  subtle: __cSubtle,
  getRandomValues(view: any): any {
    return __cPreludeCrypto.getRandomValues(view);
  },
  randomUUID(): any {
    return __cPreludeCrypto.randomUUID();
  },
};

// For `TLSSocket#getPeerX509Certificate` (see src/io/io.ts).
__libModules.X509Certificate = X509Certificate;
