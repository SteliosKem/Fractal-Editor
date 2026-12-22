mod agent;
mod backdrop;
mod commands;
mod conversations;
mod debugger;
mod env;
mod fractal;
mod fractal_packages;
mod fractal_project;
mod fractal_symbols;
mod git;
mod history;
mod menu;
mod open;
mod project;
mod recovery;
mod search;
mod settings;
mod terminal;
mod text;
mod watch;
mod workspace;

use tauri::{Listener, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Windows / Linux: opening a file while the app runs starts a second
    // process; hand its paths to this one instead (macOS does this itself).
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        open::queue(
            app,
            open::paths_from(argv.into_iter().skip(1), std::path::Path::new(&cwd)),
        );
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        // Size, position and maximized only: the frame comes from the config
        // (none on Windows), and a remembered one would put the native title
        // bar back over the page's.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        - tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .manage(open::PendingOpens::default())
        .manage(workspace::Workspace::default())
        .manage(terminal::Terminals::default())
        .manage(agent::Agents::default())
        .manage(debugger::Debugger::default());
    // Windows draws its menu in the page's title bar (see menu_tree).
    #[cfg(not(windows))]
    let app = app.menu(menu::build);
    let app = app
        .on_menu_event(menu::forward)
        .on_window_event(|window, event| {
            // The settings window must not outlive the editor (it would keep the app running).
            if matches!(event, tauri::WindowEvent::Destroyed)
                && window.label() == "main"
                && let Some(settings) = window
                    .app_handle()
                    .get_webview_window(settings::SETTINGS_WINDOW)
            {
                let _ = settings.close();
            }
        })
        .setup(|app| {
            app.manage(watch::FileWatcher::new(app.handle().clone())?);
            app.manage(conversations::Conversations::new(
                app.path().app_data_dir()?.join("conversations"),
            )?);
            app.manage(recovery::Recovery::new(
                app.path().app_data_dir()?.join("recovery"),
            )?);
            app.manage(history::History::new(
                app.path().app_data_dir()?.join("history"),
            ));
            let handle = app.handle().clone();
            std::thread::spawn(move || handle.state::<history::History>().prune());
            app.manage(settings::SettingsStore::new(
                app.handle().clone(),
                app.path().app_config_dir()?,
            )?);
            #[cfg(windows)]
            app.manage(menu::DetachedMenu(menu::build(app.handle())?));
            // The user's key bindings, now and whenever settings change.
            let bindings = app
                .state::<settings::SettingsStore>()
                .current()
                .key_bindings;
            menu::apply_key_bindings(app.handle(), &bindings);
            let handle = app.handle().clone();
            let applied = std::sync::Mutex::new(bindings);
            app.listen_any("settings-changed", move |event| {
                let Ok(settings) = serde_json::from_str::<settings::Settings>(event.payload())
                else {
                    return;
                };
                let mut applied = applied.lock().unwrap();
                if *applied != settings.key_bindings {
                    menu::apply_key_bindings(&handle, &settings.key_bindings);
                    *applied = settings.key_bindings;
                }
            });
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                let kind = app
                    .state::<settings::SettingsStore>()
                    .current()
                    .window_backdrop;
                backdrop::apply(&window, kind);
            }
            env::warm_up();
            open::queue(app.handle(), open::paths_from_args());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            backdrop::set_window_backdrop,
            commands::fs::read_file,
            commands::fs::write_file,
            commands::fs::read_image,
            commands::fs::open_url,
            commands::fs::watch_files,
            workspace::set_workspace,
            workspace::list_dir,
            search::quick_open,
            search::workspace_files,
            search::search_workspace,
            search::cancel_search,
            search::replace_in_text,
            search::replace_in_files,
            settings::get_settings,
            settings::update_settings,
            settings::open_settings_window,
            fractal::check_fractal,
            fractal::fractal_explore,
            fractal_project::fractal_project,
            debugger::debug_start,
            debugger::debug_request,
            debugger::debug_stop,
            debugger::debug_permission,
            fractal_project::check_fractal_project,
            fractal::find_fractal_compiler,
            fractal::fractal_std_library,
            fractal_packages::fractal_packages,
            fractal_packages::fractal_packages_change,
            fractal::fractal_explain,
            fractal_project::fractal_project_set_std,
            fractal_project::fractal_project_configure,
            fractal::fractal_build_dir,
            fractal::fractal_clean_build,
            terminal::terminal_spawn,
            agent::agent_find,
            agent::agent_start,
            agent::agent_send,
            agent::agent_stop,
            agent::agent_read_image,
            settings::user_snippets,
            git::git_status,
            git::git_head_text,
            git::git_stage,
            git::git_unstage,
            git::git_discard,
            git::git_commit,
            git::git_init,
            git::git_sync,
            git::git_branches,
            git::git_switch,
            git::git_create_branch,
            git::git_delete_branch,
            git::git_rename_branch,
            git::git_tags,
            git::git_create_tag,
            git::git_delete_tag,
            git::git_push_tag,
            git::git_checkout_detached,
            git::git_previous_branch,
            git::git_merge,
            git::git_rebase,
            git::git_cherry_pick,
            git::git_revert,
            git::git_stashes,
            git::git_stash_push,
            git::git_stash_action,
            git::git_log,
            git::git_commit_files,
            git::git_file_at,
            git::git_blame,
            git::git_operation,
            git::git_operation_action,
            project::create_project,
            project::suggest_project_name,
            project::default_project_location,
            conversations::conversations_list,
            conversations::conversation_load,
            conversations::conversation_save,
            conversations::conversation_delete,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_kill,
            commands::fs::file_size,
            commands::fs::create_file,
            commands::fs::create_folder,
            commands::fs::rename_path,
            commands::fs::move_path,
            commands::fs::trash_path,
            commands::fs::reveal_path,
            open::take_pending_opens,
            open::open_dropped,
            menu::set_recent_files,
            menu::menu_commands,
            menu::menu_tree,
            history::history_add,
            history::history_versions,
            history::history_text,
            recovery::write_snapshot,
            recovery::delete_snapshot,
            recovery::list_recovered,
            recovery::discard_recovered,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| match event {
        // Clean exit: unsaved changes were saved or deliberately discarded.
        tauri::RunEvent::Exit => {
            handle.state::<recovery::Recovery>().cleanup();
            handle.state::<terminal::Terminals>().kill_all();
            handle.state::<agent::Agents>().kill_all();
        }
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
