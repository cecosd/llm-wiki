// The local interface of the library: npm run serve -> http://localhost:4321
// Works fully offline: Vue, Tailwind, marked and the fonts are loaded from node_modules.
// Writes only to raw/inbox/ (uploading); wiki/ is written by Claude Code.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ensureStarter, today, ROOT, RAW, WIKI, OUTPUTS, rawFiles, rel, wikiPages, extractLinks, walk, sha256, loadManifest, ingestState, normRaw } from './lib.js';
import { createAgent, legacySources, PATH_LEVELS } from './agent.js';
import { askAI } from './ai.js';
import { aiConfig, aiPublic, aiSettings, saveAiConfig, setKey, PRESETS } from './providers.js';
import { listModels, modelHealth, manualList, manualAnswer, manualCancel, onManual, clipTokens, errorText } from './llm.js';
import { buildLocal, writeWithClaude, continueWithClaude, blockWithClaude, saveDraft, createBlank, listDrafts, readDraft, updateDraft, renameDraft, trashDraft, LENGTHS, isGenre, creativityOf, bibHeads } from './write.js';
import { listTextTypes, saveTextType, deleteTextType } from './text-types.js';
import { askAboutPage, planConspect, proposeChange, applyProposal, saveAnswer, proposeReplace, locateForEdit, applyManualEdit, applyParagraphDelete, applyLink, renamePage } from './improve.js';
import { fold, findDupesAsync, planMerge, applyMerge, ignorePair, normalizeAuthors } from './merge.js';
import { planMergeBook, applyMergeBook } from './merge-sources.js';
import { planRemoval, applyRemoval } from './remove.js';
import { rebuildAll } from './index.js';
import { importPaper } from './discover.js';
import { heicToJpeg, newScan, savePart, finishScan, scanRecord, scanView, ocrScan, weakPages, readWeakWithModel } from './scan.js';
import { estimate } from './estimate.js';
import { reviewWithAI, saveReport } from './review.js';
import { draftLinks } from './draft-links.js';
import { checkSetup, testAI, accountTerms } from './setup.js';
import { versionInfo, checkCode, quickCheck, installCodeUpdate, checkPackages, latestResults, runTests, testsBusy, applyUpdates, supervised, RESTART_CODE } from './updates.js';
import { readCollections, saveCollection, deleteCollection, changeList, saveMenu } from './collections.js';
import { authEnabled, isLocked, verifyPassword, setPassword, clearPassword, validPassword, hasSession, startSession, endSession, MIN_PASSWORD } from './auth.js';
import { areaMap, areaKey, listAreas, setArea, renameArea, proposeClassification, applyAssignments, scopeFilter } from './areas.js';
import { $t, pickLang, runWithLang, locales, messagesFor, hasLocale, contentLang } from './i18n.js';
import { packs, installPack, canWrite } from './content-pack.js';
import { askOutside } from './sandbox-ipc.js';
import { P, lazy, pageUnits } from './vocab.js';
import { SPECIAL, snapshot, summary, plain, excerpt, AREAS, pagesList, pagesListJson, pendingList, pageDetail, watchWiki, searchDocs, countIn, searchHits, contentStats, graphData, logEntries } from './pages-data.js';
import { NM, VENDOR } from './vendor.js';
import { writeArchive, listArchives, isArchiveName, archiveFile, deleteArchive } from './archive.js';
import { readUnits } from './reader-data.js';
import { Worker } from 'node:worker_threads';
import { listTargets, targetsView, saveTarget, deleteTarget, checkTarget, diffFile, forgetDeclined } from './sync.js';
import { rebuildIndex } from './index.js';
import { appInfo, requestMode, requestHost, requestQuit, hostsCommand, BOOT } from './app-control.js';

const PORT = Number(process.env.PORT) || 4321;
const INBOX = path.join(RAW, 'inbox');
const MAX_UPLOAD = 2 * 1024 ** 3; // 2 GB
const app = express();
let wikiChanged = () => {}; // set when the watch of wiki/ works (see the live update below)
app.use((req, res, next) => { if (req.method !== 'GET' && req.method !== 'HEAD') res.on('finish', () => wikiChanged()); next(); });

// --- Protection: only localhost (against DNS rebinding) and requests from the page itself ---
// The domain under which the library opens locally (written in the Windows hosts file). Changed with WIKI_HOST.
// .wiki is a real top-level domain: without an entry in hosts, my.wiki leads to a foreign server, which through DNS rebinding
// could read the library. So the name is accepted only if it is set explicitly or the installer wrote it
// into hosts (then .wiki-launch exists).
const WIKI_HOST = String(process.env.WIKI_HOST || (fs.existsSync(path.join(ROOT, '.wiki-launch')) ? 'my.wiki' : '')).toLowerCase();
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`, ...(WIKI_HOST ? [WIKI_HOST, `${WIKI_HOST}:${PORT}`] : [])]);
app.use((req, res, next) => runWithLang(pickLang(req), next)); // the language of the request applies to all $t() under it
app.disable('x-powered-by');
// A second protection after the HTML is sanitised: embedded code and foreign addresses do not work.
// 'unsafe-eval' is needed by the Vue templates, and 'unsafe-inline' for the Tailwind styles; embedded script stays forbidden.
const CSP = ["default-src 'self'", "script-src 'self' 'unsafe-eval'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'"].join('; ');
/** A request from another site. Opening an address on its own (a link from elsewhere) is allowed, but not embedding and fetch. */
function fromElsewhere(req) {
  const origin = req.headers.origin;
  if (origin) {
    try { if (new URL(origin).host !== req.headers.host) return true; } catch { return true; } // and 'null' from isolated pages
  }
  const site = req.headers['sec-fetch-site'];
  if (!site || site === 'same-origin' || site === 'none') return false;
  return !(req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate');
}
app.use((req, res, next) => {
  res.set({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin' });
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  if (!ALLOWED_HOSTS.has(req.headers.host)) return res.status(403).send($t('Localhost only'));
  if (fromElsewhere(req)) return res.status(403).send($t('Forbidden'));
  const isLogin = req.method === 'POST' && req.path === '/login'; // the sign-in form cannot send a header; the Origin is checked
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-library'] !== '1' && !isLogin) return res.status(403).send($t('Forbidden'));
  next();
});

// How many windows are open now. The launcher (scripts/app.js) stops the server when there are none; the answer is only a number.
app.get('/api/app/presence', (_req, res) => res.json({ clients: clients.size, boot: BOOT }));

// --- A password for the interface (optional) ---
function loginPage(req, res, failed) {
  const e = failed ? `<p style="color:#b4532a;margin:0 0 12px">${isLocked() ? $t('Too many attempts. Try again in a minute.') : $t('Wrong password.')}</p>` : '';
  res.status(failed ? 401 : 200).type('html').send(`<!doctype html><html lang="${pickLang(req)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${$t('Sign in')}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f3ec;color:#26231e;font:16px system-ui,sans-serif}form{width:min(340px,calc(100vw - 32px));padding:24px;background:#fffdf9;border:1px solid #e4dfd3;border-radius:16px;box-sizing:border-box}h1{font-size:20px;margin:0 0 16px}input,button{width:100%;box-sizing:border-box;padding:10px 12px;font:inherit;border-radius:10px}input{border:1px solid #cfc8b8;margin-bottom:12px}button{border:0;background:#2f6f62;color:#fff;cursor:pointer}@media (prefers-color-scheme:dark){body{background:#1c1b18;color:#ece7dc}form{background:#262420;border-color:#3a372f}input{background:#1c1b18;color:inherit;border-color:#4a463c}}</style></head><body><form method="post" action="/login"><h1>${$t('Sign in')}</h1>${e}<input type="password" name="password" autocomplete="current-password" aria-label="${$t('Password')}" placeholder="${$t('Password')}" autofocus required><button type="submit">${$t('Sign in')}</button></form></body></html>`);
}
app.get('/login', (req, res) => (authEnabled() && !hasSession(req) ? loginPage(req, res, false) : res.redirect('/')));
app.post('/login', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
  if (!authEnabled()) return res.redirect('/');
  if (!(await verifyPassword(req.body?.password))) return loginPage(req, res, true);
  startSession(res);
  res.redirect(303, '/');
});
app.use((req, res, next) => {
  if (!authEnabled() || hasSession(req)) return next();
  if (req.method === 'GET' && !req.path.startsWith('/api/') && req.accepts('html') && req.path === '/') return res.redirect('/login');
  res.status(401).json({ ok: false, error: $t('Sign in first.') });
});
app.post('/api/auth/password', express.json({ limit: '8kb' }), async (req, res) => {
  const { current, password } = req.body || {};
  if (authEnabled() && !(await verifyPassword(current))) return res.json({ ok: false, error: isLocked() ? $t('Too many attempts. Try again in a minute.') : $t('Wrong password.') });
  if (password === null) { clearPassword(); return res.json({ ok: true, auth: false }); }
  if (!validPassword(password)) return res.json({ ok: false, error: $t('The password must have at least {0} characters.', [MIN_PASSWORD]) });
  await setPassword(password);
  startSession(res);
  res.json({ ok: true, auth: true });
});
app.post('/api/auth/logout', (req, res) => { endSession(req, res); res.json({ ok: true }); });

// --- API ---
app.get('/api/pages', (req, res) => {
  const { json, etag } = pagesListJson();
  res.set({ ETag: etag, 'Cache-Control': 'no-cache' }); // the browser asks every time, but gets 304 when nothing changed
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.type('json').send(json);
});
app.get('/api/pending', (_req, res) => res.json(pendingList()));

app.get('/api/page/:slug', (req, res) => {
  const d = pageDetail(req.params.slug);
  if (!d) return res.status(404).json({ error: $t('There is no such page') });
  res.json(d);
});

// ---------- Reader: the text of one page of a book ----------
// readUnits is in reader-data.js (also used by the archive)

