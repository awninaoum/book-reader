# My Books (Awni's reading app)

A simple web app for the PDF books in your Google Drive "Books" folder.
You choose the books for your reading list (Add books), each opens at the page
you stopped, and there is a Done list. Each book can have notes (typed,
handwritten or voice) on a Takeaways page; they are kept in a visible
"Book notes" folder in your Drive. Works offline.

## Files
- index.html, styles.css: the screens
- app.js: what the screens do
- drive.js: Google sign-in and reading the Books folder
- progress.js: your reading list, pages, Done books and notes, synced through one small hidden Drive file
- storage.js: books saved on the device for offline reading
- reader.js: shows PDF pages (PDF.js is inside vendor/pdfjs)
- notes.js: notes for each book, the Takeaways page, and copying notes to the Book notes folder
- demo.js + demo/: sample books for the preview
- config.js: Client ID, Books folder id, version number
- sw.js, manifest.json, icons/: make it install and work offline

## When something changes
Raise APP_VERSION in config.js and CACHE in sw.js to the same next number
(for example 1 -> 2), then upload the files again.
