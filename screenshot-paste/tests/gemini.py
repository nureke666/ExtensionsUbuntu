#!/usr/bin/env python3
# Test window: Chrome (own profile in the folder given as the argument) with a
# page that behaves like the Gemini chat: same title, Shift+Esc moves the focus
# to the prompt box. Prints what the page gets.
import http.server
import signal
import subprocess
import sys

PAGE = '''<!DOCTYPE html><meta charset="utf-8"><title>Google Gemini</title>
<p>Fake Gemini</p><div id="prompt" contenteditable style="border: 1px solid; height: 60px"></div>
<script>
// One request at a time, so that the lines keep their order.
let queue = Promise.resolve();
const say = line => queue = queue.then(async () => fetch('/log', {method: 'POST', body: await line}));
document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && e.shiftKey) {
        e.preventDefault();
        prompt.focus();
        say('prompt focused');
    } else if (e.key === 'Enter') {
        e.preventDefault();
        say(document.activeElement === prompt ? 'enter' : 'enter outside the prompt');
    }
});
const prompt = document.getElementById('prompt');
document.addEventListener('paste', e => {
    const where = document.activeElement === prompt ? 'paste' : 'paste outside the prompt';
    const file = e.clipboardData.files[0];
    if (file)
        say(createImageBitmap(file).then(i => `${where} image ${i.width}x${i.height}`));
    else
        say(`${where} text ${e.clipboardData.getData('text/plain')}`);
});
window.addEventListener('load', () => say('ready'));
</script>'''


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.reply(PAGE.encode() if self.path == '/' else b'')

    def do_POST(self):
        print(self.rfile.read(int(self.headers['Content-Length'])).decode(), flush=True)
        self.reply(b'')

    def reply(self, body):
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
chrome = subprocess.Popen([
    'google-chrome', f'--user-data-dir={sys.argv[1]}', '--ozone-platform=wayland',
    '--no-first-run', '--no-default-browser-check', '--password-store=basic',
    '--disable-sync', '--disable-background-networking',
    f'http://127.0.0.1:{server.server_port}/'])
signal.signal(signal.SIGTERM, lambda *_: sys.exit())
try:
    server.serve_forever()
finally:
    chrome.terminate()
    chrome.wait()
