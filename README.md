# My Books (Awni's reading app)

A simple web app for the PDF books in your Google Drive "Books" folder.
You choose the books for your reading list (Add books), each opens at the page
you stopped, and there is a Done list. Each book can have notes (typed,
handwritten or voice) on a Takeaways page; they are kept in a visible
"Book notes" folder in your Drive. When you mark a book as done, its file moves
to a "Read" folder inside Books (and back if you read it again), and it stays on
the Read books list with the dates you started and finished it. That list is
also saved as "Read books.txt" in the Book notes folder. Works offline.

Version 5 adds books from outside Drive. Once installed on Android, the app is
in the phone's Share menu: share a YouTube video, a link or some text, or type a
book name under "Find a book". The app shows the book it thinks you mean, and
you confirm it. Then it looks for a free, legal copy (Internet Archive / Open
Library, Project Gutenberg only). A free PDF is saved to Books > "New books" and
put on your reading list; otherwise the book goes on the Wish list (synced like
the rest), with links to borrow or buy it. A PDF shared from WhatsApp is saved
to Books > "New books" too. Shares wait on the phone until there is internet.

## Files
- index.html, styles.css: the screens
- app.js: what the screens do
- drive.js: Google sign-in, reading the Books folder, moving finished books to Read, saving new PDFs to New books
- progress.js: your reading list, pages, Done books, Read books history and notes, synced through one small hidden Drive file
- storage.js: books saved on the device for offline reading
- reader.js: shows PDF pages (PDF.js is inside vendor/pdfjs)
- finder.js: works out the book from a link, video title or name, and looks for a free legal copy
- adding.js: Find a book, shared PDFs, and the Wish list
- notes.js: notes for each book, the Takeaways page, and copying notes to the Book notes folder
- demo.js + demo/: sample books for the preview
- config.js: Client ID, Books folder id, version number
- sw.js, manifest.json, icons/: make it install, work offline and appear in the Share menu

## When something changes
Raise APP_VERSION in config.js and CACHE in sw.js to the same next number
(for example 1 -> 2), then upload the files again.
