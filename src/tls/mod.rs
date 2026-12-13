//! `node:tls` — the TLS record layer behind Node's `tls` and `https` modules,
//! as a native `zun_abi` extension.
//!
//! # A memory-BIO engine, not a socket
//!
//! Node drives OpenSSL through a pair of memory BIOs: the bytes a TCP socket
//! delivers are written into the engine, and whatever the engine wants to send
//! is read out of it and written to the socket. This module is the same shape
//! over [rustls]: a *session* is one `rustls::Connection` in a handle table, and
//! the TypeScript layer (`src/tls/tls.ts`) owns the `net.Socket` underneath and
//! shuttles bytes between the two. Nothing here touches a file descriptor, so
//! the shared I/O loop (`src/io`) needs no TLS awareness at all.
//!
//! Every call that moves bytes answers one **poll record** (see [`poll`]):
//! whether the handshake is done, the ciphertext to send, the plaintext that
//! arrived, and whether the peer sent `close_notify` — so a single native call
//! per socket event is enough.
//!
//! # Verification is reported, not enforced
//!
//! Node verifies the peer chain inside the handshake but *decides* in
//! JavaScript: `rejectUnauthorized` turns a failed verification into a
//! destroyed socket after the fact, and `checkServerIdentity` (the host name
//! match) is a JS function a user may replace. The verifiers here therefore
//! always let the handshake proceed, while checking the handshake signatures
//! for real, and record the chain verdict as the OpenSSL `X509_V_ERR_*` code
//! Node reports in `authorizationError` (`DEPTH_ZERO_SELF_SIGNED_CERT`,
//! `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `CERT_HAS_EXPIRED`, ...). The host name is
//! never checked here.
//!
//! # What crosses the boundary
//!
//! The grammar `src/crypto/mod.rs` documents: `"+" payload | "-"`, fields
//! separated by U+001F, byte strings in base64. Option records passed *in* are
//! `key US value` pairs separated by U+001E.
//!
//! # Deviations from OpenSSL
//!
//! rustls implements TLS 1.2 and 1.3 only, with AEAD suites only (ECDHE +
//! AES-GCM / ChaCha20-Poly1305), so `minVersion: 'TLSv1'`, RSA key exchange,
//! CBC suites, DHE, PSK and renegotiation do not exist here.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use rustls::client::ResolvesClientCert;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::server::{ClientHello, ParsedCertificate, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use rustls::{
    CertificateError, ClientConfig, ClientConnection, Connection, DigitallySignedStruct,
    DistinguishedName, RootCertStore, ServerConfig, ServerConnection, SignatureScheme,
};
use zun_abi::ZunValue;

use crate::abi::{arg_bool, arg_i64, arg_str, ret_str};
use crate::fs::base64;
use crate::Descriptor;
use zun_abi::ZunTy::{Bool, I64, Str};

pub(crate) mod pkcs12;
mod resume;
pub(crate) mod x509;

#[cfg(test)]
mod tests;

const RS: char = '\u{1e}';
const US: char = '\u{1f}';
/// Separator inside one option value (a list of byte strings).
const GS: char = '\u{1d}';

/// The chain verdict a verifier recorded: `(code, message)`, `None` when the
/// chain verified.
type Verdict = Arc<Mutex<Option<(String, String)>>>;

struct Session {
    /// `None` while a lazy server session is still reading the ClientHello
    /// (`accepting`) or waiting for the TS layer to pick its context
    /// (`accepted`): that is the `SNICallback` window.
    conn: Option<Connection>,
    accepting: Option<rustls::server::Acceptor>,
    accepted: Option<rustls::server::Accepted>,
    /// Ciphertext that arrived while `accepted` was waiting.
    pending: Vec<u8>,
    verdict: Verdict,
    /// Plaintext taken out of `conn` and not handed to the TS layer yet.
    plain: Vec<u8>,
    eof: bool,
    /// A fatal error already reported; later calls answer it again.
    failed: Option<(String, String)>,
    keylog: Arc<resume::Lines>,
    /// A client's: where its new sessions arrive, with what they are filed with.
    store: Option<ClientResume>,
    /// Judges the peer once the handshake ends, where the connection's own
    /// verifier was not asked: in a resumed session, and in any handshake of a
    /// client that offered one (it has to run with that session's verifier).
    recheck: Option<Arc<Verifier>>,
}

struct ClientResume {
    store: Arc<resume::Store>,
    verifier: Arc<dyn ServerCertVerifier>,
    creds: Arc<dyn ResolvesClientCert>,
}

impl Session {
    fn new(conn: Option<Connection>, verdict: Verdict) -> Session {
        Session {
            conn,
            accepting: None,
            accepted: None,
            pending: Vec::new(),
            verdict,
            plain: Vec::new(),
            eof: false,
            failed: None,
            keylog: Arc::default(),
            store: None,
            recheck: None,
        }
    }
}

struct Table(HashMap<i64, Session>);

// SAFETY: the `Mutex` below is the only way in, each session is owned by its
// handle, and no reference to one outlives the call that took it.
unsafe impl Send for Table {}

static SESSIONS: Mutex<Option<Table>> = Mutex::new(None);
static NEXT_HANDLE: AtomicI64 = AtomicI64::new(1);

fn with_sessions<R>(action: impl FnOnce(&mut HashMap<i64, Session>) -> R) -> R {
    let mut guard = SESSIONS.lock().unwrap_or_else(|p| p.into_inner());
    action(&mut guard.get_or_insert_with(|| Table(HashMap::new())).0)
}

fn fail(code: &str, message: &str) -> String {
    #[cfg(test)]
    eprintln!("tls fail: {code}: {message}");
    crate::abi::fail_system("", code, 0, message);
    "-".to_owned()
}

// ---------------------------------------------------------------------------
// Option records
// ---------------------------------------------------------------------------

/// A decoded `key US value (RS key US value)*` record. A key may repeat.
pub(crate) struct Options(Vec<(String, String)>);

