// Write with the wiki, step by step: own kinds of text, the file name of a text, saving by itself,
// and pages chosen one by one in the graph (the text rests exactly on them).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { T, makeSandbox, startServer, api, seedLibrary } from './helpers.js';

let box, srv;
before(async () => {
  box = makeSandbox();
  seedLibrary(box);
  // A second source on the same topic that the concept "Entropy" does not cite: with pages chosen it must stay out
  box.write('wiki/sources/other-2021-heat.md', `---
title: Heat and entropy
type: source
tags: [sample]
sources:
  - raw/articles/other-2021-heat.txt
related: []
created: 2026-01-01
updated: 2026-01-01
confidence: high
raw_path: raw/articles/other-2021-heat.txt
format: article
authors: ["Other, B."]
year: 2021
apa: "Other, B. (2021). *Heat and entropy*."
status: read
area: Physics
---

# Heat and entropy

Entropy grows when heat flows from a warm body to a cold one. Entropy is a measure of the spread of energy.
`);
  srv = await startServer(box);
});
after(async () => { await srv?.stop(); box?.remove(); });

test(T('app', 'Own kinds of text: created, changed and deleted; a kind without a name is refused', 'Собствени видове текст: създават се, сменят се и се трият; вид без име се отказва'), async () => {
  const bad = await api(srv.port, 'POST', '/api/text-types', { name: '  ', base: 'essay' });
  assert.equal(bad.status, 400);
  const r = await api(srv.port, 'POST', '/api/text-types', { name: 'Казус', base: 'review', hint: 'One case in depth.', structure: '# Title\n## The case\n\n## Analysis\n', strict: true, creativity: 9 });
  assert.equal(r.status, 200, r.body);
  const t = r.json.type;
  assert.equal(t.id, 'u-kazus', 'the id is in latin letters');
  assert.equal(t.structure, '# Title\n## The case\n## Analysis', 'empty lines are dropped');
  assert.equal(t.creativity, null, 'a creativity outside 1 to 5 is not kept');
  const again = await api(srv.port, 'POST', '/api/text-types', { name: 'Казус', base: 'essay' });
  assert.equal(again.json.type.id, 'u-kazus-2', 'a second kind with the same name gets another id');
  const ch = await api(srv.port, 'POST', '/api/text-types', { ...t, name: 'Case study', creativity: 2 });
  assert.equal(ch.json.type.id, 'u-kazus');
  const list = (await api(srv.port, 'GET', '/api/text-types')).json;
  assert.deepEqual(list.map((x) => x.name), ['Case study', 'Казус']);
  assert.ok(box.exists('outputs/text-types.json'), 'kept in outputs/, outside wiki/');
  assert.equal((await api(srv.port, 'DELETE', '/api/text-types/u-kazus-2')).status, 200);
  assert.equal((await api(srv.port, 'DELETE', '/api/text-types/u-kazus-2')).status, 404);
});

