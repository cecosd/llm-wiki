// Kinds of text made by the person ("Settings → Kinds of text"), next to the built-in ones in write.js.
//
// Every kind rests on a built-in base (article, essay, popular, review, story): the base decides the quick draft
// and whether citations stay in the text (a story: no, its sources go to "Based on"). The kind adds its own name,
// a description for the model, an optional structure (one line per section or instruction), a style and a default creativity.
// The list is data of the person, kept in outputs/text-types.json (outside wiki/, writable in the safe mode, like the collections).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib.js';
import { CYR } from './merge.js';
import { $t } from './i18n.js';

const FILE = path.join(ROOT, 'outputs', 'text-types.json');
export const BASES = ['article', 'essay', 'popular', 'review', 'story'];
const MAX_TYPES = 60;

const str = (v, max) => String(v ?? '').replace(/\r/g, '').trim().slice(0, max);
const oneLine = (v, max) => str(v, max).replace(/\s+/g, ' ');
const latin = (s) => [...String(s).toLowerCase()].map((c) => (c in CYR ? CYR[c] : c)).join('').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
export const isCustomId = (id) => /^u-[a-z0-9][a-z0-9-]{0,50}$/.test(String(id));

let cache = null; // { mtime, list }
function readAll() {
  let st = null;
  try { st = fs.statSync(FILE); } catch { return []; }
  if (cache && cache.mtime === st.mtimeMs) return cache.list;
  let list = [];
  try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); list = Array.isArray(d?.types) ? d.types : []; } catch { list = []; }
  list = list.map(clean).filter((t) => t && isCustomId(t.id));
  cache = { mtime: st.mtimeMs, list };
  return list;
}
function writeAll(list) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ types: list }, null, 2) + '\n');
  cache = null;
}

/** A checked copy of a kind; null when it has no name */
function clean(t) {
  if (!t || typeof t !== 'object') return null;
  const name = oneLine(t.name, 60);
  if (!name) return null;
  const c = Math.round(Number(t.creativity));
  return {
    id: String(t.id || ''),
    name,
    hint: oneLine(t.hint, 400),
    placeholder: oneLine(t.placeholder, 200),
    base: BASES.includes(t.base) ? t.base : 'article',
    structure: str(t.structure, 3000).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 30).join('\n'),
    strict: !!t.strict,
    style: oneLine(t.style, 800),
    creativity: c >= 1 && c <= 5 ? c : null,
  };
}

export const listTextTypes = () => readAll();
export const customType = (id) => (isCustomId(id) ? readAll().find((t) => t.id === id) || null : null);

/** Creates (without id) or changes (with an existing id) a kind */
export function saveTextType(input) {
  const t = clean(input);
  if (!t) return { ok: false, error: $t('Give the kind of text a name.') };
  const list = [...readAll()];
  if (input.id) {
    const i = list.findIndex((x) => x.id === input.id);
    if (i < 0) return { ok: false, error: $t('There is no such kind of text.') };
    list[i] = { ...t, id: input.id };
    writeAll(list);
    return { ok: true, type: list[i] };
  }
  if (list.length >= MAX_TYPES) return { ok: false, error: $t('There are too many kinds of text. Delete one you no longer use.') };
  const base = `u-${latin(t.name) || 'kind'}`;
  let id = base; for (let n = 2; list.some((x) => x.id === id); n++) id = `${base}-${n}`;
  list.push({ ...t, id });
  writeAll(list);
  return { ok: true, type: { ...t, id } };
}

/** Deleting a kind does not touch the texts written with it: their file is kept, and they open as a scientific article */
export function deleteTextType(id) {
  const list = readAll();
  if (!list.some((t) => t.id === id)) return { ok: false, error: $t('There is no such kind of text.') };
  writeAll(list.filter((t) => t.id !== id));
  return { ok: true };
}
