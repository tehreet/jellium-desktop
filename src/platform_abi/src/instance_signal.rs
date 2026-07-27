//! Wire format for the single-instance hand-off.
//!
//! A second launch never becomes a second app: it hands what it knows to the
//! instance already running and exits. That hand-off carries two optional
//! things — the desktop activation token the running instance needs in order to
//! legally raise its window, and a `jellyfin://` deep link the launch was asked
//! to open.
//!
//! The encoding lives here, alone, because two transports carry it (an AF_UNIX
//! socket on unix, a named pipe on Windows). A format that drifts between them
//! fails only at runtime, on one OS, inside a hand-off that is awkward to watch
//! — so both ends call the same [`encode`] / [`decode`] pair, and the tests
//! below are the specification.
//!
//! ```text
//! raise[ <activation-token>]\n
//! [open <deep-link>\n]
//! ```
//!
//! Line 1 is the verb and, when the sender has one, the activation token. Line
//! 2 is present only when the launch carried a deep link. Keeping `raise` first
//! and unchanged means a link hand-off is also an activation: the running
//! instance raises for exactly the same reason it always did, and navigating is
//! the extra.

/// Largest hand-off we will read. A signal is one short verb plus a URL; this
/// is generous for the longest deep link that could reasonably be minted, and
/// bounds the fixed buffer both transports read into.
pub const MAX_SIGNAL_LEN: usize = 4096;

const VERB: &str = "raise";
const LINK_VERB: &str = "open ";

/// What a second launch handed to the instance already running.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct InstanceSignal {
    /// Desktop activation token, or empty when the sender had none (always on
    /// Windows and macOS; on Linux only outside a Wayland activation).
    pub activation_token: String,
    /// The `jellyfin://` link the second launch was asked to open, if any.
    pub deep_link: Option<String>,
}

/// Encode a hand-off.
///
/// A field containing a newline would forge a line of the protocol, so such a
/// field is dropped rather than sent: a token or link that malformed cannot be
/// acted on anyway, and dropping it still delivers the raise.
pub fn encode(activation_token: &str, deep_link: Option<&str>) -> Vec<u8> {
    let mut out = String::with_capacity(64);
    out.push_str(VERB);
    if !activation_token.is_empty() && is_single_line(activation_token) {
        out.push(' ');
        out.push_str(activation_token);
    }
    out.push('\n');

    if let Some(link) = deep_link.filter(|l| !l.is_empty() && is_single_line(l)) {
        out.push_str(LINK_VERB);
        out.push_str(link);
        out.push('\n');
    }
    out.into_bytes()
}

/// Decode a hand-off, or `None` if these bytes are not one.
///
/// Anything after the two known lines is ignored rather than rejected, so an
/// older instance reading a newer signal still raises.
pub fn decode(bytes: &[u8]) -> Option<InstanceSignal> {
    // A non-UTF-8 signal is not one we wrote; lossy-decoding it would invent a
    // token or link out of damaged bytes.
    let text = std::str::from_utf8(bytes).ok()?;
    let mut lines = text.lines();

    let first = lines.next()?;
    let activation_token = match first.strip_prefix(VERB) {
        // `raise` alone, or `raise <token>`. Anything else (`raiser`, a
        // different verb) is not this protocol.
        Some("") => String::new(),
        Some(rest) => rest.strip_prefix(' ')?.to_string(),
        None => return None,
    };

    let deep_link = lines
        .find_map(|l| l.strip_prefix(LINK_VERB))
        .filter(|l| !l.is_empty())
        .map(str::to_string);

    Some(InstanceSignal {
        activation_token,
        deep_link,
    })
}

fn is_single_line(s: &str) -> bool {
    !s.contains('\n') && !s.contains('\r')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roundtrip(token: &str, link: Option<&str>) -> InstanceSignal {
        decode(&encode(token, link)).expect("encode output must decode")
    }

    #[test]
    fn bare_raise() {
        let sig = roundtrip("", None);
        assert_eq!(sig.activation_token, "");
        assert_eq!(sig.deep_link, None);
    }

    #[test]
    fn token_only() {
        let sig = roundtrip("tok-123", None);
        assert_eq!(sig.activation_token, "tok-123");
        assert_eq!(sig.deep_link, None);
    }

    #[test]
    fn link_only() {
        let sig = roundtrip("", Some("jellyfin://home"));
        assert_eq!(sig.activation_token, "");
        assert_eq!(sig.deep_link.as_deref(), Some("jellyfin://home"));
    }

    #[test]
    fn token_and_link() {
        let link = "jellyfin://syncplay/join?groupId=a&itemId=b";
        let sig = roundtrip("tok-123", Some(link));
        assert_eq!(sig.activation_token, "tok-123");
        assert_eq!(sig.deep_link.as_deref(), Some(link));
    }

    /// The query string is the payload of a SyncPlay invite; losing `&itemId`
    /// to a split would join the group at the wrong item.
    #[test]
    fn link_keeps_full_query_string() {
        let link = "jellyfin://syncplay/join?groupId=36chars&itemId=32chars&extra=1";
        assert_eq!(roundtrip("", Some(link)).deep_link.as_deref(), Some(link));
    }

    /// The pre-deep-link wire format, which is exactly what `encode` still
    /// emits for a plain raise.
    #[test]
    fn decodes_legacy_raise_forms() {
        assert_eq!(decode(b"raise\n").unwrap(), InstanceSignal::default());
        assert_eq!(decode(b"raise tok\n").unwrap().activation_token, "tok");
        // No trailing newline — `lines()` still yields the verb.
        assert_eq!(decode(b"raise").unwrap(), InstanceSignal::default());
    }

    #[test]
    fn rejects_foreign_messages() {
        assert!(decode(b"").is_none());
        assert!(decode(b"open jellyfin://home\n").is_none());
        assert!(decode(b"raiser\n").is_none());
        assert!(decode(b"quit\n").is_none());
        // Invalid UTF-8 must not panic or half-parse.
        assert!(decode(&[0xff, 0xfe, 0xfd]).is_none());
    }

    /// An unknown trailing line is ignored, so a newer sender still raises an
    /// older instance instead of being dropped whole.
    #[test]
    fn ignores_unknown_trailing_lines() {
        let sig = decode(b"raise tok\nfuture thing\nopen jellyfin://home\n").unwrap();
        assert_eq!(sig.activation_token, "tok");
        assert_eq!(sig.deep_link.as_deref(), Some("jellyfin://home"));
    }

    /// A newline in either field would forge a protocol line; the field is
    /// dropped and the raise still goes through.
    #[test]
    fn newline_bearing_fields_are_dropped_not_forged() {
        let sig = roundtrip("tok\nopen jellyfin://evil", None);
        assert_eq!(sig.activation_token, "");
        assert_eq!(sig.deep_link, None);

        let sig = roundtrip("", Some("jellyfin://a\nopen jellyfin://evil"));
        assert_eq!(sig.deep_link, None);
    }

    #[test]
    fn empty_link_is_absent_not_empty() {
        assert_eq!(roundtrip("", Some("")).deep_link, None);
        assert_eq!(decode(b"raise\nopen \n").unwrap().deep_link, None);
    }

    #[test]
    fn signal_fits_the_read_buffer() {
        let link = format!("jellyfin://syncplay/join?groupId={}", "a".repeat(256));
        assert!(encode("tok", Some(&link)).len() < MAX_SIGNAL_LEN);
    }
}