app.get('/api/reader', (req, res) => {
  const { pages } = snapshot();
  const bySlug = new Map(pages.map((x) => [x.slug, x]));
  let p = bySlug.get(String(req.query.src || ''));
  if (!p) return res.status(404).json({ error: $t('There is no such source') });
  if (p.data.type === 'chapter' && !p.data.raw_path) p = bySlug.get(extractLinks(String(p.data.book || ''))[0]) || p;
  const rawFile = p.data.raw_path ? ingestState(pages).resolve(p.data.raw_path) : null;
  if (!rawFile) return res.status(404).json({ error: $t('The original file is missing') });
  const ex = path.join(RAW, '.extracted', path.relative(RAW, rawFile) + '.md');
  if (!fs.existsSync(ex)) return res.status(404).json({ error: $t('The text has not been extracted yet (npm run extract)') });
  const u = readUnits(ex);
  const rawUrl = '/' + rel(rawFile).split('/').map(encodeURIComponent).join('/');
  const book = { slug: p.slug, title: p.data.title || p.slug, apa: p.data.apa || null, rawUrl };
  if (!u.order.length) return res.json({ book, unit: null, text: u.whole });
  const want = Number(req.query.page) || u.order[0];
  const page = u.units.has(want) ? want : u.order.reduce((best, n) => (Math.abs(n - want) < Math.abs(best - want) ? n : best), u.order[0]);
  const offset = Number(p.data.page_offset) || 0;
  // Which chapter the page falls into
  const chapter = pages.filter((x) => x.data.type === 'chapter' && extractLinks(String(x.data.book || ''))[0] === p.slug)
    .map((x) => { const [a, b] = String(x.data.pages || '').split(/[-–]/).map(Number); return { slug: x.slug, title: x.data.title || x.slug, a, b: b || a }; })
    .find((c) => c.a && page >= c.a && page <= c.b) || null;
  res.json({
    book, unit: u.unit, page, first: u.order[0], last: u.order[u.order.length - 1],
    text: u.units.get(page), printed: offset ? page - offset : null, chapter,
    pdfUrl: /\.pdf$/i.test(rawFile) && u.unit === 'стр.' ? `${rawUrl}#page=${page}` : null,
  });
});

app.get('/api/search', (req, res) => res.json(searchHits(req.query.q)));

// ---------- A learning path: question -> ordered steps (without Claude, does not use the limit) ----------
const STOP = new Set(['как', 'какво', 'какви', 'каква', 'какъв', 'защо', 'кога', 'къде', 'или', 'при', 'към', 'между', 'който', 'която', 'които', 'има', 'дали', 'като', 'най', 'със', 'във', 'ако', 'тези', 'този', 'тази', 'това', 'още', 'само', 'може', 'мога', 'искам', 'разбера', 'научa', 'уча', 'how', 'what', 'which', 'who', 'why', 'when', 'where', 'the', 'and', 'for', 'with', 'about', 'between', 'does', 'are', 'was', 'can', 'want', 'understand', 'learn', 'tell']);
const stem = (w) => (w.length > 6 ? w.slice(0, w.length - 2) : w.length > 4 ? w.slice(0, w.length - 1) : w);
// The stages of the path: a function, so that they follow the language of the request. The name is not "stages", because the handlers use a local array with that name
const pathStages = () => [
  { id: 'frame', label: $t('Framework'), hint: $t('The big picture of the topic first.'), types: ['topic'], max: 3 },
  { id: 'concepts', label: $t('Concepts and people'), hint: $t('The main ideas and who developed them.'), types: ['concept', 'entity'], max: 7 },
  { id: 'compare', label: $t('Comparisons'), hint: $t('Where the authors differ.'), types: ['comparison'], max: 3 },
  { id: 'texts', label: $t('In the texts themselves'), hint: $t('The chapters and pages where the claims stand.'), types: ['chapter', 'source'], max: 8 },
  { id: 'asked', label: $t('Answers already saved'), hint: $t('Questions you have asked the library.'), types: ['question'], max: 2 },
];
const CITE_RE = new RegExp(String.raw`\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\],?\s*${pageUnits()}\s*(\d+)`, 'g');

// Orders the pages by closeness to the question (by words; titles and aliases are compared by sound too)
// The scope of a path or article: chosen areas and/or topics (focus); without a choice all pages are included
const listParam = (v, max = 40) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter(Boolean).slice(0, max);
// pages: chosen one by one in the graph of "Write with the wiki" (scopeFilter in areas.js takes them exactly)
const scopeOf = (src) => ({ areas: listParam(src?.areas ?? src?.a), focus: listParam(src?.focus ?? src?.f), pages: listParam(src?.pages, 200) });
const scopeKey = (sc) => (sc.areas.length || sc.focus.length ? `${sc.areas.map(areaKey).sort().join(',')}~${sc.focus.slice().sort().join(',')}` : '');
function scopeNote(sc, pages) {
  const picked = sc.pages || [];
  if (!sc.areas.length && !sc.focus.length && !picked.length) return '';
  const t = new Map(pages.map((p) => [p.slug, String(p.data.title || p.slug)]));
  if (picked.length) { // chosen one by one: exactly these pages (and their chapters and sources), the areas do not widen it
    return P('SCOPE (mandatory): ') + [P('only these pages and the sources and chapters they cite: {0}', [picked.map((s) => `[[${s}]] ${t.get(s) || ''}`.trim()).join('; ')]), sc.focus.length ? P('and the topics: {0} with the pages related to them', [sc.focus.map((s) => t.get(s) || s).join(', ')]) : ''].filter(Boolean).join(' ') + P('. Do not include or cite pages outside this scope, even if they sound close.');
  }
  return P('SCOPE (mandatory): ') + [sc.areas.length ? P('only pages from the areas: {0}', [sc.areas.join(', ')]) : '', sc.focus.length ? P('only the topics: {0} and the pages related to them', [sc.focus.map((s) => t.get(s) || s).join(', ')]) : ''].filter(Boolean).join('; ') + P('. Do not include or cite pages outside this scope, even if they sound close.');
}
function rank(q, sc = { areas: [], focus: [] }) {
  const terms = [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !STOP.has(w)).map(stem))];
  const ctx = snapshot();
  if (!terms.length) return { terms, scored: [], ctx };
  const { pages, backlinks } = ctx;
  const scored = [], inScope = scopeFilter(pages, sc), docs = searchDocs(ctx);
  for (let k = 0; k < pages.length; k++) {
    const p = pages[k];
    if (SPECIAL.has(p.slug) || (inScope && !inScope(p))) continue;
    const { title, soundTitle, tags, text, body } = docs[k];
    let score = 0, hit = 0, first = -1;
    for (const t of terms) {
      const ft = fold(t);
      const inTitle = title.includes(t) || (ft.length >= 4 && soundTitle.includes(ft)), inTags = tags.includes(t);
      const idx = body.indexOf(t);
      const cnt = idx === -1 ? 0 : countIn(body, t, 10);
      if (inTitle || inTags || cnt) hit++;
      score += (inTitle ? 8 : 0) + (inTags ? 3 : 0) + cnt;
      if (idx !== -1 && (first === -1 || idx < first)) first = idx;
    }
    if (!hit) continue;
    score *= 1 + hit / terms.length; // pages that match more of the words of the question come first
    score += Math.log(1 + (backlinks.get(p.slug)?.length || 0));
    const start = Math.max(0, first - 60);
    const snippet = first === -1 ? excerpt(p.content) : (start ? '…' : '') + text.slice(start, first + 200) + '…';
    scored.push({ p, score, hit, snippet });
  }
  scored.sort((a, b) => b.score - a.score);
  return { terms, scored, ctx };
}

/** Turns a page into a step of the path (with the book, the pages and the exact citations for the reader) */
function stepFactory({ pages, backlinks }) {
  const bySlug = new Map(pages.map((x) => [x.slug, x]));
  return (p, snippet, score = 0) => {
    const t = p.data.type;
    const base = summary(p, backlinks);
    const step = { slug: p.slug, title: base.title, type: t, excerpt: snippet, score: Math.round(score), confidence: base.confidence, cites: [] };
    if (t === 'chapter') {
      const book = bySlug.get(extractLinks(String(p.data.book || ''))[0]);
      step.book = book ? { slug: book.slug, title: book.data.title || book.slug } : null;
      step.chapter = base.chapter; step.pages = base.pages;
      if (p.data.raw_path) { step.readerSrc = p.slug; step.firstPage = Number(String(base.pages || '').split(/[-–]/)[0]) || null; }
      else if (book?.data?.raw_path) { step.readerSrc = book.slug; step.firstPage = Number(String(base.pages || '').split(/[-–]/)[0]) || null; }
    } else if (t === 'source' && p.data.raw_path) {
      step.readerSrc = p.slug; step.authors = base.authors; step.year = base.year;
    } else if (['concept', 'entity', 'topic', 'comparison'].includes(t)) {
      // The exact pages on which this page stands: [[chapter]], p. N
      const seen = new Set(); let m; CITE_RE.lastIndex = 0;
      while ((m = CITE_RE.exec(p.content)) && step.cites.length < 4) {
        const slug = m[1].trim().split('/').pop(), src = bySlug.get(slug);
        if (!src || !['chapter', 'source'].includes(src.data.type)) continue;
        const key = slug + ':' + m[2]; if (seen.has(key)) continue; seen.add(key);
        const readerSrc = src.data.raw_path ? src.slug
          : (src.data.type === 'chapter' ? bySlug.get(extractLinks(String(src.data.book || ''))[0])?.slug : src.slug);
        const hasRaw = src.data.raw_path || bySlug.get(readerSrc)?.data?.raw_path;
        if (!readerSrc || !hasRaw) continue;
        step.cites.push({ slug, title: src.data.title || slug, page: Number(m[2]), readerSrc });
      }
    }
    return step;
  };
}

const sourceCount = (steps) => new Set(steps.filter((s) => s.type === 'chapter' || s.type === 'source').map((s) => s.book?.slug || s.slug)).size;

// A quick path: without Claude, does not use the limit
app.get('/api/path', (req, res) => {
  const q = String(req.query.q || '').trim();
  const { terms, scored, ctx } = rank(q, scopeOf(req.query));
  if (!terms.length) return res.json({ q, steps: [], stages: [], note: $t('Write the question with at least one meaningful word.') });
  const mk = stepFactory(ctx);
  const stepOf = (s) => mk(s.p, s.snippet, s.score);
  const steps = [], stages = [];
  for (const st of pathStages()) {
    let items = scored.filter((s) => st.types.includes(s.p.data.type));
    if (st.id === 'texts') {
      // at most 3 chapters from one book; a book without chapters comes in whole
      const perBook = new Map(); const out = [];
      const chapterBooks = new Set(items.filter((s) => s.p.data.type === 'chapter').map((s) => extractLinks(String(s.p.data.book || ''))[0]));
      for (const s of items) {
        if (s.p.data.type === 'source' && chapterBooks.has(s.p.slug)) continue;
        const b = s.p.data.type === 'chapter' ? extractLinks(String(s.p.data.book || ''))[0] : s.p.slug;
        const n = perBook.get(b) || 0; if (n >= 3) continue;
        perBook.set(b, n + 1); out.push(s);
      }
      items = out;
    }
    const chosen = items.slice(0, st.max).map(stepOf);
    if (!chosen.length) continue;
    stages.push({ id: st.id, label: st.label, hint: st.hint, count: chosen.length });
    chosen.forEach((c) => { c.stage = st.id; steps.push(c); });
  }
  const sourcesN = sourceCount(steps);
  let note = null;
  if (!steps.length) note = $t('The library says nothing on this question. Try other words or save it as a candidate for reading.');
  else if (sourcesN < 2) note = $t('The library relies on few sources on this question. There is room for more reading here.');
  res.json({ q, terms, steps, stages, note, sources: sourcesN, mode: 'local' });
});

