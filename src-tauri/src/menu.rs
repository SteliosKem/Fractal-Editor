//! Native application menu. Every custom item is forwarded to the frontend
//! as a `menu` event carrying the item id, so the webview owns the behavior.

use serde::Deserialize;
use tauri::menu::{
    Menu, MenuBuilder, MenuEvent, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu,
    SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

/// Xcode's ⌃⌘J on macOS; F12 (as in most editors) elsewhere.
#[cfg(target_os = "macos")]
const JUMP_TO_DEFINITION: &str = "Ctrl+Cmd+J";
#[cfg(not(target_os = "macos"))]
const JUMP_TO_DEFINITION: &str = "F12";

/// Xcode: ⌃⇧⌘F. Elsewhere that would be Ctrl+Shift+F (Find in Workspace), so VS Code's Shift+F12.
#[cfg(target_os = "macos")]
const FIND_REFERENCES: &str = "Ctrl+Shift+Cmd+F";
#[cfg(not(target_os = "macos"))]
const FIND_REFERENCES: &str = "Shift+F12";

/// Menu ids starting with this open the path that follows.
const RECENT_PREFIX: &str = "recent:";

/// The File › Open Recent submenu, rebuilt whenever the frontend's list changes.
pub struct RecentMenu<R: Runtime>(Submenu<R>);

#[derive(Deserialize)]
pub struct RecentFile {
    path: String,
    label: String,
}

/// Shortcuts by menu item id (for the command palette: muda doesn't read them back).
static SHORTCUTS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
    std::sync::LazyLock::new(Default::default);

fn item<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    accelerator: &str,
) -> tauri::Result<MenuItem<R>> {
    SHORTCUTS
        .lock()
        .unwrap()
        .insert(id.to_string(), accelerator.to_string());
    MenuItemBuilder::with_id(id, text)
        .accelerator(accelerator)
        .build(app)
}

/// A menu command, for the command palette.
#[derive(serde::Serialize, Debug)]
pub struct MenuCommand {
    id: String,
    title: String,
    /// Where it lives, e.g. ["Source Control"].
    path: Vec<String>,
    /// As written in the menu ("CmdOrCtrl+Shift+F"), if it has one.
    shortcut: Option<String>,
    enabled: bool,
}

fn collect<R: Runtime>(
    items: Vec<tauri::menu::MenuItemKind<R>>,
    path: &mut Vec<String>,
    out: &mut Vec<MenuCommand>,
) {
    use tauri::menu::MenuItemKind;
    for item in items {
        match item {
            MenuItemKind::Submenu(sub) => {
                let title = sub.text().unwrap_or_default();
                if title == "Open Recent" {
                    continue; // file names, not commands
                }
                path.push(title);
                collect(sub.items().unwrap_or_default(), path, out);
                path.pop();
            }
            MenuItemKind::MenuItem(m) => {
                let id = m.id().0.clone();
                out.push(MenuCommand {
                    title: m
                        .text()
                        .unwrap_or_default()
                        .trim_end_matches('…')
                        .to_string(),
                    path: path.clone(),
                    shortcut: SHORTCUTS.lock().unwrap().get(&id).cloned(),
                    enabled: m.is_enabled().unwrap_or(true),
                    id,
                });
            }
            _ => {} // separators, system items (Copy, Paste, Quit…)
        }
    }
}

/// The menu, when it isn't the window's: on Windows the page draws it (a
/// custom title bar), so it's built but not attached.
pub struct DetachedMenu<R: Runtime>(pub Menu<R>);

/// The app's menu: the native one, or the one the page draws.
fn app_menu<R: Runtime>(app: &AppHandle<R>) -> Option<Menu<R>> {
    app.menu()
        .or_else(|| app.try_state::<DetachedMenu<R>>().map(|m| m.0.clone()))
}

/// Every command in the app menu (the command palette lists these).
#[tauri::command]
pub fn menu_commands<R: Runtime>(app: AppHandle<R>) -> Vec<MenuCommand> {
    let mut out = Vec::new();
    if let Some(menu) = app_menu(&app) {
        collect(menu.items().unwrap_or_default(), &mut Vec::new(), &mut out);
    }
    out
}

