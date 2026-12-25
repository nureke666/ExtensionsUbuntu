// Alt+M: takes a screenshot of the whole screen, puts it in the clipboard,
// presses Ctrl+V in the focused field and then Enter.
// Alt+A: takes the left half of the monitor under the pointer and sends it to
// the Gemini chat open in Chrome together with a ready-made question.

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
const KEY_ESC = 1;
const KEY_ENTER = 28;
const KEY_LEFTCTRL = 29;
const KEY_LEFTSHIFT = 42;
const KEY_V = 47;
const KEY_F6 = 64;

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
// Time Chrome needs to move the focus, or to read the clipboard before we put
// the next thing there.
const STEP_MS = 200;

// A Chrome window with Gemini in the open tab: "Google Gemini - Google Chrome",
// in a chat with its name in front.
const GEMINI_TITLE = /(^| - )Google Gemini - Google Chrome$/;

export default class ScreenshotPasteExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._timeouts = new Set();
        this._busy = false;
        this._keyboard = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._addKey('paste-screenshot', () => this._pasteScreen());
        this._addKey('gemini-screenshot', () => this._sendToGemini());
    }

    disable() {
        Main.wm.removeKeybinding('paste-screenshot');
        Main.wm.removeKeybinding('gemini-screenshot');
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

    async _sendToGemini() {
        const keyboard = this._keyboard;
        const window = this._geminiWindow();
        if (!window) {
            Main.notify('Screenshot Paste', 'Не нашёл окно Chrome с открытой вкладкой Gemini');
            return;
        }

        const area = Main.layoutManager.getWorkAreaForMonitor(global.display.get_current_monitor());
        const stream = Gio.MemoryOutputStream.new_resizable();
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
            console.warn('Screenshot Paste: shortcut held too long or Gemini did not get the focus');
            return;
        }

        const clipboard = St.Clipboard.get_default();
        const text = this._settings.get_string('gemini-text');
        const steps = [
            // Chrome: from the address bar to the page. There Shift+Esc would
            // open the task manager of Chrome.
            () => this._tap(KEY_LEFTCTRL, KEY_F6),
            // Gemini: to the prompt box.
            () => this._tap(KEY_LEFTSHIFT, KEY_ESC),
            () => {
                if (!text)
                    return;
                clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
                this._tap(KEY_LEFTCTRL, KEY_V);
            },
            () => {
                clipboard.set_content(St.ClipboardType.CLIPBOARD, 'image/png', stream.steal_as_bytes());
                this._tap(KEY_LEFTCTRL, KEY_V);
            },
        ];
        // The keys go to the focused window: stop if that is no longer Gemini.
        const stillThere = () => this._keyboard === keyboard && global.display.focus_window === window;
        for (const step of steps) {
            step();
            await this._sleep(STEP_MS);
            if (!stillThere())
                return;
        }
        if (!this._settings.get_boolean('gemini-send'))
            return;
        // No need to wait for the upload: Gemini sends when it is done.
        await this._sleep(this._settings.get_uint('enter-delay'));
        if (stillThere())
            this._tap(KEY_ENTER);
    }

    // The focused window if Gemini is open in it, else the one used last:
    // on this workspace first, then on any.
    _geminiWindow() {
        const workspace = global.workspace_manager.get_active_workspace();
        return [
            global.display.focus_window,
            ...global.display.get_tab_list(Meta.TabList.NORMAL, workspace),
            ...global.display.get_tab_list(Meta.TabList.NORMAL, null),
        ].find(window => GEMINI_TITLE.test(window?.title ?? ''));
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
