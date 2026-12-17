// Settings for Awni's book reading app.
// When you change any file, raise APP_VERSION here AND CACHE in sw.js (same number),
// so phones pick up the new version.

export const APP_VERSION = '1';

// Google sign-in (public value, safe to keep in the code; it is not a secret).
export const CLIENT_ID =
  '519123132322-0p5kid70c666vd5ggslc5o12a0k4vces.apps.googleusercontent.com';

// The "Books" folder in Google Drive that holds the reading list.
export const BOOKS_FOLDER_ID = '11LNl8Xx_2kNWNV9LxdN3axhdUZGN66ZW';

// drive.readonly: list and download the PDFs (the app never changes your books).
// drive.appdata: keep one small hidden file with your pages and done books,
// so the phone and the computer stay in step.
export const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.appdata',
].join(' ');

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
