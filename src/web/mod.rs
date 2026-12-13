//! `TextDecoder` for the encodings the engine's own one does not know: the
//! whole WHATWG table, through `encoding_rs`.

use std::cell::RefCell;
use std::collections::HashMap;

use encoding_rs::{Decoder, DecoderResult, Encoding};
use zun_abi::ZunValue;

use crate::abi::{arg_bool, arg_i64, arg_str, ret_str};
use crate::fs::base64;

thread_local! {
    /// Decoders in the middle of a stream (`decode(chunk, { stream: true })`).
    static OPEN: RefCell<HashMap<i64, Decoder>> = RefCell::new(HashMap::new());
    static NEXT: RefCell<i64> = const { RefCell::new(1) };
}

/// One step of a decoder; `None` for bytes a fatal one does not accept.
pub(crate) fn step(decoder: &mut Decoder, bytes: &[u8], fatal: bool, last: bool) -> Option<String> {
    let mut out = String::new();
    if !fatal {
        out.reserve(decoder.max_utf8_buffer_length(bytes.len())?);
        let _ = decoder.decode_to_string(bytes, &mut out, last);
        return Some(out);
    }
    out.reserve(decoder.max_utf8_buffer_length_without_replacement(bytes.len())?);
    match decoder.decode_to_string_without_replacement(bytes, &mut out, last) {
        (DecoderResult::InputEmpty, _) => Some(out),
        _ => None,
    }
}

pub(crate) fn open(label: &str, ignore_bom: bool) -> Option<Decoder> {
    let encoding = Encoding::for_label(label.as_bytes())?;
    Some(if ignore_bom {
        encoding.new_decoder_without_bom_handling()
    } else {
        encoding.new_decoder_with_bom_removal()
    })
}

/// `webDecode(id, label, fatal, ignoreBOM, base64, last)`.
///
/// Answers `<id>:<text>`, the id being 0 once the stream is over, or `E` for
/// bytes a fatal decoder does not accept and `U` for an unknown label. A NUL
/// cannot cross in a `Str`, so `\` and NUL are written `\\` and `\0`.
///
/// # Safety
/// The host passes `n` initialized values matching the descriptor and a
/// writable `Str` return.
pub(crate) unsafe extern "C" fn decode(args: *const ZunValue, n: usize, out: *mut ZunValue) -> i32 {
    // SAFETY: as documented above, for every argument.
    let (id, fatal, ignore_bom, last) =
        unsafe { (arg_i64(args, n, 0), arg_bool(args, n, 2), arg_bool(args, n, 3), arg_bool(args, n, 5)) };
    // SAFETY: as above.
    let (label, encoded) = match unsafe { (arg_str(args, n, 1), arg_str(args, n, 4)) } {
        (Ok(label), Ok(encoded)) => (label, encoded),
        (Err(status), _) | (_, Err(status)) => return status,
    };
    let bytes = base64::decode(encoded);
    let held = OPEN.with(|table| table.borrow_mut().remove(&id));
    let Some(mut decoder) = held.or_else(|| open(label, ignore_bom)) else {
        // SAFETY: `out` is a writable Str return.
        return unsafe { ret_str(out, "U") };
    };
    let Some(text) = step(&mut decoder, &bytes, fatal, last) else {
        // SAFETY: as above.
        return unsafe { ret_str(out, "E") };
    };
    let mut kept = 0;
    if !last {
        kept = if id != 0 { id } else { NEXT.with(|next| next.replace_with(|value| *value + 1)) };
        OPEN.with(|table| table.borrow_mut().insert(kept, decoder));
    }
    let text = text.replace('\\', "\\\\").replace('\0', "\\0");
    // SAFETY: as above.
    unsafe { ret_str(out, &format!("{kept}:{text}")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_character_split_between_chunks_is_kept() {
        let mut decoder = open("shift_jis", false).expect("a WHATWG label");
        let first = step(&mut decoder, &[0x93], false, false);
        let second = step(&mut decoder, &[0xfa], false, true);
        assert_eq!((first.as_deref(), second.as_deref()), (Some(""), Some("日")));
    }

    #[test]
    fn a_fatal_decoder_refuses_what_another_replaces() {
        let bytes = [0x81, 0x00];
        let mut lax = open("euc-kr", false).expect("a WHATWG label");
        assert!(step(&mut lax, &bytes, false, true).expect("replaced").contains('\u{fffd}'));
        let mut fatal = open("euc-kr", false).expect("a WHATWG label");
        assert_eq!(step(&mut fatal, &bytes, true, true), None);
    }
}
