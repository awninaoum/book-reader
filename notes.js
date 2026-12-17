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

// The readable file that goes in the book's Drive folder.
export function takeawaysText(name, notes) {
  const lines = [
    `Takeaways - ${name}`,
    '',
    'These are your notes from the My Books app, in page order.',
    'The app writes this file. To add or change a note, use the app.',
    '',
  ];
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
  const { progress, source, demo, toast, bookName, openAtPage, showTakeawaysScreen, onScreenBack, keyPrefix } = opts;
  const TAKE_KEY = `${keyPrefix}.takeawaysWritten`;
  const $ = (id) => document.getElementById(id);
  const els = {
    screen: $('notes-screen'), back: $('notes-back'), book: $('notes-book'), info: $('notes-info'),
    list: $('notes-list'), openBook: $('notes-open-book'),
    sheet: $('note-sheet'), sheetTitle: $('note-sheet-title'), sheetBody: $('note-sheet-body'),
    pad: $('ink-pad'), padTitle: $('ink-title'), canvas: $('ink-canvas'),
    padCancel: $('ink-cancel'), padUndo: $('ink-undo'), padClear: $('ink-clear'), padSave: $('ink-save'),
  };

  let shownBook = null; // book whose Takeaways page is open
  const urls = []; // object URLs to free when the page is drawn again
  let filesBusy = false;
  let filesError = null;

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
    els.sheet.hidden = true;
    els.sheetBody.innerHTML = '';
  }

  els.sheet.addEventListener('click', (e) => { if (e.target === els.sheet) closeSheet(); });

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

  async function fillMedia(bookId, n) {
    let got = null;
    try { got = await getMedia(n.id); } catch (_) {}
    if (!got && n.mediaFileId && navigator.onLine && source.isConnected() && source.downloadNoteFile) {
      try {
        const blob = await source.downloadNoteFile(n.mediaFileId);
        await saveMedia(n.id, blob, n.mime || blob.type);
        got = { blob, mime: n.mime || blob.type };
      } catch (_) { got = null; }
    }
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
        const text = takeawaysText(name, live);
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
    mountButton, show, hide, isOpen, rerender, syncFiles, closeSheet,
    sheetOpen: () => !els.sheet.hidden,
    padOpen: () => !els.pad.hidden,
    currentBook: () => shownBook,
  };
}
