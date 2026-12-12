# `crypto` against Node.js v25's test corpus: study and fix report

Branch `feat/crypto-next`. Oracle: `nodejs/node@v25.0.0`,
`test/parallel/test-crypto*` (115 files), run with
`tools/run_node_tests.sh --module crypto` on Windows, release `zun` engine
(`target/release/zun.exe`, unchanged by this branch) plus `zun_node.dll` and
`zun-node-run.exe` built from the measured commit.

## Numbers

| Measurement | Passing |
|---|---|
| Recorded in README before this branch | 85 / 115 (73.9%) |
| Branch base `edf81a0`, current engine, official runner | 86 / 115 (74.8%) |
| Snapshot of `9187f68`, official runner | 97 / 115 (84.3%) |
| `9187f68` + the `dhg.constructor` fix (`108ce13`, one row re-run by hand) | **98 / 115 (85.2%)** |

No test that passed at the base fails at the end. One regression appeared in
the `9187f68` run (`test-crypto-dh-group-setters.js`, caused by this branch's
constructor wrappers) and is fixed in `108ce13`.

## Measurement method

Each official measurement ran on a *snapshot* (`git archive <commit>`) in a
private scratch directory, with its own `cargo build --release` (the
`zun_abi` path dependency rewritten to the absolute engine path), so edits made
during the run could not mix two code states:

```sh
TMPDIR=<scratch>/tmp bash tools/run_node_tests.sh \
    --zun <zun>/target/release/zun.exe \
    --ext <snapshot>/target/release/zun_node.dll \
    --module crypto --timeout 60 --jobs 10
```

`--timeout 60` instead of the default 20 because the machine was shared with
four other agents; bundling one crypto test takes about 70 s of wall time here
(the bundler, not the engine: the run itself is ~2 s), so the per-test timeout
only bounds the `zun run`.

While iterating, single tests were run with a private copy of the runner's
two steps (bundle, then `zun run --ext`) over a once-downloaded corpus. Two
lessons for whoever does this next:

* the runner exports `ZUN_NODE_EXT=<dll>`; without it the bundler leaves out
  `src/io/native.ts`/`src/process/native.ts`, and `test-crypto-verify-failure`
  and `test-crypto-worker-thread` fail with "node:net needs the zun-node native
  extension" even though `--ext` is passed. An early ad-hoc baseline without
  it read 84, not 86.
* a test can be narrowed without stack line numbers by inserting
  `console.log("L<line>")` before each `assert.throws` and reading the last
  marker printed.

## What was fixed (library side)

`src/crypto/cipher.rs`:

- **Triple DES.** The ECB/CBC block modes take the block size from the key, so
  `des-ede`/`des-ede3` (ECB and CBC, every OpenSSL alias, `des3`) run over the
  `des` crate's block function. RFC 3217 **`des3-wrap`** is written out.
- **AES-CCM** (RFC 3610), in a single `update` as OpenSSL does (the message
  length is part of the first MAC block); tag lengths 4..16 even; an empty
  stream write is ignored; a tag failure surfaces from `final()`. Pinned by RFC
  3610 packet vector 1 in `cargo test`.

`src/crypto/kdf.rs` / `mod.rs` / `crypto.ts`:

- **`argon2` / `argon2Sync`** (Argon2d/i/id v0x13) over RustCrypto's `argon2`,
  with Node's argument checks in its order (`parameters.nonce.byteLength`,
  `parallelism`, `tagLength`, `memory >= 8 * parallelism`, `passes`).

`src/crypto/asym.rs`:

- OAEP with a **non-UTF-8 label** is encoded/decoded here (EME-OAEP + MGF1):
  the `rsa` 0.9 crate takes the label as a `String`, so a binary label was
  silently changed and decryption failed.
- An OAEP failure is `ERR_OSSL_RSA_OAEP_DECODING_ERROR`.
- An RSA-PSS key's `RSASSA-PSS-params` are enforced when signing: the salt
  length is a minimum (`pss saltlen too small`), the digest is fixed (`digest
  not allowed`), in OpenSSL's order.
