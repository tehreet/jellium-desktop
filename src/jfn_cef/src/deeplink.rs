//! `jellyfin://` deep-link handling.
//!
//! Platform front-ends receive a deep link in a platform-specific way — macOS
//! gets a `kAEGetURL` Apple event, Windows gets it in argv via a registered
//! protocol handler — and hand the raw string here. This module owns the
//! translation to a real web URL and the navigation, so that logic exists once.
//!
//! # Link shape
//!
//! ```text
//! jellyfin://syncplay/join?groupId=<id>&itemId=<id>
//!   -> <server_url>/web/#/syncplay/join?groupId=<id>&itemId=<id>
//! ```
//!
//! Everything after `jellyfin://` becomes the hash route. The web client uses a
//! hash router (`createHashRouter`), so a fresh load of `…/web/#/<route>` is
//! served by the single static `index.html` and React Router takes it from
//! there — the server never sees the fragment.
//!
//! # Why the host is never taken from the link
//!
//! The target origin is ALWAYS the configured `server_url`; the link only
//! supplies the route. A hostile `jellyfin://` link therefore cannot point the
//! browser at another origin — the worst it can do is request a route that does
//! not exist, which the web client handles as any other bad route.
//!
//! # Cold start
//!
//! When the app is launched *by* a deep link, the platform delivers it before
//! the main browser exists. `dispatch` parks it in `PENDING` and
//! [`set_main_layer`] replays it once the browser has been created.

// `set_main_layer` takes the layer pointer from the app's startup path; the
// safety contract is that boundary's, matching business_overlay/browsers.
#![allow(clippy::not_unsafe_ptr_arg_deref)]

use parking_lot::Mutex;
use std::sync::Arc;

use crate::client::{Inner, JfnCefLayer, jfn_cef_layer_inner};

/// The only scheme accepted. Matched case-insensitively: the OS may normalise
/// scheme case, and RFC 3986 defines schemes as case-insensitive anyway.
const SCHEME: &str = "jellyfin://";

/// A deep link that arrived before the main browser existed.
static PENDING: Mutex<Option<String>> = Mutex::new(None);

/// The main browser, for the life of the process.
///
/// Deliberately NOT reusing `business_overlay`'s handle: that one lives in the
/// overlay's `INSTANCE`, which its BeforeClose callback clears when the
/// server-picker overlay dismisses — moments into a normal session. Navigating
/// through it worked only during startup and silently deferred forever after.
static MAIN_LAYER: Mutex<Option<Arc<Inner>>> = Mutex::new(None);

/// Translate a `jellyfin://` deep link into an absolute web URL.
///
/// Returns `None` if `link` is not a `jellyfin://` URL or if no server has been
/// configured yet (first run, before the setup overlay is completed) — in both
/// cases there is nothing sensible to navigate to.
pub fn resolve(link: &str) -> Option<String> {
    let rest = strip_scheme(link)?;

    let server = jfn_config::server_url();
    let server = server.trim_end_matches('/');
    if server.is_empty() {
        return None;
    }

    // Leading slashes would produce `…/web/#//route`, which the hash router
    // treats as a different (and wrong) path.
    let route = rest.trim_start_matches('/');

    Some(format!("{server}/web/#/{route}"))
}

/// Case-insensitively strip the `jellyfin://` prefix, returning the remainder.
fn strip_scheme(link: &str) -> Option<&str> {
    let head = link.get(..SCHEME.len())?;
    if head.eq_ignore_ascii_case(SCHEME) {
        link.get(SCHEME.len()..)
    } else {
        None
    }
}

/// Handle a deep link: navigate the main browser now, or park it for
/// [`set_main_layer`] if the browser does not exist yet (cold start).
///
/// Safe to call from any thread and at any point in startup.
pub fn dispatch(link: &str) {
    let Some(url) = resolve(link) else {
        jfn_logging::log(
            jfn_logging::CATEGORY_CEF,
            jfn_logging::LEVEL_INFO,
            &format!("DeepLink: ignoring unusable link {link}"),
        );
        return;
    };

    if navigate(&url) {
        jfn_logging::log(
            jfn_logging::CATEGORY_CEF,
            jfn_logging::LEVEL_INFO,
            &format!("DeepLink: navigated to {url}"),
        );
    } else {
        // Browser not up yet — replayed by set_main_layer().
        jfn_logging::log(
            jfn_logging::CATEGORY_CEF,
            jfn_logging::LEVEL_INFO,
            &format!("DeepLink: deferring {url} until the browser exists"),
        );
        *PENDING.lock() = Some(url);
    }
}

/// Navigate the main browser, if it exists yet.
fn navigate(url: &str) -> bool {
    let Some(ml) = MAIN_LAYER.lock().as_ref().map(Arc::clone) else {
        return false;
    };
    ml.load_url(url);
    true
}

/// Record the main browser and replay any link that arrived before it existed.
///
/// Called once, immediately after the main browser is created. The replay is a
/// no-op unless the app was launched *by* a deep link.
pub fn set_main_layer(main_layer: *mut JfnCefLayer) {
    if main_layer.is_null() {
        return;
    }
    let inner = unsafe { jfn_cef_layer_inner(main_layer) };
    *MAIN_LAYER.lock() = Some(inner);

    let Some(url) = PENDING.lock().take() else {
        return;
    };
    jfn_logging::log(
        jfn_logging::CATEGORY_CEF,
        jfn_logging::LEVEL_INFO,
        &format!("DeepLink: replaying deferred {url}"),
    );
    navigate(&url);
}

#[cfg(test)]
mod tests {
    use super::strip_scheme;

    #[test]
    fn strips_scheme_case_insensitively() {
        assert_eq!(
            strip_scheme("jellyfin://syncplay/join"),
            Some("syncplay/join")
        );
        assert_eq!(
            strip_scheme("JELLYFIN://syncplay/join"),
            Some("syncplay/join")
        );
    }

    #[test]
    fn rejects_other_schemes() {
        assert_eq!(strip_scheme("https://example.com"), None);
        assert_eq!(strip_scheme("jelly://x"), None);
        // Shorter than the scheme itself must not panic on slicing.
        assert_eq!(strip_scheme("jf:"), None);
        assert_eq!(strip_scheme(""), None);
    }

    #[test]
    fn keeps_query_string_with_the_route() {
        assert_eq!(
            strip_scheme("jellyfin://syncplay/join?groupId=a&itemId=b"),
            Some("syncplay/join?groupId=a&itemId=b")
        );
    }
}