// ---------- A path ordered by Claude (choice: light, medium, powerful) ----------
// Claude only reads (Read, Glob, Grep) and returns JSON with stages; the server checks that every page exists,
// and assembles the steps with the same data for the reader and the citations as the quick path. The result is kept in outputs/.
const PATHS_FILE = path.join(OUTPUTS, '.claude-paths.json');
const readPaths = () => { try { return JSON.parse(fs.readFileSync(PATHS_FILE, 'utf8')); } catch { return {}; } };
const pathKey = (q, level, sc) => `${level}|${q.trim().toLowerCase()}${sc && scopeKey(sc) ? '|~' + scopeKey(sc) : ''}`;
const clip = (s, n) => String(s ?? '').replace(/\s*[—–]\s*/g, ', ').replace(/\s+/g, ' ').trim().slice(0, n);
const DEPTH = lazy(() => ({
  light: P('Work quickly: rely on index.md and the hints, open at most a few pages only for checking. Up to 8 steps.'),
  medium: P('Open and read the most important pages (the main concepts and the comparisons) to judge the order and to see what else is cited. Up to 12 steps.'),
  strong: P('Work thoroughly: read the key pages, follow the links and the citations to the chapters, search with Grep for the words and synonyms from the question and the other spellings of the names, check for contradictions between the sources and mark them in look. Up to 14 steps.'),
}));

/** For a model without tools: the index and the pages closest to the question (more at the stronger level) */
const PATH_PAGES = { light: 4, medium: 8, strong: 14 };
function pathMaterial(level, ranked, budget) {
  let index = '';
  try { index = fs.readFileSync(path.join(WIKI, 'index.md'), 'utf8').replace(/^---[\s\S]*?\n---\s*/, ''); } catch {}
  const pages = ranked.slice(0, PATH_PAGES[level] || 8);
  const share = pages.length ? Math.floor((budget * 0.6) / pages.length) : 0;
  return [P('INDEX OF THE LIBRARY:'), clipTokens(index, Math.floor(budget * 0.4)), '',
    ...pages.map((p) => `### [[${p.slug}]] (${p.data.type}) ${p.data.title || p.slug}\n${clipTokens(p.content, share)}`)].join('\n');
}

function claudePathPrompt(q, level, hints, material) {
  const text = material != null;
  return [
    P('You are a learning mentor. The human wants to learn something from THEIR OWN library (the wiki/ folder in the current directory). Compose a learning path for their question.'),
    '',
    P('QUESTION: {0}', [q]),
    '',
    P('HOW TO WORK'),
    ...(text ? [P('- Use ONLY the pages in MATERIAL below (the index of the library and the pages closest to the question). The identifier (slug) of a page is in [[…]] or at the start of the line in the index.')] : [
      P('- Start with wiki/index.md. The pages are in wiki/concepts, entities, topics, comparisons, questions, sources and sources/chapters. The identifier (slug) of a page is the file name without .md.'),
      `- ${DEPTH[level]}`,
    ]),
    P('- Include ONLY pages that really exist. Do not invent slugs, pages, citations and page numbers.'),
    P('- Names of people and concepts may be written in different ways (Tchaikovsky, Chaikovsky, Čajkovskij). Treat them as the same and include the pages that describe them.'),
    P('- Order from the general to the particular: first the framework and the basic concepts that the others depend on; then the finer concepts; then where the authors differ (comparisons); finally the chapters and primary sources where the claims stand. Do not put a step whose understanding depends on a later step.'),
    P('- 6 to 14 steps in total, in 3 to 5 stages. Fewer but exact pages, not filler. Put chapters (type chapter) and primary sources only where they really answer the question.'),
    P('- If the library does not cover part of the question, say so in gaps and what should be read.'),
    '',
    P('FOR EACH STEP'),
    P('- why: one sentence on why it is in this place (what it adds and what it assumes from before).'),
    P('- look: a question or task for the human to keep in mind while reading (what to notice, what to compare with).'),
    '',
    P('HINTS from a rough word-based searcher (they may be incomplete or wrong, check them):'),
    hints || P('(none)'),
    ...(text ? ['', P('MATERIAL:'), material] : []),
    '',
    P('FORMAT OF THE ANSWER: only one JSON object, with no text before or after it and no ```:'),
    P('{"goal":"1-2 sentences on what the human will understand at the end","stages":[{"label":"short name of the stage","hint":"one phrase on what is achieved","steps":[{"slug":"...","why":"...","look":"..."}]}],"gaps":"or an empty string"}'),
    P('Write in English. Do not use an em dash (—).'),
  ].join('\n');
}

function parsePlan(text) {
  let t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const o = JSON.parse(t.slice(a, b + 1));
    if (!Array.isArray(o.stages) && Array.isArray(o.steps)) o.stages = [{ label: $t('Path'), hint: '', steps: o.steps }];
    return Array.isArray(o.stages) ? o : null;
  } catch { return null; }
}

function buildClaudePath(plan, q, level, ctx) {
  const mk = stepFactory(ctx), bySlug = new Map(ctx.pages.map((p) => [p.slug, p]));
  const steps = [], stages = [], used = new Set();
  plan.stages.forEach((st, i) => {
    const id = 'c' + i; let n = 0;
    for (const s of [].concat(st.steps || [])) {
      const slug = String(s?.slug || '').trim().replace(/^\[\[|\]\]$/g, '').split('|')[0].split('/').pop().replace(/\.md$/, '');
      const p = bySlug.get(slug);
      if (!p || SPECIAL.has(slug) || used.has(slug)) continue;
      used.add(slug);
      const step = mk(p, excerpt(p.content));
      step.stage = id; step.why = clip(s.why, 320); step.look = clip(s.look, 320);
      steps.push(step); n++;
    }
    if (n) stages.push({ id, label: clip(st.label, 60) || $t('Stage {0}', [i + 1]), hint: clip(st.hint, 180), count: n });
  });
  const sources = sourceCount(steps);
  let note = clip(plan.gaps, 600) || null;
  if (!note && steps.length && sources < 2) note = $t('The library relies on few sources on this question. There is room for more reading here.');
  return { q, mode: level, level, goal: clip(plan.goal, 500), steps, stages, note, sources };
}

app.use('/api/path/claude', express.json({ limit: '8kb' }));
app.get('/api/path/list', (_req, res) => {
  const bySlug = new Set(snapshot().pages.map((p) => p.slug));
  res.json(Object.entries(readPaths()).map(([k, v]) => {
    const i = k.indexOf('|');
    const q = (v.plan?.q || k.slice(i + 1));
    return { level: k.slice(0, i), q: v.q || q, areas: v.areas || [], focus: v.focus || [], at: v.at, steps: (v.plan?.stages || []).reduce((n, st) => n + [].concat(st.steps || []).filter((x) => bySlug.has(String(x?.slug || '').replace(/^\[\[|\]\]$/g, '').split('/').pop())).length, 0) };
  }).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 12));
});
app.get('/api/path/saved', (req, res) => {
  const q = String(req.query.q || '').trim(), level = String(req.query.level || '');
  if (!PATH_LEVELS[level]) return res.json(null);
  const all = readPaths(), hit = all[pathKey(q, level, scopeOf(req.query))];
  if (hit) return res.json({ ...buildClaudePath(hit.plan, q, level, snapshot()), cached: true, savedAt: hit.at });
  // There is no path for this scope, but there may be one for the same question and level with another scope (the topics are not remembered
  // after a reload). We return them so that they open for free, instead of being composed again.
  const base = pathKey(q, level);
  const others = Object.entries(all).filter(([k]) => k === base || k.startsWith(base + '|~'))
    .map(([, v]) => ({ areas: v.areas || [], focus: v.focus || [], at: v.at }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  res.json(others.length ? { others } : null);
});
app.delete('/api/path/saved', express.json({ limit: '8kb' }), (req, res) => {
  const q = String(req.body?.q || '').trim(), level = String(req.body?.level || '');
  const cache = readPaths(), key = pathKey(q, level, scopeOf(req.body));
  if (!PATH_LEVELS[level] || !cache[key]) return res.json({ ok: false, error: $t('This path no longer exists.') });
  delete cache[key];
  try { fs.writeFileSync(PATHS_FILE, JSON.stringify(cache)); } catch (e) { return res.json({ ok: false, error: e.message }); }
  res.json({ ok: true });
});
app.post('/api/path/claude', async (req, res) => {
  const q = String(req.body?.q || '').trim(), level = String(req.body?.level || '');
  if (!PATH_LEVELS[level]) return res.status(400).json({ error: $t('Unknown level.') });
  if (q.length < 3) return res.status(400).json({ error: $t('Write the question.') });
  const sc = scopeOf(req.body), ctx = snapshot(), cache = readPaths(), key = pathKey(q, level, sc);
  if (!req.body?.fresh && cache[key]) return res.json({ ...buildClaudePath(cache[key].plan, q, level, ctx), cached: true, savedAt: cache[key].at });

  const scored = rank(q, sc).scored;
  const hints = [scopeNote(sc, ctx.pages), scored.slice(0, 30).map((s) => `${s.p.slug} | ${s.p.data.type} | ${String(s.p.data.title || s.p.slug)}`).join('\n')].filter(Boolean).join('\n\n');
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); }); // if the page is closed, we stop the model
  const r = await askAI({
    level, json: true, maxTokens: 3500, signal: ac.signal, label: $t('Learning path'),
    agentPrompt: claudePathPrompt(q, level, hints),
    textPrompt: (budget) => claudePathPrompt(q, level, hints, pathMaterial(level, scored.map((s) => s.p), budget - 1200)),
  });
  if (res.writableEnded || res.destroyed) return;
  if (!r.ok) return res.status(r.kind === 'cancelled' ? 499 : 502).json({ error: r.error, kind: r.kind, detail: r.detail });
  const plan = parsePlan(r.text);
  const built = plan && buildClaudePath(plan, q, level, snapshot());
  if (!built || built.steps.length < 2) return res.status(502).json({ error: $t('{ai} did not return a usable path. Try again or with a more powerful level.'), kind: 'format', detail: String(r.text).slice(0, 600) });
  const at = new Date().toISOString();
  const keep = Object.entries({ ...cache, [key]: { at, q, plan, areas: sc.areas, focus: sc.focus } }).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 80);
  try { fs.mkdirSync(OUTPUTS, { recursive: true }); fs.writeFileSync(PATHS_FILE, JSON.stringify(Object.fromEntries(keep))); } catch {}
  res.json({ ...built, cached: false, savedAt: at });
});