impl Options {
    pub(crate) fn parse(text: &str) -> Options {
        let mut out = Vec::new();
        for record in text.split(RS) {
            if record.is_empty() {
                continue;
            }
            match record.split_once(US) {
                Some((k, v)) => out.push((k.to_owned(), v.to_owned())),
                None => out.push((record.to_owned(), String::new())),
            }
        }
        Options(out)
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    fn all<'a>(&'a self, key: &'a str) -> impl Iterator<Item = &'a str> + 'a {
        self.0.iter().filter(move |(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    fn flag(&self, key: &str) -> bool {
        matches!(self.get(key), Some("1"))
    }
}

// ---------------------------------------------------------------------------
// Key material
// ---------------------------------------------------------------------------

/// Certificates from bytes that are either PEM (any number of `CERTIFICATE`
/// blocks) or one DER certificate.
pub(crate) fn parse_certs(bytes: &[u8]) -> Result<Vec<CertificateDer<'static>>, String> {
    if bytes.windows(10).any(|w| w == b"-----BEGIN") {
        let mut out = Vec::new();
        for item in CertificateDer::pem_slice_iter(bytes) {
            match item {
                Ok(cert) => out.push(cert),
                Err(_) => return Err("bad certificate PEM".to_owned()),
            }
        }
        Ok(out)
    } else if bytes.is_empty() {
        Ok(Vec::new())
    } else {
        Ok(vec![CertificateDer::from(bytes.to_vec())])
    }
}

/// A private key from PEM (PKCS#1, PKCS#8, SEC1, or an encrypted PKCS#8 block
/// opened with `passphrase`) or DER.
pub(crate) fn parse_key(bytes: &[u8], passphrase: Option<&str>) -> Result<PrivateKeyDer<'static>, (String, String)> {
    let text = String::from_utf8_lossy(bytes);
    if text.contains("-----BEGIN ENCRYPTED PRIVATE KEY-----") {
        let Some(pass) = passphrase else {
            return Err(bad_decrypt());
        };
        let body = pem_body(&text, "ENCRYPTED PRIVATE KEY").ok_or_else(no_start_line)?;
        let info = pkcs8::EncryptedPrivateKeyInfo::try_from(body.as_slice()).map_err(|_| no_start_line())?;
        let doc = info.decrypt(pass.as_bytes()).map_err(|_| bad_decrypt())?;
        return Ok(PrivateKeyDer::Pkcs8(doc.as_bytes().to_vec().into()));
    }
    if text.contains("Proc-Type: 4,ENCRYPTED") {
        // Legacy OpenSSL PEM encryption (`DEK-Info`) is not implemented.
        return Err(bad_decrypt());
    }
    if text.contains("-----BEGIN") {
        return PrivateKeyDer::from_pem_slice(bytes).map_err(|_| no_start_line());
    }
    PrivateKeyDer::try_from(bytes.to_vec()).map_err(|_| no_start_line())
}

fn no_start_line() -> (String, String) {
    (
        "ERR_OSSL_PEM_NO_START_LINE".to_owned(),
        "error:0480006C:PEM routines::no start line".to_owned(),
    )
}

fn bad_decrypt() -> (String, String) {
    (
        "ERR_OSSL_BAD_DECRYPT".to_owned(),
        "error:1C800064:Provider routines::bad decrypt".to_owned(),
    )
}

fn pem_body(text: &str, label: &str) -> Option<Vec<u8>> {
    let begin = format!("-----BEGIN {label}-----");
    let end = format!("-----END {label}-----");
    let start = text.find(&begin)? + begin.len();
    let stop = text[start..].find(&end)? + start;
    let b64: String = text[start..stop].chars().filter(|c| !c.is_whitespace()).collect();
    Some(base64::decode(&b64))
}

/// The suites `ciphers` names, as Node splits the list: the TLS 1.3 names
/// configure TLS 1.3, the rest is an OpenSSL TLS 1.2 list.
fn provider_for(options: &Options) -> Arc<CryptoProvider> {
    let mut provider = rustls_rustcrypto::provider();
    if let Some(list) = options.get("ciphers") {
        let wanted: Vec<&str> = list.split(':').map(str::trim).collect();
        // The list is in preference order.
        let named = |version: &'static rustls::SupportedProtocolVersion| -> Vec<_> {
            let of_version = || provider.cipher_suites.iter().copied().filter(move |s| s.version() == version);
            let mut kept = Vec::new();
            for name in &wanted {
                kept.extend(of_version().filter(|suite| {
                    let (openssl, standard, _) = cipher_names(suite.suite());
                    *name == openssl || *name == standard
                }));
            }
            // A list that names nothing rustls has (Node's corpus asks for CBC
            // and DHE suites, or for keywords) keeps the defaults rather than
            // making every handshake fail.
            if kept.is_empty() {
                kept.extend(of_version());
            }
            kept
        };
        let mut suites = named(&rustls::version::TLS13);
        suites.extend(named(&rustls::version::TLS12));
        provider.cipher_suites = suites;
    }
    // rustls offers the suites of a version the configuration excludes too, and
    // a server then takes the client for one that can use any certificate.
    if let Ok(versions) = versions_for(options) {
        provider.cipher_suites.retain(|suite| versions.contains(&suite.version()));
    }
    Arc::new(provider)
}

fn versions_for(options: &Options) -> Result<Vec<&'static rustls::SupportedProtocolVersion>, String> {
    let rank = |name: &str| -> i32 {
        match name {
            "TLSv1" => 10,
            "TLSv1.1" => 11,
            "TLSv1.2" => 12,
            "TLSv1.3" => 13,
            _ => 0,
        }
    };
    let mut min = options.get("minVersion").map(rank).unwrap_or(12);
    let mut max = options.get("maxVersion").map(rank).unwrap_or(13);
    // `configSecureContext`: a list with no TLS 1.3 suite turns TLS 1.3 off,
    // and one with nothing else turns TLS 1.2 off.
    if let Some(list) = options.get("ciphers") {
        let names = || list.split(':').map(str::trim).filter(|n| !n.is_empty());
        let has_tls13 = names().any(|n| n.starts_with("TLS_"));
        let has_others = names().any(|n| !n.starts_with("TLS_"));
        if !has_tls13 && has_others && max > 12 && min < 13 {
            max = 12;
        }
        if has_tls13 && !has_others && min < 13 && max > 12 {
            min = 13;
        }
    }
    let mut out = Vec::new();
    if min <= 12 && max >= 12 {
        out.push(&rustls::version::TLS12);
    }
    if min <= 13 && max >= 13 {
        out.push(&rustls::version::TLS13);
    }
    if out.is_empty() {
        return Err(fail("ERR_SSL_NO_PROTOCOLS_AVAILABLE", "error:0A0000BF:SSL routines::no protocols available"));
    }
    Ok(out)
}

fn roots_from(options: &Options) -> (RootCertStore, Vec<Vec<u8>>) {
    let (mut roots, mut raw) = if options.flag("bundledRoots") {
        bundled_roots().clone()
    } else {
        (RootCertStore::empty(), Vec::new())
    };
    for ca in options.all("ca") {
        if let Ok(certs) = parse_certs(&base64::decode(ca)) {
            for cert in certs {
                raw.push(cert.as_ref().to_vec());
                // A CA that webpki cannot use as an anchor (a v1 certificate)
                // is skipped rather than failing the whole store.
                let _ = roots.add(cert);
            }
        }
    }
    (roots, raw)
}

/// Mozilla's authorities, parsed once.
fn bundled_roots() -> &'static (RootCertStore, Vec<Vec<u8>>) {
    static ROOTS: std::sync::OnceLock<(RootCertStore, Vec<Vec<u8>>)> = std::sync::OnceLock::new();
    ROOTS.get_or_init(|| {
        let certs = webpki_root_certs::TLS_SERVER_ROOT_CERTS;
        let mut roots = RootCertStore::empty();
        roots.add_parsable_certificates(certs.iter().cloned());
        (roots, certs.iter().map(|cert| cert.as_ref().to_vec()).collect())
    })
}

fn alpn_from(options: &Options) -> Vec<Vec<u8>> {
    options
        .get("alpn")
        .map(|list| {
            list.split(GS)
                .filter(|s| !s.is_empty())
                .map(|s| base64::decode(s))
                .collect()
        })
        .unwrap_or_default()
}

