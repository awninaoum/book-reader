// Keeps the app working without internet.
// When you change any file, raise CACHE here AND APP_VERSION in config.js (same number).
const CACHE = 'books-v10';
// Shared PDFs wait here until the app saves them to Drive (not cleared by updates).
const SHARES = 'book-shares';

const PRECACHE = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './config.js',
  './drive.js',
  './demo.js',
  './storage.js',
  './progress.js',
  './reader.js',
  './notes.js',
  './finder.js',
  './adding.js',
  './gemini.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './vendor/pdfjs/pdf.min.mjs',
  './vendor/pdfjs/pdf.worker.min.mjs',
  './vendor/pdfjs/standard_fonts/FoxitDingbats.pfb',
  './vendor/pdfjs/standard_fonts/FoxitFixed.pfb',
  './vendor/pdfjs/standard_fonts/FoxitFixedBold.pfb',
  './vendor/pdfjs/standard_fonts/FoxitFixedBoldItalic.pfb',
  './vendor/pdfjs/standard_fonts/FoxitFixedItalic.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSerif.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSerifBold.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSerifBoldItalic.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSerifItalic.pfb',
  './vendor/pdfjs/standard_fonts/FoxitSymbol.pfb',
  './vendor/pdfjs/standard_fonts/LiberationSans-Bold.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-BoldItalic.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-Italic.ttf',
  './vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
  './vendor/pdfjs/wasm/jbig2.wasm',
  './vendor/pdfjs/wasm/jbig2_nowasm_fallback.js',
  './vendor/pdfjs/wasm/openjpeg.wasm',
  './vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js',
  './vendor/pdfjs/wasm/qcms_bg.wasm',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('books-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Something shared to the app from another app's Share menu (Android).
// PDF files are kept in the SHARES cache; the words and link go to the app in
// its address, and the app takes it from there.
async function receiveShare(request) {
  const params = new URLSearchParams({ share: '1' });
  try {
    const form = await request.formData();
    for (const k of ['title', 'text', 'url']) {
      const v = form.get(k);
      if (v) params.set(k, String(v).slice(0, 2000));
    }
    const files = form.getAll('pdf').filter((f) => f && typeof f === 'object' && f.size);
    if (files.length) {
      const cache = await caches.open(SHARES);
      const ids = [];
      for (const f of files.slice(0, 10)) {
        const id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        await cache.put(new Request(`./shared/${id}`), new Response(f, {
          headers: {
            'Content-Type': f.type || 'application/pdf',
            'X-File-Name': encodeURIComponent(f.name || 'Shared book.pdf'),
            'X-Shared-At': String(Date.now()),
          },
        }));
        ids.push(id);
      }
      params.set('files', ids.join(','));
    }
  } catch (_) {
    params.set('error', '1');
  }
  return Response.redirect(`./?${params}`, 303);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-target')) {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;
  // Google sign-in and Drive always go straight to the internet.
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    // Opening the app: use the saved copy, so it starts even with no internet.
    event.respondWith(caches.match('./index.html').then((hit) => hit || fetch(req)));
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      });
    })
  );
});
