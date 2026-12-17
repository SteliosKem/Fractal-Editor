fn main() {
    // The icons are compiled in (the Dock icon in `tauri dev`, the window
    // icon elsewhere): rebuild when they change, or a stale icon stays.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
