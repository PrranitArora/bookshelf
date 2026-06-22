const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const dataDir = app.isPackaged
  ? path.join(os.homedir(), 'Documents', 'BookShelf')
  : path.join(__dirname, 'data');

const libraryDir = path.join(dataDir, 'library'); // copied PDF files
const notesDir   = path.join(dataDir, 'notes');   // one .txt per book
const thumbsDir  = path.join(dataDir, 'thumbs');  // cached first-page PNGs
const libraryFile = path.join(dataDir, 'library.json');

function ensureDataFiles() {
  for (const d of [dataDir, libraryDir, notesDir, thumbsDir]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
  if (!fs.existsSync(libraryFile)) fs.writeFileSync(libraryFile, '[]', 'utf8');
}

function loadLibrary() {
  try { return JSON.parse(fs.readFileSync(libraryFile, 'utf8')); }
  catch { return []; }
}

function saveLibrary(list) {
  fs.writeFileSync(libraryFile, JSON.stringify(list, null, 2), 'utf8');
}

// Make a filesystem-safe, readable slug from a title.
function slugify(title) {
  const base = String(title || 'book')
    .replace(/\.pdf$/i, '')
    .replace(/[^a-z0-9 _-]/gi, '')
    .trim()
    .replace(/\s+/g, '-')
    .toLowerCase()
    .slice(0, 60) || 'book';
  return base;
}

// Ensure a notes filename is unique inside notesDir.
function uniqueNotesName(slug) {
  let name = `${slug}.txt`;
  if (!fs.existsSync(path.join(notesDir, name))) return name;
  let i = 2;
  while (fs.existsSync(path.join(notesDir, `${slug}-${i}.txt`))) i++;
  return `${slug}-${i}.txt`;
}

function genId() {
  return `b_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#f6efe2',
    title: 'BookShelf',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // F12 opens DevTools in any build — useful for diagnosing packaged issues.
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.key === 'F12' && input.type === 'keyDown') win.webContents.openDevTools();
  });

  // Tell the renderer when the window regains focus so it can re-read
  // notes/library that may have been edited externally on disk.
  win.on('focus', () => win.webContents.send('window:focused'));
  return win;
}

// --- IPC: library ---
ipcMain.handle('library:load', () => loadLibrary());
ipcMain.handle('library:save', (_e, list) => { saveLibrary(list); return true; });

// --- IPC: books ---

// Scan libraryDir for PDFs not yet tracked in library.json and register them.
ipcMain.handle('library:scan', () => {
  const list = loadLibrary();
  const knownFiles = new Set(list.map(b => b.file));

  let changed = false;
  let files;
  try { files = fs.readdirSync(libraryDir); } catch { files = []; }

  for (const fileName of files) {
    if (!fileName.toLowerCase().endsWith('.pdf')) continue;
    if (knownFiles.has(fileName)) continue;

    const id = genId();
    const title = path.basename(fileName, path.extname(fileName));
    const notesFile = uniqueNotesName(slugify(title));
    fs.writeFileSync(path.join(notesDir, notesFile), '', 'utf8');

    list.push({
      id,
      title,
      file: fileName,
      notesFile,
      totalPages: 0,
      currentPage: 1,
      bookmarks: [],
      addedAt: new Date().toISOString(),
      lastOpenedAt: null
    });
    changed = true;
  }

  if (changed) saveLibrary(list);
  return list;
});

ipcMain.handle('book:read', (_e, file) => {
  // Return the raw PDF bytes so pdf.js can load via { data } — avoids any
  // file:// fetch / webSecurity issues in the renderer.
  return fs.readFileSync(path.join(libraryDir, file));
});

ipcMain.handle('book:delete', (_e, id) => {
  const list = loadLibrary();
  const book = list.find(b => b.id === id);
  if (book) {
    for (const p of [
      path.join(libraryDir, book.file || ''),
      path.join(notesDir, book.notesFile || ''),
      path.join(thumbsDir, `${id}.png`)
    ]) {
      try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch { /* ignore */ }
    }
  }
  saveLibrary(list.filter(b => b.id !== id));
  return true;
});

// --- IPC: notes (.txt per book) ---
function notesPathFor(id) {
  const book = loadLibrary().find(b => b.id === id);
  if (!book || !book.notesFile) return null;
  return path.join(notesDir, book.notesFile);
}

ipcMain.handle('notes:loadFile', (_e, id) => {
  const p = notesPathFor(id);
  try { return p ? fs.readFileSync(p, 'utf8') : ''; } catch { return ''; }
});

ipcMain.handle('notes:saveFile', (_e, id, text) => {
  const p = notesPathFor(id);
  if (p) fs.writeFileSync(p, text, 'utf8');
  return true;
});

ipcMain.handle('notes:openExternally', (_e, id) => {
  const p = notesPathFor(id);
  if (p) shell.openPath(p);
  return true;
});

// --- IPC: thumbnails ---
ipcMain.handle('thumb:save', (_e, id, dataUrl) => {
  const m = /^data:image\/\w+;base64,(.+)$/.exec(dataUrl || '');
  if (!m) return false;
  fs.writeFileSync(path.join(thumbsDir, `${id}.png`), Buffer.from(m[1], 'base64'));
  return true;
});

ipcMain.handle('thumb:url', (_e, id) => {
  const p = path.join(thumbsDir, `${id}.png`);
  if (!fs.existsSync(p)) return null;
  return 'file://' + p.replace(/\\/g, '/');
});

// --- IPC: misc ---
ipcMain.handle('paths:dataDir', () => dataDir);
ipcMain.handle('paths:openDataDir', async () => {
  const err = await shell.openPath(dataDir);
  if (err) throw new Error(err);
  return true;
});
ipcMain.handle('paths:openLibraryDir', async () => {
  const err = await shell.openPath(libraryDir);
  if (err) throw new Error(err);
  return true;
});

app.whenReady().then(() => {
  ensureDataFiles();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