// ---------- Explanations and improvements from the page ----------
// Claude only reads and suggests; the change is made by the server after confirmation, with a point for "Undo".
app.use(['/api/ask', '/api/improve', '/api/conspect'], express.json({ limit: '256kb' }));
const levelOf = (v) => (PATH_LEVELS[v] ? v : 'medium');
const clipText = (v, n) => String(v ?? '').slice(0, n);
function fail(res, r) { res.status(r.kind === 'cancelled' ? 499 : r.kind === 'locate' || r.kind === 'empty' || r.kind === 'notes' ? 422 : 502).json({ error: r.error, kind: r.kind, detail: r.detail }); }

app.post('/api/ask', async (req, res) => {
  const b = req.body || {}, question = clipText(b.question, 2000).trim();
  if (question.length < 3) return res.status(400).json({ error: $t('Write the question.') });
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const r = await askAboutPage({ slug: String(b.slug || ''), question, selection: clipText(b.selection, 2000).trim(), level: levelOf(b.level), signal: ac.signal });
  if (res.writableEnded || res.destroyed) return;
  r.ok ? res.json({ answer: r.answer }) : fail(res, r);
});
app.post('/api/conspect', async (req, res) => {
  const b = req.body || {};
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const r = await planConspect({ slug: String(b.slug || ''), level: levelOf(b.level), signal: ac.signal });
  if (res.writableEnded || res.destroyed) return;
  r.ok ? res.json({ answer: r.answer }) : fail(res, r);
});
app.post('/api/ask/save', (req, res) => {
  const b = req.body || {};
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const before = agent.checkpoint('Before saving an answer');
  const r = saveAnswer({ slug: String(b.slug || ''), question: clipText(b.question, 2000), answer: clipText(b.answer, 20000) });
  if (!r.ok) return res.json(r);
  const after = agent.checkpoint(`Saved answer: ${r.title.slice(0, 60)}`);
  agent.record({ kind: 'improve', target: r.slug, label: $t('Saved question: {0}', [r.title.slice(0, 60)]), report: $t('The answer was saved as a “Question” page and can be found by search and paths.'), commitBefore: before, commitAfter: after, mode: null });
  res.json(r);
});
app.post('/api/improve', async (req, res) => {
  const b = req.body || {}, mode = b.mode === 'selection' ? 'selection' : 'answer';
  const args = { slug: String(b.slug || ''), mode, level: levelOf(b.level), question: clipText(b.question, 2000).trim(), answer: clipText(b.answer, 20000).trim(), selection: clipText(b.selection, 4000).trim(), instruction: clipText(b.instruction, 2000).trim() };
  if (mode === 'selection' && (!args.selection || args.instruction.length < 3)) return res.status(400).json({ error: $t('Select text and write how it should change.') });
  if (mode === 'answer' && (!args.answer || !args.question)) return res.status(400).json({ error: $t('The question or the answer is missing.') });
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const r = await proposeChange({ ...args, signal: ac.signal });
  if (res.writableEnded || res.destroyed) return;
  r.ok ? res.json(r.proposal) : fail(res, r);
});
app.post('/api/improve/replace', (req, res) => {
  const r = proposeReplace({ slug: String(req.body?.slug || ''), answer: clipText(req.body?.answer, 60000), selection: clipText(req.body?.selection, 4000).trim() });
  r.ok ? res.json(r.proposal) : fail(res, r);
});
app.post('/api/improve/apply', (req, res) => {
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const before = agent.checkpoint('Before improving a page');
  const r = applyProposal(String(req.body?.id || ''));
  if (!r.ok) return res.json(r);
  const after = agent.checkpoint(`Improved page: ${r.title}`);
  const rec = { kind: 'improve', target: r.slug, label: $t('Improved: {0}', [r.title]), report: r.bits.join('; ') + '.', commitBefore: before, commitAfter: after, mode: null };
  agent.record(rec);
  res.json({ ...r, undoId: agent.snapshot().history[0]?.id || null });
});

// Manual editing and renaming (without Claude). The links [[...]] do not change; every change has a point for "Undo".
app.use('/api/page', express.json({ limit: '256kb' }));
function manual(res, label, run) {
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const before = agent.checkpoint(`Before: ${label}`);
  const r = run();
  if (!r.ok) return res.json(r);
  const after = agent.checkpoint(`${label[0].toUpperCase()}${label.slice(1)}: ${r.title}`);
  agent.record({ kind: 'improve', target: r.slug, label: `${label[0].toUpperCase()}${label.slice(1)}: ${r.title}`, report: r.bits.join('; ') + '.', commitBefore: before, commitAfter: after, mode: null });
  res.json({ ...r, undoId: agent.snapshot().history[0]?.id || null });
}
app.post('/api/page/locate', (req, res) => res.json(locateForEdit(String(req.body?.slug || ''), clipText(req.body?.selection, 4000))));
app.post('/api/page/edit', (req, res) => {
  const b = req.body || {};
  manual(res, $t('manual edit'), () => applyManualEdit({ slug: String(b.slug || ''), before: clipText(b.before, 40000), after: clipText(b.after, 40000), hash: String(b.hash || '') }));
});
app.post('/api/page/delete-paragraph', (req, res) => {
  const b = req.body || {};
  manual(res, $t('paragraph removal'), () => applyParagraphDelete({ slug: String(b.slug || ''), before: clipText(b.before, 40000), hash: String(b.hash || '') }));
});
app.post('/api/page/link', (req, res) => {
  const b = req.body || {};
  manual(res, $t('adding a link'), () => applyLink({ slug: String(b.slug || ''), selection: clipText(b.selection, 4000), target: String(b.target || '') }));
});
app.post('/api/page/rename', (req, res) => {
  const b = req.body || {};
  manual(res, $t('renaming'), () => renamePage({ slug: String(b.slug || ''), title: clipText(b.title, 400) }));
});

// ---------- Areas of knowledge ----------
app.use('/api/areas', express.json({ limit: '64kb' }));
app.get('/api/areas', (_req, res) => {
  const { pages } = snapshot();
  const info = listAreas(pages);
  const map = areaMap(pages);
  res.json({ ...info, sources: pages.filter((p) => p.data.type === 'source').map((p) => ({ slug: p.slug, title: String(p.data.title || p.slug), area: map.get(p.slug)?.area || null, authors: p.data.authors || null, year: p.data.year || null })).sort((a, b) => a.title.localeCompare(b.title, 'bg')) });
});
app.post('/api/areas/rename', (req, res) => manual(res, $t('area renaming'), () => renameArea(String(req.body?.from || ''), String(req.body?.to || ''))));
app.post('/api/areas/set', (req, res) => manual(res, $t('area change'), () => setArea(String(req.body?.slug || ''), String(req.body?.area ?? ''))));
app.post('/api/areas/apply', (req, res) => manual(res, $t('area detection'), () => applyAssignments(Array.isArray(req.body?.items) ? req.body.items.slice(0, 200) : [])));
app.post('/api/areas/classify', async (req, res) => {
  const level = PATH_LEVELS[req.body?.level] ? req.body.level : 'light', ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  // The ordering does not read files: the same text both for the agent and without tools
  const r = await proposeClassification((prompt) => askAI({ level, agentPrompt: prompt, textPrompt: prompt, json: true, maxTokens: 4000, maxTurns: 4, signal: ac.signal, label: $t('Areas') }));
  if (res.writableEnded || res.destroyed) return;
  r.ok ? res.json(r) : fail(res, r);
});
// Suggested topics in the chosen areas (without Claude): concepts, topics and comparisons close to the question
app.get('/api/topics', (req, res) => {
  const q = String(req.query.q || '').trim(), sc = { areas: scopeOf(req.query).areas, focus: [] };
  const { terms, scored, ctx } = rank(q, sc);
  const ok = (p) => ['concept', 'topic', 'comparison'].includes(p.data.type);
  const inScope = scopeFilter(ctx.pages, sc);
  let list = terms.length ? scored.filter((s) => ok(s.p)).map((s) => s.p)
    : ctx.pages.filter((p) => !SPECIAL.has(p.slug) && ok(p) && (!inScope || inScope(p))).sort((a, b) => (ctx.backlinks.get(b.slug)?.length || 0) - (ctx.backlinks.get(a.slug)?.length || 0));
  res.json(list.slice(0, 14).map((p) => ({ slug: p.slug, title: String(p.data.title || p.slug), type: p.data.type, area: AREAS.get(p.slug)?.area || null, backlinks: ctx.backlinks.get(p.slug)?.length || 0 })));
});

