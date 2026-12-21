// Reading progress: which page each book is on, when it was started, last read,
// and finished. Saved on this device at once, and copied to one small hidden
// file in Google Drive so the phone and the computer stay in step.

import { readJson, writeJson } from './storage.js';

// Shape of the saved data:
// {
//   version: 1,
//   books: { [bookId]: { name, page, pages, done, doneAt, startedAt, firstOpened, lastOpened, updatedAt,
//                        finishes: [time, ...]  every time you finished it (the Read books list),
//                        readHidden             true after "Remove from Read books",
//                        move: 'read'|'home'    a move in Drive still to do (done offline, for example),
//                        moveError              why the last move did not work,
//                        home: { parentId, group, subpath }  where it was before Books > Read } },
//   notes: { [bookId]: { [noteId]: { id, page, type: 'text'|'ink'|'voice', text, mime, seconds,
//                                    mediaFileId, mediaTrashed, deleted, createdAt, updatedAt } } },
//   wish: { [wishId]: { id, title, author, year, cover, olKey, from: { kind, text, url },
//                       gutenbergUrl, addedAt, updatedAt, deleted } }   the Wish list (version 5)
//   points: { [bookId]: { items: ['short key point', ...], savedAt, noteCount, updatedAt, deleted } }
//           the key points you saved with "Make my takeaways" (version 9)
// }
// A handwriting picture or voice clip is kept on the device (storage.js) and
// copied to the Book notes folder in Drive; mediaFileId is its Drive file.

export function emptyProgress() {
  return { version: 1, books: {}, notes: {}, wish: {}, points: {} };
}

function normalise(data) {
  const p = emptyProgress();
  if (data && typeof data === 'object') {
    if (data.books && typeof data.books === 'object') p.books = { ...data.books };
    if (data.notes && typeof data.notes === 'object') {
      for (const [bookId, list] of Object.entries(data.notes)) {
        const byId = {};
        const items = Array.isArray(list) ? list : Object.values(list || {});
        for (const n of items) if (n && n.id) byId[n.id] = n;
        p.notes[bookId] = byId;
      }
    }
    if (data.wish && typeof data.wish === 'object') {
      for (const w of Object.values(data.wish)) if (w && w.id) p.wish[w.id] = w;
    }
    if (data.points && typeof data.points === 'object') {
      for (const [bookId, kp] of Object.entries(data.points)) if (kp && Array.isArray(kp.items)) p.points[bookId] = kp;
    }
  }
  return p;
}

// For each note, the copy that was changed last wins. A Drive file id found on
// either side is kept, so a picture uploaded by one device is never lost.
function mergeNotes(A, B) {
  const out = {};
  const books = new Set([...Object.keys(A), ...Object.keys(B)]);
  for (const bookId of books) {
    const a = A[bookId] || {};
    const b = B[bookId] || {};
    const merged = {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = a[id];
      const y = b[id];
      if (!x) { merged[id] = y; continue; }
      if (!y) { merged[id] = x; continue; }
      const win = (y.updatedAt || 0) > (x.updatedAt || 0) ? y : x;
      const other = win === x ? y : x;
      merged[id] = { ...win };
      if (!merged[id].mediaFileId && other.mediaFileId) merged[id].mediaFileId = other.mediaFileId;
      if (other.deleted && !win.deleted && (other.updatedAt || 0) === (win.updatedAt || 0)) merged[id].deleted = true;
      if (other.mediaTrashed) merged[id].mediaTrashed = true;
    }
    out[bookId] = merged;
  }
  return out;
}

// Every time the book was finished. Books finished before version 4 have
// only doneAt, which counts as one finish.
export function finishesOf(r) {
  if (!r) return [];
  if (Array.isArray(r.finishes) && r.finishes.length) return r.finishes;
  if (r.done && r.doneAt) return [r.doneAt];
  return [];
}

// Is the book on the Read books list?
export function isReadBook(r) {
  return !!r && !r.readHidden && finishesOf(r).length > 0;
}

