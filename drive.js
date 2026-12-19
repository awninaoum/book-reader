// Talks to Google: sign-in (Google Identity Services, in the browser) and the
// Drive API. The app reads your Books folder. It writes three things:
// a small hidden progress file in the app's own private Drive space, the
// visible "Book notes" folder with your notes and the "Read books" list, and
// it moves a book you mark as done into Books > Read (and back if you read it again).
// It never deletes or changes a book.

import { CLIENT_ID, SCOPES, SCOPE_VERSION, BOOKS_FOLDER_ID, PROGRESS_FILE_NAME, LOOSE_GROUP_NAME, NOTES_FOLDER_NAME, READ_FOLDER_NAME, READ_LIST_FILE_NAME, NEW_BOOKS_FOLDER_NAME } from './config.js';
import { readJson, writeJson } from './storage.js';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const TOKEN_KEY = 'bookreader.token';
const PROGRESS_ID_KEY = 'bookreader.progressFileId';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const PDF = 'application/pdf';
const SCOPE_KEY = 'bookreader.scopeVersion';
const NOTE_FOLDERS_KEY = 'bookreader.noteFolders'; // { root, books: { bookId: folderId }, takeaways: { bookId: fileId } }
const READ_FOLDER_KEY = 'bookreader.readFolderId';
const READ_LIST_KEY = 'bookreader.readListFileId';
const NEW_BOOKS_KEY = 'bookreader.newBooksFolderId';

export class AuthNeeded extends Error {
  constructor(msg = 'Please connect to Google Drive') { super(msg); this.name = 'AuthNeeded'; }
}

let tokenClient = null;
let token = readJson(TOKEN_KEY, null); // { value, expiresAt }
let pending = null; // { resolve, reject } while a sign-in window is open

// A sign-in from an older version lacks the newer permission (notes in
// version 3, moving finished books in version 4), so it no longer counts:
// the app asks you to tap Connect once more.
function hasAllScopes(t) {
  const granted = String((t && t.scope) || '').split(/\s+/);
  return SCOPES.split(' ').every((s) => granted.includes(s));
}

function tokenValid() {
  return !!(token && token.value && token.expiresAt - Date.now() > 60 * 1000 && hasAllScopes(token));
}

// True when you signed in before, but with an older version that asked for less.
export function needsNewPermission() {
  return !!readJson('bookreader.signedInBefore', false) && readJson(SCOPE_KEY, 1) < SCOPE_VERSION;
}

function waitForGis(timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    (function check() {
      if (window.google && google.accounts && google.accounts.oauth2) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('Google sign-in could not load. Check the internet connection.'));
      setTimeout(check, 150);
    })();
  });
}

function setupClient() {
  if (tokenClient || !(window.google && google.accounts && google.accounts.oauth2)) return;
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID,
    scope: SCOPES,
    callback: (resp) => {
      const p = pending; pending = null;
      if (resp.error) { p && p.reject(new Error(resp.error_description || resp.error)); return; }
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, ...SCOPES.split(' '))) {
        p && p.reject(new Error('Please tick all the boxes on the Google page: the app needs them to show your books, keep your notes and move finished books to the Read folder.'));
        return;
      }
      token = {
        value: resp.access_token,
        expiresAt: Date.now() + (Number(resp.expires_in) || 3600) * 1000,
        scope: resp.scope || SCOPES,
      };
      writeJson(TOKEN_KEY, token);
      writeJson('bookreader.signedInBefore', true);
      writeJson(SCOPE_KEY, SCOPE_VERSION);
      p && p.resolve(token.value);
    },
    error_callback: (err) => {
      const p = pending; pending = null;
      const closed = err && (err.type === 'popup_closed' || err.type === 'popup_failed_to_open');
      p && p.reject(new Error(closed ? 'The Google window was closed before signing in.' : 'Google sign-in did not finish.'));
    },
  });
}

// Start loading as soon as the page opens, so a tap can sign in straight away.
export function prepare() {
  waitForGis(15000).then(setupClient).catch(() => {});
}

