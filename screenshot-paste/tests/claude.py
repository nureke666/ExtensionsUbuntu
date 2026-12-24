#!/usr/bin/env python3
# Test window: a real terminal (VTE, as in gnome-terminal) titled like Claude
# Code. What it is sent goes to stdout, one line per read; bracketed paste is on.
import os
import sys

if sys.argv[1:] == ['child']:
    import tty
    tty.setraw(0)
    os.write(1, b'\x1b[?2004hready')
    log = open(os.environ['CLAUDE_LOG'], 'a', buffering=1)
    log.write('ready\n')
    data = b''
    while chunk := os.read(0, 4096):
        data += chunk
        # A paste may come in pieces: wait for its end.
        if data.count(b'\x1b[200~') == data.count(b'\x1b[201~'):
            log.write(data.decode().replace('\x1b[200~', '<paste>').replace('\x1b[201~', '</paste>\n')
                      .replace('\r', '<enter>\n'))
            data = b''
    sys.exit(0)

import gi
gi.require_version('Gtk', '3.0')
gi.require_version('Vte', '2.91')
from gi.repository import GLib, Gtk, Vte

win = Gtk.Window(title='✳ Claude Code')
win.set_default_size(400, 200)
term = Vte.Terminal()
term.spawn_async(Vte.PtyFlags.DEFAULT, None, [sys.executable, os.path.abspath(__file__), 'child'],
                 None, GLib.SpawnFlags.DEFAULT, None, None, -1, None, None)
term.connect('child-exited', lambda *_: Gtk.main_quit())
win.connect('destroy', Gtk.main_quit)
win.add(term)
win.show_all()
term.grab_focus()
Gtk.main()
