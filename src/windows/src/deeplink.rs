//! Claiming `jellyfin://` with Windows.
//!
//! Windows has no bundle manifest to declare a URL scheme in — the claim is a
//! set of registry keys naming an absolute path to the executable that should
//! handle it. There is no installer to write them, and the path changes
//! whenever the build tree moves, so the app writes them itself at startup and
//! the claim is always current for the binary that is actually running.
//!
//! ```text
//! HKCU\Software\Classes\jellyfin
//!   (Default)                  = "URL:Jellyfin Protocol"
//!   URL Protocol               = ""
//!   DefaultIcon\(Default)      = "<exe>,0"
//!   shell\open\command\(Default) = "\"<exe>\" \"%1\""
//! ```
//!
//! Under `HKCU`, not `HKLM`: a per-user claim needs no elevation, and this is a
//! per-user app. Windows resolves `HKCU\Software\Classes` ahead of the machine
//! hive, so the claim wins for the user running it either way.
//!
//! The write is skipped when the keys already say exactly this, so the common
//! case — every launch after the first — touches nothing.

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, RegCloseKey,
    RegCreateKeyExW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
};

/// The scheme we claim. Matches `jfn_cef::deeplink`'s accepted scheme.
const SCHEME_KEY: &str = r"Software\Classes\jellyfin";
const DESCRIPTION: &str = "URL:Jellyfin Protocol";

/// Write the `jellyfin://` claim for the running executable, unless it is
/// already exactly what the registry says.
///
/// Best-effort: a rejected registry write costs deep links, not the app, so
/// every failure is logged and swallowed.
pub fn register_url_scheme() {
    let exe = match std::env::current_exe() {
        Ok(p) => p.to_string_lossy().into_owned(),
        Err(e) => {
            tracing::warn!(target: "Main", "deep link: cannot resolve own exe path: {e}");
            return;
        }
    };

    let command = format!("\"{exe}\" \"%1\"");
    let icon = format!("{exe},0");

    let command_key = format!(r"{SCHEME_KEY}\shell\open\command");
    if read_default(&command_key).as_deref() == Some(command.as_str()) {
        // Already ours, pointing at this exact binary.
        return;
    }

    let writes = [
        (SCHEME_KEY.to_string(), None, DESCRIPTION.to_string()),
        // The presence of `URL Protocol` — not its value — is what marks the
        // key as a URL scheme handler.
        (SCHEME_KEY.to_string(), Some("URL Protocol"), String::new()),
        (format!(r"{SCHEME_KEY}\DefaultIcon"), None, icon),
        (command_key, None, command),
    ];

    for (key, value_name, data) in writes {
        if let Err(code) = write_string(&key, value_name, &data) {
            tracing::warn!(
                target: "Main",
                "deep link: registering jellyfin:// failed at HKCU\\{key} (error {code})"
            );
            return;
        }
    }

    tracing::info!(target: "Main", "deep link: registered jellyfin:// -> {exe}");
}

/// Read a key's default value, if the key exists and holds a string.
fn read_default(subkey: &str) -> Option<String> {
    let mut key: HKEY = std::ptr::null_mut();
    let rc = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            wide(subkey).as_ptr(),
            0,
            KEY_READ,
            &mut key,
        )
    };
    if rc != ERROR_SUCCESS {
        return None;
    }

    let mut size: u32 = 0;
    let mut kind: u32 = 0;
    let rc = unsafe {
        RegQueryValueExW(
            key,
            std::ptr::null(),
            std::ptr::null_mut(),
            &mut kind,
            std::ptr::null_mut(),
            &mut size,
        )
    };
    if rc != ERROR_SUCCESS || kind != REG_SZ || size == 0 {
        unsafe { RegCloseKey(key) };
        return None;
    }

    // `size` is bytes; the value is UTF-16 and may or may not be NUL-terminated.
    let mut buf = vec![0u16; size as usize / 2 + 1];
    let mut size_out = size;
    let rc = unsafe {
        RegQueryValueExW(
            key,
            std::ptr::null(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            buf.as_mut_ptr().cast(),
            &mut size_out,
        )
    };
    unsafe { RegCloseKey(key) };
    if rc != ERROR_SUCCESS {
        return None;
    }

    let len = (size_out as usize / 2).min(buf.len());
    let value = &buf[..len];
    let value = match value.iter().position(|&c| c == 0) {
        Some(end) => &value[..end],
        None => value,
    };
    Some(String::from_utf16_lossy(value))
}

/// Create `subkey` if needed and set a string value on it (`None` = default).
fn write_string(subkey: &str, value_name: Option<&str>, data: &str) -> Result<(), u32> {
    let mut key: HKEY = std::ptr::null_mut();
    let rc = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            wide(subkey).as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            std::ptr::null(),
            &mut key,
            std::ptr::null_mut(),
        )
    };
    if rc != ERROR_SUCCESS {
        return Err(rc);
    }

    let name = value_name.map(wide);
    let name_ptr = name.as_ref().map_or(std::ptr::null(), |n| n.as_ptr());
    let value = wide(data);
    // Byte count including the terminating NUL, as RegSetValueExW expects.
    let bytes = value.len() * 2;

    let rc = unsafe {
        RegSetValueExW(
            key,
            name_ptr,
            0,
            REG_SZ,
            value.as_ptr().cast(),
            bytes as u32,
        )
    };
    unsafe { RegCloseKey(key) };

    if rc == ERROR_SUCCESS { Ok(()) } else { Err(rc) }
}

/// NUL-terminated UTF-16, as every `*W` registry entry point wants.
fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}
