// Version 6: Google's Gemini reads a YouTube video and lists the books it talks about.
//
// - You make a free Gemini key once (Google AI Studio) and paste it into the app.
// - The key is kept only on this phone (in the browser's storage). It is never
//   put in the app's files on GitHub and never synced to Drive.
// - For each shared video, the app sends Gemini the video's link and asks which
//   books it names. Only public videos work.

import { parseBookLines } from './finder.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const KEY = 'bookreader.geminiKey';
const MODEL_KEY = 'bookreader.geminiModel';
// Used if the list of models can't be read. Google changes names often, so the
// app normally asks Google which models the key may use and picks a Flash one.
const FALLBACK_MODELS = ['gemini-flash-latest', 'gemini-2.5-flash'];

let fetchFn = (...a) => fetch(...a);
export function setFetch(fn) { fetchFn = fn; }

export class GeminiError extends Error {
  constructor(msg, kind) { super(msg); this.name = 'GeminiError'; this.kind = kind; }
}

export function getKey() { return (localStorage.getItem(KEY) || '').trim(); }
export function hasKey() { return !!getKey(); }
// Saves the key. testKey() runs first and has already chosen the model for it.
export function setKey(k) {
  localStorage.setItem(KEY, String(k || '').trim());
}
export function removeKey() { localStorage.removeItem(KEY); localStorage.removeItem(MODEL_KEY); }

// Turns Google's answer into a plain sentence.
async function failure(res) {
  let msg = '';
  let status = '';
  try { const j = await res.json(); msg = (j.error && j.error.message) || ''; status = (j.error && j.error.status) || ''; } catch (_) {}
  const low = msg.toLowerCase();
  if (res.status === 400 && /api key|api_key/.test(low)) return new GeminiError('Google did not accept this key. Copy it again from Google AI Studio.', 'key');
  if (res.status === 401 || res.status === 403) {
    if (/location|region|country/.test(low)) return new GeminiError('Google says Gemini is not available where you are.', 'region');
    return new GeminiError('Google did not allow this key to use Gemini. Check that the key is for the Gemini API.', 'key');
  }
  if (res.status === 429 || status === 'RESOURCE_EXHAUSTED') return new GeminiError('Gemini\'s free limit for now is used up. Try again later, or ask Claude instead.', 'limit');
  if (res.status === 404) return new GeminiError('That Gemini model is not available.', 'model');
  if (/private|unlisted|not.*public|could not.*video|unable to process/.test(low)) return new GeminiError('Gemini could not watch this video. It only works with public videos.', 'video');
  if (res.status >= 500) return new GeminiError('Gemini is busy right now. Try again in a minute, or ask Claude instead.', 'busy');
  return new GeminiError(`Gemini answered ${res.status}${msg ? `: ${msg.slice(0, 160)}` : ''}.`, 'other');
}

async function call(path, key, body) {
  let res;
  try {
    res = await fetchFn(`${API}/${path}`, body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) }
      : { headers: { 'x-goog-api-key': key } });
  } catch (err) {
    throw new GeminiError('Could not reach Gemini. Check the internet and try again.', 'network');
  }
  if (!res.ok) throw await failure(res);
  try { return await res.json(); } catch (_) { throw new GeminiError('Gemini sent an answer the app could not read.', 'other'); }
}