/// A menu, item or separator, for the page to draw.
#[derive(serde::Serialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MenuNode {
    Submenu {
        title: String,
        items: Vec<MenuNode>,
    },
    Item {
        id: String,
        title: String,
        shortcut: Option<String>,
        enabled: bool,
    },
    Separator,
}

fn tree<R: Runtime>(items: Vec<tauri::menu::MenuItemKind<R>>) -> Vec<MenuNode> {
    use tauri::menu::MenuItemKind;
    items
        .into_iter()
        .filter_map(|item| match item {
            MenuItemKind::Submenu(sub) => Some(MenuNode::Submenu {
                title: sub.text().unwrap_or_default(),
                items: tree(sub.items().unwrap_or_default()),
            }),
            MenuItemKind::MenuItem(m) => {
                let id = m.id().0.clone();
                Some(MenuNode::Item {
                    title: m.text().unwrap_or_default(),
                    shortcut: SHORTCUTS.lock().unwrap().get(&id).cloned(),
                    enabled: m.is_enabled().unwrap_or(true),
                    id,
                })
            }
            MenuItemKind::Predefined(p) if p.text().unwrap_or_default().is_empty() => {
                Some(MenuNode::Separator)
            }
            _ => None, // system items: none in the drawn (Windows) menu
        })
        .collect()
}