fn certified_key(
    provider: &CryptoProvider,
    cert: &str,
    key: &str,
    passphrase: Option<&str>,
    authorities: &[Vec<u8>],
) -> Result<CertifiedKey, String> {
    let mut chain = parse_certs(&base64::decode(cert)).map_err(|m| fail("ERR_OSSL_PEM_NO_START_LINE", &m))?;
    let key = parse_key(&base64::decode(key), passphrase).map_err(|(c, m)| fail(&c, &m))?;
    if chain.is_empty() {
        return Err(fail("ERR_OSSL_PEM_NO_START_LINE", "error:0480006C:PEM routines::no start line"));
    }
    let key_der = key.secret_der().to_vec();
    let signing = provider
        .key_provider
        .load_private_key(key)
        .map_err(|_| fail("ERR_OSSL_UNSUPPORTED", "error:1E08010C:DECODER routines::unsupported"))?;
    if !x509::rsa_key_matches(chain[0].as_ref(), &key_der) {
        return Err(fail(
            "ERR_OSSL_X509_KEY_VALUES_MISMATCH",
            "error:05800074:x509 certificate routines::key values mismatch",
        ));
    }
    // OpenSSL completes a lone certificate with the authorities of its context.
    if chain.len() == 1 {
        while chain.len() < 10 {
            let last = chain[chain.len() - 1].as_ref();
            let Some(issuer) = x509::issuer_among(last, authorities.iter().map(Vec::as_slice)) else { break };
            let issuer = CertificateDer::from(issuer.to_vec());
            chain.push(issuer);
        }
    }
    let ck = CertifiedKey::new(chain, signing);
    Ok(ck)
}

/// Every certificate of the options with its private key. Certificates and
/// keys are listed apart and in any order (`key: [rsa, ec], cert: [ec, rsa]`),
/// so a certificate takes the key at its own position when that one fits, and
/// otherwise the first that does.
fn certified_keys(
    provider: &CryptoProvider,
    options: &Options,
    authorities: &[Vec<u8>],
) -> Result<Vec<Arc<CertifiedKey>>, String> {
    let certs: Vec<&str> = options.all("cert").collect();
    let keys: Vec<&str> = options.all("key").collect();
    let mut passphrases: Vec<Option<&str>> = options.all("keyPassphrase").map(Some).collect();
    passphrases.resize(keys.len(), options.get("passphrase"));
    let mut out = Vec::new();
    if keys.is_empty() {
        return Ok(out);
    }
    for (index, cert) in certs.iter().enumerate() {
        let own = index.min(keys.len() - 1);
        let fitting = std::iter::once(own)
            .chain((0..keys.len()).filter(|&i| i != own))
            .find(|&i| key_fits(cert, keys[i], passphrases[i]))
            .unwrap_or(own);
        out.push(Arc::new(certified_key(provider, cert, keys[fitting], passphrases[fitting], authorities)?));
    }
    Ok(out)
}