export const driveSource = {
  mode: 'drive',

  isConnected() { return tokenValid(); },

  hasSignedInBefore() { return !!readJson('bookreader.signedInBefore', false); },

  // Must be called straight from a tap (browsers block the Google window otherwise).
  connect() {
    if (tokenValid()) return Promise.resolve(token.value);
    setupClient();
    if (!tokenClient) {
      return waitForGis().then(() => {
        setupClient();
        throw new Error('Google sign-in is ready now. Please tap again.');
      });
    }
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      const ask = !this.hasSignedInBefore() || needsNewPermission();
      tokenClient.requestAccessToken({ prompt: ask ? 'consent' : '' });
    });
  },

  signOut() {
    if (token && window.google && google.accounts && google.accounts.oauth2) {
      try { google.accounts.oauth2.revoke(token.value, () => {}); } catch (_) {}
    }
    token = null;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem('bookreader.signedInBefore');
  },

  needsNewPermission,

  async listBooks() {
    const books = [];
    await walk(BOOKS_FOLDER_ID, [], books);
    return books;
  },

  async downloadBook(book, onProgress) {
    const res = await api(`${API}/files/${encodeURIComponent(book.id)}?alt=media`, {}, true);
    const total = Number(res.headers.get('Content-Length')) || Number(book.size) || 0;
    if (!res.body || !res.body.getReader) return res.blob();
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (onProgress && total) onProgress(Math.min(1, received / total));
    }
    return new Blob(chunks, { type: PDF });
  },

  async loadRemoteProgress() {
    const id = await findProgressFile();
    if (!id) return null;
    let res;
    try {
      res = await api(`${API}/files/${id}?alt=media`, {}, true);
    } catch (err) {
      if (err.status === 404) { localStorage.removeItem(PROGRESS_ID_KEY); return this.loadRemoteProgress(); }
      throw err;
    }
    try { return await res.json(); } catch (_) { return null; }
  },

  async saveRemoteProgress(data) {
    const body = JSON.stringify(data);
    let id = await findProgressFile();
    if (id) {
      try {
        await api(`${UPLOAD}/files/${id}?uploadType=media`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body,
        });
        return;
      } catch (err) {
        if (err.status !== 404) throw err;
        localStorage.removeItem(PROGRESS_ID_KEY); // the file was removed; make a new one
        id = await findProgressFile();
        if (id) return this.saveRemoteProgress(data);
      }
    }
    const boundary = 'b' + Math.random().toString(36).slice(2);
    const meta = { name: PROGRESS_FILE_NAME, parents: ['appDataFolder'], mimeType: 'application/json' };
    const multipart =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${boundary}--`;
    const created = await api(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
      method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body: multipart,
    });
    writeJson(PROGRESS_ID_KEY, created.id);
  },

  // ---- the visible "Book notes" folder ----

  // The folder for one book's notes (made the first time it is needed).
  async ensureNotesFolder(bookId, bookName) {
    const cache = noteFolders();
    if (cache.books[bookId] && (await stillThere(cache.books[bookId]))) return cache.books[bookId];
    const root = await ensureNotesRoot();
    let id = await findOne(`mimeType = '${FOLDER}' and appProperties has { key='bookId' and value='${q(bookId)}' }`);
    if (!id) id = await createFolder(cleanName(bookName) || 'Book', root, { bookId });
    const c = noteFolders();
    c.books[bookId] = id;
    writeJson(NOTE_FOLDERS_KEY, c);
    verified.add(id);
    return id;
  },

  knownNotesFolder(bookId) {
    return noteFolders().books[bookId] || null;
  },

  folderLink(folderId) {
    return `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
  },

  async uploadNoteFile(folderId, name, blob, mime, noteId) {
    return uploadNew({ name, parents: [folderId], mimeType: mime, appProperties: { noteId } }, blob, mime);
  },

  async downloadNoteFile(fileId) {
    const res = await api(`${API}/files/${encodeURIComponent(fileId)}?alt=media`, {}, true);
    return res.blob();
  },

  // Deleted notes: their picture or recording goes to the bin in Drive (kept there 30 days).
  async trashNoteFile(fileId) {
    try {
      await api(`${API}/files/${encodeURIComponent(fileId)}?fields=id`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
      });
    } catch (err) {
      if (err.status !== 404 && err.status !== 403) throw err; // already gone
    }
  },

  // One readable file per book with all its notes, rewritten when notes change.
  async writeTakeaways(folderId, bookId, bookName, text) {
    const name = `Takeaways - ${cleanName(bookName) || 'Book'}.txt`;
    const mime = 'text/plain';
    const c = noteFolders();
    let id = c.takeaways[bookId] || null;
    if (id && !(await stillThere(id))) id = null;
    if (!id) id = await findOne(`appProperties has { key='takeawaysFor' and value='${q(bookId)}' }`);
    const blob = new Blob([text], { type: `${mime}; charset=utf-8` });
    if (id) {
      try {
        await api(`${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=media&fields=id`, {
          method: 'PATCH', headers: { 'Content-Type': `${mime}; charset=utf-8` }, body: blob,
        });
      } catch (err) {
        if (err.status !== 404) throw err;
        id = null;
      }
    }
    if (!id) {
      id = await uploadNew({ name, parents: [folderId], mimeType: mime, appProperties: { takeawaysFor: bookId } }, blob, mime);
    }
    const c2 = noteFolders();
    c2.takeaways[bookId] = id;
    writeJson(NOTE_FOLDERS_KEY, c2);
    verified.add(id);
    return id;
  },

  knownNotesRoot() {
    return noteFolders().root || null;
  },

  // ---- the "Read" folder inside Books ----

  // Moves a finished book into Books > Read (made the first time it is needed).
  // Returns where it came from, so it can go back there later.
  async moveToRead(book) {
    const readId = await ensureReadFolder();
    const entry = book.entryId || book.id;
    const f = await api(`${API}/files/${encodeURIComponent(entry)}?fields=id,parents,capabilities(canMoveItemWithinDrive)&supportsAllDrives=true`);
    const parents = f.parents || [];
    if (parents.includes(readId)) return { fromParentId: book.parentId || null, parentId: readId };
    if (f.capabilities && f.capabilities.canMoveItemWithinDrive === false) throw cannotMove();
    const from = parents.includes(book.parentId) ? book.parentId : parents[0];
    await moveEntry(entry, readId, from);
    return { fromParentId: from || null, parentId: readId };
  },

  // Moves a book from Books > Read back to the folder it came from (or to
  // Books itself if that folder is gone).
  async moveBack(book, homeParentId) {
    const entry = book.entryId || book.id;
    const f = await api(`${API}/files/${encodeURIComponent(entry)}?fields=id,parents,capabilities(canMoveItemWithinDrive)&supportsAllDrives=true`);
    const parents = f.parents || [];
    let target = homeParentId || BOOKS_FOLDER_ID;
    if (target !== BOOKS_FOLDER_ID && !(await folderStillThere(target))) target = BOOKS_FOLDER_ID;
    if (parents.includes(target)) return { parentId: target, wentToBooks: target === BOOKS_FOLDER_ID && homeParentId !== BOOKS_FOLDER_ID };
    if (f.capabilities && f.capabilities.canMoveItemWithinDrive === false) throw cannotMove();
    const from = parents.includes(book.parentId) ? book.parentId : parents[0];
    await moveEntry(entry, target, from);
    return { parentId: target, wentToBooks: target === BOOKS_FOLDER_ID && homeParentId !== BOOKS_FOLDER_ID };
  },

  // The readable "Read books" list in the Book notes folder, rewritten when it changes.
  async writeReadList(text) {
    const mime = 'text/plain';
    const blob = new Blob([text], { type: `${mime}; charset=utf-8` });
    let id = readJson(READ_LIST_KEY, null);
    if (id && !(await stillThere(id))) id = null;
    if (!id) id = await findOne(`appProperties has { key='bookReader' and value='readList' }`);
    if (id) {
      try {
        await api(`${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=media&fields=id`, {
          method: 'PATCH', headers: { 'Content-Type': `${mime}; charset=utf-8` }, body: blob,
        });
      } catch (err) {
        if (err.status !== 404) throw err;
        id = null;
      }
    }
    if (!id) {
      const root = await ensureNotesRoot();
      id = await uploadNew({ name: READ_LIST_FILE_NAME, parents: [root], mimeType: mime, appProperties: { bookReader: 'readList' } }, blob, mime);
    }
    writeJson(READ_LIST_KEY, id);
    verified.add(id);
    return id;
  },

  fileLink(fileId) {
    return `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
  },

  knownReadListFile() {
    return readJson(READ_LIST_KEY, null);
  },

  // ---- adding a new book (a free copy, or a PDF you shared) ----

  // Saves a PDF into Books > New books (made the first time it is needed)
  // and returns it as a book for the list.
  async uploadBook(blob, fileName, onProgress) {
    const folderId = await ensureNewBooksFolder();
    const name = /\.pdf$/i.test(fileName) ? fileName : `${fileName}.pdf`;
    const meta = { name, parents: [folderId], mimeType: PDF };
    const f = await uploadLarge(meta, blob, PDF, onProgress);
    return makeBook(f.id, { name: f.name || name, size: f.size || blob.size, modifiedTime: f.modifiedTime || null }, [NEW_BOOKS_FOLDER_NAME], folderId, f.id);
  },

  // Looks through your whole Drive for PDFs of a book: Google reads the text
  // inside PDFs, so this finds the title and the author's name in the files
  // themselves, not only in file names. Scanned PDFs match by file name only.
  async searchMine(title, author) {
    const t = String(title || '').split(/[:(]/)[0].replace(/[,;!?"“”]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) return [];
    const last = String(author || '').split(/[,&]| and /)[0].trim().split(/\s+/).pop() || '';
    let query = `mimeType = '${PDF}' and trashed = false and fullText contains '"${q(t)}"'`;
    if (last && last.length > 1) query += ` and fullText contains '${q(last)}'`;
    const fields = encodeURIComponent('files(id, name, size, modifiedTime, parents, webViewLink)');
    const j = await api(`${API}/files?q=${encodeURIComponent(query)}&fields=${fields}&pageSize=20&supportsAllDrives=true&includeItemsFromAllDrives=true`);
    return (j.files || []).map((f) => ({ id: f.id, name: f.name, size: f.size ? Number(f.size) : null, modifiedTime: f.modifiedTime || null, link: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view` }));
  },

  // Puts a copy of a PDF from elsewhere in your Drive into Books > New books.
  // Your original file stays where it is.
  async copyToNewBooks(fileId, fileName) {
    const folderId = await ensureNewBooksFolder();
    const name = /\.pdf$/i.test(fileName) ? fileName : `${fileName}.pdf`;
    const f = await api(`${API}/files/${encodeURIComponent(fileId)}/copy?fields=id,name,size,modifiedTime&supportsAllDrives=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, parents: [folderId] }),
    });
    return makeBook(f.id, { name: f.name || name, size: f.size, modifiedTime: f.modifiedTime || null }, [NEW_BOOKS_FOLDER_NAME], folderId, f.id);
  },
};

async function ensureNewBooksFolder() {
  let id = readJson(NEW_BOOKS_KEY, null);
  if (id && (await stillThere(id))) {
    const f = await api(`${API}/files/${encodeURIComponent(id)}?fields=parents`);
    if ((f.parents || []).includes(BOOKS_FOLDER_ID)) return id;
  }
  id = await findOne(`mimeType = '${FOLDER}' and name = '${q(NEW_BOOKS_FOLDER_NAME)}' and '${q(BOOKS_FOLDER_ID)}' in parents`);
  if (!id) id = await createFolder(NEW_BOOKS_FOLDER_NAME, BOOKS_FOLDER_ID, { bookReader: 'newBooksFolder' });
  writeJson(NEW_BOOKS_KEY, id);
  verified.add(id);
  return id;
}

// A "resumable" upload: Drive's way for big files. The file goes in one piece,
// with a progress bar. Small files use the simple way if this one is refused.
async function uploadLarge(meta, blob, mime, onProgress) {
  if (!tokenValid()) throw new AuthNeeded();
  const start = await fetch(`${UPLOAD}/files?uploadType=resumable&fields=id,name,size,modifiedTime&supportsAllDrives=true`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token.value}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mime,
      'X-Upload-Content-Length': String(blob.size),
    },
    body: JSON.stringify(meta),
  });
  if (start.status === 401) { token = null; localStorage.removeItem(TOKEN_KEY); throw new AuthNeeded(); }
  const where = start.ok ? start.headers.get('Location') : null;
  if (!where) {
    if (blob.size <= 5 * 1024 * 1024) {
      const id = await uploadNew(meta, blob, mime);
      onProgress && onProgress(1);
      return { id, name: meta.name, size: blob.size };
    }
    throw new Error(`Google Drive did not accept the upload (${start.status}).`);
  }
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('PUT', where);
    x.setRequestHeader('Content-Type', mime);
    x.upload.onprogress = (e) => { if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) {
        try { resolve(JSON.parse(x.responseText)); } catch (_) { reject(new Error('Google Drive sent an answer the app could not read.')); }
      } else if (x.status === 401) {
        reject(new AuthNeeded());
      } else {
        const err = new Error(`Google Drive answered ${x.status} while saving the book.`);
        err.status = x.status;
        reject(err);
      }
    };
    x.onerror = () => reject(new Error('The upload stopped. Check the internet connection and try again.'));
    x.send(blob);
  });
}

// ---- helpers for the Read folder ----

function cannotMove() {
  const err = new Error('Google Drive does not let the app move this book (it may belong to someone else).');
  err.cannotMove = true;
  return err;
}

// Checked fresh each time (not from memory): the folder may have been deleted since.
async function folderStillThere(id) {
  try {
    const f = await api(`${API}/files/${encodeURIComponent(id)}?fields=id,trashed&supportsAllDrives=true`);
    return !f.trashed;
  } catch (err) {
    if (err.status === 404) return false;
    throw err;
  }
}

async function moveEntry(id, to, from) {
  const params = new URLSearchParams({ addParents: to, fields: 'id,parents', supportsAllDrives: 'true' });
  if (from && from !== to) params.set('removeParents', from);
  await api(`${API}/files/${encodeURIComponent(id)}?${params}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
}

async function ensureReadFolder() {
  let id = readJson(READ_FOLDER_KEY, null);
  if (id && (await stillThere(id))) {
    // Still inside Books?
    const f = await api(`${API}/files/${encodeURIComponent(id)}?fields=parents`);
    if ((f.parents || []).includes(BOOKS_FOLDER_ID)) return id;
  }
  id = await findOne(`mimeType = '${FOLDER}' and name = '${q(READ_FOLDER_NAME)}' and '${q(BOOKS_FOLDER_ID)}' in parents`);
  if (!id) id = await createFolder(READ_FOLDER_NAME, BOOKS_FOLDER_ID, { bookReader: 'readFolder' });
  writeJson(READ_FOLDER_KEY, id);
  verified.add(id);
  return id;
}

// ---- helpers ----

async function api(url, opts = {}, raw = false) {
  if (!tokenValid()) throw new AuthNeeded();
  const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token.value}` } });
  if (res.status === 401) {
    token = null; localStorage.removeItem(TOKEN_KEY);
    throw new AuthNeeded();
  }
  if (!res.ok) {
    let msg = `Google Drive answered ${res.status}`;
    try { const j = await res.json(); if (j.error && j.error.message) msg += `: ${j.error.message}`; } catch (_) {}
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return raw ? res : res.json();
}

// ---- helpers for the Book notes folder ----

const verified = new Set(); // ids checked this session (still there, not in the bin)

function noteFolders() {
  const c = readJson(NOTE_FOLDERS_KEY, null) || {};
  return { root: c.root || null, books: c.books || {}, takeaways: c.takeaways || {} };
}

function q(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function cleanName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

async function stillThere(id) {
  if (verified.has(id)) return true;
  try {
    const f = await api(`${API}/files/${encodeURIComponent(id)}?fields=id,trashed`);
    if (f.trashed) return false;
    verified.add(id);
    return true;
  } catch (err) {
    if (err.status === 404) return false;
    throw err;
  }
}

async function findOne(query) {
  const qs = encodeURIComponent(`${query} and trashed = false`);
  const j = await api(`${API}/files?q=${qs}&fields=files(id)&orderBy=createdTime&pageSize=10`);
  return j.files && j.files[0] ? j.files[0].id : null;
}

async function createFolder(name, parent, appProperties) {
  const meta = { name, mimeType: FOLDER, appProperties };
  if (parent) meta.parents = [parent];
  const f = await api(`${API}/files?fields=id`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta),
  });
  return f.id;
}

async function ensureNotesRoot() {
  const c = noteFolders();
  if (c.root && (await stillThere(c.root))) return c.root;
  let id = await findOne(`mimeType = '${FOLDER}' and appProperties has { key='bookReader' and value='notesRoot' }`);
  if (!id) id = await createFolder(NOTES_FOLDER_NAME, null, { bookReader: 'notesRoot' });
  const fresh = { root: id, books: {}, takeaways: {} }; // a new root means the old book folders are gone
  if (c.root === id) { fresh.books = c.books; fresh.takeaways = c.takeaways; }
  writeJson(NOTE_FOLDERS_KEY, fresh);
  verified.add(id);
  return id;
}

async function uploadNew(meta, blob, mime) {
  const boundary = 'b' + Math.random().toString(36).slice(2);
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
    blob,
    `\r\n--${boundary}--`,
  ]);
  const created = await api(`${UPLOAD}/files?uploadType=multipart&fields=id`, {
    method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
  });
  return created.id;
}

async function findProgressFile() {
  const known = readJson(PROGRESS_ID_KEY, null);
  if (known) return known;
  const q = encodeURIComponent(`name = '${PROGRESS_FILE_NAME}' and trashed = false`);
  const j = await api(`${API}/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime)&orderBy=modifiedTime desc`);
  const id = j.files && j.files[0] ? j.files[0].id : null;
  if (id) writeJson(PROGRESS_ID_KEY, id);
  return id;
}

async function listFolder(folderId) {
  const items = [];
  let pageToken = '';
  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const fields = encodeURIComponent('nextPageToken, files(id, name, mimeType, size, modifiedTime, shortcutDetails)');
    const url = `${API}/files?q=${q}&fields=${fields}&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
    const j = await api(url);
    items.push(...(j.files || []));
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return items;
}

async function walk(folderId, path, out) {
  const items = await listFolder(folderId);
  const subfolders = [];
  for (const f of items) {
    let mime = f.mimeType;
    let id = f.id;
    if (mime === SHORTCUT && f.shortcutDetails) { mime = f.shortcutDetails.targetMimeType; id = f.shortcutDetails.targetId; }
    if (mime === FOLDER) subfolders.push({ id, name: f.name });
    else if (mime === PDF || /\.pdf$/i.test(f.name)) out.push(makeBook(id, f, path, folderId, f.id));
  }
  await Promise.all(subfolders.map((s) => walk(s.id, [...path, s.name], out)));
}

// id: the PDF (used for pages and notes). entryId: the item that sits in the
// folder (the PDF itself, or a shortcut to it); that is what gets moved.
export function makeBook(id, f, path, parentId = null, entryId = null) {
  return {
    id,
    entryId: entryId || id,
    parentId,
    name: f.name.replace(/\.pdf$/i, ''),
    size: f.size ? Number(f.size) : null,
    modifiedTime: f.modifiedTime || null,
    group: path[0] || LOOSE_GROUP_NAME,
    subpath: path.slice(1).join(' › '),
  };
}
