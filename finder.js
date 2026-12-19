// Finding a book from something you shared (a link, a YouTube video, a book
// name), and looking for a free, legal copy of it.
//
// Only free legal libraries are used:
// - Open Library (openlibrary.org): finds the book (title, author, cover).
// - Internet Archive (archive.org): free PDFs of books that are free to everyone
//   (mostly old books whose copyright has ended). Books there that are only
//   "borrowed" are NOT downloaded.
// - Project Gutenberg (through gutendex.com): free old books, mostly as e-books
//   and web pages, not PDF, so the app only gives you the link.
// For a YouTube video the app reads only the video's title (YouTube's public
// "oEmbed" address, or noembed.com if YouTube does not answer the app).

const OL = 'https://openlibrary.org';
const IA = 'https://archive.org';
const GUTENDEX = 'https://gutendex.com/books/';

let fetchFn = (...a) => fetch(...a);
// For tests: use a pretend internet.
export function setFetch(fn) { fetchFn = fn; }

// The libraries could not be reached (no internet, or they refused the app).
export class LookupError extends Error {
  constructor(msg, cause) { super(msg); this.name = 'LookupError'; this.cause = cause; }
}

async function getJson(url, what) {
  let res;
  try {
    res = await fetchFn(url, { headers: { Accept: 'application/json' } });
  } catch (err) {
    throw new LookupError(`Could not reach ${what}.`, err);
  }
  if (!res.ok) throw new LookupError(`${what} answered ${res.status}.`);
  try { return await res.json(); } catch (err) { throw new LookupError(`${what} sent something the app could not read.`, err); }
}

// ---------- reading what was shared ----------

const URL_RE = /https?:\/\/[^\s<>"']+/i;

function firstUrl(...parts) {
  for (const p of parts) {
    const m = String(p || '').match(URL_RE);
    if (m) return m[0].replace(/[).,!?]+$/, '');
  }
  return '';
}

