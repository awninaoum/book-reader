// Version 5: adding books from outside your Drive.
// - Find a book: by name, a link, or a YouTube video (also from the phone's Share menu).
//   The app shows the book it thinks you mean; you confirm it.
// - Free copy: a free legal PDF (Internet Archive) is saved to Books > New books
//   and put on your reading list.
// - No free copy: the book goes on the Wish list, with links to borrow or buy it.
// - A PDF shared to the app (from WhatsApp, for example) is saved to Books > New books.
// Shares wait on this device until there is internet.
// Version 6: for a YouTube video, Google's Gemini (with your own free key, kept on
// this phone) lists the books the video names, and you tick the ones you want.
// Without a key, or if Gemini fails, you can ask Claude or type the names.

import { readShare, queriesFromTitle, coverUrl, libraryUrl, buyUrl, fileNameFor, sameBookName, LookupError, matchScore, goodMatches, isListTitle, parseBookLines, isSummaryTitle, suggestionFrom } from './finder.js';
import { NEW_BOOKS_FOLDER_NAME } from './config.js';
import { AuthNeeded } from './drive.js';

const SHARES_CACHE = 'book-shares';

export function setupAdding(opts) {
  const { progress, source, finder, gemini, demo, toast, esc, nav, navBack, keyPrefix, getBooks, addUploadedBook, openBook, addToList, inList } = opts;
  const QUEUE_KEY = `${keyPrefix}.shares`;
  const $ = (id) => document.getElementById(id);
  const els = {
    find: $('find-screen'), findBack: $('find-back'), findFrom: $('find-from'), findForm: $('find-form'),
    findInput: $('find-input'), findSamples: $('find-samples'), findStatus: $('find-status'), findResults: $('find-results'),
    shared: $('shared-screen'), sharedBack: $('shared-back'), sharedBody: $('shared-body'),
    wish: $('wish-screen'), wishBack: $('wish-back'), wishCount: $('wish-count'), wishList: $('wish-list'), wishFind: $('wish-find'),
    shareBanner: $('share-banner'), wishHome: $('wish-home'),
    geminiLine: $('gemini-line'), geminiScreen: $('gemini-screen'), geminiBack: $('gemini-back'), geminiBody: $('gemini-body'),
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
    renderJobBanner();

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
    find.list = null;
    find.showingJob = false;
    find.videoTitle = '';
    find.geminiError = '';
    els.findResults.innerHTML = '';
    setStatus('');
    els.findInput.value = '';
    renderGeminiLine();
    updateClear();
    if (arg === 'job') {
      els.findFrom.innerHTML = '';
      find.showingJob = true;
      drawJob();
      renderSamples();
      return;
    }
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
        <button class="btn small ghost" type="button" data-sample="yt7">A video about 7 books</button>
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
      yt7: { title: 'The Only 7 Books You Need to Educate Yourself Like the Top 1%', text: 'https://youtu.be/Q0pAWZiV2GU' },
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
    find.showingJob = false;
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
      if (share.kind === 'list') { showList(share.items); return; }
      let queries = share.queries;
      if (share.kind === 'youtube') {
        let videoTitle = share.videoTitle || '';
        if (!videoTitle) {
          const info = await finder.videoInfo(share.url);
          if (run !== find.run) return;
          if (info) {
            videoTitle = info.title;
            find.from.text = info.title + (info.channel ? ` · ${info.channel}` : '');
            els.findFrom.innerHTML = fromHtml();
            queries = queriesFromTitle(info.title);
          }
        }
        find.videoTitle = videoTitle;
        if (gemini.hasKey()) {
          if (await askGemini(share.url, run)) return;
          if (run !== find.run) return;
        }
        if (isListTitle(videoTitle)) {
          showSeveral(find.geminiError || 'This video is about several books, and its title does not say which.');
          return;
        }
        if (!queries.length) {
          showSeveral(find.geminiError || 'I could not read the video\'s title.');
          return;
        }
        setStatus('<span class="spinner"></span> Looking up the video\'s title…');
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
    find.showingJob = false;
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

  // The small ✕ in the search box clears it.
  const clearBtn = document.getElementById('find-clear');
  function updateClear() { /* the ✕ shows by itself when there is text (see styles.css) */ }
  if (clearBtn) clearBtn.addEventListener('click', () => { els.findInput.value = ''; els.findInput.focus(); });

  els.findForm.addEventListener('submit', (e) => {
    e.preventDefault();
    els.findInput.blur();
    search(els.findInput.value);
  });

  function showResults(allBooks, query) {
    // Only books that really match what was searched (no wild guesses).
    const books = goodMatches(query, allBooks);
    find.books = books;
    find.query = query;
    if (!books.length && find.from && find.from.kind === 'youtube') {
      showSeveral(`${find.geminiError ? `${find.geminiError} ` : ''}I could not find a book that matches the video's title.`);
      return;
    }
    if (!books.length && allBooks.length) {
      setStatus(`No book matches "${esc(query.replace(/^isbn:/, ''))}" well. Try other words, for example the title and the author's last name.`, 'warn');
      els.findResults.innerHTML = '';
      offerSpelling(query);
      return;
    }
    if (!books.length) {
      setStatus(`No book found for "${esc(query.replace(/^isbn:/, ''))}". Try other words, for example the title and the author's last name.`, 'warn');
      els.findResults.innerHTML = '';
      offerSpelling(query);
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
        <button class="btn ghost wide" type="button" data-after="notthis">Not this book</button>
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
    if (act) { afterAction(act.dataset.after, act.dataset.id, act); return; }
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
    try { await ensureConnected(); } catch (err) { toast(err.message || 'Could not connect to Google Drive.'); return; }
    find.busy = true;
    const run = find.run;
    find.maybe = [];
    find.pending = book;
    try {
      // Your own Drive first: maybe you have the book already.
      if (!find.skipHave) {
        els.findResults.innerHTML = resultCard(book, '<span class="spinner"></span> Checking your Google Drive for this book…');
        const mine = await checkMyDrive(book);
        if (run !== find.run) return;
        if (mine.sure) { showHave(book, mine.sure); return; }
        find.maybe = mine.maybe;
      }
      find.skipHave = false;
      els.findResults.innerHTML = resultCard(book, '<span class="spinner"></span> Looking for a free, legal copy…');
      const copy = await finder.findFreeCopy(book);
      if (run !== find.run) return;
      if (copy && copy.kind === 'pdf') await saveFreeCopy(book, copy, run);
      else { addToWish(book, copy); showMaybe(book); }
    } catch (err) {
      if (run !== find.run) return;
      els.findResults.innerHTML = `${resultCard(book, esc(err instanceof LookupError ? `${err.message} Check the internet and try again.` : (err.message || 'Something went wrong.')))}
        <button class="btn wide" type="button" data-after="retry">Try again</button>
        <button class="btn ghost wide" type="button" data-after="wishit">Put it on my Wish list</button>`;
    } finally {
      find.busy = false;
    }
  }

  // ---------- your own Drive first (version 7) ----------

  const NOT_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'book', 'books', 'pdf', 'edition', 'ebook']);
  function words(text) {
    return String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/['’]s\b/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !NOT_WORDS.has(w));
  }

  // Is this file name the book itself (not a summary of it)?
  function fileIsBook(fileName, book) {
    if (isSummaryTitle(fileName) && !isSummaryTitle(book.title)) return false;
    if (sameBookName(fileName, book.title)) return true;
    const tw = words(String(book.title).split(/[:(]/)[0]);
    const fw = new Set(words(fileName));
    if (!tw.length || !tw.every((w) => fw.has(w))) return false;
    return tw.length >= 2 || fw.size <= tw.length + 4;
  }

  // sure: a file whose name is the book. maybe: files that only mention the
  // book's title and author in their text (up to two).
  async function checkMyDrive(book) {
    const res = { sure: null, maybe: [] };
    const books = getBooks();
    const named = books.find((b) => fileIsBook(b.name, book));
    if (named) { res.sure = { inBooks: true, book: named, name: named.name }; return res; }
    if (!source.searchMine || !navigator.onLine) return res;
    let found = [];
    try { found = await source.searchMine(book.title, book.author); } catch (err) { if (err instanceof AuthNeeded) throw err; return res; }
    for (const f of found) {
      const name = String(f.name || '').replace(/\.pdf$/i, '');
      const inBooks = books.find((b) => b.id === f.id) || null;
      const hit = { inBooks: !!inBooks, book: inBooks, file: f, name };
      if (!res.sure && fileIsBook(name, book)) res.sure = hit;
      else if (res.maybe.length < 2 && !(isSummaryTitle(name) && !isSummaryTitle(book.title))) res.maybe.push(hit);
    }
    return res;
  }

  function hitKey(hit) { return hit.inBooks ? hit.book.id : hit.file.id; }
  function rememberHit(hit, book) {
    find.hits = find.hits || {};
    find.hits[hitKey(hit)] = { hit, book };
    return hitKey(hit);
  }
  function placeOf(b) { return [b.group, b.subpath].filter(Boolean).join(' › '); }

  function showHave(book, hit) {
    const key = rememberHit(hit, book);
    if (hit.inBooks) {
      els.findResults.innerHTML = `
        ${resultCard(book, `You already have <b>${esc(hit.name)}</b> in your Books folder${placeOf(hit.book) ? ` (${esc(placeOf(hit.book))})` : ''}.`)}
        <button class="btn wide" type="button" data-after="usehave" data-id="${esc(hit.book.id)}">${inList(hit.book.id) ? 'Open it' : 'Add it to my reading list'}</button>
        <button class="btn ghost wide" type="button" data-after="lookanyway">It is a different book, look for a free copy</button>`;
      return;
    }
    els.findResults.innerHTML = `
      ${resultCard(book, `You already have <b>${esc(hit.name)}</b> in your Google Drive, outside the Books folder.`)}
      <div class="mine-act">
        <button class="btn wide" type="button" data-after="copymine" data-id="${esc(key)}">Copy it to Books › ${esc(NEW_BOOKS_FOLDER_NAME)} and add to my list</button>
      </div>
      <a class="btn ghost wide" href="${esc(hit.file.link)}" target="_blank" rel="noopener">See it in Drive</a>
      <button class="btn ghost wide" type="button" data-after="lookanyway">It is a different book, look for a free copy</button>`;
  }

  // Under a Wish list result: files that may be this book.
  function maybeHtml(book, maybe) {
    if (!maybe || !maybe.length) return '';
    return maybe.map((hit) => {
      const key = rememberHit(hit, book);
      return `
        <div class="maybe mine-act">
          <div>This may be in your Drive: <b>${esc(hit.name)}</b>${hit.inBooks ? ' (in your Books folder)' : ''}. It mentions the title and the author inside.</div>
          <button class="btn small ghost" type="button" data-after="usemaybe" data-id="${esc(key)}">Use this file</button>
          ${hit.inBooks ? '' : `<a class="link-btn" href="${esc(hit.file.link)}" target="_blank" rel="noopener">See it</a>`}
        </div>`;
    }).join('');
  }
  function showMaybe(book) {
    const html = maybeHtml(book, find.maybe);
    if (html) els.findResults.insertAdjacentHTML('beforeend', html);
  }

  // Use a file you already have: add it (or a copy of it) to the reading list.
  // Returns what happened, as a line to show.
  async function useHit(hit, book, fromWish) {
    let html;
    if (hit.inBooks) {
      if (!inList(hit.book.id)) addToList(hit.book.id);
      html = `<b>${esc(hit.name)}</b> is on your reading list.`;
    } else {
      await ensureConnected();
      const b = await source.copyToNewBooks(hit.file.id, `${hit.name}.pdf`);
      await addUploadedBook(b, null);
      html = `A copy of <b>${esc(hit.name)}</b> is now in Books › ${esc(NEW_BOOKS_FOLDER_NAME)} and on your reading list. Your original file stays where it was.`;
    }
    if (fromWish) { const w = findWish(book); if (w) progress.removeWish(w.id); }
    return html;
  }

  async function useMine(key, el, fromWish) {
    const rec = find.hits && find.hits[key];
    if (!rec) return;
    const box = el && el.closest('.mine-act');
    const say = (html) => { if (box) box.innerHTML = `<div class="mine-done">${html}</div>`; };
    if (el) el.disabled = true;
    if (!rec.hit.inBooks) say(`<span class="spinner"></span> Copying it to Books › ${esc(NEW_BOOKS_FOLDER_NAME)}…`);
    try {
      say(await useHit(rec.hit, rec.book, fromWish));
      toast('Added to your reading list.');
    } catch (err) {
      say(esc(err instanceof AuthNeeded ? 'Google Drive needs you to connect again. Then tap the button again.' : (err.message || 'Could not do that.')));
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

  function afterAction(act, id, el) {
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
    if (act === 'wishit' && find.pending) { addToWish(find.pending, null); return; }
    if (act === 'setupgemini') { nav('#/gemini'); return; }
    if (act === 'retrygemini' && find.share) { const run = ++find.run; find.geminiError = ''; askGemini(find.share.url, run).then((ok) => { if (!ok && run === find.run) showSeveral(find.geminiError); }); return; }
    if (act === 'askclaude') { askClaude(); return; }
    if (act === 'typedlist') { lookUpTyped(); return; }
    if (act === 'addticked') { addTicked(); return; }
    if (act === 'tickall' && find.list) { const all = find.list.every((x) => x.checked); find.list.forEach((x) => { x.checked = !all; }); renderList(); return; }
    if (act === 'copymine') { useMine(id, el, false).then(() => doneWithShare()); return; }
    if (act === 'usemaybe') { useMine(id, el, true); return; }
    if (act === 'jobact') { doJobAct(id, el); return; }
    if (act === 'jobgo') { carryOn(); return; }
    if (act === 'jobclear') { job = null; saveJob(); navBack(); return; }
    if (act === 'notthis') { notThisBook(); return; }
    if (act === 'didyoumean' && id) { els.findInput.value = id; find.from = null; search(id); }
  }

  // "Did you mean …?" for a spelling slip in what you typed (version 8):
  // Gemini fixes the spelling if you set up your key, else Google Books.
  async function offerSpelling(query) {
    if (!find.from || find.from.kind !== 'name' || /^isbn:/i.test(query) || /https?:\/\//i.test(query) || !navigator.onLine) return;
    const run = find.run;
    els.findResults.innerHTML = '<div class="didyoumean"><span class="spinner"></span> Checking the spelling…</div>';
    let tip = null;
    if (gemini.hasKey() && gemini.spellFix) {
      try { tip = suggestionFrom(query, await gemini.spellFix(query)); } catch (_) { tip = null; }
    }
    if (!tip) {
      try { tip = await finder.suggestSpelling(query); } catch (_) { tip = null; }
    }
    if (run !== find.run) return;
    els.findResults.innerHTML = tip
      ? `<div class="didyoumean">Did you mean <button class="link-btn" type="button" data-after="didyoumean" data-id="${esc(tip.search)}">${esc(tip.label)}</button>?</div>`
      : '';
  }

  // "Not this book": clears the search and the guesses, and forgets the share.
  function notThisBook() {
    find.run += 1;
    find.books = [];
    find.pending = null;
    find.from = null;
    find.share = null;
    find.showingJob = false;
    doneWithShare();
    els.findFrom.innerHTML = '';
    els.findResults.innerHTML = '';
    els.findInput.value = '';
    setStatus('Cleared. Type the book name, author or a link, then tap Search.');
    updateClear();
    setTimeout(() => els.findInput.focus(), 50);
  }

  // ---------- videos about several books (version 6) ----------

  // Gemini watches the video and lists its books. Returns true if it answered.
  async function askGemini(url, run) {
    setStatus('<span class="spinner"></span> Gemini is watching the video to find the books it names. This can take up to a minute…');
    els.findResults.innerHTML = '';
    try {
      const items = await gemini.booksInVideo(url);
      if (run !== find.run) return true;
      if (items.length >= 2) { showList(items); return true; }
      if (items.length === 1) {
        const it = items[0];
        setStatus('<span class="spinner"></span> Gemini says the video is about one book. Looking it up…');
        const found = await finder.searchFirst(searchesFor(it));
        if (run !== find.run) return true;
        els.findInput.value = it.title;
        const books = goodMatches(`${it.title} ${it.author}`, found.books);
        if (books.length) { showResults(books, `${it.title} ${it.author}`); return true; }
        showList(items);
        return true;
      }
      find.geminiError = 'Gemini found no book named in this video.';
      return false;
    } catch (err) {
      if (run !== find.run) return true;
      find.geminiError = err instanceof LookupError ? `${err.message} Check the internet and try again.` : (err && err.message) || 'Gemini did not answer.';
      return false;
    }
  }

  function searchesFor(it) {
    const last = String(it.author || '').split(/[,&]| and /)[0].trim().split(/\s+/).pop() || '';
    return [...new Set([last ? `${it.title} ${last}` : it.title, it.title])];
  }

  // The app can't tell which books: offer Gemini, Claude, or typing the names.
  function showSeveral(reason) {
    const video = find.share && find.share.kind === 'youtube' ? find.share.url : '';
    setStatus(esc(reason || ''), 'warn');
    els.findResults.innerHTML = `
      <div class="several">
        ${video && !gemini.hasKey() ? '<button class="btn wide" type="button" data-after="setupgemini">Let Gemini read the video (free, set up once)</button>' : ''}
        ${video && gemini.hasKey() ? '<button class="btn wide" type="button" data-after="retrygemini">Ask Gemini again</button>' : ''}
        ${video ? '<button class="btn ghost wide" type="button" data-after="askclaude">Ask Claude which books it names</button>' : ''}
        <label class="several-label" for="several-input">${video ? 'Or type' : 'Type'} the book names, one per line</label>
        <textarea id="several-input" class="several-input" rows="4" placeholder="Fooled by Randomness - Nassim Taleb&#10;Think Again - Adam Grant"></textarea>
        <button class="btn ghost wide" type="button" data-after="typedlist">Look them up</button>
      </div>`;
  }

  function claudePrompt(url) {
    return `List the books named or recommended in this YouTube video, one per line, as "Title - Author". Write nothing else.\n${url}`;
  }

  async function askClaude() {
    const url = find.share && find.share.url;
    if (!url) return;
    const p = claudePrompt(url);
    let copied = false;
    try { await navigator.clipboard.writeText(p); copied = true; } catch (_) { /* not allowed */ }
    window.open(`https://claude.ai/new?q=${encodeURIComponent(p)}`, '_blank', 'noopener');
    setStatus(`${copied ? 'I copied a question for Claude and opened Claude. If the question is not there, paste it.' : 'I opened Claude with a question about this video.'} When Claude answers, share its answer to My Books (Share › My Books), and you can tick the books you want.`);
  }

  function lookUpTyped() {
    const box = document.getElementById('several-input');
    const items = parseBookLines(box ? box.value : '');
    if (!items.length) { toast('Type at least one book name.'); return; }
    if (items.length === 1) {
      els.findInput.value = items[0].title;
      find.from = find.from || { kind: 'name', text: items[0].title, url: '' };
      search(`${items[0].title} ${items[0].author}`.trim());
      return;
    }
    showList(items);
  }

  // A list of books (from Gemini, Claude or typed): look each one up, then tick.
  async function showList(items) {
    const run = find.run;
    find.showingJob = false;
    find.list = items.map((src) => ({ src, book: null, state: 'looking', checked: false }));
    setStatus(`${items.length} books named. Tick the ones you want.`);
    renderList();
    for (const it of find.list) {
      try {
        const found = await finder.searchFirst(searchesFor(it.src));
        if (run !== find.run) return;
        const q = `${it.src.title} ${it.src.author || ''}`;
        const best = found.books.map((b) => [b, matchScore(q, b) + (sameBookName(b.title, it.src.title) ? 1 : 0)])
          .filter(([b, sc]) => sc >= 0.6 && matchScore(it.src.title, b) >= 0.5 && (!isSummaryTitle(b.title) || isSummaryTitle(it.src.title)))
          .sort((a, b) => b[1] - a[1])[0];
        it.book = best ? best[0] : null;
        it.state = best ? 'found' : 'missing';
      } catch (err) {
        if (run !== find.run) return;
        it.state = 'error';
      }
      renderList();
    }
  }

  function listBook(it) {
    return it.book || { title: it.src.title, author: it.src.author || '', olKey: null, ia: [], cover: null, year: null };
  }

  function renderList() {
    if (!find.list) return;
    const ticked = find.list.filter((x) => x.checked).length;
    els.findResults.innerHTML = `
      <p class="hint">For each ticked book I check your Google Drive first. Then a free copy is saved if there is one, or the book goes on your Wish list.</p>
      <div class="tick-tools"><button class="link-btn" type="button" data-after="tickall">${find.list.every((x) => x.checked) ? 'Clear all' : 'Select all'}</button></div>
      ${find.list.map((it, i) => {
        const b = listBook(it);
        const sub = it.state === 'looking' ? '<span class="spinner"></span> Looking it up…'
          : it.state === 'found' ? esc([b.author, b.year].filter(Boolean).join(' · '))
          : it.state === 'missing' ? `${esc(it.src.author || '')}${it.src.author ? ' · ' : ''}not found in the library`
          : `${esc(it.src.author || '')}${it.src.author ? ' · ' : ''}could not look it up`;
        return `
        <label class="row tick-row">
          <input type="checkbox" data-tick="${i}"${it.checked ? ' checked' : ''}>
          ${coverHtml(b, 'S')}
          <span class="row-main"><span class="row-title">${esc(b.title)}</span><span class="row-path">${sub}</span></span>
        </label>`;
      }).join('')}
      <button class="btn wide" type="button" data-after="addticked"${ticked ? '' : ' disabled'}>${ticked ? `Add the ${ticked === 1 ? 'ticked book' : `${ticked} ticked books`}` : 'Tick the books you want'}</button>`;
  }

  els.findResults.addEventListener('change', (e) => {
    const c = e.target.closest('[data-tick]');
    if (!c || !find.list) return;
    find.list[Number(c.dataset.tick)].checked = c.checked;
    const all = els.findResults.querySelector('[data-after="tickall"]');
    if (all) all.textContent = find.list.every((x) => x.checked) ? 'Clear all' : 'Select all';
    const btn = els.findResults.querySelector('[data-after="addticked"]');
    const n = find.list.filter((x) => x.checked).length;
    if (btn) { btn.disabled = !n; btn.textContent = n ? `Add the ${n === 1 ? 'ticked book' : `${n} ticked books`}` : 'Tick the books you want'; }
  });

  async function addTicked() {
    if (!find.list) return;
    const books = find.list.filter((x) => x.checked).map(listBook);
    if (!books.length) return;
    if (!navigator.onLine) { toast('No internet right now. Try again when you are online.'); return; }
    try { await ensureConnected(); } catch (err) { toast(err.message || 'Could not connect to Google Drive.'); return; }
    startJob(books);
  }

  // ---------- adding ticked books, also in the background (version 7) ----------
  // The list of books being added is kept on this phone, book by book. It goes
  // on while you use other screens of the app, and carries on by itself when
  // you open the app again (phones pause web apps in the background).

  const JOB_KEY = `${keyPrefix}.addJob`;
  let job = readJob();
  let jobRunning = false;

  function readJob() {
    try { return JSON.parse(localStorage.getItem(JOB_KEY) || 'null'); } catch (_) { return null; }
  }
  function saveJob() {
    if (job) localStorage.setItem(JOB_KEY, JSON.stringify(job)); else localStorage.removeItem(JOB_KEY);
    renderJobBanner();
    if (find.showingJob && !els.find.hidden) drawJob();
  }
  function jobCounts() {
    const rows = (job && job.rows) || [];
    const done = rows.filter((r) => r.done);
    return {
      total: rows.length,
      done: done.length,
      saved: done.filter((r) => r.kind === 'saved').length,
      wished: done.filter((r) => r.kind === 'wished').length,
      have: done.filter((r) => r.kind === 'have').length,
      finished: rows.length > 0 && done.length === rows.length,
    };
  }
  function jobSummary(c) {
    const parts = [];
    if (c.saved) parts.push(`${c.saved} saved to your reading list`);
    if (c.have) parts.push(`${c.have} already in your Drive`);
    if (c.wished) parts.push(`${c.wished} on your Wish list`);
    return parts.join(', ');
  }

  function startJob(books) {
    const rows = books.map((b) => ({ b, msg: 'Waiting…', done: false, kind: '', acts: [] }));
    const c = jobCounts();
    if (job && !c.finished) job.rows.push(...rows); else job = { rows, startedAt: Date.now() };
    job.paused = null;
    saveJob();
    doneWithShare();
    find.showingJob = true;
    drawJob();
    runJob();
  }

  async function runJob() {
    if (jobRunning || !job || jobCounts().finished) return;
    if (!navigator.onLine) { job.paused = 'offline'; saveJob(); return; }
    if (!demo && !source.isConnected()) { job.paused = 'connect'; saveJob(); return; }
    jobRunning = true;
    job.paused = null;
    saveJob();
    try {
      let r;
      while (job && (r = job.rows.find((x) => !x.done))) {
        if (!navigator.onLine) throw new LookupError('No internet right now.');
        r.msg = '<span class="spinner"></span> Checking your Google Drive…';
        saveJob();
        await addOne(r);
        r.done = true;
        saveJob();
      }
    } catch (err) {
      if (job) {
        const r = job.rows.find((x) => !x.done);
        if (r) r.msg = 'Waiting…';
        job.paused = err instanceof AuthNeeded ? 'connect' : (!navigator.onLine || err instanceof LookupError) ? 'offline' : 'error';
        job.error = err && err.message ? String(err.message).slice(0, 160) : '';
        saveJob();
      }
    } finally {
      jobRunning = false;
    }
  }

  // One book: your Drive first, then a free legal copy, else the Wish list.
  async function addOne(r) {
    const book = r.b;
    const mine = await checkMyDrive(book);
    if (mine.sure && mine.sure.inBooks) {
      const have = mine.sure.book;
      if (!inList(have.id)) addToList(have.id);
      r.kind = 'have';
      r.msg = `You already have it in your Books folder (<b>${esc(mine.sure.name)}</b>). It is on your reading list.`;
      return;
    }
    if (mine.sure) {
      r.kind = 'have';
      r.msg = `You already have it in your Google Drive (<b>${esc(mine.sure.name)}</b>), outside the Books folder.`;
      r.acts = [{ key: hitKey(mine.sure), type: 'copy', hit: mine.sure, book }];
      return;
    }
    r.msg = '<span class="spinner"></span> Looking for a free, legal copy…';
    saveJob();
    let copy = null;
    try { copy = await finder.findFreeCopy(book); } catch (err) { if (err instanceof LookupError || !navigator.onLine) throw err; copy = null; }
    if (copy && copy.kind === 'pdf') {
      try {
        r.msg = 'Free copy found. Downloading…';
        saveJob();
        const blob = await finder.downloadPdf(copy.url);
        r.msg = `Saving to Books › ${esc(NEW_BOOKS_FOLDER_NAME)}…`;
        saveJob();
        const sb = await source.uploadBook(blob, fileNameFor(book), null);
        await addUploadedBook(sb, blob);
        const w = findWish(book);
        if (w) progress.removeWish(w.id);
        r.kind = 'saved';
        r.msg = `Free copy saved to Books › ${esc(NEW_BOOKS_FOLDER_NAME)} and put on your reading list.`;
        return;
      } catch (err) {
        if (err instanceof AuthNeeded || !navigator.onLine) throw err;
        saveWish(book, { freePdfUrl: copy.pageUrl || copy.url });
        r.kind = 'wished';
        r.msg = 'There is a free copy, but the app could not download it. It is on your Wish list with the link.';
        return;
      }
    }
    saveWish(book, copy && copy.kind === 'online' ? { gutenbergUrl: copy.url } : {});
    r.kind = 'wished';
    r.msg = copy && copy.kind === 'online' ? 'Free to read online, not as a PDF. On your Wish list with the link.'
      : !book.olKey ? 'Not found in the library, so I could not look for a free copy. It is on your Wish list.'
      : 'No free copy. On your Wish list, with links to borrow or buy it.';
    r.acts = mine.maybe.map((hit) => ({ key: hitKey(hit), type: 'maybe', hit, book }));
  }

  function actHtml(a) {
    if (a.doneHtml) return `<div class="mine-done">${a.doneHtml}</div>`;
    if (a.type === 'copy') {
      return `<div class="mine-act">
        <button class="btn small" type="button" data-after="jobact" data-id="${esc(a.key)}">Copy it to Books › ${esc(NEW_BOOKS_FOLDER_NAME)}</button>
        <a class="link-btn" href="${esc(a.hit.file.link)}" target="_blank" rel="noopener">See it in Drive</a></div>`;
    }
    return `<div class="maybe mine-act">
      <div>This may be in your Drive: <b>${esc(a.hit.name)}</b>${a.hit.inBooks ? ' (in your Books folder)' : ''}. It mentions the title and the author inside.</div>
      <button class="btn small ghost" type="button" data-after="jobact" data-id="${esc(a.key)}">Use this file</button>
      ${a.hit.inBooks ? '' : `<a class="link-btn" href="${esc(a.hit.file.link)}" target="_blank" rel="noopener">See it</a>`}</div>`;
  }

  function drawJob() {
    if (!job) { els.findResults.innerHTML = ''; return; }
    const c = jobCounts();
    const pausedMsg = {
      offline: 'Paused: no internet. It carries on when you are online.',
      connect: 'Paused: Google Drive needs you to connect again.',
      error: `Paused because something went wrong${job.error ? `: ${esc(job.error)}` : ''}.`,
    }[job.paused];
    if (c.finished) setStatus(`Done. ${esc(jobSummary(c))}.`);
    else if (pausedMsg) setStatus(`${pausedMsg} ${c.done} of ${c.total} done.`, 'warn');
    else setStatus(`<span class="spinner"></span> Adding ${Math.min(c.done + 1, c.total)} of ${c.total}. You can use other screens of the app meanwhile.`);
    els.findResults.innerHTML = `
      ${job.paused && !c.finished ? '<button class="btn wide" type="button" data-after="jobgo">Carry on</button>' : ''}
      ${job.rows.map((r) => `
        <div class="row add-row">
          ${coverHtml(r.b, 'S')}
          <div class="row-main"><div class="row-title">${esc(r.b.title)}</div><div class="row-path">${r.msg}</div>
          ${(r.acts || []).map(actHtml).join('')}</div>
        </div>`).join('')}
      ${c.finished ? `
        <button class="btn wide" type="button" data-after="home">Back to my books</button>
        ${progress.wishList().length ? '<button class="btn ghost wide" type="button" data-after="wish">See my Wish list</button>' : ''}
        <button class="btn ghost wide" type="button" data-after="jobclear">Clear this list</button>` : ''}`;
  }

  function renderJobBanner() {
    const box = document.getElementById('job-banner');
    if (!box) return;
    if (!job || !job.rows || !job.rows.length) { box.innerHTML = ''; return; }
    const c = jobCounts();
    let text;
    if (c.finished) text = `Added ${c.total} ${c.total === 1 ? 'book' : 'books'}: ${esc(jobSummary(c))}.`;
    else if (job.paused === 'connect') text = `Adding books is paused at ${c.done} of ${c.total}: connect to Google Drive to carry on.`;
    else if (job.paused) text = `Adding books is paused at ${c.done} of ${c.total}${job.paused === 'offline' ? ' until you are online' : ''}.`;
    else text = `<span class="spinner"></span> Adding ${Math.min(c.done + 1, c.total)} of ${c.total} books…`;
    box.innerHTML = `<div class="banner action job-line"><span>${text}</span>
      ${job.paused && !c.finished ? '<button class="btn small" type="button" data-job="go">Carry on</button>' : ''}
      <button class="btn small ghost" type="button" data-job="see">See</button>
      ${c.finished ? '<button class="btn small ghost" type="button" data-job="clear" aria-label="Hide this line">✕</button>' : ''}</div>`;
  }

  function carryOn() {
    if (!job) return;
    ensureConnected().then(() => { job.paused = null; saveJob(); runJob(); })
      .catch((err) => toast(err.message || 'Could not connect to Google Drive.'));
  }

  const jobBox = document.getElementById('job-banner');
  if (jobBox) {
    jobBox.addEventListener('click', (e) => {
      const b = e.target.closest('[data-job]');
      if (!b) return;
      if (b.dataset.job === 'go') carryOn();
      else if (b.dataset.job === 'see') nav('#/find/job');
      else if (b.dataset.job === 'clear') { job = null; saveJob(); }
    });
  }
  window.addEventListener('online', () => { if (job && job.paused === 'offline') runJob(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && job && !jobRunning) runJob(); });

  async function doJobAct(key, el) {
    if (!job) return;
    let a = null;
    for (const r of job.rows) { a = (r.acts || []).find((x) => x.key === key); if (a) break; }
    if (!a || a.doneHtml) return;
    if (el) el.disabled = true;
    try {
      a.doneHtml = await useHit(a.hit, a.book, a.type === 'maybe');
    } catch (err) {
      if (el) el.disabled = false;
      toast(err instanceof AuthNeeded ? 'Google Drive needs you to connect again. Then tap the button again.' : (err.message || 'Could not do that.'));
      return;
    }
    saveJob();
    toast('Added to your reading list.');
  }

  // ---------- the video reader setup (Gemini key) ----------

  function renderGeminiLine() {
    if (!els.geminiLine) return;
    els.geminiLine.innerHTML = gemini.hasKey()
      ? '<span>Video reader (Gemini) is on.</span> <button class="link-btn" type="button" data-g="setup">Change</button>'
      : '<span>Video reader is off: Gemini can read which books a video names.</span> <button class="link-btn" type="button" data-g="setup">Set it up (free)</button>';
  }
  if (els.geminiLine) els.geminiLine.addEventListener('click', (e) => { if (e.target.closest('[data-g]')) nav('#/gemini'); });

  function showGemini(msg = '', cls = '') {
    const on = gemini.hasKey();
    els.geminiBody.innerHTML = `
      <p class="hint">Google's Gemini can watch a YouTube video and tell the app which books it names. It is free (up to 8 hours of video a day). Your key stays only on this phone.</p>
      <div class="gemini-state ${on ? 'on' : ''}">${on ? 'The video reader is on.' : 'The video reader is off.'}</div>
      <h2 class="section-title">Get a free key (once)</h2>
      <ol class="steps">
        <li>Open <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio's key page</a> and sign in with your Google account.</li>
        <li>If Google asks, accept its terms.</li>
        <li>Tap <b>Create API key</b>. If it asks for a project, pick the one it suggests.</li>
        <li>Tap the copy button next to the new key.</li>
        <li>Come back here, paste the key below and tap <b>Test and save</b>.</li>
      </ol>
      <p class="hint small-hint">Leave billing off for that key; then it can't cost anything. On the free plan Google may look at what is sent: a video's link, words you type in a search, and a book's notes when you tap Make my takeaways.</p>
      <label class="several-label" for="gemini-key">Your Gemini key</label>
      <input id="gemini-key" class="gemini-key" type="password" autocomplete="off" spellcheck="false" placeholder="Paste the key here">
      <button class="btn wide" type="button" data-gk="test">Test and save</button>
      ${on ? '<button class="btn ghost wide" type="button" data-gk="remove">Remove the key from this phone</button>' : ''}
      <div id="gemini-status" class="find-status ${cls}" aria-live="polite">${msg}</div>`;
  }

  if (els.geminiBody) els.geminiBody.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-gk]');
    if (!b) return;
    const status = (html, cls = '') => { const s = document.getElementById('gemini-status'); if (s) { s.className = `find-status ${cls}`.trim(); s.innerHTML = html; } };
    if (b.dataset.gk === 'remove') {
      gemini.removeKey();
      showGemini('The key was removed from this phone.');
      return;
    }
    const key = (document.getElementById('gemini-key') || {}).value || '';
    if (!key.trim()) { status('Paste your key first.', 'warn'); return; }
    if (!navigator.onLine) { status('No internet right now. Testing the key needs internet.', 'warn'); return; }
    b.disabled = true;
    status('<span class="spinner"></span> Testing the key with Google…');
    try {
      await gemini.testKey(key);
      gemini.setKey(key);
      showGemini('It works. The video reader is on. Share a YouTube video to My Books to try it.');
      renderGeminiLine();
    } catch (err) {
      b.disabled = false;
      const network = err && err.kind === 'network';
      status(esc((err && err.message) || 'The test did not work.') + (network ? '<br>If your internet works, tell Claude you saw this message.' : ''), 'warn');
    }
  });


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
    if (job && !jobRunning) runJob();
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
    if (els.geminiScreen) els.geminiScreen.hidden = true;
  }

  // route: 'find' (with an optional shared item id), 'shared' or 'wish'
  function show(route, arg) {
    hide();
    if (route === 'find') { els.find.hidden = false; showFind(arg); }
    else if (route === 'shared') { els.shared.hidden = false; showShared(); }
    else if (route === 'wish') { els.wish.hidden = false; showWish(); }
    else if (route === 'gemini') { els.geminiScreen.hidden = false; showGemini(); }
    window.scrollTo(0, 0);
  }

  function rerender() {
    if (!els.wish.hidden) showWish();
  }

  els.findBack.addEventListener('click', navBack);
  els.sharedBack.addEventListener('click', navBack);
  els.wishBack.addEventListener('click', navBack);
  if (els.geminiBack) els.geminiBack.addEventListener('click', navBack);

  return { receiveShare, renderHome, processQueue, show, hide, rerender, isOpen: () => !els.find.hidden || !els.shared.hidden || !els.wish.hidden || (els.geminiScreen && !els.geminiScreen.hidden) };
}
