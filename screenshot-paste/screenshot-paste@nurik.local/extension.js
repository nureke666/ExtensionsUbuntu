// Alt+M: takes a screenshot of the whole screen, puts it in the clipboard,
// presses Ctrl+V in the focused field and then Enter.
// Alt+A: takes the left half of the monitor under the pointer and sends it to
// Claude Code in a terminal together with a ready-made question.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot');
Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area');

// evdev key codes (linux/input-event-codes.h). Codes, not keyvals: Ctrl+V
// then works the same with the Russian layout active.
const KEY_ENTER = 28;
const KEY_LEFTCTRL = 29;
const KEY_LEFTSHIFT = 42;
const KEY_V = 47;
const KEY_INSERT = 110;

// Physically held modifiers would mix into our keys (Alt+Ctrl+V), so we wait
// until the user lets go of the shortcut. NumLock/CapsLock do not count.
const HELD_MODIFIERS = Clutter.ModifierType.SHIFT_MASK |
    Clutter.ModifierType.CONTROL_MASK |
    Clutter.ModifierType.MOD1_MASK |
    Clutter.ModifierType.MOD4_MASK |
    Clutter.ModifierType.SUPER_MASK;
const POLL_MS = 20;
const RELEASE_TIMEOUT_MS = 3000;
const FOCUS_TIMEOUT_MS = 1000;
// Time the terminal needs to read the selection before we put the next one there.
const PASTE_MS = 200;

// Claude Code starts the terminal title with a star, or with a braille spinner
// while it works. A plain shell has neither and never gets our keys.
const CLAUDE_TITLE = /^[✳✶✻✽✢\u2800-\u28ff] /u;

export default class ScreenshotPasteExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._timeouts = new Set();
        this._busy = false;
        this._keyboard = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._addKey('paste-screenshot', () => this._pasteScreen());
        this._addKey('claude-screenshot', () => this._sendToClaude());
    }

    disable() {
        Main.wm.removeKeybinding('paste-screenshot');
        Main.wm.removeKeybinding('claude-screenshot');
        for (const id of this._timeouts)
            GLib.source_remove(id);
        this._timeouts = null;
        this._keyboard = null;
        this._settings = null;
    }

    _addKey(name, action) {
        Main.wm.addKeybinding(name, this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL,
            () => this._run(action).catch(e => logError(e, 'Screenshot Paste')));
    }

    async _run(action) {
        if (this._busy)
            return;
        this._busy = true;
        try {
            await action();
        } finally {
            this._busy = false;
        }
    }

    async _pasteScreen() {
        // Disabling mid-run swaps the device, which tells us to stop.
        const keyboard = this._keyboard;
        const stream = Gio.MemoryOutputStream.new_resizable();
        await new Shell.Screenshot().screenshot(false, stream);
        stream.close(null);
        if (this._keyboard !== keyboard)
            return;
        St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD,
            'image/png', stream.steal_as_bytes());

        if (!await this._modifiersReleased()) {
            console.warn('Screenshot Paste: shortcut held too long, screenshot left in the clipboard');
            return;
        }
        if (this._keyboard !== keyboard)
            return;
        this._tap(KEY_LEFTCTRL, KEY_V);

        await this._sleep(this._settings.get_uint('enter-delay'));
        if (this._keyboard !== keyboard)
            return;
        this._tap(KEY_ENTER);
    }

    async _sendToClaude() {
        const keyboard = this._keyboard;
        const window = this._claudeWindow();
        if (!window) {
            Main.notify('Screenshot Paste', 'Не нашёл окно терминала с Claude Code');
            return;
        }

        const area = Main.layoutManager.getWorkAreaForMonitor(global.display.get_current_monitor());
        const file = Gio.File.new_for_path(`${GLib.get_user_runtime_dir()}/claude-screenshot.png`);
        const stream = file.replace(null, false, Gio.FileCreateFlags.PRIVATE, null);
        await new Shell.Screenshot().screenshot_area(
            area.x, area.y, Math.floor(area.width / 2), area.height, stream);
        stream.close(null);
        if (this._keyboard !== keyboard)
            return;

        Main.activateWindow(window);
        const ready = await this._modifiersReleased() &&
            await this._waitFor(() => global.display.focus_window === window, FOCUS_TIMEOUT_MS);
        if (this._keyboard !== keyboard)
            return;
        if (!ready) {
            console.warn('Screenshot Paste: shortcut held too long or Claude Code did not get the focus');
            return;
        }

        // Claude Code attaches an image when its path is pasted on its own, so
        // the question goes as a second paste. The keys go to the focused
        // window: stop if that is no longer Claude Code.
        const stillThere = () => this._keyboard === keyboard && global.display.focus_window === window;
        for (const text of [file.get_path(), this._settings.get_string('claude-text')]) {
            if (!text)
                continue;
            this._pasteText(text);
            await this._sleep(PASTE_MS);
            if (!stillThere())
                return;
        }
        if (!this._settings.get_boolean('claude-send'))
            return;
        await this._sleep(this._settings.get_uint('enter-delay'));
        if (stillThere())
            this._tap(KEY_ENTER);
    }

    // The focused window if Claude Code runs in it, else the one used last:
    // on this workspace first, then on any.
    _claudeWindow() {
        const workspace = global.workspace_manager.get_active_workspace();
        return [
            global.display.focus_window,
            ...global.display.get_tab_list(Meta.TabList.NORMAL, workspace),
            ...global.display.get_tab_list(Meta.TabList.NORMAL, null),
        ].find(window => CLAUDE_TITLE.test(window?.title ?? ''));
    }

    // Terminals paste the primary selection on Shift+Insert, so what the user
    // has in the clipboard stays there.
    _pasteText(text) {
        St.Clipboard.get_default().set_text(St.ClipboardType.PRIMARY, text);
        this._tap(KEY_LEFTSHIFT, KEY_INSERT);
    }

    _modifiersReleased() {
        return this._waitFor(() => !(global.get_pointer()[2] & HELD_MODIFIERS), RELEASE_TIMEOUT_MS);
    }

    async _waitFor(condition, timeout) {
        for (let waited = 0; waited < timeout; waited += POLL_MS) {
            if (condition())
                return true;
            await this._sleep(POLL_MS);
        }
        return false;
    }

    // Presses the keys in order, then releases them in reverse.
    _tap(...keys) {
        for (const key of keys)
            this._keyboard.notify_key(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        for (const key of keys.reverse())
            this._keyboard.notify_key(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
    }

    _sleep(ms) {
        return new Promise(resolve => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._timeouts.delete(id);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._timeouts.add(id);
        });
    }
}
