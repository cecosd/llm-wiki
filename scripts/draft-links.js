// The links between a text from "Write with the wiki" and the library, at the moment they are asked for.
//
// Without a model and without saving anything: the text is read as it is in the editor.
//  - works: every cited work (Author, year, p. N) with the source page it rests on, the chapters of the cited pages
//    (the printed page plus the page_offset of the book gives the PDF page, which falls in the "pages" of a chapter)
//    and the places in the text where it is cited; a citation with no page in the library is "unresolved";
//  - bibOnly: entries of the bibliography that the text does not cite (a literary text has only these);
//  - mentions: concepts, people and topics of the library whose title or other spelling (aliases) appears in the text,
//    with the cited sources they rest on;
//  - picked: the pages chosen in the graph for the text and whether the text really uses them;
//  - graph: the same as points and lines, with the text in the middle.
import { extractLinks } from './lib.js';
import { citationsOf, splitAny, sourceFor, offsetOf, entryKey, entryYears } from './review.js';

const SPECIAL = new Set(['index', 'log', 'overview']);
const MENTION_TYPES = new Set(['concept', 'entity', 'topic']);
const MAX_MENTIONS = 80;
const MAX_PLACES = 30;
const fold = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const titleOf = (p) => String(p.data.title || p.slug);
const brief = (p) => (p ? { slug: p.slug, title: titleOf(p), type: p.data.type || 'other' } : null);
const bookSlug = (p) => extractLinks(String(p?.data?.book || ''))[0] || null;

/** The PDF range of a chapter from its "pages" field ("47-66", "47–66", "47") */
function rangeOf(ch) {
  const m = String(ch.data.pages ?? '').match(/(\d+)\s*(?:[-–]\s*(\d+))?/);
  return m ? [Number(m[1]), Number(m[2] || m[1])] : null;
}

/** The headings of the text with their place, to say in which part a citation stands */
function headingsOf(md) {
  const out = [];
  for (const m of md.matchAll(/^(#{2,4})[ \t]+(.+)$/gm)) out.push({ at: m.index, text: m[2].replace(/[*_`]/g, '').trim() });
  return out;
}
const sectionAt = (heads, at) => { let s = null; for (const h of heads) { if (h.at > at) break; s = h.text; } return s; };

// ---------- Mentions: the words of a title in the text, with endings allowed (ентропия, ентропията) ----------
const tokensOf = (s) => [...String(s).matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ w: fold(m[0]), at: m.index, len: m[0].length }));
/** One word of a name matches a word of the text, also with an ending of up to four letters */
function wordHit(t, w) {
  if (t === w) return true;
  if (w.length < 4) return false;
  return t.startsWith(w.slice(0, Math.max(4, w.length - 2))) && t.length <= w.length + 4;
}
/** The names of a page to look for: the title, the aliases and for a person the surname */
function namesOf(p) {
  const all = [titleOf(p), ...[].concat(p.data.aliases || []).map(String)];
  if (p.data.type === 'entity' && (!p.data.kind || p.data.kind === 'person')) {
    const t = titleOf(p);
    if (t.includes(',')) all.push(t.split(',')[0]);
    else { const w = t.trim().split(/\s+/); if (w.length >= 2 && w.length <= 3) all.push(w[w.length - 1]); }
  }
  const out = new Map();
  for (const n of all) {
    const words = tokensOf(n.replace(/\([^)]*\)/g, ' ')).map((x) => x.w);
    if (!words.length || words.length > 5) continue;
    if (words.length === 1 && words[0].length < 5) continue; // short single words would be found everywhere
    out.set(words.join(' '), words);
  }
  return [...out.values()];
}

function findMentions(main, pages) {
  const toks = tokensOf(main);
  const byStart = new Map();
  toks.forEach((t, i) => { const k = t.w.slice(0, 4); (byStart.get(k) || byStart.set(k, []).get(k)).push(i); });
  const out = [];
  for (const p of pages) {
    if (!MENTION_TYPES.has(p.data.type) || SPECIAL.has(p.slug)) continue;
    const places = new Map();
    for (const words of namesOf(p)) {
      for (const i of byStart.get(words[0].slice(0, 4)) || []) {
        if (!words.every((w, j) => toks[i + j] && wordHit(toks[i + j].w, w))) continue;
        const last = toks[i + words.length - 1];
        places.set(toks[i].at, { at: toks[i].at, len: last.at + last.len - toks[i].at });
      }
    }
    if (places.size) out.push({ page: p, places: [...places.values()].sort((a, b) => a.at - b.at) });
  }
  return out.sort((a, b) => b.places.length - a.places.length || titleOf(a.page).localeCompare(titleOf(b.page))).slice(0, MAX_MENTIONS);
}

