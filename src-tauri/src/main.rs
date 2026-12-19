#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod feeds;

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let window = &app.config().app.windows[0];
            tauri::WebviewWindowBuilder::from_config(app, window)?
                .on_navigation(|url| {
                    matches!(
                        (url.scheme(), url.host_str()),
                        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
                    )
                })
                // Open original articles outside the privileged reader. Never
                // create another webview or register an unrestricted opener IPC.
                .on_new_window(|url, _| {
                    if matches!(url.scheme(), "http" | "https")
                        && url.username().is_empty()
                        && url.password().is_none()
                    {
                        if let Err(e) = webbrowser::open(url.as_str()) {
                            eprintln!("Could not open the system browser: {e}");
                        }
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![feeds::fetch_feed])
        .run(tauri::generate_context!())
        .expect("Could not start Sideband Desktop");
}
