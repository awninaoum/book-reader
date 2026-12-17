# My Books (Awni's reading app)

A simple web app that lists the PDF books in your Google Drive "Books" folder,
opens each one at the page you stopped, and keeps a Done list. Works offline.

## Files
- index.html, styles.css: the screens
- app.js: what the screens do
- drive.js: Google sign-in and reading the Books folder
- progress.js: pages and Done books, synced through one small hidden Drive file
- storage.js: books saved on the device for offline reading
- reader.js: shows PDF pages (PDF.js is inside vendor/pdfjs)
- notes.js: empty place for step two (notes and takeaways)
- demo.js + demo/: sample books for the preview
- config.js: Client ID, Books folder id, version number
- sw.js, manifest.json, icons/: make it install and work offline

## When something changes
Raise APP_VERSION in config.js and CACHE in sw.js to the same next number
(for example 1 -> 2), then upload the files again.