test(T('claude', 'An own kind of text reaches Claude Code with its name, description and structure', 'Собственият вид текст стига до Claude Code с името, описанието и структурата си'), async () => {
  await api(srv.port, 'POST', '/api/text-types', { name: 'Lecture notes', base: 'popular', hint: 'Notes a student can learn from.', structure: '# Title\n## Key ideas\n## Questions for review', strict: true, style: 'short, plain sentences' });
  const r = await api(srv.port, 'POST', '/api/write', { topic: 'What is entropy', level: 'light', genre: 'u-lecture-notes', creativity: 2 });
  assert.equal(r.json.kind, 'format', 'the fake answer is not a text, so nothing is saved');
  const p = box.claudeCalls().at(-1).stdin;
  assert.match(p, /You are writing a text of the kind “Lecture notes”/);
  assert.match(p, /ABOUT THIS KIND OF TEXT: Notes a student can learn from\./);
  assert.match(p, /exactly these sections[^\n]*\n# Title\n## Key ideas\n## Questions for review/i);
  assert.match(p, /LANGUAGE: short, plain sentences; no em dash/);
  assert.match(p, /bibliography is NOT written/, 'a kind based on popular science keeps the citations');
  // the quick draft of an own kind is the one of its base
  const local = await api(srv.port, 'POST', '/api/write', { topic: 'entropy', level: 'local', genre: 'u-lecture-notes' });
  assert.equal(local.status, 200, local.body);
  const d = (await api(srv.port, 'GET', `/api/drafts/${local.json.id}`)).json;
  assert.equal(d.genre, 'u-lecture-notes');
  assert.equal(d.base, 'popular');
});

test(T('library', 'A blank document gets the file name the person chose and can be renamed, with its history', 'Празен документ получава името на файла, избрано от човека, и може да се преименува с историята си'), async () => {
  const b = await api(srv.port, 'POST', '/api/drafts', { title: 'Мои бележки', name: 'Бележки за ентропия' });
  assert.equal(b.json.id, 'belezhki-za-entropiia');
  assert.ok(box.exists('drafts/belezhki-za-entropiia.md'));
  const plain = await api(srv.port, 'POST', '/api/drafts', { title: 'Мои бележки' });
  assert.match(plain.json.id, /^\d{4}-\d{2}-\d{2}-moi-belezhki$/, 'without a name: the date and the title, not "untitled"');
  await api(srv.port, 'PUT', `/api/drafts/${b.json.id}`, { body: '# Мои бележки\n\nПърви ред.\n' });
  const r = await api(srv.port, 'POST', `/api/drafts/${b.json.id}/rename`, { name: 'entropy notes.md' });
  assert.equal(r.status, 200, r.body);
  assert.equal(r.json.id, 'entropy-notes');
  assert.ok(box.exists('drafts/entropy-notes.md') && !box.exists('drafts/belezhki-za-entropiia.md'));
  assert.ok(box.exists('drafts/.history/entropy-notes'), 'the history moves with the file');
  assert.equal((await api(srv.port, 'GET', '/api/drafts/entropy-notes')).json.title, 'Мои бележки', 'the title does not change');
  const taken = await api(srv.port, 'POST', `/api/drafts/${plain.json.id}/rename`, { name: 'entropy-notes' });
  assert.equal(taken.json.id, 'entropy-notes-2', 'an existing name is not overwritten');
  const reserved = await api(srv.port, 'POST', '/api/drafts/entropy-notes-2/rename', { name: 'new' });
  assert.equal(reserved.json.id, 'new-2', '"new" is the address of the page for a new text');
  assert.equal((await api(srv.port, 'POST', '/api/drafts/entropy-notes-2/rename', { name: ' ' })).status, 400);
});

test(T('library', 'Saving by itself keeps a version in the history at most every few minutes; Ctrl+S always does', 'Запазването само пази версия в историята най-много на няколко минути; Ctrl+S винаги'), async () => {
  const b = await api(srv.port, 'POST', '/api/drafts', { title: 'Auto', name: 'auto-save' });
  const hist = () => { try { return fs.readdirSync(path.join(box.root, 'drafts/.history/auto-save')).length; } catch { return 0; } };
  for (let i = 1; i <= 5; i++) assert.equal((await api(srv.port, 'PUT', `/api/drafts/${b.json.id}`, { body: `# Auto\n\nLine ${i}.\n`, auto: true })).json.ok, true);
  assert.equal(hist(), 1, 'five automatic saves, one version');
  assert.match(box.read('drafts/auto-save.md'), /Line 5\./, 'the text itself is always saved');
  await api(srv.port, 'PUT', `/api/drafts/${b.json.id}`, { body: '# Auto\n\nLine 6.\n' });
  assert.equal(hist(), 2, 'an explicit save keeps the version before it');
});

test(T('claude', 'Pages chosen in the graph: the text rests exactly on them and on the sources they cite', 'Страници, избрани в графа: текстът стъпва точно на тях и на източниците, които цитират'), async () => {
  // the quick draft of a literature review lists every source it rests on in a table, so the difference is visible
  const all = await api(srv.port, 'POST', '/api/write', { topic: 'entropy', level: 'local', genre: 'review' });
  const allText = (await api(srv.port, 'GET', `/api/drafts/${all.json.id}`)).json.body;
  assert.match(allText, /Other, B\. \(2021\)/, 'without a choice both sources are used');
  const one = await api(srv.port, 'POST', '/api/write', { topic: 'entropy', level: 'local', genre: 'review', pages: ['entropy'] });
  assert.equal(one.status, 200, one.body);
  const d = (await api(srv.port, 'GET', `/api/drafts/${one.json.id}`)).json;
  assert.match(d.body, /Sample, A\. \(2020\)/, 'the source the chosen concept cites comes in');
  assert.doesNotMatch(d.body, /Other, B\./, 'the other source stays out');
  assert.deepEqual(d.scope.pages, ['entropy'], 'the choice is kept in the text');
  // Claude Code is told the exact scope
  await api(srv.port, 'POST', '/api/write', { topic: 'entropy', level: 'light', pages: ['other-2021-heat'] });
  const p = box.claudeCalls().at(-1).stdin;
  assert.match(p, /only these pages and the sources and chapters they cite: \[\[other-2021-heat\]\] Heat and entropy/);
  // the estimate reads only the chosen pages
  const full = await api(srv.port, 'POST', '/api/estimate', { kind: 'write', topic: 'entropy', level: 'light', length: 'short' });
  const part = await api(srv.port, 'POST', '/api/estimate', { kind: 'write', topic: 'entropy', level: 'light', length: 'short', pages: ['other-2021-heat'] });
  assert.equal(full.status, 200, full.body);
  assert.ok(full.json.reads > 0 && part.json.reads > 0, JSON.stringify([full.json.reads, part.json.reads]));
  assert.ok(part.json.reads <= full.json.reads, 'never more than reading the whole wiki');
});
