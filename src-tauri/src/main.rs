#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use tauri::Manager;

#[cfg(target_os = "windows")]
mod portable {
    use std::{fs, process::Command, thread, time::Duration};

    const BOOTSTRAPPER: &[u8] = include_bytes!("../vendor/MicrosoftEdgeWebview2Setup.exe");

    fn ensure_runtime(
        installed: impl Fn() -> bool,
        provision: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        if installed() {
            return Ok(());
        }
        let attempt = provision();
        if installed() {
            return Ok(());
        }
        attempt.and(Err(
            "WebView2 尚未就绪。请连接网络后重新打开 CityWalk。".into()
        ))
    }

    pub fn prepare() -> Result<(), String> {
        let installed = || tauri::webview_version().is_ok_and(|v| !v.is_empty());
        ensure_runtime(installed, || {
            // Only the signed Evergreen bootstrapper travels with the app. Its
            // normal Microsoft progress window is visible during first use.
            let stage = tempfile::Builder::new()
                .prefix("CityWalk-")
                .tempdir()
                .map_err(|e| e.to_string())?;
            let setup = stage.path().join("MicrosoftEdgeWebview2Setup.exe");
            fs::write(&setup, BOOTSTRAPPER).map_err(|e| e.to_string())?;
            let status = Command::new(&setup)
                .arg("/install")
                .status()
                .map_err(|e| format!("无法启动 WebView2 准备程序。{e}"))?;
            for _ in 0..12 {
                if installed() {
                    return Ok(());
                }
                thread::sleep(Duration::from_millis(250));
            }
            Err(format!("微软 WebView2 准备程序已结束（{status}）。请确认可以连接微软服务后重新打开 CityWalk。"))
        })
    }

    #[cfg(test)]
    mod tests {
        use super::ensure_runtime;
        use std::cell::Cell;
        #[test]
        fn available_runtime_stays_offline() {
            assert!(ensure_runtime(|| true, || panic!("unexpected network setup")).is_ok());
        }
        #[test]
        fn missing_runtime_is_rechecked_after_setup() {
            let ready = Cell::new(false);
            assert!(ensure_runtime(
                || ready.get(),
                || {
                    ready.set(true);
                    Ok(())
                }
            )
            .is_ok());
            assert!(ensure_runtime(|| false, || Err("offline".into())).is_err());
            assert!(ensure_runtime(|| false, || Ok(())).is_err());
        }
    }
    pub fn report(error: &str) {
        #[link(name = "user32")]
        extern "system" {
            fn MessageBoxW(hwnd: isize, text: *const u16, title: *const u16, flags: u32) -> i32;
        }
        let text: Vec<u16> = error.encode_utf16().chain(Some(0)).collect();
        let title: Vec<u16> = "CityWalk".encode_utf16().chain(Some(0)).collect();
        unsafe {
            MessageBoxW(0, text.as_ptr(), title.as_ptr(), 0x10);
        }
    }
}
fn main() {
    #[cfg(target_os = "windows")]
    if let Err(error) = portable::prepare() {
        portable::report(&error);
        return;
    }
    let app = tauri::Builder::default()
        .setup(|app| {
            let window = app.get_webview_window("main").unwrap();
            if cfg!(debug_assertions) && std::env::var("CITYWALK_WINDOWED").as_deref() == Ok("1") {
                window.set_fullscreen(false)?
            }
            window.show()?;
            Ok(())
        })
        .run(tauri::generate_context!());
    if let Err(e) = app {
        #[cfg(target_os = "windows")]
        portable::report(&e.to_string());
    }
}
