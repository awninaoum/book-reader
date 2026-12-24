// Settings for Awni's book reading app.
// When you change any file, raise APP_VERSION here AND CACHE in sw.js (same number),
// so phones pick up the new version.

export const APP_VERSION = '10';

// Google sign-in (public value, safe to keep in the code; it is not a secret).
export const CLIENT_ID =
  '519123132322-0p5kid70c666vd5ggslc5o12a0k4vces.apps.googleusercontent.com';

// The "Books" folder in Google Drive that holds the reading list.
export const BOOKS_FOLDER_ID = '11LNl8Xx_2kNWNV9LxdN3axhdUZGN66ZW';

// drive: see your Drive, so the app can list and download the PDFs in Books,
// keep the "Book notes" folder, and move a book you mark as done into the
// "Read" folder inside Books (and back if you read it again). The app only
// moves books you mark as done; it never deletes a book.
// drive.appdata: keep one small hidden file with your pages, done books and notes,
// so the phone and the computer stay in step.
export const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.appdata',
].join(' ');

// Raise this when SCOPES change, so Google asks once more for the new permission.
// 2 = notes (version 3), 3 = moving finished books (version 4).
export const SCOPE_VERSION = 3;

// The folder inside Books where finished books go.
export const READ_FOLDER_NAME = 'Read';

// The folder inside Books where new books go: free copies the app finds,
// and PDFs you share to the app (from WhatsApp, for example).
export const NEW_BOOKS_FOLDER_NAME = 'New books';

// The readable list of finished books, kept in the Book notes folder.
export const READ_LIST_FILE_NAME = 'Read books.txt';

// The visible folder in My Drive that keeps your notes, one folder per book.
export const NOTES_FOLDER_NAME = 'Book notes';

export const PROGRESS_FILE_NAME = 'reading-progress.json';

// Name shown for PDFs that sit directly in the Books folder (not in a subfolder).
export const LOOSE_GROUP_NAME = 'Other books';

// Sample mode: used for the preview, and anywhere the app is not at its
// github.io address (Google sign-in only works at that address).
export function isDemoMode() {
  const params = new URLSearchParams(location.search);
  if (params.has('demo')) return params.get('demo') !== '0';
  return !location.hostname.endsWith('github.io');
}
