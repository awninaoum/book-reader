// Notes for each book (step two).
//
// - While reading, the note button adds a note on the current page:
//   typed text, handwriting (draw with a finger), or a voice recording.
// - Each book has a Takeaways page with all its notes in page order;
//   tapping a note's page opens the book at that page.
// - Notes are saved on the device first (they work offline). The note list
//   travels with the reading progress (one small hidden Drive file), and the
//   pictures, recordings and a readable "Takeaways - <book>.txt" file go to the
//   visible "Book notes" folder in Google Drive, one folder per book.
// - Version 9, "Make my takeaways": Gemini reads a book's notes (words, pictures
//   and recordings) and gives 5 to 10 key points. You change, delete or add
//   points, then save. Saved points are kept in the app (synced like the notes)
//   and go at the top of the Takeaways file, with all the notes under them.

import { newNoteId } from './progress.js';
import { saveMedia, getMedia, deleteMedia, readJson, writeJson } from './storage.js';

const MAX_VOICE_SECONDS = 15 * 60;

const ICON_NOTE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm17.71-10.21a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(t) {
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function fmtDateTime(t) {
  const d = new Date(t);
  return `${fmtDate(t)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

function fmtSeconds(s) {
  s = Math.max(0, Math.round(s || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function kindLabel(n) {
  if (n.type === 'ink') return 'handwritten';
  if (n.type === 'voice') return `voice, ${fmtSeconds(n.seconds)}`;
  return 'typed';
}

function extFor(mime) {
  if (/png/.test(mime)) return 'png';
  if (/mp4|m4a|aac/.test(mime)) return 'm4a';
  if (/ogg/.test(mime)) return 'ogg';
  if (/mpeg/.test(mime)) return 'mp3';
  return 'webm';
}

// e.g. "Page 012 - handwriting - 2026-12-17 18.30.png" (sorts by page in Drive)
export function mediaFileName(note, mime) {
  const d = new Date(note.createdAt || Date.now());
  const pad = (x) => String(x).padStart(2, '0');
  const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
  const kind = note.type === 'ink' ? 'handwriting' : 'voice';
  return `Page ${String(note.page).padStart(3, '0')} - ${kind} - ${when}.${extFor(mime || note.mime || '')}`;
}

// The readable file that goes in the book's Drive folder. Saved key points
// (version 9) come first; all the notes always follow under them.
export function takeawaysText(name, notes, points) {
  const lines = [`Takeaways - ${name}`, ''];
  const items = points && !points.deleted ? (points.items || []).filter(Boolean) : [];
  if (items.length) {
    lines.push(`KEY POINTS (made with Gemini from your notes, saved ${fmtDate(points.savedAt || Date.now())})`);
    items.forEach((t, i) => lines.push(`${i + 1}. ${t}`));
    lines.push('', 'YOUR NOTES');
  }
  lines.push(
    'These are your notes from the My Books app, in page order.',
    'The app writes this file. To add or change a note, use the app.',
    '',
  );
  if (!notes.length) lines.push('No notes yet.');
  for (const n of notes) {
    lines.push(`--- Page ${n.page} · ${kindLabel(n)} · ${fmtDate(n.createdAt)} ---`);
    if (n.type === 'text') lines.push(n.text || '');
    else if (n.type === 'ink') lines.push(`(Handwritten picture in this folder: ${n.fileName || 'still uploading'})`);
    else lines.push(`(Voice recording in this folder: ${n.fileName || 'still uploading'})`);
    lines.push('');
  }
  return lines.join('\n');
}

function signature(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${s.length}:${h >>> 0}`;
}

export function setupNotes(opts) {
  const { progress, source, demo, toast, bookName, openAtPage, showTakeawaysScreen, onScreenBack, keyPrefix, gemini, openGeminiSetup } = opts;
  const TAKE_KEY = `${keyPrefix}.takeawaysWritten`;
  const $ = (id) => document.getElementById(id);
  const els = {
    screen: $('notes-screen'), back: $('notes-back'), book: $('notes-book'), info: $('notes-info'),
    list: $('notes-list'), openBook: $('notes-open-book'), points: $('notes-points'),
    sheet: $('note-sheet'), sheetTitle: $('note-sheet-title'), sheetBody: $('note-sheet-body'),
    pad: $('ink-pad'), padTitle: $('ink-title'), canvas: $('ink-canvas'),
    padCancel: $('ink-cancel'), padUndo: $('ink-undo'), padClear: $('ink-clear'), padSave: $('ink-save'),
  };

  let shownBook = null; // book whose Takeaways page is open
  const urls = []; // object URLs to free when the page is drawn again
  let filesBusy = false;
  let filesError = null;
  let kpRun = 0; // a new number each time Gemini is asked (or the sheet closes)
  let kpDraft = null; // key points being checked: { bookId, items, noteCount, fresh, changed, info }

  // ---------- the note button in the reader ----------

  function mountButton(slot, ctx) {
    if (!slot) return;
    slot.innerHTML = `<button class="icon-btn" type="button" id="note-btn" aria-label="Add a note" title="Add a note">${ICON_NOTE}</button>`;
    slot.querySelector('#note-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!ctx.ready()) { toast('Wait for the book to open first.'); return; }
      openNoteMenu(ctx.bookId, ctx.getPage());
    });
  }

  function openSheet(title, html) {
    els.sheetTitle.textContent = title;
    els.sheetBody.innerHTML = html;
    els.sheet.hidden = false;
  }

  function closeSheet() {
    stopRecorder(true);
    kpRun++;
    kpDraft = null;
    els.sheet.hidden = true;
    els.sheetBody.innerHTML = '';
  }

  // Tapping outside the sheet closes it, but not while you are checking key points.
  els.sheet.addEventListener('click', (e) => { if (e.target === els.sheet && !kpDraft) closeSheet(); });

  function openNoteMenu(bookId, page) {
    const count = progress.noteCount(bookId);
    openSheet(`Add a note on page ${page}`, `
      <button class="btn ghost wide" type="button" data-n="text">✏️  Type a note</button>
      <button class="btn ghost wide" type="button" data-n="ink">✍️  Write by hand</button>
      <button class="btn ghost wide" type="button" data-n="voice">🎤  Record your voice</button>
      <button class="btn ghost wide" type="button" data-n="list">📋  See all notes for this book${count ? ` (${count})` : ''}</button>
      <button class="btn ghost wide center" type="button" data-n="close">Close</button>`);
    els.sheetBody.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      if (!b) return;
      const n = b.dataset.n;
      if (n === 'text') openTextEditor(bookId, page, null);
      else if (n === 'ink') { closeSheet(); openInk(bookId, page); }
      else if (n === 'voice') openVoice(bookId, page);
      else if (n === 'list') { closeSheet(); showTakeawaysScreen(bookId); }
      else closeSheet();
    };
  }

  // ---------- typed note ----------

  function openTextEditor(bookId, page, existing) {
    openSheet(existing ? `Change your note on page ${existing.page}` : `Typed note on page ${page}`, `
      <textarea id="note-text" class="note-text" rows="7" placeholder="Write your note here"></textarea>
      <div class="sheet-row">
        <button class="btn ghost center" type="button" data-n="cancel">Cancel</button>
        <button class="btn" type="button" data-n="save">Save note</button>
      </div>`);
    const ta = $('note-text');
    ta.value = existing ? existing.text || '' : '';
    setTimeout(() => ta.focus(), 50);
    els.sheetBody.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      if (!b) return;
      if (b.dataset.n === 'cancel') { closeSheet(); return; }
      const text = ta.value.trim();
      if (!text) { toast('The note is empty.'); return; }
      if (existing) {
        progress.saveNote(bookId, { id: existing.id, text });
        toast('Note changed.');
      } else {
        progress.saveNote(bookId, { id: newNoteId(), page, type: 'text', text, createdAt: Date.now() });
        toast(`Note saved on page ${page}.`);
      }
      closeSheet();
      rerender();
    };
  }

  // ---------- handwriting ----------

  const ink = { bookId: null, page: 0, strokes: [], cur: null, dpr: 1, w: 0, h: 0 };
  const ctx = els.canvas.getContext('2d');

  function openInk(bookId, page) {
    ink.bookId = bookId;
    ink.page = page;
    ink.strokes = [];
    ink.cur = null;
    els.padTitle.textContent = `Handwritten note · page ${page}`;
    els.pad.hidden = false;
    sizePad();
  }

  function closeInk() {
    els.pad.hidden = true;
    ink.strokes = [];
    ink.cur = null;
  }

  function sizePad() {
    const r = els.canvas.getBoundingClientRect();
    ink.dpr = Math.min(window.devicePixelRatio || 1, 2);
    ink.w = Math.max(1, Math.round(r.width));
    ink.h = Math.max(1, Math.round(r.height));
    els.canvas.width = Math.round(ink.w * ink.dpr);
    els.canvas.height = Math.round(ink.h * ink.dpr);
    drawInk();
  }

  function strokePath(c, s) {
    if (!s.length) return;
    c.beginPath();
    c.moveTo(s[0][0], s[0][1]);
    if (s.length === 1) {
      c.lineTo(s[0][0] + 0.1, s[0][1] + 0.1);
    } else {
      for (let i = 1; i < s.length - 1; i++) {
        const mx = (s[i][0] + s[i + 1][0]) / 2;
        const my = (s[i][1] + s[i + 1][1]) / 2;
        c.quadraticCurveTo(s[i][0], s[i][1], mx, my);
      }
      const last = s[s.length - 1];
      c.lineTo(last[0], last[1]);
    }
    c.stroke();
  }

  function penStyle(c) {
    c.strokeStyle = '#1d2327';
    c.lineWidth = 2.8;
    c.lineCap = 'round';
    c.lineJoin = 'round';
  }

  function drawInk() {
    ctx.setTransform(ink.dpr, 0, 0, ink.dpr, 0, 0);
    ctx.clearRect(0, 0, ink.w, ink.h); // the lined paper behind is only on screen
    penStyle(ctx);
    for (const s of ink.strokes) strokePath(ctx, s);
  }

  function pos(e) {
    const r = els.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  els.canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { els.canvas.setPointerCapture(e.pointerId); } catch (_) {}
    ink.cur = [pos(e)];
    ink.strokes.push(ink.cur);
    drawInk();
  });
  els.canvas.addEventListener('pointermove', (e) => {
    if (!ink.cur) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) ink.cur.push(pos(ev));
    drawInk();
  });
  const endStroke = () => { ink.cur = null; };
  els.canvas.addEventListener('pointerup', endStroke);
  els.canvas.addEventListener('pointercancel', endStroke);
  window.addEventListener('resize', () => { if (!els.pad.hidden) sizePad(); });

  els.padCancel.addEventListener('click', () => {
    if (ink.strokes.length && !window.confirm('Throw away this handwritten note?')) return;
    closeInk();
  });
  els.padUndo.addEventListener('click', () => { ink.strokes.pop(); drawInk(); });
  els.padClear.addEventListener('click', () => { ink.strokes = []; drawInk(); });
  els.padSave.addEventListener('click', async () => {
    if (!ink.strokes.length) { toast('Nothing written yet.'); return; }
    const blob = await inkPicture();
    const id = newNoteId();
    try {
      await saveMedia(id, blob, 'image/png');
    } catch (err) {
      toast('Could not save the picture on this device.');
      return;
    }
    progress.saveNote(ink.bookId, { id, page: ink.page, type: 'ink', mime: 'image/png', createdAt: Date.now() });
    toast(`Handwritten note saved on page ${ink.page}.`);
    closeInk();
    rerender();
  });

  // The saved picture keeps only the written part, on white, with a margin.
  function inkPicture() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of ink.strokes) for (const [x, y] of s) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    const m = 16;
    x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
    x1 = Math.min(ink.w, x1 + m); y1 = Math.min(ink.h, y1 + m);
    const w = Math.max(120, x1 - x0);
    const h = Math.max(60, y1 - y0);
    const scale = 2;
    const off = document.createElement('canvas');
    off.width = Math.round(w * scale);
    off.height = Math.round(h * scale);
    const c = off.getContext('2d');
    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, off.width, off.height);
    c.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale);
    penStyle(c);
    for (const s of ink.strokes) strokePath(c, s);
    return new Promise((resolve) => off.toBlob((b) => resolve(b), 'image/png'));
  }

  // ---------- voice ----------

  const rec = { recorder: null, stream: null, chunks: [], started: 0, timer: null, blob: null, mime: '', seconds: 0, url: null };

  function pickMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    const list = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'];
    return list.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  }

  function stopRecorder(discard) {
    clearInterval(rec.timer);
    rec.timer = null;
    if (rec.recorder && rec.recorder.state !== 'inactive') {
      if (discard) { rec.recorder.ondataavailable = null; rec.recorder.onstop = null; }
      try { rec.recorder.stop(); } catch (_) {}
    }
    if (discard) {
      if (rec.stream) rec.stream.getTracks().forEach((t) => t.stop());
      rec.stream = null;
      rec.recorder = null;
      if (rec.url) URL.revokeObjectURL(rec.url);
      rec.url = null;
      rec.blob = null;
    }
  }

  function openVoice(bookId, page) {
    stopRecorder(true);
    const title = `Voice note on page ${page}`;
    const showIdle = (msg = '') => {
      openSheet(title, `
        <p class="note-msg">${esc(msg || 'Tap Start and speak. Tap Stop when you finish.')}</p>
        <button class="btn wide rec" type="button" data-n="start">●  Start recording</button>
        <button class="btn ghost wide center" type="button" data-n="cancel">Cancel</button>`);
    };
    showIdle();
    els.sheetBody.onclick = async (e) => {
      const b = e.target.closest('[data-n]');
      if (!b) return;
      const n = b.dataset.n;
      if (n === 'cancel') { closeSheet(); return; }
      if (n === 'start' || n === 'again') {
        stopRecorder(true);
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
          showIdle('This browser cannot record sound. Please try in Chrome.');
          return;
        }
        try {
          rec.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (err) {
          const why = err && err.name === 'NotFoundError'
            ? 'No microphone was found on this device.'
            : 'The app is not allowed to use the microphone. Allow the microphone for this app in Chrome, then try again.';
          showIdle(why);
          return;
        }
        const mime = pickMime();
        rec.chunks = [];
        rec.recorder = new MediaRecorder(rec.stream, mime ? { mimeType: mime } : undefined);
        rec.mime = (rec.recorder.mimeType || mime || 'audio/webm').split(';')[0];
        rec.recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size) rec.chunks.push(ev.data); };
        rec.recorder.onstop = () => {
          if (rec.stream) rec.stream.getTracks().forEach((t) => t.stop());
          rec.stream = null;
          if (els.sheet.hidden) return;
          if (!rec.chunks.length) { showIdle('Nothing was recorded. Please try again.'); return; }
          rec.blob = new Blob(rec.chunks, { type: rec.mime });
          rec.url = URL.createObjectURL(rec.blob);
          openSheet(title, `
            <p class="note-msg">Recorded ${fmtSeconds(rec.seconds)}. Listen, then save it.</p>
            <audio controls src="${rec.url}" class="note-audio"></audio>
            <div class="sheet-row">
              <button class="btn ghost center" type="button" data-n="again">Record again</button>
              <button class="btn" type="button" data-n="save">Save note</button>
            </div>
            <button class="btn ghost wide center" type="button" data-n="cancel">Cancel</button>`);
        };
        rec.started = Date.now();
        rec.seconds = 0;
        rec.recorder.start(1000);
        openSheet(title, `
          <p class="note-msg recording"><span class="dot"></span> Recording <b id="rec-time">0:00</b></p>
          <button class="btn wide" type="button" data-n="stop">■  Stop</button>
          <button class="btn ghost wide center" type="button" data-n="cancel">Cancel</button>`);
        rec.timer = setInterval(() => {
          rec.seconds = (Date.now() - rec.started) / 1000;
          const t = $('rec-time');
          if (t) t.textContent = fmtSeconds(rec.seconds);
          if (rec.seconds >= MAX_VOICE_SECONDS) stopRecorder(false);
        }, 250);
        return;
      }
      if (n === 'stop') {
        rec.seconds = (Date.now() - rec.started) / 1000;
        stopRecorder(false);
        return;
      }
      if (n === 'save' && rec.blob) {
        const id = newNoteId();
        try {
          await saveMedia(id, rec.blob, rec.mime);
        } catch (err) {
          toast('Could not save the recording on this device.');
          return;
        }
        progress.saveNote(bookId, { id, page, type: 'voice', mime: rec.mime, seconds: Math.round(rec.seconds), createdAt: Date.now() });
        toast(`Voice note saved on page ${page}.`);
        closeSheet();
        rerender();
      }
    };
  }

  // ---------- Takeaways page ----------

  function show(bookId) {
    shownBook = bookId;
    els.screen.hidden = false;
    window.scrollTo(0, 0);
    rerender();
  }

  function hide() {
    shownBook = null;
    els.screen.hidden = true;
    freeUrls();
  }

  function isOpen() { return !els.screen.hidden; }

  function freeUrls() {
    while (urls.length) URL.revokeObjectURL(urls.pop());
  }

  function rerender() {
    if (!shownBook || els.screen.hidden) return;
    const bookId = shownBook;
    const name = bookName(bookId);
    const notes = progress.notes(bookId);
    els.book.textContent = name;
    const r = progress.get(bookId);
    els.openBook.textContent = r && r.page > 1 ? `Open the book at page ${r.page}` : 'Open the book';

    // Where the notes are kept, and anything still waiting to upload.
    const info = [];
    const waiting = notes.filter((n) => n.type !== 'text' && !n.mediaFileId).length;
    const folder = source.knownNotesFolder ? source.knownNotesFolder(bookId) : null;
    if (demo) info.push('Sample mode: notes stay in this preview. In the real app they also go to the Book notes folder in your Drive.');
    else if (folder) info.push(`In your Drive: <a href="${esc(source.folderLink(folder))}" target="_blank" rel="noopener">Book notes › ${esc(name)}</a>`);
    if (!demo && notes.length) {
      if (!navigator.onLine) info.push('No internet. Your notes are safe on this device and will go to Drive later.');
      else if (!source.isConnected()) info.push('Tap Connect on the My books screen so your notes can go to your Drive.');
      else if (filesBusy || progress.syncing) info.push('Saving to Drive…');
      else if (waiting) info.push(`${waiting} note${waiting > 1 ? 's' : ''} still to upload.`);
      else if (filesError) info.push('Could not reach Drive just now. Your notes are safe on this device.');
    }
    els.info.innerHTML = info.join('<br>');

    freeUrls();
    renderPoints(bookId, notes);
    if (!notes.length) {
      els.list.innerHTML = '<p class="empty">No notes yet. While reading, tap the pencil at the top to add a note on that page.</p>';
      return;
    }
    els.list.innerHTML = `<p class="note-count">${notes.length} note${notes.length > 1 ? 's' : ''}, in page order</p>` +
      notes.map((n) => `
      <div class="note-card" data-note="${esc(n.id)}">
        <div class="note-head">
          <button class="page-chip" type="button" data-goto="${n.page}" title="Open the book at this page">Page ${n.page}</button>
          <span class="note-meta">${esc(kindLabel(n))} · ${esc(fmtDateTime(n.createdAt))}</span>
          <button class="more" type="button" data-note-more="${esc(n.id)}" aria-label="Options for this note">⋯</button>
        </div>
        <div class="note-body">${n.type === 'text'
          ? `<div class="note-plain">${esc(n.text)}</div>`
          : `<div class="note-media" data-media="${esc(n.id)}"><span class="muted">Loading…</span></div>`}</div>
      </div>`).join('');
    for (const n of notes) if (n.type !== 'text') fillMedia(bookId, n);
  }

  // A note's picture or recording: from this device, or from Drive (then kept here).
  async function loadMedia(n) {
    let got = null;
    try { got = await getMedia(n.id); } catch (_) {}
    if (!got && n.mediaFileId && navigator.onLine && source.isConnected() && source.downloadNoteFile) {
      try {
        const blob = await source.downloadNoteFile(n.mediaFileId);
        await saveMedia(n.id, blob, n.mime || blob.type);
        got = { blob, mime: n.mime || blob.type };
      } catch (_) { got = null; }
    }
    return got;
  }

  async function fillMedia(bookId, n) {
    const got = await loadMedia(n);
    if (shownBook !== bookId) return;
    const box = els.list.querySelector(`[data-media="${CSS.escape(n.id)}"]`);
    if (!box) return;
    if (!got) {
      box.innerHTML = `<span class="muted">${n.mediaFileId
        ? 'Connect to the internet to see this note.'
        : 'This note was made on your other device. It shows here once that device is online.'}</span>`;
      return;
    }
    const url = URL.createObjectURL(got.blob);
    urls.push(url);
    box.innerHTML = n.type === 'ink'
      ? `<img class="note-ink" src="${url}" alt="Handwritten note on page ${n.page}">`
      : `<audio class="note-audio" controls preload="metadata" src="${url}"></audio>`;
  }

  els.back.addEventListener('click', () => onScreenBack());
  els.openBook.addEventListener('click', () => { if (shownBook) openAtPage(shownBook, null); });

  els.list.addEventListener('click', (e) => {
    const go = e.target.closest('[data-goto]');
    if (go && shownBook) { openAtPage(shownBook, Number(go.dataset.goto)); return; }
    const more = e.target.closest('[data-note-more]');
    if (more && shownBook) openNoteOptions(shownBook, more.dataset.noteMore);
  });

  function openNoteOptions(bookId, id) {
    const n = progress.getNote(bookId, id);
    if (!n) return;
    openSheet(`Note on page ${n.page}`, `
      <button class="btn ghost wide" type="button" data-n="open">Open the book at page ${n.page}</button>
      ${n.type === 'text' ? '<button class="btn ghost wide" type="button" data-n="edit">Change the text</button>' : ''}
      <button class="btn ghost wide danger" type="button" data-n="delete">Delete this note</button>
      <button class="btn ghost wide center" type="button" data-n="close">Close</button>`);
    els.sheetBody.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      if (!b) return;
      const act = b.dataset.n;
      if (act === 'open') { closeSheet(); openAtPage(bookId, n.page); }
      else if (act === 'edit') openTextEditor(bookId, n.page, n);
      else if (act === 'delete') {
        openSheet('Delete this note?', `
          <p class="note-msg">${n.type === 'text'
            ? 'The note will be removed from the app and from the Takeaways file.'
            : 'The note will be removed from the app, and its file goes to the bin in your Drive.'}</p>
          <div class="sheet-row">
            <button class="btn ghost center" type="button" data-n="keep">Keep it</button>
            <button class="btn danger-solid" type="button" data-n="yes">Delete</button>
          </div>`);
        els.sheetBody.onclick = (ev) => {
          const c = ev.target.closest('[data-n]');
          if (!c) return;
          if (c.dataset.n === 'yes') {
            progress.deleteNote(bookId, id);
            deleteMedia(id).catch(() => {});
            toast('Note deleted.');
          }
          closeSheet();
          rerender();
        };
      } else closeSheet();
    };
  }

  // ---------- Make my takeaways (version 9) ----------

  function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }

  function renderPoints(bookId, notes) {
    if (!els.points) return;
    const kp = progress.points(bookId);
    let html = '';
    if (kp) {
      const changedSince = notes.length !== (kp.noteCount || 0)
        || notes.some((n) => (n.updatedAt || n.createdAt || 0) > (kp.savedAt || 0));
      html = `
        <div class="points-card">
          <div class="points-head"><b>Key points</b><span class="note-meta">saved ${esc(fmtDate(kp.savedAt))}</span></div>
          <ol class="points-list">${kp.items.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>
          ${changedSince && notes.length ? '<p class="points-hint">Your notes have changed since these points were saved. Tap Make them again to include the changes.</p>' : ''}
          <div class="sheet-row">
            <button class="btn ghost center" type="button" data-kp="edit">Change points</button>
            <button class="btn ghost center" type="button" data-kp="make">Make them again</button>
          </div>
        </div>`;
    } else if (notes.length) {
      html = `
        <div class="points-card">
          <button class="btn wide" type="button" data-kp="make">✨  Make my takeaways</button>
          <p class="points-hint">Gemini reads your typed, handwritten and voice notes and picks 5 to 10 key points. You check them before they are saved.</p>
        </div>`;
    }
    if (demo && notes.length && gemini && gemini.nextAnswer) {
      const next = gemini.nextAnswer();
      const opt = (k, label) => `<button class="link-btn${next === k ? ' on' : ''}" type="button" data-kp-next="${k}">${label}</button>`;
      html += `<p class="points-hint preview-only">Preview only. Gemini's next answer: ${opt('normal', 'normal')} · ${opt('busy', 'busy')} · ${opt('limit', 'over the limit')}
        <br><button class="link-btn" type="button" data-kp="file">See how the Takeaways file looks</button></p>`;
    }
    els.points.innerHTML = html;
  }

  if (els.points) els.points.addEventListener('click', (e) => {
    if (!shownBook) return;
    const next = e.target.closest('[data-kp-next]');
    if (next && gemini && gemini.setNextAnswer) { gemini.setNextAnswer(next.dataset.kpNext); rerender(); return; }
    const b = e.target.closest('[data-kp]');
    if (!b) return;
    const act = b.dataset.kp;
    if (act === 'make') makeTakeaways(shownBook);
    else if (act === 'edit') {
      const kp = progress.points(shownBook);
      if (kp) openEditor(shownBook, kp.items, '', kp.noteCount, false);
    } else if (act === 'file') {
      openSheet(`Takeaways - ${bookName(shownBook)}.txt`, `
        <pre class="file-text">${esc(takeawaysText(bookName(shownBook), progress.notes(shownBook), progress.points(shownBook)))}</pre>
        <button class="btn ghost wide center" type="button" data-n="close">Close</button>`);
      els.sheetBody.onclick = (ev) => { if (ev.target.closest('[data-n]')) closeSheet(); };
    }
  });

  function showNoKey() {
    openSheet('Set up Gemini first', `
      <p class="note-msg">Make my takeaways uses Google's Gemini with your own free key. It is the same key the video reader uses, and it stays only on this phone.</p>
      <p class="note-msg">Tap Set up Gemini and follow the steps there. Then come back to this book's Takeaways page and tap Make my takeaways again.</p>
      <button class="btn wide" type="button" data-n="setup">Set up Gemini (free)</button>
      <button class="btn ghost wide center" type="button" data-n="close">Not now</button>`);
    els.sheetBody.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      if (!b) return;
      closeSheet();
      if (b.dataset.n === 'setup' && openGeminiSetup) openGeminiSetup();
    };
  }

  function showProblem(bookId, msg, withSetup) {
    openSheet('Make my takeaways', `
      <p class="note-msg warn-msg">${esc(msg)}</p>
      <button class="btn wide" type="button" data-n="retry">Retry</button>
      ${withSetup ? '<button class="btn ghost wide" type="button" data-n="setup">Check my Gemini key</button>' : ''}
      <button class="btn ghost wide center" type="button" data-n="close">Close</button>`);
    els.sheetBody.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      if (!b) return;
      if (b.dataset.n === 'retry') { makeTakeaways(bookId); return; }
      closeSheet();
      if (b.dataset.n === 'setup' && openGeminiSetup) openGeminiSetup();
    };
  }

  function explain(bookId, err) {
    const kind = err && err.kind;
    if (kind === 'nokey') { showNoKey(); return; }
    if (kind === 'busy') showProblem(bookId, 'Gemini is busy right now. Your notes are safe. Wait a minute, then tap Retry.');
    else if (kind === 'limit') showProblem(bookId, 'Gemini\'s free limit is used up for now. Your notes are safe. Try again in a few minutes, or tomorrow if you see this again.');
    else if (kind === 'network') showProblem(bookId, 'Could not reach Gemini. Your notes are safe. Check the internet, then tap Retry.');
    else if (kind === 'key') showProblem(bookId, `${(err && err.message) || 'Google did not accept your Gemini key.'} Your notes are safe.`, true);
    else showProblem(bookId, `${(err && err.message) || 'Gemini did not answer.'} Your notes are safe. Tap Retry to try again.`);
  }

  function leftOutText(list) {
    if (!list.length) return '';
    const what = list.map((x) => `the ${x.n.type === 'ink' ? 'handwritten' : 'voice'} note on page ${x.n.page} (${x.why})`);
    return ` Left out: ${what.join(', ')}.`;
  }

  // Asks Gemini for the key points of one book, then opens them for checking.
  async function makeTakeaways(bookId) {
    const notes = progress.notes(bookId);
    if (!notes.length) { toast('Add some notes first. While reading, tap the pencil at the top.'); return; }
    if (!gemini || !gemini.hasKey()) { showNoKey(); return; }
    if (!demo && !navigator.onLine) { showProblem(bookId, 'No internet right now. Making takeaways needs internet. Your notes are safe on this device.'); return; }
    openSheet('Make my takeaways', `
      <p class="note-msg"><span class="spinner"></span> Gemini is reading your ${plural(notes.length, 'note')}. Pictures and recordings can take up to a minute…</p>
      <button class="btn ghost wide center" type="button" data-n="cancel">Cancel</button>`);
    els.sheetBody.onclick = (e) => { if (e.target.closest('[data-n="cancel"]')) closeSheet(); };
    const run = ++kpRun;
    const items = [];
    const missing = [];
    for (const n of notes) {
      if (n.type === 'text') { if ((n.text || '').trim()) items.push({ page: n.page, type: 'text', text: n.text }); continue; }
      const got = await loadMedia(n);
      if (got && got.blob) items.push({ page: n.page, type: n.type, blob: got.blob, mime: got.mime || n.mime });
      else missing.push({ n, why: n.mediaFileId ? 'needs internet to fetch it' : 'still on your other device' });
    }
    if (run !== kpRun) return;
    if (!items.length) { showProblem(bookId, `The app could not open any of these notes.${leftOutText(missing)}`); return; }
    let res;
    try {
      res = await gemini.keyPoints(bookName(bookId), items);
    } catch (err) {
      if (run !== kpRun) return;
      explain(bookId, err);
      return;
    }
    if (run !== kpRun) return;
    const left = [...missing, ...(res.leftOut || []).map((n) => ({ n, why: 'too big to send' }))];
    const info = `Gemini read ${plural(res.sent || items.length, 'note')}.${leftOutText(left)}`;
    openEditor(bookId, res.points, info, notes.length, true);
  }

  // The key points, ready to change, delete or add to, before saving.
  function openEditor(bookId, items, info, noteCount, fresh) {
    kpDraft = { bookId, items: items.slice(), noteCount, fresh, changed: false, info };
    drawEditor();
  }

  function readDraft() {
    if (!kpDraft) return;
    els.sheetBody.querySelectorAll('textarea[data-i]').forEach((ta) => { kpDraft.items[Number(ta.dataset.i)] = ta.value; });
  }

  function drawEditor(focusLast) {
    const d = kpDraft;
    openSheet(`Key points · ${bookName(d.bookId)}`, `
      ${d.info ? `<p class="note-msg">${esc(d.info)}</p>` : ''}
      <p class="note-msg">Change, delete or add points, then tap Save points.</p>
      <div class="points-edit">${d.items.map((t, i) => `
        <div class="point-row">
          <span class="point-num">${i + 1}</span>
          <textarea class="point-text" rows="2" data-i="${i}" aria-label="Point ${i + 1}">${esc(t)}</textarea>
          <button class="more" type="button" data-pdel="${i}" aria-label="Delete point ${i + 1}" title="Delete this point">✕</button>
        </div>`).join('') || '<p class="note-msg">No points left. Add one, or save to remove the key points.</p>'}</div>
      <button class="btn ghost wide center" type="button" data-n="add">+  Add a point</button>
      <div class="sheet-row">
        <button class="btn ghost center" type="button" data-n="cancel">Cancel</button>
        <button class="btn" type="button" data-n="save">Save points</button>
      </div>`);
    if (focusLast) {
      const all = els.sheetBody.querySelectorAll('textarea[data-i]');
      if (all.length) setTimeout(() => all[all.length - 1].focus(), 50);
    }
    els.sheetBody.oninput = () => { if (kpDraft) kpDraft.changed = true; };
    els.sheetBody.onclick = (e) => {
      if (!kpDraft) return;
      const del = e.target.closest('[data-pdel]');
      if (del) { readDraft(); kpDraft.items.splice(Number(del.dataset.pdel), 1); kpDraft.changed = true; drawEditor(); return; }
      const b = e.target.closest('[data-n]');
      if (!b) return;
      const act = b.dataset.n;
      if (act === 'add') { readDraft(); kpDraft.items.push(''); kpDraft.changed = true; drawEditor(true); return; }
      if (act === 'cancel') {
        readDraft();
        if (!kpDraft.fresh && !kpDraft.changed) { closeSheet(); return; }
        askDraft(kpDraft.fresh ? 'Throw away these new key points?' : 'Throw away your changes?',
          kpDraft.fresh ? 'Your notes and any key points you saved before stay as they are.' : 'The key points you saved before stay as they are.',
          'Throw away', () => closeSheet());
        return;
      }
      if (act === 'save') {
        readDraft();
        const clean = kpDraft.items.map((t) => String(t || '').trim()).filter(Boolean);
        const { bookId, noteCount } = kpDraft;
        if (!clean.length) {
          if (!progress.points(bookId)) { toast('Add at least one point, or tap Cancel.'); return; }
          askDraft('Remove the key points?', 'They come off the Takeaways page and file. Your notes stay as they are.', 'Remove', () => {
            progress.savePoints(bookId, [], noteCount);
            closeSheet();
            toast('Key points removed.');
            rerender();
          });
          return;
        }
        progress.savePoints(bookId, clean, noteCount);
        closeSheet();
        toast(demo ? 'Key points saved.' : 'Key points saved. They go at the top of the Takeaways file in your Drive.', 5000);
        rerender();
      }
    };
  }

  // A question inside the sheet (the phone's pop-up boxes are not used here).
  // "Go back" returns to the points exactly as they were.
  function askDraft(title, msg, yesLabel, onYes) {
    openSheet(title, `
      <p class="note-msg">${esc(msg)}</p>
      <div class="sheet-row">
        <button class="btn ghost center" type="button" data-n="back">Go back</button>
        <button class="btn danger-solid" type="button" data-n="yes">${esc(yesLabel)}</button>
      </div>`);
    els.sheetBody.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      if (!b || !kpDraft) return;
      if (b.dataset.n === 'yes') onYes();
      else drawEditor();
    };
  }

  // After "Mark as done": offer to make the key points.
  function offerAfterDone(bookId) {
    const count = progress.noteCount(bookId);
    if (!count) return false;
    const has = !!progress.points(bookId);
    openSheet('Make your takeaways?', `
      <p class="note-msg">${has
        ? `You already have key points for this book. Make them again from all ${plural(count, 'note')}?`
        : `Gemini can turn your ${plural(count, 'note')} on this book into 5 to 10 key points. You check them before they are saved.`}</p>
      <button class="btn wide" type="button" data-n="make">${has ? 'Make them again' : 'Make my takeaways'}</button>
      <button class="btn ghost wide center" type="button" data-n="later">Not now</button>`);
    els.sheetBody.onclick = (e) => {
      const b = e.target.closest('[data-n]');
      if (!b) return;
      closeSheet();
      if (b.dataset.n === 'make') { showTakeawaysScreen(bookId); makeTakeaways(bookId); }
      else toast('You can make them any time on the book\'s Takeaways page.');
    };
    return true;
  }

  // ---------- copying pictures, recordings and Takeaways files to Drive ----------

  async function syncFiles() {
    if (filesBusy || !navigator.onLine || !source.isConnected() || !source.ensureNotesFolder) return;
    filesBusy = true;
    filesError = null;
    try {
      const all = progress.allNotes();
      for (const bookId of Object.keys(all)) {
        const name = bookName(bookId);
        for (const n of Object.values(all[bookId] || {})) {
          if (n.deleted) {
            if (n.mediaFileId && !n.mediaTrashed) {
              await source.trashNoteFile(n.mediaFileId);
              progress.saveNote(bookId, { id: n.id, mediaTrashed: true });
            }
            continue;
          }
          if ((n.type === 'ink' || n.type === 'voice') && !n.mediaFileId) {
            const m = await getMedia(n.id);
            if (!m) continue; // made on the other device, which uploads it
            const folder = await source.ensureNotesFolder(bookId, name);
            const mime = m.mime || n.mime || m.blob.type;
            const fileName = mediaFileName(n, mime);
            const fileId = await source.uploadNoteFile(folder, fileName, m.blob, mime, n.id);
            progress.saveNote(bookId, { id: n.id, mediaFileId: fileId, fileName });
          }
        }
        // The readable Takeaways file, written again when the notes change.
        const live = progress.notes(bookId);
        if (live.some((n) => n.type !== 'text' && !n.fileName)) continue; // wait for uploads
        const text = takeawaysText(name, live, progress.points(bookId));
        const sig = signature(text);
        const written = readJson(TAKE_KEY, {});
        if (written[bookId] === sig) continue;
        if (!live.length && !source.knownNotesFolder(bookId)) { written[bookId] = sig; writeJson(TAKE_KEY, written); continue; }
        const folder = await source.ensureNotesFolder(bookId, name);
        const stamped = text.replace('\n\n', `\nUpdated ${fmtDateTime(Date.now())}\n\n`);
        await source.writeTakeaways(folder, bookId, name, stamped);
        const w2 = readJson(TAKE_KEY, {});
        w2[bookId] = sig;
        writeJson(TAKE_KEY, w2);
      }
    } catch (err) {
      filesError = err;
      console.warn('Notes upload failed', err);
    } finally {
      filesBusy = false;
      rerender();
    }
  }

  return {
    mountButton, show, hide, isOpen, rerender, syncFiles, closeSheet, offerAfterDone, makeTakeaways,
    sheetOpen: () => !els.sheet.hidden,
    padOpen: () => !els.pad.hidden,
    currentBook: () => shownBook,
  };
}
