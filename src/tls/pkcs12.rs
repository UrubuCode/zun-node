//! PKCS#12 (`pfx`) reading: the private key, its certificate chain and the
//! rest of the certificates of a `.pfx` file.
//!
//! What is read is what OpenSSL's default provider reads: the integrity MAC
//! (SHA-1 / SHA-2), `pbeWithSHA1And3-KeyTripleDES-CBC`, and PBES2. The RC2 and
//! RC4 bags old exporters wrote live in OpenSSL's *legacy* provider, so they
//! are reported as unsupported, as Node reports them.

use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
use der::Decode;
use digest::Digest;

/// Why a file was refused.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Pkcs12Error {
    /// Not a PKCS#12 structure at all.
    Malformed,
    /// The MAC does not match: a wrong passphrase, or a damaged file.
    Mac,
    /// An algorithm of the legacy provider.
    Unsupported,
    /// No private key inside.
    NoKey,
    /// No certificate inside.
    NoCertificate,
}

pub(crate) struct Pkcs12 {
    /// PKCS#8 DER.
    pub(crate) key: Vec<u8>,
    /// The certificate of `key` (DER).
    pub(crate) certificate: Vec<u8>,
    /// Every other certificate.
    pub(crate) others: Vec<Vec<u8>>,
}

const OID_DATA: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x01];
const OID_ENCRYPTED_DATA: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x07, 0x06];
/// `1.2.840.113549.1.12.10.1.*`, the bag types, without their last arc.
const OID_BAG: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x0c, 0x0a, 0x01];
const OID_LOCAL_KEY_ID: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x15];
const OID_PBE_SHA1_3DES: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x0c, 0x01, 0x03];
const OID_PBES2: &[u8] = &[0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, 0x0d];
const OID_SHA1: &[u8] = &[0x2b, 0x0e, 0x03, 0x02, 0x1a];
const OID_SHA256: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01];
const OID_SHA384: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x02];
const OID_SHA512: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x03];

/// One DER element: its tag, its contents, and the whole encoding.
#[derive(Clone, Copy)]
struct Element<'a> {
    tag: u8,
    body: &'a [u8],
    whole: &'a [u8],
}

/// Split the first element off `input`.
fn element(input: &[u8]) -> Result<(Element<'_>, &[u8]), Pkcs12Error> {
    let bad = Pkcs12Error::Malformed;
    let (&tag, rest) = input.split_first().ok_or(bad)?;
    let (&first, rest) = rest.split_first().ok_or(Pkcs12Error::Malformed)?;
    let (length, rest) = if first < 0x80 {
        (usize::from(first), rest)
    } else {
        let count = usize::from(first & 0x7f);
        // Zero is the indefinite form, which DER does not have.
        if count == 0 || count > 4 || rest.len() < count {
            return Err(Pkcs12Error::Malformed);
        }
        let length = rest[..count].iter().fold(0usize, |n, &b| (n << 8) | usize::from(b));
        (length, &rest[count..])
    };
    if rest.len() < length {
        return Err(Pkcs12Error::Malformed);
    }
    let header = input.len() - rest.len();
    Ok((
        Element { tag, body: &rest[..length], whole: &input[..header + length] },
        &rest[length..],
    ))
}

/// The elements of a constructed body.
fn children(mut body: &[u8]) -> Result<Vec<Element<'_>>, Pkcs12Error> {
    let mut out = Vec::new();
    while !body.is_empty() {
        let (item, rest) = element(body)?;
        out.push(item);
        body = rest;
    }
    Ok(out)
}

fn at<'a>(items: &[Element<'a>], index: usize) -> Result<Element<'a>, Pkcs12Error> {
    items.get(index).copied().ok_or(Pkcs12Error::Malformed)
}

fn integer(body: &[u8]) -> Result<u32, Pkcs12Error> {
    if body.is_empty() || body.len() > 5 {
        return Err(Pkcs12Error::Malformed);
    }
    let value = body.iter().fold(0u64, |n, &b| (n << 8) | u64::from(b));
    u32::try_from(value).map_err(|_| Pkcs12Error::Malformed)
}

