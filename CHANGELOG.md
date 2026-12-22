# Changelog

All notable changes are listed here, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/).
The program reads this file to show "What is new" before an update, so please keep the headings as they are:
`## [version] - date`, then `### Added`, `### Changed`, `### Fixed` and, when something may stop working for someone,
`### Breaking changes` (every item under that heading is shown in a warning box).

## [Unreleased]

### Added
- **Your texts first, then a new text step by step.** "Write with the wiki" opens with the list of your texts. "New text" goes through four steps: the kind of text, the topic, what goes in, and the volume, creativity and sample sentences.
- **Choose exactly what the text rests on.** Besides the areas and the topics, a graph shows the pages of the chosen areas: search them by title and click the ones the text must use. A chosen book brings its chapters, and a chosen concept brings the sources it cites. In a big area a general topic no longer spreads the text over hundreds of sources, and the cost estimate counts only the chosen pages.
- **Your own kinds of text.** Settings → Kinds of text: a name, a description, the kind it starts from, the sections, the language and the usual creativity. They appear next to the five kinds.
- **A file name for a blank document**, instead of "Untitled". The file name of any text can be changed later; its history and reviews move with it.
- **The links of a text with the library, at any moment.** "Links" in the top bar of the editor opens a panel with a list and a graph: the cited sources (how often, which pages, in which part of the text) and the chapters the cited pages fall in, citations with no source in the library or no entry in the bibliography, the concepts, people and topics named in the text, and whether the pages chosen in the graph are used yet. It follows the text while you write, calls no model and saves nothing; "To the place" goes to each citation or mention in turn.
- **An outline of the headings** on the left of the editor, as in Word or Google Docs: a click goes to the heading, and the one you are reading is marked.

### Changed
- **Writing without distractions.** While a text is open, the menu of the library is hidden; "Back" at the top left saves and returns to the list.
- **Saved on every change.** The text saves itself a moment after each change; a version goes to the history at most every 10 minutes, and on every Ctrl+S.
- **Help from the AI** is a round button at the bottom right that opens a panel on the right, instead of a card above the text.

### Fixed
- The toolbar of a paragraph sits above the paragraph and no longer covers its first line.

## [2.3.2] - 2026-11-22

### Added
- **Synthesis by one tag.** Next to the "Synthesis across books" button a list chooses the scope: the whole library or one tag of the concepts (the most used first, with their number). A synthesis by one tag reads far fewer pages, so it costs much less.

### Fixed
- **A realistic estimate for the synthesis.** The estimate assumed that the synthesis reads 60% of the whole wiki and re-reads all of it at every step, so in a big library it showed far too much (about $23 with Opus for 1 800 pages). It now counts what the synthesis really reads: the index, the overview, the topics and the comparisons, then only the concepts (of the chosen tag) that two or more sources cite and the chapters they cite. What is re-read from the cache at each step is limited by the context window of the model. The window before sending says how many concepts and chapters will be read, and warns when no concept has two sources, so there is nothing to compare.

## [2.3.1] - 2026-11-22

### Fixed
- **Pages open quickly in a big library.** Opening a page could wait up to a minute, because the server compared every concept, person and topic with every other one to find duplicates by spelling (about 300 000 pairs in a library of 1 800 pages) and answered nothing else meanwhile. The comparison now looks only at names that sound close, keeps its result until a name, an alias, the authors or the ignored pairs change, and runs in a separate thread, so the server keeps answering. The same 57 pairs as before are found, in 1.4 s instead of 63 s, and in about 20 ms when nothing changed.
- **The server no longer reads the whole library on every request.** A page file is read again only when it changes; the pages, links, link map, counters and the texts for searching are kept until something in `wiki/` changes. The list of pages answers "not modified" when nothing changed, instead of sending 1-2 MB again. Searching and the ranking in "Learn by question" and "Write with the wiki" use the kept texts.
- **Settings no longer stop the server.** The check of the Claude account (`claude auth status`) and the search for the `claude` program ran on every request; their answers are now kept for a while.

### Added
- **You see where a page is.** While a page opens, a line shows the stage (asking the library, reading the page, drawing it) and the seconds; when it takes long, it says that the library is busy with another task. A linked page that is not written yet shows whether it is being built right now (with the latest steps), waits in the queue, or nothing is building it. Collections show the pages listed in the index that are not written yet, with the same mark.

## [2.3.0] - 2026-11-20

### Added
- **Rooms.** The name of the library at the top of the menu is now a drop-down list of rooms: the whole library, or one area. Inside a room only its pages are seen everywhere: the menu and its counters, the collections and tags, the home page, the search (Ctrl K) and the link map; links to pages of other rooms show as plain text. "Learn by question" and "Write with the wiki" work only inside the room (its area is their limit; topics can still narrow it further). The room is remembered in this browser. The Index and the Log belong to the whole library and are hidden inside a room. If the area of the room is renamed, merged or emptied, the library steps out to the whole library. It works in the reading archive too. Nothing changes on the server or in the files.
- **Photos of pages** (`#/scan`): photos of the pages of a book, an article or another document become one source. The sheet is found on every photo and the background (a table, a tablecloth) is cut away, the perspective and the tilt of the lines are straightened, and the corners can be moved by hand. The pages become one PDF with one page per photo; the text is read by the built-in OCR, and only the pages where OCR is weak go to a model that sees images, after the estimate of the tokens and the cost. The original photos are kept in `raw/.scans/`. HEIC photos from an iPhone, which Chrome and Edge cannot open, are converted to JPEG on your computer (new package `heic-decode`, libheif in WebAssembly, no external programs).

## [2.2.0] - 2026-11-16

### Added
- **Install new versions from the app.** The start-up check shows a "New version" button with what changed and whether anything may break; one more button installs it (git fast-forward, packages when the lock file changed, then a restart). Edited program files are never overwritten without a copy in `outputs/update-backup/` and your yes.
- **Quiet start-up checks** for a new version and for a retired model. Both can be turned off in Settings -> Updates.
- **A warning when the chosen model is no longer offered** by its provider, with a link to Settings -> Model.
- **Quick drafts for every kind of text**, not only for a scientific article: an essay (introduction, thesis, antithesis, conclusion), a popular science article, a literature review (with a table of positions) and an outline for a story. They are built from the library without a model.
- **Levels of use:** Bookworm, Librarian and Keeper of the Scrolls decide how much of the menu and of the settings is shown. Everything stays reachable by its address.
- `scripts/git-setup.js`: the installers install git when it is missing and link the folder to the project repository, so that updating works for a folder that came from a ZIP too.
- Release notes: this file.

### Changed
- The setup screen and the check list no longer mention Claude Code until you have chosen a model that needs it.
- Cloud examples in the backup texts no longer name one provider.
- All comments in the code are in English.

### Fixed
- The quick draft no longer refuses kinds of text other than a scientific article.

## [2.1.0] - 2026-11-14

### Added
- Backups and sync, the installer with a window, the app in its own window, safe mode without WSL, kinds of text and creativity in "Write with the wiki", "Review with the wiki" and the `wiki-review` skill.
