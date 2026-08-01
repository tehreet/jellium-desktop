//! Mini-window ("PiP") mode: shrink the window to a small always-on-top,
//! aspect-locked floating player during playback, restore on exit.
//!
//! On macOS / Windows / X11 mpv owns the window, so mpv properties do all
//! the work (`ontop`, `keepaspect-window`, `current-window-scale`). Wayland
//! owns its toplevel and reacts in `Platform::pip_changed` instead — the
//! hook fires on every transition regardless of backend.
//!
//! Video dimensions come from the observed `dwidth`/`dheight` cache in
//! [`crate::ingest`], never from a synchronous `mpv_get_property` — this
//! runs on the process main thread, where a sync read can deadlock against
//! the VO's `DispatchQueue.main.sync` on macOS.

use std::sync::atomic::{AtomicBool, Ordering};

use parking_lot::Mutex;

use jfn_mpv::api::{
    jfn_mpv_set_border, jfn_mpv_set_keepaspect_window, jfn_mpv_set_ontop, jfn_mpv_set_window_scale,
};

use crate::ingest_driver::jfn_playback_video_display_size;

static ACTIVE: AtomicBool = AtomicBool::new(false);
/// Window extent at PiP entry, restored on exit. Left in place when the
/// exit-time restore can't run (video already unloaded, no native resize
/// path) so the next video reconfig can still apply it; a new PiP entry
/// overwrites it.
static SAVED_EXTENT: Mutex<Option<jfn_platform_abi::WindowExtent>> = Mutex::new(None);
/// Whether the window was fullscreen at PiP entry; exit restores fullscreen
/// instead of applying a window scale (the fullscreen extent is the monitor,
/// not a meaningful windowed size).
static SAVED_FULLSCREEN: AtomicBool = AtomicBool::new(false);

pub fn jfn_pip_active() -> bool {
    ACTIVE.load(Ordering::Relaxed)
}

/// Enter or leave mini-window mode. Idempotent: a no-op when already in the
/// requested state.
pub fn jfn_pip_set(active: bool) {
    if active == ACTIVE.swap(active, Ordering::AcqRel) {
        return;
    }
    if active {
        let snapshot = jfn_platform_abi::get().window_source().snapshot();
        SAVED_FULLSCREEN.store(snapshot.fullscreen, Ordering::Relaxed);
        // A fullscreen extent is the monitor, not a restore target.
        *SAVED_EXTENT.lock() = if snapshot.fullscreen {
            None
        } else {
            snapshot.extent
        };
        if snapshot.fullscreen {
            jfn_platform_abi::get().set_fullscreen(false);
        }
        // Chromeless before the shrink so the titlebar never flashes at
        // mini size. On Wayland this is inert (the app owns its own
        // decorations there — acceptable; CSD-hiding on Wayland is
        // future work).
        jfn_mpv_set_border(false);
        jfn_mpv_set_keepaspect_window(true);
        jfn_mpv_set_ontop(true);
        apply_pip_scale();
    } else {
        jfn_mpv_set_border(true);
        jfn_mpv_set_ontop(false);
        jfn_mpv_set_keepaspect_window(false);
        if SAVED_FULLSCREEN.swap(false, Ordering::Relaxed) {
            jfn_platform_abi::get().set_fullscreen(true);
        } else {
            try_restore_saved_scale();
        }
    }
    jfn_platform_abi::get().pip_changed(active);
    eprintln!(
        "[playback] pip {}",
        if active { "entered" } else { "exited" }
    );
}

pub fn jfn_pip_toggle() {
    jfn_pip_set(!jfn_pip_active());
}

/// Re-apply the PiP (or deferred restore) size once video dimensions are
/// (re)available. Called from the mpv event path on `VIDEO_RECONFIG` and
/// `dwidth`/`dheight` updates — covers PiP toggled before the VO configured
/// (or with no video at all) and the exit-after-unload restore.
pub fn jfn_pip_reapply() {
    if jfn_pip_active() {
        apply_pip_scale();
        // Safe to re-fire: the Wayland backend's reactions are idempotent,
        // the others are no-ops.
        jfn_platform_abi::get().pip_changed(true);
    } else {
        try_restore_saved_scale();
    }
}

/// Size the window so the video is `pip_height` logical pixels tall. Skipped
/// (and later retried via [`jfn_pip_reapply`]) while no video is configured.
///
/// mpv's mac VO consumes `current-window-scale` in physical (backing)
/// pixels (`hidpi-window-scale` defaults to `no`), so the configured
/// logical height is converted with the observed `display-hidpi-scale`
/// first — otherwise the mini window comes out half-size on Retina.
fn apply_pip_scale() {
    if let Some((_, dh)) = jfn_playback_video_display_size()
        && let Some(scale) = scale_for_height(pip_target_physical_height(), dh)
    {
        jfn_mpv_set_window_scale(scale);
    }
}

/// The configured `pip_height` (logical pixels) in physical pixels, using
/// the observed `display-hidpi-scale` (1.0 when unknown).
fn pip_target_physical_height() -> i32 {
    let ds = crate::ingest_driver::jfn_playback_display_scale();
    let ds = if ds > 0.0 { ds } else { 1.0 };
    (f64::from(jfn_config::pip_height()) * ds).round() as i32
}

/// Restore the pre-PiP window extent. Consumes the saved value only when the
/// restore actually runs, so an exit while the video is unloaded leaves it
/// pending for the next reconfig.
///
/// The platform's native resize restores the full extent (a pre-PiP window
/// need not match the video's aspect); backends without one fall back to
/// mpv's `current-window-scale`, which restores the physical height but
/// snaps the width to the video's aspect.
fn try_restore_saved_scale() {
    let saved = *SAVED_EXTENT.lock();
    let Some(extent) = saved else { return };
    if jfn_platform_abi::get().set_window_logical_size(extent.logical()) {
        *SAVED_EXTENT.lock() = None;
        return;
    }
    if let Some((_, dh)) = jfn_playback_video_display_size()
        && let Some(scale) = scale_for_height(extent.physical().h, dh)
    {
        jfn_mpv_set_window_scale(scale);
        *SAVED_EXTENT.lock() = None;
    }
}

/// Pure core of the scale computation: the `current-window-scale` factor
/// that makes the video `target_h` physical pixels tall, or `None` when
/// either dimension is degenerate.
fn scale_for_height(target_h: i32, dh: i64) -> Option<f64> {
    if target_h <= 0 || dh <= 0 {
        return None;
    }
    Some(f64::from(target_h) / dh as f64)
}

#[cfg(test)]
mod tests {
    use super::scale_for_height;

    #[test]
    fn scale_is_target_over_display_height() {
        assert_eq!(scale_for_height(480, 1080), Some(480.0 / 1080.0));
        assert_eq!(scale_for_height(1080, 1080), Some(1.0));
    }

    #[test]
    fn degenerate_display_height_yields_none() {
        assert_eq!(scale_for_height(480, 0), None);
        assert_eq!(scale_for_height(480, -1), None);
    }

    #[test]
    fn nonpositive_target_yields_none() {
        assert_eq!(scale_for_height(0, 1080), None);
        assert_eq!(scale_for_height(-480, 1080), None);
    }
}
