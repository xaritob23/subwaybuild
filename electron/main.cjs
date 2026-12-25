/**
 * Electron shell for Metro Timeline Studio.
 *
 * The desktop build is a single self-contained HTML file (dist-desktop/desktop.html), so the
 * window simply loads it from disk — no server, no network round-trips, works offline except
 * for the map tiles. The application menu lives inside the page (File / View / Settings), so
 * the native menu bar is switched off to keep one menu instead of two.
 *
 *   npm run build:desktop && npx electron .      # production window
 *   npx electron . --dev                          # loads the Vite dev server (http://localhost:5173/desktop.html)
 */

const { app, BrowserWindow, Menu, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const DEV_URL = 'http://localhost:5173/desktop.html';
const FILE = path.join(__dirname, '..', 'dist-desktop', 'desktop.html');
const isDev = process.argv.includes('--dev');

/** @type {BrowserWindow | null} */
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#f4f4f1',
    title: 'Metro Timeline Studio',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });

  // One menu — the one drawn by the app itself.
  Menu.setApplicationMenu(null);

  win.once('ready-to-show', () => win?.show());

  // F11 toggles full screen even without a native menu.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      win?.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    }
  });

  // Any external link opens in the system browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('http://localhost') || url.startsWith('file://')) return;
    event.preventDefault();
    shell.openExternal(url);
  });

  if (isDev) {
    win.loadURL(DEV_URL);
    win.webContents.openDevTools({ mode: 'detach' });
  } else if (fs.existsSync(FILE)) {
    win.loadFile(FILE);
  } else {
    // A friendly message instead of a blank window when the build is missing.
    win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
      <body style="font-family:system-ui;padding:40px;background:#f4f4f1;color:#16181c">
        <h1>🚇 Metro Timeline Studio</h1>
        <p>Сборка не найдена: <code>dist-desktop/desktop.html</code>.</p>
        <p>Выполните <code>npm run build:desktop</code> и запустите приложение снова.</p>
      </body>`));
  }

  win.on('closed', () => { win = null; });
}

ipcMain.on('metro:quit', () => app.quit());
ipcMain.handle('metro:version', () => app.getVersion());

app.setName('Metro Timeline Studio');

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => app.quit());
