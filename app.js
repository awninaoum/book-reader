// The screens: "My books" and the reading page.

import { APP_VERSION, LOOSE_GROUP_NAME, isDemoMode } from './config.js';
import { driveSource, prepare as prepareGoogle, AuthNeeded } from './drive.js';
import { demoSource, sampleProgress } from './demo.js';
import { ProgressStore } from './progress.js';
import { makeKeys, readJson, writeJson, savePdf, getPdf, deletePdf, listSavedIds, askToKeepStorage } from './storage.js';
import { mountNotes } from './notes.js';

const DEMO = isDemoMode();
const source = DEMO ? demoSource : driveSource;
const keys = makeKeys(DEMO ? 'bookreader.demo' : 'bookreader');

if (DEMO && !localStorage.getItem(keys.progress)) writeJson(keys.progress, sampleProgress());

const progress = new ProgressStore(keys.progress, source, () => { if (!readerOpen()) renderHome(); });

const state = {
  books: (readJson(keys.books, null) || {}).books || [],
  listLoading: false,
  listError: '',
  saved: new Set(),
  downloads: new Map(), // book id -> 0..1 while downloading
  search: '',
};

const $ = (id) => document.getElementById(id);
const els = {
  home: $('home'), reader: $('reader'),
  demoBanner: $('demo-banner'), connectBanner: $('connect-banner'), connectText: $('connect-text'),
  connectBtn: $('connect-btn'), refresh: $('refresh'), syncLine: $('sync-line'),
  cont: $('continue'), search: $('search'), readingList: $('reading-list'),
  doneTitle: $('done-title'), doneList: $('done-list'), foot: $('foot'),
  back: $('back'), readerTitle: $('reader-title'), notesSlot: $('notes-slot'),
  zoomIn: $('zoom-in'), zoomOut: $('zoom-out'), scroller: $('page-scroller'),
  canvas: $('page-canvas'), readerMsg: $('reader-msg'),
  prev: $('prev'), next: $('next'), pageInfo: $('page-info'), markDone: $('mark-done'),
  sheet: $('sheet'), sheetTitle: $('sheet-title'), sheetActions: $('sheet-actions'), sheetClose: $('sheet-close'),
  toast: $('toast'),
};

// ---------- small helpers ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function niceGroup(name) {
  return name === LOOSE_GROUP_NAME ? name : name.replace(/^\d+\s*[-._)]?\s*/, '') || name;
}

function fmtDate(t) {
  return t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

function ago(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h > 1 ? 's' : ''} ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  return `on ${fmtDate(t)}`;
}

let toastTimer;
function toast(msg, ms = 3500) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms);
}

function findBook(id) {
  return state.books.find((b) => b.id === id) || null;
}

function bookName(id) {
  const b = findBook(id);
  if (b) return b.name;
  const r = progress.get(id);
  return (r && r.name) || 'Book';
}

const ICON_SAVED = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M17 1H7a2 2 0 0 0-2 2v18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V3a2 2 0 0 0-2-2zm0 18H7V5h10v14zm-6.2-3.4L8 12.8l1.4-1.4 1.4 1.4 3.8-3.8L16 10.4z"/></svg>';
const ICON_CLOUD = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96zM19 18H6c-2.21 0-4-1.79-4-4s1.79-4 4-4h.71A5.5 5.5 0 0 1 12 6a5.5 5.5 0 0 1 5.5 5.5v.5H19a3 3 0 0 1 0 6z"/></svg>';

function where(id) {
  if (state.downloads.has(id)) {
    return `<span class="where busy" title="Downloading">${Math.round(state.downloads.get(id) * 100)}%</span>`;
  }
  return state.saved.has(id)
    ? `<span class="where saved" title="Saved on this device, opens without internet">${ICON_SAVED}</span>`
    : `<span class="where online" title="Needs internet the first time">${ICON_CLOUD}</span>`;
}

// ---------- My books screen ----------

