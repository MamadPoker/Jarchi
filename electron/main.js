// Jarchi as a desktop app: the same server as `npm start`, in its own process, plus a window for the panel and a tray
// icon. Closing the window only hides it, so alerts and chat keep running for OBS until Quit. No GPU switches here:
// the window renders like Chrome does, on the GPU Windows picks for it.
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { app, BrowserWindow, Tray, Menu, clipboard, dialog, ipcMain, safeStorage, screen, shell, utilityProcess } = require('electron');

const ROOT = path.join(__dirname, '..');
// From source the data stays in ./data like `npm start`; an installed app keeps it in the user's app data folder.
if (app.isPackaged) process.env.JARCHI_DATA_DIR ||= path.join(app.getPath('userData'), 'data');
const { HOST, PORT, DATA_DIR } = require('../core/config');
const { parse } = require('../core/changelog');
const { newer } = require('../core/release');
const { due } = require('./update-wait');
const ORIGIN = `http://${HOST}:${PORT}`;
const WINDOW_FILE = path.join(DATA_DIR, 'window.json');

let win,
  tray,
  server,
  started = false, // the window was up, or left in the tray (open)
  quitting = false;

function show() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// A window's last size and position (the panel's, the live chat's); the position is dropped when it's on no screen any
// more (a monitor unplugged since). none: what a window never closed before gets.
/** @param {Partial<Electron.Rectangle>} [none] @returns {Partial<Electron.Rectangle> & { maximized?: boolean }} */
function savedBounds(file = WINDOW_FILE, none = { width: 1280, height: 820 }) {
  try {
    const b = JSON.parse(fs.readFileSync(file, 'utf8'));
    const onScreen = screen
      .getAllDisplays()
      .some(({ workArea: a }) => b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y);
    return onScreen ? b : { width: b.width, height: b.height, maximized: b.maximized };
  } catch {
    return none;
  }
}
function saveBounds(w = win, file = WINDOW_FILE) {
  try {
    fs.writeFileSync(file, JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() }));
  } catch {}
}

// Outside websites open in the normal browser (only http/https, nothing else gets handed to the system);
// Jarchi's own pages stay in the app.
const own = (url) => URL.canParse(url) && new URL(url).origin === ORIGIN;
const outside = (url) => /^https?:/i.test(url) && shell.openExternal(url);

