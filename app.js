// The screens: "My books", Add books, Read books, Takeaways and the reading page.

import { APP_VERSION, LOOSE_GROUP_NAME, READ_FOLDER_NAME, READ_LIST_FILE_NAME, NOTES_FOLDER_NAME, isDemoMode } from './config.js';
import { driveSource, prepare as prepareGoogle, AuthNeeded, needsNewPermission } from './drive.js';
import { demoSource, sampleProgress, demoFinder, demoGemini, seedSampleMedia } from './demo.js';
import { ProgressStore, finishesOf, isReadBook } from './progress.js';
import { makeKeys, readJson, writeJson, savePdf, getPdf, deletePdf, listSavedIds, askToKeepStorage } from './storage.js';
import { setupNotes } from './notes.js';
import { setupAdding } from './adding.js';
import * as realFinder from './finder.js';
import * as realGemini from './gemini.js';

const DEMO = isDemoMode();
const source = DEMO ? demoSource : driveSource;
const KEY_PREFIX = DEMO ? 'bookreader.demo9' : 'bookreader';
const keys = makeKeys(KEY_PREFIX);

if (DEMO && !localStorage.getItem(keys.progress)) writeJson(keys.progress, sampleProgress());

let notesUi = null; // set up below, once the page parts are known
let offerAfterRoute = null; // a book just marked as done: offer Make my takeaways once the screen changes
let adding = null; // Find a book, shared PDFs and the Wish list (version 5)
const progress = new ProgressStore(
  keys.progress,
  source,
  () => {
    if (!readerOpen()) renderHome();
    if (!els.browse.hidden) renderBrowse();
    if (!els.readScreen.hidden) renderRead();
    if (notesUi) notesUi.rerender();
    if (adding) adding.rerender();
  },
  () => { if (notesUi) notesUi.syncFiles(); processMoves(); syncReadList(); if (adding) adding.processQueue(); },
);

const state = {
  books: (readJson(keys.books, null) || {}).books || [],
  listLoading: false,
  listError: '',
  saved: new Set(),
  downloads: new Map(), // book id -> 0..1 while downloading
  search: '',
  browseSearch: '',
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
  addBooks: $('add-books'), findBook: $('find-book'), browse: $('browse'), browseBack: $('browse-back'),
  browseSearch: $('browse-search'), browseList: $('browse-list'),
  readerMore: $('reader-more'), backToPlace: $('back-to-place'),
  doneHead: $('done-head'), readBooksBtn: $('read-books-btn'),
  readScreen: $('read-screen'), readBack: $('read-back'), readCount: $('read-count'),
  readInfo: $('read-info'), readList: $('read-list'),
};

// ---------- small helpers ----------

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function niceGroup(name) {
  if (name === READ_FOLDER_NAME) return 'Read (finished books)';
  return name === LOOSE_GROUP_NAME ? name : name.replace(/^\d+\s*[-._)]?\s*/, '') || name;
}

// Groups: subjects first (01, 02, ...), then the Read folder, then loose books.
function groupOrder(a, b) {
  const rank = (g) => (g === LOOSE_GROUP_NAME ? 2 : g === READ_FOLDER_NAME ? 1 : 0);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  return a.localeCompare(b, undefined, { numeric: true });
}

// Is the book's file in Books > Read?
function inReadFolder(b) {
  return !!b && b.group === READ_FOLDER_NAME && !b.subpath;
}

// The subject a book belongs to. A book in the Read folder still shows under
// the folder it came from (while you read it again, for example).
function shelfOf(b, r) {
  if (inReadFolder(b) && r && r.home && r.home.group) return { group: r.home.group, subpath: r.home.subpath || '' };
  return { group: b.group, subpath: b.subpath || '' };
}