function renderHome() {
  els.demoBanner.hidden = !DEMO;
  const connected = source.isConnected();
  const online = navigator.onLine;

  els.connectBanner.hidden = DEMO || connected || !online;
  els.connectText.textContent = source.hasSignedInBefore()
    ? 'Tap Connect to sync your pages and see new books.'
    : 'Connect to Google Drive to see your Books folder.';

  let sync = '';
  if (!online) sync = 'No internet. Your pages are saved on this device and will sync later.';
  else if (!DEMO && connected) {
    if (progress.syncing) sync = 'Syncing…';
    else if (progress.lastError) sync = 'Could not sync just now. Your pages are safe on this device.';
    else if (progress.lastSyncedAt) sync = `Synced ${ago(progress.lastSyncedAt)}`;
  }
  els.syncLine.textContent = sync;
  els.refresh.classList.toggle('spin', state.listLoading);

  const recs = progress.all();
  const q = state.search.trim().toLowerCase();
  const match = (b) => !q || b.name.toLowerCase().includes(q) || (b.subpath || '').toLowerCase().includes(q) || b.group.toLowerCase().includes(q);

  // Continue reading: the book read most recently that is not done.
  const inProgress = state.books
    .filter((b) => recs[b.id] && !recs[b.id].done && recs[b.id].lastOpened)
    .sort((a, b) => recs[b.id].lastOpened - recs[a.id].lastOpened);
  const top = inProgress[0];
  if (top && !q) {
    const r = recs[top.id];
    const pct = r.pages ? Math.round((r.page / r.pages) * 100) : 0;
    els.cont.innerHTML = `
      <div class="continue-card" data-open="${esc(top.id)}">
        <div class="continue-label">Continue reading</div>
        <div class="continue-title">${esc(top.name)}</div>
        <div class="continue-sub">Page ${r.page} of ${r.pages || '?'} · ${pct}% ${where(top.id)}</div>
        <div class="bar"><span style="width:${pct}%"></span></div>
        <button class="btn light" type="button" data-open="${esc(top.id)}">Open at page ${r.page}</button>
      </div>`;
  } else {
    els.cont.innerHTML = '';
  }

  // Reading list, grouped by subject (the subfolders of Books).
  const reading = state.books.filter((b) => !(recs[b.id] && recs[b.id].done) && match(b));
  const groups = new Map();
  for (const b of reading) {
    if (!groups.has(b.group)) groups.set(b.group, []);
    groups.get(b.group).push(b);
  }
  const groupNames = [...groups.keys()].sort((a, b) => {
    if (a === LOOSE_GROUP_NAME) return 1;
    if (b === LOOSE_GROUP_NAME) return -1;
    return a.localeCompare(b, undefined, { numeric: true });
  });

  let html = '';
  if (!state.books.length) {
    if (state.listLoading) html = '<p class="empty">Loading your books…</p>';
    else if (state.listError) html = `<p class="empty">${esc(state.listError)}</p>`;
    else if (!DEMO && !connected) html = '<p class="empty">Your books will show here after you connect.</p>';
    else html = '<p class="empty">No PDF books found in your Books folder yet.</p>';
  } else if (!reading.length) {
    html = `<p class="empty">${q ? 'No book matches your search.' : 'Everything is read. Well done!'}</p>`;
  }
  for (const g of groupNames) {
    const list = groups.get(g).sort((a, b) => {
      const ra = recs[a.id], rb = recs[b.id];
      const la = (ra && ra.lastOpened) || 0, lb = (rb && rb.lastOpened) || 0;
      if (la !== lb) return lb - la; // started books first
      return (a.subpath + a.name).localeCompare(b.subpath + b.name, undefined, { numeric: true });
    });
    html += `<details class="group" open><summary>${esc(niceGroup(g))}<span class="count">${list.length}</span></summary>`;
    for (const b of list) html += rowHtml(b, recs[b.id]);
    html += '</details>';
  }
  els.readingList.innerHTML = html;

  // Done list
  const done = state.books
    .filter((b) => recs[b.id] && recs[b.id].done && match(b))
    .sort((a, b) => (recs[b.id].doneAt || 0) - (recs[a.id].doneAt || 0));
  els.doneTitle.hidden = !done.length;
  els.doneList.innerHTML = done.map((b) => rowHtml(b, recs[b.id])).join('');

  els.foot.textContent = `Version ${APP_VERSION}${DEMO ? ' · sample mode' : ''}`;
}

