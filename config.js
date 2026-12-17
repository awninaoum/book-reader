// Settings for Awni's book reading app.
// When you change any file, raise APP_VERSION here AND CACHE in sw.js (same number),
// so phones pick up the new version.

export const APP_VERSION = '3';

// Google sign-in (public value, safe to keep in the code; it is not a secret).
export const CLIENT_ID =
  '519123132322-0p5kid70c666vd5ggslc5o12a0k4vces.apps.googleusercontent.com';

// The "Books" folder in Google Drive that holds the reading list.
export const BOOKS_FOLDER_ID = '11LNl8Xx_2kNWNV9LxdN3axhdUZGN66ZW';

// drive.readonly: list and download the PDFs (the app never changes your books).
// drive.appdata: keep one small hidden file with your pages, done books and notes,
// so the phone and the computer stay in step.
// drive.file: make the visible "Book notes" folder and its files. With this
// permission the app can only see and change the files it made itself.
export const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
  'https://www.googleapis.com/auth/drive.file',
].join(' ');

// Raise this when SCOPES change, so Google asks once more for the new permission.
export const SCOPE_VERSION = 2;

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
