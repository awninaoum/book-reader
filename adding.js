// Version 5: adding books from outside your Drive.
// - Find a book: by name, a link, or a YouTube video (also from the phone's Share menu).
//   The app shows the book it thinks you mean; you confirm it.
// - Free copy: a free legal PDF (Internet Archive) is saved to Books > New books
//   and put on your reading list.
// - No free copy: the book goes on the Wish list, with links to borrow or buy it.
// - A PDF shared to the app (from WhatsApp, for example) is saved to Books > New books.
// Shares wait on this device until there is internet.

import { readShare, queriesFromTitle, coverUrl, libraryUrl, buyUrl, fileNameFor, sameBookName, LookupError } from './finder.js';
import { NEW_BOOKS_FOLDER_NAME } from './config.js';
import { AuthNeeded } from './drive.js';

const SHARES_CACHE = 'book-shares';

export function setupAdding(opts) {
  const { progress, source, finder, demo, toast, esc, nav, navBack, keyPrefix, getBooks, addUploadedBook, openBook, addToList, inList } = opts;
  const QUEUE_KEY = `${keyPrefix}.shares`;
  const $ = (id) => document.getElementById(id);
  const els = {
    find: $('find-screen'), findBack: $('find-back'), findFrom: $('find-from'), findForm: $('find-form'),
    findInput: $('find-input'), findSamples: $('find-samples'), findStatus: $('find-status'), findResults: $('find-results'),
    shared: $('shared-screen'), sharedBack: $('shared-back'), sharedBody: $('shared-body'),
    wish: $('wish-screen'), wishBack: $('wish-back'), wishCount: $('wish-count'), wishList: $('wish-list'), wishFind: $('wish-find'),
    shareBanner: $('share-banner'), wishHome: $('wish-home'),
    sheet: $('sheet'), sheetTitle: $('sheet-title'), sheetActions: $('sheet-actions'),
  };

  // ---------- the queue of things shared to the app ----------
  // { id, kind: 'text'|'pdf', title, text, url, name, size, state: 'new'|'saving'|'confirmed', error, addedAt }

  function queue() {
    try { return JSON.parse(localStorage.getItem(QUEUE_KEY)) || []; } catch (_) { return []; }
  }
  function setQueue(q) { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); }
  function updateItem(id, changes) { setQueue(queue().map((x) => (x.id === id ? { ...x, ...changes } : x))); }
  function dropItem(id) {
    const item = queue().find((x) => x.id === id);
    setQueue(queue().filter((x) => x.id !== id));
    if (item && item.kind === 'pdf') deleteSharedFile(id);
  }

  // Shared PDF files are kept in a cache until they are saved to Drive.
  async function sharedFile(id) {
    if (memFiles.has(id)) return memFiles.get(id);
    if (!('caches' in window)) return null;
    const c = await caches.open(SHARES_CACHE);
    const res = await c.match(`./shared/${id}`);
    return res ? res.blob() : null;
  }
  async function deleteSharedFile(id) {
    memFiles.delete(id);
    try { if ('caches' in window) await (await caches.open(SHARES_CACHE)).delete(`./shared/${id}`); } catch (_) {}
  }
  const memFiles = new Map(); // the preview keeps sample files here

  // Called when the app was opened from the Share menu (address ?share=1&...).
  async function receiveShare(params) {
    const fileIds = (params.get('files') || '').split(',').filter(Boolean);
    const q = queue();
    const now = Date.now();
    const added = [];
    if (fileIds.length && 'caches' in window) {
      const c = await caches.open(SHARES_CACHE);
      for (const id of fileIds) {
        const res = await c.match(`./shared/${id}`);
        if (!res) continue;
        const name = decodeURIComponent(res.headers.get('X-File-Name') || 'Shared book.pdf');
        const size = (await res.clone().blob()).size;
        const item = { id, kind: 'pdf', name, size, state: 'new', addedAt: now };
        q.push(item);
        added.push(item);
      }
    }
    const title = params.get('title') || '';
    const text = params.get('text') || '';
    const url = params.get('url') || '';
    if (!fileIds.length && (title || text || url)) {
      const item = { id: 't' + now.toString(36) + Math.random().toString(36).slice(2, 6), kind: 'text', title, text, url, state: 'new', addedAt: now };
      q.push(item);
      added.push(item);
    }
    setQueue(q);
    if (params.get('error')) toast('The share did not come through. Please try sharing it again.');
    if (!added.length) return null;
    return added[0].kind === 'pdf' ? '#/shared' : `#/find/${added[0].id}`;
  }

  // ---------- home screen extras ----------

  function renderHome() {
    const q = queue();
    const waitingText = q.filter((x) => x.kind === 'text');
    const newPdfs = q.filter((x) => x.kind === 'pdf' && x.state === 'new');
    const waitingPdfs = q.filter((x) => x.kind === 'pdf' && x.state !== 'new');
    const lines = [];
    if (newPdfs.length) {
      lines.push(`<div class="banner action"><span>${newPdfs.length === 1 ? 'A shared PDF is' : `${newPdfs.length} shared PDFs are`} waiting for you to add ${newPdfs.length === 1 ? 'it' : 'them'}.</span><button class="btn" type="button" data-goshare="pdf">Look</button></div>`);
    }
    if (waitingPdfs.length) {
      const err = waitingPdfs.find((x) => x.error);
      lines.push(`<div class="banner">${waitingPdfs.length === 1 ? `"${esc(waitingPdfs[0].name)}" is` : `${waitingPdfs.length} shared PDFs are`} waiting to be saved to Books › ${esc(NEW_BOOKS_FOLDER_NAME)}${err ? `. Last try: ${esc(err.error)}` : ' when you are online and connected'}.</div>`);
    }
    if (waitingText.length) {
      const first = waitingText[0];
      lines.push(`<div class="banner action"><span>${waitingText.length === 1 ? 'You shared a book to look up' : `You shared ${waitingText.length} books to look up`}${navigator.onLine ? '.' : '. They wait until you are online.'}</span><button class="btn" type="button" data-goshare="${esc(first.id)}">Look up</button></div>`);
    }
    els.shareBanner.innerHTML = lines.join('');

    const wl = progress.wishList();
    if (!wl.length) { els.wishHome.innerHTML = ''; return; }
    els.wishHome.innerHTML = `
      <div class="section-head">
        <h2 class="section-title">Wish list</h2>
        <button class="btn small ghost" type="button" data-gowish="1">See all (${wl.length}) ›</button>
      </div>
      ${wl.slice(0, 3).map((w) => `
        <div class="row wish-mini" data-gowish="1">
          ${coverHtml(w, 'S')}
          <div class="row-main"><div class="row-title">${esc(w.title)}</div>${w.author ? `<div class="row-path">${esc(w.author)}</div>` : ''}</div>
        </div>`).join('')}`;
  }

  els.shareBanner.addEventListener('click', (e) => {
    const b = e.target.closest('[data-goshare]');
    if (!b) return;
    nav(b.dataset.goshare === 'pdf' ? '#/shared' : `#/find/${b.dataset.goshare}`);
  });
  els.wishHome.addEventListener('click', (e) => { if (e.target.closest('[data-gowish]')) nav('#/wish'); });

  // ---------- covers ----------

  function coverHtml(book, size = 'M') {
    const url = demo ? '' : coverUrl(book, size);
    const letter = esc((String(book.title || '?').match(/\p{L}|\p{N}/u) || ['?'])[0].toUpperCase());
    const cls = size === 'S' ? 'cover small' : size === 'L' ? 'cover big' : 'cover';
    if (!url) return `<div class="${cls} none" aria-hidden="true">${letter}</div>`;
    return `<div class="${cls}" aria-hidden="true"><img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('none');this.parentNode.textContent='${letter}'"></div>`;
  }

  // ---------- Find a book screen ----------

  const find = {
    shareId: null, // the queue item being looked at
    share: null, // readShare() result
    from: null, // { kind, text, url } where the book came from
    books: [],
    query: '',
    busy: false,
    run: 0, // a new search makes older answers count for nothing
  };

  function setStatus(html, cls = '') {
    els.findStatus.className = `find-status ${cls}`.trim();
    els.findStatus.innerHTML = html;
  }

  function fromHtml() {
    const f = find.from;
    if (!f || f.kind === 'name') return '';
    const what = f.kind === 'youtube' ? 'From a YouTube video' : f.kind === 'pdf' ? 'From a PDF' : 'From a link';
    return `<div class="from-card"><div class="from-label">${what}</div><div class="from-text">${esc(f.text || f.url || '')}</div>
      ${f.url ? `<a class="from-link" href="${esc(f.url)}" target="_blank" rel="noopener">Open it</a>` : ''}</div>`;
  }

  function showFind(arg) {
    find.run += 1;
    find.books = [];
    find.shareId = null;
    find.share = null;
    find.from = null;
    els.findResults.innerHTML = '';
    setStatus('');
    els.findInput.value = '';
    const item = arg ? queue().find((x) => x.id === arg && x.kind === 'text') : null;
    if (item) {
      find.shareId = item.id;
      startFromShare(item);
    } else {
      els.findFrom.innerHTML = '';
      setTimeout(() => els.findInput.focus(), 80);
    }
    renderSamples();
  }

  function renderSamples() {
    if (!demo || find.shareId) { els.findSamples.innerHTML = ''; return; }
    els.findSamples.innerHTML = `
      <div class="samples"><div class="samples-label">Preview: try what sharing does</div>
        <button class="btn small ghost" type="button" data-sample="yt">A YouTube video</button>
        <button class="btn small ghost" type="button" data-sample="free">A free old book</button>
        <button class="btn small ghost" type="button" data-sample="link">An Amazon link</button>
        <button class="btn small ghost" type="button" data-sample="pdf">A PDF from WhatsApp</button>
      </div>`;
  }

  els.findSamples.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sample]');
    if (!b) return;
    const s = b.dataset.sample;
    if (s === 'pdf') {
      const res = await fetch('demo/sample-shared.pdf');
      const blob = new Blob([await res.blob()], { type: 'application/pdf' });
      const id = 's' + Date.now().toString(36);
      memFiles.set(id, blob);
      setQueue([...queue(), { id, kind: 'pdf', name: 'Maintenance Planning Handbook (sample).pdf', size: blob.size, state: 'new', addedAt: Date.now() }]);
      nav('#/shared');
      return;
    }
    const samples = {
      yt: { title: 'Atomic Habits by James Clear | Animated Book Summary', text: 'https://youtu.be/PZ7lDrwYdZc' },
      free: { text: 'Pride and Prejudice' },
      link: { title: 'The Goal: A Process of Ongoing Improvement : Goldratt, Eliyahu M.: Amazon.com: Books', text: 'https://www.amazon.com/Goal-Process-Ongoing-Improvement/dp/0884271951' },
    };
    const item = { id: 't' + Date.now().toString(36), kind: 'text', state: 'new', addedAt: Date.now(), title: '', text: '', url: '', ...samples[s] };
    setQueue([...queue(), item]);
    nav(`#/find/${item.id}`);
  });

  async function startFromShare(item) {
    const share = readShare(item);
    find.share = share;
    const run = find.run;
    find.from = { kind: share.kind === 'youtube' ? 'youtube' : share.kind === 'name' ? 'name' : 'link', text: share.label, url: share.url || '' };
    els.findFrom.innerHTML = fromHtml();
    if (share.kind === 'name') els.findInput.value = share.label;
    if (!navigator.onLine) {
      setStatus('No internet right now. I kept what you shared; open it again from My books when you are online.', 'warn');
      return;
    }
    if (share.kind === 'empty') { setStatus('Nothing came with the share. Type the book name instead.', 'warn'); return; }
    setStatus('<span class="spinner"></span> Working out which book it is…');
    try {
      if (['openlibrary', 'archive', 'gutenberg'].includes(share.kind)) {
        const book = await finder.bookFromLink(share);
        if (run !== find.run) return;
        if (book) {
          els.findInput.value = book.title;
          showResults([book], book.title);
          return;
        }
      }
      let queries = share.queries;
      if (share.kind === 'youtube') {
        const info = share.videoTitle ? null : await finder.videoInfo(share.url);
        if (run !== find.run) return;
        if (info) {
          find.from.text = info.title + (info.channel ? ` · ${info.channel}` : '');
          els.findFrom.innerHTML = fromHtml();
          queries = queriesFromTitle(info.title);
        }
        if (!queries.length) {
          setStatus('I could not read the video\'s title. Type the book name from the video.', 'warn');
          setTimeout(() => els.findInput.focus(), 80);
          return;
        }
      }
      if (!queries.length) { setStatus('I could not tell the book from this link. Type the book name.', 'warn'); return; }
      const found = await finder.searchFirst(queries);
      if (run !== find.run) return;
      els.findInput.value = found.query.replace(/^isbn:/, '');
      showResults(found.books, found.query);
    } catch (err) {
      if (run !== find.run) return;
      lookupFailed(err);
    }
  }

  function lookupFailed(err) {
    const msg = err instanceof LookupError
      ? `${err.message} Check the internet and try again.`
      : (err && err.message) || 'Something went wrong.';
    setStatus(esc(msg), 'warn');
  }

  async function search(q) {
    const query = q.trim();
    if (!query) return;
    find.run += 1;
    const run = find.run;
    if (!find.from || find.from.kind === 'name') find.from = { kind: 'name', text: query, url: '' };
    // A link typed or pasted into the box works like a shared link.
    if (/^https?:\/\//i.test(query)) {
      find.from = null;
      const tmp = { id: 't' + Date.now().toString(36), kind: 'text', text: query, state: 'new', addedAt: Date.now() };
      if (!find.shareId) { setQueue([...queue(), tmp]); find.shareId = tmp.id; } else updateItem(find.shareId, { text: query, title: '', url: '' });
      startFromShare(find.shareId === tmp.id ? tmp : { ...tmp, id: find.shareId });
      return;
    }
    if (!navigator.onLine) { setStatus('No internet right now. Searching needs internet.', 'warn'); return; }
    els.findResults.innerHTML = '';
    setStatus('<span class="spinner"></span> Searching…');
    try {
      const found = await finder.searchFirst([query]);
      if (run !== find.run) return;
      showResults(found.books, query);
    } catch (err) {
      if (run !== find.run) return;
      lookupFailed(err);
    }
  }

  els.findForm.addEventListener('submit', (e) => {
    e.preventDefault();
    els.findInput.blur();
    search(els.findInput.value);
  });

  function showResults(books, query) {
    find.books = books;
    find.query = query;
    if (!books.length) {
      setStatus(`No book found for "${esc(query.replace(/^isbn:/, ''))}". Try other words, for example the title and the author's last name.`, 'warn');
      els.findResults.innerHTML = '';
      return;
    }
    setStatus('');
    const [first, ...others] = books;
    els.findResults.innerHTML = `
      <div class="guess-card">
        <div class="guess-label">Is this the book?</div>
        <div class="guess-main">
          ${coverHtml(first, 'L')}
          <div class="guess-text">
            <div class="guess-title">${esc(first.title)}</div>
            ${first.author ? `<div class="guess-author">${esc(first.author)}</div>` : ''}
            ${first.year ? `<div class="guess-year">First published ${esc(first.year)}</div>` : ''}
          </div>
        </div>
        <button class="btn wide" type="button" data-pick="0">Yes, this book</button>
      </div>
      ${others.length ? `<h2 class="section-title other-title">Or one of these</h2>
        ${others.map((b, i) => `
          <div class="row pick-row" data-pick="${i + 1}">
            ${coverHtml(b, 'S')}
            <div class="row-main">
              <div class="row-title">${esc(b.title)}</div>
              <div class="row-path">${esc([b.author, b.year].filter(Boolean).join(' · '))}</div>
            </div>
            <button class="btn small ghost" type="button" data-pick="${i + 1}">This one</button>
          </div>`).join('')}` : ''}
      <p class="hint small-hint">Not here? Change the words in the box above and tap Search.</p>`;
  }

  els.findResults.addEventListener('click', (e) => {
    const act = e.target.closest('[data-after]');
    if (act) { afterAction(act.dataset.after, act.dataset.id); return; }
    const p = e.target.closest('[data-pick]');
    if (!p || find.busy) return;
    const book = find.books[Number(p.dataset.pick)];
    if (book) confirmBook(book);
  });

  // Drive must be connected to save a book. Called straight from a tap,
  // so the Google window is allowed to open.
  function ensureConnected() {
    if (demo || source.isConnected()) return Promise.resolve();
    return source.connect();
  }

  async function confirmBook(book) {
    if (!navigator.onLine) { toast('No internet right now. Try again when you are online.'); return; }
    // Already in your Books folder?
    const have = getBooks().find((b) => sameBookName(b.name, book.title));
    if (have && !find.skipHave) {
      els.findResults.innerHTML = `
        ${resultCard(book, `You already have <b>${esc(have.name)}</b> in your Books folder${have.subpath || have.group ? ` (${esc([have.group, have.subpath].filter(Boolean).join(' › '))})` : ''}.`)}
        <button class="btn wide" type="button" data-after="usehave" data-id="${esc(have.id)}">${inList(have.id) ? 'Open it' : 'Add it to my reading list'}</button>
        <button class="btn ghost wide" type="button" data-after="lookanyway">It is a different book, look for a free copy</button>`;
      find.pending = book;
      return;
    }
    find.skipHave = false;
    try { await ensureConnected(); } catch (err) { toast(err.message || 'Could not connect to Google Drive.'); return; }
    find.busy = true;
    const run = find.run;
    els.findResults.innerHTML = resultCard(book, '<span class="spinner"></span> Looking for a free, legal copy…');
    try {
      const copy = await finder.findFreeCopy(book);
      if (run !== find.run) return;
      if (copy && copy.kind === 'pdf') await saveFreeCopy(book, copy, run);
      else addToWish(book, copy);
    } catch (err) {
      if (run !== find.run) return;
      els.findResults.innerHTML = `${resultCard(book, esc(err instanceof LookupError ? `${err.message} Check the internet and try again.` : (err.message || 'Something went wrong.')))}
        <button class="btn wide" type="button" data-after="retry">Try again</button>
        <button class="btn ghost wide" type="button" data-after="wishit">Put it on my Wish list</button>`;
      find.pending = book;
    } finally {
      find.busy = false;
    }
  }

  function resultCard(book, html) {
    return `
      <div class="guess-card">
        <div class="guess-main">
          ${coverHtml(book, 'M')}
          <div class="guess-text">
            <div class="guess-title">${esc(book.title)}</div>
            ${book.author ? `<div class="guess-author">${esc(book.author)}</div>` : ''}
          </div>
        </div>
        <div class="guess-msg">${html}</div>
      </div>`;
  }

  function mb(n) { return n ? `${Math.max(1, Math.round(n / 1048576))} MB` : ''; }

  async function saveFreeCopy(book, copy, run) {
    const box = () => els.findResults.querySelector('.guess-msg');
    const say = (html) => { const b = box(); if (b) b.innerHTML = html; };
    say(`Found a free copy at ${esc(copy.source)}${copy.size ? ` (${mb(copy.size)})` : ''}. Downloading… <div class="bar"><span style="width:0%"></span></div>`);
    let blob;
    try {
      blob = await finder.downloadPdf(copy.url, (f) => {
        const s = els.findResults.querySelector('.guess-msg .bar span');
        if (s) s.style.width = `${Math.round(f * 100)}%`;
      });
    } catch (err) {
      if (run !== find.run) return;
      // The library would not send the file to the app: keep it on the Wish list with the link.
      saveWish(book, { freePdfUrl: copy.pageUrl || copy.url });
      els.findResults.innerHTML = `${resultCard(book, `There is a free copy at ${esc(copy.source)}, but ${err.blocked ? 'the library did not let the app download it' : esc(err.message)}. I put it on your Wish list with the link.<br><br>You can open the link, download the PDF in Chrome, then share the PDF to My Books.`)}
        <a class="btn wide center" href="${esc(copy.pageUrl || copy.url)}" target="_blank" rel="noopener">Open the free copy</a>
        <button class="btn ghost wide" type="button" data-after="home">Back to my books</button>`;
      doneWithShare();
      return;
    }
    if (run !== find.run) return;
    say(`Saving to Books › ${esc(NEW_BOOKS_FOLDER_NAME)} in your Drive… <div class="bar"><span style="width:0%"></span></div>`);
    const saved = await source.uploadBook(blob, fileNameFor(book), (f) => {
      const s = els.findResults.querySelector('.guess-msg .bar span');
      if (s) s.style.width = `${Math.round(f * 100)}%`;
    });
    await addUploadedBook(saved, blob);
    const w = findWish(book);
    if (w) progress.removeWish(w.id);
    if (run !== find.run) return;
    els.findResults.innerHTML = `${resultCard(book, `Done. A free copy from ${esc(copy.source)} is now in Books › ${esc(NEW_BOOKS_FOLDER_NAME)} and on your reading list.`)}
      <button class="btn wide" type="button" data-after="open" data-id="${esc(saved.id)}">Start reading</button>
      <button class="btn ghost wide" type="button" data-after="home">Back to my books</button>`;
    doneWithShare();
  }

  function addToWish(book, copy) {
    const w = saveWish(book, copy && copy.kind === 'online' ? { gutenbergUrl: copy.url } : {});
    const online = copy && copy.kind === 'online';
    els.findResults.innerHTML = `${resultCard(book, online
      ? `It is free to read on ${esc(copy.source)}, but not as a PDF. I put it on your Wish list with the link.`
      : 'No free copy found (most recent books have none). I put it on your Wish list, with links to borrow or buy it.')}
      <button class="btn wide" type="button" data-after="wish">See my Wish list</button>
      <button class="btn ghost wide" type="button" data-after="home">Back to my books</button>`;
    doneWithShare();
    return w;
  }

  function wishIdFor(book) {
    const base = book.olKey || (book.ia && book.ia[0]) || book.gutenbergUrl || `${book.title}|${book.author}`;
    return 'w' + base.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60);
  }

  function findWish(book) {
    return progress.wishList().find((w) => w.id === wishIdFor(book) || (sameBookName(w.title, book.title) && (!w.author || !book.author || w.author.split(',')[0] === book.author.split(',')[0]))) || null;
  }

  function saveWish(book, extra = {}) {
    const old = findWish(book);
    const item = {
      id: old ? old.id : wishIdFor(book),
      title: book.title,
      author: book.author || '',
      year: book.year || null,
      cover: book.cover || null,
      olKey: book.olKey || null,
      ia: book.ia && book.ia.length ? book.ia.slice(0, 3) : undefined,
      gutenbergUrl: extra.gutenbergUrl || book.gutenbergUrl || (old && old.gutenbergUrl) || null,
      freePdfUrl: extra.freePdfUrl || (old && old.freePdfUrl) || null,
      from: (old && old.from) || find.from || null,
    };
    return progress.saveWish(item);
  }

  // The shared item is dealt with: it leaves the queue.
  function doneWithShare() {
    if (find.shareId) dropItem(find.shareId);
    find.shareId = null;
  }

  function afterAction(act, id) {
    if (act === 'home') { navBack(); return; }
    if (act === 'wish') { nav('#/wish'); return; }
    if (act === 'open') { openBook(id); return; }
    if (act === 'usehave') {
      if (!inList(id)) { addToList(id); toast('Added to your reading list.'); }
      doneWithShare();
      openBook(id);
      return;
    }
    if (act === 'lookanyway' && find.pending) { find.skipHave = true; confirmBook(find.pending); return; }
    if (act === 'retry' && find.pending) { confirmBook(find.pending); return; }
    if (act === 'wishit' && find.pending) { addToWish(find.pending, null); }
  }

  // ---------- shared PDF screen ----------

  function showShared() {
    const items = queue().filter((x) => x.kind === 'pdf' && x.state === 'new');
    if (!items.length) {
      els.sharedBody.innerHTML = '<p class="empty">No shared PDF is waiting.</p><button class="btn ghost wide" type="button" data-s="home">Back to my books</button>';
      return;
    }
    els.sharedBody.innerHTML = `
      <p class="hint">${items.length === 1 ? 'This PDF' : 'These PDFs'} will be saved in your Drive in Books › <b>${esc(NEW_BOOKS_FOLDER_NAME)}</b> and put on your reading list. You can change the name first.</p>
      ${items.map((x) => `
        <div class="shared-card" data-item="${esc(x.id)}">
          <div class="shared-icon" aria-hidden="true">PDF</div>
          <div class="shared-main">
            <label class="shared-label" for="sn-${esc(x.id)}">Book name</label>
            <input id="sn-${esc(x.id)}" class="shared-name" type="text" value="${esc(String(x.name).replace(/\.pdf$/i, ''))}">
            <div class="row-sub">${mb(x.size)}</div>
          </div>
          <button class="more" type="button" data-s="skip" data-id="${esc(x.id)}" aria-label="Do not add this PDF">✕</button>
        </div>`).join('')}
      <button class="btn wide" type="button" data-s="save">${items.length === 1 ? 'Save it and add to my list' : `Save all ${items.length} and add to my list`}</button>
      <button class="btn ghost wide" type="button" data-s="cancel">Not now</button>
      <div id="shared-msg" class="find-status"></div>`;
  }

  els.sharedBody.addEventListener('click', (e) => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    const s = b.dataset.s;
    if (s === 'home' || s === 'cancel') { navBack(); return; }
    if (s === 'skip') { dropItem(b.dataset.id); toast('Left out. Nothing was saved.'); showShared(); return; }
    if (s === 'save') {
      const items = queue().filter((x) => x.kind === 'pdf' && x.state === 'new');
      for (const x of items) {
        const input = document.getElementById(`sn-${x.id}`);
        const name = (input && input.value.trim()) || String(x.name).replace(/\.pdf$/i, '') || 'Shared book';
        updateItem(x.id, { name: `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim()}.pdf`, state: 'confirmed', error: null });
      }
      const go = () => {
        navBack();
        if (navigator.onLine && (demo || source.isConnected())) toast(items.length === 1 ? 'Saving it to your Drive…' : 'Saving them to your Drive…');
        else toast('Kept on this phone. It goes to your Drive when you are online and connected.', 5000);
        processQueue();
      };
      if (navigator.onLine && !demo && !source.isConnected()) {
        source.connect().then(go).catch((err) => { toast(err.message || 'Could not connect. It is kept and saved later.'); go(); });
      } else go();
    }
  });

  // Saves confirmed shared PDFs to Drive (when online and connected).
  let busy = false;
  async function processQueue() {
    if (busy || !navigator.onLine || !(demo || source.isConnected())) return;
    const todo = queue().filter((x) => x.kind === 'pdf' && x.state === 'confirmed');
    if (!todo.length) return;
    busy = true;
    try {
      for (const x of todo) {
        try {
          const blob = await sharedFile(x.id);
          if (!blob) { dropItem(x.id); toast(`"${x.name}" was no longer on this phone. Please share it again.`); continue; }
          const pdf = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
          const saved = await source.uploadBook(pdf, x.name);
          await addUploadedBook(saved, pdf);
          dropItem(x.id);
          toast(`"${saved.name}" is in Books › ${NEW_BOOKS_FOLDER_NAME} and on your reading list.`, 5000);
        } catch (err) {
          if (err instanceof AuthNeeded || !navigator.onLine) break;
          updateItem(x.id, { error: (err && err.message) || 'Could not save it.' });
        }
      }
    } finally {
      busy = false;
      opts.onChange && opts.onChange();
    }
  }

  // ---------- Wish list screen ----------

  function showWish() {
    const wl = progress.wishList();
    els.wishCount.textContent = wl.length ? `${wl.length} book${wl.length > 1 ? 's' : ''}` : '';
    if (!wl.length) {
      els.wishList.innerHTML = '<p class="empty">Your Wish list is empty.</p>';
      return;
    }
    els.wishList.innerHTML = wl.map((w) => {
      const links = [];
      if (w.freePdfUrl) links.push(`<a href="${esc(w.freePdfUrl)}" target="_blank" rel="noopener">Free copy (download it, then share it here)</a>`);
      if (w.gutenbergUrl) links.push(`<a href="${esc(w.gutenbergUrl)}" target="_blank" rel="noopener">Free to read on Project Gutenberg</a>`);
      const lib = libraryUrl(w);
      if (lib) links.push(`<a href="${esc(lib)}" target="_blank" rel="noopener">Borrow or see it on Open Library</a>`);
      links.push(`<a href="${esc(buyUrl(w))}" target="_blank" rel="noopener">Where to buy</a>`);
      const from = w.from && w.from.kind !== 'name'
        ? `<div class="row-sub">From ${w.from.kind === 'youtube' ? 'a YouTube video' : 'a link'}: ${esc(w.from.text || w.from.url || '')}</div>` : '';
      return `
        <div class="row wish-row">
          ${coverHtml(w, 'M')}
          <div class="row-main">
            <div class="row-title">${esc(w.title)}</div>
            <div class="row-path">${esc([w.author, w.year].filter(Boolean).join(' · '))}</div>
            ${from}
            <div class="wish-links">${links.join('')}</div>
          </div>
          <button class="more" type="button" data-wish="${esc(w.id)}" aria-label="Options for ${esc(w.title)}">⋯</button>
        </div>`;
    }).join('');
  }

  els.wishList.addEventListener('click', (e) => {
    const b = e.target.closest('[data-wish]');
    if (b) openWishSheet(b.dataset.wish);
  });
  els.wishFind.addEventListener('click', () => nav('#/find'));

  function openWishSheet(id) {
    const w = progress.getWish(id);
    if (!w) return;
    const acts = [['check', 'Look again for a free copy']];
    if (w.from && w.from.url) acts.push(['from', w.from.kind === 'youtube' ? 'Open the video it came from' : 'Open the link it came from']);
    acts.push(['remove', 'Remove from Wish list']);
    els.sheetTitle.textContent = w.title;
    els.sheetActions.innerHTML = acts.map(([a, l]) => `<button class="btn ghost wide" type="button" data-wact="${a}" data-id="${esc(id)}">${esc(l)}</button>`).join('');
    els.sheet.hidden = false;
  }

  els.sheetActions.addEventListener('click', (e) => {
    const b = e.target.closest('[data-wact]');
    if (!b) return;
    const w = progress.getWish(b.dataset.id);
    els.sheet.hidden = true;
    if (!w) return;
    if (b.dataset.wact === 'remove') {
      progress.removeWish(w.id);
      toast('Removed from your Wish list.');
      showWish();
    } else if (b.dataset.wact === 'from') {
      window.open(w.from.url, '_blank', 'noopener');
    } else if (b.dataset.wact === 'check') {
      if (!navigator.onLine) { toast('No internet right now. Try again when you are online.'); return; }
      // Connect first, straight from the tap, so the Google window may open.
      ensureConnected().then(() => checkWishAgain(w)).catch((err) => toast(err.message || 'Could not connect to Google Drive.'));
    }
  });

  function checkWishAgain(w) {
    {
      nav('#/find');
      find.from = w.from || null;
      els.findFrom.innerHTML = fromHtml();
      els.findInput.value = w.title;
      find.books = [{ ...w, access: w.ia && w.ia.length ? 'public' : 'no_ebook' }];
      // Look the book up again, so the newest library details are used.
      (async () => {
        try {
          const found = await finder.searchFirst([`${w.title} ${String(w.author || '').split(',')[0]}`.trim()]);
          const match = found.books.find((x) => (w.olKey && x.olKey === w.olKey) || sameBookName(x.title, w.title));
          confirmBook(match || find.books[0]);
        } catch (err) {
          lookupFailed(err);
        }
      })();
    }
  }

  // ---------- screens ----------

  function hide() {
    els.find.hidden = true;
    els.shared.hidden = true;
    els.wish.hidden = true;
  }

  // route: 'find' (with an optional shared item id), 'shared' or 'wish'
  function show(route, arg) {
    hide();
    if (route === 'find') { els.find.hidden = false; showFind(arg); }
    else if (route === 'shared') { els.shared.hidden = false; showShared(); }
    else if (route === 'wish') { els.wish.hidden = false; showWish(); }
    window.scrollTo(0, 0);
  }

  function rerender() {
    if (!els.wish.hidden) showWish();
  }

  els.findBack.addEventListener('click', navBack);
  els.sharedBack.addEventListener('click', navBack);
  els.wishBack.addEventListener('click', navBack);

  return { receiveShare, renderHome, processQueue, show, hide, rerender, isOpen: () => !els.find.hidden || !els.shared.hidden || !els.wish.hidden };
}