// ---------- Write with the wiki: a text from the pages of the library ----------
// A kind of text (a scientific article, an essay, a popular science article, a review, a literary text) and creativity from 1 to 5.
// A quick draft (without Claude, for every kind of text), a text from Claude (light, medium, powerful) or a blank document.
// The finished text is saved in drafts/<id>.md.
app.use(['/api/write', '/api/drafts'], express.json({ limit: '4mb' }));
const writeHints = (sc, scored, ctx) => [scopeNote(sc, ctx.pages), scored.slice(0, 30).map((s) => `${s.p.slug} | ${s.p.data.type} | ${String(s.p.data.title || s.p.slug)}`).join('\n')].filter(Boolean).join('\n\n');
const genreParam = (v, fallback = 'article') => (isGenre(v) ? v : fallback);
// Like rank, but pages chosen one by one come in even when no word of the topic is in them: first the chosen ones,
// then their chapters and sources, then the hits of the search (which already fall into the scope)
function writeRank(q, sc) {
  const r = rank(q, sc);
  if (!sc.pages?.length) return r;
  const inScope = scopeFilter(r.ctx.pages, sc), pick = new Set(sc.pages);
  const extra = r.ctx.pages.filter((p) => !SPECIAL.has(p.slug) && inScope(p)).sort((a, b) => pick.has(b.slug) - pick.has(a.slug));
  const seen = new Set(extra.map((p) => p.slug));
  return { ...r, scored: [...extra.map((p) => ({ p, score: 0, hit: 0, snippet: '' })), ...r.scored.filter((s) => !seen.has(s.p.slug))] };
}
app.post('/api/write', async (req, res) => {
  const b = req.body || {}, topic = clipText(b.topic, 400).trim().replace(/\s+/g, ' ');
  const level = b.level === 'local' || PATH_LEVELS[b.level] ? b.level : 'local';
  const length = LENGTHS[b.length] ? b.length : 'medium';
  const genre = genreParam(b.genre), creativity = creativityOf(b.creativity, genre), voice = clipText(b.voice, 1500).trim();
  if (topic.length < 4) return res.status(400).json({ error: $t('Write the topic.') });
  const sc = scopeOf(b), { scored, ctx } = writeRank(topic, sc);
  let r;
  if (level === 'local') {
    r = buildLocal(topic, { pages: ctx.pages, scored }, genre);
    if (!r) return fail(res, { kind: 'empty', error: $t('The library says nothing on this topic. Try other words or process sources about it first.') });
  } else {
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    r = await writeWithClaude({ topic, genre, creativity, level, length, voice, hints: writeHints(sc, scored, ctx), ranked: scored.slice(0, 30).map((s) => s.p), pages: ctx.pages, signal: ac.signal });
    if (res.writableEnded || res.destroyed) return;
    if (!r.ok) return fail(res, r);
  }
  res.json({ ...saveDraft({ markdown: r.markdown, topic, level, length, genre, creativity, scope: sc, voice: level === 'local' ? '' : voice, cited: r.cited, warnings: r.warnings }), level });
});
// A blank document: only a title; the person writes alone and asks for help with paragraphs
app.post('/api/drafts', (req, res) => {
  const b = req.body || {};
  res.json({ ok: true, ...createBlank({ title: clipText(b.title, 200), name: clipText(b.name, 120), genre: genreParam(b.genre), scope: scopeOf(b) }) });
});
// Continuing a saved text with Claude: returns the new text for review, the saving is separate (PUT)
app.post('/api/drafts/:id/continue', async (req, res) => {
  const b = req.body || {}, d = readDraft(req.params.id);
  if (!d) return res.status(404).json({ error: $t('There is no such text') });
  if (!PATH_LEVELS[b.level]) return res.status(400).json({ error: $t('Choose a {ai} level.') });
  const body = clipText(b.body, 200000) || d.body, instruction = clipText(b.instruction, 1000).trim();
  const n = Math.min(1500, Math.max(200, Number(b.words) || 600));
  const genre = genreParam(b.genre, d.genre), creativity = creativityOf(b.creativity ?? d.creativity, genre);
  const sc = scopeOf(b), { scored, ctx } = writeRank(instruction || d.topic || d.title, sc);
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const r = await continueWithClaude({ body, title: d.title, instruction, genre, creativity, level: b.level, voice: d.voice, words: n, hints: writeHints(sc, scored, ctx), ranked: scored.slice(0, 30).map((s) => s.p), pages: ctx.pages, signal: ac.signal });
  if (res.writableEnded || res.destroyed) return;
  r.ok ? res.json(r) : fail(res, r);
});
// One paragraph with Claude: rewriting [start, end) or a new paragraph after end. Returns the new body for review, without saving.
app.post('/api/drafts/:id/block', async (req, res) => {
  const b = req.body || {}, d = readDraft(req.params.id);
  if (!d) return res.status(404).json({ error: $t('There is no such text') });
  if (!PATH_LEVELS[b.level]) return res.status(400).json({ error: $t('Choose a {ai} level.') });
  const action = b.action === 'rewrite' ? 'rewrite' : 'insert';
  const body = clipText(b.body, 200000), start = Number(b.start), end = Number(b.end);
  // The browser also sends the paragraph itself: if the text has drifted, a refusal is better than a change in another place
  if (action === 'rewrite' && body.slice(start, end) !== String(b.target ?? '')) return fail(res, { kind: 'locate', error: $t('The place in the text was not found. Reload the text and try again.') });
  const instruction = clipText(b.instruction, 1000).trim(), n = Math.min(800, Math.max(40, Number(b.words) || 150));
  const genre = genreParam(b.genre, d.genre), creativity = creativityOf(b.creativity ?? d.creativity, genre);
  const near = action === 'rewrite' ? body.slice(start, end) : body.slice(Math.max(0, start), end);
  const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || d.title;
  const sc = scopeOf(b), { scored, ctx } = writeRank(`${instruction} ${near.slice(0, 600)} ${title}`.trim(), sc);
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const r = await blockWithClaude({ body, start, end, action, title, instruction, genre, creativity, level: b.level, voice: d.voice, words: n, hints: writeHints(sc, scored, ctx), ranked: scored.slice(0, 30).map((s) => s.p), pages: ctx.pages, signal: ac.signal });
  if (res.writableEnded || res.destroyed) return;
  r.ok ? res.json(r) : fail(res, r);
});
// A review with the wiki (the wiki-review skill): a check of the citations in the originals, APA, grounding and wording.
// mode: fix (returns the fixed text for review, without saving) or report (only a report). The report is kept in drafts/.reviews/.
app.post('/api/drafts/:id/review', async (req, res) => {
  const b = req.body || {}, d = readDraft(req.params.id);
  if (!d) return res.status(404).json({ error: $t('There is no such text') });
  if (!PATH_LEVELS[b.level]) return res.status(400).json({ error: $t('Choose a {ai} level.') });
  const body = clipText(b.body, 200000) || d.body, instruction = clipText(b.instruction, 1000).trim();
  const mode = b.mode === 'report' ? 'report' : 'fix', genre = genreParam(b.genre, d.genre);
  const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim() || d.title;
  const sc = scopeOf(b), { scored, ctx } = writeRank(`${instruction} ${title} ${body.replace(/^#.*$/gm, '').slice(0, 800)}`.trim(), sc);
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const r = await reviewWithAI({ body, title, instruction, genre, mode, level: b.level, ranked: scored.slice(0, 30).map((s) => s.p), pages: ctx.pages, signal: ac.signal });
  if (res.writableEnded || res.destroyed) return;
  if (!r.ok) return fail(res, r);
  let reportPath = null; try { reportPath = saveReport(d.id, r.report); } catch { /* the report stays in the answer */ }
  res.json({ ...r, reportPath });
});
// The links of the text with the library at this moment (without a model, nothing is saved): the text comes as it is in the editor
app.post('/api/drafts/:id/links', (req, res) => {
  const b = req.body || {}, d = readDraft(req.params.id);
  if (!d) return res.status(404).json({ error: $t('There is no such text') });
  const body = typeof b.body === 'string' ? clipText(b.body, 200000) : d.body;
  res.json(draftLinks(body, snapshot(), { picked: listParam(b.pages, 200), recorded: d.cites || [], title: body.match(/^#\s+(.+)$/m)?.[1]?.trim() || d.title }));
});
app.get('/api/drafts', (req, res) => res.json(listDrafts(String(req.query.q || ''))));
app.get('/api/drafts/:id', (req, res) => { const d = readDraft(req.params.id); d ? res.json({ ...d, bibHeads: bibHeads() }) : res.status(404).json({ error: $t('There is no such text') }); });
app.put('/api/drafts/:id', (req, res) => res.json(updateDraft(req.params.id, req.body?.body, req.body?.meta, { auto: req.body?.auto === true })));
// A new file name for a text (the title does not change)
app.post('/api/drafts/:id/rename', (req, res) => { const r = renameDraft(req.params.id, clipText(req.body?.name, 120)); res.status(r.ok ? 200 : 400).json(r); });

// ---------- Kinds of text made by the person (Settings → Kinds of text) ----------
app.use('/api/text-types', express.json({ limit: '64kb' }));
app.get('/api/text-types', (_req, res) => res.json(listTextTypes()));
app.post('/api/text-types', (req, res) => { const r = saveTextType(req.body || {}); res.status(r.ok ? 200 : 400).json(r); });
app.delete('/api/text-types/:id', (req, res) => { const r = deleteTextType(req.params.id); res.status(r.ok ? 200 : 404).json(r); });
app.delete('/api/drafts/:id', (req, res) => res.json(trashDraft(req.params.id)));

// ---------- Duplicates by spelling and merging ----------
app.use(['/api/merge', '/api/dupes', '/api/authors'], express.json({ limit: '32kb' }));
app.get('/api/dupes', async (_req, res) => res.json(await findDupesAsync()));
app.post('/api/dupes/ignore', (req, res) => { ignorePair(String(req.body?.a || ''), String(req.body?.b || '')); res.json({ ok: true }); });
app.get('/api/merge/preview', (req, res) => res.json(planMerge(String(req.query.keep || ''), String(req.query.drop || ''))));
app.post('/api/merge', (req, res) => {
  const keep = String(req.body?.keep || ''), drop = String(req.body?.drop || '');
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const before = agent.checkpoint(`Before merging: ${drop} into ${keep}`);
  const r = applyMerge(keep, drop);
  if (!r.ok) return res.json(r);
  const after = agent.checkpoint(`Merged: ${r.drop.title} and ${r.keep.title}`);
  agent.record({ kind: 'merge', target: keep, label: $t('Merged: {0} and {1}', [r.drop.title, r.keep.title]), report: $t('Links in {0} pages point to “{1}”. Archive: {2}.', [r.touched.length, r.keep.title, r.archive]), commitBefore: before, commitAfter: after, mode: null });
  res.json(r);
});
// ---------- Merging separately uploaded sources into a book with chapters ----------
app.use(['/api/merge-sources'], express.json({ limit: '32kb' }));
app.post('/api/merge-sources/preview', (req, res) => {
  const title = String(req.body?.title || ''), slugs = [].concat(req.body?.slugs || []).map(String);
  res.json(planMergeBook(title, slugs));
});
app.post('/api/merge-sources', (req, res) => {
  const title = String(req.body?.title || ''), slugs = [].concat(req.body?.slugs || []).map(String);
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const before = agent.checkpoint(`Before merging into a book: ${title}`);
  const r = applyMergeBook(title, slugs);
  if (!r.ok) return res.json(r);
  const after = agent.checkpoint(`Book from merged sources: ${r.title}`);
  agent.record({ kind: 'merge', target: r.bookSlug, label: $t('Book: {0}', [r.title]), report: $t('Merged {0} sources into chapters. Archive: {1}.', [slugs.length, r.archive]), commitBefore: before, commitAfter: after, mode: null });
  res.json(r);
});
app.post('/api/authors/normalize', (req, res) => {
  const canonical = String(req.body?.canonical || '').trim(), names = [].concat(req.body?.names || []).map(String);
  if (!canonical || !names.length) return res.json({ ok: false, error: $t('The spelling is missing.') });
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const before = agent.checkpoint(`Before unifying an author spelling: ${canonical}`);
  const r = normalizeAuthors(canonical, names);
  const after = agent.checkpoint(`Unified author spelling: ${canonical}`);
  agent.record({ kind: 'merge', target: canonical, label: $t('Author: {0}', [canonical]), report: $t('Updated sources: {0}.', [r.files]), commitBefore: before, commitAfter: after, mode: null });
  res.json(r);
});

app.get('/api/stats', (_req, res) => {
  const { pages } = snapshot();
  const raw = rawFiles();
  const pending = ingestState(pages, raw).pending.map((f) => ({ path: normRaw(rel(f)), name: path.basename(f).normalize('NFC'), folder: rel(f).split('/')[1], bytes: fs.statSync(f).size }));
  // Duplicates: first by size (fast), then by SHA-256 against manifest.json
  const known = Object.entries(loadManifest().files);
  const inbox = walk(INBOX).filter((f) => !f.endsWith('.gitkeep') && !f.endsWith('.part')).map((f) => {
    const bytes = fs.statSync(f).size;
    const same = known.filter(([, e]) => e.bytes === bytes);
    let duplicateOf = null;
    if (same.length) { const h = sha256(f); duplicateOf = same.find(([, e]) => e.sha256 === h)?.[0] || null; }
    return { name: path.basename(f), bytes, duplicateOf };
  });
  res.json({
    raw: raw.length, pending, inbox, ...contentStats(),
    depth: (({ total, current, legacy }) => ({ total, current, legacy: legacy.slice(0, 60) }))(legacySources(pages)),
  });
});

app.get('/api/graph', (_req, res) => res.json(graphData()));

// The log: all entries of wiki/log.md, newest first (the page filters and groups by days)
app.get('/api/log', (_req, res) => res.json({ entries: logEntries() }));

// ---------- The person's collections: smart (by filter), manual lists, order and hiding of the kinds in the menu ----------
app.get('/api/collections', (_req, res) => res.json(readCollections()));
app.use('/api/collections', express.json({ limit: '256kb' }));
app.post('/api/collections', (req, res) => res.json(saveCollection(req.body || {})));
app.post('/api/collections/menu', (req, res) => res.json(saveMenu(req.body || {})));
app.post('/api/collections/:id/pages', (req, res) => res.json(changeList(String(req.params.id), req.body || {})));
app.delete('/api/collections/:id', (req, res) => res.json(deleteCollection(String(req.params.id))));

// ---------- A static archive for reading: a ZIP with index.html and the markdown files of wiki/ (without raw/) ----------
app.post('/api/archive', (req, res) => {
  try { res.json({ ok: true, ...writeArchive({ lang: pickLang(req) }) }); }
  catch (e) { res.status(500).json({ ok: false, error: $t('The archive could not be made.') + ' ' + e.message }); }
});
app.get('/api/archives', (_req, res) => res.json(listArchives()));
app.get('/api/archive/:name', (req, res) => {
  if (!isArchiveName(req.params.name) || !fs.existsSync(archiveFile(req.params.name))) return res.status(404).end();
  res.download(archiveFile(req.params.name), req.params.name);
});
app.delete('/api/archive/:name', (req, res) => {
  if (!deleteArchive(req.params.name)) return res.status(404).json({ ok: false, error: $t('There is no such archive') });
  res.json({ ok: true });
});


// ---------- Backups and synchronisation with other folders (scripts/sync.js) ----------
// The long operations run in a separate thread (sync-worker.js), so that the interface does not freeze; the progress is read from /api/sync.
const syncJob = { busy: false, progress: null };
function inWorker(op, args) {
  return new Promise((resolve) => {
    let done = false; const fin = (r) => { if (!done) { done = true; resolve(r); } };
    const w = new Worker(new URL('./sync-worker.js', import.meta.url), { workerData: { op, args } });
    w.on('message', (m) => { if (m.progress) syncJob.progress = m.progress; else fin(m.result); });
    w.on('error', (e) => fin({ ok: false, error: e.message }));
    w.on('exit', () => fin({ ok: false, error: $t('The copy stopped.') }));
  });
}
const isolated = () => !!process.env.LIB_SANDBOX_IPC;
const noIso = (res) => res.json({ ok: false, error: $t('Copies to other folders are not available in the isolated mode yet. Start the library with “npm run serve”.') });
app.use('/api/sync', express.json({ limit: '8mb' }));
app.get('/api/sync', (_req, res) => res.json({ targets: targetsView(), busy: syncJob.busy, progress: syncJob.progress, isolated: isolated() }));
app.post('/api/sync/check', (req, res) => res.json(checkTarget(String(req.body?.path || ''), { create: false })));
app.post('/api/sync/targets', (req, res) => { if (isolated()) return noIso(res); res.json(saveTarget(req.body || {})); });
app.delete('/api/sync/targets/:id', (req, res) => res.json({ ok: deleteTarget(String(req.params.id)) }));
app.post('/api/sync/:id/plan', async (req, res) => {
  if (isolated()) return noIso(res);
  if (syncJob.busy) return res.json({ ok: false, error: $t('Another copy is running. Wait for it to finish.') });
  syncJob.busy = true; syncJob.progress = { phase: 'plan', done: 0, total: 0 };
  try { res.json(await inWorker('plan', [String(req.params.id)])); } finally { syncJob.busy = false; }
});
app.post('/api/sync/:id/diff', (req, res) => res.json(diffFile(String(req.params.id), String(req.body?.rel || ''))));
app.post('/api/sync/:id/forget', (req, res) => res.json({ ok: forgetDeclined(String(req.params.id)) }));
app.post('/api/sync/:id/verify', async (req, res) => {
  if (syncJob.busy) return res.json({ ok: false, error: $t('Another copy is running. Wait for it to finish.') });
  syncJob.busy = true;
  try { res.json(await inWorker('verify', [String(req.params.id)])); } finally { syncJob.busy = false; }
});
app.post('/api/sync/:id/run', async (req, res) => {
  if (isolated()) return noIso(res);
  if (syncJob.busy || agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const t = listTargets().find((x) => x.id === String(req.params.id));
  if (!t) return res.json({ ok: false, error: $t('There is no such copy.') });
  const b = req.body || {};
  const strategy = ['push', 'overwrite', 'review'].includes(b.strategy) ? b.strategy : 'push';
  syncJob.busy = true; syncJob.progress = { phase: 'plan', done: 0, total: 0 };
  const before = strategy === 'review' ? agent.checkpoint(`Before: sync ${t.name}`) : null; // a point for "Undo" only when something can be taken
  try {
    const r = await inWorker('run', [t.id, { strategy, decisions: b.decisions && typeof b.decisions === 'object' ? b.decisions : {} }]);
    if (r.ok && (r.pulled || r.merged || r.log)) {
      try { rebuildIndex(); } catch { /* the index is built again at the next lint too */ }
      fs.appendFileSync(path.join(WIKI, 'log.md'), `\n## ${today()} refactor: ${$t('Took changes from “{0}”', [t.name])}\n- ${$t('Taken')}: ${r.pulled}; ${$t('merged by paragraph')}: ${r.merged}; ${$t('log entries')}: ${r.log}\n- ${$t('Your versions of replaced files')}: ${r.undoBackup || '-'}\n`);
      const after = agent.checkpoint(`Sync: ${t.name}`);
      agent.record({ kind: 'merge', target: t.id, label: $t('Took changes from “{0}”', [t.name]), report: $t('Taken {0} files, merged {1}. Your old versions: {2}.', [r.pulled, r.merged, r.undoBackup || '-']), commitBefore: before, commitAfter: after, mode: null });
      r.undoId = agent.snapshot().history[0]?.id || null;
    }
    res.json(r);
  } finally { syncJob.busy = false; syncJob.progress = null; }
});

// Uploading a file to raw/inbox (the body of the request is the file itself)
app.put('/api/upload', (req, res) => {
  let name;
  try { name = decodeURIComponent(String(req.headers['x-filename'] || '')); } catch { name = ''; }
  name = path.basename(name).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').trim();
  if (!name || name.startsWith('.')) return res.status(400).json({ error: $t('Invalid file name') });
  fs.mkdirSync(INBOX, { recursive: true });
  let target = path.join(INBOX, name);
  const { name: base, ext } = path.parse(name);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(INBOX, `${base}-${i}${ext}`);
  const tmp = target + '.part';
  const out = fs.createWriteStream(tmp);
  let bytes = 0, aborted = false;
  req.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > MAX_UPLOAD && !aborted) { aborted = true; out.destroy(); fs.rmSync(tmp, { force: true }); res.status(413).json({ error: $t('The file is over 2 GB') }); req.destroy(); }
  });
  req.pipe(out);
  out.on('finish', () => {
    if (aborted) return;
    fs.renameSync(tmp, target);
    res.json({ ok: true, name: path.basename(target), bytes });
  });
  out.on('error', (e) => { if (!aborted) { fs.rmSync(tmp, { force: true }); res.status(500).json({ error: e.message }); } });
});

// ---------- Live events to the page ----------
const clients = new Set();
const broadcast = (obj) => { const msg = `data: ${JSON.stringify(obj)}\n\n`; clients.forEach((c) => c.write(msg)); };

// ---------- Photos of pages (scan.js): cut and straightened in the browser, here one PDF + OCR + a model for the weak pages ----------
// One OCR at a time (tesseract takes a lot of memory); the model reading of one batch at a time.
const scanJobs = new Map(); // id -> { phase: 'waiting'|'ocr'|'model'|'done'|'error', done, total, error, note, ac }
let scanChain = Promise.resolve();
const scanJob = (id) => scanJobs.get(id) || null;
const scanErr = (res, e) => res.status(e.status || 500).json({ error: e.message || $t('Something went wrong.') });
function startScanOcr(id) {
  const job = { phase: 'waiting', done: 0, total: 0, error: '' };
  scanJobs.set(id, job);
  scanChain = scanChain.then(async () => {
    const rec = scanRecord(id);
    if (!rec) { job.phase = 'error'; job.error = $t('Unknown batch of photos.'); return; }
    job.phase = 'ocr'; job.total = rec.pages;
    try {
      await ocrScan(rec, (d, t) => { job.done = d; job.total = t; });
      job.phase = 'done';
      fs.appendFileSync(path.join(WIKI, 'log.md'), `\n## ${today()} inbox: ${$t('Photos of pages “{0}”', [rec.title])}\n- ${$t('{0} pages in {1}; OCR is weak on {2} of them.', [rec.pages, rec.pdf, weakPages(id).length])}\n`);
    } catch (e) { job.phase = 'error'; job.error = $t('OCR failed: {0}', [e.message]); }
  });
}
// HEIC (iPhone) -> JPEG: Chrome and Edge cannot open it. The body is the photo; the answer is the JPEG.
app.post('/api/scan/convert', (req, res) => {
  const chunks = []; let bytes = 0, aborted = false;
  req.on('data', (c) => { bytes += c.length; if (bytes > 80 * 1024 * 1024 && !aborted) { aborted = true; res.status(413).json({ error: $t('The photo is over 80 MB.') }); req.destroy(); } else if (!aborted) chunks.push(c); });
  req.on('end', async () => {
    if (aborted) return;
    try { res.type('image/jpeg').send(await heicToJpeg(Buffer.concat(chunks))); }
    catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : $t('The HEIC photo could not be converted: {0}', [e.message]) }); }
  });
});
app.post('/api/scan', (_req, res) => { try { res.json({ ok: true, id: newScan() }); } catch (e) { scanErr(res, e); } });
app.put('/api/scan/:id/:kind/:n', async (req, res) => {
  let name = '';
  try { name = decodeURIComponent(String(req.headers['x-filename'] || '')); } catch { /* the extension is then unknown */ }
  try { res.json(await savePart(req.params.id, req.params.kind, req.params.n, req, name)); } catch (e) { scanErr(res, e); }
});
app.use('/api/scan', express.json({ limit: '512kb' }));
app.post('/api/scan/:id/finish', (req, res) => {
  try {
    const r = finishScan(req.params.id, { title: req.body?.title, kind: req.body?.kind, layout: req.body?.layout });
    startScanOcr(req.params.id);
    res.json(r);
  } catch (e) { scanErr(res, e); }
});
app.get('/api/scan/:id', (req, res) => {
  const v = scanView(req.params.id);
  if (!v) return res.status(404).json({ error: $t('Unknown batch of photos.') });
  const j = scanJob(req.params.id);
  res.json({ ...v, job: j ? { phase: j.phase, done: j.done, total: j.total, error: j.error, note: j.note || '' } : { phase: v.ocr ? 'done' : 'none', done: 0, total: 0, error: '' } });
});
// The weak pages read again by a model that sees images (after a confirmation of the tokens and the cost in the interface)
app.post('/api/scan/:id/read', (req, res) => {
  const id = req.params.id;
  const rec = scanRecord(id);
  if (!rec) return res.status(404).json({ error: $t('Unknown batch of photos.') });
  const cur = scanJob(id);
  if (cur && ['waiting', 'ocr', 'model'].includes(cur.phase)) return res.status(409).json({ error: $t('Already running') });
  const pages = Array.isArray(req.body?.pages) ? req.body.pages.map(Number) : weakPages(id);
  if (!pages.length) return res.json({ ok: true, started: false });
  const job = { phase: 'model', done: 0, total: pages.length, error: '', ac: new AbortController() };
  scanJobs.set(id, job);
  readWeakWithModel(id, { pages, signal: job.ac.signal, onProgress: (d, t) => { job.done = d; job.total = t; } }).then((r) => {
    job.phase = 'done'; job.error = r.error || ''; job.note = r.done ? $t('A model read {0} pages.', [r.done]) : '';
    if (r.done) {
      fs.appendFileSync(path.join(WIKI, 'log.md'), `\n## ${today()} inbox: ${$t('Photos of pages “{0}”', [rec.title])}\n- ${$t('A model read {0} pages where OCR was weak; still weak: {1}.', [r.done, r.weak.length ? r.weak.join(', ') : '-'])}\n`);
      agent.record({ kind: 'scan', target: rec.pdf, label: $t('Reading photos of pages: “{0}”', [rec.title]), report: job.note, costUsd: r.cost, mode: null });
    }
  }).catch((e) => { job.phase = 'error'; job.error = e.message; });
  res.json({ ok: true, started: true, total: pages.length });
});
app.post('/api/scan/:id/cancel', (req, res) => { scanJob(req.params.id)?.ac?.abort(); res.json({ ok: true }); });

