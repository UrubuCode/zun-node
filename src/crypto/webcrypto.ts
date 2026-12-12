// `crypto.webcrypto` / `globalThis.crypto.subtle`, after
// `lib/internal/crypto/webcrypto.js`, `webidl.js` and the per-algorithm files
// beside them (MIT, Copyright Joyent, Inc. and other Node contributors).
//
// The order of the checks is Node's, because it is observable: arguments are
// converted first (Web IDL), then the algorithm is normalised for the operation
// (`__wcNormalize`), then the key's algorithm and usages are compared, and only
// then does anything cryptographic run. That last part is the Node-shaped API
// of ./crypto.ts: a `CryptoKey` wraps a `KeyObject`. Every result is computed
// synchronously and delivered as a settled promise.

// ---------------------------------------------------------------------------
// CryptoKey
// ---------------------------------------------------------------------------

class CryptoKey {
  __cKeyObject: any = undefined;
  __cAlg: any = undefined;
  __cExtractable: any = false;
  __cUsages: any = undefined;
  // What the program sees of `algorithm` and `usages`: copies, so that writing
  // to them changes nothing about the key.
  __cSeenAlg: any = undefined;
  __cSeenUsages: any = undefined;

  constructor(keyObject?: any, algorithm?: any, extractable?: any, usages?: any) {
    if (!__cIsKeyObject(keyObject)) throw new NodeTypeError("ERR_ILLEGAL_CONSTRUCTOR", "Illegal constructor");
    this.__cKeyObject = keyObject;
    this.__cAlg = algorithm;
    this.__cExtractable = extractable === true;
    this.__cUsages = usages;
  }

  get type(): any {
    return this.__cKeyObject.type;
  }

  get extractable(): any {
    return this.__cExtractable;
  }

  get algorithm(): any {
    if (this.__cSeenAlg === undefined) {
      const out: any = {};
      for (const key of Object.keys(this.__cAlg)) out[key] = this.__cAlg[key];
      if (out.hash !== undefined) out.hash = { name: out.hash.name };
      if (out.publicExponent !== undefined) out.publicExponent = new Uint8Array(out.publicExponent);
      this.__cSeenAlg = out;
    }
    return this.__cSeenAlg;
  }

  get usages(): any {
    if (this.__cSeenUsages === undefined) this.__cSeenUsages = this.__cUsages.slice();
    return this.__cSeenUsages;
  }

  get [Symbol.toStringTag](): any {
    return "CryptoKey";
  }

  __zunClone(): any {
    return new CryptoKey(this.__cKeyObject.__zunClone(), this.__cAlg, this.__cExtractable, this.__cUsages);
  }
}

function __cDomError(name: string, message: string): any {
  return new __web.DOMException(message, name);
}

function __wcCaused(error: any, cause: any): any {
  if (cause !== undefined) Object.defineProperty(error, "cause", { value: cause, configurable: true, writable: true });
  return error;
}

function __wcFailed(cause?: any): any {
  return __wcCaused(__cDomError("OperationError", "The operation failed for an operation-specific reason"), cause);
}

function __wcBadData(cause?: any): any {
  return __wcCaused(__cDomError("DataError", "Invalid keyData"), cause);
}

// Run `fn`, whose failures are the operation's own.
function __wcJob(fn: any): any {
  try {
    return __cInvoke(fn, []);
  } catch (error) {
    throw __wcFailed(error);
  }
}

function __wcParse(fn: any): any {
  try {
    return __cInvoke(fn, []);
  } catch (error) {
    throw __wcBadData(error);
  }
}

function __cToArrayBuffer(bytes: Buffer): ArrayBuffer {
  const out: ArrayBuffer = new ArrayBuffer(Number(bytes.length));
  new Uint8Array(out).set(bytes);
  return out;
}

// Any BufferSource as a Buffer.
function __cSourceBuffer(data: any, name: string): Buffer {
  if (__wcIsArrayBuffer(data)) {
    const bytes: Buffer = Buffer.from(data);
    return bytes;
  }
  if (__cIsByteView(data)) return __cAsBuffer(data);
  throw new ERR_INVALID_ARG_TYPE(name, ["ArrayBuffer", "Buffer", "TypedArray", "DataView"], data);
}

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

// ---------------------------------------------------------------------------
// Web IDL (`webidl.js`)
// ---------------------------------------------------------------------------
//
// `at` is where a value came from: `{ prefix, context }`, the two parts of the
// message before its complaint.

function __wcException(message: string, at: any, code?: string): any {
  const prefix: string = at !== undefined && at.prefix !== undefined ? String(at.prefix) + ": " : "";
  let context: string = "Value ";
  if (at !== undefined && at.context !== undefined) context = at.context === "" ? "" : String(at.context) + " ";
  const error: any = new TypeError(prefix + context + message);
  error.code = code === undefined ? "ERR_INVALID_ARG_TYPE" : code;
  return error;
}