function rowHtml(b, r) {
  let sub;
  let bar = '';
  if (r && r.done) {
    sub = `Finished ${fmtDate(r.doneAt)}`;
  } else if (r && r.lastOpened) {
    const pct = r.pages ? Math.round((r.page / r.pages) * 100) : 0;
    sub = `Page ${r.page} of ${r.pages || '?'} · ${pct}% · read ${ago(r.lastOpened)}`;
    bar = `<div class="bar thin"><span style="width:${pct}%"></span></div>`;
  } else {
    sub = 'Not started';
  }
  const path = b.subpath ? `<div class="row-path">${esc(b.subpath)}</div>` : '';
  return `
    <div class="row${r && r.done ? ' is-done' : ''}" data-open="${esc(b.id)}">
      <div class="row-main">
        <div class="row-title">${esc(b.name)}</div>
        ${path}
        <div class="row-sub">${esc(sub)}</div>
        ${bar}
      </div>
      ${where(b.id)}
      <button class="more" type="button" data-more="${esc(b.id)}" aria-label="Options for ${esc(b.name)}">⋯</button>
    </div>`;
}

// ---------- book list from Drive ----------

async function refreshList() {
  if (state.listLoading) return;
  if (!navigator.onLine) { toast('No internet. Showing the books you already have.'); return; }
  state.listLoading = true;
  state.listError = '';
  renderHome();
  try {
    const books = await source.listBooks();
    state.books = books;
    writeJson(keys.books, { fetchedAt: Date.now(), books });
    // A book taken out of the Drive folder is also taken off this device.
    if (books.length) {
      const ids = new Set(books.map((b) => b.id));
      for (const id of state.saved) if (!ids.has(id)) { await deletePdf(id); state.saved.delete(id); }
    }
  } catch (err) {
    if (err instanceof AuthNeeded) state.listError = '';
    else state.listError = `Could not load the book list. ${err.message || ''}`.trim();
    if (state.books.length && state.listError) toast(state.listError);
  } finally {
    state.listLoading = false;
    renderHome();
  }
}

function connectThen(fn) {
  // Called straight from a tap, so the Google window is allowed to open.
  return source.connect()
    .then(() => { renderHome(); progress.sync(); return fn && fn(); })
    .catch((err) => { toast(err.message || 'Could not connect to Google Drive.'); renderHome(); });
}

// ---------- download / save for offline ----------

async function downloadAndSave(book) {
  if (state.downloads.has(book.id)) return null;
  state.downloads.set(book.id, 0);
  renderHome();
  try {
    const blob = await source.downloadBook(book, (f) => {
      state.downloads.set(book.id, f);
      if (readerOpen() && current.id === book.id) showMsg(`Downloading the book… ${Math.round(f * 100)}%`);
      else updateRowProgress(book.id, f);
    });
    await savePdf(book.id, blob, { modifiedTime: book.modifiedTime });
    state.saved.add(book.id);
    askToKeepStorage();
    return blob;
  } finally {
    state.downloads.delete(book.id);
    if (!readerOpen()) renderHome();
  }
}

function updateRowProgress(id, f) {
  document.querySelectorAll(`[data-open="${CSS.escape(id)}"] .where`).forEach((el) => {
    el.className = 'where busy';
    el.innerHTML = '';
    el.textContent = `${Math.round(f * 100)}%`;
  });
}

// ---------- book options sheet ----------

