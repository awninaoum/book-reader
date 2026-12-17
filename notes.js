// Notes per book: STEP TWO (not built yet).
//
// The plan agreed with Awni:
// - While reading, add a note on the current page: typed text, handwriting, or voice.
// - Each note keeps its book and page, so tapping it later opens that page.
// - Each book gets a Takeaways page that collects its notes into a summary.
//
// Where it will plug in (already prepared):
// - The reader's top bar has an empty spot: <div id="notes-slot"> in index.html.
// - The synced progress file has a "notes" section, kept as-is until then:
//     notes: { [bookId]: [ { id, page, type: 'text'|'ink'|'voice', text, mediaId, createdAt, updatedAt } ] }
// - The phone database has a "notes-media" store for handwriting pictures and voice clips.
// - Each book row can later get a "Takeaways" link.

export const NOTES_ENABLED = false;

// Called by the reader each time a book opens. Does nothing until step two.
export function mountNotes(slotEl, context) {
  if (!NOTES_ENABLED || !slotEl) return;
  // Step two: add the "Add note" button here. context = { bookId, getPage() }.
  void context;
}