export function youtubeId(url) {
  let u;
  try { u = new URL(url); } catch (_) { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.searchParams.get('v')) return u.searchParams.get('v');
    const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([^/?#]+)/);
    if (m) return m[2];
  }
  return null;
}

function findIsbn(text) {
  const t = String(text || '').replace(/(\d)[\s-](?=\d)/g, '$1');
  const m = t.match(/\b(97[89]\d{10}|\d{9}[\dXx])\b/);
  return m ? m[1].toUpperCase() : null;
}

function slugWords(slug) {
  return String(slug || '').replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Words that only say what kind of video or page it is, not which book.
const NOISE = [
  /\bfull\s+audio\s*book\b/gi, /\baudio\s*book\b/gi, /\bbook\s+summary\b/gi, /\bsummary\b/gi,
  /\bbook\s+review\b/gi, /\breview\b/gi, /\banimated\b/gi, /\bexplained\b/gi, /\bin\s+\d+\s+min(ute)?s?\b/gi,
  /\bbook\s+notes?\b/gi, /\bkey\s+(ideas|lessons|takeaways)\b/gi, /\b\d+\s+(lessons|ideas|takeaways)\s+from\b/gi,
  /\bmust[-\s]read\b/gi, /\bbest\s+books?\b/gi, /\bpdf\b/gi, /\bfree\b/gi, /\bmini\s*book\b/gi,
];

function tidy(s) {
  return String(s || '')
    .replace(/#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/[\p{Extended_Pictographic}\uFE0F]/gu, ' ')
    .replace(/[\[(][^\])]*[\])]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function denoise(s) {
  let t = tidy(s);
  for (const re of NOISE) t = t.replace(re, ' ');
  return t.replace(/\s+([,:;])/g, '$1').replace(/^[\s|:–—-]+|[\s|:–—-]+$/g, '').replace(/\s+/g, ' ').trim();
}

// From a video or page title, the searches worth trying, best first.
export function queriesFromTitle(title) {
  const raw = String(title || '').replace(/^watch\s+"(.*)"\s+on youtube$/i, '$1').trim();
  const out = [];
  const add = (q) => {
    const t = denoise(q);
    if (t && t.length > 2 && /\p{L}/u.test(t) && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  // A name in quotes is usually the book.
  for (const m of raw.matchAll(/["“”«»']([^"“”«»']{3,80})["“”«»']/g)) add(m[1]);
  const by = raw.match(/(.{3,80}?)\s+by\s+([\p{L}.\s'-]{3,40})/iu);
  if (by) add(`${by[1].split(/[|:–—]/).pop()} ${by[2]}`);
  add(raw);
  for (const part of raw.split(/\s[|–—-]\s|\s*\|\s*|:\s/)) add(part);
  return out.slice(0, 5);
}

// Site names at the end of shared page titles.
function stripSite(title) {
  return String(title || '')
    .replace(/\s*[|–—-]\s*(amazon(\.\w+)*|goodreads|google books|youtube|wikipedia|barnes\s*&\s*noble|jarir[^|]*|open library|internet archive)\s*$/i, '')
    .replace(/^amazon\.\w+(\.\w+)?\s*:\s*/i, '')
    .replace(/\s*:\s*(books|kindle store)\s*$/i, '')
    .trim();
}

// What was shared, worked out without the internet.
// Returns { kind: 'list'|'youtube'|'openlibrary'|'archive'|'gutenberg'|'link'|'name'|'empty', url, id, queries, label }
export function readShare(input) {
  const title = String(input.title || '').trim();
  const text = String(input.text || '').trim();
  const url = String(input.url || '').trim() || firstUrl(text, title);
  const textWithoutUrl = text.replace(URL_RE, ' ').replace(/\s+/g, ' ').trim();

  // Several lines that look like books (for example Claude's answer, shared back): a list.
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2) {
    const items = parseBookLines(text);
    if (items.length >= 2) {
      const vurl = url && youtubeId(url) ? url : '';
      return { kind: 'list', items, url: vurl, queries: [], label: vurl ? 'Books from a YouTube video' : `${items.length} books` };
    }
  }
  if (!url) {
    const words = [textWithoutUrl, title].filter(Boolean).join(' ').trim();
    if (!words) return { kind: 'empty', queries: [], label: '' };
    const isbn = findIsbn(words);
    return { kind: 'name', queries: isbn ? [`isbn:${isbn}`, words] : queriesFromTitle(words), label: words };
  }

  let u;
  try { u = new URL(url); } catch (_) { u = null; }
  const host = u ? u.hostname.replace(/^www\./, '') : '';
  const vid = youtubeId(url);
  if (vid) {
    // The shared title is the video's title. Other text (a WhatsApp message, say)
    // is only a fallback, because the video's own title is usually better.
    const known = title && !/^youtube$/i.test(title) ? title.replace(/^watch\s+"(.+)"\s+on\s+youtube$/i, '$1') : '';
    const queries = known ? queriesFromTitle(known) : textWithoutUrl ? queriesFromTitle(textWithoutUrl) : [];
    return { kind: 'youtube', url, id: vid, queries, label: known || textWithoutUrl || 'YouTube video', videoTitle: known };
  }
  if (host === 'openlibrary.org') {
    const m = u.pathname.match(/^\/(works|books)\/(OL\d+[WM])/);
    if (m) return { kind: 'openlibrary', url, id: `/${m[1]}/${m[2]}`, queries: [], label: title || 'Open Library book' };
  }
  if (host === 'archive.org') {
    const m = u.pathname.match(/^\/details\/([^/?#]+)/);
    if (m) return { kind: 'archive', url, id: decodeURIComponent(m[1]), queries: [], label: title || 'Internet Archive book' };
  }
  if (host === 'gutenberg.org') {
    const m = u.pathname.match(/^\/ebooks\/(\d+)/);
    if (m) return { kind: 'gutenberg', url, id: m[1], queries: [], label: title || 'Project Gutenberg book' };
  }

  const queries = [];
  const isbn = findIsbn(`${textWithoutUrl} ${u ? u.pathname : ''}`);
  if (isbn) queries.push(`isbn:${isbn}`);
  if (/amazon\./.test(host)) {
    const m = u.pathname.match(/\/([^/]+)\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    if (m && /[a-z]/i.test(m[1]) && m[1] !== 'dp') queries.push(slugWords(m[1]));
    const asin = u.pathname.match(/\/(?:dp|gp\/product)\/(\d{9}[\dX])/i);
    if (asin && !isbn) queries.unshift(`isbn:${asin[1]}`);
  }
  if (/goodreads\.com/.test(host)) {
    const m = u.pathname.match(/\/book\/show\/\d+[.-]([^/?#]+)/);
    if (m) queries.push(slugWords(m[1]));
  }
  const cleanTitle = stripSite(title);
  if (cleanTitle && !/^https?:/i.test(cleanTitle)) queries.push(...queriesFromTitle(cleanTitle));
  if (textWithoutUrl) queries.push(...queriesFromTitle(textWithoutUrl));
  if (!queries.length && u) {
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    const words = slugWords(decodeURIComponent(last).replace(/\.(html?|php|aspx?)$/i, ''));
    if (/[a-z]{3,}.*\s.*[a-z]{3,}/i.test(words)) queries.push(words);
  }
  const uniq = [...new Set(queries.map((q) => q.trim()).filter(Boolean))];
  return { kind: 'link', url, queries: uniq, label: cleanTitle || textWithoutUrl || host };
}

// For a YouTube video: its title and channel, read from YouTube's public oEmbed
// address (or noembed.com if YouTube does not answer the app).
export async function videoInfo(url) {
  const tries = [
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`,
    `https://noembed.com/embed?url=${encodeURIComponent(url)}`,
  ];
  for (const t of tries) {
    try {
      const j = await getJson(t, 'YouTube');
      if (j && j.title) return { title: j.title, channel: j.author_name || '' };
    } catch (_) { /* try the next one */ }
  }
  return null;
}

// ---------- finding the book ----------

const FIELDS = 'key,title,author_name,cover_i,first_publish_year,ebook_access,ia,public_scan_b';

function toBook(d) {
  return {
    olKey: d.key || null,
    title: d.title || '',
    author: (d.author_name || []).slice(0, 2).join(', '),
    year: d.first_publish_year || null,
    cover: d.cover_i || null,
    access: d.ebook_access || (d.public_scan_b ? 'public' : 'no_ebook'),
    ia: Array.isArray(d.ia) ? d.ia.slice(0, 8) : [],
  };
}

export async function searchBooks(query, limit = 6) {
  const q = String(query || '').trim();
  if (!q) return [];
  const j = await getJson(`${OL}/search.json?q=${encodeURIComponent(q)}&fields=${FIELDS}&limit=${limit}`, 'Open Library');
  return (j.docs || []).filter((d) => d.title).map(toBook);
}

// Tries each search in turn and returns the first that finds something.
export async function searchFirst(queries) {
  let lastErr = null;
  for (const q of queries) {
    try {
      const found = await searchBooks(q);
      if (found.length) return { query: q.startsWith('isbn:') ? (found[0].title || q) : q, books: found };
    } catch (err) {
      lastErr = err;
      if (err instanceof LookupError && /Could not reach/.test(err.message)) throw err;
    }
  }
  if (lastErr) throw lastErr;
  return { query: queries[0] || '', books: [] };
}

// A shared link that names one book exactly.
export async function bookFromLink(share) {
  if (share.kind === 'openlibrary') {
    const field = share.id.startsWith('/works/') ? 'key' : 'edition_key';
    const id = share.id.split('/').pop();
    const j = await getJson(`${OL}/search.json?q=${encodeURIComponent(`${field}:${field === 'key' ? share.id : id}`)}&fields=${FIELDS}&limit=1`, 'Open Library');
    return j.docs && j.docs[0] ? toBook(j.docs[0]) : null;
  }
  if (share.kind === 'archive') {
    const m = await getJson(`${IA}/metadata/${encodeURIComponent(share.id)}`, 'Internet Archive');
    const md = (m && m.metadata) || {};
    const one = (v) => (Array.isArray(v) ? v[0] : v) || '';
    return { olKey: null, title: one(md.title) || share.id, author: one(md.creator), year: parseInt(one(md.date), 10) || null, cover: null, access: 'public', ia: [share.id], iaThumb: `${IA}/services/img/${encodeURIComponent(share.id)}` };
  }
  if (share.kind === 'gutenberg') {
    const g = await getJson(`${GUTENDEX}${encodeURIComponent(share.id)}`, 'Project Gutenberg');
    if (!g || !g.title) return null;
    const author = (g.authors || []).map((a) => String(a.name || '').split(', ').reverse().join(' ')).slice(0, 2).join(', ');
    return { olKey: null, title: g.title, author, year: null, cover: null, access: 'no_ebook', ia: [], gutenbergUrl: `https://www.gutenberg.org/ebooks/${g.id}`, gutenbergCover: (g.formats || {})['image/jpeg'] || null };
  }
  return null;
}

// ---------- a free copy ----------

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function sameTitle(a, b) {
  const x = norm(a).split(':')[0];
  const y = norm(b).split(':')[0];
  if (!x || !y) return false;
  const short = x.length < y.length ? x : y;
  const long = short === x ? y : x;
  return long.startsWith(short) || long.includes(short);
}

// The PDF of one Internet Archive item, if it is free to everyone.
async function iaPdf(id) {
  const m = await getJson(`${IA}/metadata/${encodeURIComponent(id)}`, 'Internet Archive');
  if (!m || !m.metadata || m.is_dark) return null;
  const md = m.metadata;
  if (String(md['access-restricted-item'] || '').toLowerCase() === 'true') return null; // borrow only
  const pdfs = (m.files || []).filter((f) => /\.pdf$/i.test(f.name || '') && String(f.private || '') !== 'true');
  if (!pdfs.length) return null;
  const rank = (f) => (f.format === 'Text PDF' ? 0 : /pdf/i.test(f.format || '') ? 1 : 2);
  pdfs.sort((a, b) => rank(a) - rank(b) || (Number(a.size) || 0) - (Number(b.size) || 0));
  const f = pdfs[0];
  const path = String(f.name).split('/').map(encodeURIComponent).join('/');
  return {
    kind: 'pdf',
    source: 'Internet Archive',
    url: `${IA}/download/${encodeURIComponent(id)}/${path}`,
    pageUrl: `${IA}/details/${encodeURIComponent(id)}`,
    size: Number(f.size) || 0,
  };
}

// Looks for a free legal copy of the book.
// Returns { kind: 'pdf', url, pageUrl, size, source } when a free PDF can be saved,
// { kind: 'online', url, source } when the book is free to read online but not as a PDF,
// or null when there is no free copy.
export async function findFreeCopy(book) {
  if (book.access === 'public' && book.ia && book.ia.length) {
    for (const id of book.ia.slice(0, 5)) {
      try {
        const pdf = await iaPdf(id);
        if (pdf) return pdf;
      } catch (err) {
        if (/Could not reach/.test(err.message)) throw err;
      }
    }
  }
  if (book.gutenbergUrl) return { kind: 'online', url: book.gutenbergUrl, source: 'Project Gutenberg' };
  // Project Gutenberg: old books, free to read online or as e-books.
  try {
    const q = `${book.title} ${String(book.author || '').split(',')[0]}`.trim();
    const g = await getJson(`${GUTENDEX}?search=${encodeURIComponent(q)}`, 'Project Gutenberg');
    const hit = (g.results || []).find((r) => sameTitle(r.title, book.title));
    if (hit) return { kind: 'online', url: `https://www.gutenberg.org/ebooks/${hit.id}`, source: 'Project Gutenberg' };
  } catch (_) { /* Gutenberg is only a bonus */ }
  return null;
}

// Downloads a free PDF. Throws LookupError with blocked = true if the library
// does not let the app download it (then you can open the link yourself).
export async function downloadPdf(url, onProgress) {
  let res;
  try {
    res = await fetchFn(url);
  } catch (err) {
    const e = new LookupError('The library did not let the app download the file.', err);
    e.blocked = true;
    throw e;
  }
  if (!res.ok) throw new LookupError(`The library answered ${res.status} for the file.`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  let blob;
  if (res.body && res.body.getReader) {
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      if (onProgress && total) onProgress(Math.min(1, got / total));
    }
    blob = new Blob(chunks, { type: 'application/pdf' });
  } else {
    blob = await res.blob();
  }
  const head = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
  if (String.fromCharCode(...head) !== '%PDF-') throw new LookupError('The file the library sent is not a PDF.');
  return blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
}

// ---------- links ----------

export function coverUrl(book, size = 'M') {
  if (!book) return '';
  if (book.cover) return `https://covers.openlibrary.org/b/id/${encodeURIComponent(book.cover)}-${size}.jpg`;
  return book.iaThumb || book.gutenbergCover || '';
}

export function libraryUrl(book) {
  if (book.olKey) return `${OL}${book.olKey}`;
  if (book.ia && book.ia[0]) return `${IA}/details/${encodeURIComponent(book.ia[0])}`;
  return book.gutenbergUrl || '';
}

// Where to buy it: a Google Books search for the title and author.
export function buyUrl(book) {
  const q = `${book.title || ''} ${book.author || ''}`.trim();
  return `https://www.google.com/search?tbm=bks&q=${encodeURIComponent(q)}`;
}

export function fileNameFor(book) {
  const name = [book.title, book.author && String(book.author).split(',')[0]].filter(Boolean).join(' - ');
  return `${name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Book'}.pdf`;
}

export function sameBookName(a, b) {
  return sameTitle(a, b);
}

// "Title - Author", "Title by Author", "1. Title — Author", "* Title, Author" ... one per line.
export function parseBookLines(text) {
  const out = [];
  for (let line of String(text || '').split(/\r?\n/)) {
    line = line.replace(/^\s*(?:[-*•·]|\d+[.)]|#+)\s*/, '').replace(/\*\*|__/g, '').replace(/https?:\/\/\S+/g, '').trim();
    if (!line || line.length > 160) continue;
    if (/^(here (are|is)|the books?|books? (named|mentioned)|sure|these are)\b/i.test(line) || /:$/.test(line)) continue;
    let title = line;
    let author = '';
    // "Title - Author" first, because a title can hold "by" (Fooled by Randomness);
    // "Title by Author" only when the author has two to five words.
    let m = line.match(/^(.+?)\s+[-–—]\s+(.+)$/) || line.match(/^(.+)\s+by\s+(\S+(?:\s+\S+){1,4})$/i);
    if (m) { title = m[1]; author = m[2]; } else if ((m = line.match(/^(.+?),\s+([^,]+)$/)) && m[2].split(/\s+/).length <= 4) { title = m[1]; author = m[2]; }
    title = title.replace(/^["“'‘*_]+|["”'’*_]+$/g, '').trim();
    author = author.replace(/\(.*?\)/g, '').replace(/[.;]+$/, '').trim();
    if (title.length < 2 || !/\p{L}/u.test(title)) continue;
    if (!out.some((o) => o.title.toLowerCase() === title.toLowerCase())) out.push({ title, author });
  }
  return out.slice(0, 25);
}


// Does a video or page title promise several books ("7 books", "best books", "reading list")?
export function isListTitle(title) {
  const t = String(title || '').toLowerCase();
  return /\b(\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)\s+(\w+\s+){0,3}books\b/.test(t)
    || /\b(best|top|favou?rite|must[-\s]read|essential|recommended)\s+(\w+\s+){0,2}books\b/.test(t)
    || /\bbooks\s+(you|every|that|to read|i\b|for\b)/.test(t)
    || /\breading list\b|\bbook recommendations?\b|\bbooks? that changed\b/.test(t);
}

const STOP = new Set(['the', 'and', 'for', 'you', 'your', 'with', 'how', 'why', 'what', 'this', 'that', 'from', 'into', 'are', 'was', 'not', 'all', 'can', 'will', 'its', 'his', 'her', 'our', 'out', 'who', 'like', 'only', 'need', 'one', 'book', 'books', 'top', 'best', 'summary', 'review']);
function sigWords(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));
}

// How well a found book matches what was searched (0 to 1). Either most of the
// book title's main words were searched for, or most searched words are in the
// book's title and author. Stops wild guesses like "American Film".
export function matchScore(query, book) {
  const q = String(query || '');
  if (/^isbn:/i.test(q)) return 1;
  const qw = sigWords(q);
  const tw = sigWords(book && book.title);
  if (!tw.length || !qw.length) return 0;
  const same = (a, b) => a === b || (a.length > 4 && b.length > 4 && (a.startsWith(b) || b.startsWith(a)));
  const titleShare = tw.filter((w) => qw.some((x) => same(w, x))).length / tw.length;
  const bw = [...tw, ...sigWords(book && book.author)];
  const queryShare = qw.filter((w) => bw.some((x) => same(w, x))).length / qw.length;
  return Math.max(titleShare, queryShare);
}

// Books from a search that plausibly match it, best first.
// Summaries, study guides and workbooks about a book, not the book itself.
const SUMMARY_RE = /\b(summary|summaries|summarized|study guide|workbook|analysis of|key takeaways|takeaways from|cliffs ?notes|sparknotes|book notes|quicklet|instaread|abridged|unofficial guide|reader'?s guide|companion to|lesson plans?|discussion guide|digest)\b/i;
export function isSummaryTitle(title) {
  return SUMMARY_RE.test(String(title || ''));
}

// Matches that really fit what was searched, the original book before any
// summary of it (unless a summary is what was searched for).
export function goodMatches(query, books, min = 0.6) {
  const ok = (books || []).filter((b) => matchScore(query, b) >= min);
  if (isSummaryTitle(query)) return ok;
  return [...ok.filter((b) => !isSummaryTitle(b.title)), ...ok.filter((b) => isSummaryTitle(b.title))];
}

// ---------- "Did you mean" for spelling slips (version 8) ----------

function editDistance(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function plainWords(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
}

// True when every word typed is the same as, or a small slip away from, a
// word of the book's title or author (so "atomic habts" fits "Atomic Habits").
export function closeEnough(query, title, author = '') {
  const qw = plainWords(query).filter((w) => w.length > 2);
  const bw = plainWords(`${title} ${author}`);
  if (!qw.length || !bw.length) return false;
  return qw.every((w) => bw.some((x) => x === w || (x.length > 2 && editDistance(w, x) <= Math.max(1, Math.floor(Math.max(w.length, x.length) / 4)))));
}

function sameText(a, b) {
  return plainWords(a).join(' ') === plainWords(b).join(' ');
}

// Asks Google Books, which copes with typos, for a book close to what was
// typed. Returns { search, label } or null.
export async function suggestSpelling(query) {
  const q = String(query || '').trim();
  if (!q || /^isbn:/i.test(q) || URL_RE.test(q)) return null;
  const url = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=8&printType=books&fields=${encodeURIComponent('items(volumeInfo(title,authors))')}`;
  const j = await getJson(url, 'Google Books');
  for (const it of (j && j.items) || []) {
    const v = it.volumeInfo || {};
    const title = String(v.title || '').trim();
    const author = (v.authors || [])[0] || '';
    if (!title || isSummaryTitle(title)) continue;
    if (!closeEnough(q, title, author)) continue;
    const titleOnly = closeEnough(q, title);
    const search = titleOnly ? title : `${title} ${author}`.trim();
    if (sameText(search, q)) return null;
    return { search, label: author ? `${title} by ${author}` : title };
  }
  return null;
}

// Tidies an answer from Gemini into a suggestion, or null if it changes nothing.
export function suggestionFrom(query, fixed) {
  const s = String(fixed || '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  if (!s || s.length > 120 || sameText(s, query)) return null;
  return { search: s, label: s };
}