// ---------- Processing with Claude Code ----------
ensureStarter();
const agent = createAgent({ broadcast });
onManual((items) => broadcast({ type: 'manual', items }));
app.use('/api/agent', express.json({ limit: '64kb' }));
// Changing the language: the interface follows the cookie, and the content language (CLAUDE.md, skills, templates, prompts)
// is changed here, so that they are in one language. Without a pack for this language English is used.
app.use('/api/lang', express.json({ limit: '1kb' }));
app.post('/api/lang', async (req, res) => {
  const code = String(req.body?.code || '');
  if (!hasLocale(code)) return res.status(400).json({ error: $t('Unknown language.') });
  // While Claude works the language does not change (CLAUDE.md and the templates are read at every job): we refuse with a reason
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const pack = packs().includes(code) ? code : 'en';
  let inst = installPack(pack);
  if (inst.readOnly && process.env.LIB_SANDBOX_IPC) {
    // In the isolation CLAUDE.md, .claude/ and scripts/ are read-only: they are copied by the launcher outside (sandbox.js),
    // and only from the packs in content/. The server finishes what it can write itself (the templates and contentLang).
    const outside = await askOutside('content-lang', { code: pack });
    inst = outside?.ok ? installPack(pack, { only: canWrite }) : { ok: false, readOnly: true };
  }
  if (inst.readOnly) return res.json({ ok: false, error: $t('In isolation the content language cannot be changed. Stop the library and run: npm run content -- {0}', [pack]) });
  res.json({ ok: true, content: inst.ok ? pack : null });
});
app.use('/api/estimate', express.json({ limit: '64kb' }));
// An estimate of tokens and cost before an action with Claude (nothing is sent to Claude)
/** Settings for one action only: the mode (it clears the model choices) and the indexing language */
function cleanOpts(o) {
  const out = {};
  if (['economy', 'balanced', 'best'].includes(o?.mode)) Object.assign(out, { mode: o.mode, reader: '', writer: '' });
  if (['bg', 'both', 'original'].includes(o?.lang)) out.lang = o.lang;
  return out;
}
app.post('/api/estimate', (req, res) => {
  try { res.json(estimate(String(req.body?.kind || ''), req.body || {}, { settings: { ...agent.settings, ...cleanOpts(req.body?.opts) } })); }
  catch (e) { res.json({ ok: false, error: e.message || $t('The estimate failed.') }); }
});
app.get('/api/agent', (_req, res) => res.json(agent.snapshot()));
app.post('/api/agent/ingest', (req, res) => res.json({ queued: agent.enqueuePending(Array.isArray(req.body?.paths) ? req.body.paths.map(String) : undefined, cleanOpts(req.body?.opts)) }));
app.post('/api/agent/chapters', (req, res) => {
  const slug = String(req.body?.slug || '');
  const p = wikiPages().find((x) => x.slug === slug && x.data.type === 'source');
  if (!p) return res.status(404).json({ error: $t('There is no such book') });
  res.json({ queued: agent.enqueueChapters(slug, p.data.title) });
});
app.post('/api/agent/upgrade', (req, res) => res.json({ queued: agent.enqueueUpgrades(Array.isArray(req.body?.slugs) ? req.body.slugs.map(String) : null) }));
app.post('/api/agent/synthesis', (req, res) => res.json({ queued: agent.enqueueSynthesis(req.body?.tag ? String(req.body.tag) : null) }));
app.post('/api/agent/cancel', (_req, res) => { agent.cancel(); res.json({ ok: true }); });
app.post('/api/agent/resume', (_req, res) => { agent.resume(); res.json({ ok: true }); });
app.post('/api/agent/undo', (req, res) => res.json(agent.undo(String(req.body?.id || ''))));
app.post('/api/index/rebuild', (_req, res) => {
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const before = agent.checkpoint('Before rebuilding the index, log and overview');
  const r = rebuildAll();
  const after = agent.checkpoint('Index, log and overview rebuilt');
  agent.record({ kind: 'index', target: 'index', label: $t('Index, log and overview rebuilt'), report: $t('Index: {0} pages. Restored log entries: {1}. Old versions are in outputs/.', [r.counts.index, r.restoredLog]), commitBefore: before, commitAfter: after, mode: null });
  res.json({ ok: true, count: r.counts.index, restoredLog: r.restoredLog, backups: r.backups });
});
app.use('/api/remove', express.json({ limit: '16kb' }));
app.get('/api/remove/preview', (req, res) => res.json(planRemoval(String(req.query.slug || ''))));
app.post('/api/remove', (req, res) => {
  const slug = String(req.body?.slug || '');
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  const before = agent.checkpoint(`Before removal: ${slug}`);
  const r = applyRemoval(slug);
  if (!r.ok) return res.json(r);
  const after = agent.checkpoint(`Removed source: ${r.title}`);
  agent.record({ kind: 'remove', target: slug, label: $t('Removed: {0}', [r.title]), report: $t('Removed {0} pages, cleaned citations in {1}. Archive: {2}.', [r.pages.length, r.touched.length, r.archive]), commitBefore: before, commitAfter: after, mode: null });
  res.json(r);
});
// ---------- The application: mode (normal or safe), site name, stopping ----------
app.use('/api/app', express.json({ limit: '2kb' }));
app.get('/api/app', (_req, res) => res.json(appInfo()));
app.post('/api/app/mode', async (req, res) => res.json(await requestMode(req.body?.mode)));
app.post('/api/app/host', async (req, res) => {
  const name = req.body?.name ? String(req.body.name) : '';
  const r = await requestHost(name, !!req.body?.force);
  res.json(r.ok || r.error !== 'no-launcher' ? r : { ...r, command: name ? hostsCommand(name) : null });
});
app.post('/api/app/quit', async (_req, res) => res.json(await requestQuit()));
app.get('/api/setup', (_req, res) => res.json(checkSetup()));
app.post('/api/setup/test', async (_req, res) => res.json(await testAI()));

