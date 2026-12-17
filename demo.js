// Sample mode for the preview: a few made-up books that look like the real
// Books folder. Nothing here touches Google Drive.

import { makeBook } from './drive.js';

const SAMPLE_BOOKS = [
  { id: 'demo-pumps', file: 'demo/sample-pumps.pdf', name: 'Centrifugal Pumps Guide (sample).pdf', path: ['01 Engineering', 'Rotating equipment'], size: 0 },
  { id: 'demo-gearbox', file: 'demo/sample-gearbox.pdf', name: 'Gearbox Basics (sample).pdf', path: ['01 Engineering'], size: 0 },
  { id: 'demo-pm', file: 'demo/sample-pm.pdf', name: 'Project Management Notes (sample).pdf', path: ['02 Management'], size: 0 },
  { id: 'demo-habits', file: 'demo/sample-habits.pdf', name: 'Small Daily Habits (sample).pdf', path: ['03 General'], size: 0 },
  { id: 'demo-loose', file: 'demo/sample-loose.pdf', name: 'Loose Book in the Folder (sample).pdf', path: [], size: 0 },
];

const files = Object.fromEntries(SAMPLE_BOOKS.map((b) => [b.id, b.file]));

// A starting point so the preview shows a book in progress and one finished.
export function sampleProgress() {
  const now = Date.now();
  const day = 24 * 3600 * 1000;
  return {
    version: 1,
    books: {
      'demo-pumps': { name: 'Centrifugal Pumps Guide (sample)', page: 9, pages: 24, done: false, startedAt: now - 5 * day, lastOpened: now - 1 * day, updatedAt: now - 1 * day },
      'demo-pm': { name: 'Project Management Notes (sample)', page: 4, pages: 16, done: false, startedAt: now - 9 * day, lastOpened: now - 3 * day, updatedAt: now - 3 * day },
      'demo-habits': { name: 'Small Daily Habits (sample)', page: 12, pages: 12, done: true, doneAt: now - 6 * day, startedAt: now - 20 * day, lastOpened: now - 6 * day, updatedAt: now - 6 * day },
    },
    notes: {},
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
    return SAMPLE_BOOKS.map((b) => makeBook(b.id, { name: b.name, size: b.size, modifiedTime: null }, b.path));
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
};