// The title bar is the panel's own (panel.css .titlebar: the logo and the name, for dragging the window); Windows keeps
// its minimize / maximize / close buttons on it, in the bar's color, which the panel gives as its theme-color on every
// look change. Symbols: black on a light bar, white on a dark one.
const BAR = { height: 36, color: '#0c1817', symbolColor: '#ffffff' }; // until the panel says (Jarchi's dark sidebar)
function tintBar(w, color) {
  if (!color || process.platform === 'darwin' || w.isDestroyed()) return; // macOS keeps its own traffic lights
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  w.setTitleBarOverlay({ color, symbolColor: 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#000000' : '#ffffff' });
}

// Crypto's pop-out (panel/crypto-popout.html): the donations list alone, small, for a second monitor. Its pin keeps it
// on top of other windows (preload.js onTop).
const POPOUT = {
  width: 380,
  height: 600,
  minWidth: 300,
  minHeight: 300,
  autoHideMenuBar: true,
  icon: path.join(ROOT, 'assets/brand/icons', process.platform === 'win32' ? 'jarchi.ico' : 'jarchi-256.png'),
  webPreferences: { preload: path.join(__dirname, 'preload.js') },
};
// The Luck page's pop-out (the panel at /?pop=luck): the whole page, with its tabs as the title bar (panel.css data-pop,
// 46 px like this overlay) and Always on top (onTop).
const LUCK_POP = { ...POPOUT, width: 1180, height: 820, minWidth: 720, minHeight: 560, titleBarStyle: 'hidden', titleBarOverlay: { ...BAR, height: 46 } };
// Song Battle's pop-out (/?pop=battle): the same, wider for the two songs; streamers add it to OBS as a window. ClipQ's
// (/?pop=clips) too, for the player and its queue side by side.
const BATTLE_POP = { ...LUCK_POP, width: 1280 };
// History's pop-out (/?pop=events): the feed alone, narrow, its filters and Replay buttons as in the panel.
const HISTORY_POP = { ...LUCK_POP, width: 560, height: 820, minWidth: 380, minHeight: 300 };
// The Chat page's pop-out (/?pop=livechat): the chat to read on a second monitor, narrow and tall. It opens where it was
// last closed, at that size (CHAT_POP_FILE).
const CHAT_POP_FILE = path.join(DATA_DIR, 'chat-window.json');
const chatPop = () => {
  const { maximized, ...bounds } = savedBounds(CHAT_POP_FILE, {});
  return { ...LUCK_POP, width: 420, height: 820, minWidth: 340, minHeight: 300, ...bounds };
};
const popOf = (url) => {
  const u = new URL(url);
  if (u.pathname === '/crypto-popout.html') return POPOUT;
  const pop = u.searchParams.get('pop');
  return pop === 'livechat' ? chatPop() : ({ luck: LUCK_POP, battle: BATTLE_POP, clips: BATTLE_POP, events: HISTORY_POP }[pop] ?? null);
};
ipcMain.on('window:onTop', (e, on) => BrowserWindow.fromWebContents(e.sender)?.setAlwaysOnTop(on === true));

// Song Request (panel/js/songrequest.js) plays a video YouTube won't embed in YouTube's own page, in a <webview> of the
// panel: it may load a YouTube video's page and nothing else, never with a preload or Node. In it, YouTube stays on
// YouTube; its links to other sites and new windows open in the browser.
const YT_VIDEO = /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/;
const onYouTube = (url) => URL.canParse(url) && /^(www\.|m\.)?youtube\.com$/.test(new URL(url).hostname);
app.on('web-contents-created', (e, wc) => {
  wc.on('will-attach-webview', (ev, prefs, params) => {
    delete prefs.preload;
    Object.assign(prefs, { nodeIntegration: false, contextIsolation: true, sandbox: true });
    if (!own(wc.getURL()) || !YT_VIDEO.test(params.src)) ev.preventDefault();
  });
  wc.on('did-attach-webview', (ev, guest) => {
    guest.setWindowOpenHandler(({ url }) => (outside(url), { action: 'deny' }));
    guest.on('will-navigate', (ev2, url) => onYouTube(url) || (ev2.preventDefault(), outside(url)));
  });
});

// Right-click, in every window (the panel, Crypto's pop-out): Electron has none of its own. In a text field: Cut, Copy,
// Paste, Select all (Cut and Copy only with text selected, Paste only with something to paste); on selected text
// elsewhere: Copy. In that window's language (i18n panel.editMenu; a pop-out can have its own). The keys (Ctrl+X / C / V
// / A) work as they always do.
const editWords = {};
const wordsOf = (lang) => (editWords[lang] ??= JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n', `${lang}.json`), 'utf8')).panel.editMenu);
app.on('web-contents-created', (e, wc) =>
  wc.on('context-menu', async (ev, p) => {
    const selected = p.selectionText.trim() !== '';
    if (!p.isEditable && !selected) return;
    const lang = await wc.executeJavaScript('document.documentElement.lang').catch(() => null);
    const W = wordsOf(lang === 'fa' ? 'fa' : 'en'),
      f = p.editFlags;
    /** @type {Electron.MenuItemConstructorOptions[]} */
    const items = p.isEditable
      ? [
          { role: 'cut', label: W.cut, enabled: selected && f.canCut },
          { role: 'copy', label: W.copy, enabled: selected && f.canCopy },
          { role: 'paste', label: W.paste, enabled: f.canPaste },
          { type: 'separator' },
          { role: 'selectAll', label: W.selectAll, enabled: f.canSelectAll },
        ]
      : [{ role: 'copy', label: W.copy }];
    if (!wc.isDestroyed()) Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(wc) ?? undefined });
  }),
);

function open() {
  const { maximized, ...bounds } = savedBounds();
  win = new BrowserWindow({
    ...bounds,
    title: 'Jarchi',
    icon: path.join(ROOT, 'assets/brand/icons', process.platform === 'win32' ? 'jarchi.ico' : 'jarchi-256.png'), // the logo, square: every size sharp
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: BAR,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), webviewTag: true }, // Song Request's YouTube page (below)
  });
  win.webContents.on('did-change-theme-color', (e, color) => tintBar(win, color));
  win.webContents.on('did-finish-load', sendUpdate);
  win.on('focus', sendUpdate);
  win.on('page-title-updated', (e) => e.preventDefault()); // the panel names its tab; the window stays "Jarchi"
  // After a restart by itself (autoRestart) the window comes back as it was, never taking the focus from what the streamer
  // is doing: in the tray, minimized or open (maximize() would take it: that waits until the window is used).
  win.once('ready-to-show', () => {
    started = true;
    const was = process.argv.includes('--updated') && update.installed?.window;
    if (!was) return maximized ? win.maximize() : win.show();
    if (maximized) win.once('focus', () => win.maximize());
    if (was === 'minimized') win.minimize();
    if (was === 'open') win.showInactive();
  });
  win.on('close', (e) => {
    saveBounds();
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  // Windows is shutting down (or the user logs off). It ends every program soon, an installer halfway too, which would
  // leave no Jarchi at all: a waiting update is marked as due instead, so the next start installs it.
  win.on('session-end', () => {
    quitting = true;
    if (updater) updater.autoInstallOnAppQuit = false;
    if (update.ready) saveReady({ since: 0 });
    server?.postMessage('quit'); // as far as Windows lets it: Jarchi's Kick and Twitch rewards paused
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (own(url)) return { action: 'allow', ...(popOf(url) && { overrideBrowserWindowOptions: popOf(url) }) };
    outside(url);
    return { action: 'deny' };
  });
  // Luck's and Song Battle's pop-outs have the panel's title bar: their window buttons take the bar's color too. A link
  // in a pop-out (a song's "Open it on YouTube", the players' own) opens in the browser, as in the panel.
  win.webContents.on('did-create-window', (child, { url }) => {
    if (popOf(url)?.titleBarOverlay) child.webContents.on('did-change-theme-color', (e, color) => tintBar(child, color));
    if (new URL(url).searchParams.get('pop') === 'livechat') child.on('close', () => saveBounds(child, CHAT_POP_FILE));
    child.webContents.setWindowOpenHandler(({ url: to }) => (outside(to), { action: 'deny' }));
    child.webContents.on('will-navigate', (e, to) => own(to) || (e.preventDefault(), outside(to)));
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (own(url)) return;
    e.preventDefault();
    outside(url);
  });
  win.loadURL(`${ORIGIN}/`);

  tray = new Tray(path.join(ROOT, 'assets/brand/icons', process.platform === 'win32' ? 'jarchi.ico' : 'jarchi-32.png'));
  tray.setToolTip('Jarchi');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Jarchi', click: show },
      { label: 'Copy OBS alerts link', click: () => clipboard.writeText(`${ORIGIN}/widgets/alerts`) },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('click', show); // right click: the menu
  tray.on('double-click', show);
}

// Updates, only in the installed app (`npm run app` has none): electron-updater looks for a newer release on GitHub
// (package.json build.publish, built into the app's app-update.yml: MamadPoker/Jarchi from v1.0.2; v1.0.1 and before
// look on MamadPoker/Jarchi-releases, which has v1.0.2 too) at start, every 30 minutes and on the About page's Check
// for updates, and downloads it in the background, without a word. It's installed when Jarchi quits (electron-updater's
// autoInstallOnAppQuit, without starting it again), at the next start after Windows shut down with it waiting
// ('session-end' in open()), on Restart (the panel's profile menu, About), or by itself once it has waited 24 hours and
// the streamer isn't live (autoRestart).
// The panel gets { ready, installed } (preload.js): ready = the downloaded update { version, notes: { en, fa, types },
// since } (its release notes, core/changelog.js; when it was downloaded), installed = the update this copy came from,
// until the panel has told the streamer. NOTES_FILE carries it over the restart. The installed app's also has check: what
// Check for updates came to (idle | checking | downloading | latest | error), so the About page shows the button only there.
const NOTES_FILE = path.join(DATA_DIR, 'update.json');
const update = { ready: null, installed: null };
let updater;

// installed only while the window is in use: the panel's "Jarchi updated" note closes by itself, so after a restart by
// itself it waits for the streamer.
function sendUpdate() {
  win?.webContents.send('update', win.isFocused() ? update : { ...update, installed: null });
}
function saveReady(fields) {
  Object.assign(update.ready, fields);
  try {
    fs.writeFileSync(NOTES_FILE, JSON.stringify(update.ready));
  } catch {}
}

// Update checks and downloads go the way Jarchi's own connections do (its proxy setting, core/net.js), asked from the
// server before each check: 'socks5://127.0.0.1:10808' or null (direct). Only electron-updater's own session gets it,
// nothing else on the PC.
function serverProxy() {
  return new Promise((resolve) => {
    if (!server) return resolve(null);
    const done = (proxy) => {
      clearTimeout(late);
      server?.off('message', got);
      resolve(proxy);
    };
    const got = (m) => m?.proxy !== undefined && done(m.proxy);
    const late = setTimeout(done, 3000, null);
    server.on('message', got);
    server.postMessage('proxy');
  });
}
const restart = () => updater.quitAndInstall(true, true); // silent install, then Jarchi starts again

// Live on Kick or Twitch now (server/routes/accounts.js)? null: one of them doesn't say.
const live = async () => (await (await fetch(`${ORIGIN}/api/live`, { signal: AbortSignal.timeout(30e3) })).json()).live;
// Every minute while an update waits. since starts over first: an install that fails is tried again a day later, not at
// every start.
async function autoRestart() {
  if (!update.ready || !(await due(update.ready.since, live)) || quitting) return;
  const state = win.isMinimized() ? 'minimized' : !win.isVisible() ? 'tray' : win.isFocused() ? undefined : 'open';
  saveReady({ since: Date.now(), window: started ? state : undefined }); // in use or only just started: it opens as always
  restart();
}

function updates() {
  app.setAppUserModelId('com.mamadpoker.jarchi'); // package.json build.appId: the Start menu shortcut's, so the taskbar keeps them together
  let since; // an update the last run left waiting: since when
  try {
    const saved = JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8'));
    if (saved.version === app.getVersion()) update.installed = saved;
    else if (newer(saved.version, app.getVersion())) since = saved.since;
  } catch {}
  update.check = 'idle';
  ipcMain.on('update:restart', restart);
  ipcMain.on('update:check', () => check(true));
  ipcMain.on('update:seen', () => {
    update.installed = null;
    if (!update.ready) fs.rmSync(NOTES_FILE, { force: true }); // else it holds the next update's notes by now
    sendUpdate();
  });

  ({ autoUpdater: updater } = require('electron-updater'));
  const { getNetSession } = require('electron-updater/out/electronHttpExecutor'); // the session its requests use
  updater.on('error', (err) => console.warn('Update:', err.message)); // offline, GitHub down: the next check tries again
  updater.on('update-downloaded', ({ version, releaseNotes }) => {
    if (update.ready?.version === version) return; // each later check finds the same download again
    // A newer one than the one waiting goes on with its 24 hours: releases days apart would never let them pass.
    since = update.ready?.since ?? since ?? Date.now();
    update.ready = { version, notes: parse(typeof releaseNotes === 'string' ? releaseNotes : ''), since };
    saveReady();
    sendUpdate();
    autoRestart();
  });
  // asked: Check for updates, so the About page shows how it went; the timed checks stay quiet.
  async function check(asked) {
    const say = (s) => asked && ((update.check = s), sendUpdate());
    say('checking');
    const proxy = await serverProxy();
    await getNetSession()
      .setProxy(proxy ? { mode: 'fixed_servers', proxyRules: proxy } : { mode: 'direct' })
      .catch(() => {});
    try {
      const found = await updater.checkForUpdates();
      if (!found?.isUpdateAvailable) return say('latest');
      say('downloading');
      await found.downloadPromise;
      say('idle'); // 'update-downloaded' has set update.ready by now: About shows its Restart
    } catch {
      say('error'); // offline, GitHub down
    }
  }
  check();
  setInterval(check, 30 * 60e3);
  setInterval(autoRestart, 60e3);
}

// Settings > Uninstall Jarchi, only in the installed app: the installer's uninstaller next to Jarchi.exe (not there
// with `npm run app` or a build that was never installed). It's told whether to keep the data (build/installer.nsh), so
// it doesn't ask again, and Jarchi quits so it can remove the files, without installing a downloaded update first.
const UNINSTALLER = path.join(path.dirname(process.execPath), 'Uninstall Jarchi.exe');
const installed = () => app.isPackaged && fs.existsSync(UNINSTALLER);
ipcMain.handle('app:installed', installed);
ipcMain.on('app:uninstall', (e, keep) => {
  if (!installed()) return;
  spawn(UNINSTALLER, [keep ? '--keep-app-data' : '--delete-app-data'], { detached: true, stdio: 'ignore' }).unref();
  if (updater) updater.autoInstallOnAppQuit = false;
  app.quit();
});

// The installed app's key for the Kick and Twitch logins in its data folder (core/secrets.js seals them with it):
// random, kept in KEY_FILE encrypted by Electron safeStorage (Windows DPAPI: only this Windows user on this PC can read
// it), handed to the server process in its environment. One that can't be read any more (the folder copied to another
// PC or Windows user) is moved aside for a new one: the logins sealed with it need connecting again, nothing else is
// lost. No safeStorage, or a new key can't be saved: no key, the logins stay plain text as in a dev run. Windows'
// own key moved on (shouldReEncrypt): the same key is saved again with the new one.
const KEY_FILE = path.join(DATA_DIR, 'secrets.key');
async function secretKey() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return '';
  let key,
    fresh = false;
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(fs.readFileSync(KEY_FILE));
    if (!shouldReEncrypt) return result;
    key = result;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn(`secrets.key unreadable (${err.message}): moved aside, Kick and Twitch need connecting again`);
      try {
        fs.renameSync(KEY_FILE, `${KEY_FILE}.broken-${Date.now()}`);
      } catch {}
    }
    key = crypto.randomBytes(32).toString('base64');
    fresh = true;
  }
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(KEY_FILE, await safeStorage.encryptStringAsync(key));
  } catch {
    if (fresh) return ''; // never a key that isn't saved: the next start couldn't open what it sealed
  }
  return key;
}

