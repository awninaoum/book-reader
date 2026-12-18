// Sample mode for the preview: a few made-up books that look like the real
// Books folder. Nothing here touches Google Drive.

import { makeBook } from './drive.js';
import { readJson, writeJson } from './storage.js';

const SAMPLE_BOOKS = [
  { id: 'demo-pumps', file: 'demo/sample-pumps.pdf', name: 'Centrifugal Pumps Guide (sample).pdf', path: ['01 Engineering', 'Rotating equipment'], size: 0 },
  { id: 'demo-gearbox', file: 'demo/sample-gearbox.pdf', name: 'Gearbox Basics (sample).pdf', path: ['01 Engineering'], size: 0 },
  { id: 'demo-pm', file: 'demo/sample-pm.pdf', name: 'Project Management Notes (sample).pdf', path: ['02 Management'], size: 0 },
  { id: 'demo-habits', file: 'demo/sample-habits.pdf', name: 'Small Daily Habits (sample).pdf', path: ['03 General'], size: 0 },
  { id: 'demo-loose', file: 'demo/sample-loose.pdf', name: 'Loose Book in the Folder (sample).pdf', path: [], size: 0 },
];

const files = Object.fromEntries(SAMPLE_BOOKS.map((b) => [b.id, b.file]));

// Where each sample book sits now (finished books move to Read), kept on this device.
const PLACES_KEY = 'bookreader.demo4.places';
function places() {
  return readJson(PLACES_KEY, null) || { 'demo-habits': ['Read'] };
}
function folderId(path) {
  return path.length ? `demo-folder:${path.join('/')}` : 'demo-folder:';
}
function pathOf(folder) {
  return folder && folder.startsWith('demo-folder:') ? folder.slice('demo-folder:'.length).split('/').filter(Boolean) : [];
}
function pathFor(b) {
  const p = places()[b.id];
  return p || b.path;
}

// A starting point so the preview shows a book in progress and one finished.
export function sampleProgress() {
  const now = Date.now();
  const day = 24 * 3600 * 1000;
  return {
    version: 1,
    books: {
      'demo-pumps': { name: 'Centrifugal Pumps Guide (sample)', page: 9, pages: 24, done: false, startedAt: now - 5 * day, lastOpened: now - 1 * day, updatedAt: now - 1 * day },
      'demo-pm': { name: 'Project Management Notes (sample)', page: 4, pages: 16, done: false, startedAt: now - 9 * day, lastOpened: now - 3 * day, updatedAt: now - 3 * day },
      'demo-habits': { name: 'Small Daily Habits (sample)', page: 12, pages: 12, done: true, doneAt: now - 6 * day, finishes: [now - 6 * day], startedAt: now - 20 * day, firstOpened: now - 20 * day, lastOpened: now - 6 * day, inList: true, home: { parentId: 'demo-folder:03 General', group: '03 General', subpath: '' }, shelf: { group: '03 General', subpath: '' }, updatedAt: now - 6 * day },
      'demo-gearbox': { name: 'Gearbox Basics (sample)', page: 3, pages: 10, done: false, doneAt: null, finishes: [now - 40 * day], startedAt: now - 60 * day, firstOpened: now - 60 * day, lastOpened: now - 2 * day, inList: true, updatedAt: now - 2 * day },
    },
    notes: {
      'demo-pumps': {
        ndemo1: { id: 'ndemo1', page: 3, type: 'text', text: 'Check the NPSH margin before blaming the pump for cavitation.', createdAt: now - 4 * day, updatedAt: now - 4 * day },
        ndemo2: { id: 'ndemo2', page: 7, type: 'text', text: 'Good table of seal failure causes. Use it for the next RCFA.', createdAt: now - 2 * day, updatedAt: now - 2 * day },
      },
    },
  };
}

export const demoSource = {
  mode: 'demo',
  isConnected() { return true; },
  hasSignedInBefore() { return true; },
  connect() { return Promise.resolve('demo'); },
  signOut() {},

  async listBooks() {
    await new Promise((r) => setTimeout(r, 300));
    return SAMPLE_BOOKS.map((b) => {
      const path = pathFor(b);
      return makeBook(b.id, { name: b.name, size: b.size, modifiedTime: null }, path, folderId(path), b.id);
    });
  },

  async downloadBook(book, onProgress) {
    const res = await fetch(files[book.id]);
    if (!res.ok) throw new Error('Sample book is missing');
    const blob = await res.blob();
    // Pretend it takes a moment, like a real download.
    for (let i = 1; i <= 5; i++) { onProgress && onProgress(i / 5); await new Promise((r) => setTimeout(r, 120)); }
    return new Blob([blob], { type: 'application/pdf' });
  },

  // In sample mode the "Drive copy" is just kept here in memory.
  async loadRemoteProgress() { return this._remote || null; },
  async saveRemoteProgress(data) { this._remote = JSON.parse(JSON.stringify(data)); },

  // A pretend "Book notes" folder, also kept in memory.
  _folders: {},
  _files: {},
  _takeaways: {},
  knownNotesFolder(bookId) { return this._folders[bookId] || null; },
  folderLink() { return '#'; },
  async ensureNotesFolder(bookId) {
    if (!this._folders[bookId]) this._folders[bookId] = `demo-folder-${bookId}`;
    return this._folders[bookId];
  },
  async uploadNoteFile(folderId, name, blob, mime, noteId) {
    const id = `demo-file-${noteId}`;
    this._files[id] = { name, blob, folderId };
    return id;
  },
  async downloadNoteFile(fileId) {
    const f = this._files[fileId];
    if (!f) throw new Error('Sample file is missing');
    return f.blob;
  },
  async trashNoteFile(fileId) { delete this._files[fileId]; },
  async writeTakeaways(folderId, bookId, bookName, text) {
    this._takeaways[bookId] = text;
    return `demo-takeaways-${bookId}`;
  },
  knownNotesRoot() { return null; },
  fileLink() { return '#'; },
  knownReadListFile() { return null; },

  // Pretend moves: the sample book's place changes, nothing else.
  async moveToRead(book) {
    await new Promise((r) => setTimeout(r, 300));
    const p = places();
    const from = folderId(pathFor(SAMPLE_BOOKS.find((b) => b.id === book.id) || { id: book.id, path: [] }));
    p[book.id] = ['Read'];
    writeJson(PLACES_KEY, p);
    return { fromParentId: from === folderId(['Read']) ? book.parentId : from, parentId: folderId(['Read']) };
  },
  async moveBack(book, homeParentId) {
    await new Promise((r) => setTimeout(r, 300));
    const p = places();
    p[book.id] = homeParentId ? pathOf(homeParentId) : [];
    writeJson(PLACES_KEY, p);
    return { parentId: folderId(p[book.id]), wentToBooks: !homeParentId };
  },
  // The readable Read books list, kept here so the preview can show it.
  async writeReadList(text) { this._readList = text; return 'demo-read-list'; },
};
