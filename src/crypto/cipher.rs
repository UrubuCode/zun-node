//! The symmetric ciphers behind `crypto.createCipheriv` /
//! `crypto.createDecipheriv`: AES in ECB, CBC, CTR and GCM, plus ChaCha20 and
//! the ChaCha20-Poly1305 AEAD.
//!
//! # Why the modes are here and not taken from crates
//!
//! `aes` gives the AES block function; the modes are written out over it. The
//! reason is the handle table: `cbc::Encryptor<Aes128>` is a distinct *type*
//! per key size and per direction, so a table holding "a cipher" would need a
//! variant for each of the dozen combinations, and the mode logic itself is
//! short and fully pinned by Node's own vectors. The two parts that are *not*
//! short — the carry-less multiplication of GHASH and Poly1305 — come from
//! the `ghash` and `poly1305` crates.
//!
//! # Streaming
//!
//! Every mode here is incremental, including the AEADs, because Node's
//! `Cipheriv` is a `Transform` stream and `update()` must answer the bytes
//! that are ready. GCM is CTR plus GHASH and ChaCha20-Poly1305 is ChaCha20
//! plus Poly1305, so both decompose into a stream cipher (which never blocks)
//! and a universal hash (which only needs 16-byte blocks). The block modes
//! keep a partial block in [`Cipher::pending`], exactly as OpenSSL's
//! `EVP_EncryptUpdate` does.
//!
//! Decryption of an AEAD answers plaintext from `update()` *before* the tag is
//! checked, which is Node's documented behaviour too: the tag is verified in
//! `final()`, and until then the output is unauthenticated.
//!
//! # What is not here
//!
//! OCB, XTS and the legacy block ciphers (single DES, Camellia, ARIA,
//! SM4). Triple DES (`des-ede`/`des-ede3`, ECB and CBC, and the RFC 3217
//! `des3-wrap`) is here, over the `des` crate's block function. `ciphers.rs` still *lists* them, because
//! `getCiphers()`/`getCipherInfo()` describe algorithms rather than
//! capability; `prepare` answers `Unsupported` for them and the TS layer
//! raises `ERR_CRYPTO_UNSUPPORTED_OPERATION`.

use aes::cipher::{BlockDecrypt, BlockEncrypt, KeyInit, KeyIvInit, StreamCipher, StreamCipherSeek};
use ghash::universal_hash::UniversalHash;
use subtle::ConstantTimeEq;

use super::ciphers::{self, Spec};
use super::ocb::Ocb;

/// Why a cipher could not be constructed.
#[derive(Debug)]
pub(crate) enum InitError {
    /// The name is not in the catalogue at all.
    UnknownCipher,
    /// The name is known but this extension has no implementation of it.
    Unsupported,
    InvalidKeyLength,
    InvalidIv,
    /// `options.authTagLength` is not one this AEAD accepts.
    InvalidAuthTagLength,
}

/// The block function, boxed once per handle so that every mode below is one
/// type: AES (16-byte blocks) or two-/three-key Triple DES (8-byte blocks,
/// OpenSSL's `des-ede` and `des-ede3`).
enum BlockKey {
    Aes128(aes::Aes128),
    Aes192(aes::Aes192),
    Aes256(aes::Aes256),
    TdesEde2(des::TdesEde2),
    TdesEde3(des::TdesEde3),
}

impl BlockKey {
    /// The block cipher in each direction, as a function of one block.
    fn sealer(&self) -> impl Fn([u8; 16]) -> [u8; 16] + '_ {
        |mut block| {
            self.encrypt(&mut block);
            block
        }
    }

    fn opener(&self) -> impl Fn([u8; 16]) -> [u8; 16] + '_ {
        |mut block| {
            self.decrypt(&mut block);
            block
        }
    }

    fn new(key: &[u8]) -> Option<BlockKey> {
        Some(match key.len() {
            16 => BlockKey::Aes128(aes::Aes128::new_from_slice(key).ok()?),
            24 => BlockKey::Aes192(aes::Aes192::new_from_slice(key).ok()?),
            32 => BlockKey::Aes256(aes::Aes256::new_from_slice(key).ok()?),
            _ => return None,
        })
    }

    /// Triple DES with a 16-byte (EDE2) or 24-byte (EDE3) key.
    fn new_tdes(key: &[u8]) -> Option<BlockKey> {
        Some(match key.len() {
            16 => BlockKey::TdesEde2(des::TdesEde2::new_from_slice(key).ok()?),
            24 => BlockKey::TdesEde3(des::TdesEde3::new_from_slice(key).ok()?),
            _ => return None,
        })
    }

    /// The block length in bytes.
    fn block_size(&self) -> usize {
        match self {
            BlockKey::TdesEde2(_) | BlockKey::TdesEde3(_) => 8,
            _ => 16,
        }
    }

    fn encrypt(&self, block: &mut [u8; 16]) {
        self.encrypt_slice(&mut block[..]);
    }

    fn decrypt(&self, block: &mut [u8; 16]) {
        self.decrypt_slice(&mut block[..]);
    }

    /// Encrypt one block of [`BlockKey::block_size`] bytes.
    fn encrypt_slice(&self, block: &mut [u8]) {
        use aes::cipher::generic_array::GenericArray;
        match self {
            BlockKey::Aes128(key) => key.encrypt_block(GenericArray::from_mut_slice(block)),
            BlockKey::Aes192(key) => key.encrypt_block(GenericArray::from_mut_slice(block)),
            BlockKey::Aes256(key) => key.encrypt_block(GenericArray::from_mut_slice(block)),
            BlockKey::TdesEde2(key) => key.encrypt_block(GenericArray::from_mut_slice(&mut block[..8])),
            BlockKey::TdesEde3(key) => key.encrypt_block(GenericArray::from_mut_slice(&mut block[..8])),
        }
    }

    /// Decrypt one block of [`BlockKey::block_size`] bytes.
    fn decrypt_slice(&self, block: &mut [u8]) {
        use aes::cipher::generic_array::GenericArray;
        match self {
            BlockKey::Aes128(key) => key.decrypt_block(GenericArray::from_mut_slice(block)),
            BlockKey::Aes192(key) => key.decrypt_block(GenericArray::from_mut_slice(block)),
            BlockKey::Aes256(key) => key.decrypt_block(GenericArray::from_mut_slice(block)),
            BlockKey::TdesEde2(key) => key.decrypt_block(GenericArray::from_mut_slice(&mut block[..8])),
            BlockKey::TdesEde3(key) => key.decrypt_block(GenericArray::from_mut_slice(&mut block[..8])),
        }
    }
}