function openSheet(id) {
  const b = findBook(id);
  if (!b) return;
  const r = progress.get(id);
  const actions = [];
  actions.push(['open', r && r.lastOpened ? `Open at page ${r.page}` : 'Open']);
  if (state.saved.has(id)) actions.push(['remove', 'Remove from this device']);
  else actions.push(['save', 'Save on this device for offline reading']);
  if (r && r.done) actions.push(['undone', 'Move back to the reading list']);
  else actions.push(['done', 'Mark as done']);
  if (r && r.page > 1) actions.push(['restart', 'Start again from page 1']);

  els.sheetTitle.textContent = b.name;
  els.sheetActions.innerHTML = actions
    .map(([a, label]) => `<button class="btn ghost wide" type="button" data-act="${a}" data-id="${esc(id)}">${esc(label)}</button>`)
    .join('');
  els.sheet.hidden = false;
}

function closeSheet() { els.sheet.hidden = true; }

function sheetAction(act, id) {
  const b = findBook(id);
  closeSheet();
  if (!b) return;
  if (act === 'open') openBookFromTap(id);
  else if (act === 'remove') {
    deletePdf(id).then(() => { state.saved.delete(id); renderHome(); toast('Removed from this device. It is still in your Drive.'); });
  } else if (act === 'save') {
    if (!navigator.onLine) { toast('Needs internet to save it.'); return; }
    const go = () => downloadAndSave(b).then(() => toast('Saved. It will open without internet.')).catch(showError);
    if (!source.isConnected()) connectThen(go); else go();
  } else if (act === 'done') {
    progress.markDone(id, true, b.name); toast('Moved to Done.');
  } else if (act === 'undone') {
    progress.markDone(id, false, b.name); toast('Back on the reading list.');
  } else if (act === 'restart') {
    progress.update(id, { page: 1, done: false, doneAt: null, lastOpened: Date.now() }); toast('It will open at page 1.');
  }
}

function showError(err) {
  if (err instanceof AuthNeeded) toast('Please tap Connect first.');
  else toast(err && err.message ? err.message : 'Something went wrong.');
}

// ---------- reading page ----------

let view = null; // PdfView, loaded on first use
const current = { id: null, name: '', pages: 0, page: 1 };
let openedFromList = false; // so Back returns to the list instead of leaving the app

function readerOpen() { return !els.reader.hidden; }

function showMsg(text) {
  els.readerMsg.textContent = text;
  els.readerMsg.hidden = !text;
}

function openBookFromTap(id) {
  const b = findBook(id);
  if (!b) return;
  const needsDownload = !state.saved.has(id);
  if (needsDownload && !navigator.onLine) {
    toast('This book is not saved on this device yet. Open it once with internet and it will stay saved.');
    return;
  }
  if (needsDownload && !source.isConnected()) {
    connectThen(() => goToBook(id));
    return;
  }
  goToBook(id);
}

// The real app puts the open book in the address (#/book/...), so the phone's
// Back button returns to the list. The preview can't use the address, so it
// switches screens directly.
function goToBook(id) {
  if (DEMO) { showReader(id); return; }
  openedFromList = true;
  location.hash = `#/book/${encodeURIComponent(id)}`;
}

function goHome() {
  if (DEMO) { if (readerOpen()) closeReader(); return; }
  if (openedFromList && location.hash.startsWith('#/book/')) history.back();
  else location.hash = '';
  openedFromList = false;
}

// The top and bottom bars hide while you read. Tap the middle of the page to show or hide them.
let barsTimer = null;
function setBars(show) {
  clearTimeout(barsTimer);
  els.reader.classList.toggle('bars-hidden', !show);
}
function hideBarsSoon() {
  clearTimeout(barsTimer);
  barsTimer = setTimeout(() => { if (readerOpen() && els.sheet.hidden) setBars(false); }, 2000);
}