function shelfText(sh) {
  if (!sh || !sh.group) return '';
  return [niceGroup(sh.group), sh.subpath].filter(Boolean).join(' › ');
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

// Is the book on the reading list? Books chosen with "Add" are; so are books
// started before the list existed, so nothing you were reading disappears.
function inList(id) {
  const r = progress.get(id);
  if (!r) return false;
  if (r.inList === true) return true;
  if (r.inList === false) return false;
  return !!(r.lastOpened || r.done);
}

function addToList(id, name) {
  const r = progress.get(id);
  if (r && r.done && r.inList === false) { readAgain(id, name || bookName(id)); return; }
  progress.update(id, { inList: true, name: name || bookName(id) });
}

// ---------- finishing a book, and reading it again ----------

function finishBook(id, name) {
  const b = findBook(id);
  const r = progress.get(id);
  progress.markDone(id, true, name || bookName(id));
  if (b) progress.update(id, { shelf: shelfOf(b, r) });
  processMovesSoon();
  return canMoveNow();
}

function readAgain(id, name) {
  progress.markDone(id, false, name || bookName(id));
  processMovesSoon();
}

function canMoveNow() {
  return navigator.onLine && (DEMO || source.isConnected());
}

function removeFromList(id) {
  const r = progress.get(id);
  progress.update(id, { inList: false, name: bookName(id) });
  const where = r && r.page > 1 ? ` If you add it back, it opens at page ${r.page}.` : '';
  toast(`Removed from your list. It is still in your Drive.${where}`, 5000);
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
  els.connectText.textContent = !DEMO && needsNewPermission()
    ? 'New: finished books move to a "Read" folder inside Books. Tap Connect once and tick every box, so the app can move them in your Drive.'
    : source.hasSignedInBefore()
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
    .filter((b) => recs[b.id] && !recs[b.id].done && recs[b.id].lastOpened && inList(b.id))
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

  // Reading list: only the books you chose, grouped by subject (the subfolders of Books).
  const listed = state.books.filter((b) => inList(b.id) && !(recs[b.id] && recs[b.id].done));
  const reading = listed.filter(match);
  const groups = new Map();
  for (const b of reading) {
    const g = shelfOf(b, recs[b.id]).group;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(b);
  }
  const groupNames = [...groups.keys()].sort(groupOrder);

  let html = '';
  if (!state.books.length) {
    if (state.listLoading) html = '<p class="empty">Loading your books…</p>';
    else if (state.listError) html = `<p class="empty">${esc(state.listError)}</p>`;
    else if (!DEMO && !connected) html = '<p class="empty">Your books will show here after you connect.</p>';
    else html = '<p class="empty">No PDF books found in your Books folder yet.</p>';
  } else if (!listed.length) {
    html = `<div class="empty empty-cta"><span>Your reading list is empty. Choose the books you want to read from your Books folder.</span>
      <button class="btn" type="button" data-addbooks="1">+ Add books</button></div>`;
  } else if (!reading.length) {
    html = '<p class="empty">No book on your list matches your search.</p>';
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
    .filter((b) => recs[b.id] && recs[b.id].done && inList(b.id) && match(b))
    .sort((a, b) => (recs[b.id].doneAt || 0) - (recs[a.id].doneAt || 0));
  const readCount = Object.values(recs).filter(isReadBook).length;
  els.doneHead.hidden = !done.length && !readCount;
  els.doneTitle.hidden = false;
  els.readBooksBtn.hidden = !readCount;
  els.readBooksBtn.textContent = `Read books (${readCount}) ›`;
  els.doneList.innerHTML = done.length
    ? done.map((b) => rowHtml(b, recs[b.id])).join('')
    : (readCount ? '<p class="empty">No finished book on your list right now.</p>' : '');

  if (adding) adding.renderHome();
  els.foot.textContent = `Version ${APP_VERSION}${DEMO ? ' · sample mode' : ''}`;
}

function rowHtml(b, r) {
  let sub;
  let bar = '';
  if (r && r.done) {
    sub = `Finished ${fmtDate(r.doneAt)}`;
    if (r.moveError) sub += ' · file stayed in its folder';
    else if (r.move === 'read' && !inReadFolder(b)) sub += ' · will move to the Read folder';
  } else if (r && r.lastOpened) {
    const pct = r.pages ? Math.round((r.page / r.pages) * 100) : 0;
    sub = `Page ${r.page} of ${r.pages || '?'} · ${pct}% · read ${ago(r.lastOpened)}`;
    bar = `<div class="bar thin"><span style="width:${pct}%"></span></div>`;
  } else {
    sub = 'Not started';
  }
  const nc = progress.noteCount(b.id);
  if (nc) sub += ` · ${nc} note${nc > 1 ? 's' : ''}`;
  const sh = shelfOf(b, r);
  let pathText = sh.subpath;
  if (r && r.done && inReadFolder(b)) pathText = `In the Read folder${r.home && r.home.group ? ` (from ${shelfText(r.home)})` : ''}`;
  const path = pathText ? `<div class="row-path">${esc(pathText)}</div>` : '';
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

// ---------- Add books screen (the whole Books folder) ----------

function renderBrowse() {
  const recs = progress.all();
  const q = state.browseSearch.trim().toLowerCase();
  const match = (b) => !q || b.name.toLowerCase().includes(q) || (b.subpath || '').toLowerCase().includes(q) || b.group.toLowerCase().includes(q);
  const books = state.books.filter(match);
  let html = '';
  if (!state.books.length) {
    if (state.listLoading) html = '<p class="empty">Loading your books…</p>';
    else if (state.listError) html = `<p class="empty">${esc(state.listError)}</p>`;
    else if (!DEMO && !source.isConnected()) html = '<p class="empty">Go back and tap Connect to see your Books folder.</p>';
    else html = '<p class="empty">No PDF books found in your Books folder yet.</p>';
  } else if (!books.length) {
    html = '<p class="empty">No book matches your search.</p>';
  }
  const groups = new Map();
  for (const b of books) {
    if (!groups.has(b.group)) groups.set(b.group, []);
    groups.get(b.group).push(b);
  }
  const names = [...groups.keys()].sort(groupOrder);
  for (const g of names) {
    const list = groups.get(g).sort((a, b) => (a.subpath + a.name).localeCompare(b.subpath + b.name, undefined, { numeric: true }));
    const onList = list.filter((b) => inList(b.id)).length;
    html += `<details class="group" ${q || names.length < 4 ? 'open' : ''}><summary>${esc(niceGroup(g))}<span class="count">${onList ? `${onList} of ${list.length} on your list` : list.length}</span></summary>`;
    for (const b of list) {
      const r = recs[b.id];
      const listed = inList(b.id);
      let right;
      if (listed && r && r.done) right = '<span class="tag ok">Done</span>';
      else if (!listed && isReadBook(r)) right = `<button class="btn small" type="button" data-add="${esc(b.id)}">Read again</button>`;
      else if (listed) right = '<span class="tag ok">✓ On your list</span>';
      else right = `<button class="btn small" type="button" data-add="${esc(b.id)}">Add</button>`;
      const sub = r && r.page > 1 && !listed ? `<div class="row-sub">You stopped at page ${r.page}</div>` : '';
      const path = b.subpath ? `<div class="row-path">${esc(b.subpath)}</div>` : '';
      html += `
        <div class="row" data-pick="${esc(b.id)}">
          <div class="row-main">
            <div class="row-title">${esc(b.name)}</div>
            ${path}${sub}
          </div>
          ${right}
        </div>`;
    }
    html += '</details>';
  }
  els.browseList.innerHTML = html;
}

function showBrowse() {
  els.home.hidden = true;
  els.browse.hidden = false;
  window.scrollTo(0, 0);
  renderBrowse();
  if (!state.books.length && (DEMO || source.isConnected())) refreshList();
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
    if (!els.browse.hidden) renderBrowse();
    if (!els.readScreen.hidden) renderRead();
    fillShelves();
    processMoves();
  }
}

// Books finished before version 4 don't know their subject yet; note it once,
// so the Read books file can say which folder each book is from.
function fillShelves() {
  for (const [id, r] of Object.entries(progress.all())) {
    if (!isReadBook(r) || r.shelf) continue;
    const b = findBook(id);
    if (b && !inReadFolder(b)) progress.update(id, { shelf: shelfOf(b, r) });
    else if (b && r.home) progress.update(id, { shelf: { group: r.home.group, subpath: r.home.subpath || '' } });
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
  if (!inList(id)) {
    actions.push(['add', 'Add to my reading list']);
    actions.push(['addopen', r && r.page > 1 ? `Add and open at page ${r.page}` : 'Add and start reading']);
  } else {
    actions.push(['open', r && r.lastOpened ? `Open at page ${r.page}` : 'Open']);
    const nc = progress.noteCount(id);
    actions.push(['notes', nc ? `Notes and takeaways (${nc})` : 'Notes and takeaways']);
    if (state.saved.has(id)) actions.push(['remove', 'Remove from this device']);
    else actions.push(['save', 'Save on this device for offline reading']);
    if (r && r.done) actions.push(['undone', 'Read it again (back to my reading list)']);
    else actions.push(['done', 'Mark as done']);
    if (r && r.page > 1) actions.push(['restart', 'Start again from page 1']);
    actions.push(['unlist', 'Remove from my reading list']);
  }
  if (isReadBook(r)) actions.push(['unread', 'Remove from Read books']);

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
  if (act === 'unread') { removeFromRead(id); return; }
  if (act === 'notes') { nav(`#/notes/${encodeURIComponent(id)}`); return; }
  if (!b) { toast('This book is no longer in your Books folder.'); return; }
  if (act === 'open') openBookFromTap(id);
  else if (act === 'add') { addToList(id, b.name); toast('Added to your reading list.'); }
  else if (act === 'addopen') { addToList(id, b.name); openBookFromTap(id); }
  else if (act === 'notes') nav(`#/notes/${encodeURIComponent(id)}`);
  else if (act === 'unlist') removeFromList(id);
  else if (act === 'remove') {
    deletePdf(id).then(() => { state.saved.delete(id); renderHome(); toast('Removed from this device. It is still in your Drive.'); });
  } else if (act === 'save') {
    if (!navigator.onLine) { toast('Needs internet to save it.'); return; }
    const go = () => downloadAndSave(b).then(() => toast('Saved. It will open without internet.')).catch(showError);
    if (!source.isConnected()) connectThen(go); else go();
  } else if (act === 'done') {
    const now = finishBook(id, b.name);
    toast(now ? 'Moved to Done and added to Read books.' : 'Moved to Done. The file moves to the Read folder when you are online and connected.', 5000);
    notesUi.offerAfterDone(id);
  } else if (act === 'undone') {
    readAgain(id, b.name); toast('Back on your reading list. It stays in Read books too.', 5000);
  } else if (act === 'restart') {
    const r = progress.get(id);
    if (r && r.done) readAgain(id, b.name);
    progress.update(id, { page: 1, lastOpened: Date.now() }); toast('It will open at page 1.');
  }
}

function removeFromRead(id) {
  const r = progress.get(id);
  const wasDone = !!(r && r.done);
  progress.removeFromRead(id, bookName(id));
  if (wasDone) processMovesSoon();
  toast(wasDone ? 'Removed from Read books. It is back on your reading list.' : 'Removed from Read books.', 5000);
}

function showError(err) {
  if (err instanceof AuthNeeded) toast('Please tap Connect first.');
  else toast(err && err.message ? err.message : 'Something went wrong.');
}

// ---------- Read books screen (every book you finished) ----------

function readBooks() {
  const recs = progress.all();
  return Object.entries(recs)
    .filter(([, r]) => isReadBook(r))
    .map(([id, r]) => ({ id, r, finishes: [...finishesOf(r)].sort((a, b) => a - b) }))
    .sort((a, b) => b.finishes[b.finishes.length - 1] - a.finishes[a.finishes.length - 1]);
}

function startedOf(r) {
  return (r && (r.firstOpened || r.startedAt)) || null;
}

function listDates(ts) {
  const d = ts.map(fmtDate);
  if (d.length < 2) return d.join('');
  return `${d.slice(0, -1).join(', ')} and ${d[d.length - 1]}`;
}

function renderRead() {
  const items = readBooks();
  els.readCount.textContent = items.length ? `${items.length} book${items.length > 1 ? 's' : ''} finished` : '';

  const fileId = source.knownReadListFile ? source.knownReadListFile() : null;
  if (DEMO) {
    els.readInfo.innerHTML = `This list is also saved in your Drive as <b>${esc(NOTES_FOLDER_NAME)} › ${esc(READ_LIST_FILE_NAME)}</b>. <button class="link-btn" type="button" data-showfile="1">See the file</button>`;
  } else if (fileId) {
    els.readInfo.innerHTML = `Also in your Drive: <a href="${esc(source.fileLink(fileId))}" target="_blank" rel="noopener">${esc(NOTES_FOLDER_NAME)} › ${esc(READ_LIST_FILE_NAME)}</a>`;
  } else {
    els.readInfo.textContent = items.length ? `This list is also saved in your Drive as ${NOTES_FOLDER_NAME} › ${READ_LIST_FILE_NAME} when you are online.` : '';
  }

  if (!items.length) {
    els.readList.innerHTML = '<p class="empty">No finished books yet. When you tap Mark as done, the book shows here with the dates you started and finished it.</p>';
    return;
  }
  els.readList.innerHTML = items.map(({ id, r, finishes }) => {
    const b = findBook(id);
    const sh = r.shelf || (b ? shelfOf(b, r) : (r.home || null));
    const where = shelfText(sh);
    const started = startedOf(r);
    const lines = [];
    if (started) lines.push(`Started ${fmtDate(started)}`);
    lines.push(`${finishes.length > 1 ? `Finished ${finishes.length} times: ` : 'Finished '}${listDates(finishes)}`);
    let now = '';
    if (!r.done && b) now = `<div class="row-sub now">Reading it again · page ${r.page || 1} of ${r.pages || '?'}</div>`;
    else if (!b) now = '<div class="row-sub">No longer in your Books folder</div>';
    const nc = progress.noteCount(id);
    return `
    <div class="row read-row" data-readbook="${esc(id)}">
      <div class="row-main">
        <div class="row-title">${esc(bookName(id))}</div>
        ${where ? `<div class="row-path">${esc(where)}</div>` : ''}
        <div class="row-sub">${esc(lines.join(' · '))}</div>
        ${now}
        <button class="link-btn" type="button" data-takeaways="${esc(id)}">Takeaways${nc ? ` (${nc} note${nc > 1 ? 's' : ''})` : ''} ›</button>
      </div>
      <button class="more" type="button" data-readbook="${esc(id)}" aria-label="Options for ${esc(bookName(id))}">⋯</button>
    </div>`;
  }).join('');
}

function showRead() {
  els.home.hidden = true;
  els.browse.hidden = true;
  els.readScreen.hidden = false;
  window.scrollTo(0, 0);
  renderRead();
}

function openReadSheet(id) {
  const b = findBook(id);
  const r = progress.get(id);
  const actions = [];
  if (b && r && r.done) actions.push(['undone', 'Read it again (back to my reading list)']);
  else if (b && inList(id)) actions.push(['open', r && r.lastOpened ? `Open at page ${r.page}` : 'Open']);
  else if (b) actions.push(['addopen', 'Add to my reading list and open']);
  const nc = progress.noteCount(id);
  actions.push(['notes', nc ? `Notes and takeaways (${nc})` : 'Notes and takeaways']);
  actions.push(['unread', 'Remove from Read books']);
  els.sheetTitle.textContent = bookName(id);
  els.sheetActions.innerHTML = actions
    .map(([a, label]) => `<button class="btn ghost wide" type="button" data-act="${a}" data-id="${esc(id)}">${esc(label)}</button>`)
    .join('');
  els.sheet.hidden = false;
}

// The readable copy of the Read books list, saved in the Book notes folder.
// It only uses what is in the synced progress, so every device writes the same text.
function readListText() {
  const items = readBooks();
  const out = ['Read books', 'Books you finished, newest first. Kept by the My Books app.', ''];
  if (!items.length) out.push('No finished books yet.');
  items.forEach(({ id, r, finishes }, i) => {
    out.push(`${i + 1}. ${bookName(id)}`);
    const where = shelfText(r.shelf || r.home);
    if (where) out.push(`   Folder: ${where}`);
    const started = startedOf(r);
    if (started) out.push(`   Started: ${fmtDate(started)}`);
    out.push(`   Finished: ${finishes.map(fmtDate).join(', ')}`);
    if (!r.done) out.push('   Reading it again now');
    const nc = progress.noteCount(id);
    if (nc) out.push(`   Notes: ${nc} (see ${NOTES_FOLDER_NAME} > ${bookName(id)} > Takeaways)`);
    out.push('');
  });
  return out.join('\n');
}

let readListBusy = false;
async function syncReadList() {
  if (readListBusy || !navigator.onLine || !source.isConnected() || !source.writeReadList) return;
  const text = readListText();
  const sigKey = `${KEY_PREFIX}.readListText`;
  if (readJson(sigKey, null) === text) return;
  const hasFile = source.knownReadListFile && source.knownReadListFile();
  if (!readBooks().length && !hasFile && readJson(sigKey, null) === null) return; // nothing to save yet
  readListBusy = true;
  try {
    await source.writeReadList(text);
    writeJson(sigKey, text);
    if (!els.readScreen.hidden) renderRead();
  } catch (err) {
    console.warn('Read books file not saved', err);
  } finally {
    readListBusy = false;
  }
}

// ---------- moving finished books in Drive ----------
// Marking a book done (or reading it again) only notes the move; it is done
// here when the device is online and connected, so it also works offline.

let moving = false;
let moveAgain = false; // a new move was asked for while others were running
let moveTimer = null;
function processMovesSoon() {
  clearTimeout(moveTimer);
  moveTimer = setTimeout(processMoves, 600);
}

async function processMoves() {
  if (moving) { moveAgain = true; return; }
  if (!state.books.length || !canMoveNow() || !source.moveToRead) return;
  const todo = Object.entries(progress.all()).filter(([, r]) => r && r.move);
  if (!todo.length) return;
  moving = true;
  let changed = false;
  try {
    for (const [id] of todo) {
      const r = progress.get(id);
      if (!r || !r.move) continue;
      const b = findBook(id);
      if (!b) continue; // not in the list (yet); try again later
      try {
        if (r.move === 'read') {
          if (!r.done || inReadFolder(b)) { progress.update(id, { move: null }); continue; }
          const res = await source.moveToRead(b);
          const home = { parentId: res.fromParentId || b.parentId || null, group: b.group, subpath: b.subpath || '' };
          Object.assign(b, { parentId: res.parentId, group: READ_FOLDER_NAME, subpath: '' });
          const latest = progress.get(id);
          // If you tapped "Read it again" while it was moving, it goes straight back.
          progress.update(id, { move: latest && latest.move === 'read' ? null : latest.move, moveError: null, home });
          changed = true;
          if (readerOpen() || !latest.done) continue;
          toast(`"${bookName(id)}" moved to Books › Read in your Drive.`);
        } else if (r.move === 'home') {
          if (r.done || !inReadFolder(b)) { progress.update(id, { move: null }); continue; }
          const home = r.home || null;
          const res = await source.moveBack(b, home && home.parentId);
          const g = res.wentToBooks || !home ? { group: LOOSE_GROUP_NAME, subpath: '' } : { group: home.group, subpath: home.subpath || '' };
          Object.assign(b, { parentId: res.parentId, ...g });
          const latest = progress.get(id);
          progress.update(id, { move: latest && latest.move === 'home' ? null : latest.move, moveError: null });
          changed = true;
        }
      } catch (err) {
        if (err instanceof AuthNeeded) break;
        if (!navigator.onLine) break;
        if (err && err.status >= 500) break; // Google busy: try again later
        progress.update(id, { move: null, moveError: (err && err.message) || 'Could not move the file.' });
        toast(`"${bookName(id)}" is marked as done, but its file stayed in its folder. ${(err && err.message) || ''}`, 6000);
      }
    }
  } finally {
    moving = false;
    if (changed) writeJson(keys.books, { fetchedAt: Date.now(), books: state.books });
    if (!readerOpen()) renderHome();
    if (!els.browse.hidden) renderBrowse();
    if (!els.readScreen.hidden) renderRead();
    if (moveAgain) { moveAgain = false; processMovesSoon(); }
  }
}

// ---------- reading page ----------

let view = null; // PdfView, loaded on first use
// keepPlace: while you look at a note's page, your saved place stays here.
const current = { id: null, name: '', pages: 0, page: 1, keepPlace: null };
let peek = null; // { id, page } when a book is opened at a note's page

function readerOpen() { return !els.reader.hidden; }

function showMsg(text) {
  els.readerMsg.textContent = text;
  els.readerMsg.hidden = !text;
}

// Opens a book at a note's page, without moving your saved place (page = null: saved place).
function openAtPage(id, page) {
  peek = page ? { id, page } : null;
  openBookFromTap(id);
}

function openBookFromTap(id) {
  const b = findBook(id);
  if (!b) { toast('This book is no longer in your Books folder.'); return; }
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

// Moving between screens. The real app puts the screen in the address
// (#/book/..., #/notes/..., #/add), so the phone's Back button works. The preview
// can't use the address, so it keeps its own list of screens.
const demoStack = [''];

function nav(hash) {
  if (DEMO) { demoStack.push(hash); routeTo(hash); return; }
  const depth = (history.state && history.state.depth) || 0;
  history.pushState({ depth: depth + 1 }, '', hash || location.pathname + location.search);
  routeTo(hash);
}

function navBack() {
  if (DEMO) {
    if (demoStack.length > 1) demoStack.pop();
    routeTo(demoStack[demoStack.length - 1]);
    return;
  }
  if (history.state && history.state.depth > 0) history.back();
  else {
    history.replaceState({ depth: 0 }, '', location.pathname + location.search);
    routeTo('');
  }
}

function goToBook(id) {
  nav(`#/book/${encodeURIComponent(id)}`);
}

function goHome() {
  navBack();
}

// Straight back to My books, whatever screens were opened before.
function goHomeAll() {
  if (DEMO) { demoStack.length = 1; routeTo(''); return; }
  const depth = (history.state && history.state.depth) || 0;
  if (depth > 0) history.go(-depth);
  else routeTo('');
}

function routeTo(hash) {
  closeSheet();
  if (notesUi) notesUi.closeSheet();
  const book = hash.match(/^#\/book\/(.+)$/);
  const notes = hash.match(/^#\/notes\/(.+)$/);
  if (book) {
    const id = decodeURIComponent(book[1]);
    els.browse.hidden = true;
    els.readScreen.hidden = true;
    notesUi.hide();
    if (adding) adding.hide();
    if (!readerOpen() || current.id !== id) showReader(id);
    return;
  }
  if (readerOpen()) leaveReader();
  const add = hash.match(/^#\/(find|shared|wish|gemini)(?:\/(.+))?$/);
  if (adding) adding.hide();
  if (add) {
    els.home.hidden = true;
    els.browse.hidden = true;
    els.readScreen.hidden = true;
    notesUi.hide();
    adding.show(add[1], add[2] ? decodeURIComponent(add[2]) : null);
  } else if (notes) {
    els.home.hidden = true;
    els.browse.hidden = true;
    els.readScreen.hidden = true;
    notesUi.show(decodeURIComponent(notes[1]));
  } else if (hash === '#/add') {
    notesUi.hide();
    els.readScreen.hidden = true;
    showBrowse();
  } else if (hash === '#/read') {
    notesUi.hide();
    showRead();
  } else {
    notesUi.hide();
    els.browse.hidden = true;
    els.readScreen.hidden = true;
    els.home.hidden = false;
    renderHome();
  }
  if (offerAfterRoute) {
    const id = offerAfterRoute;
    offerAfterRoute = null;
    notesUi.offerAfterDone(id);
  }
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
  els.browse.hidden = true;
  els.readScreen.hidden = true;
  if (notesUi) notesUi.hide();
  if (adding) adding.hide();
  els.reader.hidden = false;
  updateWakeLock();
  setBars(true);
  window.scrollTo(0, 0);
  current.id = id;
  current.name = bookName(id);
  current.pages = 0;
  current.keepPlace = null;
  const peekPage = peek && peek.id === id ? peek.page : null;
  peek = null;
  updatePlaceChip();
  els.readerTitle.textContent = current.name;
  els.pageInfo.textContent = 'Page – of –';
  updateDoneButton();
  els.canvas.style.visibility = 'hidden';
  showMsg('Opening the book…');
  notesUi.mountButton(els.notesSlot, { bookId: id, getPage: () => current.page, ready: () => current.id === id && current.pages > 0 });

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
    const saved = r && r.page ? Math.min(r.page, pages) : 1;
    let start = saved;
    if (peekPage && peekPage !== saved && r && r.lastOpened) {
      // Looking at a note's page: your saved place stays where it was.
      start = Math.min(peekPage, pages);
      current.keepPlace = saved;
    } else if (peekPage) {
      start = Math.min(peekPage, pages);
    }
    await goTo(start, true);
    showMsg('');
    els.canvas.style.visibility = 'visible';
    updatePlaceChip();
    if (!current.keepPlace) hideBarsSoon();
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
  if (current.keepPlace && page === current.keepPlace) { current.keepPlace = null; updatePlaceChip(); }
  await view.show(page);
  if (current.id && !current.keepPlace) {
    progress.setPage(current.id, page, current.pages, current.name);
    els.pageInfo.textContent = `Page ${page} of ${current.pages} · saved`;
  }
  els.prev.disabled = page <= 1;
  els.next.disabled = page >= current.pages;
  els.scroller.scrollTop = 0;
}

function updatePlaceChip() {
  els.backToPlace.hidden = !current.keepPlace;
  if (current.keepPlace) els.backToPlace.textContent = `Your place is still page ${current.keepPlace}. Tap to go back to it.`;
}

function updateDoneButton() {
  const r = current.id ? progress.get(current.id) : null;
  els.markDone.textContent = r && r.done ? 'Move back to reading list' : 'Mark as done';
}

// Leaves the reading page (the screen to show next is chosen by routeTo).
function leaveReader() {
  current.id = null;
  current.keepPlace = null;
  setBars(true);
  els.reader.hidden = true;
  updateWakeLock();
  if (view) view.close();
  showMsg('');
  progress.sync();
}

// ---------- keep the screen on while reading (version 10) ----------
// While a book is open the app asks the phone not to switch the screen off.
// The phone drops this when the app goes to the background, so it is asked for
// again when you come back. Everywhere else the normal screen timeout applies.
const WAKE_KEY = `${KEY_PREFIX}.keepScreenOn`;
let wakeLock = null;
let wakeAsking = false;

function keepScreenOnWanted() { return localStorage.getItem(WAKE_KEY) !== 'off'; }
function wakeSupported() { return 'wakeLock' in navigator && typeof navigator.wakeLock.request === 'function'; }
function wakeLockShouldBeOn() {
  return readerOpen() && keepScreenOnWanted() && document.visibilityState === 'visible';
}

async function updateWakeLock() {
  if (!wakeSupported()) return;
  if (wakeLockShouldBeOn()) {
    if (wakeLock || wakeAsking) return;
    wakeAsking = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      wakeLock = lock;
    } catch (_) { /* refused (battery saver, etc.); the screen just uses its normal timeout */ }
    wakeAsking = false;
    if (!wakeLockShouldBeOn()) updateWakeLock(); // the book was closed while asking
  } else if (wakeLock) {
    const lock = wakeLock;
    wakeLock = null;
    try { await lock.release(); } catch (_) { /* already gone */ }
  }
}

function toggleKeepScreenOn() {
  localStorage.setItem(WAKE_KEY, keepScreenOnWanted() ? 'off' : 'on');
  updateWakeLock();
  toast(keepScreenOnWanted()
    ? 'The screen will stay on while a book is open.'
    : 'The screen will now switch off as usual while reading.');
}

function route() {
  if (DEMO) return;
  routeTo(location.hash);
}

// Options for the book being read (the ⋯ button in the reader's top bar).
function openReaderSheet() {
  const id = current.id;
  if (!id) return;
  const nc = progress.noteCount(id);
  els.sheetTitle.textContent = current.name;
  els.sheetActions.innerHTML = `
    <button class="btn ghost wide" type="button" data-ract="notes">${nc ? `Notes and takeaways (${nc})` : 'Notes and takeaways'}</button>
    <button class="btn ghost wide" type="button" data-ract="unlist">Remove from my reading list</button>
    ${wakeSupported() ? `<button class="btn ghost wide" type="button" data-ract="wake">Keep screen on: ${keepScreenOnWanted() ? 'On' : 'Off'}</button>` : ''}
    ${isReadBook(progress.get(id)) ? '<button class="btn ghost wide" type="button" data-ract="unread">Remove from Read books</button>' : ''}`;
  els.sheet.hidden = false;
}

// ---------- events ----------

els.readingList.addEventListener('click', onListClick);
els.doneList.addEventListener('click', onListClick);
els.cont.addEventListener('click', onListClick);

function onListClick(e) {
  if (e.target.closest('[data-addbooks]')) { nav('#/add'); return; }
  const more = e.target.closest('[data-more]');
  if (more) { e.stopPropagation(); openSheet(more.dataset.more); return; }
  const open = e.target.closest('[data-open]');
  if (open) openBookFromTap(open.dataset.open);
}

els.sheetActions.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (btn) { sheetAction(btn.dataset.act, btn.dataset.id); return; }
  const r = e.target.closest('[data-ract]');
  if (!r || !current.id) return;
  const id = current.id;
  closeSheet();
  if (r.dataset.ract === 'notes') nav(`#/notes/${encodeURIComponent(id)}`);
  else if (r.dataset.ract === 'unlist') { removeFromList(id); goHomeAll(); }
  else if (r.dataset.ract === 'unread') { removeFromRead(id); updateDoneButton(); }
  else if (r.dataset.ract === 'wake') toggleKeepScreenOn();
});
els.readerMore.addEventListener('click', openReaderSheet);
els.backToPlace.addEventListener('click', () => { if (current.keepPlace) goTo(current.keepPlace); });
els.sheetClose.addEventListener('click', closeSheet);
els.sheet.addEventListener('click', (e) => { if (e.target === els.sheet) closeSheet(); });

els.search.addEventListener('input', () => { state.search = els.search.value; renderHome(); });

els.addBooks.addEventListener('click', () => {
  if (!DEMO && !source.isConnected() && !state.books.length) { connectThen(() => { nav('#/add'); return refreshList(); }); return; }
  nav('#/add');
});
els.browseBack.addEventListener('click', navBack);
els.browseSearch.addEventListener('input', () => { state.browseSearch = els.browseSearch.value; renderBrowse(); });
els.browseList.addEventListener('click', (e) => {
  const add = e.target.closest('[data-add]');
  if (add) {
    const b = findBook(add.dataset.add);
    addToList(add.dataset.add, b && b.name);
    toast('Added to your reading list.');
    return;
  }
  const row = e.target.closest('[data-pick]');
  if (row) openSheet(row.dataset.pick);
});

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
  if (!current.id) return;
  const r = progress.get(current.id);
  const nowDone = !(r && r.done);
  if (nowDone) {
    const now = finishBook(current.id, current.name);
    toast(now ? 'Well done! Moved to Done and added to Read books.' : 'Well done! Moved to Done. The file moves to the Read folder when you are online.', 5000);
    if (progress.noteCount(current.id)) offerAfterRoute = current.id;
    els.back.click();
  } else {
    readAgain(current.id, current.name);
    updateDoneButton();
    toast('Back on your reading list. It stays in Read books too.');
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
  if (e.key === 'Escape' && notesUi.sheetOpen()) { notesUi.closeSheet(); return; }
  if (!readerOpen() || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if (notesUi.sheetOpen() || notesUi.padOpen()) return;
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
window.addEventListener('popstate', route);
window.addEventListener('online', () => { renderHome(); if (source.isConnected()) { progress.sync(); refreshList(); adding.processQueue(); } });
els.readBooksBtn.addEventListener('click', () => nav('#/read'));
els.readBack.addEventListener('click', navBack);
els.readList.addEventListener('click', (e) => {
  const t = e.target.closest('[data-takeaways]');
  if (t) { e.stopPropagation(); nav(`#/notes/${encodeURIComponent(t.dataset.takeaways)}`); return; }
  const row = e.target.closest('[data-readbook]');
  if (row) openReadSheet(row.dataset.readbook);
});
els.readInfo.addEventListener('click', (e) => {
  if (!e.target.closest('[data-showfile]')) return;
  els.sheetTitle.textContent = READ_LIST_FILE_NAME;
  els.sheetActions.innerHTML = `<pre class="file-text">${esc(readListText())}</pre>`;
  els.sheet.hidden = false;
});
window.addEventListener('offline', renderHome);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') progress.sync();
  updateWakeLock();
});
setInterval(() => { if (!readerOpen()) renderHome(); }, 60 * 1000); // keeps "read 5 min ago" fresh

// ---------- start ----------

notesUi = setupNotes({
  progress,
  source,
  demo: DEMO,
  toast,
  bookName,
  keyPrefix: KEY_PREFIX,
  openAtPage,
  showTakeawaysScreen: (id) => nav(`#/notes/${encodeURIComponent(id)}`),
  onScreenBack: navBack,
  gemini: DEMO ? demoGemini : realGemini,
  openGeminiSetup: () => nav('#/gemini'),
});

// A book saved to Books > New books (a free copy, or a PDF you shared):
// it goes on the book list and your reading list, and stays on this device.
async function addUploadedBook(book, blob) {
  if (!state.books.some((b) => b.id === book.id)) state.books.push(book);
  writeJson(keys.books, { fetchedAt: Date.now(), books: state.books });
  try {
    await savePdf(book.id, blob, { modifiedTime: book.modifiedTime });
    state.saved.add(book.id);
    askToKeepStorage();
  } catch (_) { /* it can still be downloaded from Drive */ }
  progress.update(book.id, { inList: true, name: book.name });
  renderHome();
}

adding = setupAdding({
  progress,
  source,
  finder: DEMO ? demoFinder : realFinder,
  gemini: DEMO ? demoGemini : realGemini,
  demo: DEMO,
  toast,
  esc,
  nav,
  navBack,
  keyPrefix: KEY_PREFIX,
  getBooks: () => state.books,
  addUploadedBook,
  openBook: (id) => openBookFromTap(id),
  addToList: (id) => addToList(id),
  inList,
  onChange: () => { if (!readerOpen()) renderHome(); },
});

els.findBook.addEventListener('click', () => nav('#/find'));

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
  if (DEMO) await seedSampleMedia();
  renderHome();
  // Opened from the phone's Share menu: take what was shared, then clean the address.
  const params = new URLSearchParams(location.search);
  let shareRoute = null;
  if (params.get('share')) {
    try { shareRoute = await adding.receiveShare(params); } catch (err) { toast('The share did not come through. Please try again.'); }
    try { history.replaceState({ depth: 0 }, '', location.pathname); } catch (_) {}
  }
  if (!DEMO && !history.state) history.replaceState({ depth: 0 }, '', location.href);
  if (shareRoute) nav(shareRoute);
  else route();
  if (source.isConnected() && navigator.onLine) {
    refreshList();
    progress.sync();
    adding.processQueue();
  }
}

start();
