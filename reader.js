// Shows one PDF page at a time with PDF.js (kept inside the app, so it works offline).

import * as pdfjsLib from './vendor/pdfjs/pdf.min.mjs';

const base = new URL('./vendor/pdfjs/', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';

const MAX_CANVAS_PIXELS = 16 * 1024 * 1024; // keeps phones from running out of memory

export class PdfView {
  constructor(canvas, scroller) {
    this.canvas = canvas;
    this.scroller = scroller;
    this.ctx = canvas.getContext('2d');
    this.doc = null;
    this.page = 1;
    this.zoom = 1; // 1 = page fits the screen width
    this.renderTask = null;
    this.renderSeq = 0;
  }

  get pages() { return this.doc ? this.doc.numPages : 0; }

  async open(blob) {
    await this.close();
    const data = new Uint8Array(await blob.arrayBuffer());
    const task = pdfjsLib.getDocument({
      data,
      standardFontDataUrl: base + 'standard_fonts/',
      cMapUrl: base + 'cmaps/',
      cMapPacked: true,
      wasmUrl: base + 'wasm/',
      isEvalSupported: false,
      enableXfa: false,
    });
    this.doc = await task.promise;
    return this.doc.numPages;
  }

  async close() {
    if (this.renderTask) { try { this.renderTask.cancel(); } catch (_) {} this.renderTask = null; }
    if (this.doc) { try { await this.doc.destroy(); } catch (_) {} this.doc = null; }
  }

  async show(pageNumber) {
    if (!this.doc) return;
    const n = Math.max(1, Math.min(this.pages, Math.round(pageNumber) || 1));
    this.page = n;
    const seq = ++this.renderSeq;
    if (this.renderTask) { try { this.renderTask.cancel(); } catch (_) {} }
    const page = await this.doc.getPage(n);
    if (seq !== this.renderSeq) return; // a newer page was asked for meanwhile
    const plain = page.getViewport({ scale: 1 });
    // Fit the page to the space inside the scroller (its width minus its side padding).
    const cs = getComputedStyle(this.scroller);
    const inner = this.scroller.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    const width = Math.max(200, Math.floor(inner) - 1) * this.zoom;
    const cssScale = width / plain.width;
    let pixelRatio = window.devicePixelRatio || 1;
    const pixels = plain.width * plain.height * (cssScale * pixelRatio) ** 2;
    if (pixels > MAX_CANVAS_PIXELS) pixelRatio *= Math.sqrt(MAX_CANVAS_PIXELS / pixels);
    const viewport = page.getViewport({ scale: cssScale * pixelRatio });
    // Draw on a spare canvas first, so the old page stays until the new one is ready.
    const off = document.createElement('canvas');
    off.width = Math.floor(viewport.width);
    off.height = Math.floor(viewport.height);
    const offCtx = off.getContext('2d');
    this.renderTask = page.render({ canvasContext: offCtx, canvas: off, viewport });
    try {
      await this.renderTask.promise;
    } catch (err) {
      if (err && err.name === 'RenderingCancelledException') return;
      throw err;
    }
    if (seq !== this.renderSeq) return;
    this.canvas.width = off.width;
    this.canvas.height = off.height;
    this.canvas.style.width = `${Math.floor(viewport.width / pixelRatio)}px`;
    this.canvas.style.height = `${Math.floor(viewport.height / pixelRatio)}px`;
    this.ctx.drawImage(off, 0, 0);
    off.width = off.height = 0;
    page.cleanup();
  }
}
