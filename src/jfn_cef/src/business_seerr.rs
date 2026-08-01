//! SeerrBrowser business logic.
//!
//! Persistent requests layer stacked over the main web browser. Created
//! lazily on the first toggle, then only shown/hidden — the Seerr SPA
//! stays warm so switching is instant. mpv playback below is deliberately
//! untouched; Seerr's opaque page simply covers it.

use cef::rc::Rc;
use cef::{ImplTask, Task, ThreadId, WrapTask, currently_on, post_task, wrap_task};
use parking_lot::Mutex;
use std::os::raw::c_void;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::browsers::{jfn_browsers_create, jfn_browsers_set_active};
use crate::client::{
    Inner, jfn_cef_layer_create, jfn_cef_layer_inner, jfn_cef_layer_set_name,
    jfn_cef_layer_set_visible,
};
use crate::ipc::BrowserMessage;

struct SeerrState {
    layer: Arc<Inner>,
    visible: bool,
    /// URL the layer last loaded; compared against the live setting on
    /// every show so config edits take effect without a restart.
    url: String,
}

static INSTANCE: Mutex<Option<SeerrState>> = Mutex::new(None);

wrap_task! {
    struct ToggleTask {}
    impl Task {
        fn execute(&self) {
            jfn_seerr_toggle();
        }
    }
}

/// Entry point. Layer/registry ops are TID_UI-only, but the Windows input
/// thread reaches here through BrowserBridge — re-post and return when off
/// the CEF UI thread.
pub fn jfn_seerr_toggle() {
    if currently_on(ThreadId::UI) == 0 {
        let mut task = ToggleTask::new();
        let _ = post_task(ThreadId::UI, Some(&mut task));
        return;
    }

    let url = jfn_config::seerr_url();
    if url.is_empty() {
        static WARNED: AtomicBool = AtomicBool::new(false);
        if !WARNED.swap(true, Ordering::AcqRel) {
            jfn_logging::log(
                jfn_logging::CATEGORY_CEF,
                jfn_logging::LEVEL_INFO,
                "Seerr: toggle ignored — seerrUrl is empty",
            );
        }
        return;
    }

    enum Step {
        Create,
        Show(Arc<Inner>, Option<String>),
        Hide(Arc<Inner>),
    }

    // Decide under lock, act after the lock drops: the CEF calls below can
    // re-enter this module through the created callback.
    let step = {
        let mut g = INSTANCE.lock();
        match g.as_mut() {
            None => Step::Create,
            Some(st) if st.visible => {
                st.visible = false;
                Step::Hide(Arc::clone(&st.layer))
            }
            Some(st) => {
                st.visible = true;
                let reload = (st.url != url).then(|| {
                    st.url = url.clone();
                    url.clone()
                });
                Step::Show(Arc::clone(&st.layer), reload)
            }
        }
    };

    match step {
        Step::Create => create(&url),
        Step::Show(inner, reload) => {
            if let Some(u) = reload {
                inner.load_url(&u);
            }
            let p = inner.layer_ptr();
            if !p.is_null() {
                unsafe { jfn_cef_layer_set_visible(p, true) };
                jfn_browsers_set_active(p);
            }
        }
        Step::Hide(inner) => {
            let p = inner.layer_ptr();
            if !p.is_null() {
                unsafe { jfn_cef_layer_set_visible(p, false) };
            }
            activate_main_layer();
        }
    }
}

/// React to a live `seerrUrl` settings change: tell the web layer's
/// requests button, then retarget or hide the existing layer.
pub fn notify_seerr_url_changed() {
    let url = jfn_config::seerr_url();

    if let Some(ml) = crate::business_web::main_layer_arc() {
        let escaped = serde_json::to_string(&url).unwrap_or_else(|_| "\"\"".to_string());
        ml.exec_js(&format!(
            "window._onSeerrUrlChanged && window._onSeerrUrlChanged({escaped});"
        ));
    }

    let mut reload = None;
    let mut hide = None;
    {
        let mut g = INSTANCE.lock();
        if let Some(st) = g.as_mut() {
            if url.is_empty() {
                if st.visible {
                    st.visible = false;
                    hide = Some(Arc::clone(&st.layer));
                }
            } else if st.url != url {
                st.url = url.clone();
                reload = Some(Arc::clone(&st.layer));
            }
        }
    }
    if let Some(inner) = reload {
        inner.load_url(&url);
    }
    if let Some(inner) = hide {
        let p = inner.layer_ptr();
        if !p.is_null() {
            unsafe { jfn_cef_layer_set_visible(p, false) };
        }
        activate_main_layer();
    }
}

fn activate_main_layer() {
    let Some(ml) = crate::business_web::main_layer_arc() else {
        return;
    };
    let p = ml.layer_ptr();
    if !p.is_null() {
        jfn_browsers_set_active(p);
    }
}

fn create(url: &str) {
    let kind = c"seerr";
    let layer = unsafe { jfn_browsers_create(kind.as_ptr()) };
    if layer.is_null() {
        return;
    }

    let name = c"seerr";
    unsafe { jfn_cef_layer_set_name(layer, name.as_ptr()) };

    let l = unsafe { &*layer };
    let inner = unsafe { jfn_cef_layer_inner(layer) };

    // setCreatedCallback — claim input only if the module still says
    // visible (a fast double-toggle can hide the layer mid-create).
    let inner_for_created = Arc::clone(&inner);
    l.set_created_callback_rust(Some(Box::new(move |_browser_raw: *mut c_void| {
        if !INSTANCE.lock().as_ref().is_some_and(|st| st.visible) {
            return;
        }
        let p = inner_for_created.layer_ptr();
        if !p.is_null() {
            jfn_browsers_set_active(p);
        }
    })));

    l.set_message_handler_rust(Some(Box::new(handle_message)));

    l.set_context_menu_builder_rust(Some(crate::app_menu::build_closure()));
    l.set_context_menu_dispatcher_rust(Some(crate::app_menu::dispatch_closure()));

    // BeforeClose: reset the module state so an OS-level close of the
    // browser recreates the layer cleanly on the next toggle.
    l.set_before_close_callback_rust(Some(Box::new(|| {
        *INSTANCE.lock() = None;
    })));

    *INSTANCE.lock() = Some(SeerrState {
        layer: Arc::clone(&inner),
        visible: true,
        url: url.to_string(),
    });

    unsafe {
        jfn_cef_layer_set_visible(layer, true);
        jfn_cef_layer_create(layer, url.as_ptr() as *const _, url.len());
    }
}

fn handle_message(message: BrowserMessage) -> bool {
    match message.name() {
        "seerrToggle" => {
            jfn_seerr_toggle();
            true
        }
        _ => false,
    }
}
