// Overview Wallpaper: the overview shows the desktop wallpaper, blurred and
// darkened, instead of the theme's plain gray. Same approach as the lock screen:
// GNOME's own Shell.BlurEffect, computed once and reused until the wallpaper
// or the monitors change, so an open overview costs about one picture per frame.

import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const BLUR_RADIUS = 60;
const BLUR_BRIGHTNESS = 0.6;

export default class OverviewWallpaperExtension extends Extension {
    enable() {
        const overviewGroup = Main.layoutManager.overviewGroup;
        this._bgManagers = [];
        this._group = new Meta.BackgroundGroup({name: 'overviewWallpaper'});
        overviewGroup.insert_child_at_index(this._group, 0);

        // Whatever is added to the overview later must stay above the wallpaper.
        this._childAddedId = overviewGroup.connect('child-added', (group, child) => {
            if (child !== this._group)
                group.set_child_below_sibling(this._group, null);
        });
        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed',
            () => this._rebuild());
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._scaleId = this._themeContext.connect('notify::scale-factor',
            () => this._updateBlur());

        this._rebuild();
    }

    disable() {
        Main.layoutManager.overviewGroup.disconnect(this._childAddedId);
        Main.layoutManager.disconnect(this._monitorsChangedId);
        this._themeContext.disconnect(this._scaleId);
        this._destroyBackgrounds();
        this._group.destroy();
        this._group = null;
        this._themeContext = null;
    }

    _rebuild() {
        this._destroyBackgrounds();
        Main.layoutManager.monitors.forEach((monitor, monitorIndex) => {
            // The blur sits on the container, so it survives the wallpaper
            // manager swapping its actor when the wallpaper changes.
            const widget = new St.Widget({
                x: monitor.x,
                y: monitor.y,
                width: monitor.width,
                height: monitor.height,
                effect: new Shell.BlurEffect({name: 'blur'}),
            });
            this._bgManagers.push(new Background.BackgroundManager({
                container: widget,
                monitorIndex,
                controlPosition: false,
            }));
            this._group.add_child(widget);
        });
        this._updateBlur();
    }

    _updateBlur() {
        for (const widget of this._group.get_children()) {
            widget.get_effect('blur').set({
                brightness: BLUR_BRIGHTNESS,
                radius: BLUR_RADIUS * this._themeContext.scale_factor,
            });
        }
    }

    _destroyBackgrounds() {
        this._bgManagers.forEach(manager => manager.destroy());
        this._bgManagers = [];
        this._group.destroy_all_children();
    }
}
