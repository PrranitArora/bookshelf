/* BookShelf renderer logic */

const ipc = window.api;

// Guard: if contextBridge didn't wire up, show a visible error instead of
// silent broken buttons.
if (!ipc) {
  document.addEventListener('DOMContentLoaded', () => {
    document.body.innerHTML =
      '<div style="padding:40px;font-family:sans-serif">' +
      '<h2 style="color:#c0392b">Initialization error</h2>' +
      '<p>window.api is not defined — the preload script did not load. ' +
      'Press F12 to open DevTools and check the Console for details.</p></div>';
  });
  throw new Error('window.api is undefined');
}

// Lazy pdf.js init — NOT at the top level so a missing pdfjsLib global
// only fails when a PDF is actually opened, never on startup.
let pdfjsReady = false;
function initPdfJs() {
  if (pdfjsReady) return;
  if (typeof pdfjsLib === 'undefined') throw new Error('pdf.js failed to load (pdfjsLib is undefined)');
  // Use an absolute file:// URL so the Web Worker resolves correctly inside
  // a packaged asar on any machine.
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.js', location.href).href;
  pdfjsReady = true;
}

// ---- State ----
let library = [];          // array of book records
let current = null;        // currently open book record
let pdfDoc = null;         // pdf.js document
let pageNum = 1;           // current page being viewed
let totalPages = 0;
let zoom = 1.0;            // render scale multiplier
let rendering = false;     // guard against overlapping renders
let pendingPage = null;    // page requested while a render was in flight
let notesText = '';        // raw .txt contents for the current book

// ---- Element refs ----
const el = (id) => document.getElementById(id);
const libraryView = el('library-view');
const readerView = el('reader-view');
const grid = el('grid');
const emptyState = el('empty-state');

const canvas = el('pdf-canvas');
const ctx = canvas.getContext('2d');

// ===================================================================
// Library (main screen)
// ===================================================================

// Scan the library folder for new PDFs, update the grid, then generate
// thumbnails/page-counts for any newly discovered books in the background.
async function loadLibrary() {
  library = await ipc.scanLibrary();
  await renderGrid();
  generateMissingThumbs();
}

async function renderGrid() {
  grid.innerHTML = '';
  if (!library.length) {
    emptyState.classList.remove('hidden');
    grid.classList.add('hidden');
    return;
  }
  emptyState.classList.add('hidden');
  grid.classList.remove('hidden');

  for (const book of library) {
    const card = document.createElement('div');
    card.className = 'card';
    card.title = book.title;

    const thumbUrl = await ipc.thumbUrl(book.id);
    const pct = book.totalPages ? Math.round((book.currentPage / book.totalPages) * 100) : 0;
    const bmCount = (book.bookmarks || []).length;

    card.innerHTML = `
      <div class="thumb">
        ${thumbUrl ? `<img src="${thumbUrl}" alt="">` : `<div class="thumb-fallback">📄</div>`}
        <button class="del" title="Remove from shelf">✕</button>
      </div>
      <div class="card-title">${escapeHtml(book.title)}</div>
      <div class="progress"><div class="bar" style="width:${pct}%"></div></div>
      <div class="card-meta">
        <span>${book.totalPages ? `p.${book.currentPage}/${book.totalPages} · ${pct}%` : 'not opened'}</span>
        <span>${bmCount ? `★ ${bmCount}` : ''}</span>
      </div>`;

    card.querySelector('.thumb img, .thumb-fallback')?.addEventListener('click', () => openReader(book.id));
    card.querySelector('.card-title').addEventListener('click', () => openReader(book.id));
    card.querySelector('.del').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`Remove "${book.title}" from your shelf?\n\nThis deletes the copied PDF and its notes.`)) {
        await ipc.deleteBook(book.id);
        await loadLibrary();
      }
    });

    grid.appendChild(card);
  }
}

// Generate thumbnails and page counts for every book that is missing them.
// Called after each scan so newly dropped PDFs get processed in the background.
async function generateMissingThumbs() {
  const unprocessed = library.filter(b => !b.totalPages);
  for (const book of unprocessed) {
    try { await generateThumbAndMeta(book); } catch (err) { console.error('thumb/meta failed for', book.title, err); }
  }
}

async function generateThumbAndMeta(book) {
  initPdfJs();
  const bytes = await ipc.bookRead(book.file);
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes) }).promise;
  book.totalPages = doc.numPages;

  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const targetW = 300;
  const scale = targetW / viewport.width;
  const vp = page.getViewport({ scale });

  const off = document.createElement('canvas');
  off.width = Math.ceil(vp.width);
  off.height = Math.ceil(vp.height);
  await page.render({ canvasContext: off.getContext('2d'), viewport: vp }).promise;

  await ipc.saveThumb(book.id, off.toDataURL('image/png'));

  // Persist totalPages back to the library record.
  const idx = library.findIndex(b => b.id === book.id);
  if (idx >= 0) library[idx].totalPages = doc.numPages;
  await ipc.saveLibrary(library);
  doc.destroy();
  await renderGrid();
}

