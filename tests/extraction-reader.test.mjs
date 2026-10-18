import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter, Routes, Route } from 'react-router-dom';

const output = new URL(`../artifacts/extraction-reader-test-${process.pid}.mjs`, import.meta.url);
let EntryPage;
before(async () => {
  await mkdir(new URL('../artifacts/', import.meta.url), { recursive: true });
  await build({
    entryPoints: [fileURLToPath(new URL('../apps/web/src/app/components/EntryPage.tsx', import.meta.url))],
    outfile: fileURLToPath(output), bundle: true, platform: 'node', format: 'esm',
    external: ['react', 'react-dom', 'react-router-dom', 'mermaid', 'lucide-react'],
    loader: { '.css': 'empty' }, jsx: 'automatic',
  });
  EntryPage = (await import(output.href)).default;
});
after(async () => { await unlink(output).catch(() => {}); });

const entry = (id, type, patch = {}) => ({
  id, slug: id, title: `${id}标题`, summary: '', body: '原始笔记正文保留。',
  type, domainId: 'math', status: 'published', visibility: 'public',
  tags: [], maturity: 'growing', url: '', createdAt: '2026-10-17', updatedAt: '2026-10-17', ...patch,
});
const relation = (sourceId, targetId, type = 'contains') => ({ id: `${sourceId}-${targetId}-${type}`, sourceId, targetId, type });
const render = (current, entries, relations) => {
  const data = { entries, relations, domains: [], roadmaps: [], settings: { title: '知域' }, contentTypes: [], relationTypes: [] };
  return renderToStaticMarkup(React.createElement(StaticRouter, { location: `/notes/${current.slug}` },
    React.createElement(Routes, null, React.createElement(Route, {
      path: '/notes/:slug', element: React.createElement(EntryPage, { data, initialEntry: current }),
    }))));
};

test('notes retain their prose and expose typed public knowledge with a link back to the source', () => {
  const note = entry('notes', 'note');
  const definition = entry('metric', 'definition', { body: '度量定义。' });
  const theorem = entry('result', 'theorem');
  const relations = [relation(note.id, definition.id), relation(note.id, theorem.id)];
  const html = render(note, [note, definition, theorem], relations);
  assert.match(html, /原始笔记正文保留。/);
  assert.match(html, /本文知识条目<span>2<\/span>/);
  assert.match(html, /reader-related-type">定义/);
  assert.match(html, /reader-related-type">定理/);
  assert.match(html, /href="\/notes\/metric"/);
  const child = render(definition, [note, definition, theorem], relations);
  assert.match(child, /来源笔记<span>1<\/span>/);
  assert.match(child, /href="\/notes\/notes"/);
  assert.doesNotMatch(child, /本文知识条目/);
});

test('private, draft and unlisted sources cannot leak through relations or internal provenance', () => {
  const sources = [
    entry('secret-source', 'note', { visibility: 'private' }),
    entry('shared-source', 'article', { visibility: 'unlisted' }),
    entry('draft-source', 'note', { status: 'draft' }),
  ];
  const child = entry('public-concept', 'concept', { metadata: { internalSourceId: 'secret-source', internalSourceTitle: '保密笔记标题' } });
  const html = render(child, [...sources, child], sources.map(source => relation(source.id, child.id)));
  assert.doesNotMatch(html, /来源笔记|secret-source|shared-source|draft-source|保密笔记标题/);
});

test('contained private knowledge remains hidden and unrelated contains relations keep their original meaning', () => {
  const note = entry('notes', 'note');
  const privateChild = entry('secret-theorem', 'theorem', { visibility: 'private' });
  const unlistedChild = entry('shared-definition', 'definition', { visibility: 'unlisted' });
  const nestedNote = entry('other-note', 'note');
  const resource = entry('resource', 'book');
  const entries = [note, privateChild, unlistedChild, nestedNote, resource];
  const html = render(note, entries, entries.slice(1).map(child => relation(note.id, child.id)));
  assert.doesNotMatch(html, /本文知识条目|secret-theorem|shared-definition/);
  assert.match(html, /向外连接/);
  assert.match(html, /href="\/notes\/other-note"/);
  assert.match(html, /href="\/notes\/resource"/);
});
