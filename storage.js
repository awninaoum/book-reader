// Keeps things on this device:
// - PDFs saved for offline reading (IndexedDB, can hold large files)
// - the last known book list and reading progress (localStorage, small)

const DB_NAME = 'book-reader';
const DB_VERSION = 1;
const PDF_STORE = 'pdfs';
// Notes: handwriting pictures and voice recordings, kept by note id.
const NOTES_MEDIA_STORE = 'notes-media';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PDF_STORE)) db.createObjectStore(PDF_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(NOTES_MEDIA_STORE)) db.createObjectStore(NOTES_MEDIA_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s); // an IDBRequest, or nothing
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage was stopped'));
  }));
}

export function savePdf(id, blob, info = {}) {
  return tx(PDF_STORE, 'readwrite', (s) => {
    s.put({ id, blob, size: blob.size, savedAt: Date.now(), modifiedTime: info.modifiedTime || null });
    return undefined;
  });
}

export function getPdf(id) {
  return tx(PDF_STORE, 'readonly', (s) => s.get(id)).then((rec) => rec || null);
}

export function deletePdf(id) {
  return tx(PDF_STORE, 'readwrite', (s) => { s.delete(id); return undefined; });
}

export function listSavedIds() {
  return tx(PDF_STORE, 'readonly', (s) => s.getAllKeys()).then((keys) => new Set(keys || []));
}

// ---- note pictures and recordings ----

export function saveMedia(noteId, blob, mime) {
  return tx(NOTES_MEDIA_STORE, 'readwrite', (st) => {
    st.put({ id: noteId, blob, mime: mime || blob.type, savedAt: Date.now() });
    return undefined;
  });
}

export function getMedia(noteId) {
  return tx(NOTES_MEDIA_STORE, 'readonly', (st) => st.get(noteId)).then((rec) => rec || null);
}

export function deleteMedia(noteId) {
  return tx(NOTES_MEDIA_STORE, 'readwrite', (st) => { st.delete(noteId); return undefined; });
}

// Ask the browser not to clear saved books when the phone is low on space.
export async function askToKeepStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (!(await navigator.storage.persisted())) await navigator.storage.persist();
    }
  } catch (_) { /* not supported; fine */ }
}

// ---- small values in localStorage ----

export function makeKeys(prefix) {
  return {
    books: `${prefix}.books`,
    progress: `${prefix}.progress`,
    meta: `${prefix}.meta`,
  };
}

export function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

export function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}