/**
 * The links of a text with the library.
 * @param {string} md the text (Markdown) as it is in the editor
 * @param {{pages: object[], edges: string[][]}} ctx the snapshot of the wiki
 * @param {{picked?: string[], recorded?: string[], title?: string}} opts the pages chosen in the graph and the sources recorded when the text was written
 */
export function draftLinks(md, ctx, { picked = [], recorded = [], title = '' } = {}) {
  md = String(md || '');
  const pages = ctx.pages, bySlug = new Map(pages.map((p) => [p.slug, p]));
  const out = new Map(); // the links of every page: from the edges of the snapshot
  for (const [a, b] of ctx.edges || []) (out.get(a) || out.set(a, new Set()).get(a)).add(b);
  const chaptersOf = new Map();
  for (const p of pages) if (p.data.type === 'chapter') { const b = bookSlug(p); if (b) (chaptersOf.get(b) || chaptersOf.set(b, []).get(b)).push(p); }
  const heads = headingsOf(md);
  const { main, entries } = splitAny(md);

  // 1) The cited works
  const works = new Map();
  for (const c of citationsOf(md)) {
    const k = `${c.key}|${c.years.join('/')}`;
    let w = works.get(k);
    if (!w) {
      const src = sourceFor(c, pages, bySlug);
      w = { id: 'w:' + k, key: c.key, years: c.years, label: `${c.who}, ${c.years.join('/')}`, count: 0, pages: [], places: [], sections: [], secondary: !!c.secondary, src, chapters: new Map() };
      works.set(k, w);
    }
    w.count++;
    if (!c.secondary) w.secondary = false;
    if (w.places.length < MAX_PLACES) w.places.push({ at: c.at, len: c.len });
    const sec = sectionAt(heads, c.at);
    if (sec && !w.sections.includes(sec)) w.sections.push(sec);
    for (const n of c.pages) if (!w.pages.includes(n)) w.pages.push(n);
    // the chapter of every cited page: printed page + page_offset = the PDF page of the markers
    if (w.src) {
      if (w.src.page.data.type === 'chapter') w.chapters.set(w.src.page.slug, { ch: w.src.page, pages: [] });
      else {
        const off = offsetOf(w.src.file) ?? 0;
        for (const n of c.pages) {
          const ch = (chaptersOf.get(w.src.page.slug) || []).find((x) => { const r = rangeOf(x); return r && n + off >= r[0] && n + off <= r[1]; });
          if (!ch) continue;
          const e = w.chapters.get(ch.slug) || w.chapters.set(ch.slug, { ch, pages: [] }).get(ch.slug);
          if (!e.pages.includes(n)) e.pages.push(n);
        }
      }
    }
  }
  const workList = [...works.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).map((w) => {
    const book = w.src && (w.src.page.data.type === 'chapter' ? bySlug.get(bookSlug(w.src.page)) || null : w.src.page);
    return {
      id: w.id, label: w.label, count: w.count, pages: w.pages.sort((a, b) => a - b), places: w.places, sections: w.sections, secondary: w.secondary,
      source: brief(book || w.src?.page), page: brief(w.src?.page), others: (w.src?.others || []).map(brief),
      chapters: [...w.chapters.values()].map(({ ch, pages: pg }) => ({ ...brief(ch), pages: pg.sort((a, b) => a - b) })),
      inBib: entries.some((e) => entryKey(e) === w.key && w.years.some((y) => entryYears(e).includes(y))),
    };
  });
  // what the text cites: the source pages and their chapters (a chapter also means its book)
  const cited = new Set();
  for (const w of workList) { if (w.source) cited.add(w.source.slug); if (w.page) cited.add(w.page.slug); for (const c of w.chapters) cited.add(c.slug); }

  // 2) The bibliography without a citation in the text
  const bibOnly = [];
  for (const e of entries) {
    const key = entryKey(e), years = entryYears(e);
    if (!key || [...works.values()].some((w) => w.key === key && years.some((y) => w.years.includes(y)))) continue;
    const src = years.length ? sourceFor({ key, years }, pages, bySlug) : null;
    bibOnly.push({ text: e.replace(/\s+/g, ' ').slice(0, 220), source: brief(src?.page) });
  }
  // the sources recorded when the text was written (a literary text cites nothing in the text)
  const listed = new Set([...cited, ...bibOnly.map((b) => b.source?.slug).filter(Boolean)]);
  const recordedList = [...new Set(recorded)].filter((s) => !listed.has(s)).map((s) => brief(bySlug.get(s)) || { slug: s, title: s, type: 'other', missing: true });

  // 3) Concepts, people and topics named in the text (only in the main part, not in the bibliography)
  const resting = (p) => {
    const set = new Set();
    for (const l of out.get(p.slug) || []) {
      const q = bySlug.get(l);
      const s = q?.data.type === 'chapter' ? bookSlug(q) : l;
      if (cited.has(l) || (s && cited.has(s))) set.add(cited.has(s) ? s : l);
    }
    return [...set];
  };
  const mentions = findMentions(main, pages).map(({ page, places }) => ({
    ...brief(page), count: places.length, places: places.slice(0, MAX_PLACES),
    sections: [...new Set(places.map((x) => sectionAt(heads, x.at)).filter(Boolean))], sources: resting(page),
  }));
  const named = new Set(mentions.map((m) => m.slug));

  // 4) The pages chosen in the graph: does the text use them?
  const pickedList = [...new Set(picked)].map((s) => {
    const p = bySlug.get(s);
    if (!p) return { slug: s, title: s, type: 'other', missing: true, use: 'missing' };
    const viaBook = p.data.type === 'chapter' && cited.has(bookSlug(p));
    const use = cited.has(s) ? 'cited' : named.has(s) ? 'named' : viaBook || resting(p).length ? 'through' : 'unused';
    return { ...brief(p), use, sources: use === 'through' ? (viaBook ? [bookSlug(p)] : resting(p)) : [] };
  });

  // 5) The graph: the text in the middle
  const nodes = new Map(), edges = new Map();
  const node = (id, n) => { const cur = nodes.get(id); if (!cur) nodes.set(id, { id, ...n }); else cur.weight = Math.max(cur.weight || 0, n.weight || 0); return id; };
  const edge = (a, b, kind) => { if (a === b) return; const k = a < b ? `${a}\n${b}` : `${b}\n${a}`; if (!edges.has(k) || kind !== 'wiki') edges.set(k, [a, b, kind]); };
  const TEXT = '§text';
  node(TEXT, { title: title || md.match(/^#\s+(.+)$/m)?.[1]?.trim() || '', type: 'text', role: 'text', weight: 0 });
  for (const w of workList) {
    if (!w.source) { edge(TEXT, node(w.id, { title: w.label, type: 'missing', role: 'missing', weight: w.count }), 'cite'); continue; }
    edge(TEXT, node(w.source.slug, { title: w.source.title, type: w.source.type, role: 'cited', weight: w.count }), 'cite');
    for (const c of w.chapters) edge(w.source.slug, node(c.slug, { title: c.title, type: 'chapter', role: 'chapter', weight: c.pages.length }), 'part');
  }
  for (const b of bibOnly) if (b.source) edge(TEXT, node(b.source.slug, { title: b.source.title, type: b.source.type, role: 'bib', weight: 1 }), 'bib');
  for (const r of recordedList) if (!r.missing) edge(TEXT, node(r.slug, { title: r.title, type: r.type, role: 'bib', weight: 1 }), 'bib');
  for (const m of mentions) {
    edge(TEXT, node(m.slug, { title: m.title, type: m.type, role: 'named', weight: m.count }), 'name');
    for (const s of m.sources) if (nodes.has(s)) edge(m.slug, s, 'rests');
  }
  for (const p of pickedList) if (!p.missing && !nodes.has(p.slug)) node(p.slug, { title: p.title, type: p.type, role: 'unused', weight: 0 });
  for (const p of pickedList) for (const s of p.sources || []) if (nodes.has(s)) edge(p.slug, s, 'rests');
  // the links of the wiki between the points on the screen
  for (const id of nodes.keys()) for (const l of out.get(id) || []) if (nodes.has(l)) edge(id, l, 'wiki');
  const pickedSet = new Set(pickedList.map((p) => p.slug));
  for (const n of nodes.values()) n.picked = pickedSet.has(n.id);

  return {
    works: workList, bibOnly, recorded: recordedList, mentions, picked: pickedList,
    graph: { nodes: [...nodes.values()], edges: [...edges.values()] },
    stats: {
      citations: workList.reduce((a, w) => a + w.count, 0), works: workList.length,
      sources: new Set(workList.map((w) => w.source?.slug).filter(Boolean)).size,
      chapters: new Set(workList.flatMap((w) => w.chapters.map((c) => c.slug))).size,
      unresolved: workList.filter((w) => !w.source).length, mentions: mentions.length,
      picked: pickedList.length, pickedUsed: pickedList.filter((p) => p.use !== 'unused' && p.use !== 'missing').length,
    },
  };
}