/// A 128-bit counter-mode keystream over [`BlockKey`].
///
/// `wide` selects which part of the counter increments: AES-CTR counts the
/// whole 128-bit block (OpenSSL's `aes_ctr`), while GCM's `inc32` counts only
/// the last four bytes and leaves the 96-bit prefix alone (NIST SP 800-38D
/// §6.2).
struct Counter {
    block: [u8; 16],
    keystream: [u8; 16],
    used: usize,
    wide: bool,
}

impl Counter {
    fn new(block: [u8; 16], wide: bool) -> Counter {
        Counter {
            block,
            keystream: [0u8; 16],
            used: 16,
            wide,
        }
    }

    fn step(&mut self) {
        let from = if self.wide { 0 } else { 12 };
        for index in (from..16).rev() {
            self.block[index] = self.block[index].wrapping_add(1);
            if self.block[index] != 0 {
                break;
            }
        }
    }

    /// XOR `data` in place with the next `data.len()` keystream bytes.
    fn apply(&mut self, key: &BlockKey, data: &mut [u8]) {
        for byte in data.iter_mut() {
            if self.used == 16 {
                self.keystream = self.block;
                key.encrypt(&mut self.keystream);
                self.step();
                self.used = 0;
            }
            *byte ^= self.keystream[self.used];
            self.used += 1;
        }
    }
}

/// A universal hash fed in 16-byte blocks, buffering the partial one.
///
/// `UniversalHash::update_padded` zero-pads whatever it is given, so it may
/// only be called once per region; streaming therefore means holding back
/// fewer than 16 bytes until either a full block completes or the region ends.
struct Blocked<H: UniversalHash + Clone> {
    hash: H,
    pending: Vec<u8>,
}

impl<H: UniversalHash + Clone> Blocked<H> {
    fn new(hash: H) -> Blocked<H> {
        Blocked {
            hash,
            pending: Vec::with_capacity(16),
        }
    }

    fn update(&mut self, mut data: &[u8]) {
        if !self.pending.is_empty() {
            let take = (16 - self.pending.len()).min(data.len());
            self.pending.extend_from_slice(&data[..take]);
            data = &data[take..];
            if self.pending.len() < 16 {
                return;
            }
            let block = core::mem::take(&mut self.pending);
            self.hash.update_padded(&block);
            self.pending.reserve(16);
        }
        let whole = data.len() - data.len() % 16;
        if whole > 0 {
            self.hash.update_padded(&data[..whole]);
        }
        self.pending.extend_from_slice(&data[whole..]);
    }

    /// Close the current region: the partial block is zero-padded, as both
    /// GCM and RFC 8439 require between AAD and ciphertext.
    fn pad(&mut self) {
        if !self.pending.is_empty() {
            let block = core::mem::take(&mut self.pending);
            self.hash.update_padded(&block);
            self.pending.reserve(16);
        }
    }
}

/// AES-GCM state: CTR over `inc32(J0)` and GHASH over `A || C || lengths`.
struct Gcm {
    counter: Counter,
    ghash: Blocked<ghash::GHash>,
    /// `E(K, J0)`, which the tag is masked with.
    mask: [u8; 16],
    aad_bits: u64,
    data_bits: u64,
    /// Has the AAD region been zero-padded to a block boundary? GHASH runs
    /// over `A || pad || C || pad || lengths`, so the pad between the two
    /// regions has to happen exactly once, at the first ciphertext byte.
    aad_closed: bool,
    tag_length: usize,
}

/// ChaCha20-Poly1305 state (RFC 8439 §2.8).
struct ChaChaPoly {
    stream: chacha20::ChaCha20,
    poly: Blocked<poly1305::Poly1305>,
    aad_length: u64,
    data_length: u64,
    /// As [`Gcm::aad_closed`]: RFC 8439 pads the AAD to 16 bytes before the
    /// ciphertext region begins.
    aad_closed: bool,
    tag_length: usize,
}

/// The mode-specific half of a handle.
enum Mode {
    Ecb,
    Cbc { chain: [u8; 16] },
    Ctr(Counter),
    Gcm(Gcm),
    ChaChaPoly(ChaChaPoly),
    ChaCha20(chacha20::ChaCha20),
    /// AES key wrap (RFC 3394) or key wrap with padding (RFC 5649). Like
    /// OpenSSL's wrap ciphers, each `update` call wraps/unwraps its whole
    /// input at once; `failed` records an unwrap integrity failure, which
    /// `final()` reports.
    Wrap { iv: Vec<u8>, pad: bool, failed: bool },
    /// Triple-DES key wrap (RFC 3217, OpenSSL's `des3-wrap`), with the same
    /// whole-input-per-`update` contract as [`Mode::Wrap`].
    TdesWrap { failed: bool },
    /// AES-CCM (RFC 3610, NIST SP 800-38C). CCM is not online: the length of
    /// the message is part of the first MAC block, so OpenSSL takes the whole
    /// message in one `update` and so does this.
    Ccm(Ccm),
    /// AES-OCB (RFC 7253).
    Ocb(Ocb),
}

/// The state of an AES-CCM handle until its single `update`.
struct Ccm {
    nonce: Vec<u8>,
    tag_length: usize,
    aad: Vec<u8>,
    /// Set by the one `update`; a second one is a failure, as in OpenSSL.
    done: bool,
    /// The tag `update` produced (encrypt) or whether it verified (decrypt).
    tag: Vec<u8>,
    failed: bool,
}

/// A live `Cipheriv`/`Decipheriv`.
pub(crate) struct Cipher {
    key: BlockKey,
    mode: Mode,
    encrypt: bool,
    /// Whether PKCS#7 padding is applied (encrypt) or stripped (decrypt).
    /// Only the block modes read it, which is also the only place Node's
    /// `setAutoPadding` has an effect.
    auto_padding: bool,
    /// The partial block the block modes are holding back.
    pending: Vec<u8>,
    /// The tag `setAuthTag` was given, for an AEAD decryption.
    expected_tag: Option<Vec<u8>>,
    /// The tag `final()` produced, for an AEAD encryption.
    produced_tag: Option<Vec<u8>>,
    /// Has any plaintext/ciphertext been written? `setAAD` is only legal
    /// before the first one, as in OpenSSL.
    started: bool,
}

