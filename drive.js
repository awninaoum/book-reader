// Talks to Google: sign-in (Google Identity Services, in the browser) and the
// Drive API. The app only reads your Books folder; the one thing it writes is a
// small hidden progress file in the app's own private Drive space.

import { CLIENT_ID, SCOPES, BOOKS_FOLDER_ID, PROGRESS_FILE_NAME, LOOSE_GROUP_NAME } from './config.js';
import { readJson, writeJson } from './storage.js';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const TOKEN_KEY = 'bookreader.token';
const PROGRESS_ID_KEY = 'bookreader.progressFileId';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const PDF = 'application/pdf';

export class AuthNeeded extends Error {
  constructor(msg = 'Please connect to Google Drive') { super(msg); this.name = 'AuthNeeded'; }
}

let tokenClient = null;
let token = readJson(TOKEN_KEY, null); // { value, expiresAt }
let pending = null; // { resolve, reject } while a sign-in window is open

function tokenValid() {
  return !!(token && token.value && token.expiresAt - Date.now() > 60 * 1000);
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
        p && p.reject(new Error('Please allow both permissions so the app can read your Books folder and save your pages.'));
        return;
      }
      token = { value: resp.access_token, expiresAt: Date.now() + (Number(resp.expires_in) || 3600) * 1000 };
      writeJson(TOKEN_KEY, token);
      writeJson('bookreader.signedInBefore', true);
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
      tokenClient.requestAccessToken({ prompt: this.hasSignedInBefore() ? '' : 'consent' });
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
};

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
    else if (mime === PDF || /\.pdf$/i.test(f.name)) out.push(makeBook(id, f, path));
  }
  await Promise.all(subfolders.map((s) => walk(s.id, [...path, s.name], out)));
}

export function makeBook(id, f, path) {
  return {
    id,
    name: f.name.replace(/\.pdf$/i, ''),
    size: f.size ? Number(f.size) : null,
    modifiedTime: f.modifiedTime || null,
    group: path[0] || LOOSE_GROUP_NAME,
    subpath: path.slice(1).join(' › '),
  };
}
