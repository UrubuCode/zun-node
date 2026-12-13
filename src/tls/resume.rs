//! Session resumption and the key log: what rustls keeps in its configuration
//! and Node keeps in JavaScript.
//!
//! A configuration here lives as long as one connection, so nothing rustls
//! would remember in it survives. On the server the state is the ticket: it is
//! sealed with the server's 48 `ticketKeys` (name, HMAC-SHA-256 and AES-128-CBC
//! keys, 16 bytes each, as OpenSSL lays a ticket out), so every connection of a
//! server, and every server given the same keys, opens it. On the client rustls
//! gives no way to write a session out as bytes: the session stays in
//! [`SESSIONS`], and the `Buffer` JavaScript holds is the 32 random bytes it is
//! filed under. Such a `Buffer` means nothing to another process.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};

use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use rustls::client::danger::ServerCertVerifier;
use rustls::client::{ClientSessionStore, ResolvesClientCert, Tls12ClientSessionValue, Tls13ClientSessionValue};
use rustls::pki_types::ServerName;
use rustls::server::ProducesTickets;
use rustls::{KeyLog, NamedGroup};

use super::pkcs12::hmac;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|p| p.into_inner())
}

pub(super) fn random<const N: usize>() -> Option<[u8; N]> {
    let mut out = [0u8; N];
    getrandom::getrandom(&mut out).ok()?;
    Some(out)
}

// ---------------------------------------------------------------------------
// Tickets (server)
// ---------------------------------------------------------------------------

pub(super) struct Tickets {
    name: [u8; 16],
    mac: [u8; 16],
    aes: [u8; 16],
}

impl Tickets {
    pub(super) fn new(keys: &[u8]) -> Option<Tickets> {
        if keys.len() != 48 {
            return None;
        }
        let part = |at: usize| <[u8; 16]>::try_from(&keys[at..at + 16]).ok();
        Some(Tickets { name: part(0)?, mac: part(16)?, aes: part(32)? })
    }
}

// The keys stay out of any log.
impl fmt::Debug for Tickets {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Tickets")
    }
}

impl ProducesTickets for Tickets {
    fn enabled(&self) -> bool {
        true
    }

    /// OpenSSL's default session timeout, in seconds.
    fn lifetime(&self) -> u32 {
        7200
    }

    /// `name | iv | ciphertext | HMAC of all before it`.
    fn encrypt(&self, plain: &[u8]) -> Option<Vec<u8>> {
        let iv = random::<16>()?;
        let sealed = cbc::Encryptor::<aes::Aes128>::new(&self.aes.into(), &iv.into())
            .encrypt_padded_vec_mut::<Pkcs7>(plain);
        let mut out = [&self.name[..], &iv[..], &sealed[..]].concat();
        let tag = hmac::<sha2::Sha256>(&self.mac, &out, 64);
        out.extend_from_slice(&tag);
        Some(out)
    }

    fn decrypt(&self, ticket: &[u8]) -> Option<Vec<u8>> {
        let (body, tag) = ticket.split_at(ticket.len().checked_sub(32)?);
        if body.len() < 48 || body[..16] != self.name {
            return None;
        }
        let expected = hmac::<sha2::Sha256>(&self.mac, body, 64);
        // Every byte is looked at, so the time says nothing about the tag.
        if expected.iter().zip(tag).fold(0, |diff, (a, b)| diff | (a ^ b)) != 0 {
            return None;
        }
        let iv = <[u8; 16]>::try_from(&body[16..32]).ok()?;
        cbc::Decryptor::<aes::Aes128>::new(&self.aes.into(), &iv.into())
            .decrypt_padded_vec_mut::<Pkcs7>(&body[32..])
            .ok()
    }
}

// ---------------------------------------------------------------------------
// Sessions (client)
// ---------------------------------------------------------------------------

enum Value {
    Tls12(Tls12ClientSessionValue),
    Tls13(Tls13ClientSessionValue),
}

/// A session with the two objects rustls wants to see again before it resumes
/// it (it compares them by address).
pub(super) struct Saved {
    value: Value,
    pub(super) verifier: Arc<dyn ServerCertVerifier>,
    pub(super) creds: Arc<dyn ResolvesClientCert>,
}

/// How many sessions are kept; the oldest goes first.
const KEPT: usize = 1024;