// ===================================================================
// Reader
// ===================================================================

async function openReader(id) {
  current = library.find(b => b.id === id);
  if (!current) return;

  current.lastOpenedAt = new Date().toISOString();
  el('reader-title').textContent = current.title;

  libraryView.classList.add('hidden');
  readerView.classList.remove('hidden');
  showTab('read');

  // Load notes for this book.
  notesText = await ipc.loadNotesFile(current.id);
  el('book-notes').value = notesText;

  // Load the PDF.
  initPdfJs();
  const bytes = await ipc.bookRead(current.file);
  pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes) }).promise;
  totalPages = pdfDoc.numPages;
  if (!current.totalPages) current.totalPages = totalPages;
  el('page-total').textContent = totalPages;
  el('page-input').max = totalPages;

  pageNum = Math.min(Math.max(current.currentPage || 1, 1), totalPages);
  zoom = 1.0;
  updateZoomLabel();
  refreshBookmarkUI();
  await renderPage(pageNum);
}

async function renderPage(n) {
  if (!pdfDoc) return;
  n = Math.min(Math.max(n, 1), totalPages);
  if (rendering) { pendingPage = n; return; }
  rendering = true;

  const page = await pdfDoc.getPage(n);

  // Fit to available width, then apply zoom.
  const wrap = el('canvas-wrap');
  const base = page.getViewport({ scale: 1 });
  const fitScale = (wrap.clientWidth - 48) / base.width;
  const viewport = page.getViewport({ scale: Math.max(0.2, fitScale * zoom) });

  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  pageNum = n;
  el('canvas-wrap').scrollTop = 0;
  el('page-input').value = n;
  el('page-notes-label').textContent = `Notes for page ${n}`;
  el('page-notes').value = getPageNote(n);
  refreshBookmarkUI();

  // Persist reading progress (debounced).
  current.currentPage = n;
  scheduleLibrarySave();

  rendering = false;
  if (pendingPage !== null) {
    const p = pendingPage; pendingPage = null;
    renderPage(p);
  }
}

function goPage(n) { renderPage(n); }

// ---- Bookmarks ----
function isBookmarked(n) { return (current.bookmarks || []).includes(n); }

function toggleBookmark() {
  current.bookmarks = current.bookmarks || [];
  const i = current.bookmarks.indexOf(pageNum);
  if (i >= 0) current.bookmarks.splice(i, 1);
  else current.bookmarks.push(pageNum);
  current.bookmarks.sort((a, b) => a - b);
  scheduleLibrarySave();
  refreshBookmarkUI();
}

function refreshBookmarkUI() {
  const btn = el('bookmark-btn');
  btn.textContent = isBookmarked(pageNum) ? '★ Bookmarked' : '☆ Bookmark';
  btn.classList.toggle('active', isBookmarked(pageNum));

  const sel = el('bookmark-select');
  sel.innerHTML = '<option value="">Bookmarks…</option>';
  for (const p of (current.bookmarks || [])) {
    const o = document.createElement('option');
    o.value = p; o.textContent = `Page ${p}`;
    sel.appendChild(o);
  }
}

// ---- Zoom ----
function setZoom(z) { zoom = Math.min(4, Math.max(0.25, z)); updateZoomLabel(); renderPage(pageNum); }
function updateZoomLabel() { el('zoom-label').textContent = `${Math.round(zoom * 100)}%`; }

// ===================================================================
// Notes  (single .txt per book, page-marked with "### Page N")
// ===================================================================

const PAGE_RE = /^###\s*Page\s+(\d+)\s*$/i;

// Parse raw text into { preamble, pages: Map<number,string> }.
// Lenient: lines before the first header become preamble; lines under a
// header (including blanks) belong to that page until the next header.
function parseNotes(raw) {
  const lines = (raw || '').split(/\r?\n/);
  const pages = new Map();
  let preamble = [];
  let curPage = null;
  let buf = [];

  const flush = () => {
    if (curPage !== null) pages.set(curPage, buf.join('\n').replace(/^\n+|\n+$/g, ''));
  };

  for (const line of lines) {
    const m = PAGE_RE.exec(line);
    if (m) {
      flush();
      curPage = parseInt(m[1], 10);
      buf = [];
    } else if (curPage === null) {
      preamble.push(line);
    } else {
      buf.push(line);
    }
  }
  flush();
  return { preamble: preamble.join('\n').replace(/^\n+|\n+$/g, ''), pages };
}

// Rebuild raw text from a parsed structure (pages sorted ascending).
function serializeNotes({ preamble, pages }) {
  const parts = [];
  if (preamble && preamble.trim()) parts.push(preamble.trim());
  const nums = [...pages.keys()].filter(n => (pages.get(n) || '').trim() !== '').sort((a, b) => a - b);
  for (const n of nums) {
    parts.push(`### Page ${n}\n${pages.get(n).trim()}`);
  }
  return parts.join('\n\n') + (parts.length ? '\n' : '');
}