/// What went wrong in `update` / `final`.
#[derive(Debug)]
pub(crate) enum Error {
    /// `final()` on a block mode whose input is not a whole number of blocks,
    /// or whose padding does not check out. Node reports the OpenSSL error.
    BadDecrypt,
    /// `final()` on a block-mode encryption with padding disabled and a
    /// partial block pending.
    WrongFinalBlockLength,
    /// An AEAD `final()` whose tag did not verify, or which had no tag.
    AuthFailed,
    /// `setAuthTag`/`getAuthTag`/`setAAD` on a non-AEAD cipher, or out of
    /// order.
    InvalidState,
}

/// A dummy IV for the modes that take none, so that one `prepare` signature
/// serves all of them.
const NO_IV: [u8; 16] = [0u8; 16];

fn iv16(iv: &[u8]) -> [u8; 16] {
    let mut out = NO_IV;
    out[..iv.len().min(16)].copy_from_slice(&iv[..iv.len().min(16)]);
    out
}

impl Cipher {
    /// Construct the cipher `name` names, in the direction `encrypt` asks for.
    ///
    /// `auth_tag_length` is `options.authTagLength` or `-1` for "not given".
    /// It is only meaningful for an AEAD: GCM takes 4, 8 or 12..=16 bytes (the
    /// set OpenSSL's `EVP_CTRL_AEAD_SET_TAG` accepts) and ChaCha20-Poly1305
    /// takes 16 only.
    pub(crate) fn prepare(
        name: &str,
        encrypt: bool,
        key: &[u8],
        iv: &[u8],
        auth_tag_length: i64,
    ) -> Result<Cipher, InitError> {
        let spec: &Spec = ciphers::by_name(name).ok_or(InitError::UnknownCipher)?;
        if key.len() as i64 != spec.key_length {
            return Err(InitError::InvalidKeyLength);
        }
        if spec.iv_length < 0 {
            if !iv.is_empty() {
                return Err(InitError::InvalidIv);
            }
        } else if !spec.accepts_iv(iv.len() as i64) {
            return Err(InitError::InvalidIv);
        }

        // Every cipher implemented here has a 16/24/32-byte key, so the AES
        // key schedule is always buildable -- including for the two ChaCha
        // modes, which keep their own key inside their state and simply never
        // read `self.key`.
        let tdes = spec.canonical.starts_with("des-ede") || spec.canonical == TDES_WRAP;
        let block_key = if tdes {
            BlockKey::new_tdes(key)
        } else {
            BlockKey::new(key)
        }
        .ok_or(InitError::InvalidKeyLength)?;

        // Dispatch on the *canonical* name, not the one the caller spelled:
        // `aes256` is OpenSSL's alias for `aes-256-cbc` and `aes-256-gcm`
        // canonicalises to `id-aes256-gcm`, so a name-prefix test would miss
        // both. `test-crypto-padding-aes256.js` is written against the first
        // of those spellings.
        let mode = match spec.mode {
            "ecb" if IMPLEMENTED.contains(&spec.canonical) => Mode::Ecb,
            "cbc" if IMPLEMENTED.contains(&spec.canonical) => Mode::Cbc { chain: iv16(iv) },
            "ctr" if IMPLEMENTED.contains(&spec.canonical) => {
                Mode::Ctr(Counter::new(iv16(iv), true))
            }
            "gcm" if IMPLEMENTED.contains(&spec.canonical) => {
                let tag_length = gcm_tag_length(auth_tag_length)?;
                Mode::Gcm(new_gcm(&block_key, iv, tag_length))
            }
            _ if spec.canonical == "chacha20-poly1305" => {
                let tag_length = match auth_tag_length {
                    -1 | 16 => 16,
                    _ => return Err(InitError::InvalidAuthTagLength),
                };
                Mode::ChaChaPoly(new_chacha_poly(key, iv, tag_length))
            }
            _ if spec.canonical == "chacha20" => Mode::ChaCha20(new_chacha20(key, iv)),
            "wrap" if spec.canonical.starts_with("id-aes") => Mode::Wrap {
                iv: iv.to_vec(),
                pad: spec.canonical.ends_with("-pad"),
                failed: false,
            },
            "wrap" if spec.canonical == TDES_WRAP => Mode::TdesWrap { failed: false },
            "ccm" if spec.canonical.starts_with("id-aes") => {
                // OpenSSL's CCM default tag is 12 bytes; Node requires the
                // length up front, which the TS layer enforces.
                let tag_length = match auth_tag_length {
                    -1 => 12,
                    4 | 6 | 8 | 10 | 12 | 14 | 16 => auth_tag_length as usize,
                    _ => return Err(InitError::InvalidAuthTagLength),
                };
                Mode::Ccm(Ccm {
                    nonce: iv.to_vec(),
                    tag_length,
                    aad: Vec::new(),
                    done: false,
                    tag: Vec::new(),
                    failed: false,
                })
            }
            "ocb" => {
                // Node asks for the length up front, which the TS layer enforces.
                let tag_length = match auth_tag_length {
                    -1 => 16,
                    1..=16 => auth_tag_length as usize,
                    _ => return Err(InitError::InvalidAuthTagLength),
                };
                if !(1..=15).contains(&iv.len()) {
                    return Err(InitError::Unsupported);
                }
                Mode::Ocb(Ocb::new(&block_key.sealer(), iv, tag_length))
            }
            _ => return Err(InitError::Unsupported),
        };

        Ok(Cipher {
            key: block_key,
            mode,
            encrypt,
            auto_padding: true,
            pending: Vec::new(),
            expected_tag: None,
            produced_tag: None,
            started: false,
        })
    }

    pub(crate) fn set_auto_padding(&mut self, on: bool) {
        self.auto_padding = on;
    }

    pub(crate) fn is_aead(&self) -> bool {
        matches!(self.mode, Mode::Gcm(_) | Mode::ChaChaPoly(_) | Mode::Ccm(_) | Mode::Ocb(_))
    }

    /// `cipher.setAAD(buffer)`. Legal only before the first data byte.
    pub(crate) fn set_aad(&mut self, aad: &[u8]) -> Result<(), Error> {
        if self.started {
            return Err(Error::InvalidState);
        }
        match &mut self.mode {
            Mode::Gcm(gcm) => {
                gcm.ghash.update(aad);
                gcm.aad_bits += (aad.len() as u64) * 8;
                Ok(())
            }
            Mode::ChaChaPoly(state) => {
                state.poly.update(aad);
                state.aad_length += aad.len() as u64;
                Ok(())
            }
            Mode::Ccm(ccm) => {
                ccm.aad.extend_from_slice(aad);
                Ok(())
            }
            Mode::Ocb(ocb) => {
                ocb.update_aad(&self.key.sealer(), aad);
                Ok(())
            }
            _ => Err(Error::InvalidState),
        }
    }

