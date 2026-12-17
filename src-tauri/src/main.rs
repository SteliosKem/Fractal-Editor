// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(all(target_os = "macos", debug_assertions))]
    run_from_dev_bundle();
    fractal_editor_lib::run()
}

/// `tauri dev` starts the bare binary, which macOS shows as "fractal-editor"
/// with a generic icon. scripts/dev-runner.sh puts a hard link to it inside
/// "Fractal Editor.app" next to it; if that's there and current, re-execute
/// from it (same process, so `tauri dev` can still stop and restart it).
#[cfg(all(target_os = "macos", debug_assertions))]
fn run_from_dev_bundle() {
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::process::CommandExt;

    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    if exe.to_string_lossy().contains(".app/Contents/MacOS/") {
        return; // already inside a bundle
    }
    let Some(dir) = exe.parent() else { return };
    let bundled = dir
        .join("Fractal Editor.app/Contents/MacOS")
        .join(exe.file_name().unwrap_or_default());
    // Only the same file (an up-to-date hard link), never a stale build.
    let same = match (std::fs::metadata(&exe), std::fs::metadata(&bundled)) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    };
    if same {
        let err = std::process::Command::new(&bundled)
            .args(std::env::args_os().skip(1))
            .exec();
        eprintln!("couldn't start from {}: {err}", bundled.display());
    }
}
