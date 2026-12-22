# Learning and writing

## Learn by question

**Learn and write → Learn by question.** You type a question ("how are attachment and anxiety connected?") and get a **reading path** through your own pages: which concepts to start with and in what order.

| Level | What it does |
|---|---|
| Quick | Local, with no AI and no cost. Orders by words and links. |
| Light, Medium, Powerful | The model orders the path and explains why. The more powerful, the more expensive. |

Paths are saved; the "read" marks too. You can limit a path to chosen **areas** and topics.

## Write with the wiki

**Learn and write → Write with the wiki.** The page opens with the list of your texts. **"New text"** goes through four steps: the kind of text, the topic, what goes in, and the volume and style. The program writes the text using only your sources.

- **What goes in.** In a big area a general topic touches so many sources that the text spreads thin. Choose the areas and the topics, and for precision click in the **graph** the pages the text must rest on (or find them by title in the list next to it). An included book brings its chapters; an included concept, person or topic brings the sources and chapters it cites, so that the text can cite them. "Add the linked pages" adds the neighbours of what you chose.
- **Volume and style.** The length, the creativity and a few **sample sentences** of your own: the AI follows their tone and rhythm without copying them.
- **Your own kinds of text.** Under **Settings → Kinds of text** you create and change kinds of your own (for example "Case study"): a name, a short description, the kind it starts from, the sections (one per line, or none for a free structure), whether they are compulsory, the language and the usual creativity. They appear in the first step next to the five kinds below.

| Kind of text | What you get |
|---|---|
| Scientific article | Abstract, keywords, introduction, theoretical framework, analysis, discussion, conclusion and an **APA 7 bibliography**. |
| Essay | One line of thought, counterarguments and a clear position; APA 7 citations and a bibliography. |
| Popular science | Lively language for a wide audience, terms explained, fewer citations and a bibliography. |
| Literature review | Who claims what, by theme; a table of the positions, gaps and a bibliography. |
| Fiction | A short story with characters and a plot built on the ideas of the library; no citations in the text, the sources are listed at the end under "Based on". |

- **Quick draft**: from a template, with no AI, for every kind of text. An essay gets an introduction, a thesis, an antithesis (taken from the contradictions and comparisons in your library) and a conclusion; a popular science article gets a lead and a section per concept; a review gets themes and a table of positions; a story gets an outline (setting, characters, conflict, turning point, ending) with `[Fill in: ...]` marks for what only you can write.
- **With the AI** on three levels.
- **Creativity** from 1 to 5 (strict, restrained, balanced, free, bold): it changes the language and the interpretation, not the facts. At every level the facts and the citations come only from the library; in fiction the level also sets how freely the plot and the characters are invented. Claude Code receives it as an instruction; a model through an API also gets it as the temperature of the request.
- **Blank document**: asks for a title and a **file name** (made from the title, in Latin letters, unless you write your own) and opens a text that you write yourself.

### The editor

- While you write, the menu of the library is hidden. **"Back"** at the top left saves and returns to the list of texts.
- **Everything is saved by itself**, a moment after each change (Ctrl+S saves at once). A version goes to the history at most every 10 minutes while you type, and every time you press Ctrl+S.
- **The outline** on the left lists the headings, as in Word or Google Docs: a click goes to the heading, and the one you are reading is marked. The button next to "Back" hides it or shows it.
- **The title** changes when you click it. **The file name** changes from the line under the title; the history and the reviews of the text move with it.
- **Help from the AI** (the round button at the bottom right) opens a panel on the right: kind of text, level, creativity and **what the model uses**: the areas, the topics and the pages chosen in the graph. You can change them at any time; the scope is kept with the text, so you see the same one next time. Below them are the sources cited so far.
- **Links** (the button in the top bar) opens a panel on the right with the links of the text with the library **at this moment**. It follows the text while you write and calls no model. The **list** shows the cited sources (how often, which pages and in which part of the text), the chapter the cited pages fall in, citations with no source in the library or no entry in the bibliography, bibliography entries the text does not cite, the concepts, people and topics named in the text (with the cited sources they rest on), and the pages chosen in the graph: whether the text uses them yet. The **graph** shows the same with the text in the middle: a solid line is a citation, a dashed one a mention, a dotted one shows that a concept rests on a cited source. Click a point to see where it is in the text. "To the place" goes to the paragraph (in "Editing" it selects the citation itself), and clicking again moves to the next place. The name of a page opens it in a new tab, so you stay in the text.
- **Paragraph by paragraph** (in "Preview"): point at a paragraph (on a phone, tap it) and choose: change it by hand, rewrite it with the AI (optionally with a direction, e.g. "shorter, with an example"), add a paragraph after it (you write it or the AI does) or remove it. "Add a paragraph at the beginning" puts a first paragraph right after the title.
- **Continue the text**: adds new text at the end (in a scientific article, before "Conclusion") and completes the bibliography.
- **Review with the wiki**: the AI reviews the whole text as an editor and a reviewer would, following the skill `wiki-review`. It checks every citation against the page in the original (the printed page is turned into the PDF page through `page_offset`), corrects APA 7 (chapters in edited books, "et al.", translations, secondary citations), supports unsupported claims from the library, adds counterpoints and makes the sentences read naturally. It invents nothing: what only you know (period, participants, consent) is marked `[FILL IN: …]`. "Correct the text" puts the corrected text in the editor without saving; "Report only" leaves the text unchanged and gives an assessment. The report also has an "Automatic check" (word count, sentence length, citations without a bibliography entry and entries without a citation) and is kept in `drafts/.reviews/`. To review a finished text from elsewhere (for example an article from Word): "Blank document", then "Editing", and paste the text.
- The new text from the AI is highlighted and saved like any other change; **"Undo"** takes back the latest changes one at a time.

Drafts are in the `drafts/` folder and can be edited freely; every version is kept in `drafts/.history/` and deleted ones are in `drafts/.trash/`. Citations to printed pages come from the book's `page_offset`. The bibliography fills itself from the citations; by hand it can only be edited.

## Advice for a thesis or an article

The text is a draft for thinking, not finished work. Check every citation in the original (p. N opens the exact page) and rephrase it in your own words. "Review with the wiki" helps with the checking but does not replace it: read the report and fill in every `[FILL IN: …]`.

Next: [Areas, collections, fixes](#/docs/organize).
