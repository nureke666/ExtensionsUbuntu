#!/usr/bin/env bash
# End-to-end check in a headless GNOME Shell (nothing shows on screen, the real
# session is not touched). The wallpaper is a solid color; the test reads the
# overview background beside the workspace and in the app grid, after a
# wallpaper change, with the extension off (theme gray) and back on.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
uuid="overview-wallpaper@nurik.local"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

ext="$T/data/gnome-shell/extensions"
mkdir -p "$ext/unsafe-mode@test.local" "$T/config" "$T/shots"
cp -r "$here/$uuid" "$ext/"
# Turns on unsafe mode so the test can drive the shell through Eval.
cat > "$ext/unsafe-mode@test.local/metadata.json" <<'EOF'
{"uuid": "unsafe-mode@test.local", "name": "unsafe", "description": "test", "shell-version": ["46"]}
EOF
cat > "$ext/unsafe-mode@test.local/extension.js" <<'EOF'
export default class {
    enable() { global.context.unsafe_mode = true; }
    disable() { global.context.unsafe_mode = false; }
}
EOF

export XDG_CONFIG_HOME="$T/config" XDG_DATA_HOME="$T/data" T
dbus-run-session -- bash -c '
eval_js() {
    gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell \
        --method org.gnome.Shell.Eval "$1" 2>/dev/null
}
# Saves a screenshot and prints the color at x,y as "r g b".
pixel() {
    local png="$T/shots/$1.png"
    eval_js "
const {Gio, Shell} = imports.gi;
const stream = Gio.File.new_for_path(\"$png.part\").replace(null, false, 0, null);
globalThis._owShot = new Shell.Screenshot();
_owShot.screenshot(false, stream, (shot, res) => {
    shot.screenshot_finish(res); stream.close(null);
    Gio.File.new_for_path(\"$png.part\").move(Gio.File.new_for_path(\"$png\"), 0, null, null);
}); true" >/dev/null
    for _ in $(seq 20); do [ -f "$png" ] && break; sleep 0.25; done
    python3 -I -c "import sys; from PIL import Image
print(*Image.open(sys.argv[1]).convert(\"RGB\").getpixel((int(sys.argv[2]), int(sys.argv[3]))))" \
        "$png" "$2" "$3" 2>/dev/null || echo "none"
}
# near R G B r g b: every channel within 12 of the expected value.
near() {
    [ "$#" -eq 6 ] && [ $(( ($1-$4)*($1-$4) < 144 && ($2-$5)*($2-$5) < 144 && ($3-$6)*($3-$6) < 144 )) -eq 1 ]
}
fail=0
check() {  # name x y expected-r g b
    local got; got="$(pixel "$1" "$2" "$3")"
    if near $got "$4" "$5" "$6"; then echo "ok   $1: $got"; else echo "FAIL $1: $got, want ~$4 $5 $6"; fail=1; fi
}

gsettings set org.gnome.shell enabled-extensions "[\"overview-wallpaper@nurik.local\", \"unsafe-mode@test.local\"]"
gsettings set org.gnome.shell disabled-extensions "[\"ubuntu-dock@ubuntu.com\", \"ding@rastersoft.com\", \"ubuntu-appindicators@ubuntu.com\", \"tiling-assistant@ubuntu.com\"]"
gsettings set org.gnome.shell welcome-dialog-last-shown-version "999"
gsettings set org.gnome.desktop.background picture-options none
gsettings set org.gnome.desktop.background color-shading-type solid
gsettings set org.gnome.desktop.background primary-color "#3366cc"

gnome-shell --headless --wayland --virtual-monitor 1280x800 --wayland-display=ow-test \
    > "$T/shell.log" 2>&1 &
shell=$!
for _ in $(seq 60); do
    eval_js 1 | grep -q true && break
    sleep 0.5
done
sleep 1

# Wallpaper #3366cc at brightness 0.6 is about 31 61 122; theme gray is 34 34 34.
# x=1270 y=120 is right of the workspace preview, clear of the panel and grid arrows.
eval_js "Main.overview.show()" >/dev/null; sleep 1.5
check overview 1270 120 31 61 122
# showApps() from an open overview keeps the window picker, so open it afresh.
eval_js "Main.overview.hide()" >/dev/null; sleep 1
eval_js "Main.overview.showApps()" >/dev/null; sleep 1.5
# 2 is ControlsState.APP_GRID: the grid is really open.
state="$(eval_js "Main.overview._overview.controls._stateAdjustment.value")"
[ "${state//[^0-9]/}" = 2 ] || { echo "FAIL app grid did not open: $state"; fail=1; }
check app-grid 1270 120 31 61 122

gsettings set org.gnome.desktop.background primary-color "#cc3333"; sleep 2
check new-wallpaper 1270 120 122 31 31

eval_js "Main.extensionManager.disableExtension(\"overview-wallpaper@nurik.local\")" >/dev/null; sleep 1
check disabled 1270 120 34 34 34
eval_js "Main.extensionManager.enableExtension(\"overview-wallpaper@nurik.local\")" >/dev/null; sleep 1.5
check re-enabled 1270 120 122 31 31

eval_js "Main.overview.hide()" >/dev/null; sleep 1
check desktop 1270 120 204 51 51

echo "--- shell errors:"; grep -E "JS ERROR|overview-wallpaper|Overview Wallpaper" "$T/shell.log"
kill $shell 2>/dev/null; wait 2>/dev/null
[ $fail -eq 0 ] && ! grep -qE "JS ERROR|overview-wallpaper" "$T/shell.log"
' 2>"$T/session.log"
status=$?
[ $status -eq 0 ] && echo "OK: blurred wallpaper in the overview, gray again when off" || echo "FAIL"
exit $status