function __wcIsObject(value: any): boolean {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function __wcInteger(value: any, bits: number, at: any): number {
  if (typeof value === "bigint") throw __wcException("is a BigInt and cannot be converted to a number.", at);
  if (typeof value === "symbol") throw __wcException("is a Symbol and cannot be converted to a number.", at);
  const x: number = Number(value);
  const upper: number = Math.pow(2, bits) - 1;
  if (!Number.isFinite(x)) throw __wcException("is not a finite number.", at);
  const whole: number = Math.trunc(x);
  if (whole < 0 || whole > upper) {
    throw __wcException("is outside the expected range of 0 to " + String(upper) + ".", at, "ERR_OUT_OF_RANGE");
  }
  return whole;
}

function __wcString(value: any, at: any): string {
  if (typeof value === "symbol") throw __wcException("is a Symbol and cannot be converted to a string.", at);
  return String(value);
}

// By tag rather than by class: a buffer may come from another `vm` context.
function __wcIsShared(value: any): boolean {
  return Object.prototype.toString.call(value) === "[object SharedArrayBuffer]";
}

function __wcIsArrayBuffer(value: any): boolean {
  return value instanceof ArrayBuffer || Object.prototype.toString.call(value) === "[object ArrayBuffer]";
}

function __wcBufferSource(value: any, at: any): any {
  if (ArrayBuffer.isView(value)) {
    if (__wcIsShared(value.buffer)) throw __wcException("is a view on a SharedArrayBuffer, which is not allowed.", at);
    return value;
  }
  if (!__wcIsArrayBuffer(value)) {
    throw __wcException("is not instance of ArrayBuffer, Buffer, TypedArray, or DataView.", at);
  }
  return value;
}

function __wcAlgorithmIdentifier(value: any, at: any): any {
  return __wcIsObject(value) ? value : __wcString(value, at);
}

function __wcCryptoKey(value: any, at: any): any {
  if (!(value instanceof CryptoKey)) throw __wcException("is not of type CryptoKey.", at);
  return value;
}

const __WC_FORMATS: string[] = ["raw", "raw-public", "raw-seed", "raw-secret", "raw-private", "pkcs8", "spki", "jwk"];
const __WC_USAGES: string[] = [
  "encrypt", "decrypt", "sign", "verify", "deriveKey", "deriveBits", "wrapKey", "unwrapKey", "encapsulateBits",
  "decapsulateBits", "encapsulateKey", "decapsulateKey",
];

function __wcEnum(value: any, name: string, allowed: string[], at: any): string {
  const text: string = String(value);
  if (allowed.indexOf(text) < 0) {
    throw __wcException("value '" + text + "' is not a valid enum value of type " + name + ".", at, "ERR_INVALID_ARG_VALUE");
  }
  return text;
}

function __wcUsages(value: any, at: any): string[] {
  if (!__wcIsObject(value) || value[Symbol.iterator] === undefined) {
    throw __wcException("can not be converted to sequence.", at);
  }
  const out: string[] = [];
  for (const item of value) {
    const index: string = String(at.context) + "[" + String(out.length) + "]";
    out.push(__wcEnum(item, "KeyUsage", __WC_USAGES, { prefix: at.prefix, context: index }));
  }
  return out;
}

const __WC_JWK_MEMBERS: string[] = [
  "alg", "crv", "d", "dp", "dq", "e", "ext", "k", "key_ops", "kty", "n", "p", "priv", "pub", "q", "qi", "use", "x", "y",
];

function __wcJsonWebKey(value: any, at: any): any {
  if (value !== undefined && value !== null && !__wcIsObject(value)) {
    throw __wcException("can not be converted to a dictionary", at);
  }
  const out: any = {};
  if (value === undefined || value === null) return out;
  for (const key of __WC_JWK_MEMBERS) {
    const member: any = value[key];
    if (member === undefined) continue;
    const where: any = { prefix: at.prefix, context: "'" + key + "' of 'JsonWebKey' (" + String(at.context) + ")" };
    if (key === "ext") {
      out.ext = !!member;
    } else if (key === "key_ops") {
      if (!__wcIsObject(member) || member[Symbol.iterator] === undefined) {
        throw __wcException("can not be converted to sequence.", where);
      }
      const ops: string[] = [];
      for (const op of member) ops.push(__wcString(op, where));
      out.key_ops = ops;
    } else {
      out[key] = __wcString(member, where);
    }
  }
  return out;
}

// The parameter dictionaries: member, type, whether it is required. Members are
// read in alphabetical order.
const __WC_DICTS: any = {
  Algorithm: [["name", "str", true]],
  RsaHashedKeyGenParams: [["hash", "alg", true], ["modulusLength", "u32", true], ["name", "str", true], ["publicExponent", "u8", true]],
  RsaHashedImportParams: [["hash", "alg", true], ["name", "str", true]],
  RsaPssParams: [["name", "str", true], ["saltLength", "u32", true]],
  RsaOaepParams: [["label", "buf", false], ["name", "str", true]],
  EcKeyImportParams: [["name", "str", true], ["namedCurve", "str", true]],
  EcKeyGenParams: [["name", "str", true], ["namedCurve", "str", true]],
  EcdsaParams: [["hash", "alg", true], ["name", "str", true]],
  EcdhKeyDeriveParams: [["name", "str", true], ["public", "key", true]],
  AesKeyGenParams: [["length", "u16", true], ["name", "str", true]],
  AesDerivedKeyParams: [["length", "u16", true], ["name", "str", true]],
  AesCbcParams: [["iv", "buf", true], ["name", "str", true]],
  AesCtrParams: [["counter", "buf", true], ["length", "u8int", true], ["name", "str", true]],
  AeadParams: [["additionalData", "buf", false], ["iv", "buf", true], ["name", "str", true], ["tagLength", "u8int", false]],
  HmacKeyGenParams: [["hash", "alg", true], ["length", "u32", false], ["name", "str", true]],
  HmacImportParams: [["hash", "alg", true], ["length", "u32", false], ["name", "str", true]],
  KmacKeyGenParams: [["length", "u32", false], ["name", "str", true]],
  KmacImportParams: [["length", "u32", false], ["name", "str", true]],
  KmacParams: [["customization", "buf", false], ["length", "u32", true], ["name", "str", true]],
  HkdfParams: [["hash", "alg", true], ["info", "buf", true], ["name", "str", true], ["salt", "buf", true]],
  Pbkdf2Params: [["hash", "alg", true], ["iterations", "u32", true], ["name", "str", true], ["salt", "buf", true]],
  ContextParams: [["context", "buf", false], ["name", "str", true]],
  CShakeParams: [["customization", "buf", false], ["functionName", "buf", false], ["length", "u32", true], ["name", "str", true]],
  Argon2Params: [
    ["associatedData", "buf", false], ["memory", "u32", true], ["name", "str", true], ["nonce", "buf", true],
    ["parallelism", "u32", true], ["passes", "u32", true], ["secretValue", "buf", false], ["version", "u8int", false],
  ],
};

const __WC_CURVES: string[] = ["P-256", "P-384", "P-521"];

// The check a member has beyond its type; `given` is the object it came from.
function __wcCheckMember(dict: string, key: string, value: any, given: any): void {
  if (key === "hash") {
    const name: any = typeof value === "string" ? value : value.name;
    if (typeof name === "string" && !name.toLowerCase().startsWith("sha")) {
      throw __cDomError("NotSupportedError", "Only SHA hashes are supported in " + dict);
    }
  } else if (key === "namedCurve") {
    if (__WC_CURVES.indexOf(value) < 0) throw __cDomError("NotSupportedError", "Unrecognized namedCurve");
  } else if (key === "length") {
    __wcCheckLength(dict, value);
  } else if (key === "iv") {
    __wcCheckIv(dict, value, given);
  } else if (key === "tagLength") {
    const cipher: string = String(given.name).toLowerCase();
    const allowed: number[] =
      cipher === "chacha20-poly1305" ? [128] : cipher === "aes-ocb" ? [64, 96, 128] : [32, 64, 96, 104, 112, 120, 128];
    const label: string = cipher === "chacha20-poly1305" ? "ChaCha20-Poly1305" : cipher.toUpperCase();
    if (allowed.indexOf(value) < 0) {
      throw __cDomError("OperationError", String(value) + " is not a valid " + label + " tag length");
    }
  } else if (key === "counter") {
    if (Number(value.byteLength) !== 16) throw __cDomError("OperationError", "algorithm.counter must contain exactly 16 bytes");
  } else if (key === "iterations") {
    if (value === 0) throw __cDomError("OperationError", "iterations cannot be zero");
  } else if (key === "public") {
    if (value.type !== "public") throw __cDomError("InvalidAccessError", "algorithm.public must be a public key");
    if (String(value.algorithm.name).toLowerCase() !== String(given.name).toLowerCase()) {
      throw __cDomError("InvalidAccessError", "key algorithm mismatch");
    }
  } else if (dict === "CShakeParams" && (key === "functionName" || key === "customization")) {
    if (Number(value.byteLength) > 0) {
      throw __cDomError("NotSupportedError", "Non zero-length CShakeParams." + key + " is not supported.");
    }
  } else if (key === "parallelism") {
    if (value === 0 || value > 16777215) throw __cDomError("OperationError", "parallelism must be > 0 and < 16777215");
  } else if (key === "memory") {
    if (value < 8 * Number(given.parallelism)) {
      throw __cDomError("OperationError", "memory must be at least 8 times the degree of parallelism");
    }
  } else if (key === "version") {
    if (value !== 0x13) throw __cDomError("OperationError", String(value) + " is not a valid Argon2 version");
  }
}

function __wcCheckLength(dict: string, value: number): void {
  if (dict === "AesKeyGenParams" || dict === "AesDerivedKeyParams") {
    if (value !== 128 && value !== 192 && value !== 256) {
      throw __cDomError("OperationError", "AES key length must be 128, 192, or 256 bits");
    }
  } else if (dict === "AesCtrParams") {
    if (value === 0 || value > 128) throw __cDomError("OperationError", "AES-CTR algorithm.length must be between 1 and 128");
  } else if (dict === "CShakeParams" || dict === "KmacParams") {
    if (value % 8 !== 0) throw __cDomError("NotSupportedError", "Unsupported " + dict + " length");
  } else {
    if (value === 0) {
      throw __cDomError(dict.endsWith("KeyGenParams") ? "OperationError" : "DataError", dict + ".length cannot be 0");
    }
    if (value % 8 !== 0) throw __cDomError("NotSupportedError", "Unsupported " + dict + ".length");
  }
}

function __wcCheckIv(dict: string, value: any, given: any): void {
  const size: number = Number(value.byteLength);
  if (dict === "AesCbcParams") {
    if (size !== 16) throw __cDomError("OperationError", "algorithm.iv must contain exactly 16 bytes");
    return;
  }
  const cipher: string = String(given.name).toLowerCase();
  if (cipher === "chacha20-poly1305" && size !== 12) {
    throw __cDomError("OperationError", "algorithm.iv must contain exactly 12 bytes");
  }
  if (cipher === "aes-ocb" && size > 15) {
    throw __cDomError("OperationError", "AES-OCB algorithm.iv must be no more than 15 bytes");
  }
}

function __wcDictionary(dict: string, value: any, at: any): any {
  if (value !== undefined && value !== null && !__wcIsObject(value)) {
    throw __wcException("can not be converted to a dictionary", at);
  }
  const out: any = {};
  for (const member of __WC_DICTS[dict]) {
    const key: string = member[0];
    const kind: string = member[1];
    const given: any = value === undefined || value === null ? undefined : value[key];
    if (given === undefined) {
      if (member[2] === true) {
        throw __wcException(
          "can not be converted to '" + dict + "' because '" + key + "' is required in '" + dict + "'.", at, "ERR_MISSING_OPTION",
        );
      }
      continue;
    }
    const where: any = { prefix: at.prefix, context: "'" + key + "' of '" + dict + "' (" + String(at.context) + ")" };
    let converted: any = undefined;
    if (kind === "str") {
      converted = __wcString(given, where);
    } else if (kind === "alg") {
      converted = __wcAlgorithmIdentifier(given, where);
    } else if (kind === "u32") {
      converted = __wcInteger(given, 32, where);
    } else if (kind === "u16") {
      converted = __wcInteger(given, 16, where);
    } else if (kind === "u8int") {
      converted = __wcInteger(given, 8, where);
    } else if (kind === "key") {
      converted = __wcCryptoKey(given, where);
    } else if (kind === "u8") {
      if (!(given instanceof Uint8Array)) throw __wcException("is not an Uint8Array object.", where);
      converted = __wcBufferSource(given, where);
    } else {
      converted = __wcBufferSource(given, where);
    }
    __wcCheckMember(dict, key, converted, value);
    out[key] = converted;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Algorithms (`normalizeAlgorithm`)
// ---------------------------------------------------------------------------

// What each algorithm can do, and the dictionary its parameters are read with;
// `null` for an operation that takes none.
const __WC_KEY_OPS: any = { generateKey: null, exportKey: null, importKey: null };

function __wcOps(extra: any): any {
  const out: any = {};
  for (const key of Object.keys(__WC_KEY_OPS)) out[key] = null;
  for (const key of Object.keys(extra)) out[key] = extra[key];
  return out;
}

function __wcAes(params: string): any {
  return __wcOps({ generateKey: "AesKeyGenParams", encrypt: params, decrypt: params, "get key length": "AesDerivedKeyParams" });
}

function __wcKdf(params: string): any {
  return { importKey: null, deriveBits: params, "get key length": null };
}

function __wcRsa(extra: any): any {
  const out: any = __wcOps(extra);
  out.generateKey = "RsaHashedKeyGenParams";
  out.importKey = "RsaHashedImportParams";
  return out;
}

function __wcKmacOps(): any {
  return {
    generateKey: "KmacKeyGenParams", exportKey: null, importKey: "KmacImportParams", sign: "KmacParams",
    verify: "KmacParams", "get key length": "KmacImportParams",
  };
}

const __WC_ALGORITHMS: any = {
  "AES-CBC": __wcAes("AesCbcParams"),
  "AES-CTR": __wcAes("AesCtrParams"),
  "AES-GCM": __wcAes("AeadParams"),
  "AES-OCB": __wcAes("AeadParams"),
  "AES-KW": __wcOps({
    generateKey: "AesKeyGenParams", "get key length": "AesDerivedKeyParams", wrapKey: null, unwrapKey: null,
  }),
  Argon2d: __wcKdf("Argon2Params"),
  Argon2i: __wcKdf("Argon2Params"),
  Argon2id: __wcKdf("Argon2Params"),
  "ChaCha20-Poly1305": __wcOps({ encrypt: "AeadParams", decrypt: "AeadParams", "get key length": null }),
  cSHAKE128: { digest: "CShakeParams" },
  cSHAKE256: { digest: "CShakeParams" },
  ECDH: { generateKey: "EcKeyGenParams", exportKey: null, importKey: "EcKeyImportParams", deriveBits: "EcdhKeyDeriveParams" },
  ECDSA: {
    generateKey: "EcKeyGenParams", exportKey: null, importKey: "EcKeyImportParams", sign: "EcdsaParams", verify: "EcdsaParams",
  },
  Ed25519: __wcOps({ sign: null, verify: null }),
  Ed448: __wcOps({ sign: "ContextParams", verify: "ContextParams" }),
  HKDF: __wcKdf("HkdfParams"),
  HMAC: {
    generateKey: "HmacKeyGenParams", exportKey: null, importKey: "HmacImportParams", sign: null, verify: null,
    "get key length": "HmacImportParams",
  },
  KMAC128: __wcKmacOps(),
  KMAC256: __wcKmacOps(),
  "ML-DSA-44": __wcOps({ sign: "ContextParams", verify: "ContextParams" }),
  "ML-DSA-65": __wcOps({ sign: "ContextParams", verify: "ContextParams" }),
  "ML-DSA-87": __wcOps({ sign: "ContextParams", verify: "ContextParams" }),
  "ML-KEM-512": __wcOps({ encapsulate: null, decapsulate: null }),
  "ML-KEM-768": __wcOps({ encapsulate: null, decapsulate: null }),
  "ML-KEM-1024": __wcOps({ encapsulate: null, decapsulate: null }),
  PBKDF2: __wcKdf("Pbkdf2Params"),
  "RSA-OAEP": __wcRsa({ encrypt: "RsaOaepParams", decrypt: "RsaOaepParams" }),
  "RSA-PSS": __wcRsa({ sign: "RsaPssParams", verify: "RsaPssParams" }),
  "RSASSA-PKCS1-v1_5": __wcRsa({ sign: null, verify: null }),
  "SHA-1": { digest: null },
  "SHA-256": { digest: null },
  "SHA-384": { digest: null },
  "SHA-512": { digest: null },
  "SHA3-256": { digest: null },
  "SHA3-384": { digest: null },
  "SHA3-512": { digest: null },
  X25519: __wcOps({ deriveBits: "EcdhKeyDeriveParams" }),
  X448: __wcOps({ deriveBits: "EcdhKeyDeriveParams" }),
};

function __wcUnknown(): any {
  return __cDomError("NotSupportedError", "Unrecognized algorithm name");
}

function __wcNormalize(algorithm: any, op: string): any {
  const given: any = typeof algorithm === "string" ? { name: algorithm } : algorithm;
  const at: any = { prefix: "Failed to normalize algorithm", context: "passed algorithm" };
  const upper: string = String(__wcDictionary("Algorithm", given, at).name).toUpperCase();
  for (const name of Object.keys(__WC_ALGORITHMS)) {
    if (name.toUpperCase() !== upper || !Object.hasOwn(__WC_ALGORITHMS[name], op)) continue;
    const dict: any = __WC_ALGORITHMS[name][op];
    if (dict === null) return { name: name };
    const out: any = __wcDictionary(dict, given, at);
    out.name = name;
    for (const key of Object.keys(out)) {
      // Buffers are copied, and a hash is an algorithm of its own.
      if (key === "hash") out.hash = __wcNormalize(out.hash, "digest");
      else if (__wcIsObject(out[key]) && !(out[key] instanceof CryptoKey)) out[key] = Buffer.from(__cSourceBuffer(out[key], key));
    }
    if (out.publicExponent !== undefined) out.publicExponent = new Uint8Array(out.publicExponent);
    return out;
  }
  throw __wcUnknown();
}

// `SHA-256` as the Node digest name `sha256`; the SHA-3 names keep their dash.
function __cNodeHash(webName: string): string {
  const lower: string = webName.toLowerCase();
  return lower.startsWith("sha3-") ? lower : lower.split("-").join("");
}

function __wcBlockBits(hash: string): number {
  if (hash === "SHA-1" || hash === "SHA-256") return 512;
  if (hash === "SHA-384" || hash === "SHA-512") return 1024;
  throw __cDomError("NotSupportedError", "Explicit algorithm length member is required");
}

// ---------------------------------------------------------------------------
// Key families
// ---------------------------------------------------------------------------

function __wcFamily(name: string): string {
  if (name.startsWith("RSA")) return "rsa";
  if (name === "ECDSA" || name === "ECDH") return "ec";
  if (name === "Ed25519" || name === "Ed448" || name === "X25519" || name === "X448") return "cfrg";
  if (name === "HMAC" || name.startsWith("KMAC")) return "mac";
  if (name.startsWith("AES-")) return "aes";
  if (name === "ChaCha20-Poly1305") return "chacha";
  if (name.startsWith("ML-DSA")) return "mldsa";
  if (name.startsWith("ML-KEM")) return "mlkem";
  return "kdf";
}

// The usages the public (or only) and the private half may have.
function __wcPublicUsages(name: string): string[] {
  if (name === "RSA-OAEP") return ["encrypt", "wrapKey"];
  if (name === "ECDH" || name === "X25519" || name === "X448") return [];
  if (name.startsWith("ML-KEM")) return ["encapsulateBits", "encapsulateKey"];
  return ["verify"];
}

function __wcPrivateUsages(name: string): string[] {
  if (name === "RSA-OAEP") return ["decrypt", "unwrapKey"];
  if (name === "ECDH" || name === "X25519" || name === "X448") return ["deriveKey", "deriveBits"];
  if (name.startsWith("ML-KEM")) return ["decapsulateBits", "decapsulateKey"];
  return ["sign"];
}

function __wcSecretUsages(name: string): string[] {
  const family: string = __wcFamily(name);
  if (family === "mac") return ["sign", "verify"];
  if (family === "kdf") return ["deriveKey", "deriveBits"];
  if (name === "AES-KW") return ["wrapKey", "unwrapKey"];
  return ["encrypt", "decrypt", "wrapKey", "unwrapKey"];
}

function __wcOnlyUsages(usages: string[], allowed: string[], what: string): void {
  for (const usage of usages) {
    if (allowed.indexOf(usage) < 0) throw __cDomError("SyntaxError", "Unsupported key usage for " + what + " key");
  }
}

function __wcPick(usages: string[], allowed: string[]): string[] {
  const out: string[] = [];
  for (const usage of allowed) if (usages.indexOf(usage) >= 0) out.push(usage);
  return out;
}

function __wcUnique(usages: string[]): string[] {
  const out: string[] = [];
  for (const usage of usages) if (out.indexOf(usage) < 0) out.push(usage);
  return out;
}

function __wcEmptyUsages(what: string): any {
  return __cDomError("SyntaxError", "Usages cannot be empty when " + what + ".");
}

// ---- raw key material ------------------------------------------------------
//
// The Node API reads DER, so a raw key is put into the SubjectPublicKeyInfo or
// PKCS#8 wrapper of its algorithm, and taken out of it again.

const __WC_OID: any = {
  "P-256": "301306072a8648ce3d020106082a8648ce3d030107",
  "P-384": "301006072a8648ce3d020106052b81040022",
  "P-521": "301006072a8648ce3d020106052b81040023",
  Ed25519: "300506032b6570",
  Ed448: "300506032b6571",
  X25519: "300506032b656e",
  X448: "300506032b656f",
  "ML-DSA-44": "300b0609608648016503040311",
  "ML-DSA-65": "300b0609608648016503040312",
  "ML-DSA-87": "300b0609608648016503040313",
  "ML-KEM-512": "300b0609608648016503040401",
  "ML-KEM-768": "300b0609608648016503040402",
  "ML-KEM-1024": "300b0609608648016503040403",
};

function __wcDer(tag: number, body: Buffer): Buffer {
  const size: number = Number(body.length);
  let head: number[] = [tag, size];
  if (size > 65535) head = [tag, 0x83, size >> 16, (size >> 8) & 255, size & 255];
  else if (size > 255) head = [tag, 0x82, size >> 8, size & 255];
  else if (size > 127) head = [tag, 0x81, size];
  return Buffer.concat([Buffer.from(head), body]);
}

function __wcPublicFromRaw(oid: string, raw: Buffer): any {
  const bits: Buffer = __wcDer(0x03, Buffer.concat([Buffer.from([0]), raw]));
  const der: Buffer = __wcDer(0x30, Buffer.concat([Buffer.from(__WC_OID[oid], "hex"), bits]));
  return __node_crypto.createPublicKey({ key: der, format: "der", type: "spki" });
}

// `inner` is what the PKCS#8 OCTET STRING holds: another OCTET STRING for the
// Edwards and Montgomery keys, a `[0]` seed for the lattice ones.
function __wcPrivateDer(oid: string, inner: Buffer): Buffer {
  const version: Buffer = Buffer.from([2, 1, 0]);
  return __wcDer(0x30, Buffer.concat([version, Buffer.from(__WC_OID[oid], "hex"), __wcDer(0x04, inner)]));
}

// One DER element at `at`: where its contents start and end.
function __wcElement(bytes: Buffer, at: number): number[] {
  const first: number = Number(bytes[at + 1]);
  if (first < 128) return [at + 2, at + 2 + first];
  let size: number = 0;
  for (let i = 0; i < first - 128; i++) size = size * 256 + Number(bytes[at + 2 + i]);
  const start: number = at + 2 + (first - 128);
  return [start, start + size];
}

// The key bits of a SubjectPublicKeyInfo.
function __wcRawPublic(keyObject: any): Buffer {
  const der: Buffer = keyObject.export({ format: "der", type: "spki" });
  const outer: number[] = __wcElement(der, 0);
  const algorithm: number[] = __wcElement(der, outer[0]);
  const bits: number[] = __wcElement(der, algorithm[1]);
  return der.subarray(bits[0] + 1, bits[1]);
}

// The seed of an ML-DSA or ML-KEM private key, whichever of the PKCS#8 forms it
// is kept in. One that has only the expanded key has no seed to give.
function __wcRawSeed(keyObject: any): Buffer {
  const der: any = keyObject.export({ format: "der", type: "pkcs8" });
  const outer: number[] = __wcElement(der, 0);
  const version: number[] = __wcElement(der, outer[0]);
  const algorithm: number[] = __wcElement(der, version[1]);
  const octets: number[] = __wcElement(der, algorithm[1]);
  let at: number = octets[0];
  if (Number(der[at]) === 0x30) at = __wcElement(der, at)[0];
  else if (Number(der[at]) !== 0x80) throw new NodeError("ERR_CRYPTO_OPERATION_FAILED", "Failed to get raw seed");
  const seed: number[] = __wcElement(der, at);
  return Buffer.from(der.subarray(seed[0], seed[1]));
}

const __WC_CFRG_SIZE: any = { Ed25519: 32, X25519: 32, Ed448: 57, X448: 56 };

function __wcCfrgRaw(name: string, raw: Buffer, isPublic: boolean): any {
  const size: number = Number(__WC_CFRG_SIZE[name]);
  if (Number(raw.length) !== size) {
    throw __cDomError("DataError", name + " raw keys must be exactly " + String(size) + "-bytes");
  }
  return __wcParse(function (): any {
    if (isPublic) return __wcPublicFromRaw(name, raw);
    return __node_crypto.createPrivateKey({ key: __wcPrivateDer(name, __wcDer(0x04, raw)), format: "der", type: "pkcs8" });
  });
}

function __wcLatticeRaw(name: string, raw: Buffer, isPublic: boolean): any {
  return __wcParse(function (): any {
    if (isPublic) return __wcPublicFromRaw(name, raw);
    const want: number = name.startsWith("ML-KEM") ? 64 : 32;
    if (Number(raw.length) !== want) throw new Error("seed size");
    return __node_crypto.createPrivateKey({ key: __wcPrivateDer(name, __wcDer(0x80, raw)), format: "der", type: "pkcs8" });
  });
}

// ---- JSON Web Keys ---------------------------------------------------------

const __WC_JWK_OPS: string[] = ["sign", "verify", "encrypt", "decrypt", "wrapKey", "unwrapKey", "deriveKey", "deriveBits"];

// The members every family checks the same way, after `kty`.
function __wcCheckJwk(jwk: any, use: string, extractable: boolean, usages: string[]): void {
  if (Number(usages.length) > 0 && jwk.use !== undefined && jwk.use !== use) {
    throw __cDomError("DataError", 'Invalid JWK "use" Parameter');
  }
  if (jwk.key_ops !== undefined) {
    const seen: string[] = [];
    for (const op of jwk.key_ops) {
      if (__WC_JWK_OPS.indexOf(op) < 0) continue;
      if (seen.indexOf(op) >= 0) throw __cDomError("DataError", "Duplicate key operation");
      seen.push(op);
    }
    for (const usage of usages) {
      if (jwk.key_ops.indexOf(usage) < 0) throw __cDomError("DataError", "Key operations and usage mismatch");
    }
  }
  if (jwk.ext === false && extractable) {
    throw __cDomError("DataError", 'JWK "ext" Parameter and extractable mismatch');
  }
}

function __wcJwkType(jwk: any, kty: string): void {
  if (jwk.kty === undefined || jwk.kty === "") throw __wcBadData();
  if (jwk.kty !== kty) throw __cDomError("DataError", 'Invalid JWK "kty" Parameter');
}

function __wcJwkAlgMismatch(): any {
  return __cDomError("DataError", 'JWK "alg" does not match the requested algorithm');
}

// The JOSE name of an algorithm with its hash or length, `undefined` for a
// combination JOSE has no name for.
function __wcJoseName(alg: any): any {
  const name: string = String(alg.name);
  const bits: string = alg.hash === undefined ? "" : String(alg.hash.name).slice(4);
  const sha2: boolean = alg.hash !== undefined && String(alg.hash.name).startsWith("SHA-");
  if (name === "RSASSA-PKCS1-v1_5") return sha2 ? "RS" + bits : undefined;
  if (name === "RSA-PSS") return sha2 ? "PS" + bits : undefined;
  if (name === "RSA-OAEP") return !sha2 ? undefined : bits === "1" ? "RSA-OAEP" : "RSA-OAEP-" + bits;
  if (name === "HMAC") return sha2 ? "HS" + bits : undefined;
  if (name.startsWith("KMAC")) return "K" + name.slice(4);
  if (name.startsWith("AES-")) return "A" + String(alg.length) + name.slice(4);
  if (name === "ChaCha20-Poly1305") return "C20P";
  if (name === "Ed25519" || name === "Ed448") return name;
  return undefined;
}

function __wcBase64Url(text: any): Buffer {
  return Buffer.from(String(text), "base64url");
}

// ---------------------------------------------------------------------------
// importKey
// ---------------------------------------------------------------------------

function __wcImport(format: string, data: any, alg: any, extractable: boolean, usages: string[]): any {
  const name: string = String(alg.name);
  const family: string = __wcFamily(name);
  let key: any = undefined;
  if (family === "mac" || family === "aes" || family === "chacha" || family === "kdf") {
    key = __wcImportSecret(format, data, alg, extractable, usages);
  } else {
    key = __wcImportAsymmetric(format, data, alg, extractable, usages);
  }
  if (key === undefined) {
    throw __cDomError("NotSupportedError", "Unable to import " + name + " using " + format + " format");
  }
  if (key.type !== "public" && Number(usages.length) === 0) throw __wcEmptyUsages("importing a " + key.type + " key");
  return key;
}

function __wcImportSecret(format: string, data: any, alg: any, extractable: boolean, usages: string[]): any {
  const name: string = String(alg.name);
  const family: string = __wcFamily(name);
  if (family === "kdf") {
    if (extractable) throw __cDomError("SyntaxError", name + " keys are not extractable");
    __wcOnlyUsages(usages, __wcSecretUsages(name), "a " + name);
  } else {
    __wcOnlyUsages(
      usages, __wcSecretUsages(name), family === "mac" ? name : family === "aes" ? "an AES" : "a " + name,
    );
  }
  let keyObject: any = undefined;
  if (format === "KeyObject") {
    keyObject = data;
  } else if (format === "raw-secret" || format === "raw") {
    // The plain `raw` is not for the algorithms added after it was split up.
    if (format === "raw" && (name === "AES-OCB" || name.startsWith("KMAC") || family === "chacha" || name.startsWith("Argon2"))) {
      return undefined;
    }
    keyObject = __node_crypto.createSecretKey(__cSourceBuffer(data, "keyData"));
  } else if (format === "jwk" && family !== "kdf") {
    __wcJwkType(data, "oct");
    __wcCheckJwk(data, family === "mac" ? "sig" : "enc", extractable, usages);
    if (data.k === undefined) throw __wcBadData();
    keyObject = __node_crypto.createSecretKey(__wcBase64Url(data.k));
  } else {
    return undefined;
  }
  const bits: number = Number(keyObject.symmetricKeySize) * 8;
  const out: any = { name: name };
  if (family === "aes" || family === "chacha") {
    if (bits !== 128 && bits !== 192 && bits !== 256) throw __cDomError("DataError", "Invalid key length");
    if (family === "chacha" && bits !== 256) throw __cDomError("DataError", "Invalid key length");
    if (family === "aes") out.length = bits;
  } else if (family === "mac") {
    if (name === "HMAC") out.hash = alg.hash;
  }
  if (format === "jwk" && data.alg !== undefined) {
    const expected: any = __wcJoseName({ name: name, hash: alg.hash, length: bits });
    if (expected !== undefined && data.alg !== expected) throw __wcJwkAlgMismatch();
  }
  if (family === "mac") {
    if (bits === 0) throw __cDomError("DataError", "Zero-length key is not supported");
    if (alg.length !== undefined && Number(alg.length) !== bits) throw __cDomError("DataError", "Invalid key length");
    out.length = bits;
  }
  return new CryptoKey(keyObject, out, family === "kdf" ? false : extractable, usages);
}

// The half of the key `usages` must suit.
function __wcSuits(name: string, isPublic: boolean, usages: string[]): void {
  const article: string = __wcFamily(name) === "rsa" ? "an " : "a ";
  __wcOnlyUsages(usages, isPublic ? __wcPublicUsages(name) : __wcPrivateUsages(name), article + name);
}

function __wcImportAsymmetric(format: string, data: any, alg: any, extractable: boolean, usages: string[]): any {
  const name: string = String(alg.name);
  const family: string = __wcFamily(name);
  const lattice: boolean = family === "mldsa" || family === "mlkem";
  let fmt: string = format;
  if (!lattice && (format === "raw-public" || format === "raw-secret")) fmt = "raw";
  let keyObject: any = undefined;
  if (fmt === "KeyObject") {
    __wcSuits(name, data.type === "public", usages);
    keyObject = data;
  } else if (fmt === "spki" || fmt === "pkcs8") {
    __wcSuits(name, fmt === "spki", usages);
    const input: any = { key: __cSourceBuffer(data, "keyData"), format: "der", type: fmt };
    keyObject = __wcParse(function (): any {
      return fmt === "spki" ? __node_crypto.createPublicKey(input) : __node_crypto.createPrivateKey(input);
    });
  } else if (fmt === "jwk" && family !== "mlkem") {
    keyObject = __wcImportJwk(data, alg, extractable, usages);
  } else if (fmt === "raw" && (family === "ec" || family === "cfrg")) {
    __wcSuits(name, true, usages);
    const raw: Buffer = __cSourceBuffer(data, "keyData");
    keyObject = family === "cfrg" ? __wcCfrgRaw(name, raw, true) : __wcParse(function (): any {
      return __wcPublicFromRaw(String(alg.namedCurve), raw);
    });
  } else if (lattice && (fmt === "raw-public" || fmt === "raw-seed")) {
    __wcSuits(name, fmt === "raw-public", usages);
    keyObject = __wcLatticeRaw(name, __cSourceBuffer(data, "keyData"), fmt === "raw-public");
  } else {
    return undefined;
  }

  const type: string = String(keyObject.asymmetricKeyType);
  const out: any = { name: name };
  if (family === "rsa") {
    if (type !== "rsa") throw __cDomError("DataError", "Invalid key type");
    const details: any = keyObject.asymmetricKeyDetails;
    out.modulusLength = Number(details.modulusLength);
    out.publicExponent = __wcExponentBytes(details.publicExponent);
    out.hash = alg.hash;
  } else if (family === "ec") {
    if (type !== "ec") throw __cDomError("DataError", "Invalid key type");
    const curves: any = { prime256v1: "P-256", secp384r1: "P-384", secp521r1: "P-521" };
    if (curves[String(keyObject.asymmetricKeyDetails.namedCurve)] !== alg.namedCurve) {
      throw __cDomError("DataError", "Named curve mismatch");
    }
    out.namedCurve = alg.namedCurve;
  } else if (type !== name.toLowerCase()) {
    throw __cDomError("DataError", "Invalid key type");
  }
  return new CryptoKey(keyObject, out, extractable, usages);
}

function __wcExponentBytes(exponent: any): Uint8Array {
  let hex: string = BigInt(exponent).toString(16);
  if (hex.length % 2 !== 0) hex = "0" + hex;
  return new Uint8Array(Buffer.from(hex, "hex"));
}

function __wcImportJwk(jwk: any, alg: any, extractable: boolean, usages: string[]): any {
  const name: string = String(alg.name);
  const family: string = __wcFamily(name);
  const secret: string = family === "mldsa" ? "priv" : "d";
  const isPublic: boolean = jwk[secret] === undefined;
  const kty: string = family === "rsa" ? "RSA" : family === "ec" ? "EC" : family === "cfrg" ? "OKP" : "AKP";
  __wcJwkType(jwk, kty);
  if (family === "mldsa" && jwk.alg !== name) {
    throw __cDomError("DataError", 'JWK "alg" Parameter and algorithm name mismatch');
  }
  if (family === "ec" && jwk.crv !== alg.namedCurve) {
    throw __cDomError("DataError", 'JWK "crv" does not match the requested algorithm');
  }
  if (family === "cfrg" && jwk.crv !== name) {
    throw __cDomError("DataError", 'JWK "crv" Parameter and algorithm name mismatch');
  }
  if (family === "rsa" || family === "ec") __wcSuits(name, isPublic, usages);
  const enc: boolean = name === "RSA-OAEP" || name === "ECDH" || name === "X25519" || name === "X448";
  __wcCheckJwk(jwk, enc ? "enc" : "sig", extractable, usages);
  if (jwk.alg !== undefined) {
    if (family === "rsa") {
      const expected: any = __wcJoseName(alg);
      if (expected !== undefined && jwk.alg !== expected) throw __wcJwkAlgMismatch();
    } else if (name === "ECDSA") {
      const curves: any = { ES256: "P-256", ES384: "P-384", ES512: "P-521" };
      if (curves[jwk.alg] !== alg.namedCurve) throw __wcJwkAlgMismatch();
    } else if (name === "Ed25519" || name === "Ed448") {
      if (jwk.alg !== name && jwk.alg !== "EdDSA") throw __wcJwkAlgMismatch();
    }
  }
  if (family === "cfrg" || family === "mldsa") {
    const open: any = family === "mldsa" ? jwk.pub : jwk.x;
    if (!isPublic && typeof open !== "string") throw __cDomError("DataError", "Invalid JWK");
    __wcSuits(name, isPublic, usages);
    return __wcParse(function (): any {
      const build: any = family === "mldsa" ? __wcLatticeRaw : __wcCfrgRaw;
      const half: any = build(name, __wcBase64Url(open), true);
      if (isPublic) return half;
      const whole: any = build(name, __wcBase64Url(jwk[secret]), false);
      if (!__node_crypto.createPublicKey(whole).equals(half)) throw new Error("the halves do not match");
      return whole;
    });
  }
  return __wcParse(function (): any {
    const input: any = { key: jwk, format: "jwk" };
    return isPublic ? __node_crypto.createPublicKey(input) : __node_crypto.createPrivateKey(input);
  });
}

// ---------------------------------------------------------------------------
// exportKey
// ---------------------------------------------------------------------------

function __wcExport(format: string, key: any): any {
  const name: string = String(key.__cAlg.name);
  if (!Object.hasOwn(__WC_ALGORITHMS[name], "exportKey")) {
    throw __cDomError("NotSupportedError", name + " key export is not supported");
  }
  if (!key.__cExtractable) throw __cDomError("InvalidAccessException", "key is not extractable");
  const family: string = __wcFamily(name);
  const type: string = String(key.type);
  const keyObject: any = key.__cKeyObject;
  const lattice: boolean = family === "mldsa" || family === "mlkem";
  if (format === "spki" && type === "public") {
    return __cToArrayBuffer(__wcJob(() => keyObject.export({ format: "der", type: "spki" })));
  }
  if (format === "pkcs8" && type === "private") {
    if (lattice) return __cToArrayBuffer(__wcJob(() => __wcPrivateDer(name, __wcDer(0x80, __wcRawSeed(keyObject)))));
    return __cToArrayBuffer(__wcJob(() => keyObject.export({ format: "der", type: "pkcs8" })));
  }
  if (format === "jwk" && family !== "mlkem") {
    const jwk: any = keyObject.export({ format: "jwk" });
    jwk.key_ops = key.__cUsages.slice();
    jwk.ext = true;
    const jose: any = __wcJoseName(key.__cAlg);
    if (jose !== undefined) jwk.alg = jose;
    return jwk;
  }
  if (type === "secret" && (format === "raw-secret" || format === "raw")) {
    const split: boolean = name === "AES-OCB" || name.startsWith("KMAC") || family === "chacha";
    if (format === "raw-secret" || !split) return __cToArrayBuffer(keyObject.export());
  }
  if (type === "public" && (format === "raw-public" || format === "raw") && family !== "rsa") {
    if (!lattice || format === "raw-public") return __cToArrayBuffer(__wcJob(() => __wcRawPublic(keyObject)));
  }
  if (type === "private" && format === "raw-seed" && lattice) {
    return __cToArrayBuffer(__wcJob(() => __wcRawSeed(keyObject)));
  }
  throw __cDomError("NotSupportedError", "Unable to export " + name + " " + type + " key using " + format + " format");
}

// ---------------------------------------------------------------------------
// generateKey
// ---------------------------------------------------------------------------

function __wcGenerate(alg: any, extractable: boolean, usages: string[]): any {
  const name: string = String(alg.name);
  const family: string = __wcFamily(name);
  const article: string = family === "chacha" ? "a " + name : name.startsWith("KMAC") ? name : "an " + name;
  const what: string = family === "rsa" ? "a RSA" : family === "aes" ? "an AES" : article;
  if (family === "mac" || family === "aes" || family === "chacha") {
    __wcOnlyUsages(usages, __wcSecretUsages(name), what);
    let bits: number = 256;
    if (alg.length !== undefined) bits = Number(alg.length);
    else if (name === "HMAC") bits = __wcBlockBits(String(alg.hash.name));
    else if (name === "KMAC128") bits = 128;
    const out: any = { name: name };
    if (family !== "chacha") out.length = bits;
    if (name === "HMAC") out.hash = alg.hash;
    if (Number(usages.length) === 0) throw __wcEmptyUsages("creating a key");
    const secret: any = __wcJob(() => __node_crypto.createSecretKey(__node_crypto.randomBytes(bits / 8)));
    return new CryptoKey(secret, out, extractable, __wcUnique(usages));
  }
  let exponent: number = 0;
  if (family === "rsa") {
    // It has to fit 32 bits; leading zeros do not count.
    for (const byte of alg.publicExponent) exponent = exponent * 256 + Number(byte);
    if (exponent > 4294967295) {
      throw __cDomError("OperationError", "The publicExponent must be equivalent to an unsigned 32-bit value");
    }
  }
  const open: string[] = __wcPublicUsages(name);
  const closed: string[] = __wcPrivateUsages(name);
  __wcOnlyUsages(usages, open.concat(closed), what);
  const pair: any = __wcJob(function (): any {
    if (family === "rsa") {
      return __node_crypto.generateKeyPairSync("rsa", { modulusLength: Number(alg.modulusLength), publicExponent: exponent });
    }
    if (family === "ec") return __node_crypto.generateKeyPairSync("ec", { namedCurve: String(alg.namedCurve) });
    return __node_crypto.generateKeyPairSync(name.toLowerCase());
  });
  const out: any = { name: name };
  if (family === "rsa") {
    out.modulusLength = alg.modulusLength;
    out.publicExponent = alg.publicExponent;
    out.hash = alg.hash;
  } else if (family === "ec") {
    out.namedCurve = alg.namedCurve;
  }
  const privateUsages: string[] = __wcPick(usages, closed);
  if (Number(privateUsages.length) === 0) throw __wcEmptyUsages("creating a key");
  return {
    publicKey: new CryptoKey(pair.publicKey, out, true, __wcPick(usages, open)),
    privateKey: new CryptoKey(pair.privateKey, out, extractable, privateUsages),
  };
}

// ---------------------------------------------------------------------------
// sign / verify
// ---------------------------------------------------------------------------

function __wcSignVerify(algorithm: any, key: any, data: any, signature: any): any {
  const usage: string = signature === undefined ? "sign" : "verify";
  const alg: any = __wcNormalize(algorithm, usage);
  if (key.__cUsages.indexOf(usage) < 0 || alg.name !== key.__cAlg.name) {
    throw __cDomError("InvalidAccessError", "Unable to use this key to " + usage);
  }
  const name: string = String(alg.name);
  const bytes: Buffer = __cSourceBuffer(data, "data");
  const given: any = signature === undefined ? undefined : __cSourceBuffer(signature, "signature");
  if (__wcFamily(name) === "mac") {
    const mac: Buffer = __wcJob(() => name === "HMAC" ? __wcHmac(key, bytes) : __wcKmac(alg, key, bytes));
    if (given === undefined) return __cToArrayBuffer(mac);
    return Number(mac.length) === Number(given.length) && __node_crypto.timingSafeEqual(mac, given);
  }
  const half: string = signature === undefined ? "private" : "public";
  if (key.type !== half) throw __cDomError("InvalidAccessError", "Key must be a " + half + " key");
  const options: any = { key: key.__cKeyObject };
  let hash: any = null;
  if (name === "ECDSA") {
    options.dsaEncoding = "ieee-p1363";
    hash = __cNodeHash(String(alg.hash.name));
    // A signature of another length is simply not valid.
    const sizes: any = { "P-256": 64, "P-384": 96, "P-521": 132 };
    if (given !== undefined && Number(given.length) !== Number(sizes[key.__cAlg.namedCurve])) return false;
  } else if (name.startsWith("RSA")) {
    const webHash: string = String(key.__cAlg.hash.name);
    hash = __cNodeHash(webHash);
    if (name === "RSA-PSS") {
      const digest: number = webHash === "SHA-1" ? 20 : Number(webHash.slice(-3)) / 8;
      const most: number = Math.ceil((Number(key.__cAlg.modulusLength) - 1) / 8) - digest - 2;
      if (Number(alg.saltLength) > most) {
        throw __wcFailed(new ERR_OUT_OF_RANGE("algorithm.saltLength", ">= 0 && <= " + String(most), alg.saltLength));
      }
      options.padding = 6;
      options.saltLength = alg.saltLength;
    }
  } else if (alg.context !== undefined) {
    if (Number(alg.context.length) > 255) {
      throw __wcFailed(new NodeRangeError("ERR_OUT_OF_RANGE", "context string must be at most 255 bytes"));
    }
    options.context = alg.context;
  }
  if (given === undefined) return __cToArrayBuffer(__wcJob(() => __node_crypto.sign(hash, bytes, options)));
  return __wcJob(() => __node_crypto.verify(hash, bytes, options, given));
}

function __wcHmac(key: any, bytes: Buffer): Buffer {
  return __node_crypto.createHmac(__cNodeHash(String(key.__cAlg.hash.name)), key.__cKeyObject).update(bytes).digest();
}

// KMAC128 / KMAC256 (NIST SP 800-185): `length` is the output length in bits,
// `customization` the optional `S` string.
function __wcKmac(alg: any, key: any, bytes: Buffer): Buffer {
  const custom: Buffer = alg.customization === undefined ? Buffer.alloc(0) : alg.customization;
  const raw: Buffer = key.__cKeyObject.export();
  return Buffer.from(
    __cPayload(__cNative.cryptoKmac(
      alg.name === "KMAC256", raw.toString("base64"), bytes.toString("base64"), Number(alg.length) / 8, custom.toString("base64"),
    )),
    "base64",
  );
}

// ---------------------------------------------------------------------------
// encrypt / decrypt, and the ciphers of wrapKey / unwrapKey
// ---------------------------------------------------------------------------

function __wcCipher(encrypt: boolean, alg: any, key: any, data: any, op: string): any {
  const name: string = String(alg.name);
  if (key.__cAlg.name !== name || key.__cUsages.indexOf(op) < 0) {
    throw __cDomError("InvalidAccessError", "The requested operation is not valid for the provided key");
  }
  const bytes: Buffer = __cSourceBuffer(data, "data");
  const keyObject: any = key.__cKeyObject;
  if (name === "RSA-OAEP") {
    const half: string = encrypt ? "public" : "private";
    if (key.type !== half) throw __cDomError("InvalidAccessError", "Key must be a " + half + " key");
    const options: any = { key: keyObject, padding: 4, oaepHash: __cNodeHash(String(key.__cAlg.hash.name)) };
    if (alg.label !== undefined) options.oaepLabel = alg.label;
    return __cToArrayBuffer(__wcJob(() => encrypt
      ? __node_crypto.publicEncrypt(options, bytes)
      : __node_crypto.privateDecrypt(options, bytes)));
  }
  if (name === "AES-KW") {
    if (Number(bytes.length) % 8 !== 0) throw __wcFailed();
    // RFC 3394 with the default IV.
    return __wcRunCipher(encrypt, "id-aes" + String(key.__cAlg.length) + "-wrap", keyObject, Buffer.alloc(8, 0xa6), bytes);
  }
  const prefix: string = "aes-" + String(key.__cAlg.length) + "-";
  if (name === "AES-CBC") return __wcRunCipher(encrypt, prefix + "cbc", keyObject, alg.iv, bytes);
  if (name === "AES-CTR") return __wcCounter(prefix + "ctr", keyObject, alg, bytes);
  const cipher: string = name === "AES-GCM" ? prefix + "gcm" : name === "AES-OCB" ? prefix + "ocb" : "chacha20-poly1305";
  return __wcAead(encrypt, cipher, keyObject, alg, bytes);
}

function __wcRunCipher(encrypt: boolean, cipher: string, keyObject: any, iv: any, bytes: Buffer): any {
  return __cToArrayBuffer(__wcJob(function (): any {
    const c: any = encrypt
      ? __node_crypto.createCipheriv(cipher, keyObject, iv)
      : __node_crypto.createDecipheriv(cipher, keyObject, iv);
    return Buffer.concat([c.update(bytes), c.final()]);
  }));
}

function __wcAead(encrypt: boolean, cipher: string, keyObject: any, alg: any, bytes: Buffer): any {
  const tagBytes: number = (alg.tagLength === undefined ? 128 : Number(alg.tagLength)) / 8;
  const options: any = { authTagLength: tagBytes };
  const body: number = Number(bytes.length) - tagBytes;
  if (!encrypt && body < 0) throw __cDomError("OperationError", "The provided data is too small.");
  return __cToArrayBuffer(__wcJob(function (): any {
    const c: any = encrypt
      ? __node_crypto.createCipheriv(cipher, keyObject, alg.iv, options)
      : __node_crypto.createDecipheriv(cipher, keyObject, alg.iv, options);
    if (alg.additionalData !== undefined) c.setAAD(alg.additionalData);
    if (encrypt) return Buffer.concat([c.update(bytes), c.final(), c.getAuthTag()]);
    c.setAuthTag(bytes.subarray(body));
    return Buffer.concat([c.update(bytes.subarray(0, body)), c.final()]);
  }));
}

// AES-CTR counts in the low `length` bits only; the rest of the block is a
// nonce that a carry must not reach. So where the count wraps, the message is
// cut and goes on from zero.
function __wcCounter(cipher: string, keyObject: any, alg: any, bytes: Buffer): any {
  const blocks: bigint = BigInt(Math.ceil(Number(bytes.length) / 16));
  const span: bigint = BigInt(1) << BigInt(Number(alg.length));
  if (blocks > span) throw __wcFailed();
  const start: bigint = BigInt("0x" + alg.counter.toString("hex"));
  const low: bigint = start % span;
  const room: bigint = span - low;
  if (blocks <= room) return __wcRunCipher(true, cipher, keyObject, alg.counter, bytes);
  const cut: number = Number(room) * 16;
  let wrapped: string = (start - low).toString(16);
  while (wrapped.length < 32) wrapped = "0" + wrapped;
  const head: any = __wcRunCipher(true, cipher, keyObject, alg.counter, bytes.subarray(0, cut));
  const tail: any = __wcRunCipher(true, cipher, keyObject, Buffer.from(wrapped, "hex"), bytes.subarray(cut));
  return __cToArrayBuffer(Buffer.concat([Buffer.from(head), Buffer.from(tail)]));
}

// ---------------------------------------------------------------------------
// deriveBits
// ---------------------------------------------------------------------------

// The lengths a key derivation function can produce; `null` is "all of it",
// which only a key agreement has.
function __wcCheckDerivedLength(name: string, length: any): void {
  if (length === null) throw __cDomError("OperationError", "length cannot be null");
  if (Number(length) % 8 !== 0) throw __cDomError("OperationError", "length must be a multiple of 8");
  if (name.startsWith("Argon2") && Number(length) < 32) throw __cDomError("OperationError", "length must be >= 32");
}

function __wcDerive(alg: any, baseKey: any, length: any): any {
  const name: string = String(alg.name);
  const base: any = baseKey.__cKeyObject;
  if (name === "ECDH" || name === "X25519" || name === "X448") return __wcAgree(alg.public, baseKey, length);
  __wcCheckDerivedLength(name, length);
  const size: number = Number(length) / 8;
  if (size === 0) return new ArrayBuffer(0);
  return __cToArrayBuffer(__wcJob(function (): any {
    if (name === "HKDF") {
      return __cSourceBuffer(__node_crypto.hkdfSync(__cNodeHash(String(alg.hash.name)), base, alg.salt, alg.info, size), "bits");
    }
    if (name === "PBKDF2") {
      return __node_crypto.pbkdf2Sync(base.export(), alg.salt, Number(alg.iterations), size, __cNodeHash(String(alg.hash.name)));
    }
    const parameters: any = {
      message: base.export(), nonce: alg.nonce, parallelism: alg.parallelism, tagLength: size, memory: alg.memory, passes: alg.passes,
    };
    if (alg.secretValue !== undefined) parameters.secret = alg.secretValue;
    if (alg.associatedData !== undefined) parameters.associatedData = alg.associatedData;
    return __node_crypto.argon2Sync(name.toLowerCase(), parameters);
  }));
}

function __wcAgree(peer: any, baseKey: any, length: any): any {
  if (baseKey.type !== "private") throw __cDomError("InvalidAccessError", "baseKey must be a private key");
  if (peer.__cAlg.name !== baseKey.__cAlg.name) {
    throw __cDomError("InvalidAccessError", "The public and private keys must be of the same type");
  }
  if (peer.__cAlg.namedCurve !== baseKey.__cAlg.namedCurve) throw __cDomError("InvalidAccessError", "Named curve mismatch");
  const bits: Buffer = __wcJob(() => __node_crypto.diffieHellman({
    privateKey: baseKey.__cKeyObject, publicKey: peer.__cKeyObject,
  }));
  if (length === null) return __cToArrayBuffer(bits);
  const size: number = Math.ceil(Number(length) / 8);
  if (Number(bits.length) < size) throw __cDomError("OperationError", "derived bit length is too small");
  const cut: Buffer = Buffer.from(bits.subarray(0, size));
  const rest: number = Number(length) % 8;
  if (rest !== 0) cut[size - 1] = Number(cut[size - 1]) & ((0xff << (8 - rest)) & 0xff);
  return __cToArrayBuffer(cut);
}

function __wcCheckBaseKey(alg: any, baseKey: any, usage: string): void {
  if (baseKey.__cUsages.indexOf(usage) < 0) {
    throw __cDomError("InvalidAccessError", "baseKey does not have " + usage + " usage");
  }
  if (baseKey.__cAlg.name !== alg.name) throw __cDomError("InvalidAccessError", "Key algorithm mismatch");
}

// `getKeyLength`: how many bits a derived key of this algorithm takes.
function __wcKeyLength(alg: any): any {
  const name: string = String(alg.name);
  const family: string = __wcFamily(name);
  if (family === "aes") return alg.length;
  if (family === "chacha") return 256;
  if (name === "HMAC") return alg.length === undefined ? __wcBlockBits(String(alg.hash.name)) : alg.length;
  if (name.startsWith("KMAC")) return alg.length !== undefined ? alg.length : name === "KMAC128" ? 128 : 256;
  return null;
}

// ---------------------------------------------------------------------------
// Key encapsulation
// ---------------------------------------------------------------------------

function __wcCheckKem(alg: any, key: any, usage: string, role: string): void {
  if (alg.name !== key.__cAlg.name) throw __cDomError("InvalidAccessError", "key algorithm mismatch");
  if (key.__cUsages.indexOf(usage) < 0) {
    throw __cDomError("InvalidAccessError", role + " does not have " + usage + " usage");
  }
}

function __wcEncapsulate(key: any): any {
  if (key.type !== "public") throw __cDomError("InvalidAccessError", "Key must be a public key");
  const made: any = __wcJob(() => __node_crypto.encapsulate(key.__cKeyObject));
  return { sharedKey: __cToArrayBuffer(made.sharedKey), ciphertext: __cToArrayBuffer(made.ciphertext) };
}

function __wcDecapsulate(key: any, ciphertext: any): any {
  if (key.type !== "private") throw __cDomError("InvalidAccessError", "Key must be a private key");
  return __cToArrayBuffer(__wcJob(() => __node_crypto.decapsulate(key.__cKeyObject, __cSourceBuffer(ciphertext, "ciphertext"))));
}

// ---------------------------------------------------------------------------
// SubtleCrypto
// ---------------------------------------------------------------------------

const __WC_ORDINALS: string[] = ["1st", "2nd", "3rd", "4th", "5th", "6th", "7th"];

// Convert the arguments of `method` by kind, after counting them.
function __wcArguments(method: string, args: any[], required: number, kinds: string[]): any[] {
  const prefix: string = "Failed to execute '" + method + "' on 'SubtleCrypto'";
  const count: number = Number(args.length);
  if (count < required) {
    throw __wcException(
      String(required) + " argument" + (required === 1 ? "" : "s") + " required, but only " + String(count) + " present.",
      { prefix: prefix, context: "" },
      "ERR_MISSING_ARGS",
    );
  }
  const out: any[] = [];
  for (let i = 0; i < Number(kinds.length); i++) {
    const at: any = { prefix: prefix, context: __WC_ORDINALS[i] + " argument" };
    const value: any = args[i];
    const kind: string = kinds[i];
    if (kind === "alg") out.push(__wcAlgorithmIdentifier(value, at));
    else if (kind === "key") out.push(__wcCryptoKey(value, at));
    else if (kind === "bool") out.push(!!value);
    else if (kind === "usages") out.push(__wcUsages(value, at));
    else if (kind === "buf") out.push(__wcBufferSource(value, at));
    else if (kind === "format") out.push(__wcEnum(value, "KeyFormat", __WC_FORMATS, at));
    else if (kind === "str") out.push(__wcString(value, at));
    // What `importKey` takes depends on the format before it.
    else if (kind === "keyData") out.push(out[0] === "jwk" ? __wcJsonWebKey(value, at) : __wcBufferSource(value, at));
    else if (kind === "length") out.push(value === undefined || value === null ? null : __wcInteger(value, 32, at));
    else out.push(value);
  }
  return out;
}

// `normalizeAlgorithm(alg, op)`, or the cipher operation it stands for.
function __wcNormalizeWrap(algorithm: any, op: string, fallback: string): any {
  try {
    return __wcNormalize(algorithm, op);
  } catch (error) {
    return __wcNormalize(algorithm, fallback);
  }
}

// `subtle` is the only instance: its methods run on nothing else.
function __wcCheckThis(self: any): void {
  if (self !== __cSubtle) throw new NodeTypeError("ERR_INVALID_THIS", 'Value of "this" must be of type SubtleCrypto');
}

class SubtleCrypto {
  constructor(token?: any) {
    if (token !== __WC_ORDINALS) throw new NodeTypeError("ERR_ILLEGAL_CONSTRUCTOR", "Illegal constructor");
  }

  get [Symbol.toStringTag](): any {
    return "SubtleCrypto";
  }

  digest(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("digest", args, 2, ["alg", "buf"]);
      const alg: any = __wcNormalize(a[0], "digest");
      const shake: boolean = alg.length !== undefined;
      // With neither a function name nor a customization cSHAKE is SHAKE.
      const hash: string = shake ? String(alg.name).slice(1).toLowerCase() : __cNodeHash(String(alg.name));
      const data: string = __cSourceBuffer(a[1], "data").toString("base64");
      const size: number = shake ? Number(alg.length) / 8 : -1;
      return __cToArrayBuffer(Buffer.from(__cPayload(__cNative.cryptoHashOne(hash, data, size)), "base64"));
    });
  }

  generateKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("generateKey", args, 3, ["alg", "bool", "usages"]);
      return __wcGenerate(__wcNormalize(a[0], "generateKey"), a[1], a[2]);
    });
  }

  importKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("importKey", args, 4, ["format", "keyData", "alg", "bool", "usages"]);
      return __wcImport(a[0], a[1], __wcNormalize(a[2], "importKey"), a[3], a[4]);
    });
  }

  exportKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("exportKey", args, 2, ["format", "key"]);
      return __wcExport(a[0], a[1]);
    });
  }

  sign(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("sign", args, 3, ["alg", "key", "buf"]);
      return __wcSignVerify(a[0], a[1], a[2], undefined);
    });
  }

  verify(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("verify", args, 4, ["alg", "key", "buf", "buf"]);
      return __wcSignVerify(a[0], a[1], a[3], a[2]);
    });
  }

  encrypt(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("encrypt", args, 3, ["alg", "key", "buf"]);
      return __wcCipher(true, __wcNormalize(a[0], "encrypt"), a[1], a[2], "encrypt");
    });
  }

  decrypt(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("decrypt", args, 3, ["alg", "key", "buf"]);
      return __wcCipher(false, __wcNormalize(a[0], "decrypt"), a[1], a[2], "decrypt");
    });
  }

  deriveBits(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("deriveBits", args, 2, ["alg", "key", "length"]);
      const alg: any = __wcNormalize(a[0], "deriveBits");
      __wcCheckBaseKey(alg, a[1], "deriveBits");
      return __wcDerive(alg, a[1], a[2]);
    });
  }

  deriveKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("deriveKey", args, 5, ["alg", "key", "alg", "bool", "usages"]);
      const alg: any = __wcNormalize(a[0], "deriveBits");
      const target: any = __wcNormalize(a[2], "importKey");
      __wcCheckBaseKey(alg, a[1], "deriveKey");
      const bits: any = __wcDerive(alg, a[1], __wcKeyLength(__wcNormalize(a[2], "get key length")));
      return __wcImport("raw-secret", bits, target, a[3], a[4]);
    });
  }

  wrapKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("wrapKey", args, 4, ["format", "key", "key", "alg"]);
      const alg: any = __wcNormalizeWrap(a[3], "wrapKey", "encrypt");
      let data: any = __wcExport(a[0], a[1]);
      if (a[0] === "jwk") {
        let text: string = JSON.stringify(data);
        // AES-KW takes whole blocks; JSON does not mind the spaces.
        while (alg.name === "AES-KW" && text.length % 8 !== 0) text = text + " ";
        data = Buffer.from(text, "utf8");
      }
      return __wcCipher(true, alg, a[2], data, "wrapKey");
    });
  }

  unwrapKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("unwrapKey", args, 7, ["format", "buf", "key", "alg", "alg", "bool", "usages"]);
      const alg: any = __wcNormalizeWrap(a[3], "unwrapKey", "decrypt");
      const target: any = __wcNormalize(a[4], "importKey");
      let data: any = __wcCipher(false, alg, a[2], a[1], "unwrapKey");
      if (a[0] === "jwk") {
        try {
          data = JSON.parse(Buffer.from(data).toString("utf8"));
        } catch (error) {
          throw __cDomError("DataError", "Invalid wrapped JWK key");
        }
      }
      return __wcImport(a[0], data, target, a[5], a[6]);
    });
  }

  getPublicKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("getPublicKey", args, 2, ["key", "usages"]);
      const key: any = a[0];
      if (key.type !== "private") {
        throw __cDomError(key.type === "secret" ? "NotSupportedError" : "InvalidAccessError", "key must be a private key");
      }
      return __wcImport("KeyObject", __node_crypto.createPublicKey(key.__cKeyObject), key.__cAlg, true, a[1]);
    });
  }

  encapsulateBits(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("encapsulateBits", args, 2, ["alg", "key"]);
      __wcCheckKem(__wcNormalize(a[0], "encapsulate"), a[1], "encapsulateBits", "encapsulationKey");
      return __wcEncapsulate(a[1]);
    });
  }

  encapsulateKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("encapsulateKey", args, 5, ["alg", "key", "alg", "bool", "usages"]);
      const alg: any = __wcNormalize(a[0], "encapsulate");
      const target: any = __wcNormalize(a[2], "importKey");
      __wcCheckKem(alg, a[1], "encapsulateKey", "encapsulationKey");
      const made: any = __wcEncapsulate(a[1]);
      return { ciphertext: made.ciphertext, sharedKey: __wcImport("raw-secret", made.sharedKey, target, a[3], a[4]) };
    });
  }

  decapsulateBits(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("decapsulateBits", args, 3, ["alg", "key", "buf"]);
      __wcCheckKem(__wcNormalize(a[0], "decapsulate"), a[1], "decapsulateBits", "decapsulationKey");
      return __wcDecapsulate(a[1], a[2]);
    });
  }

  decapsulateKey(...args: any[]): any {
    const self: any = this;
    return __cWebPromise(function (): any {
      __wcCheckThis(self);
      const a: any[] = __wcArguments("decapsulateKey", args, 6, ["alg", "key", "buf", "alg", "bool", "usages"]);
      const alg: any = __wcNormalize(a[0], "decapsulate");
      const target: any = __wcNormalize(a[3], "importKey");
      __wcCheckKem(alg, a[1], "decapsulateKey", "decapsulationKey");
      return __wcImport("raw-secret", __wcDecapsulate(a[1], a[2]), target, a[4], a[5]);
    });
  }

  // `SubtleCrypto.supports(operation, algorithm[, lengthOrAdditionalAlgorithm])`
  static supports(...args: any[]): boolean {
    const a: any[] = __wcArguments("supports", args, 2, ["str", "alg"]);
    return __wcSupports(a[0], a[1], args[2] === undefined ? null : args[2]);
  }
}

