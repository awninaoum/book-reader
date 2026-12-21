// Sample mode for the preview: a few made-up books that look like the real
// Books folder. Nothing here touches Google Drive.

import { makeBook } from './drive.js';
import { readJson, writeJson, getPdf, getMedia, saveMedia } from './storage.js';
import { NEW_BOOKS_FOLDER_NAME } from './config.js';
import { closeEnough } from './finder.js';

const SAMPLE_BOOKS = [
  { id: 'demo-pumps', file: 'demo/sample-pumps.pdf', name: 'Centrifugal Pumps Guide (sample).pdf', path: ['01 Engineering', 'Rotating equipment'], size: 0 },
  { id: 'demo-gearbox', file: 'demo/sample-gearbox.pdf', name: 'Gearbox Basics (sample).pdf', path: ['01 Engineering'], size: 0 },
  { id: 'demo-pm', file: 'demo/sample-pm.pdf', name: 'Project Management Notes (sample).pdf', path: ['02 Management'], size: 0 },
  { id: 'demo-habits', file: 'demo/sample-habits.pdf', name: 'Small Daily Habits (sample).pdf', path: ['03 General'], size: 0 },
  { id: 'demo-loose', file: 'demo/sample-loose.pdf', name: 'Loose Book in the Folder (sample).pdf', path: [], size: 0 },
];

const files = Object.fromEntries(SAMPLE_BOOKS.map((b) => [b.id, b.file]));

// What the pretend Drive search finds: one book saved outside the Books folder,
// and one Books file that only mentions another book in its text.
const DRIVE_TEXT = [
  { id: 'demo-dl-bets', name: 'Thinking in Bets - Annie Duke.pdf', text: 'thinking in bets annie duke making smarter decisions' },
  { id: 'demo-pm', name: 'Project Management Notes (sample).pdf', text: 'project management notes see thinking fast and slow by kahneman' },
];

// Books "saved to Drive" in the preview (Books > New books), kept on this device.
const ADDED_KEY = 'bookreader.demo5.added';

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
        ndemo3: { id: 'ndemo3', page: 8, type: 'ink', mime: 'image/png', createdAt: now - 2 * day + 3600000, updatedAt: now - 2 * day + 3600000 },
        ndemo4: { id: 'ndemo4', page: 9, type: 'text', text: 'Running the pump far left of BEP = recirculation, heat and short bearing life. Ask operations about the real flow.', createdAt: now - 1 * day, updatedAt: now - 1 * day },
        ndemo5: { id: 'ndemo5', page: 11, type: 'voice', mime: 'audio/webm', seconds: 8, createdAt: now - 1 * day + 3600000, updatedAt: now - 1 * day + 3600000 },
        ndemo6: { id: 'ndemo6', page: 14, type: 'text', text: 'Trend vibration monthly, not only after a failure. A rising 1x reading usually means unbalance or misalignment.', createdAt: now - 1 * day + 7200000, updatedAt: now - 1 * day + 7200000 },
      },
    },
  };
}

// The sample handwriting picture and voice recording, kept on the device like real ones.
const SAMPLE_MEDIA = [
  { id: 'ndemo3', file: 'demo/sample-ink.png', mime: 'image/png' },
  { id: 'ndemo5', file: 'demo/sample-voice.webm', mime: 'audio/webm' },
];
export async function seedSampleMedia() {
  for (const m of SAMPLE_MEDIA) {
    try {
      if (await getMedia(m.id)) continue;
      const res = await fetch(m.file);
      if (res.ok) await saveMedia(m.id, new Blob([await res.blob()], { type: m.mime }), m.mime);
    } catch (_) { /* the note then says it is on the other device */ }
  }
}