async function showReader(id) {
  closeSheet();
  els.home.hidden = true;
  els.reader.hidden = false;
  setBars(true);
  window.scrollTo(0, 0);
  current.id = id;
  current.name = bookName(id);
  current.pages = 0;
  els.readerTitle.textContent = current.name;
  els.pageInfo.textContent = 'Page – of –';
  updateDoneButton();
  els.canvas.style.visibility = 'hidden';
  showMsg('Opening the book…');
  mountNotes(els.notesSlot, { bookId: id, getPage: () => current.page });

  try {
    if (!view) {
      const { PdfView } = await import('./reader.js');
      view = new PdfView(els.canvas, els.scroller);
    }
    let rec = await getPdf(id);
    let blob = rec && rec.blob;
    if (!blob) {
      const b = findBook(id);
      if (!b) throw new Error('This book is no longer in your Books folder.');
      if (!navigator.onLine) throw new Error('This book is not saved on this device yet. Open it once with internet.');
      showMsg('Downloading the book…');
      blob = await downloadAndSave(b);
      if (!blob) throw new Error('The book is still downloading. Please try again in a moment.');
    }
    if (current.id !== id) return; // left the page meanwhile
    const pages = await view.open(blob);
    current.pages = pages;
    const r = progress.get(id);
    const start = r && r.page ? Math.min(r.page, pages) : 1;
    await goTo(start, true);
    showMsg('');
    els.canvas.style.visibility = 'visible';
    hideBarsSoon();
  } catch (err) {
    if (current.id !== id) return;
    let msg = err && err.message ? err.message : 'Could not open this book.';
    if (err && err.name === 'PasswordException') msg = 'This PDF is locked with a password, so the app cannot open it.';
    if (err && err.name === 'InvalidPDFException') msg = 'This file does not look like a working PDF.';
    if (err instanceof AuthNeeded) msg = 'Please go back and tap Connect, then open the book again.';
    showMsg(msg);
  }
}

async function goTo(n, first = false) {
  if (!view || !view.doc) return;
  const page = Math.max(1, Math.min(current.pages, n));
  if (!first && page === current.page) return;
  current.page = page;
  els.pageInfo.textContent = `Page ${page} of ${current.pages}`;
  await view.show(page);
  if (current.id) {
    progress.setPage(current.id, page, current.pages, current.name);
    els.pageInfo.textContent = `Page ${page} of ${current.pages} · saved`;
  }
  els.prev.disabled = page <= 1;
  els.next.disabled = page >= current.pages;
  els.scroller.scrollTop = 0;
}

function updateDoneButton() {
  const r = current.id ? progress.get(current.id) : null;
  els.markDone.textContent = r && r.done ? 'Move back to reading list' : 'Mark as done';
}

function closeReader() {
  current.id = null;
  setBars(true);
  els.reader.hidden = true;
  els.home.hidden = false;
  if (view) view.close();
  showMsg('');
  renderHome();
  progress.sync();
}

function route() {
  if (DEMO) return;
  const m = location.hash.match(/^#\/book\/(.+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (current.id !== id) showReader(id);
  } else if (readerOpen()) {
    closeReader();
  }
}

// ---------- events ----------

els.readingList.addEventListener('click', onListClick);
els.doneList.addEventListener('click', onListClick);
els.cont.addEventListener('click', onListClick);

function onListClick(e) {
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); openSheet(more.dataset.more); return; }
  const open = e.target.closest('[data-open]');
  if (open) openBookFromTap(open.dataset.open);
}

els.sheetActions.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (btn) sheetAction(btn.dataset.act, btn.dataset.id);
});
els.sheetClose.addEventListener('click', closeSheet);
els.sheet.addEventListener('click', (e) => { if (e.target === els.sheet) closeSheet(); });

els.search.addEventListener('input', () => { state.search = els.search.value; renderHome(); });

els.refresh.addEventListener('click', () => {
  if (!DEMO && !source.isConnected()) connectThen(refreshList);
  else { refreshList(); progress.sync(); }
});
els.connectBtn.addEventListener('click', () => connectThen(refreshList));