export function newNoteId() {
  return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Join two copies (this device and Drive). For each book, the copy that was
// changed last wins.
export function mergeProgress(a, b) {
  const A = normalise(a);
  const B = normalise(b);
  const out = emptyProgress();
  const ids = new Set([...Object.keys(A.books), ...Object.keys(B.books)]);
  for (const id of ids) {
    const x = A.books[id];
    const y = B.books[id];
    if (!x) out.books[id] = y;
    else if (!y) out.books[id] = x;
    else out.books[id] = (y.updatedAt || 0) > (x.updatedAt || 0) ? y : x;
  }
  out.notes = mergeNotes(A.notes, B.notes);
  // Wish list: for each book, the copy changed last wins (a removal is kept as deleted).
  for (const id of new Set([...Object.keys(A.wish), ...Object.keys(B.wish)])) {
    const x = A.wish[id];
    const y = B.wish[id];
    out.wish[id] = !x ? y : !y ? x : ((y.updatedAt || 0) > (x.updatedAt || 0) ? y : x);
  }
  // Key points: for each book, the copy saved last wins. A copy that only one
  // side has is always kept (an older app version on the other device drops them).
  for (const id of new Set([...Object.keys(A.points), ...Object.keys(B.points)])) {
    const x = A.points[id];
    const y = B.points[id];
    out.points[id] = !x ? y : !y ? x : ((y.updatedAt || 0) > (x.updatedAt || 0) ? y : x);
  }
  return out;
}

export function sameProgress(a, b) {
  return JSON.stringify(normalise(a)) === JSON.stringify(normalise(b));
}

export class ProgressStore {
  constructor(storageKey, source, onChange, afterSync) {
    this.key = storageKey;
    this.source = source; // has isConnected(), loadRemoteProgress(), saveRemoteProgress(data)
    this.onChange = onChange || (() => {});
    this.afterSync = afterSync || (() => {});
    this.data = normalise(readJson(storageKey, null));
    this.dirty = !!readJson(`${storageKey}.dirty`, false);
    this.syncTimer = null;
    this.syncing = null;
    this.lastSyncedAt = readJson(`${storageKey}.syncedAt`, 0);
    this.lastError = null;
    this.changeCount = 0;
  }

  get(bookId) {
    return this.data.books[bookId] || null;
  }

  all() {
    return this.data.books;
  }

  _saveLocal() {
    writeJson(this.key, this.data);
    writeJson(`${this.key}.dirty`, this.dirty);
  }

  _changed() {
    this.dirty = true;
    this.changeCount += 1;
    this._saveLocal();
    this.onChange();
    this.scheduleSync();
  }

  update(bookId, changes) {
    const now = Date.now();
    const old = this.data.books[bookId] || { page: 1, pages: 0, done: false, startedAt: now };
    this.data.books[bookId] = { ...old, ...changes, updatedAt: now };
    this._changed();
    return this.data.books[bookId];
  }

  // ---- Wish list (books with no free copy yet) ----

  wishList() {
    return Object.values(this.data.wish || {})
      .filter((w) => !w.deleted)
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }

  getWish(id) {
    return (this.data.wish || {})[id] || null;
  }

  saveWish(item) {
    const now = Date.now();
    if (!this.data.wish) this.data.wish = {};
    const old = this.data.wish[item.id] || { addedAt: now };
    this.data.wish[item.id] = { ...old, ...item, deleted: false, updatedAt: Math.max(now, (old.updatedAt || 0) + 1) };
    this._changed();
    return this.data.wish[item.id];
  }

  removeWish(id) {
    const old = this.getWish(id);
    if (!old) return;
    this.data.wish[id] = { ...old, deleted: true, updatedAt: Math.max(Date.now(), (old.updatedAt || 0) + 1) };
    this._changed();
  }

  // ---- key points (Make my takeaways, version 9) ----

  points(bookId) {
    const kp = (this.data.points || {})[bookId];
    return kp && !kp.deleted && kp.items && kp.items.length ? kp : null;
  }

  savePoints(bookId, items, noteCount) {
    const now = Date.now();
    if (!this.data.points) this.data.points = {};
    const old = this.data.points[bookId] || {};
    const clean = (items || []).map((t) => String(t || '').trim()).filter(Boolean);
    this.data.points[bookId] = {
      items: clean, savedAt: now, noteCount: noteCount || 0, deleted: !clean.length,
      updatedAt: Math.max(now, (old.updatedAt || 0) + 1),
    };
    this._changed();
    return this.data.points[bookId];
  }

  // ---- notes ----

  // The notes of one book that are not deleted, in page order.
  notes(bookId) {
    return Object.values(this.data.notes[bookId] || {})
      .filter((n) => !n.deleted)
      .sort((a, b) => (a.page - b.page) || (a.createdAt - b.createdAt));
  }

  noteCount(bookId) {
    return this.notes(bookId).length;
  }

  allNotes() {
    return this.data.notes;
  }

  getNote(bookId, id) {
    return (this.data.notes[bookId] || {})[id] || null;
  }

  // Adds a new note, or changes one (pass the fields that change).
  saveNote(bookId, note) {
    const now = Date.now();
    if (!this.data.notes[bookId]) this.data.notes[bookId] = {};
    const old = this.data.notes[bookId][note.id] || { createdAt: now };
    this.data.notes[bookId][note.id] = { ...old, ...note, updatedAt: Math.max(now, (old.updatedAt || 0) + 1) };
    this._changed();
    return this.data.notes[bookId][note.id];
  }

  deleteNote(bookId, id) {
    const n = this.getNote(bookId, id);
    if (!n) return;
    this.saveNote(bookId, { id, deleted: true, text: '' });
  }

  setPage(bookId, page, pages, name) {
    const cur = this.get(bookId);
    if (cur && cur.page === page && cur.pages === pages) {
      // only the "last read" time moves
      return this.update(bookId, { lastOpened: Date.now() });
    }
    const now = Date.now();
    return this.update(bookId, { page, pages, name, lastOpened: now, ...(cur && (cur.firstOpened || cur.lastOpened) ? {} : { firstOpened: now }) });
  }

  // Finished: it goes on the Read books list (another date if read before) and
  // its file moves to Books > Read. Not finished (read again): back on the
  // reading list, file back to its folder, Read books history kept.
  markDone(bookId, done, name) {
    const r = this.get(bookId);
    const now = Date.now();
    const finishes = finishesOf(r);
    const changes = { done, doneAt: done ? now : null, move: done ? 'read' : 'home', moveError: null, ...(name ? { name } : {}) };
    if (done) {
      changes.finishes = [...finishes, now];
      changes.readHidden = false;
    } else {
      changes.finishes = finishes;
      changes.inList = true;
    }
    return this.update(bookId, changes);
  }

  // Takes a book off the Read books list (marked done by mistake). If it is
  // still marked done, it goes back on the reading list and back to its folder.
  removeFromRead(bookId, name) {
    const r = this.get(bookId);
    const changes = { finishes: [], readHidden: true, ...(name ? { name } : {}) };
    if (r && r.done) Object.assign(changes, { done: false, doneAt: null, inList: true, move: 'home', moveError: null });
    return this.update(bookId, changes);
  }

  scheduleSync(delayMs = 4000) {
    clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => this.sync(), delayMs);
  }

  // Bring both copies together. Safe to call any time; does nothing offline.
  async sync() {
    if (this.syncing) return this.syncing;
    if (!navigator.onLine || !this.source.isConnected()) return false;
    this.syncing = (async () => {
      try {
        const changesBefore = this.changeCount;
        const remote = await this.source.loadRemoteProgress();
        const merged = mergeProgress(this.data, remote);
        const localChanged = !sameProgress(merged, this.data);
        if (!remote || !sameProgress(merged, remote)) {
          await this.source.saveRemoteProgress(merged);
        }
        // Keep any page turns that happened while we were talking to Drive.
        this.data = mergeProgress(this.data, merged);
        this.dirty = this.changeCount !== changesBefore;
        if (this.dirty) this.scheduleSync();
        this.lastSyncedAt = Date.now();
        this.lastError = null;
        writeJson(`${this.key}.syncedAt`, this.lastSyncedAt);
        this._saveLocal();
        if (localChanged) this.onChange();
        setTimeout(() => this.afterSync(), 0);
        return true;
      } catch (err) {
        this.lastError = err;
        console.warn('Sync failed', err);
        return false;
      } finally {
        this.syncing = null;
        this.onChange();
      }
    })();
    return this.syncing;
  }
}
