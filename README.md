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

Version 6 reads videos about several books. With your own free Gemini key
(Google AI Studio, set up under Find a book > Video reader), a shared YouTube
video is sent to Google's Gemini, which lists the books the video names; you
tick the ones you want and the app adds them all. The key is kept only on that
phone (never in this repository and never synced). Without a key, the app asks
Claude for you or lets you type the names, one per line, or share a list of
books as text. The app no longer shows a guess that does not match what was
searched.

Version 7: before looking for a free copy, the app checks your own Google Drive
for the book (Google reads the text inside PDFs, so it finds the title and the
author inside the files; scanned PDFs match by file name only). A file in Books
goes straight on your reading list; a file elsewhere in Drive can be copied to
Books > "New books" with one tap (the original stays where it is). Ticked books
are added in the background: you can use other screens, a line on My books
shows "Adding 4 of 10", and after the phone pauses the app it carries on when
you open it again. Also: Select all on the tick list, the original book before
summaries and study guides, a "Not this book" button and a ✕ in the search box.

Version 8: when a typed search finds nothing close (for example "atomic habts"),
the app shows "Did you mean Atomic Habits?" with one tap to search that. With a
Gemini key, Gemini fixes the spelling (only the typed words are sent); without
one, or if Gemini fails, Google Books' search suggests a close title.

Version 9: "Make my takeaways". On a book's Takeaways page (and when you tap
Mark as done) the app sends that book's notes to Gemini with your own key:
typed notes as text, handwritten notes as their pictures, and voice notes as
their recordings (turned into small WAV files first). Gemini gives back 5 to 10
short key points; you change, delete or add points, then save. Saved points are
kept in the app (synced with the notes) and written at the top of
"Takeaways - <book>.txt", with all your notes still under them. Without a key the
app explains how to add one; if Gemini is busy or over its free limit, it says
so and offers Retry. Nothing is saved until you tap Save points.

Version 10: the screen stays on while a book is open (the phone's Screen Wake
Lock), however long you stay on one page. On My books and the other screens the
phone uses its normal screen timeout again. The phone drops the lock when you
leave the app, so it is asked for again when you come back to the book. To turn
it off, tap ⋯ in the reader and "Keep screen on: On" (saved on that phone). If
the browser does not support it, nothing changes and the option is not shown.

## Files
- index.html, styles.css: the screens
- app.js: what the screens do
- drive.js: Google sign-in, reading the Books folder, moving finished books to Read, saving new PDFs to New books
- progress.js: your reading list, pages, Done books, Read books history and notes, synced through one small hidden Drive file
- storage.js: books saved on the device for offline reading
- reader.js: shows PDF pages (PDF.js is inside vendor/pdfjs)
- finder.js: works out the book from a link, video title or name, and looks for a free legal copy
- adding.js: Find a book, shared PDFs, the Wish list, and lists of books
- gemini.js: asks Google's Gemini which books a YouTube video names (your own key, kept on the phone)
- notes.js: notes for each book, the Takeaways page, and copying notes to the Book notes folder
- demo.js + demo/: sample books for the preview
- config.js: Client ID, Books folder id, version number
- sw.js, manifest.json, icons/: make it install, work offline and appear in the Share menu

## When something changes
Raise APP_VERSION in config.js and CACHE in sw.js to the same next number
(for example 1 -> 2), then upload the files again.