// ---------- Model: provider, key, models, names in the interface ----------
// The key is never returned to the page: only whether it exists and its last 4 characters.
app.use('/api/ai', express.json({ limit: '64kb' }));
function aiSettingsTranslated() {
  const s = aiSettings();
  return { ...s, presets: s.presets.map((p) => ({ ...p, label: $t(p.label), hint: $t(p.hint) })), groups: s.groups.map((g) => ({ ...g, label: $t(g.label) })) };
}
app.get('/api/ai', (_req, res) => res.json(aiSettingsTranslated()));
app.post('/api/ai', (req, res) => {
  const b = req.body || {};
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  if (b.provider && !PRESETS.some((p) => p.id === b.provider)) return res.status(400).json({ ok: false, error: $t('Unknown provider.') });
  const r = saveAiConfig({ provider: b.provider, activate: b.activate !== false, ...(b.profile ? { profile: b.profile } : {}) });
  if (!r.ok) return res.json({ ok: false, error: r.error === 'bad-url' ? $t('The address must start with http:// or https://.') : r.error });
  if (typeof b.key === 'string' || b.removeKey) {
    const k = setKey(b.provider || aiConfig().provider, b.removeKey ? '' : b.key);
    if (!k.ok) return res.json({ ok: false, error: $t('The key looks wrong (it has spaces or is too long).') });
  }
  agent.resume(); // a queue that stopped because of an unset model starts again
  res.json({ ok: true, ...aiSettingsTranslated() });
});
app.post('/api/ai/models', async (req, res) => {
  const id = String(req.body?.provider || aiConfig().provider);
  let raw = {}; try { raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'library.config.json'), 'utf8')).ai || {}; } catch {}
  const cfg = aiConfig({ ...raw, provider: id });
  const r = await listModels(cfg);
  res.json(r.ok ? r : { ok: false, error: errorText({ kind: r.kind || 'error', error: r.error }, cfg) });
});

// ---------- Manual mode: requests that wait for an answer from the chat ----------
app.use('/api/manual', express.json({ limit: '2mb' }));
app.get('/api/manual', (_req, res) => res.json(manualList()));
app.post('/api/manual/:id', (req, res) => {
  const r = manualAnswer(req.params.id, req.body?.text);
  res.json(r.ok ? { ok: true } : { ok: false, error: r.empty ? $t('Paste the answer first.') : $t('This request is no longer waiting.') });
});
app.post('/api/manual/:id/cancel', (req, res) => res.json(manualCancel(req.params.id)));