    /// `decipher.setAuthTag(buffer)`.
    pub(crate) fn set_auth_tag(&mut self, tag: &[u8]) -> Result<(), Error> {
        if self.encrypt || !self.is_aead() {
            return Err(Error::InvalidState);
        }
        self.expected_tag = Some(tag.to_vec());
        Ok(())
    }

    /// `cipher.getAuthTag()`, available only after `final()`.
    pub(crate) fn auth_tag(&self) -> Result<&[u8], Error> {
        match &self.produced_tag {
            Some(tag) => Ok(tag),
            None => Err(Error::InvalidState),
        }
    }

    /// The tag length this AEAD will produce, which `final()` needs before it
    /// has one. `0` for a non-AEAD.
    pub(crate) fn tag_length(&self) -> usize {
        match &self.mode {
            Mode::Gcm(gcm) => gcm.tag_length,
            Mode::ChaChaPoly(state) => state.tag_length,
            Mode::Ccm(ccm) => ccm.tag_length,
            Mode::Ocb(ocb) => ocb.tag_length,
            _ => 0,
        }
    }

    /// `cipher.update(data)` — the bytes that are ready now.
    pub(crate) fn update(&mut self, data: &[u8]) -> Vec<u8> {
        if !data.is_empty() {
            self.started = true;
        }
        if matches!(self.mode, Mode::Ecb | Mode::Cbc { .. }) {
            return self.update_blocks(data);
        }
        // Field-by-field borrows: the stream modes read the AES key while
        // holding their own state mutably, which is only disjoint if `key` and
        // `mode` are named separately.
        let encrypt = self.encrypt;
        let key = &self.key;
        match &mut self.mode {
            Mode::Ctr(counter) => {
                let mut out = data.to_vec();
                counter.apply(key, &mut out);
                out
            }
            Mode::Gcm(gcm) => {
                let mut out = data.to_vec();
                if !gcm.aad_closed && !out.is_empty() {
                    gcm.ghash.pad();
                    gcm.aad_closed = true;
                }
                // GHASH always runs over the *ciphertext*, which is the input
                // when decrypting and the output when encrypting.
                if !encrypt {
                    gcm.ghash.update(&out);
                }
                gcm.counter.apply(key, &mut out);
                if encrypt {
                    gcm.ghash.update(&out);
                }
                gcm.data_bits += (data.len() as u64) * 8;
                out
            }
            Mode::ChaChaPoly(state) => {
                let mut out = data.to_vec();
                if !state.aad_closed && !out.is_empty() {
                    state.poly.pad();
                    state.aad_closed = true;
                }
                if !encrypt {
                    state.poly.update(&out);
                }
                state.stream.apply_keystream(&mut out);
                if encrypt {
                    state.poly.update(&out);
                }
                state.data_length += data.len() as u64;
                out
            }
            Mode::ChaCha20(stream) => {
                let mut out = data.to_vec();
                stream.apply_keystream(&mut out);
                out
            }
            Mode::Wrap { iv, pad, failed } => {
                if data.is_empty() {
                    return Vec::new();
                }
                let result = if encrypt {
                    key_wrap(key, data, iv, *pad)
                } else {
                    key_unwrap(key, data, iv, *pad)
                };
                match result {
                    Some(out) => out,
                    None => {
                        *failed = true;
                        Vec::new()
                    }
                }
            }
            Mode::Ccm(ccm) => {
                // An empty write (a stream's zero-length chunk) is not the
                // message; `final()` handles a message that never came.
                if data.is_empty() {
                    return Vec::new();
                }
                if ccm.done {
                    ccm.failed = true;
                    return Vec::new();
                }
                ccm.done = true;
                let expected = self.expected_tag.clone();
                ccm_run(key, ccm, data, encrypt, expected.as_deref())
            }
            Mode::TdesWrap { failed } => {
                if data.is_empty() {
                    return Vec::new();
                }
                let result = if encrypt {
                    tdes_wrap(key, data)
                } else {
                    tdes_unwrap(key, data)
                };
                match result {
                    Some(out) => out,
                    None => {
                        *failed = true;
                        Vec::new()
                    }
                }
            }
            Mode::Ocb(ocb) => {
                if encrypt {
                    ocb.update(&key.sealer(), true, data)
                } else {
                    ocb.update(&key.opener(), false, data)
                }
            }
            Mode::Ecb | Mode::Cbc { .. } => Vec::new(),
        }
    }

    /// ECB/CBC: consume whole blocks, hold the remainder.
    fn update_blocks(&mut self, data: &[u8]) -> Vec<u8> {
        let bs = self.key.block_size();
        self.pending.extend_from_slice(data);
        // A decryption with padding on must keep the last whole block back:
        // it may be the padding block, which `final()` strips. OpenSSL's
        // `EVP_DecryptUpdate` does exactly this.
        let take = if !self.encrypt && self.auto_padding {
            // Hold back at least one byte, so a whole-block input leaves its
            // last block for `final()` to unpad.
            self.pending.len().saturating_sub(1) / bs * bs
        } else {
            self.pending.len() / bs * bs
        };
        let mut out: Vec<u8> = self.pending.drain(..take).collect();
        for chunk in out.chunks_mut(bs) {
            self.transform_block(chunk);
        }
        out
    }

    /// One ECB/CBC step over a block of the cipher's block size.
    fn transform_block(&mut self, block: &mut [u8]) {
        let bs = block.len();
        match (&mut self.mode, self.encrypt) {
            (Mode::Ecb, true) => self.key.encrypt_slice(block),
            (Mode::Ecb, false) => self.key.decrypt_slice(block),
            (Mode::Cbc { chain }, true) => {
                for index in 0..bs {
                    block[index] ^= chain[index];
                }
                self.key.encrypt_slice(block);
                chain[..bs].copy_from_slice(block);
            }
            (Mode::Cbc { chain }, false) => {
                let mut ciphertext = [0u8; 16];
                ciphertext[..bs].copy_from_slice(block);
                self.key.decrypt_slice(block);
                for index in 0..bs {
                    block[index] ^= chain[index];
                }
                chain[..bs].copy_from_slice(&ciphertext[..bs]);
            }
            _ => {}
        }
    }