/// The whole menu, for a page that draws its own menu bar (Windows).
#[tauri::command]
pub fn menu_tree<R: Runtime>(app: AppHandle<R>) -> Vec<MenuNode> {
    app_menu(&app)
        .map(|menu| tree(menu.items().unwrap_or_default()))
        .unwrap_or_default()
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    // Quit goes through the frontend so it can ask about unsaved changes.
    let quit = item(app, "quit", "Quit Fractal Editor", "CmdOrCtrl+Q")?;

    let recent = SubmenuBuilder::new(app, "Open Recent").build()?;
    fill_recent(app, &recent, &[])?;
    app.manage(RecentMenu(recent.clone()));

    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "new", "New File", "CmdOrCtrl+N")?)
        .item(&item(
            app,
            "new-project",
            "New Project…",
            "CmdOrCtrl+Shift+N",
        )?)
        .separator()
        .item(&item(app, "open", "Open…", "CmdOrCtrl+O")?)
        .item(&item(
            app,
            "open-folder",
            "Open Folder…",
            "CmdOrCtrl+Alt+O",
        )?)
        .item(&item(
            app,
            "open-quickly",
            "Open Quickly…",
            "CmdOrCtrl+Shift+O",
        )?)
        .item(&recent)
        .separator()
        .item(&item(app, "save", "Save", "CmdOrCtrl+S")?)
        .item(&item(app, "save-as", "Save As…", "CmdOrCtrl+Shift+S")?)
        .separator()
        // Both go through the frontend so unsaved changes are handled.
        .item(&item(app, "close-tab", "Close Tab", "CmdOrCtrl+W")?)
        .item(&item(
            app,
            "close-window",
            "Close Window",
            "CmdOrCtrl+Shift+W",
        )?);
    #[cfg(not(target_os = "macos"))]
    let file = file.separator().item(&quit);

    // Undo/redo are custom so they drive CodeMirror's history even when
    // the editor isn't focused; clipboard items use the native responders.
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item(app, "undo", "Undo", "CmdOrCtrl+Z")?)
        .item(&item(app, "redo", "Redo", "CmdOrCtrl+Shift+Z")?)
        .separator();
    // On Windows the menu is drawn by the page (menu_tree), which can't run
    // the system's clipboard items: these ids are handled there instead.
    #[cfg(not(windows))]
    let edit = edit.cut().copy().paste().select_all();
    #[cfg(windows)]
    let edit = edit
        .item(&item(app, "cut", "Cut", "CmdOrCtrl+X")?)
        .item(&item(app, "copy", "Copy", "CmdOrCtrl+C")?)
        .item(&item(app, "paste", "Paste", "CmdOrCtrl+V")?)
        .item(&item(app, "select-all", "Select All", "CmdOrCtrl+A")?);
    let edit = edit
        .separator()
        .item(&item(app, "find", "Find…", "CmdOrCtrl+F")?)
        .item(&item(app, "find-next", "Find Next", "CmdOrCtrl+G")?)
        .item(&item(
            app,
            "find-previous",
            "Find Previous",
            "CmdOrCtrl+Shift+G",
        )?)
        .item(&item(
            app,
            "find-replace",
            "Find and Replace…",
            "Alt+CmdOrCtrl+F",
        )?)
        .item(&item(
            app,
            "find-in-workspace",
            "Find in Workspace…",
            "CmdOrCtrl+Shift+F",
        )?)
        .item(&item(
            app,
            "replace-in-workspace",
            "Find and Replace in Workspace…",
            "Alt+CmdOrCtrl+Shift+F",
        )?)
        .separator()
        .item(&item(app, "goto-line", "Go to Line…", "CmdOrCtrl+L")?);
    #[cfg(not(target_os = "macos"))]
    let edit = edit
        .separator()
        .item(&item(app, "settings", "Settings…", "CmdOrCtrl+,")?);

    let editor = SubmenuBuilder::new(app, "Editor")
        .item(&item(app, "re-indent", "Re-Indent", "Ctrl+I")?)
        .item(&item(
            app,
            "format-document",
            "Format Document",
            "Alt+Shift+F", // VS Code's (⌥⇧⌘F is Find and Replace in Workspace)
        )?)
        .separator()
        .item(&item(
            app,
            "toggle-comment",
            "Toggle Comment",
            "CmdOrCtrl+/",
        )?)
        .item(&item(app, "shift-left", "Shift Left", "CmdOrCtrl+[")?)
        .item(&item(app, "shift-right", "Shift Right", "CmdOrCtrl+]")?)
        .item(&item(
            app,
            "move-line-up",
            "Move Line Up",
            "CmdOrCtrl+Alt+[",
        )?)
        .item(&item(
            app,
            "move-line-down",
            "Move Line Down",
            "CmdOrCtrl+Alt+]",
        )?)
        .separator()
        .item(&item(app, "fold", "Fold", "CmdOrCtrl+Alt+Left")?)
        .item(&item(app, "unfold", "Unfold", "CmdOrCtrl+Alt+Right")?)
        .item(&item(
            app,
            "fold-all",
            "Fold All",
            "CmdOrCtrl+Alt+Shift+Left",
        )?)
        .item(&item(
            app,
            "unfold-all",
            "Unfold All",
            "CmdOrCtrl+Alt+Shift+Right",
        )?)
        .separator()
        .item(&item(
            app,
            "jump-to-definition",
            "Jump to Definition",
            JUMP_TO_DEFINITION,
        )?)
        .item(&item(
            app,
            "find-references",
            "Find References",
            FIND_REFERENCES,
        )?)
        .item(&item(
            app,
            "edit-all-in-scope",
            "Edit All in Scope",
            "Ctrl+CmdOrCtrl+E",
        )?)
        .item(&MenuItemBuilder::with_id("rename-symbol", "Rename Symbol…").build(app)?)
        .item(&item(
            app,
            "document-items",
            "Show Document Items",
            "Ctrl+6",
        )?)
        .item(&item(
            app,
            "next-issue",
            "Jump to Next Issue",
            "CmdOrCtrl+'",
        )?)
        .item(&item(
            app,
            "previous-issue",
            "Jump to Previous Issue",
            "CmdOrCtrl+Shift+'",
        )?)
        .separator()
        .item(&item(
            app,
            "toggle-blame",
            "Show Authors",
            "Ctrl+Shift+CmdOrCtrl+A",
        )?);

    let view = SubmenuBuilder::new(app, "View")
        .item(&item(
            app,
            "command-palette",
            "Command Palette…",
            "CmdOrCtrl+Shift+P",
        )?)
        .separator()
        .item(&item(
            app,
            "toggle-sidebar",
            "Toggle Navigator",
            "CmdOrCtrl+0",
        )?)
        .item(&item(
            app,
            "show-project-navigator",
            "Show Project Navigator",
            "CmdOrCtrl+1",
        )?)
        .item(&item(
            app,
            "show-source-control",
            "Show Source Control",
            "CmdOrCtrl+2",
        )?)
        .item(&item(
            app,
            "show-find-navigator",
            "Show Find Navigator",
            "CmdOrCtrl+3",
        )?)
        .item(&item(
            app,
            "show-issue-navigator",
            "Show Issue Navigator",
            "CmdOrCtrl+5",
        )?)
        .separator()
        .item(&item(
            app,
            "toggle-console",
            "Show Console",
            "CmdOrCtrl+Shift+Y",
        )?)
        .item(&item(app, "toggle-terminal", "Show Terminal", "Ctrl+`")?)
        .item(&item(app, "toggle-agent", "Show Agent", "Alt+CmdOrCtrl+0")?)
        .item(&item(
            app,
            "toggle-split",
            "Split Editor",
            "Ctrl+CmdOrCtrl+T",
        )?)
        .item(&item(
            app,
            "toggle-explorer",
            "Compiler Explorer",
            "Alt+CmdOrCtrl+E",
        )?)
        .separator()
        .item(&MenuItemBuilder::with_id("toggle-word-wrap", "Wrap Lines").build(app)?)
        .item(&item(
            app,
            "font-bigger",
            "Increase Font Size",
            "CmdOrCtrl+=",
        )?)
        .item(&item(
            app,
            "font-smaller",
            "Decrease Font Size",
            "CmdOrCtrl+-",
        )?)
        .item(&MenuItemBuilder::with_id("font-reset", "Actual Size").build(app)?)
        .separator()
        .fullscreen();

    // Xcode's keys: F6 / F7 / F8 step, ⌃⌘Y continue, ⌘\ toggles a breakpoint.
    let debug = SubmenuBuilder::new(app, "Debug")
        .item(&item(
            app,
            "debug-continue",
            "Continue",
            "Ctrl+CmdOrCtrl+Y",
        )?)
        .item(&item(app, "debug-step-over", "Step Over", "F6")?)
        .item(&item(app, "debug-step-into", "Step Into", "F7")?)
        .item(&item(app, "debug-step-out", "Step Out", "F8")?)
        .separator()
        .item(&item(
            app,
            "toggle-breakpoint",
            "Toggle Breakpoint",
            "CmdOrCtrl+Backslash",
        )?)
        .item(&MenuItemBuilder::with_id("clear-breakpoints", "Remove All Breakpoints").build(app)?)
        .build()?;
    let product = SubmenuBuilder::new(app, "Product")
        .item(&item(app, "run", "Run", "CmdOrCtrl+R")?)
        .item(&item(app, "debug", "Debug", "Alt+CmdOrCtrl+R")?)
        .item(&item(app, "build", "Build", "CmdOrCtrl+B")?)
        .item(&item(app, "stop", "Stop", "CmdOrCtrl+.")?)
        .separator()
        .item(&debug)
        .separator()
        .item(&MenuItemBuilder::with_id("standard-library", "Standard Library…").build(app)?);

    // Xcode's Source Control menu.
    let source_control = SubmenuBuilder::new(app, "Source Control")
        .item(&item(app, "git-commit", "Commit…", "Alt+CmdOrCtrl+C")?)
        .item(&MenuItemBuilder::with_id("git-pull", "Pull").build(app)?)
        .item(&MenuItemBuilder::with_id("git-push", "Push").build(app)?)
        .item(&MenuItemBuilder::with_id("git-fetch", "Fetch").build(app)?)
        .item(&MenuItemBuilder::with_id("git-stash", "Stash Changes…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("switch-branch", "Switch Branch…").build(app)?)
        .item(&MenuItemBuilder::with_id("new-branch", "New Branch…").build(app)?)
        .item(&MenuItemBuilder::with_id("rename-branch", "Rename Branch…").build(app)?)
        .item(&MenuItemBuilder::with_id("new-tag", "New Tag…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("git-merge", "Merge into Current Branch…").build(app)?)
        .item(&MenuItemBuilder::with_id("git-rebase", "Rebase Current Branch…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("git-history", "Show History").build(app)?)
        .item(&MenuItemBuilder::with_id("git-file-history", "Show File History").build(app)?)
        .item(&item(
            app,
            "compare",
            "Compare with Last Commit",
            "Alt+Shift+CmdOrCtrl+Enter",
        )?);

    let window = SubmenuBuilder::new(app, "Window");
    #[cfg(not(windows))]
    let window = window.minimize().maximize();
    #[cfg(windows)]
    let window = window
        .item(&MenuItemBuilder::with_id("minimize", "Minimize").build(app)?)
        .item(&MenuItemBuilder::with_id("maximize", "Maximize").build(app)?);
    let window = window
        .separator()
        .item(&item(
            app,
            "welcome",
            "Welcome to Fractal Editor",
            "CmdOrCtrl+Shift+1",
        )?)
        .separator()
        .item(&item(
            app,
            "next-tab",
            "Show Next Tab",
            "CmdOrCtrl+Shift+]",
        )?)
        .item(&item(
            app,
            "previous-tab",
            "Show Previous Tab",
            "CmdOrCtrl+Shift+[",
        )?);

    let menu = MenuBuilder::new(app);
    // The app menu (About, Settings, Services, Hide, Quit) exists on macOS only.
    #[cfg(target_os = "macos")]
    let menu = {
        let app_menu = SubmenuBuilder::new(app, "Fractal Editor")
            .about(None)
            .separator()
            .item(&item(app, "settings", "Settings…", "CmdOrCtrl+,")?)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .item(&quit)
            .build()?;
        menu.item(&app_menu)
    };
    menu.item(&file.build()?)
        .item(&edit.build()?)
        .item(&editor.build()?)
        .item(&view.build()?)
        .item(&product.build()?)
        .item(&source_control.build()?)
        .item(&window.build()?)
        .build()
}

fn fill_recent<R: Runtime>(
    app: &AppHandle<R>,
    menu: &Submenu<R>,
    files: &[RecentFile],
) -> tauri::Result<()> {
    for existing in menu.items()? {
        menu.remove(&existing)?;
    }
    if files.is_empty() {
        let empty = MenuItemBuilder::new("No Recent Files")
            .enabled(false)
            .build(app)?;
        return menu.append(&empty);
    }
    for file in files {
        let id = format!("{RECENT_PREFIX}{}", file.path);
        menu.append(&MenuItemBuilder::with_id(id, &file.label).build(app)?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItemBuilder::with_id("clear-recent", "Clear Menu").build(app)?)
}

/// Replace the File › Open Recent entries (most recent first).
#[tauri::command]
pub fn set_recent_files<R: Runtime>(
    app: AppHandle<R>,
    files: Vec<RecentFile>,
    menu: State<'_, RecentMenu<R>>,
) -> Result<(), String> {
    fill_recent(&app, &menu.0, &files).map_err(|e| e.to_string())
}

/// Commands that act on the editor's text; meaningless in the settings window.
const EDITOR_ONLY: &[&str] = &[
    "undo",
    "redo",
    "find",
    "find-next",
    "find-previous",
    "find-in-workspace",
    "find-replace",
    "replace-in-workspace",
    "goto-line",
    "toggle-comment",
    "shift-left",
    "shift-right",
    "move-line-up",
    "move-line-down",
    "fold",
    "unfold",
    "fold-all",
    "unfold-all",
    "re-indent",
    "format-document",
    "jump-to-definition",
    "find-references",
    "edit-all-in-scope",
    "rename-symbol",
    "document-items",
    "next-issue",
    "previous-issue",
    "save",
    "save-as",
    "next-tab",
    "previous-tab",
];

/// Send a menu choice to the window it's meant for. Everything is handled by
/// the main window, except closing while the settings window is in front.
pub fn forward<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let id = event.id().as_ref();
    let settings = app.get_webview_window(crate::settings::SETTINGS_WINDOW);
    if let Some(settings) = settings.filter(|w| w.is_focused().unwrap_or(false)) {
        match id {
            "close-tab" | "close-window" => {
                let _ = settings.close();
                return;
            }
            _ if EDITOR_ONLY.contains(&id) => return,
            // e.g. New File, Open…: bring the editor forward to do it.
            _ => {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.set_focus();
                }
            }
        }
    }
    let _ = app.emit_to("main", "menu", id);
}
