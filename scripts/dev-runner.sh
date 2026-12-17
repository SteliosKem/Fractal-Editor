#!/bin/sh
# macOS cargo runner for `tauri dev` / `tauri build` (src-tauri/tauri.macos.conf.json).
#
# Runs cargo as given. After a debug build it also wraps the binary in a
# minimal "Fractal Editor.app" next to it (Info.plist + icon; the binary is
# hard-linked, not copied). A debug build started outside that wrapper
# re-executes itself from inside it (src-tauri/src/main.rs), so the Dock,
# ⌘-Tab and the menu bar say "Fractal Editor" with the app icon instead of
# "fractal-editor" with a generic one. Release builds are bundled by Tauri.
set -e

cargo "$@"

case " $* " in *" build "*) ;; *) exit 0 ;; esac
case " $* " in *" --release "*|*" -r "*) exit 0 ;; esac

target_dir="${CARGO_TARGET_DIR:-target}"
binary="$target_dir/debug/fractal-editor"
[ -f "$binary" ] || exit 0
app="$target_dir/debug/Fractal Editor.app"

mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
ln -f "$binary" "$app/Contents/MacOS/fractal-editor"
cp icons/icon.icns "$app/Contents/Resources/icon.icns"
version=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' tauri.conf.json | head -1)
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Fractal Editor</string>
  <key>CFBundleDisplayName</key><string>Fractal Editor</string>
  <key>CFBundleExecutable</key><string>fractal-editor</string>
  <key>CFBundleIdentifier</key><string>com.fractal.editor.dev</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version:-0.0.0}</string>
  <key>CFBundleVersion</key><string>${version:-0.0.0}</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
</dict>
</plist>
PLIST
touch "$app" # so Finder / the Dock notice a changed icon