/// Whether the key can belong to the certificate at all (same algorithm, and
/// the same modulus for RSA).
fn key_fits(cert: &str, key: &str, passphrase: Option<&str>) -> bool {
    let Ok(chain) = parse_certs(&base64::decode(cert)) else { return false };
    let Ok(key) = parse_key(&base64::decode(key), passphrase) else { return false };
    let Some(leaf) = chain.first() else { return false };
    let key = key.secret_der();
    x509::is_rsa(leaf.as_ref()) == x509::is_rsa_key(key) && x509::rsa_key_matches(leaf.as_ref(), key)
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

/// The OpenSSL verdict for a chain, `None` when it verifies against `roots`.
fn verdict_for(
    provider: &CryptoProvider,
    roots: &RootCertStore,
    raw_roots: &[Vec<u8>],
    end_entity: &CertificateDer<'_>,
    intermediates: &[CertificateDer<'_>],
) -> Option<(String, String)> {
    // OpenSSL trusts a certificate that is itself in the CA list, which is how
    // a self-signed server certificate is accepted with `ca: [cert]`; webpki
    // would refuse it as an end entity.
    if raw_roots.iter().any(|r| r.as_slice() == end_entity.as_ref()) {
        return None;
    }
    let result = ParsedCertificate::try_from(end_entity).and_then(|parsed| {
        rustls::client::verify_server_cert_signed_by_trust_anchor(
            &parsed,
            roots,
            intermediates,
            UnixTime::now(),
            provider.signature_verification_algorithms.all,
        )
    });
    let error = match result {
        Ok(()) => return None,
        Err(e) => e,
    };
    if let Some(verdict) = verify_v1(provider, raw_roots, end_entity.as_ref(), intermediates) {
        return verdict;
    }
    let pair = |c: &str, m: &str| Some((c.to_owned(), m.to_owned()));
    match error {
        rustls::Error::InvalidCertificate(CertificateError::Expired)
        | rustls::Error::InvalidCertificate(CertificateError::ExpiredContext { .. }) => {
            pair("CERT_HAS_EXPIRED", "certificate has expired")
        }
        rustls::Error::InvalidCertificate(CertificateError::NotValidYet)
        | rustls::Error::InvalidCertificate(CertificateError::NotValidYetContext { .. }) => {
            pair("CERT_NOT_YET_VALID", "certificate is not yet valid")
        }
        rustls::Error::InvalidCertificate(CertificateError::BadSignature) => {
            pair("CERT_SIGNATURE_FAILURE", "certificate signature failure")
        }
        _ => {
            let leaf_self = x509::self_issued(end_entity.as_ref());
            if leaf_self && intermediates.is_empty() {
                pair("DEPTH_ZERO_SELF_SIGNED_CERT", "self-signed certificate")
            } else if intermediates
                .last()
                .map(|c| x509::self_issued(c.as_ref()))
                .unwrap_or(false)
            {
                pair("SELF_SIGNED_CERT_IN_CHAIN", "self-signed certificate in certificate chain")
            } else if intermediates.is_empty() {
                pair("UNABLE_TO_VERIFY_LEAF_SIGNATURE", "unable to verify the first certificate")
            } else {
                pair("UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "unable to get local issuer certificate")
            }
        }
    }
}

/// Whether the chain ends at a self-issued certificate the context trusts.
/// webpki takes any authority as an anchor; OpenSSL wants the root itself.
fn reaches_a_root(raw_roots: &[Vec<u8>], end_entity: &CertificateDer<'_>, intermediates: &[CertificateDer<'_>]) -> bool {
    let mut current = end_entity.as_ref();
    for _ in 0..16 {
        if x509::self_issued(current) {
            return raw_roots.iter().any(|root| root.as_slice() == current);
        }
        let trusted = raw_roots.iter().map(Vec::as_slice);
        let sent = intermediates.iter().map(|cert| cert.as_ref());
        match x509::issuer_among(current, trusted.chain(sent)) {
            Some(issuer) => current = issuer,
            None => return false,
        }
    }
    false
}

/// A handshake signature check that also accepts a certificate webpki will
/// not parse (an X.509 v1 certificate, which OpenSSL still accepts and Node's
/// fixtures include): on failure the key is read from the certificate here and
/// every algorithm the scheme maps to is tried.
fn verify_any(
    first: Result<HandshakeSignatureValid, rustls::Error>,
    provider: &CryptoProvider,
    message: &[u8],
    cert: &CertificateDer<'_>,
    dss: &DigitallySignedStruct,
) -> Result<HandshakeSignatureValid, rustls::Error> {
    let error = match first {
        Ok(valid) => return Ok(valid),
        Err(e) => e,
    };
    let Some(key) = x509::public_key_bits(cert.as_ref()) else {
        return Err(error);
    };
    let algs = provider
        .signature_verification_algorithms
        .mapping
        .iter()
        .filter(|(scheme, _)| *scheme == dss.scheme)
        .flat_map(|(_, algs)| algs.iter());
    for alg in algs {
        if alg.verify_signature(&key, message, dss.signature()).is_ok() {
            return Ok(HandshakeSignatureValid::assertion());
        }
    }
    Err(error)
}

/// OpenSSL-style chain check for a leaf webpki rejects outright (a v1
/// certificate): each certificate has to be signed by the next one and be
/// within its validity period, up to one the context trusts. Only a real
/// authority may stand in between; what the context lists is trusted as is.
///
/// Only for a chain with a v1 certificate at one of its ends, which is what
/// webpki cannot take: its refusal of any other chain (a constraint, a key
/// usage) stands.
fn verify_v1(
    provider: &CryptoProvider,
    raw_roots: &[Vec<u8>],
    leaf: &[u8],
    intermediates: &[CertificateDer<'_>],
) -> Option<Option<(String, String)>> {
    let now = UnixTime::now().as_secs() as i64;
    let verdict = |code: &str, text: &str| Some(Some((code.to_owned(), text.to_owned())));
    let mut current = leaf.to_vec();
    for _ in 0..16 {
        let (issuer, tbs, sig, from, to) = x509::signed_parts(&current)?;
        let signed_by = |candidate: &[u8]| {
            x509::subject_der(candidate).as_deref() == Some(issuer.as_slice())
                && x509::public_key_bits(candidate).is_some_and(|key| {
                    let algs = provider.signature_verification_algorithms.all;
                    algs.iter().any(|alg| alg.verify_signature(&key, &tbs, &sig).is_ok())
                })
        };
        let anchor = raw_roots.iter().find(|root| signed_by(root));
        let next = if let Some(root) = anchor {
            if !x509::is_v1(leaf) && !x509::is_v1(root) {
                return None;
            }
            None
        } else {
            let sent = intermediates.iter().map(|cert| cert.as_ref());
            Some(sent.filter(|cert| x509::is_authority(cert)).find(|cert| signed_by(cert))?.to_vec())
        };
        if now > to {
            return verdict("CERT_HAS_EXPIRED", "certificate has expired");
        }
        if now < from {
            return verdict("CERT_NOT_YET_VALID", "certificate is not yet valid");
        }
        match next {
            None => return Some(None),
            Some(issuer) => current = issuer,
        }
    }
    None
}

#[derive(Debug)]
struct Verifier {
    provider: Arc<CryptoProvider>,
    roots: RootCertStore,
    raw_roots: Vec<Vec<u8>>,
    /// `allowPartialTrustChain`: an intermediate in `ca` is trusted by itself.
    partial_chain: bool,
    verdict: Verdict,
    request: bool,
    hints: Vec<DistinguishedName>,
}

impl Verifier {
    fn record(&self, end_entity: &CertificateDer<'_>, intermediates: &[CertificateDer<'_>]) {
        let v = verdict_for(&self.provider, &self.roots, &self.raw_roots, end_entity, intermediates).or_else(|| {
            let complete = self.partial_chain || reaches_a_root(&self.raw_roots, end_entity, intermediates);
            (!complete).then(|| ("UNABLE_TO_GET_ISSUER_CERT".to_owned(), "unable to get issuer certificate".to_owned()))
        });
        *self.verdict.lock().unwrap_or_else(|p| p.into_inner()) = v;
    }
}

impl ServerCertVerifier for Verifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        self.record(end_entity, intermediates);
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_any(verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms), &self.provider, message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_any(verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms), &self.provider, message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

impl ClientCertVerifier for Verifier {
    fn offer_client_auth(&self) -> bool {
        self.request
    }

    fn client_auth_mandatory(&self) -> bool {
        false
    }

    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &self.hints
    }

    fn verify_client_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> Result<ClientCertVerified, rustls::Error> {
        self.record(end_entity, intermediates);
        Ok(ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_any(verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms), &self.provider, message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_any(verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms), &self.provider, message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

/// The server certificate resolver: a default key plus `addContext`-style
/// per-host-name keys (`*.example.com` wildcards included).
#[derive(Debug)]
struct Resolver {
    /// The context's own certificates, at most one per key algorithm in use.
    default: Vec<Arc<CertifiedKey>>,
    by_name: Vec<(String, Arc<CertifiedKey>)>,
}

fn name_matches(pattern: &str, name: &str) -> bool {
    let pattern = pattern.to_ascii_lowercase();
    let name = name.to_ascii_lowercase();
    if let Some(rest) = pattern.strip_prefix("*.") {
        return name
            .split_once('.')
            .map(|(_, tail)| tail == rest)
            .unwrap_or(false);
    }
    pattern == name
}

impl ResolvesServerCert for Resolver {
    fn resolve(&self, hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        if let Some(name) = hello.server_name() {
            // The last context added wins, as in Node's `addContext`.
            for (pattern, key) in self.by_name.iter().rev() {
                if name_matches(pattern, name) {
                    return Some(key.clone());
                }
            }
        }
        // The first certificate the client can verify a signature of.
        self.default
            .iter()
            .find(|key| key.key.choose_scheme(hello.signature_schemes()).is_some())
            .or(self.default.first())
            .cloned()
    }
}

// ---------------------------------------------------------------------------
// Session creation
// ---------------------------------------------------------------------------

fn new_session(is_server: bool, options: &Options) -> Result<Session, String> {
    let provider = provider_for(options);
    let versions = versions_for(options)?;
    let (roots, raw_roots) = roots_from(options);
    let verdict: Verdict = Arc::new(Mutex::new(None));
    let passphrase = options.get("passphrase");
    let alpn = alpn_from(options);

    let (conn, keylog, store, recheck) = if is_server {
        if options.flag("lazy") {
            let mut session = Session::new(None, verdict);
            session.accepting = Some(rustls::server::Acceptor::default());
            return Ok(session);
        }
        let mut session = Session::new(None, verdict);
        let config = server_config(options, &mut session)?;
        let conn = ServerConnection::new(Arc::new(config))
            .map_err(|e| fail("ERR_SSL_INTERNAL", &e.to_string()))?;
        session.conn = Some(Connection::Server(conn));
        return Ok(session);
    } else {
        let verifier = Arc::new(Verifier {
            provider: provider.clone(),
            hints: Vec::new(),
            roots,
            raw_roots: raw_roots.clone(),
            partial_chain: options.flag("partialChain"),
            verdict: verdict.clone(),
            request: false,
        });
        let builder = ClientConfig::builder_with_provider(provider.clone())
            .with_protocol_versions(&versions)
            .map_err(|e| fail("ERR_SSL_NO_PROTOCOLS_AVAILABLE", &e.to_string()))?
            .dangerous()
            .with_custom_certificate_verifier(verifier.clone());
        let mut config = match (options.get("cert"), options.get("key")) {
            (Some(c), Some(k)) => {
                let passphrase = options.get("keyPassphrase").or(passphrase);
                let ck = certified_key(&provider, c, k, passphrase, &raw_roots)?;
                builder
                    .with_client_auth_cert(ck.cert.clone(), parse_key(&base64::decode(k), passphrase).map_err(|(c, m)| fail(&c, &m))?)
                    .map_err(|e| fail("ERR_OSSL_UNSUPPORTED", &e.to_string()))?
            }
            _ => builder.with_no_client_auth(),
        };
        config.alpn_protocols = alpn;
        let servername = options.get("servername").unwrap_or("");
        // An empty or IP-literal name sends no SNI, as in Node.
        let name = match ServerName::try_from(servername.to_owned()) {
            Ok(name) if !servername.is_empty() => name,
            _ => ServerName::IpAddress(std::net::Ipv4Addr::new(127, 0, 0, 1).into()),
        };
        config.enable_sni = true;
        let keylog: Arc<resume::Lines> = Arc::default();
        config.key_log = keylog.clone();
        let mut checks: Arc<dyn ServerCertVerifier> = verifier.clone();
        let mut store = resume::Store::default();
        let mut recheck = None;
        if let Some(saved) = options.get("session").and_then(|id| resume::recall(&base64::decode(id))) {
            checks = saved.verifier.clone();
            config.dangerous().set_certificate_verifier(checks.clone());
            config.client_auth_cert_resolver = saved.creds.clone();
            store = resume::Store::offering(saved);
            recheck = Some(verifier);
        }
        let store = Arc::new(store);
        config.resumption = rustls::client::Resumption::store(store.clone());
        let resumption = ClientResume { store, verifier: checks, creds: config.client_auth_cert_resolver.clone() };
        let conn = ClientConnection::new(Arc::new(config), name)
            .map_err(|e| fail("ERR_SSL_INTERNAL", &e.to_string()))?;
        (Connection::Client(conn), keylog, resumption, recheck)
    };
    let mut session = Session::new(Some(conn), verdict);
    session.keylog = keylog;
    session.store = Some(store);
    session.recheck = recheck;
    Ok(session)
}

/// The server half of [`new_session`]'s configuration.
fn server_config(options: &Options, session: &mut Session) -> Result<ServerConfig, String> {
    let provider = provider_for(options);
    let versions = versions_for(options)?;
    let (roots, raw_roots) = roots_from(options);
    let passphrase = options.get("passphrase");
    let verifier = Arc::new(Verifier {
        provider: provider.clone(),
        // The bundled authorities would make a list of many kilobytes.
        hints: if options.flag("bundledRoots") { Vec::new() } else { roots.subjects() },
        roots,
        raw_roots: raw_roots.clone(),
        partial_chain: options.flag("partialChain"),
        verdict: session.verdict.clone(),
        request: options.flag("requestCert"),
    });
    session.recheck = Some(verifier.clone());
    let default = certified_keys(&provider, options, &raw_roots)?;
    let mut by_name = Vec::new();
    for entry in options.all("sni") {
        let parts: Vec<&str> = entry.split(GS).collect();
        if parts.len() == 3 {
            let ck = certified_key(&provider, parts[1], parts[2], passphrase, &raw_roots)?;
            by_name.push((parts[0].to_owned(), Arc::new(ck)));
        }
    }
    let builder = ServerConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(&versions)
        .map_err(|e| fail("ERR_SSL_NO_PROTOCOLS_AVAILABLE", &e.to_string()))?;
    let mut config = builder
        .with_client_cert_verifier(verifier)
        .with_cert_resolver(Arc::new(Resolver { default, by_name }));
    config.alpn_protocols = alpn_from(options);
    config.ignore_client_order = options.flag("honorCipherOrder");
    config.key_log = session.keylog.clone();
    // Without keys (a socket wrapped by hand, or tickets turned off) nothing is
    // offered to resume.
    config.send_tls13_tickets = 0;
    config.session_storage = Arc::new(rustls::server::NoServerSessionStorage {});
    if let Some(tickets) = options.get("ticketKeys").and_then(|keys| resume::Tickets::new(&base64::decode(keys))) {
        config.ticketer = Arc::new(tickets);
        config.send_tls13_tickets = 2;
    }
    Ok(config)
}

/// The `(code, message)` Node reports for a fatal rustls error.
fn error_pair(error: &rustls::Error) -> (String, String) {
    use rustls::AlertDescription as A;
    let alert = |name: &str, num: u32| {
        (
            format!("ERR_SSL_{}", name.to_ascii_uppercase().replace(' ', "_")),
            format!("error:0A000{num:03X}:SSL routines::{name}"),
        )
    };
    match error {
        rustls::Error::AlertReceived(desc) => {
            let (name, num) = match desc {
                A::HandshakeFailure => ("sslv3 alert handshake failure", 0x410),
                A::BadCertificate => ("sslv3 alert bad certificate", 0x412),
                A::CertificateUnknown => ("sslv3 alert certificate unknown", 0x416),
                A::UnknownCA => ("tlsv1 alert unknown ca", 0x418),
                A::ProtocolVersion => ("tlsv1 alert protocol version", 0x42E),
                A::NoApplicationProtocol => ("tlsv1 alert no application protocol", 0x478),
                A::CertificateRequired => ("tlsv13 alert certificate required", 0x474),
                A::DecryptError => ("tlsv1 alert decrypt error", 0x433),
                A::RecordOverflow => ("tlsv1 alert record overflow", 0x3FE),
                _ => ("tlsv1 alert internal error", 0x438),
            };
            alert(name, num)
        }
        rustls::Error::NoApplicationProtocol => alert("no application protocol", 0x0EB),
        rustls::Error::PeerIncompatible(_) => alert("no shared cipher", 0x0C1),
        // A record header that is not TLS (an HTTP reply, junk). OpenSSL 3.2+
        // -- the version the corpus is told it runs against -- checks the
        // length field first: over the maximum record size it is "packet
        // length too long" (`I was ...`), otherwise the bad version field is
        // "wrong version number" (a run of 0x2a bytes).
        rustls::Error::InvalidMessage(_) => {
            let header = FED_HEADER.with(|slot| *slot.borrow());
            let length = u16::from_be_bytes([header[3], header[4]]) as usize;
            if length > 16384 + 2048 {
                alert("packet length too long", 0x0C6)
            } else {
                alert("wrong version number", 0x10B)
            }
        }
        rustls::Error::General(m) if m.contains("no server certificate") => alert("no shared cipher", 0x0C1),
        other => {
            let text = other.to_string();
            if text.contains("certificate") && text.contains("chain") {
                alert("no shared cipher", 0x0C1)
            } else {
                ("ERR_SSL_SSL_HANDSHAKE_FAILURE".to_owned(), format!("error:0A000410:SSL routines::{text}"))
            }
        }
    }
}

/// Move every decrypted byte out of `conn`. rustls stops reading ciphertext
/// while its 16 KiB plaintext buffer is full, so a feed larger than that has to
/// come through here between packets or the rest of it is lost.
fn read_plain(conn: &mut Connection, plain: &mut Vec<u8>, eof: &mut bool) {
    let mut buf = [0u8; 16384];
    loop {
        match conn.reader().read(&mut buf) {
            Ok(0) => {
                *eof = true;
                return;
            }
            Ok(n) => plain.extend_from_slice(&buf[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return,
            Err(_) => {
                // Unexpected EOF without close_notify: treated as end.
                *eof = true;
                return;
            }
        }
    }
}

/// The poll record: `+ done US out US plain US eof US keylog US sessions`, the
/// last two lists joined by U+001D.
fn poll(session: &mut Session) -> String {
    if let Some((c, m)) = &session.failed {
        return fail(c, m);
    }
    let Some(conn) = session.conn.as_mut() else {
        // A lazy server session: `H` once the ClientHello is in, with the
        // requested name as a fifth field.
        if let Some(accepted) = &session.accepted {
            let name = accepted.client_hello().server_name().unwrap_or("").to_owned();
            // The protocols the client offers, for `ALPNCallback`.
            let alpn: Vec<String> = accepted
                .client_hello()
                .alpn()
                .map(|list| list.map(base64::encode).collect())
                .unwrap_or_default();
            return format!("+H{US}{US}{US}0{US}{name}{US}{}", alpn.join(&GS.to_string()));
        }
        return format!("+0{US}{US}{US}0");
    };
    read_plain(conn, &mut session.plain, &mut session.eof);
    let plain = std::mem::take(&mut session.plain);
    let mut out = Vec::new();
    while conn.wants_write() {
        if conn.write_tls(&mut out).is_err() {
            break;
        }
    }
    let done = !conn.is_handshaking();
    if done {
        if let Some(verifier) = session.recheck.take() {
            let resumed = conn.handshake_kind() == Some(rustls::HandshakeKind::Resumed);
            if resumed || matches!(conn, Connection::Client(_)) {
                if let Some([end_entity, intermediates @ ..]) = conn.peer_certificates() {
                    verifier.record(end_entity, intermediates);
                }
            }
        }
    }
    let keylog: Vec<String> = session.keylog.take().iter().map(|line| base64::encode(line.as_bytes())).collect();
    let sessions: Vec<String> = session
        .store
        .as_ref()
        .map(|s| s.store.collect(&s.verifier, &s.creds).iter().map(|id| base64::encode(id)).collect())
        .unwrap_or_default();
    format!(
        "+{}{US}{}{US}{}{US}{}{US}{}{US}{}",
        if done { "1" } else { "0" },
        base64::encode(&out),
        base64::encode(&plain),
        if session.eof { "1" } else { "0" },
        keylog.join(&GS.to_string()),
        sessions.join(&GS.to_string())
    )
}

/// Like [`poll`] after a fatal error, but still hands out the alert the
/// engine queued so the TS layer can send it before reporting.
fn fail_after(session: &mut Session, error: &rustls::Error) -> String {
    let mut out = Vec::new();
    if let Some(conn) = session.conn.as_mut() {
        while conn.wants_write() {
            if conn.write_tls(&mut out).is_err() {
                break;
            }
        }
    }
    let (code, message) = error_pair(error);
    session.failed = Some((code.clone(), message.clone()));
    crate::abi::fail_system("", &code, 0, &message);
    // The pending alert is returned through a separate call (`tlsTakeAlert`).
    ALERT.with(|slot| *slot.borrow_mut() = out);
    "-".to_owned()
}

thread_local! {
    static ALERT: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
    /// The first record header of the latest `tlsFeed` chunk, so a
    /// malformed-record error can be named the way OpenSSL names it.
    static FED_HEADER: std::cell::RefCell<[u8; 5]> = const { std::cell::RefCell::new([0; 5]) };
}

// ---------------------------------------------------------------------------
// Natives
// ---------------------------------------------------------------------------

macro_rules! str_arg {
    ($args:expr, $n:expr, $i:expr) => {
        match unsafe { arg_str($args, $n, $i) } {
            Ok(text) => text,
            Err(status) => return status,
        }
    };
}

/// `tlsSessionNew(isServer, options)` → `+<handle>`.
unsafe extern "C" fn session_new(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let is_server = unsafe { arg_bool(args, n, 0) };
    let options = Options::parse(str_arg!(args, n, 1));
    let payload = match new_session(is_server, &options) {
        Ok(session) => {
            let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
            with_sessions(|t| t.insert(handle, session));
            format!("+{handle}")
        }
        Err(failure) => failure,
    };
    unsafe { ret_str(out, &payload) }
}

/// `tlsCheckOptions(isServer, options)` → `+` or `-`: builds a session and
/// drops it, which is how `createSecureContext` reports a bad key at once.
unsafe extern "C" fn check_options(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let is_server = unsafe { arg_bool(args, n, 0) };
    let options = Options::parse(str_arg!(args, n, 1));
    let payload = match new_session(is_server, &options) {
        Ok(_) => "+".to_owned(),
        Err(failure) => failure,
    };
    unsafe { ret_str(out, &payload) }
}

/// `tlsFeed(handle, ciphertext)` → poll record. `ciphertext` is base64.
unsafe extern "C" fn feed(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let handle = unsafe { arg_i64(args, n, 0) };
    let bytes = base64::decode(str_arg!(args, n, 1));
    let payload = with_sessions(|t| {
        let Some(session) = t.get_mut(&handle) else {
            return fail("ERR_TLS_INVALID_STATE", "TLS session is closed");
        };
        if session.failed.is_some() {
            return poll(session);
        }
        feed_bytes(session, &bytes)
    });
    unsafe { ret_str(out, &payload) }
}

fn feed_bytes(session: &mut Session, bytes: &[u8]) -> String {
    if bytes.len() >= 5 {
        FED_HEADER.with(|slot| slot.borrow_mut().copy_from_slice(&bytes[..5]));
    }
    if session.accepted.is_some() {
        session.pending.extend_from_slice(bytes);
        return poll(session);
    }
    let mut cursor: &[u8] = bytes;
    if let Some(acceptor) = session.accepting.as_mut() {
        while !cursor.is_empty() {
            match acceptor.read_tls(&mut cursor) {
                Ok(0) | Err(_) => break,
                Ok(_) => {}
            }
        }
        return match acceptor.accept() {
            Ok(None) => poll(session),
            Ok(Some(accepted)) => {
                session.accepting = None;
                session.accepted = Some(accepted);
                poll(session)
            }
            Err((error, mut alert)) => {
                let mut out = Vec::new();
                let _ = alert.write(&mut out);
                session.accepting = None;
                let r = fail_after(session, &error);
                ALERT.with(|slot| *slot.borrow_mut() = out);
                r
            }
        };
    }
    let Some(conn) = session.conn.as_mut() else {
        return poll(session);
    };
    while !cursor.is_empty() {
        match conn.read_tls(&mut cursor) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => break,
        }
        if let Err(error) = conn.process_new_packets() {
            return fail_after(session, &error);
        }
        read_plain(conn, &mut session.plain, &mut session.eof);
    }
    poll(session)
}

/// `tlsServerAccept(handle, options)` → poll record: finish a lazy server
/// session's ClientHello with the context `options` describes (the one
/// `SNICallback` chose).
unsafe extern "C" fn server_accept(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let handle = unsafe { arg_i64(args, n, 0) };
    let options = Options::parse(str_arg!(args, n, 1));
    let payload = with_sessions(|t| {
        let Some(session) = t.get_mut(&handle) else {
            return fail("ERR_TLS_INVALID_STATE", "TLS session is closed");
        };
        let Some(accepted) = session.accepted.take() else {
            return poll(session);
        };
        let config = match server_config(&options, session) {
            Ok(config) => config,
            Err(failure) => return failure,
        };
        match accepted.into_connection(Arc::new(config)) {
            Ok(conn) => {
                session.conn = Some(Connection::Server(conn));
                let pending = std::mem::take(&mut session.pending);
                feed_bytes(session, &pending)
            }
            Err((error, mut alert)) => {
                let mut out = Vec::new();
                let _ = alert.write(&mut out);
                let r = fail_after(session, &error);
                ALERT.with(|slot| *slot.borrow_mut() = out);
                r
            }
        }
    });
    unsafe { ret_str(out, &payload) }
}

/// `tlsWrite(handle, plaintext)` → poll record.
unsafe extern "C" fn write(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let handle = unsafe { arg_i64(args, n, 0) };
    let bytes = base64::decode(str_arg!(args, n, 1));
    let payload = with_sessions(|t| {
        let Some(session) = t.get_mut(&handle) else {
            return fail("ERR_TLS_INVALID_STATE", "TLS session is closed");
        };
        if let Some(conn) = session.conn.as_mut() {
            // rustls buffers 64 KiB by default and takes no more than that of a
            // larger write; the socket's own queue is the backpressure here.
            match conn {
                Connection::Client(c) => c.set_buffer_limit(None),
                Connection::Server(c) => c.set_buffer_limit(None),
            }
            let _ = conn.writer().write_all(&bytes);
        }
        poll(session)
    });
    unsafe { ret_str(out, &payload) }
}

/// `tlsPoll(handle)` → poll record.
unsafe extern "C" fn poll_native(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let handle = unsafe { arg_i64(args, n, 0) };
    let payload = with_sessions(|t| match t.get_mut(&handle) {
        Some(session) => poll(session),
        None => fail("ERR_TLS_INVALID_STATE", "TLS session is closed"),
    });
    unsafe { ret_str(out, &payload) }
}

/// `tlsCloseNotify(handle)` → poll record carrying the `close_notify` alert.
unsafe extern "C" fn close_notify(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let handle = unsafe { arg_i64(args, n, 0) };
    let payload = with_sessions(|t| match t.get_mut(&handle) {
        Some(session) => {
            if let Some(conn) = session.conn.as_mut() {
                conn.send_close_notify();
            }
            poll(session)
        }
        None => fail("ERR_TLS_INVALID_STATE", "TLS session is closed"),
    });
    unsafe { ret_str(out, &payload) }
}

/// `tlsTakeAlert()` → base64 of the alert a failed `tlsFeed` left queued.
unsafe extern "C" fn take_alert(_: *const ZunValue, _: usize, out: *mut ZunValue) -> i32 {
    let bytes = ALERT.with(|slot| std::mem::take(&mut *slot.borrow_mut()));
    unsafe { ret_str(out, &base64::encode(&bytes)) }
}

/// `tlsFree(handle)` → `+`.
unsafe extern "C" fn free(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let handle = unsafe { arg_i64(args, n, 0) };
    with_sessions(|t| t.remove(&handle));
    unsafe { ret_str(out, "+") }
}

fn version_name(v: rustls::ProtocolVersion) -> &'static str {
    match v {
        rustls::ProtocolVersion::TLSv1_3 => "TLSv1.3",
        rustls::ProtocolVersion::TLSv1_2 => "TLSv1.2",
        rustls::ProtocolVersion::TLSv1_1 => "TLSv1.1",
        rustls::ProtocolVersion::TLSv1_0 => "TLSv1",
        _ => "unknown",
    }
}

/// `(OpenSSL name, IANA name, version that introduced it)`.
pub(crate) fn cipher_names(suite: rustls::CipherSuite) -> (&'static str, &'static str, &'static str) {
    use rustls::CipherSuite as C;
    match suite {
        C::TLS13_AES_256_GCM_SHA384 => ("TLS_AES_256_GCM_SHA384", "TLS_AES_256_GCM_SHA384", "TLSv1.3"),
        C::TLS13_AES_128_GCM_SHA256 => ("TLS_AES_128_GCM_SHA256", "TLS_AES_128_GCM_SHA256", "TLSv1.3"),
        C::TLS13_CHACHA20_POLY1305_SHA256 => ("TLS_CHACHA20_POLY1305_SHA256", "TLS_CHACHA20_POLY1305_SHA256", "TLSv1.3"),
        C::TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384 => ("ECDHE-ECDSA-AES256-GCM-SHA384", "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384", "TLSv1.2"),
        C::TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256 => ("ECDHE-ECDSA-AES128-GCM-SHA256", "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256", "TLSv1.2"),
        C::TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256 => ("ECDHE-ECDSA-CHACHA20-POLY1305", "TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256", "TLSv1.2"),
        C::TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384 => ("ECDHE-RSA-AES256-GCM-SHA384", "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384", "TLSv1.2"),
        C::TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256 => ("ECDHE-RSA-AES128-GCM-SHA256", "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256", "TLSv1.2"),
        C::TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256 => ("ECDHE-RSA-CHACHA20-POLY1305", "TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256", "TLSv1.2"),
        _ => ("unknown", "unknown", "unknown"),
    }
}

/// `tlsInfo(handle)` →
/// `+ protocol US cipher US standardName US cipherVersion US alpn(b64) US
/// servername US verifyCode US verifyMessage US peerChain(b64 GS ...) US
/// reused US keyExchangeGroup`.
unsafe extern "C" fn info(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let handle = unsafe { arg_i64(args, n, 0) };
    let payload = with_sessions(|t| {
        let Some(session) = t.get(&handle) else {
            return fail("ERR_TLS_INVALID_STATE", "TLS session is closed");
        };
        let Some(conn) = session.conn.as_ref() else {
            return fail("ERR_TLS_INVALID_STATE", "TLS handshake has not started");
        };
        let protocol = conn.protocol_version().map(version_name).unwrap_or("");
        let (cipher, standard, cver) = conn
            .negotiated_cipher_suite()
            .map(|s| cipher_names(s.suite()))
            .unwrap_or(("", "", ""));
        let alpn = conn.alpn_protocol().map(base64::encode).unwrap_or_default();
        let servername = match conn {
            Connection::Server(s) => s.server_name().unwrap_or("").to_owned(),
            Connection::Client(_) => String::new(),
        };
        let (vcode, vmsg) = session
            .verdict
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
            .unwrap_or_default();
        let chain: Vec<String> = conn
            .peer_certificates()
            .map(|certs| certs.iter().map(|c| base64::encode(c.as_ref())).collect())
            .unwrap_or_default();
        let chain = chain.join(&GS.to_string());
        let reused = if conn.handshake_kind() == Some(rustls::HandshakeKind::Resumed) { "1" } else { "0" };
        let group = conn.negotiated_key_exchange_group().map(|g| format!("{:?}", g.name())).unwrap_or_default();
        format!("+{protocol}{US}{cipher}{US}{standard}{US}{cver}{US}{alpn}{US}{servername}{US}{vcode}{US}{vmsg}{US}{chain}{US}{reused}{US}{group}")
    });
    unsafe { ret_str(out, &payload) }
}

/// `tlsExport(handle, length, label, context, hasContext)` → `+` the keying
/// material (RFC 5705).
unsafe extern "C" fn export(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let handle = unsafe { arg_i64(args, n, 0) };
    let length = unsafe { arg_i64(args, n, 1) };
    let label = str_arg!(args, n, 2);
    let context = base64::decode(str_arg!(args, n, 3));
    let has_context = unsafe { arg_bool(args, n, 4) };
    let payload = with_sessions(|t| {
        let conn = t.get(&handle).and_then(|session| session.conn.as_ref());
        let material = conn.and_then(|conn| {
            let out = vec![0u8; usize::try_from(length).ok()?];
            conn.export_keying_material(out, label.as_bytes(), has_context.then_some(&context[..])).ok()
        });
        match material {
            Some(bytes) => format!("+{}", base64::encode(&bytes)),
            None => fail("ERR_SSL_EXPORT_KEYING_MATERIAL", "Key material export failed"),
        }
    });
    unsafe { ret_str(out, &payload) }
}

/// `tlsTicketKeys()` → `+` 48 random bytes.
unsafe extern "C" fn ticket_keys(_: *const ZunValue, _: usize, out: *mut ZunValue) -> i32 {
    let payload = match resume::random::<48>() {
        Some(bytes) => format!("+{}", base64::encode(&bytes)),
        None => fail("ERR_CRYPTO_OPERATION_FAILED", "no random bytes"),
    };
    unsafe { ret_str(out, &payload) }
}

/// `tlsParseCert(der)` → the `getPeerCertificate()` record; see
/// [`x509::describe`].
unsafe extern "C" fn parse_cert(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let der = base64::decode(str_arg!(args, n, 0));
    let payload = match x509::describe(&der) {
        Some(text) => format!("+{text}"),
        None => fail("ERR_TLS_CERT", "unable to parse certificate"),
    };
    unsafe { ret_str(out, &payload) }
}

/// `tlsPemToDer(pem)` → `+ b64 GS b64 ...`: the certificates a PEM (or DER)
/// byte string holds, which is how `ca`/`cert` arrays are normalised.
unsafe extern "C" fn pem_to_der(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let bytes = base64::decode(str_arg!(args, n, 0));
    let payload = match parse_certs(&bytes) {
        Ok(certs) => {
            let parts: Vec<String> = certs.iter().map(|c| base64::encode(c.as_ref())).collect();
            format!("+{}", parts.join(&GS.to_string()))
        }
        Err(m) => fail("ERR_OSSL_PEM_NO_START_LINE", &m),
    };
    unsafe { ret_str(out, &payload) }
}

/// One certificate as PEM, 64 columns, with a final newline.
fn pem_certificate(der: &[u8]) -> String {
    let body = base64::encode(der);
    let mut out = String::from("-----BEGIN CERTIFICATE-----\n");
    for line in body.as_bytes().chunks(64) {
        out.push_str(std::str::from_utf8(line).unwrap_or_default());
        out.push('\n');
    }
    out.push_str("-----END CERTIFICATE-----\n");
    out
}

/// `tlsRootCertificates()` → `+ PEM GS PEM ...`, the bundled authorities.
unsafe extern "C" fn root_certificates(_: *const ZunValue, _: usize, out: *mut ZunValue) -> i32 {
    let list: Vec<String> = bundled_roots()
        .1
        .iter()
        .map(|der| pem_certificate(der).trim_end().to_owned())
        .collect();
    unsafe { ret_str(out, &format!("+{}", list.join(&GS.to_string()))) }
}

/// `tlsExtraCertificates(path)` → `+ PEM GS PEM ...`: what `NODE_EXTRA_CA_CERTS`
/// names.
unsafe extern "C" fn extra_certificates(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let path = str_arg!(args, n, 0);
    let payload = match std::fs::read(path) {
        Ok(bytes) => match parse_certs(&bytes) {
            Ok(certs) if !certs.is_empty() => {
                let list: Vec<String> = certs.iter().map(|der| pem_certificate(der.as_ref())).collect();
                format!("+{}", list.join(&GS.to_string()))
            }
            _ => fail("ERR_OSSL_PEM_NO_START_LINE", "error:0480006C:PEM routines::no start line"),
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fail("ENOENT", "error:80000002:system library::No such file or directory")
        }
        Err(error) => fail("EIO", &format!("error:80000000:system library::{error}")),
    };
    unsafe { ret_str(out, &payload) }
}

/// `tlsParsePfx(pfx, passphrase)` → `+ key(PKCS#8 DER, b64) US cert(DER, b64)
/// US other GS other ...`.
unsafe extern "C" fn parse_pfx(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    let file = base64::decode(str_arg!(args, n, 0));
    let passphrase = str_arg!(args, n, 1);
    let payload = match pkcs12::parse(&file, passphrase) {
        Ok(pfx) => {
            let others: Vec<String> = pfx.others.iter().map(|der| base64::encode(der)).collect();
            // With its intermediates, so that the whole chain is sent.
            let mut chain = pem_certificate(&pfx.certificate);
            let mut last = pfx.certificate.clone();
            while let Some(issuer) = x509::issuer_among(&last, pfx.others.iter().map(Vec::as_slice)) {
                if chain.len() > 1 << 20 || x509::self_issued(issuer) {
                    break;
                }
                chain.push_str(&pem_certificate(issuer));
                last = issuer.to_vec();
            }
            format!(
                "+{}{US}{}{US}{}",
                base64::encode(&pfx.key),
                base64::encode(chain.as_bytes()),
                others.join(&GS.to_string())
            )
        }
        Err(pkcs12::Pkcs12Error::Malformed) => fail("", "not enough data"),
        Err(pkcs12::Pkcs12Error::Mac) => fail("", "mac verify failure"),
        Err(pkcs12::Pkcs12Error::Unsupported) => fail("ERR_CRYPTO_UNSUPPORTED_OPERATION", "Unsupported PKCS12 PFX data"),
        Err(pkcs12::Pkcs12Error::NoKey) => fail("", "Unable to load private key from PFX data"),
        Err(pkcs12::Pkcs12Error::NoCertificate) => fail("", "Unable to load certificate from PFX data"),
    };
    unsafe { ret_str(out, &payload) }
}

pub(crate) const DESCRIPTORS: &[Descriptor] = &[
    Descriptor { key: b"tlsRootCertificates\0", params: &[], ret: Str, invoke: root_certificates },
    Descriptor { key: b"tlsExtraCertificates\0", params: &[Str], ret: Str, invoke: extra_certificates },
    Descriptor { key: b"tlsParsePfx\0", params: &[Str, Str], ret: Str, invoke: parse_pfx },
    Descriptor { key: b"tlsSessionNew\0", params: &[Bool, Str], ret: Str, invoke: session_new },
    Descriptor { key: b"tlsCheckOptions\0", params: &[Bool, Str], ret: Str, invoke: check_options },
    Descriptor { key: b"tlsFeed\0", params: &[I64, Str], ret: Str, invoke: feed },
    Descriptor { key: b"tlsServerAccept\0", params: &[I64, Str], ret: Str, invoke: server_accept },
    Descriptor { key: b"tlsWrite\0", params: &[I64, Str], ret: Str, invoke: write },
    Descriptor { key: b"tlsPoll\0", params: &[I64], ret: Str, invoke: poll_native },
    Descriptor { key: b"tlsCloseNotify\0", params: &[I64], ret: Str, invoke: close_notify },
    Descriptor { key: b"tlsTakeAlert\0", params: &[], ret: Str, invoke: take_alert },
    Descriptor { key: b"tlsFree\0", params: &[I64], ret: Str, invoke: free },
    Descriptor { key: b"tlsInfo\0", params: &[I64], ret: Str, invoke: info },
    Descriptor { key: b"tlsExport\0", params: &[I64, I64, Str, Str, Bool], ret: Str, invoke: export },
    Descriptor { key: b"tlsTicketKeys\0", params: &[], ret: Str, invoke: ticket_keys },
    Descriptor { key: b"tlsParseCert\0", params: &[Str], ret: Str, invoke: parse_cert },
    Descriptor { key: b"tlsPemToDer\0", params: &[Str], ret: Str, invoke: pem_to_der },
    Descriptor { key: b"tlsErrorCode\0", params: &[], ret: Str, invoke: crate::last_error_code },
    Descriptor { key: b"tlsErrorMessage\0", params: &[], ret: Str, invoke: crate::last_error_message },
];
