//! Native application menu. Every custom item is forwarded to the frontend
//! as a `menu` event carrying the item id, so the webview owns the behavior.

use tauri::menu::{Menu, MenuBuilder, MenuEvent, MenuItem, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Runtime};

fn item<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    accelerator: &str,
) -> tauri::Result<MenuItem<R>> {
    MenuItemBuilder::with_id(id, text)
        .accelerator(accelerator)
        .build(app)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    // Quit goes through the frontend so it can ask about unsaved changes.
    let quit = item(app, "quit", "Quit Fractal Editor", "CmdOrCtrl+Q")?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "new", "New File", "CmdOrCtrl+N")?)
        .separator()
        .item(&item(app, "open", "Open…", "CmdOrCtrl+O")?)
        .item(&item(app, "open-folder", "Open Folder…", "CmdOrCtrl+Alt+O")?)
        .separator()
        .item(&item(app, "save", "Save", "CmdOrCtrl+S")?)
        .item(&item(app, "save-as", "Save As…", "CmdOrCtrl+Shift+S")?)
        .separator()
        .close_window();
    #[cfg(not(target_os = "macos"))]
    let file = file.separator().item(&quit);

    // Undo/redo are custom so they drive CodeMirror's history even when
    // the editor isn't focused; clipboard items use the native responders.
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item(app, "undo", "Undo", "CmdOrCtrl+Z")?)
        .item(&item(app, "redo", "Redo", "CmdOrCtrl+Shift+Z")?)
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&item(app, "find", "Find…", "CmdOrCtrl+F")?)
        .item(&item(app, "find-next", "Find Next", "CmdOrCtrl+G")?)
        .item(&item(app, "find-previous", "Find Previous", "CmdOrCtrl+Shift+G")?)
        .separator()
        .item(&item(app, "goto-line", "Go to Line…", "CmdOrCtrl+L")?);

    let view = SubmenuBuilder::new(app, "View")
        .item(&item(app, "toggle-sidebar", "Toggle Navigator", "CmdOrCtrl+0")?)
        .separator()
        .fullscreen();

    let window = SubmenuBuilder::new(app, "Window").minimize().maximize();

    let mut menu = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    {
        let app_menu = SubmenuBuilder::new(app, "Fractal Editor")
            .about(None)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .item(&quit)
            .build()?;
        menu = menu.item(&app_menu);
    }
    menu.item(&file.build()?)
        .item(&edit.build()?)
        .item(&view.build()?)
        .item(&window.build()?)
        .build()
}

pub fn forward<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let _ = app.emit("menu", event.id().as_ref());
}
