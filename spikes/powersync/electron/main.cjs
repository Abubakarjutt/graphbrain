// Loads the production build through app://, with no dev server and no local HTTP server.
const { app, BrowserWindow, protocol, net } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

app.setPath('userData', process.env.SPIKE_PROFILE);
const root = path.join(__dirname, '../dist');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const csp = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "connect-src 'self' http://127.0.0.1:54321 http://127.0.0.1:8080 ws://127.0.0.1:8080",
].join('; ');

app.whenReady().then(() => {
  protocol.handle('app', async (request) => {
    const { pathname } = new URL(request.url);
    const file = path.join(root, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
    if (!file.startsWith(root + path.sep)) return new Response('forbidden', { status: 403 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    headers.set('Content-Security-Policy', csp);
    return new Response(res.body, { status: res.status, headers });
  });
  new BrowserWindow({ width: 800, height: 600, webPreferences: { sandbox: true, contextIsolation: true } })
    .loadURL(`app://spike/?vfs=${process.env.SPIKE_VFS ?? 'auto'}`);
});
app.on('window-all-closed', () => app.quit());