function __wcSupports(operation: string, algorithm: any, extra: any): boolean {
  const at: any = { prefix: "Failed to execute 'supports' on 'SubtleCrypto'", context: "3rd argument" };
  let op: string = operation;
  let length: any = null;
  if (op === "deriveKey") {
    if (!__wcCan("importKey", extra)) return false;
    try {
      length = __wcKeyLength(__wcNormalize(extra, "get key length"));
    } catch (error) {
      return false;
    }
    op = "deriveBits";
  } else if (op === "wrapKey") {
    if (!__wcCan("exportKey", extra)) return false;
  } else if (op === "unwrapKey") {
    if (!__wcCan("importKey", extra)) return false;
  } else if (op === "deriveBits") {
    if (extra !== null) length = __wcInteger(extra, 32, at);
  } else if (op === "getPublicKey") {
    if (!__wcCan("exportKey", algorithm)) return false;
    const family: string = __wcFamily(String(__wcNormalize(algorithm, "exportKey").name));
    return family !== "aes" && family !== "mac" && family !== "chacha";
  } else if (op === "encapsulateKey" || op === "decapsulateKey") {
    if (!__wcCan("importKey", extra)) return false;
    const shared: any = __wcNormalize(extra, "importKey");
    const family: string = __wcFamily(String(shared.name));
    if (family === "mac" && shared.length !== undefined && shared.length !== 256) return false;
    if (family !== "aes" && family !== "mac" && family !== "chacha" && family !== "kdf") return false;
    op = op.slice(0, 11);
  } else if (op === "encapsulateBits" || op === "decapsulateBits") {
    op = op.slice(0, 11);
  } else if (["decrypt", "digest", "encrypt", "exportKey", "generateKey", "importKey", "sign", "verify"].indexOf(op) < 0) {
    return false;
  }
  if (!__wcCan(op, algorithm)) {
    if (op === "wrapKey") return __wcCan("encrypt", algorithm);
    if (op === "unwrapKey") return __wcCan("decrypt", algorithm);
    return false;
  }
  const alg: any = __wcNormalize(algorithm, op);
  if (op === "deriveBits" && __wcFamily(String(alg.name)) === "kdf") {
    try {
      __wcCheckDerivedLength(String(alg.name), length);
    } catch (error) {
      return false;
    }
  }
  if (op === "generateKey" && alg.name === "HMAC" && alg.length === undefined) return !String(alg.hash.name).startsWith("SHA3-");
  return true;
}

function __wcCan(op: string, algorithm: any): boolean {
  try {
    __wcNormalize(algorithm, op);
    return true;
  } catch (error) {
    return false;
  }
}

const __cSubtle: any = new SubtleCrypto(__WC_ORDINALS);

// The class behind `globalThis.crypto`, which likewise has one instance.
class Crypto {
  constructor(token?: any) {
    if (token !== __WC_ORDINALS) throw new NodeTypeError("ERR_ILLEGAL_CONSTRUCTOR", "Illegal constructor");
  }

  get subtle(): any {
    __wcCheckCrypto(this);
    return __cSubtle;
  }

  getRandomValues(array?: any): any {
    __wcCheckCrypto(this);
    return __cRandomFill(array, undefined, undefined);
  }

  randomUUID(options?: any): string {
    __wcCheckCrypto(this);
    return __cRandomUUID(options);
  }

  get [Symbol.toStringTag](): any {
    return "Crypto";
  }
}

const __cWebcrypto: any = new Crypto(__WC_ORDINALS);

function __wcCheckCrypto(self: any): void {
  if (self !== __cWebcrypto) throw new NodeTypeError("ERR_INVALID_THIS", 'Value of "this" must be of type Crypto');
}