function getPageNote(n) {
  return parseNotes(notesText).pages.get(n) || '';
}

async function savePageNote(n, text) {
  const parsed = parseNotes(notesText);
  if (text.trim()) parsed.pages.set(n, text);
  else parsed.pages.delete(n);
  notesText = serializeNotes(parsed);
  el('book-notes').value = notesText; // keep Notes tab in sync
  await ipc.saveNotesFile(current.id, notesText);
}

async function reloadNotesFromDisk() {
  if (!current) return;
  notesText = await ipc.loadNotesFile(current.id);
  el('book-notes').value = notesText;
  el('page-notes').value = getPageNote(pageNum);
}

// ===================================================================
// Tabs / view switching
// ===================================================================

function showTab(which) {
  const read = which === 'read';
  el('read-pane').classList.toggle('hidden', !read);
  el('notes-pane').classList.toggle('hidden', read);
  el('tab-read').classList.toggle('active', read);
  el('tab-notes').classList.toggle('active', !read);
  if (read && pdfDoc) renderPage(pageNum); // re-fit after layout change
}

function backToLibrary() {
  if (pdfDoc) { pdfDoc.destroy(); pdfDoc = null; }
  current = null;
  readerView.classList.add('hidden');
  libraryView.classList.remove('hidden');
  loadLibrary();
}

// ===================================================================
// Persistence helpers (debounced)
// ===================================================================

let libSaveTimer = null;
function scheduleLibrarySave() {
  clearTimeout(libSaveTimer);
  libSaveTimer = setTimeout(() => ipc.saveLibrary(library), 400);
}

let pageNoteTimer = null;
function schedulePageNoteSave() {
  clearTimeout(pageNoteTimer);
  const n = pageNum;
  const text = el('page-notes').value;
  pageNoteTimer = setTimeout(() => savePageNote(n, text), 500);
}

let bookNoteTimer = null;
function scheduleBookNoteSave() {
  clearTimeout(bookNoteTimer);
  bookNoteTimer = setTimeout(async () => {
    notesText = el('book-notes').value;
    await ipc.saveNotesFile(current.id, notesText);
    if (el('page-notes')) el('page-notes').value = getPageNote(pageNum);
  }, 500);
}

// ===================================================================
// Utils
// ===================================================================

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ===================================================================
// Wire up events
// ===================================================================

el('open-data-btn').addEventListener('click', () => ipc.openDataDir());
el('open-library-btn').addEventListener('click', () => ipc.openLibraryDir());
el('empty-open-library-btn').addEventListener('click', () => ipc.openLibraryDir());
el('back-btn').addEventListener('click', backToLibrary);

el('tab-read').addEventListener('click', () => showTab('read'));
el('tab-notes').addEventListener('click', () => showTab('notes'));

el('prev-btn').addEventListener('click', () => goPage(pageNum - 1));
el('next-btn').addEventListener('click', () => goPage(pageNum + 1));
el('page-input').addEventListener('change', (e) => {
  const n = parseInt(e.target.value, 10);
  if (!isNaN(n)) goPage(n);
});

el('zoom-in').addEventListener('click', () => setZoom(zoom + 0.2));
el('zoom-out').addEventListener('click', () => setZoom(zoom - 0.2));

el('bookmark-btn').addEventListener('click', toggleBookmark);
el('bookmark-select').addEventListener('change', (e) => {
  const n = parseInt(e.target.value, 10);
  if (!isNaN(n)) goPage(n);
  e.target.value = '';
});

el('page-notes').addEventListener('input', schedulePageNoteSave);
el('book-notes').addEventListener('input', scheduleBookNoteSave);
el('notes-reload').addEventListener('click', reloadNotesFromDisk);
el('notes-external').addEventListener('click', () => ipc.openNotesExternally(current.id));

// Keyboard nav while reading.
document.addEventListener('keydown', (e) => {
  if (readerView.classList.contains('hidden')) return;
  if (document.activeElement && document.activeElement.tagName === 'TEXTAREA') return;
  if (document.activeElement && document.activeElement.id === 'page-input') return;
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { goPage(pageNum - 1); e.preventDefault(); }
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { goPage(pageNum + 1); e.preventDefault(); }
});

// Re-fit the page when the window resizes.
let resizeTimer = null;
window.addEventListener('resize', () => {
  if (!pdfDoc || el('read-pane').classList.contains('hidden')) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderPage(pageNum), 150);
});

// On focus: rescan for newly dropped PDFs (library screen) and reload notes
// for the open book (reader screen) so external .txt edits come through.
ipc.onWindowFocused(() => {
  if (current) reloadNotesFromDisk();
  if (libraryView && !libraryView.classList.contains('hidden')) loadLibrary();
});

// Boot.
loadLibrary();