// From Google's list of models, the best plain "Flash" model for reading videos.
export function pickModel(models) {
  const ok = (models || []).filter((m) => {
    const name = String(m.name || '').replace(/^models\//, '');
    const methods = m.supportedGenerationMethods || [];
    return /^gemini-/.test(name) && /flash/.test(name) && (!methods.length || methods.includes('generateContent'))
      && !/(image|tts|live|audio|embedding|thinking|exp|robotics|computer|8b)/.test(name);
  }).map((m) => String(m.name).replace(/^models\//, ''));
  if (!ok.length) return null;
  const version = (n) => { const v = n.match(/gemini-(\d+)(?:\.(\d+))?/); return v ? Number(v[1]) * 100 + Number(v[2] || 0) : 0; };
  const rank = (n) => version(n) * 10 - (/lite/.test(n) ? 3 : 0) - (/preview/.test(n) ? 2 : 0) - (/-\d{3}$/.test(n) ? 1 : 0) + (/latest/.test(n) ? 0 : 0);
  return ok.sort((a, b) => rank(b) - rank(a))[0];
}

async function chooseModel(key, avoid = '') {
  const saved = localStorage.getItem(MODEL_KEY);
  if (saved && saved !== avoid) return saved;
  const j = await call('models?pageSize=200', key);
  const m = pickModel((j.models || []).filter((x) => String(x.name || '').replace(/^models\//, '') !== avoid))
    || FALLBACK_MODELS.find((x) => x !== avoid);
  localStorage.setItem(MODEL_KEY, m);
  return m;
}

// The Test key button: checks the key and picks the model. Returns the model's name.
export async function testKey(key) {
  const k = String(key || '').trim();
  if (!k) throw new GeminiError('Paste your key first.', 'key');
  localStorage.removeItem(MODEL_KEY);
  const j = await call('models?pageSize=200', k);
  const m = pickModel(j.models) || FALLBACK_MODELS[0];
  localStorage.setItem(MODEL_KEY, m);
  return m;
}

const PROMPT = `Watch this YouTube video. List every book that it names or recommends, in the order they come up.
For each book give its exact title and its author, if known.
Count only real, published books, not the video itself, courses, films or podcasts.
If the video is about one book, list just that one. If it names no book, give an empty list.`;

const SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: { title: { type: 'STRING' }, author: { type: 'STRING' } },
    required: ['title'],
  },
};

// Reads Gemini's answer: a JSON list, or plain lines as a fallback.
export function parseBooks(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  let list = null;
  try { list = JSON.parse(t); } catch (_) { /* not JSON */ }
  if (list && !Array.isArray(list) && Array.isArray(list.books)) list = list.books;
  if (!Array.isArray(list)) return parseBookLines(t);
  const out = [];
  for (const x of list) {
    const title = String((x && (x.title || x.name)) || (typeof x === 'string' ? x : '')).trim();
    if (!title) continue;
    const author = String((x && x.author) || '').trim();
    if (!out.some((o) => o.title.toLowerCase() === title.toLowerCase())) out.push({ title, author });
  }
  return out.slice(0, 25);
}

// Asks Gemini which books the video names. Returns [{ title, author }].
export async function booksInVideo(videoUrl) {
  const key = getKey();
  if (!key) throw new GeminiError('No Gemini key yet.', 'nokey');
  const body = {
    contents: [{ parts: [{ text: PROMPT }, { file_data: { file_uri: videoUrl } }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0 },
  };
  let model = await chooseModel(key);
  let j;
  try {
    j = await call(`models/${encodeURIComponent(model)}:generateContent`, key, body);
  } catch (err) {
    if (!(err instanceof GeminiError) || err.kind !== 'model') throw err;
    // The saved model was retired: pick again once.
    localStorage.removeItem(MODEL_KEY);
    model = await chooseModel(key, model);
    j = await call(`models/${encodeURIComponent(model)}:generateContent`, key, body);
  }
  const cand = j.candidates && j.candidates[0];
  if (!cand) {
    const why = j.promptFeedback && j.promptFeedback.blockReason;
    throw new GeminiError(why ? 'Gemini would not answer about this video.' : 'Gemini gave no answer. Try again, or ask Claude instead.', 'empty');
  }
  const text = ((cand.content && cand.content.parts) || []).map((p) => p.text || '').join('');
  return parseBooks(text);
}

// Spelling help for a typed search: returns the corrected words, or '' when
// nothing needs fixing. Only the words you typed are sent.
export async function spellFix(typed) {
  const key = getKey();
  if (!key) throw new GeminiError('No Gemini key yet.', 'nokey');
  const body = {
    contents: [{ parts: [{ text: `Someone typed this into a book search: ${JSON.stringify(String(typed || '').slice(0, 200))}
If it is a book title or author name with spelling mistakes, give the corrected search words (the well-known title, and the author if they typed one).
If it is already spelled right, or you are not sure which book it is, give an empty string. Never add words they did not mean.` }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: { fixed: { type: 'STRING' } }, required: ['fixed'] }, temperature: 0 },
  };
  let model = await chooseModel(key);
  let j;
  try {
    j = await call(`models/${encodeURIComponent(model)}:generateContent`, key, body);
  } catch (err) {
    if (!(err instanceof GeminiError) || err.kind !== 'model') throw err;
    localStorage.removeItem(MODEL_KEY);
    model = await chooseModel(key, model);
    j = await call(`models/${encodeURIComponent(model)}:generateContent`, key, body);
  }
  const cand = j.candidates && j.candidates[0];
  const text = cand ? ((cand.content && cand.content.parts) || []).map((x) => x.text || '').join('') : '';
  try { return String(JSON.parse(text).fixed || '').trim(); } catch (_) { return ''; }
}

// ---------- Make my takeaways (version 9) ----------
//
// Sends one book's notes to Gemini: typed notes as words, handwritten notes as
// their pictures, and voice notes as their recordings. Gemini gives back 5 to
// 10 short key points. Nothing is saved here; you check the points first.

// Gemini takes about 20 MB in one question. Pictures and recordings get this
// much (they grow by a third when packed into the question).
const MEDIA_BUDGET = 13 * 1024 * 1024;
// Sound types Gemini reads as they are. Others (Chrome records webm) are
// turned into a small WAV file first.
const GEMINI_AUDIO = /^audio\/(wav|x-wav|mp3|mpeg|aiff|aac|ogg|flac)$/;

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error || new Error('Could not read the file'));
    r.readAsDataURL(blob);
  });
}

// A voice note as plain 16 kHz mono WAV (clear enough for speech, and small).
async function toWav(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  let audio;
  try { audio = await ac.decodeAudioData(await blob.arrayBuffer()); } finally { try { ac.close(); } catch (_) {} }
  const rate = 16000;
  const len = Math.max(1, Math.ceil(audio.duration * rate));
  const off = new OfflineAudioContext(1, len, rate);
  const src = off.createBufferSource();
  src.buffer = audio;
  src.connect(off.destination);
  src.start();
  const out = (await off.startRendering()).getChannelData(0);
  const buf = new ArrayBuffer(44 + out.length * 2);
  const v = new DataView(buf);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + out.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, out.length * 2, true);
  for (let i = 0; i < out.length; i++) {
    const x = Math.max(-1, Math.min(1, out[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function pointsPrompt(bookName) {
  return `These are a reader's own notes on the book ${JSON.stringify(String(bookName || 'this book'))}, in page order.
Some are typed, some are pictures of handwritten notes, and some are voice recordings. Read the handwriting and listen to the recordings.

Give 5 to 10 key points that sum up what this reader found most important.
- Use only what is in the notes. Do not add facts from the book or from anywhere else.
- Each point is one short, plain sentence (about 25 words at most).
- Put the most important points first, and join notes that say the same thing.
- Write in the language most of the notes are written in.
- If the notes are too few for 5 points, give only as many as the notes really support.`;
}

// Reads Gemini's answer: { points: [...] }, a JSON list, or plain lines.
export function parsePoints(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  let list = null;
  try { const j = JSON.parse(t); list = Array.isArray(j) ? j : (j && Array.isArray(j.points) ? j.points : null); } catch (_) { /* not JSON */ }
  if (!list) list = t.split('\n');
  const out = [];
  for (const x of list) {
    const p = String(typeof x === 'string' ? x : (x && (x.point || x.text)) || '')
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\s+/g, ' ').trim();
    if (p && !out.some((o) => o.toLowerCase() === p.toLowerCase())) out.push(p.slice(0, 400));
  }
  return out.slice(0, 10);
}

// notes: [{ page, type: 'text'|'ink'|'voice', text, blob, mime }] in page order.
// Returns { points, sent, leftOut } where leftOut lists the notes that were too big to send.
export async function keyPoints(bookName, notes) {
  const key = getKey();
  if (!key) throw new GeminiError('No Gemini key yet.', 'nokey');
  const parts = [{ text: pointsPrompt(bookName) }];
  const leftOut = [];
  let used = 0;
  let sent = 0;
  for (const n of notes) {
    if (n.type === 'text') {
      parts.push({ text: `Note on page ${n.page} (typed):\n${n.text || ''}` });
      sent++;
      continue;
    }
    let blob = n.blob;
    let mime = String(n.mime || (blob && blob.type) || '').split(';')[0];
    if (n.type === 'voice' && !GEMINI_AUDIO.test(mime)) {
      try { blob = await toWav(blob); mime = 'audio/wav'; } catch (_) { /* send it as it is */ }
    }
    if (!blob || used + blob.size > MEDIA_BUDGET) { leftOut.push(n); continue; }
    used += blob.size;
    parts.push({ text: `Note on page ${n.page} (${n.type === 'ink' ? 'handwritten, picture below' : 'voice recording below'}):` });
    parts.push({ inline_data: { mime_type: mime || (n.type === 'ink' ? 'image/png' : 'audio/webm'), data: await blobToBase64(blob) } });
    sent++;
  }
  if (!sent) throw new GeminiError('None of the notes could be sent.', 'empty');
  const body = {
    contents: [{ parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', properties: { points: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['points'] },
      temperature: 0.3,
    },
  };
  let model = await chooseModel(key);
  let j;
  try {
    j = await call(`models/${encodeURIComponent(model)}:generateContent`, key, body);
  } catch (err) {
    if (!(err instanceof GeminiError) || err.kind !== 'model') throw err;
    localStorage.removeItem(MODEL_KEY);
    model = await chooseModel(key, model);
    j = await call(`models/${encodeURIComponent(model)}:generateContent`, key, body);
  }
  const cand = j.candidates && j.candidates[0];
  const text = cand ? ((cand.content && cand.content.parts) || []).map((x) => x.text || '').join('') : '';
  const points = parsePoints(text);
  if (!points.length) throw new GeminiError('Gemini gave no key points this time.', 'empty');
  return { points, sent, leftOut };
}

// The backup: a ready question for Claude, for you to paste.
export function claudePrompt(videoUrl) {
  return `List the books named or recommended in this YouTube video, one per line, as "Title - Author". Write nothing else.\n${videoUrl}`;
}
