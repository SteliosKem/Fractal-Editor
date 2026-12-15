mod commands;
mod menu;
mod open;
mod text;
mod watch;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(open::PendingOpens::default())
        .menu(menu::build)
        .on_menu_event(menu::forward)
        .setup(|app| {
            app.manage(watch::FileWatcher::new(app.handle().clone())?);
            open::queue(app.handle(), open::paths_from_args());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::fs::read_file,
            commands::fs::write_file,
            commands::fs::watch_file,
            commands::fs::list_dir,
            open::take_pending_opens,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|_handle, event| match event {
        // Finder "Open With…", drag onto the Dock icon, file associations.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => {
            open::queue(_handle, urls.into_iter().filter_map(|u| u.to_file_path().ok()));
        }
        _ => {}
    });
}