    /// `cipher.final()` — the padding block, or the tag check.
    pub(crate) fn finish(&mut self) -> Result<Vec<u8>, Error> {
        if matches!(self.mode, Mode::Ecb | Mode::Cbc { .. }) {
            return self.finish_blocks();
        }
        if self.is_aead() {
            return self.finish_aead();
        }
        if let Mode::Wrap { failed: true, .. } | Mode::TdesWrap { failed: true } = self.mode {
            return Err(Error::BadDecrypt);
        }
        Ok(Vec::new())
    }

    fn finish_blocks(&mut self) -> Result<Vec<u8>, Error> {
        let bs = self.key.block_size();
        if self.encrypt {
            if !self.auto_padding {
                return if self.pending.is_empty() {
                    Ok(Vec::new())
                } else {
                    Err(Error::WrongFinalBlockLength)
                };
            }
            // PKCS#7: always a block, even for an empty remainder.
            let padding = bs - self.pending.len();
            let mut block = vec![0u8; bs];
            block[..self.pending.len()].copy_from_slice(&self.pending);
            for slot in block[self.pending.len()..].iter_mut() {
                *slot = padding as u8;
            }
            self.pending.clear();
            self.transform_block(&mut block);
            return Ok(block);
        }

        if self.pending.is_empty() {
            // Decrypting nothing is only legal with padding off; OpenSSL
            // reports "wrong final block length" otherwise.
            return if self.auto_padding {
                Err(Error::WrongFinalBlockLength)
            } else {
                Ok(Vec::new())
            };
        }
        if self.pending.len() != bs {
            return Err(Error::WrongFinalBlockLength);
        }
        let mut block: Vec<u8> = std::mem::take(&mut self.pending);
        self.transform_block(&mut block);
        if !self.auto_padding {
            return Ok(block);
        }
        let padding = block[bs - 1] as usize;
        if padding == 0 || padding > bs {
            return Err(Error::BadDecrypt);
        }
        if block[bs - padding..].iter().any(|byte| *byte as usize != padding) {
            return Err(Error::BadDecrypt);
        }
        block.truncate(bs - padding);
        Ok(block)
    }

    fn finish_aead(&mut self) -> Result<Vec<u8>, Error> {
        if let Mode::Ccm(ccm) = &mut self.mode {
            if !ccm.done {
                // No `update` at all: the empty message.
                ccm.done = true;
                let expected = self.expected_tag.clone();
                ccm_run(&self.key, ccm, &[], self.encrypt, expected.as_deref());
            }
            if ccm.failed {
                return Err(Error::AuthFailed);
            }
            if self.encrypt {
                self.produced_tag = Some(ccm.tag.clone());
            }
            return Ok(Vec::new());
        }
        let mut last = Vec::new();
        let tag = match &mut self.mode {
            Mode::Ocb(ocb) => {
                let (bytes, tag) = ocb.finish(&self.key.sealer(), self.encrypt);
                last = bytes;
                tag
            }
            Mode::Gcm(gcm) => {
                gcm.ghash.pad();
                let mut lengths = [0u8; 16];
                lengths[..8].copy_from_slice(&gcm.aad_bits.to_be_bytes());
                lengths[8..].copy_from_slice(&gcm.data_bits.to_be_bytes());
                gcm.ghash.hash.update_padded(&lengths);
                let digest = gcm.ghash.hash.clone().finalize();
                let mut tag = [0u8; 16];
                for index in 0..16 {
                    tag[index] = digest[index] ^ gcm.mask[index];
                }
                tag[..gcm.tag_length].to_vec()
            }
            Mode::ChaChaPoly(state) => {
                state.poly.pad();
                let mut lengths = [0u8; 16];
                lengths[..8].copy_from_slice(&state.aad_length.to_le_bytes());
                lengths[8..].copy_from_slice(&state.data_length.to_le_bytes());
                state.poly.hash.update_padded(&lengths);
                let digest = state.poly.hash.clone().finalize();
                digest[..state.tag_length].to_vec()
            }
            _ => return Err(Error::InvalidState),
        };

        if self.encrypt {
            self.produced_tag = Some(tag);
            return Ok(last);
        }
        let expected = self.expected_tag.as_ref().ok_or(Error::AuthFailed)?;
        // The comparison is length-first and then constant-time: a tag of the
        // wrong length is a mismatch, and one of the right length must not
        // leak where it differs.
        let n = expected.len().min(tag.len());
        if expected.len() != n || tag.len() != n || !bool::from(tag[..n].ct_eq(&expected[..n])) {
            return Err(Error::AuthFailed);
        }
        Ok(last)
    }
}

/// RFC 3394 default IV and RFC 5649 alternative IV prefix.
const KW_IV: [u8; 8] = [0xA6; 8];
const KWP_IV: [u8; 4] = [0xA6, 0x59, 0x59, 0xA6];

/// RFC 3394 §2.2.1 over 64-bit semiblocks, starting from `a`.
fn kw_wrap_raw(key: &BlockKey, a: [u8; 8], plain: &[u8]) -> Vec<u8> {
    let n = plain.len() / 8;
    let mut a = a;
    let mut r: Vec<u8> = plain.to_vec();
    for j in 0..6u64 {
        for i in 0..n {
            let mut block = [0u8; 16];
            block[..8].copy_from_slice(&a);
            block[8..].copy_from_slice(&r[i * 8..i * 8 + 8]);
            key.encrypt(&mut block);
            let t = (n as u64) * j + (i as u64) + 1;
            a.copy_from_slice(&block[..8]);
            for (slot, byte) in a.iter_mut().zip(t.to_be_bytes()) {
                *slot ^= byte;
            }
            r[i * 8..i * 8 + 8].copy_from_slice(&block[8..]);
        }
    }
    let mut out = a.to_vec();
    out.extend_from_slice(&r);
    out
}

/// RFC 3394 §2.2.2: the recovered `A` and plaintext.
fn kw_unwrap_raw(key: &BlockKey, wrapped: &[u8]) -> ([u8; 8], Vec<u8>) {
    let n = wrapped.len() / 8 - 1;
    let mut a = [0u8; 8];
    a.copy_from_slice(&wrapped[..8]);
    let mut r: Vec<u8> = wrapped[8..].to_vec();
    for j in (0..6u64).rev() {
        for i in (0..n).rev() {
            let t = (n as u64) * j + (i as u64) + 1;
            let mut block = [0u8; 16];
            block[..8].copy_from_slice(&a);
            for (slot, byte) in block[..8].iter_mut().zip(t.to_be_bytes()) {
                *slot ^= byte;
            }
            block[8..].copy_from_slice(&r[i * 8..i * 8 + 8]);
            key.decrypt(&mut block);
            a.copy_from_slice(&block[..8]);
            r[i * 8..i * 8 + 8].copy_from_slice(&block[8..]);
        }
    }
    (a, r)
}