#[derive(Default)]
struct Sessions {
    by_id: HashMap<[u8; 32], Saved>,
    order: VecDeque<[u8; 32]>,
}

static SESSIONS: Mutex<Option<Sessions>> = Mutex::new(None);

fn file(saved: Saved) -> Option<[u8; 32]> {
    let id = random::<32>()?;
    let mut guard = lock(&SESSIONS);
    let sessions = guard.get_or_insert_with(Sessions::default);
    sessions.by_id.insert(id, saved);
    sessions.order.push_back(id);
    while sessions.order.len() > KEPT {
        if let Some(oldest) = sessions.order.pop_front() {
            sessions.by_id.remove(&oldest);
        }
    }
    Some(id)
}

/// The session filed under `id`. A TLS 1.3 ticket is for one use (RFC 8446,
/// C.4) and leaves the table; a TLS 1.2 session stays.
pub(super) fn recall(id: &[u8]) -> Option<Saved> {
    let id = <[u8; 32]>::try_from(id).ok()?;
    let mut guard = lock(&SESSIONS);
    let sessions = guard.as_mut()?;
    if let Value::Tls12(value) = &sessions.by_id.get(&id)?.value {
        let saved = &sessions.by_id[&id];
        return Some(Saved {
            value: Value::Tls12(value.clone()),
            verifier: saved.verifier.clone(),
            creds: saved.creds.clone(),
        });
    }
    sessions.order.retain(|other| *other != id);
    sessions.by_id.remove(&id)
}

/// The store of one client connection: the session it was given, and the ones
/// the server handed out since.
#[derive(Default)]
pub(super) struct Store {
    given: Mutex<Option<Value>>,
    received: Mutex<Vec<Value>>,
}

impl fmt::Debug for Store {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Store")
    }
}

impl Store {
    pub(super) fn offering(saved: Saved) -> Store {
        Store { given: Mutex::new(Some(saved.value)), received: Mutex::default() }
    }

    /// Files what arrived since the last call and answers the names.
    pub(super) fn collect(
        &self,
        verifier: &Arc<dyn ServerCertVerifier>,
        creds: &Arc<dyn ResolvesClientCert>,
    ) -> Vec<[u8; 32]> {
        let values = std::mem::take(&mut *lock(&self.received));
        values
            .into_iter()
            .filter_map(|value| file(Saved { value, verifier: verifier.clone(), creds: creds.clone() }))
            .collect()
    }
}

impl ClientSessionStore for Store {
    fn set_kx_hint(&self, _: ServerName<'static>, _: NamedGroup) {}

    fn kx_hint(&self, _: &ServerName<'_>) -> Option<NamedGroup> {
        None
    }

    fn set_tls12_session(&self, _: ServerName<'static>, value: Tls12ClientSessionValue) {
        lock(&self.received).push(Value::Tls12(value));
    }

    fn tls12_session(&self, _: &ServerName<'_>) -> Option<Tls12ClientSessionValue> {
        match &*lock(&self.given) {
            Some(Value::Tls12(value)) => Some(value.clone()),
            _ => None,
        }
    }

    fn remove_tls12_session(&self, _: &ServerName<'static>) {
        *lock(&self.given) = None;
    }

    fn insert_tls13_ticket(&self, _: ServerName<'static>, value: Tls13ClientSessionValue) {
        lock(&self.received).push(Value::Tls13(value));
    }

    fn take_tls13_ticket(&self, _: &ServerName<'static>) -> Option<Tls13ClientSessionValue> {
        let mut given = lock(&self.given);
        match given.take() {
            Some(Value::Tls13(value)) => Some(value),
            other => {
                *given = other;
                None
            }
        }
    }
}

// ---------------------------------------------------------------------------
// The key log
// ---------------------------------------------------------------------------

/// The lines of `'keylog'`, held until the next poll.
#[derive(Default)]
pub(super) struct Lines(Mutex<Vec<String>>);

impl fmt::Debug for Lines {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Lines")
    }
}

impl Lines {
    pub(super) fn take(&self) -> Vec<String> {
        std::mem::take(&mut *lock(&self.0))
    }
}

impl KeyLog for Lines {
    fn log(&self, label: &str, client_random: &[u8], secret: &[u8]) {
        let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        lock(&self.0).push(format!("{label} {} {}\n", hex(client_random), hex(secret)));
    }
}