/// RFC 7292 appendix B.2: `size` bytes for purpose `id` (1 key, 2 IV, 3 MAC).
/// `block` is the hash's input block size.
fn derive<D: Digest>(password: &[u8], salt: &[u8], id: u8, rounds: u32, block: usize, size: usize) -> Vec<u8> {
    let stretch = |bytes: &[u8]| -> Vec<u8> {
        let length = bytes.len().div_ceil(block) * block;
        bytes.iter().copied().cycle().take(if bytes.is_empty() { 0 } else { length }).collect()
    };
    let mut input = stretch(salt);
    input.extend(stretch(password));
    let diversifier = vec![id; block];
    let mut out = Vec::with_capacity(size);
    loop {
        let mut hash = D::new().chain_update(&diversifier).chain_update(&input).finalize();
        for _ in 1..rounds {
            hash = D::digest(&hash);
        }
        out.extend_from_slice(&hash);
        if out.len() >= size {
            out.truncate(size);
            return out;
        }
        // I_j = (I_j + B + 1) mod 2^(8 * block)
        let addend: Vec<u8> = hash.iter().copied().cycle().take(block).collect();
        for chunk in input.chunks_mut(block) {
            let mut carry = 1u16;
            for (byte, add) in chunk.iter_mut().zip(&addend).rev() {
                carry += u16::from(*byte) + u16::from(*add);
                *byte = carry as u8;
                carry >>= 8;
            }
        }
    }
}

pub(crate) fn hmac<D: Digest>(key: &[u8], data: &[u8], block: usize) -> Vec<u8> {
    let mut padded = if key.len() > block { D::digest(key).to_vec() } else { key.to_vec() };
    padded.resize(block, 0);
    let inner: Vec<u8> = padded.iter().map(|b| b ^ 0x36).collect();
    let outer: Vec<u8> = padded.iter().map(|b| b ^ 0x5c).collect();
    let inner = D::new().chain_update(inner).chain_update(data).finalize();
    D::new().chain_update(outer).chain_update(inner).finalize().to_vec()
}

fn mac<D: Digest>(password: &[u8], salt: &[u8], rounds: u32, data: &[u8], block: usize) -> Vec<u8> {
    let size = <D as Digest>::output_size();
    let key = derive::<D>(password, salt, 3, rounds, block, size);
    hmac::<D>(&key, data, block)
}

/// The passphrase as the two forms the algorithms take.
struct Password<'a> {
    text: &'a str,
    /// UTF-16BE with a terminator, or nothing at all.
    wide: Vec<u8>,
}

impl Password<'_> {
    /// Undo the encryption `algorithm` (an `AlgorithmIdentifier`) describes.
    fn decrypt(&self, algorithm: Element<'_>, data: &[u8]) -> Result<Vec<u8>, Pkcs12Error> {
        let parts = children(algorithm.body)?;
        let oid = at(&parts, 0)?.body;
        if oid == OID_PBE_SHA1_3DES {
            let parameters = children(at(&parts, 1)?.body)?;
            let salt = at(&parameters, 0)?.body;
            let rounds = integer(at(&parameters, 1)?.body)?;
            let key = derive::<sha1::Sha1>(&self.wide, salt, 1, rounds, 64, 24);
            let iv = derive::<sha1::Sha1>(&self.wide, salt, 2, rounds, 64, 8);
            return cbc::Decryptor::<des::TdesEde3>::new_from_slices(&key, &iv)
                .map_err(|_| Pkcs12Error::Malformed)?
                .decrypt_padded_vec_mut::<Pkcs7>(data)
                .map_err(|_| Pkcs12Error::Mac);
        }
        if oid == OID_PBES2 {
            let scheme = pkcs8::pkcs5::EncryptionScheme::from_der(algorithm.whole)
                .map_err(|_| Pkcs12Error::Unsupported)?;
            return scheme.decrypt(self.text.as_bytes(), data).map_err(|_| Pkcs12Error::Mac);
        }
        Err(Pkcs12Error::Unsupported)
    }
}

#[derive(Default)]
struct Bags {
    /// `(PKCS#8 DER, localKeyID)`
    key: Option<(Vec<u8>, Vec<u8>)>,
    certificates: Vec<(Vec<u8>, Vec<u8>)>,
}

impl Bags {
    fn read(&mut self, contents: &[u8], password: &Password<'_>) -> Result<(), Pkcs12Error> {
        let (list, _) = element(contents)?;
        for bag in children(list.body)? {
            let parts = children(bag.body)?;
            let Some(kind) = at(&parts, 0)?.body.strip_prefix(OID_BAG) else { continue };
            let (value, _) = element(at(&parts, 1)?.body)?;
            let id = match parts.get(2) {
                Some(attributes) => local_key_id(attributes.body)?,
                None => Vec::new(),
            };
            match kind {
                // keyBag
                [1] if self.key.is_none() => self.key = Some((value.whole.to_vec(), id)),
                // pkcs8ShroudedKeyBag
                [2] if self.key.is_none() => {
                    let fields = children(value.body)?;
                    let key = password.decrypt(at(&fields, 0)?, at(&fields, 1)?.body)?;
                    self.key = Some((key, id));
                }
                // certBag: an OID and `[0] OCTET STRING`
                [3] => {
                    let fields = children(value.body)?;
                    let (octets, _) = element(at(&fields, 1)?.body)?;
                    self.certificates.push((octets.body.to_vec(), id));
                }
                // safeContentsBag
                [6] => self.read(value.whole, password)?,
                _ => {}
            }
        }
        Ok(())
    }
}