/// AES key wrap; `None` for an input length the mode rejects.
fn key_wrap(key: &BlockKey, plain: &[u8], iv: &[u8], pad: bool) -> Option<Vec<u8>> {
    if !pad {
        if plain.len() < 16 || plain.len() % 8 != 0 {
            return None;
        }
        let mut a = KW_IV;
        if iv.len() == 8 {
            a.copy_from_slice(iv);
        }
        return Some(kw_wrap_raw(key, a, plain));
    }
    let mut a = [0u8; 8];
    a[..4].copy_from_slice(if iv.len() == 4 { iv } else { &KWP_IV });
    a[4..].copy_from_slice(&(plain.len() as u32).to_be_bytes());
    let mut padded = plain.to_vec();
    padded.resize(plain.len().div_ceil(8) * 8, 0);
    if padded.len() == 8 {
        let mut block = [0u8; 16];
        block[..8].copy_from_slice(&a);
        block[8..].copy_from_slice(&padded);
        key.encrypt(&mut block);
        return Some(block.to_vec());
    }
    Some(kw_wrap_raw(key, a, &padded))
}

/// AES key unwrap; `None` when the integrity check fails.
fn key_unwrap(key: &BlockKey, wrapped: &[u8], iv: &[u8], pad: bool) -> Option<Vec<u8>> {
    if wrapped.len() < 16 || wrapped.len() % 8 != 0 {
        return None;
    }
    if !pad {
        let (a, plain) = kw_unwrap_raw(key, wrapped);
        let expected: &[u8] = if iv.len() == 8 { iv } else { &KW_IV };
        return if bool::from(a[..].ct_eq(expected)) { Some(plain) } else { None };
    }
    let (a, plain) = if wrapped.len() == 16 {
        let mut block = [0u8; 16];
        block.copy_from_slice(wrapped);
        key.decrypt(&mut block);
        let mut a = [0u8; 8];
        a.copy_from_slice(&block[..8]);
        (a, block[8..].to_vec())
    } else {
        kw_unwrap_raw(key, wrapped)
    };
    let prefix: &[u8] = if iv.len() == 4 { iv } else { &KWP_IV };
    if !bool::from(a[..4].ct_eq(prefix)) {
        return None;
    }
    let length = u32::from_be_bytes([a[4], a[5], a[6], a[7]]) as usize;
    if length > plain.len() || length + 8 <= plain.len() || plain[length..].iter().any(|b| *b != 0) {
        return None;
    }
    Some(plain[..length].to_vec())
}

/// One CCM pass over the whole message (RFC 3610 §2.2-2.5): CBC-MAC over
/// `B0 || encoded AAD || message`, then CTR from counter 1 for the data and
/// counter 0 for the tag mask. On decrypt the tag is checked here and the
/// verdict kept for `final()`; the plaintext is answered either way, as
/// OpenSSL's `update` reports and Node then throws from `final()`.
fn ccm_run(key: &BlockKey, ccm: &mut Ccm, data: &[u8], encrypt: bool, expected: Option<&[u8]>) -> Vec<u8> {
    let n = ccm.nonce.len();
    let l = 15 - n;
    if l < 8 && (data.len() as u64) >> (8 * l as u32) != 0 {
        ccm.failed = true;
        return Vec::new();
    }
    let counter = |index: u64| -> [u8; 16] {
        let mut block = [0u8; 16];
        block[0] = (l - 1) as u8;
        block[1..1 + n].copy_from_slice(&ccm.nonce);
        let bytes = index.to_be_bytes();
        block[16 - l..].copy_from_slice(&bytes[8 - l..]);
        block
    };
    // CTR over the data first: the MAC is over the plaintext, which on
    // decrypt is the output.
    let mut out = data.to_vec();
    for (index, chunk) in out.chunks_mut(16).enumerate() {
        let mut stream = counter(index as u64 + 1);
        key.encrypt(&mut stream);
        for (byte, mask) in chunk.iter_mut().zip(stream.iter()) {
            *byte ^= mask;
        }
    }
    let plain: &[u8] = if encrypt { data } else { &out };

    let mut b0 = [0u8; 16];
    b0[0] = (if ccm.aad.is_empty() { 0 } else { 64 }) | ((((ccm.tag_length - 2) / 2) as u8) << 3) | (l - 1) as u8;
    b0[1..1 + n].copy_from_slice(&ccm.nonce);
    let length = (plain.len() as u64).to_be_bytes();
    b0[16 - l..].copy_from_slice(&length[8 - l..]);
    let mut mac = b0;
    key.encrypt(&mut mac);
    let absorb = |bytes: &[u8], mac: &mut [u8; 16]| {
        for chunk in bytes.chunks(16) {
            for (slot, byte) in mac.iter_mut().zip(chunk.iter()) {
                *slot ^= byte;
            }
            key.encrypt(mac);
        }
    };
    if !ccm.aad.is_empty() {
        let la = ccm.aad.len() as u64;
        let mut header: Vec<u8> = if la < 0xff00 {
            (la as u16).to_be_bytes().to_vec()
        } else if la <= u32::MAX as u64 {
            let mut h = vec![0xff, 0xfe];
            h.extend_from_slice(&(la as u32).to_be_bytes());
            h
        } else {
            let mut h = vec![0xff, 0xff];
            h.extend_from_slice(&la.to_be_bytes());
            h
        };
        header.extend_from_slice(&ccm.aad);
        absorb(&header, &mut mac);
    }
    absorb(plain, &mut mac);
    let mut s0 = counter(0);
    key.encrypt(&mut s0);
    let tag: Vec<u8> = mac.iter().zip(s0.iter()).take(ccm.tag_length).map(|(a, b)| a ^ b).collect();
    if encrypt {
        ccm.tag = tag;
    } else {
        let verified = match expected {
            Some(want) => want.len() == tag.len() && bool::from(tag[..].ct_eq(want)),
            None => false,
        };
        if !verified {
            ccm.failed = true;
        }
    }
    out
}

/// The canonical name of OpenSSL's `des3-wrap`.
const TDES_WRAP: &str = "id-smime-alg-cms3deswrap";

