# BookShelf

A local, offline PDF reader for Windows. Keep a personal library, track how far
you've read in each book, bookmark pages, and take notes — all stored as plain
files on your own machine.

## Features
- **Library main screen** — a scrollable grid of your books with cover
  thumbnails and a reading-progress bar. Add more PDFs any time.
- **Self-contained** — each PDF you add is *copied* into the app's own folder, so
  your shelf doesn't break if you move the original.
- **Reading progress** — every book remembers the last page you were on.
- **Bookmarks** — star any page and jump back to it from the dropdown.
- **Per-page notes** — a notes box under each page, saved automatically.
- **Notes section** — every book's notes live in a single `.txt` file you can
  open and edit in Notepad (or anything). Edits made on disk flow back into the
  app the next time the window is focused.

## Run it
```
npm install
npm start
```

## Build a portable .exe
```
npm run build
```
The portable executable is written to `dist/`.

## Where your data lives
- **Development (`npm start`):** the `data/` folder next to the app.
- **Packaged build:** `Documents/BookShelf/`.

```
<data>/
  library.json     # your books + progress + bookmarks
  library/         # the copied PDF files
  notes/           # one .txt per book (editable anywhere)
  thumbs/          # cached cover thumbnails
```

## Notes file format
Each book's notes file is plain text, split by page markers:

```
### Page 1
my note for the first page

### Page 12
something to remember here
```

The per-page box edits the section for the page you're on; the **Notes** tab
shows the whole file. You can edit the `.txt` directly — just keep the
`### Page N` headers and your notes stay matched to the right pages.
```
```