if (!app.requestSingleInstanceLock())
  app.quit(); // one Jarchi at a time: the first one shows its window instead
else {
  app.on('second-instance', show);
  // Quitting waits for the server's goodbye (server/index.js: the last usage ping, Jarchi's Kick and Twitch rewards paused), 5 s at most.
  let bye = false;
  app.on('before-quit', (e) => {
    quitting = true;
    if (bye || !server) return;
    bye = true;
    e.preventDefault();
    const go = () => {
      clearTimeout(late);
      app.quit();
    };
    const late = setTimeout(go, 5000);
    server.on('message', (m) => m === 'bye' && go());
    server.postMessage('quit');
  });
  app.whenReady().then(async () => {
    const key = app.isPackaged ? await secretKey() : '';
    // In its own process, the server's work (chat, alerts, files, the widgets' requests) never holds up the window. It
    // says when it's listening. If it stops (e.g. `npm start` already has the port), so does the app, with the server's
    // last error lines in a message: there's no console here.
    // Its output is piped, never 'inherit': started from a shortcut, Jarchi has no stdout, and handing that missing
    // handle to the server crashes the app at once (Chromium: "Check failed: The handle is invalid"). Echoed, it shows
    // in a terminal as before; with no console, Node drops it. JARCHI_INSTALLED: the usage ping says installed app or not.
    // JARCHI_SECRET_KEY: the logins' key, in the installed app only (`npm run app` shares ./data with `npm start`).
    server = utilityProcess.fork(path.join(ROOT, 'server/index.js'), [], {
      serviceName: 'Jarchi server',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, JARCHI_INSTALLED: installed() ? '1' : '', JARCHI_SECRET_KEY: key },
    });
    server.stdout.on('data', (d) => process.stdout.write(d));
    let errors = '';
    server.stderr.on('data', (d) => {
      process.stderr.write(d);
      errors = (errors + d).slice(-1500);
    });
    server.once('message', () => {
      open();
      if (app.isPackaged) updates();
    });
    server.on('exit', (code) => {
      server = null;
      if (quitting) return;
      dialog.showErrorBox('Jarchi', `Jarchi stopped (code ${code}).\n\n${errors}`.trim());
      app.quit();
    });
  });
}