/// RFC 3217 §3.1's fixed IV for the second encryption pass.
const TDES_WRAP_IV2: [u8; 8] = [0x4a, 0xdd, 0xa2, 0x2c, 0x79, 0xe8, 0x21, 0x05];

/// Triple-DES CBC over whole 8-byte blocks, no padding.
fn tdes_cbc(key: &BlockKey, iv: &[u8], data: &mut [u8], encrypt: bool) {
    let mut chain = [0u8; 8];
    chain.copy_from_slice(&iv[..8]);
    for block in data.chunks_mut(8) {
        if encrypt {
            for index in 0..8 {
                block[index] ^= chain[index];
            }
            key.encrypt_slice(block);
            chain.copy_from_slice(block);
        } else {
            let mut ciphertext = [0u8; 8];
            ciphertext.copy_from_slice(block);
            key.decrypt_slice(block);
            for index in 0..8 {
                block[index] ^= chain[index];
            }
            chain = ciphertext;
        }
    }
}

/// The CMS key checksum: the first eight bytes of SHA-1 of the key.
fn tdes_icv(plain: &[u8]) -> [u8; 8] {
    use sha1::Digest;
    let digest = sha1::Sha1::digest(plain);
    let mut icv = [0u8; 8];
    icv.copy_from_slice(&digest[..8]);
    icv
}

/// RFC 3217 §3.1 wrap; `None` for an input that is not whole blocks.
fn tdes_wrap(key: &BlockKey, plain: &[u8]) -> Option<Vec<u8>> {
    if plain.is_empty() || plain.len() % 8 != 0 {
        return None;
    }
    let mut iv = [0u8; 8];
    getrandom::getrandom(&mut iv).ok()?;
    let mut temp1 = plain.to_vec();
    temp1.extend_from_slice(&tdes_icv(plain));
    tdes_cbc(key, &iv, &mut temp1, true);
    let mut temp3 = iv.to_vec();
    temp3.extend_from_slice(&temp1);
    temp3.reverse();
    tdes_cbc(key, &TDES_WRAP_IV2, &mut temp3, true);
    Some(temp3)
}

/// RFC 3217 §3.2 unwrap; `None` when the checksum does not verify.
fn tdes_unwrap(key: &BlockKey, wrapped: &[u8]) -> Option<Vec<u8>> {
    if wrapped.len() < 24 || wrapped.len() % 8 != 0 {
        return None;
    }
    let mut temp3 = wrapped.to_vec();
    tdes_cbc(key, &TDES_WRAP_IV2, &mut temp3, false);
    temp3.reverse();
    let (iv, rest) = temp3.split_at(8);
    let mut temp1 = rest.to_vec();
    tdes_cbc(key, iv, &mut temp1, false);
    let (plain, icv) = temp1.split_at(temp1.len() - 8);
    if !bool::from(tdes_icv(plain)[..].ct_eq(icv)) {
        return None;
    }
    Some(plain.to_vec())
}

/// The canonical names `prepare` can actually construct. Everything else in
/// the catalogue is metadata only (see the module documentation), and the
/// composite `aes-128-cbc-hmac-sha1` is deliberately absent: it is a TLS
/// record cipher rather than a CBC mode.
const IMPLEMENTED: &[&str] = &[
    "aes-128-ecb",
    "aes-192-ecb",
    "aes-256-ecb",
    "aes-128-cbc",
    "aes-192-cbc",
    "aes-256-cbc",
    "aes-128-ctr",
    "aes-192-ctr",
    "aes-256-ctr",
    "id-aes128-gcm",
    "id-aes192-gcm",
    "id-aes256-gcm",
    "id-aes128-ccm",
    "id-aes192-ccm",
    "id-aes256-ccm",
    "des-ede",
    "des-ede-cbc",
    "des-ede3",
    "des-ede3-cbc",
];

/// The GCM tag lengths OpenSSL accepts, which is what Node validates against.
fn gcm_tag_length(requested: i64) -> Result<usize, InitError> {
    match requested {
        -1 => Ok(16),
        4 | 8 | 12 | 13 | 14 | 15 | 16 => Ok(requested as usize),
        _ => Err(InitError::InvalidAuthTagLength),
    }
}

/// NIST SP 800-38D §7: derive `H`, `J0` and the tag mask from the key and IV.
fn new_gcm(key: &BlockKey, iv: &[u8], tag_length: usize) -> Gcm {
    let mut subkey = [0u8; 16];
    key.encrypt(&mut subkey);
    let hash = ghash::GHash::new(&subkey.into());

    // A 96-bit IV is used as is; any other length is folded through GHASH.
    let j0 = if iv.len() == 12 {
        let mut block = [0u8; 16];
        block[..12].copy_from_slice(iv);
        block[15] = 1;
        block
    } else {
        let mut folding = Blocked::new(ghash::GHash::new(&subkey.into()));
        folding.update(iv);
        folding.pad();
        let mut lengths = [0u8; 16];
        lengths[8..].copy_from_slice(&((iv.len() as u64) * 8).to_be_bytes());
        folding.hash.update_padded(&lengths);
        let digest = folding.hash.finalize();
        let mut block = [0u8; 16];
        block.copy_from_slice(&digest);
        block
    };

    let mut mask = j0;
    key.encrypt(&mut mask);
    let mut counter = Counter::new(j0, false);
    counter.step();

    Gcm {
        counter,
        ghash: Blocked::new(hash),
        mask,
        aad_bits: 0,
        data_bits: 0,
        aad_closed: false,
        tag_length,
    }
}

/// RFC 8439 §2.8: the Poly1305 one-time key is the first ChaCha20 block of
/// counter 0, and the payload keystream starts at counter 1.
fn new_chacha_poly(key: &[u8], iv: &[u8], tag_length: usize) -> ChaChaPoly {
    let mut block = [0u8; 64];
    let mut zeroth = chacha20::ChaCha20::new_from_slices(key, iv).expect("validated key/iv");
    zeroth.apply_keystream(&mut block);
    let mut poly_key = [0u8; 32];
    poly_key.copy_from_slice(&block[..32]);

    let mut stream = chacha20::ChaCha20::new_from_slices(key, iv).expect("validated key/iv");
    stream.seek(64u64);

    ChaChaPoly {
        stream,
        poly: Blocked::new(poly1305::Poly1305::new(&poly_key.into())),
        aad_length: 0,
        data_length: 0,
        aad_closed: false,
        tag_length,
    }
}