fn local_key_id(attributes: &[u8]) -> Result<Vec<u8>, Pkcs12Error> {
    for attribute in children(attributes)? {
        let parts = children(attribute.body)?;
        if at(&parts, 0)?.body == OID_LOCAL_KEY_ID {
            let (value, _) = element(at(&parts, 1)?.body)?;
            return Ok(value.body.to_vec());
        }
    }
    Ok(Vec::new())
}

/// Open `file` with `passphrase`.
pub(crate) fn parse(file: &[u8], passphrase: &str) -> Result<Pkcs12, Pkcs12Error> {
    let (pfx, _) = element(file)?;
    if pfx.tag != 0x30 {
        return Err(Pkcs12Error::Malformed);
    }
    let parts = children(pfx.body)?;
    let content = children(at(&parts, 1)?.body)?;
    if at(&content, 0)?.body != OID_DATA {
        return Err(Pkcs12Error::Unsupported);
    }
    let (octets, _) = element(at(&content, 1)?.body)?;
    let safe = octets.body;

    let mut wide: Vec<u8> = passphrase.encode_utf16().flat_map(u16::to_be_bytes).collect();
    wide.extend([0, 0]);
    let mut password = Password { text: passphrase, wide };
    if let Some(mac_data) = parts.get(2) {
        let fields = children(mac_data.body)?;
        let info = children(at(&fields, 0)?.body)?;
        let algorithm = children(at(&info, 0)?.body)?;
        let expected = at(&info, 1)?.body;
        let salt = at(&fields, 1)?.body;
        let rounds = match fields.get(2) {
            Some(count) => integer(count.body)?,
            None => 1,
        };
        let compute = |wide: &[u8]| -> Result<Vec<u8>, Pkcs12Error> {
            Ok(match at(&algorithm, 0)?.body {
                OID_SHA1 => mac::<sha1::Sha1>(wide, salt, rounds, safe, 64),
                OID_SHA256 => mac::<sha2::Sha256>(wide, salt, rounds, safe, 64),
                OID_SHA384 => mac::<sha2::Sha384>(wide, salt, rounds, safe, 128),
                OID_SHA512 => mac::<sha2::Sha512>(wide, salt, rounds, safe, 128),
                _ => return Err(Pkcs12Error::Unsupported),
            })
        };
        if compute(&password.wide)? != expected {
            // An empty passphrase is written both ways in the wild: a lone
            // terminator, or no bytes.
            if !passphrase.is_empty() || compute(&[])? != expected {
                return Err(Pkcs12Error::Mac);
            }
            password.wide.clear();
        }
    }

    let mut bags = Bags::default();
    let (infos, _) = element(safe)?;
    for info in children(infos.body)? {
        let fields = children(info.body)?;
        let kind = at(&fields, 0)?.body;
        let (inner, _) = element(at(&fields, 1)?.body)?;
        if kind == OID_DATA {
            bags.read(inner.body, &password)?;
        } else if kind == OID_ENCRYPTED_DATA {
            // EncryptedData { version, EncryptedContentInfo { type, algorithm, [0] data } }
            let encrypted = children(inner.body)?;
            let encrypted = children(at(&encrypted, 1)?.body)?;
            let plain = password.decrypt(at(&encrypted, 1)?, at(&encrypted, 2)?.body)?;
            bags.read(&plain, &password)?;
        } else {
            return Err(Pkcs12Error::Unsupported);
        }
    }

    let (key, id) = bags.key.ok_or(Pkcs12Error::NoKey)?;
    if bags.certificates.is_empty() {
        return Err(Pkcs12Error::NoCertificate);
    }
    let own = bags
        .certificates
        .iter()
        .position(|(_, other)| !id.is_empty() && *other == id)
        .unwrap_or(0);
    let (certificate, _) = bags.certificates.remove(own);
    let others = bags.certificates.into_iter().map(|(der, _)| der).collect();
    Ok(Pkcs12 { key, certificate, others })
}