export const demoSource = {
  mode: 'demo',
  isConnected() { return true; },
  hasSignedInBefore() { return true; },
  connect() { return Promise.resolve('demo'); },
  signOut() {},

  async listBooks() {
    await new Promise((r) => setTimeout(r, 300));
    const list = SAMPLE_BOOKS.map((b) => {
      const path = pathFor(b);
      return makeBook(b.id, { name: b.name, size: b.size, modifiedTime: null }, path, folderId(path), b.id);
    });
    for (const a of readJson(ADDED_KEY, [])) {
      const path = pathFor({ id: a.id, path: [NEW_BOOKS_FOLDER_NAME] });
      list.push(makeBook(a.id, { name: a.name, size: a.size, modifiedTime: null }, path, folderId(path), a.id));
    }
    return list;
  },

  // Pretend upload to Books > New books: the file stays on this device only.
  async uploadBook(blob, fileName, onProgress) {
    for (let i = 1; i <= 5; i++) { onProgress && onProgress(i / 5); await new Promise((r) => setTimeout(r, 150)); }
    const id = `demo-new-${Date.now().toString(36)}`;
    const name = /\.pdf$/i.test(fileName) ? fileName : `${fileName}.pdf`;
    writeJson(ADDED_KEY, [...readJson(ADDED_KEY, []), { id, name, size: blob.size }]);
    return makeBook(id, { name, size: blob.size, modifiedTime: null }, [NEW_BOOKS_FOLDER_NAME], folderId([NEW_BOOKS_FOLDER_NAME]), id);
  },

  // A pretend search inside the PDFs of your Drive.
  async searchMine(title) {
    await new Promise((r) => setTimeout(r, 400));
    const t = String(title || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    return DRIVE_TEXT.filter((f) => t && f.text.includes(t)).map(({ id, name }) => ({ id, name, size: null, modifiedTime: null, link: '#' }));
  },
  async copyToNewBooks(fileId, fileName) {
    await new Promise((r) => setTimeout(r, 500));
    const id = `demo-copy-${Date.now().toString(36)}`;
    const name = /\.pdf$/i.test(fileName) ? fileName : `${fileName}.pdf`;
    files[id] = 'demo/sample-shared.pdf';
    writeJson(ADDED_KEY, [...readJson(ADDED_KEY, []), { id, name, size: 0 }]);
    return makeBook(id, { name, size: 0, modifiedTime: null }, [NEW_BOOKS_FOLDER_NAME], folderId([NEW_BOOKS_FOLDER_NAME]), id);
  },

  async downloadBook(book, onProgress) {
    if (!files[book.id]) {
      const rec = await getPdf(book.id);
      if (rec && rec.blob) return rec.blob;
      throw new Error('This sample book was only kept on this device and is gone now.');
    }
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

// ---------- a pretend library for the preview (no internet needed) ----------

const CATALOGUE = [
  { olKey: '/works/OL66554W', title: 'Pride and Prejudice', author: 'Jane Austen', year: 1813, access: 'public', ia: ['prideprejudice00aust'], freePdf: 'demo/sample-free.pdf', words: 'pride prejudice jane austen' },
  { olKey: '/works/OL17930368W', title: 'Atomic Habits', author: 'James Clear', year: 2016, access: 'no_ebook', ia: [], words: 'atomic habits james clear tiny changes' },
  { olKey: '/works/OL24215417W', title: 'Atomic Habits Workbook', author: 'Sample Press', year: 2021, access: 'no_ebook', ia: [], words: 'atomic habits workbook' },
  { olKey: '/works/OL2010879W', title: 'The Goal', author: 'Eliyahu M. Goldratt, Jeff Cox', year: 1984, access: 'borrowable', ia: [], words: 'goal process ongoing improvement goldratt' },
  { olKey: '/works/OL1168007W', title: 'The Art of War', author: 'Sun Tzu', year: -500, access: 'no_ebook', ia: [], gutenberg: 'https://www.gutenberg.org/ebooks/132', words: 'art war sun tzu' },
  { olKey: '/works/OL-demo-fbr', title: 'Fooled by Randomness', author: 'Nassim Nicholas Taleb', year: 2001, access: 'no_ebook', ia: [], words: 'fooled randomness taleb' },
  { olKey: '/works/OL-demo-tfs', title: 'Thinking, Fast and Slow', author: 'Daniel Kahneman', year: 2011, access: 'no_ebook', ia: [], words: 'thinking fast slow kahneman' },
  { olKey: '/works/OL-demo-ta', title: 'Think Again', author: 'Adam Grant', year: 2021, access: 'no_ebook', ia: [], words: 'think again adam grant' },
  { olKey: '/works/OL-demo-id', title: "The Innovator's Dilemma", author: 'Clayton M. Christensen', year: 1997, access: 'borrowable', ia: [], words: 'innovator innovators dilemma christensen' },
  { olKey: '/works/OL-demo-tib', title: 'Thinking in Bets', author: 'Annie Duke', year: 2018, access: 'no_ebook', ia: [], words: 'thinking bets annie duke' },
  { olKey: '/works/OL-demo-sf', title: 'Superforecasting', author: 'Philip E. Tetlock, Dan Gardner', year: 2015, access: 'no_ebook', ia: [], words: 'superforecasting tetlock gardner' },
  { olKey: '/works/OL-demo-it', title: 'The Intelligence Trap', author: 'David Robson', year: 2019, access: 'no_ebook', ia: [], words: 'intelligence trap robson' },
  { olKey: '/works/OL-demo-sgsum', title: "Summary of Cal Newport's So Good They Can't Ignore You", author: 'Sample Summaries', year: 2016, access: 'no_ebook', ia: [], words: 'summary cal newport so good they cant ignore you' },
  { olKey: '/works/OL-demo-sg', title: "So Good They Can't Ignore You", author: 'Cal Newport', year: 2012, access: 'no_ebook', ia: [], words: 'so good they cant ignore you cal newport' },
  { olKey: '/works/OL-demo-grit', title: 'Grit', author: 'Angela Duckworth', year: 2016, access: 'no_ebook', ia: [], words: 'grit angela duckworth passion perseverance' },
  { olKey: '/works/OL3335296W', title: "Shigley's Mechanical Engineering Design", author: 'Richard G. Budynas', year: 1963, access: 'no_ebook', ia: [], words: 'shigley mechanical engineering design budynas' },
];

function score(entry, q) {
  const words = String(q).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
  if (!words.length) return 0;
  const hits = words.filter((w) => entry.words.includes(w) || entry.title.toLowerCase().includes(w)).length;
  return hits / words.length;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = ({ words, freePdf, gutenberg, ...b }) => ({ ...b, cover: null });

export const demoFinder = {
  async searchFirst(queries) {
    await wait(500);
    for (const q of queries) {
      const found = CATALOGUE.map((e) => [e, score(e, q)]).filter(([, s]) => s >= 0.5).sort((a, b) => b[1] - a[1]).map(([e]) => strip(e));
      if (found.length) return { query: q, books: found };
    }
    return { query: queries[0] || '', books: [] };
  },
  async bookFromLink() { return null; },
  // A pretend Google Books spelling help: a sample book close to what was typed.
  async suggestSpelling(q) {
    await wait(400);
    const e = CATALOGUE.find((x) => closeEnough(q, x.title, x.author) && x.title.toLowerCase() !== String(q).trim().toLowerCase());
    return e ? { search: e.title, label: `${e.title} by ${e.author}` } : null;
  },
  async videoInfo(url) {
    await wait(300);
    if (/Q0pAWZiV2GU/.test(url || '')) return { title: 'The Only 7 Books You Need to Educate Yourself Like the Top 1%', channel: 'Sample channel' };
    return { title: 'Atomic Habits by James Clear | Animated Book Summary', channel: 'Sample channel' };
  },
  async findFreeCopy(book) {
    await wait(700);
    const e = CATALOGUE.find((x) => x.olKey === book.olKey);
    if (e && e.freePdf) return { kind: 'pdf', source: 'Internet Archive', url: e.freePdf, pageUrl: 'https://archive.org/details/prideprejudice00aust', size: 7000 };
    if (e && e.gutenberg) return { kind: 'online', source: 'Project Gutenberg', url: e.gutenberg };
    return null;
  },
  async downloadPdf(url, onProgress) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('Sample file is missing');
    const blob = await res.blob();
    for (let i = 1; i <= 5; i++) { onProgress && onProgress(i / 5); await wait(150); }
    return new Blob([blob], { type: 'application/pdf' });
  },
};

// ---------- a pretend Gemini for the preview (no key is sent anywhere) ----------

const GEMINI_KEY = 'bookreader.demo.geminiKey';
const SEVEN = [
  { title: 'Fooled by Randomness', author: 'Nassim Nicholas Taleb' },
  { title: 'Thinking, Fast and Slow', author: 'Daniel Kahneman' },
  { title: 'Think Again', author: 'Adam Grant' },
  { title: "The Innovator's Dilemma", author: 'Clayton Christensen' },
  { title: 'Thinking in Bets', author: 'Annie Duke' },
  { title: 'Superforecasting', author: 'Philip Tetlock' },
  { title: 'The Intelligence Trap', author: 'David Robson' },
  { title: 'Grit', author: 'Angela Duckworth' },
  { title: 'Atomic Habits', author: 'James Clear' },
  { title: "So Good They Can't Ignore You", author: 'Cal Newport' },
];

export const demoGemini = {
  getKey() { return localStorage.getItem(GEMINI_KEY) || ''; },
  hasKey() { return !!localStorage.getItem(GEMINI_KEY); },
  setKey(k) { localStorage.setItem(GEMINI_KEY, String(k || '').trim()); },
  removeKey() { localStorage.removeItem(GEMINI_KEY); },
  async testKey(key) {
    await wait(800);
    if (!String(key || '').trim()) throw Object.assign(new Error('Paste your key first.'), { kind: 'key' });
    return 'gemini-demo-flash';
  },
  async spellFix(typed) {
    await wait(800);
    const e = CATALOGUE.find((x) => closeEnough(typed, x.title, x.author));
    return e && e.title.toLowerCase() !== String(typed).trim().toLowerCase() ? e.title : '';
  },
  async booksInVideo(url) {
    await wait(2000);
    if (/PZ7lDrwYdZc/.test(url || '')) return [{ title: 'Atomic Habits', author: 'James Clear' }];
    return SEVEN.map((b) => ({ ...b }));
  },

  // Make my takeaways: a made-up answer, so nothing is sent anywhere.
  // The preview's "next answer" buttons can make it act busy or over the limit.
  nextAnswer() { return localStorage.getItem(NEXT_KEY) || 'normal'; },
  setNextAnswer(kind) { localStorage.setItem(NEXT_KEY, kind); },
  async keyPoints(bookName, notes) {
    if (!this.hasKey()) throw Object.assign(new Error('No Gemini key yet.'), { kind: 'nokey' });
    await wait(2500);
    const next = this.nextAnswer();
    if (next !== 'normal') {
      this.setNextAnswer('normal');
      if (next === 'busy') throw Object.assign(new Error('Gemini is busy right now.'), { kind: 'busy' });
      throw Object.assign(new Error('Gemini\'s free limit for now is used up.'), { kind: 'limit' });
    }
    const pumps = notes.some((n) => /npsh|seal|bep|vibration/i.test(n.text || '')) || /pump/i.test(bookName);
    const points = pumps ? [
      'Before blaming the pump for cavitation, check the NPSH margin.',
      'Running far left of the best efficiency point causes recirculation, heat and short bearing life.',
      'For seal leaks, check the flush plan and shaft runout (under 0.05 mm) before changing the seal.',
      'After a coupling change, check alignment before ordering new bearings.',
      'Trend vibration every month; a rising 1x reading usually points to unbalance or misalignment.',
      'Use the book\'s table of seal failure causes in the next root cause analysis.',
    ] : [
      'This is a sample key point made from your notes.',
      'Key points are short, plain sentences.',
      'You can change, delete or add points before saving.',
      'The points go at the top of the Takeaways file.',
      'Your full notes stay under the points.',
    ];
    return { points, sent: notes.length, leftOut: [] };
  },
};
const NEXT_KEY = 'bookreader.demo.nextGemini';