els.back.addEventListener('click', goHome);
els.prev.addEventListener('click', () => goTo(current.page - 1));
els.next.addEventListener('click', () => goTo(current.page + 1));
// Tap "Page X of Y" to jump to a page.
els.pageInfo.addEventListener('click', () => {
  if (!current.pages) return;
  els.sheetTitle.textContent = `Go to page (1 to ${current.pages})`;
  els.sheetActions.innerHTML = `
    <form id="goto-form" class="goto">
      <input id="goto-page" type="number" inputmode="numeric" min="1" max="${current.pages}" value="${current.page}">
      <button class="btn" type="submit">Go</button>
    </form>`;
  els.sheet.hidden = false;
  const input = $('goto-page');
  input.focus();
  input.select();
  $('goto-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const n = parseInt(input.value, 10);
    closeSheet();
    if (n) goTo(n);
  });
});
els.markDone.addEventListener('click', () => {
  const r = progress.get(current.id);
  const nowDone = !(r && r.done);
  progress.markDone(current.id, nowDone, current.name);
  if (nowDone) {
    toast('Well done! Moved to Done.');
    els.back.click();
  } else {
    updateDoneButton();
    toast('Back on the reading list.');
  }
});

const ZOOMS = [1, 1.25, 1.5, 2, 3];
function setZoom(step) {
  if (!view || !view.doc) return;
  const i = Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(view.zoom) + step));
  view.zoom = ZOOMS[i];
  view.show(current.page);
}
els.zoomIn.addEventListener('click', () => setZoom(1));
els.zoomOut.addEventListener('click', () => setZoom(-1));

// Swipe left / right to turn pages (when the page is not zoomed in).
let touchX = null, touchY = null;
els.scroller.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 1) { touchX = null; return; }
  touchX = e.touches[0].clientX; touchY = e.touches[0].clientY;
}, { passive: true });
els.scroller.addEventListener('touchend', (e) => {
  if (touchX === null || !view || view.zoom !== 1) return;
  const dx = e.changedTouches[0].clientX - touchX;
  const dy = e.changedTouches[0].clientY - touchY;
  touchX = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) goTo(current.page + (dx < 0 ? 1 : -1));
}, { passive: true });

// Tap the left or right edge to turn the page; tap the middle to show or hide the bars.
els.scroller.addEventListener('click', (e) => {
  if (!view || !view.doc || !current.pages) { setBars(true); return; }
  const r = els.scroller.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  if (x < 0.25) goTo(current.page - 1);
  else if (x > 0.75) goTo(current.page + 1);
  else setBars(els.reader.classList.contains('bars-hidden'));
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !els.sheet.hidden) { closeSheet(); return; }
  if (!readerOpen() || e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') goTo(current.page + 1);
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') goTo(current.page - 1);
  else if (e.key === 'Escape') els.back.click();
});

// Draw the page again when the screen turns or the window changes width.
let resizeTimer, lastWidth = 0;
function redrawSoon() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const w = els.scroller.clientWidth;
    if (w === lastWidth) return;
    lastWidth = w;
    if (readerOpen() && view && view.doc) view.show(current.page);
  }, 200);
}
window.addEventListener('resize', redrawSoon);
window.addEventListener('orientationchange', redrawSoon);
if ('ResizeObserver' in window) new ResizeObserver(redrawSoon).observe(els.scroller);

window.addEventListener('hashchange', route);
window.addEventListener('online', () => { renderHome(); if (source.isConnected()) { progress.sync(); refreshList(); } });
window.addEventListener('offline', renderHome);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') progress.sync();
});
setInterval(() => { if (!readerOpen()) renderHome(); }, 60 * 1000); // keeps "read 5 min ago" fresh

// ---------- start ----------

async function start() {
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  if (!DEMO) {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    document.head.appendChild(s);
    prepareGoogle();
  }
  try { state.saved = await listSavedIds(); } catch (_) { state.saved = new Set(); }
  renderHome();
  route();
  if (source.isConnected() && navigator.onLine) {
    refreshList();
    progress.sync();
  }
}

start();