/// OpenSSL's bare `chacha20` takes a 16-byte IV: a 4-byte little-endian
/// initial counter followed by the 12-byte nonce.
fn new_chacha20(key: &[u8], iv: &[u8]) -> chacha20::ChaCha20 {
    let counter = u32::from_le_bytes([iv[0], iv[1], iv[2], iv[3]]);
    let mut stream =
        chacha20::ChaCha20::new_from_slices(key, &iv[4..16]).expect("validated key/iv");
    stream.seek(u64::from(counter) * 64);
    stream
}

#[cfg(test)]
mod key_wrap_tests {
    use super::*;

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    #[test]
    fn tdes_cbc_known_answer() {
        // Three independent DES keys: pins the 8-byte block and the CBC
        // round trip (the corpus pins the bytes against OpenSSL).
        let key = BlockKey::new_tdes(&hex("0123456789abcdeffedcba987654321089abcdef01234567")).unwrap();
        assert_eq!(key.block_size(), 8);
        let plain = b"The quick brown fox jump".to_vec();
        let mut data = plain.clone();
        tdes_cbc(&key, &[0u8; 8], &mut data, true);
        assert_ne!(data, plain);
        tdes_cbc(&key, &[0u8; 8], &mut data, false);
        assert_eq!(data, plain);
    }

    #[test]
    fn ccm_rfc3610_packet_vector_1() {
        // RFC 3610 §8, Packet Vector #1: 8-byte AAD, 23-byte payload, M = 8.
        let key = BlockKey::new(&hex("c0c1c2c3c4c5c6c7c8c9cacbcccdcecf")).unwrap();
        let mut ccm = Ccm {
            nonce: hex("00000003020100a0a1a2a3a4a5"),
            tag_length: 8,
            aad: hex("0001020304050607"),
            done: false,
            tag: Vec::new(),
            failed: false,
        };
        let plain = hex("08090a0b0c0d0e0f101112131415161718191a1b1c1d1e");
        let ct = ccm_run(&key, &mut ccm, &plain, true, None);
        assert_eq!(ct, hex("588c979a61c663d2f066d0c2c0f989806d5f6b61dac384"));
        assert_eq!(ccm.tag, hex("17e8d12cfdf926e0"));
    }

    #[test]
    fn tdes_wrap_round_trip() {
        let key = BlockKey::new_tdes(&hex("3c08e25be22352910671cfe4ba3652b1220a8a7769b490ba")).unwrap();
        let plain = [7u8; 24];
        let wrapped = tdes_wrap(&key, &plain).unwrap();
        assert_eq!(wrapped.len(), 40);
        assert_eq!(tdes_unwrap(&key, &wrapped).unwrap(), plain.to_vec());
        let mut bad = wrapped.clone();
        bad[3] ^= 1;
        assert!(tdes_unwrap(&key, &bad).is_none());
    }

    /// RFC 7253 appendix A, with key 000102..0F and a 128-bit tag.
    #[test]
    fn ocb_rfc7253_vectors() {
        let key = hex("000102030405060708090A0B0C0D0E0F");
        let bytes: Vec<u8> = (0u8..40).collect();
        for (nonce, aad, plain, expected) in [
            ("BBAA99887766554433221100", 0, 0, "785407BFFFC8AD9EDCC5520AC9111EE6"),
            ("BBAA99887766554433221101", 8, 8, "6820B3657B6F615A5725BDA0D3B4EB3A257C9AF1F8F03009"),
            ("BBAA99887766554433221102", 8, 0, "81017F8203F081277152FADE694A0A00"),
            ("BBAA99887766554433221103", 0, 8, "45DD69F8F5AAE72414054CD1F35D82760B2CD00D2F99BFA9"),
            (
                "BBAA99887766554433221104", 16, 16,
                "571D535B60B277188BE5147170A9A22C3AD7A4FF3835B8C5701C1CCEC8FC3358",
            ),
            (
                "BBAA9988776655443322110D", 40, 40,
                "D5CA91748410C1751FF8A2F618255B68A0A12E093FF454606E59F9C1D0DDC54B65E8628E568BAD7AED07BA06A4A69483A7035490C5769E60",
            ),
        ] {
            let block = BlockKey::new(&key).unwrap();
            let mut sealed = Ocb::new(&block.sealer(), &hex(nonce), 16);
            sealed.update_aad(&block.sealer(), &bytes[..aad]);
            // In uneven pieces: the state is online.
            let mut out = Vec::new();
            for piece in bytes[..plain].chunks(7) {
                out.extend(sealed.update(&block.sealer(), true, piece));
            }
            let (last, tag) = sealed.finish(&block.sealer(), true);
            out.extend(last);
            let mut opened = Ocb::new(&block.sealer(), &hex(nonce), 16);
            opened.update_aad(&block.sealer(), &bytes[..aad]);
            let mut back = opened.update(&block.opener(), false, &out);
            let (last, seen) = opened.finish(&block.sealer(), false);
            back.extend(last);
            assert_eq!((back.as_slice(), seen), (&bytes[..plain], tag.clone()));
            out.extend(tag);
            assert_eq!(out, hex(expected), "{nonce}");
        }
    }

    #[test]
    fn rfc3394_4_1() {
        let key = BlockKey::new(&hex("000102030405060708090A0B0C0D0E0F")).unwrap();
        let plain = hex("00112233445566778899AABBCCDDEEFF");
        let wrapped = key_wrap(&key, &plain, &[], false).unwrap();
        assert_eq!(wrapped, hex("1FA68B0A8112B447AEF34BD8FB5A7B829D3E862371D2CFE5"));
        assert_eq!(key_unwrap(&key, &wrapped, &[], false).unwrap(), plain);
    }

    #[test]
    fn rfc5649_6() {
        let key = BlockKey::new(&hex("5840df6e29b02af1ab493b705bf16ea1ae8338f4dcc176a8")).unwrap();
        let plain = hex("466f7250617369");
        let wrapped = key_wrap(&key, &plain, &[], true).unwrap();
        assert_eq!(wrapped, hex("afbeb0f07dfbf5419200f2ccb50bb24f"));
        assert_eq!(key_unwrap(&key, &wrapped, &[], true).unwrap(), plain);
        let plain = hex("c37b7e6492584340bed12207808941155068f738");
        let wrapped = key_wrap(&key, &plain, &[], true).unwrap();
        assert_eq!(wrapped, hex("138bdeaa9b8fa7fc61f97742e72248ee5ae6ae5360d1ae6a5f54f373fa543b6a"));
        assert_eq!(key_unwrap(&key, &wrapped, &[], true).unwrap(), plain);
    }
}
