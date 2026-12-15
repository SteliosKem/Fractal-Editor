mod commands;
mod menu;
mod open;
mod recovery;
mod search;
mod text;
mod watch;
mod workspace;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(open::PendingOpens::default())
        .manage(workspace::Workspace::default())
        .menu(menu::build)
        .on_menu_event(menu::forward)
        .setup(|app| {
            app.manage(watch::FileWatcher::new(app.handle().clone())?);
            app.manage(recovery::Recovery::new(
                app.path().app_data_dir()?.join("recovery"),
            )?);
            open::queue(app.handle(), open::paths_from_args());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::fs::read_file,
            commands::fs::write_file,
            commands::fs::watch_files,
            workspace::set_workspace,
            workspace::list_dir,
            search::quick_open,
            search::search_workspace,
            search::cancel_search,
            open::take_pending_opens,
            menu::set_recent_files,
            recovery::write_snapshot,
            recovery::delete_snapshot,
            recovery::list_recovered,
            recovery::discard_recovered,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| match event {
        // Clean exit: unsaved changes were saved or deliberately discarded.
        tauri::RunEvent::Exit => handle.state::<recovery::Recovery>().cleanup(),
        // Finder "Open With…", drag onto the Dock icon, file associations.
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => {
            open::queue(
                handle,
                urls.into_iter().filter_map(|u| u.to_file_path().ok()),
            );
        }
        _ => {}
    });
}