// The "Settings" page. GET does not leave the computer; the POST routes run only with a button.
app.get('/api/settings', (_req, res) => res.json({ ...versionInfo(), contentLang: contentLang(), account: accountTerms(), tests: latestResults(), testsRunning: testsBusy(), auth: authEnabled(), supervised: supervised(), isolated: !!process.env.LIB_SANDBOX_IPC }));
app.post('/api/updates/code', async (_req, res) => res.json(await checkCode()));
app.post('/api/updates/packages', async (_req, res) => res.json(await checkPackages()));
let updating = false; // one update at a time (packages or program)
// The quiet check when the program starts: the answer is kept for a few hours (updates.js, quickCheck)
// Is the chosen model still offered by its provider? One free request to the list of models, kept for a few hours.
let healthCache = null;
app.get('/api/ai/health', async (req, res) => {
  const cfg = aiConfig(), key = JSON.stringify([cfg.provider, cfg.models, cfg.baseUrl]);
  if (req.query.force !== '1' && healthCache && healthCache.key === key && Date.now() - healthCache.at < 6 * 60 * 60 * 1000) return res.json(healthCache.result);
  const result = await modelHealth(cfg);
  healthCache = { key, at: Date.now(), result };
  res.json(result);
});
app.get('/api/updates/quick', async (req, res) => res.json(await quickCheck({ force: req.query.force === '1' })));
// Installs the new version of the program (git fast-forward, packages, language pack); then the server restarts like after npm update
app.post('/api/updates/code/install', express.json({ limit: '8kb' }), async (req, res) => {
  if (agent.isBusy()) return res.json({ ok: false, message: $t('Wait for the processing to finish.') });
  if (testsBusy()) return res.json({ ok: false, message: $t('Wait for the tests to finish.') });
  if (updating) return res.json({ ok: false, message: $t('An update is already running.') });
  updating = true;
  let r;
  try { r = await installCodeUpdate({ force: req.body?.force === true }); } finally { updating = false; }
  res.json(r);
  if (r.ok && r.restart) setTimeout(() => process.exit(RESTART_CODE), 600);
});
// Updating to the safe versions (npm update). Then the server exits with RESTART_CODE and the launcher starts it again.
app.post('/api/updates/apply', express.json({ limit: '8kb' }), async (req, res) => {
  if (agent.isBusy()) return res.json({ ok: false, error: $t('Wait for the processing to finish.') });
  if (testsBusy()) return res.json({ ok: false, error: $t('Wait for the tests to finish.') });
  if (updating) return res.json({ ok: false, error: $t('An update is already running.') });
  const names = Array.isArray(req.body?.names) ? req.body.names.slice(0, 200).map(String) : [];
  updating = true;
  let r;
  try { r = await applyUpdates(names); } finally { updating = false; }
  res.json(r);
  if (r.ok && r.restart) setTimeout(() => process.exit(RESTART_CODE), 600);
});
app.post('/api/tests/run', async (_req, res) => res.json(await runTests()));

app.post('/api/agent/settings', (req, res) => {
  const s = {};
  for (const k of ['autoIngest', 'autoResume', 'synthesisBest', 'confirmCost', 'setupDone', 'welcomeDone']) if (k in (req.body || {})) s[k] = !!req.body[k];
  if (['economy', 'balanced', 'best'].includes(req.body?.mode)) s.mode = req.body.mode;
  if (['bg', 'both', 'original'].includes(req.body?.lang)) s.lang = req.body.lang;
  for (const k of ['reader', 'writer']) if (k in (req.body || {}) && ['', 'haiku', 'sonnet', 'opus'].includes(req.body[k])) s[k] = req.body[k];
  res.json(agent.setSettings(s));
});

// Sorting the inbox + extracting text (the same as npm run inbox && npm run extract)
let busy = false;
function runScript(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', file)], { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}
/** Sorts the inbox, extracts the text and (at the person's choice) starts the processing. One process at a time. */
async function processInbox({ auto = true } = {}) {
  const a = await runScript('inbox.js');
  const b = await runScript('extract.js');
  const ok = a.code === 0 && b.code === 0;
  // with confirmation turned on, the processing does not start by itself: the person first sees the estimate
  const queued = ok && auto && agent.settings.autoIngest && !agent.settings.confirmCost ? agent.enqueuePending() : 0;
  return { ok, queued, needsConfirm: ok && auto && agent.settings.autoIngest && !!agent.settings.confirmCost && ingestState().pending.length > 0, log: `${a.out}\n${b.out}`.trim() };
}
app.post('/api/inbox', async (_req, res) => {
  if (busy) return res.status(409).json({ error: $t('Already running') });
  busy = true;
  try { res.json(await processInbox()); } finally { busy = false; }
});

// Adding an article by DOI or address. Processing with Claude does NOT start here: the page asks for the mode and the language,
// then starts the processing only for the new files (paths) with the chosen settings.
app.use('/api/web', express.json({ limit: '16kb' }));
app.post('/api/web/import', async (req, res) => {
  if (busy) return res.status(409).json({ error: $t('Already running. Wait a moment.') });
  busy = true;
  try {
    const input = String(req.body?.input || '').trim();
    if (!input) return res.status(400).json({ error: $t('Paste a DOI or an address.') });
    const had = new Set(ingestState().pending.map((f) => normRaw(rel(f))));
    const r = await importPaper(input);
    if (!r.ok) return res.json(r);
    const p = await processInbox({ auto: false });
    const paths = ingestState().pending.map((f) => normRaw(rel(f))).filter((x) => !had.has(x));
    res.json({ ...r, processed: p.ok, paths, needsConfirm: p.ok && paths.length > 0 });
  } catch (e) { res.json({ ok: false, error: e.message || $t('Adding failed.') }); }
  finally { busy = false; }
});

// Deleting a file that is not processed yet: from the inbox or from those waiting for processing.
// The file is moved to raw/.trash/ (a hidden folder, outside the processing), not deleted for good.
app.use('/api/raw', express.json({ limit: '8kb' }));
app.post('/api/raw/discard', (req, res) => {
  const kind = req.body?.kind === 'pending' ? 'pending' : 'inbox';
  let file = null;
  if (kind === 'inbox') {
    const name = path.basename(String(req.body?.name || ''));
    const f = name && path.join(INBOX, name);
    if (f && !name.startsWith('.') && fs.existsSync(f) && fs.statSync(f).isFile()) file = f;
  } else {
    const want = normRaw(String(req.body?.path || ''));
    file = ingestState().pending.find((f) => normRaw(rel(f)) === want) || null; // only unprocessed ones
  }
  if (!file) return res.json({ ok: false, error: $t('The file is gone or already processed.') });
  const snap = agent.snapshot();
  const key = normRaw(rel(file));
  if (snap.current?.target === key || snap.queue?.some((q) => q.target === key)) return res.json({ ok: false, error: $t('The file is in the processing queue. Remove it from there first.') });
  const trash = path.join(RAW, '.trash');
  fs.mkdirSync(trash, { recursive: true });
  const to = path.join(trash, `${Date.now()}-${path.basename(file)}`);
  fs.renameSync(file, to);
  // watches: the entry in the manifest and the extracted text
  try {
    const m = loadManifest();
    for (const k of Object.keys(m.files || {})) if (normRaw(k) === key) delete m.files[k];
    fs.writeFileSync(path.join(RAW, 'manifest.json'), JSON.stringify(m, null, 2) + '\n');
  } catch {}
  try { fs.rmSync(path.join(RAW, '.extracted', path.relative(RAW, file) + '.md'), { force: true }); } catch {}
  res.json({ ok: true, name: path.basename(file), trash: rel(to) });
});

// Live update: sends an event when Claude changes something in wiki/ or raw/
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); });
});
let debounce;
for (const dir of [WIKI, RAW]) {
  try {
    fs.watch(dir, { recursive: true }, (_e, f) => {
      if (dir === WIKI) wikiChanged();
      if (f && (/\.part$/.test(f) || f.includes('.extracted'))) return;
      clearTimeout(debounce);
      debounce = setTimeout(() => broadcast({ type: 'files', t: Date.now(), dir: path.basename(dir) }), 400);
    });
    if (dir === WIKI) wikiChanged = watchWiki(); // only with a working watch is the snapshot kept between requests
  } catch { /* without a recursive watch the page still works, just without live updating */ }
}

// The original files (only in raw/, without .extracted)
app.get('/raw/*splat', (req, res) => {
  const target = path.resolve(RAW, ...[].concat(req.params.splat));
  if (!target.startsWith(RAW + path.sep) || target.includes(`${path.sep}.extracted${path.sep}`) || !fs.existsSync(target)) return res.status(404).send($t('There is no such file'));
  // An uploaded HTML or SVG must not run as a part of the application: it opens isolated, without access to it.
  // A PDF and ordinary images carry no code for the page, and the built-in reader of the browser does not work with this protection.
  if (/\.(pdf|png|jpe?g|gif|webp|bmp|ico|tiff?)$/i.test(target)) res.removeHeader('Content-Security-Policy');
  else res.set('Content-Security-Policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
  res.sendFile(target);
});

// The libraries from node_modules, so that it works without internet
// The translations of the interface: window.__I18N = { lang, locales, messages } (the language is from the `lang` cookie or from the browser)
app.get('/locale.js', (req, res) => {
  const lang = pickLang(req);
  res.set({ 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Cookie, Accept-Language' });
  res.send(`window.__I18N = ${JSON.stringify({ lang, locales: locales(), messages: messagesFor(lang), pageUnits: pageUnits().slice(3, -1), contentLang: contentLang(), ai: aiPublic() }).replace(/</g, '\\u003c')};`);
});
app.get('/vendor/:file', (req, res) => {
  const f = VENDOR[req.params.file];
  if (!f) return res.status(404).end();
  res.sendFile(path.join(NM, f));
});
app.use('/fonts/inter', express.static(path.join(NM, '@fontsource-variable/inter')));
app.use('/fonts/literata', express.static(path.join(NM, '@fontsource-variable/literata')));

app.use('/product', express.static(path.join(ROOT, 'docs'))); // the product page; the same one is published on GitHub Pages
app.use(express.static(path.join(ROOT, 'scripts', 'viewer')));

app.listen(PORT, '127.0.0.1', () => {
  const where = WIKI_HOST ? $t('The library is open at http://localhost:{0} (and at http://{1}, if it is set in hosts)', [PORT, WIKI_HOST]) : $t('The library is open at http://localhost:{0}', [PORT]);
  const sandbox = process.env.LIB_SANDBOX === '1' ? $t('Isolation: on (the program sees only the project folder)')
    : process.env.LIB_ISOLATION === 'permission' ? $t('Isolation: basic (Node.js limits the files the program can reach)')
      : $t('Isolation: off (start with npm run serve:safe to turn it on)');
  console.log(`\n  📚 ${where}\n     ${sandbox}\n     ${$t('Ctrl+C to stop')}\n`);
});
