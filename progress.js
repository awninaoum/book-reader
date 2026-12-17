// Reading progress: which page each book is on, when it was started, last read,
// and finished. Saved on this device at once, and copied to one small hidden
// file in Google Drive so the phone and the computer stay in step.

import { readJson, writeJson } from './storage.js';

// Shape of the saved data:
// {
//   version: 1,
//   books: { [bookId]: { name, page, pages, done, doneAt, startedAt, lastOpened, updatedAt } },
//   notes: {}   // reserved for step two (notes per book); kept as-is for now
// }

export function emptyProgress() {
  return { version: 1, books: {}, notes: {} };
}

function normalise(data) {
  const p = emptyProgress();
  if (data && typeof data === 'object') {
    if (data.books && typeof data.books === 'object') p.books = { ...data.books };
    if (data.notes && typeof data.notes === 'object') p.notes = { ...data.notes };
  }
  return p;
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
  // Notes (step two) will need their own merge; until then keep both sides.
  out.notes = { ...B.notes, ...A.notes };
  return out;
}

export function sameProgress(a, b) {
  return JSON.stringify(normalise(a)) === JSON.stringify(normalise(b));
}

export class ProgressStore {
  constructor(storageKey, source, onChange) {
    this.key = storageKey;
    this.source = source; // has isConnected(), loadRemoteProgress(), saveRemoteProgress(data)
    this.onChange = onChange || (() => {});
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

  update(bookId, changes) {
    const now = Date.now();
    const old = this.data.books[bookId] || { page: 1, pages: 0, done: false, startedAt: now };
    this.data.books[bookId] = { ...old, ...changes, updatedAt: now };
    this.dirty = true;
    this.changeCount += 1;
    this._saveLocal();
    this.onChange();
    this.scheduleSync();
    return this.data.books[bookId];
  }

  setPage(bookId, page, pages, name) {
    const cur = this.get(bookId);
    if (cur && cur.page === page && cur.pages === pages) {
      // only the "last read" time moves
      return this.update(bookId, { lastOpened: Date.now() });
    }
    return this.update(bookId, { page, pages, name, lastOpened: Date.now() });
  }

  markDone(bookId, done, name) {
    return this.update(bookId, { done, doneAt: done ? Date.now() : null, ...(name ? { name } : {}) });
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