- An even or too-small RSA public exponent is `pub exponent out of range`.
- `Invalid digest: x` vs `Invalid MGF1 digest: x` for RSA-PSS keygen.

`src/crypto/hash.rs`: OpenSSL's legacy `DSS1` alias for SHA-1.

`src/crypto/crypto.ts`:

- **Constructors callable without `new`.** `Hash`, `Hmac`, `Cipheriv`,
  `Decipheriv`, `Sign`, `Verify`, `ECDH`, `DiffieHellman` and
  `DiffieHellmanGroup` are now plain functions over `__C<Name>Class` sharing
  its prototype (`instanceof` holds, `new X()` answers the same object,
  `ECDH.convertKey` is copied). These names are also what the bundler binds a
  destructured `require('crypto')` to, which is what fixed
  `ECDH is not defined`. `crypto.Hash()`/`crypto.Hmac()` emit DEP0179/DEP0181.
  The wrappers deliberately declare no `this` parameter (engine bug, see
  zun#117 below).
- **Stream hooks call back synchronously**, as Node's `_transform`/`_flush`
  do; with a deferred callback, `cipher.end(data); cipher.read()` (and the
  same for `Hash`/`Hmac`) read only the `update()` output.
- `hash.copy()` without `outputLength` uses the XOF default; a second
  `hmac.digest()` answers an empty digest instead of throwing.
- `decipher.final()` runs the cipher before resolving the output encoding (a
  tag failure beats `Cannot change encoding`).
- `createCipheriv(name, key)` with no IV is `ERR_INVALID_ARG_TYPE` (`null` is
  still "no IV"); `cipher.update()` refuses an input within a block of
  INT_MAX before copying it (nodejs/node#45757).
- `ECDH.convertKey` of an undecodable point is `ERR_CRYPTO_OPERATION_FAILED
  Failed to convert Buffer to EC_POINT`; an unknown curve keeps its own error.
- `publicEncrypt` & co: a string buffer is decoded with the key's `encoding`;
  `oaepHash` is validated before the key is parsed.
- Key encodings (`generateKeyPair`, `export`): a non-object encoding, a bad
  `format`, a non-string `cipher`, a missing passphrase are
  `ERR_INVALID_ARG_VALUE ... is invalid`, checked before a key is generated;
  an unknown cipher is `ERR_CRYPTO_UNKNOWN_CIPHER`; a passphrase without a
  cipher is refused on export; JWK export refuses encryption; asymmetric
  `export()` needs an options object; a private DER key cannot be `spki`;
  `paramEncoding` is validated; parameterised key types require options;
  `ERR_MISSING_OPTION`/`ERR_INCOMPATIBLE_OPTION_PAIR` are TypeErrors; rsa-pss
  `saltLength >= 0`.
- `keyObject.toCryptoKey` knows `ML-DSA-44/65/87`.
- `internal/crypto/util` with `getOpenSSLSecLevel()` (answers 2, OpenSSL
  3.2+'s default).

Corpus plumbing (`tools/bundle_node_test.sh`, `test/crypto/NODE_FIXTURES.txt`):

- The canonical member rewrite (`crypto.Hash` -> `Hash`) no longer fires right
  after a quote, so `'crypto.Hash constructor is deprecated.'` in an
  `expectWarning` list survives bundling.
- `internal/crypto/util` is a module the bundler knows.
- `test/fixtures/aead-vectors.js` is downloaded, so
  `require(fixtures.path('aead-vectors.js'))` is spliced in.

`cargo test --release --lib crypto`: 42 passed (3 new: Triple-DES CBC round
trip, `des3-wrap` round trip + tamper, RFC 3610 CCM vector).

## Per-test table

Every file not listed passes both at the base and at the end (86 files).
"fixed" = failing at the base, passing at the end.

| Test | Base | End | Cause (end state) | Issue |
|---|---|---|---|---|
| `test-crypto-argon2.js` | fail | **pass** | argon2 implemented | |
| `test-crypto-cipheriv-decipheriv.js` | fail | **pass** | callable `Cipheriv`, 3DES, sync stream hooks, IV/size checks | |
| `test-crypto-classes.js` | fail | **pass** | 3DES | |
| `test-crypto-des3-wrap.js` | fail | **pass** | RFC 3217 wrap | |
| `test-crypto-dh-constructor.js` | fail | **pass** | callable DH/ECDH constructors | |
| `test-crypto-ecdh-convert-key.js` | fail | **pass** | destructured `ECDH` binding, convertKey error | |
| `test-crypto-hash.js` | fail | **pass** | callable `Hash`, DEP0179 text, `copy()` length, sync hooks | |
| `test-crypto-hmac.js` | fail | **pass** | callable `Hmac`, DEP0181, second `digest()` | |
| `test-crypto-key-objects-to-crypto-key.js` | fail | **pass** | ML-DSA in `toCryptoKey` | |
| `test-crypto-keygen.js` | fail | **pass** | encoding/option validation order and messages | |
| `test-crypto-rsa-dsa.js` | fail | **pass** | binary OAEP label, OAEP error code, `DSS1`, buffer encoding, oaepHash order | |
| `test-crypto-sec-level.js` | fail | **pass** | `internal/crypto/util` | |
| `test-crypto.js` | fail | fail | engine: `/re/.test(errorObject)` throws `invalid argument to built-in function` in the test's own validator | [zun#136](https://github.com/UrubuCode/zun/issues/136) (commented) |
| `test-crypto-update-encoding.js` | fail | fail | engine: `const zeros = Buffer.alloc; zeros(16)` — a built-in static read as a value is undefined | [zun#17](https://github.com/UrubuCode/zun/issues/17) |
| `test-crypto-lazy-transform-writable.js` | fail | fail | engine: derived class `this.readable = true` is `no field or setter` | [zun#77](https://github.com/UrubuCode/zun/issues/77) |
| `test-crypto-prime.js` | fail | fail | engine: `u32 % number` does not compile | [zun#135](https://github.com/UrubuCode/zun/issues/135) |
| `test-crypto-random.js` | fail | fail | engine: spread arguments in a method call | [zun#92](https://github.com/UrubuCode/zun/issues/92) |
| `test-crypto-scrypt.js` | fail | fail | engine: spread arguments; computed accessor key in an object literal | [zun#92](https://github.com/UrubuCode/zun/issues/92), [zun#207](https://github.com/UrubuCode/zun/issues/207) (new) |
| `test-crypto-sign-verify.js` | fail | fail | engine: a setter on `Object.prototype` is never called (the test throws through `library`/`opensslErrorStack` setters). Earlier blocker (callable `Sign`/`Verify`) fixed | [zun#206](https://github.com/UrubuCode/zun/issues/206) (new) |
| `test-crypto-fips.js` | fail | fail | environment: `internal/test/binding`, re-exec with FIPS configs; no FIPS provider in this build | — |
| `test-crypto-no-algorithm.js` | fail | fail | environment: `setFips(1)` on a non-FIPS build, then expects `--openssl-config` to abort a child | — |
| `test-crypto-dh-leak.js` | fail | fail | environment: `// Flags: --expose-gc` (`globalThis.gc`) | — |
| `test-crypto-authenticated.js` | fail | fail | library: AES-OCB not implemented (was: unresolved fixture require; CCM now done) | — |
| `test-crypto-authenticated-stream.js` | fail | fail | library, not narrowed: CCM now works for the direct case; the file times out (pipe/fs-stream cases never settle) | — |
| `test-crypto-key-objects.js` | fail | fail | library: needs an EC key on `Oakley-EC2N-3` (binary field) to exist so its JWK export can fail; generation throws `missing OID`. Earlier blockers (export/RSA-PSS validation) fixed | — |
| `test-crypto-pqc-key-objects-slh-dsa.js` | fail | fail | library: SLH-DSA not implemented | — |
| `test-crypto-pqc-keygen-slh-dsa.js` | fail | fail | library: SLH-DSA not implemented | — |
| `test-crypto-key-objects-messageport.js` | fail | fail | library: in the worker, the received key has no `export` (a `KeyObject` crossing to a Worker process arrives as plain data) | — |
| `test-crypto-async-sign-verify.js` | fail | fail | not narrowed: the last block's `sign('sha512', ..., 512-bit RSA key, cb)` gets `err === null`; the same block passes alone and fails as soon as any earlier `test(...)` call runs | — |
| `test-crypto-dh-group-setters.js` | pass | pass | regressed in `9187f68` (`dhg.constructor` was the internal class), fixed in `108ce13` | |

## Engine repros

**zun#117 (commented)** — a function declaring a TS `this` parameter, called
through an `any` value, loses its first argument:

```ts
class G { n: any; constructor(name: any) { this.n = name; } }
function GC(this: any, a: any): any { return new G(a); }
const mod: any = { G: GC };
const f: any = mod.G;
console.log(f('a').n, mod.G('b').n, (GC as any)('c').n); // undefined undefined c
```

**zun#206 (new)** — inherited accessor ignored on assignment:

```ts
Object.defineProperty(Object.prototype, "library", { configurable: true, set(v: any) { throw new Error("bye"); } });
const o: any = {};
o.library = 1; // Node throws "bye"; zun creates an own property
```

**zun#207 (new)** — `{ get [name]() { ... } }` is
`computed getter/setter keys in object literals are not supported yet`.

**zun#136 (commented)** — `/x/.test(new TypeError("x"))` throws
`invalid argument to built-in function`; `/42/.test(42 as any)` aborts the
process (`length: expected a string at isMatch`).

**zun#17** — `const zeros = Buffer.alloc; zeros(3)`: `undefined is not a
function` (a user class's static read as a value works).

## Ranked fix plan

1. **AES-OCB** (RFC 7253) in `cipher.rs`, then the CCM/OCB argument rules
   `test-crypto-authenticated.js` asserts (required `authTagLength`,
   `plaintextLength` checks in `setAAD`, message-too-long, `setAuthTag` once).
   One file, maybe two with `authenticated-stream`.
2. **Narrow `test-crypto-authenticated-stream.js`'s timeout** (CCM through
   `pipe` / `fs.createReadStream`): likely a `close` that never fires on the
   `Sink` or the decipher when the output arrives in one chunk.
3. **Narrow `test-crypto-async-sign-verify.js`**: bisect which earlier call
   changes the outcome of a later async `sign` with an oversized digest.
4. **SLH-DSA** (two files): RustCrypto `slh-dsa`, same shape as `pqc.rs`.
5. **KeyObject across a Worker** (`messageport`): serialise key material in
   the worker transport and rebuild a `KeyObject` on the other side.
6. **Binary-field EC keys** (`Oakley-EC2N-3/4`) as opaque generated keys whose
   exports fail as OpenSSL's do — or drop them from `getCurves()` if that is
   judged closer to a real OpenSSL 3 build without EC2M (it would also make
   `test-crypto-keygen-missing-oid.js` skip its loop).
7. Engine: zun#92 and #207 (`random`, `scrypt`), #135 (`prime`), #136
   (`test-crypto.js`), #17 (`update-encoding`), #77 (`lazy-transform-writable`),
   #206 (`sign-verify`).
8. Environment-bound, not planned: `fips`, `no-algorithm`, `dh-leak` (a no-op
   `globalThis.gc` shim would make `dh-leak` pass but would not test what it
   tests).

## Issues

- Commented: [zun#117](https://github.com/UrubuCode/zun/issues/117#issuecomment-7041198272),
  [zun#136](https://github.com/UrubuCode/zun/issues/136#issuecomment-7041210553).
- Filed: [zun#206](https://github.com/UrubuCode/zun/issues/206),
  [zun#207](https://github.com/UrubuCode/zun/issues/207).
- Matched existing: zun#17, zun#77, zun#92, zun#135.
- Nothing filed on UrubuCode/zun-node: every remaining library cause is
  implementable work listed in the fix plan, not a bug that cannot be fixed.
