import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { createStore } from '../server/store.mjs';
import { extractMarkdown, extractionProviders, previewExtraction, confirmExtraction } from '../server/extraction.mjs';
import { mountExtractionRoutes } from '../server/extraction-routes.mjs';

function fixture(t) { const store = createStore(':memory:'); t.after(() => store.close()); return store; }
function note(store, body, extra = {}) { return store.create('entries', { slug: `source-${store.all('entries').length}`, title: '分析笔记', domainId: 'analysis', type: 'note', body, ...extra }); }
function save(store, input) { const preview = previewExtraction(store, input); return { preview, result: confirmExtraction(store, { ...input, token: preview.token }) }; }

test('Markdown provider recognizes Chinese/English structural labels and callouts while preserving math and proof', () => {
  const body = ['# 分析', '', '## 定义 1.1（度量）', '', '$$d(x,y) \\ge 0$$', '', '## Theorem: Triangle inequality', '', 'Statement.', '', '## Proof', '', 'A proof.', '', '## 其他内容', '', 'ordinary.', '', '**引理 2：辅助结论**', '', 'Lemma body.', '', '> [!corollary]+ Consequence', '> A consequence.', '', '```md', '## 定理：代码里的假定理', '```', '', '$$', '\\text{## 定理：公式里的假定理}', '$$', '', '## 定理告诉我们什么', '', 'Question, not a theorem.'].join('\n');
  const candidates = extractMarkdown({ id: 'source', title: '分析', body, slug: 'analysis', domainId: 'analysis' });
  assert.deepEqual(candidates.map(item => [item.type, item.title]), [['definition', '度量'], ['theorem', 'Triangle inequality'], ['lemma', '辅助结论'], ['corollary', 'Consequence']]);
  assert.match(candidates[0].body, /\$\$d\(x,y\)/); assert.match(candidates[1].body, /## Proof/); assert.doesNotMatch(candidates[1].body, /其他内容/);
  assert.equal(candidates[0].startLine, 3); assert.equal(candidates[0].endLine, 5);
  assert.equal(candidates[3].endLine, candidates[3].startLine + 1);
  assert.equal(extractionProviders['markdown-rules'].aiAvailable, false);
});

test('mathematical names remain distinct in headings, bold labels, callouts and stable source keys', () => {
  const source = { id: 'math-source', title: '函数空间', slug: 'function-spaces', domainId: 'analysis' };
  const first = '## 定义：$L^p$ 空间\n\nFirst definition.', second = '## 定义：$L^q$ 空间\n\nSecond definition.';
  const candidates = extractMarkdown({ ...source, body: `${first}\n\n${second}\n\n**概念：$C^k$ 函数**\n\nSmoothness.\n\n> [!theorem] $L^p$ 对偶\n> A statement.` });
  assert.deepEqual(candidates.map(item => item.title), ['$L^p$ 空间', '$L^q$ 空间', '$C^k$ 函数', '$L^p$ 对偶']);
  assert.match(candidates[0].body, /\$L\^p\$/);
  const reordered = extractMarkdown({ ...source, body: `${second}\n\n${first}` });
  assert.equal(candidates[0].key, reordered[1].key); assert.equal(candidates[1].key, reordered[0].key);
});

test('wiki links preserve mathematical targets and aliases without reading fake links inside formulas', t => {
  const store = fixture(t);
  const ghostInline = note(store, '', { title: 'ghost-inline' }), ghostDisplay = note(store, '', { title: 'ghost-display' });
  const source = note(store, [
    '## 定理：空间之间的联系', '',
    '前置知识：[[$L^p$ 空间#定义|基础空间]]',
    '另见 [[$L^q$ 空间|另一空间]] 和 [[$L^{p|q}$ 空间]]。',
    '忽略公式中的 $[[ghost-inline]]$。', '', '$$', '[[ghost-display]]', '$$', '',
    '## 定义：$L^p$ 空间', '', 'First definition.', '',
    '## 定义：$L^q$ 空间', '', 'Second definition.', '',
    '## 定义：$L^{p|q}$ 空间', '', 'Third definition.',
  ].join('\n'));
  const preview = previewExtraction(store, { sourceIds: [source.id] });
  const byTitle = new Map(preview.candidates.map(item => [item.title, item.id])), theoremId = byTitle.get('空间之间的联系');
  assert.ok(preview.relations.some(edge => edge.sourceId === theoremId && edge.targetId === byTitle.get('$L^p$ 空间') && edge.type === 'prerequisite'));
  for (const title of ['$L^q$ 空间', '$L^{p|q}$ 空间']) assert.ok(preview.relations.some(edge => edge.sourceId === theoremId && edge.targetId === byTitle.get(title) && edge.type === 'related'));
  assert.equal(preview.relations.some(edge => [ghostInline.id, ghostDisplay.id].includes(edge.targetId)), false);
  assert.equal(preview.warnings.some(value => value.includes('ghost-') || value.includes('尚未匹配')), false);
  assert.ok(preview.roadmap.steps.findIndex(step => step.candidateId === byTitle.get('$L^p$ 空间')) < preview.roadmap.steps.findIndex(step => step.candidateId === theoremId));
});

test('confirm retains original source and saves separate private drafts, relations and a private editable roadmap', t => {
  const store = fixture(t), source = note(store, '## 定义：集合\n\nA collection.\n\n## 定理：恒等\n\nA = A.', { status: 'published', visibility: 'public' });
  const original = store.get('entries', source.id), { preview, result } = save(store, { sourceIds: [source.id] });
  assert.deepEqual(store.get('entries', source.id), original); assert.equal(result.createdEntryIds.length, 2); assert.equal(result.createdRelationIds.length, 2);
  assert.equal(preview.roadmap.mode, 'reading-order'); assert.equal(store.get('roadmaps', result.roadmapId).visibility, 'private');
  for (const id of result.createdEntryIds) { const entry = store.get('entries', id); assert.equal(entry.visibility, 'private'); assert.equal(entry.status, 'draft'); assert.equal(entry.metadata.internalExtractionSourceId, source.id); }
  assert.equal(store.get('roadmaps', result.roadmapId).steps.length, 3);
  assert.equal(store.getState(false).entries.some(entry => result.createdEntryIds.includes(entry.id)), false);
});

test('public generated entry does not expose a private source through metadata, relations or the roadmap', t => {
  const store = fixture(t), source = note(store, '## 定义：私有来源中的定义\n\nDefinition.', { title: 'SECRET_SOURCE' });
  const { result } = save(store, { sourceIds: [source.id] });
  store.update('entries', result.createdEntryIds[0], { visibility: 'public', status: 'published' });
  const publicEntry = store.getPublicEntry(result.createdEntryIds[0]), publicState = store.getState(false);
  assert.deepEqual(publicEntry.metadata, {}); assert.equal(publicState.relations.some(edge => edge.sourceId === source.id), false);
  assert.equal(JSON.stringify(publicState).includes('SECRET_SOURCE'), false); assert.equal(JSON.stringify(publicEntry).includes(source.id), false);
});

test('repeat previews reuse entries and roadmap while preserving manual changes', t => {
  const store = fixture(t), source = note(store, '## 定义：范数\n\nA norm.'), input = { sourceIds: [source.id] }, first = save(store, input);
  const childId = first.result.createdEntryIds[0]; store.saveDraft(childId, { body: 'Manually improved definition. [[tangent-space]]' });
  store.update('roadmaps', first.result.roadmapId, { title: 'My edited route' });
  const second = save(store, input);
  assert.equal(second.result.createdEntryIds.length, 0); assert.deepEqual(second.result.reusedEntryIds, [childId]);
  assert.equal(second.result.roadmapId, first.result.roadmapId); assert.equal(second.result.createdRelationIds.length, 1);
  assert.equal(store.getEditor(childId).entry.body, 'Manually improved definition. [[tangent-space]]'); assert.equal(store.get('roadmaps', first.result.roadmapId).title, 'My edited route');
  assert.ok(second.preview.relations.some(edge => edge.sourceId === childId && edge.targetId === 'tangent-space' && edge.type === 'related'));
  assert.ok(second.preview.candidates[0].warnings.some(value => value.includes('不覆盖')));
});

test('source changes are detected, existing extracted knowledge is never silently overwritten', t => {
  const store = fixture(t), source = note(store, '## 定义：连续\n\nFirst version.'), input = { sourceIds: [source.id] }, first = save(store, input);
  store.saveDraft(source.id, { body: '## 定义：连续\n\nRevised version.' });
  const second = save(store, { ...input, generateRoadmap: false });
  assert.equal(second.preview.candidates[0].status, 'changed'); assert.equal(second.result.createdEntryIds.length, 0);
  assert.match(store.getEditor(first.result.createdEntryIds[0]).entry.body, /First version/); assert.ok(second.result.warnings.some(value => value.includes('已跳过')));
});

test('stale preview and selection tampering fail before any mutation', t => {
  const store = fixture(t), source = note(store, '## 概念：收敛\n\nConvergence.'), input = { sourceIds: [source.id] }, preview = previewExtraction(store, input);
  assert.throws(() => confirmExtraction(store, { ...input, candidateIds: [], token: preview.token }), error => error.status === 409);
  const count = store.all('entries').length; store.saveDraft(source.id, { body: source.body + '\nChanged.' });
  assert.throws(() => confirmExtraction(store, { ...input, token: preview.token }), error => error.status === 409); assert.equal(store.all('entries').length, count);
});

test('explicit prerequisites order the roadmap; ordinary links create only related relations; code links are ignored', t => {
  const store = fixture(t), source = note(store, ['## 定理：结论 B', '', '先修：[[基础 A]]', 'Related [[tangent-space]].', '', '`[[ghost-code]]`', '', '```md', '先修：[[ghost-fence]]', '```', '', '## 定义：基础 A', '', 'Foundation.'].join('\n'));
  const preview = previewExtraction(store, { sourceIds: [source.id] });
  const conclusion = preview.candidates.find(item => item.title === '结论 B'), foundation = preview.candidates.find(item => item.title === '基础 A');
  assert.ok(preview.relations.some(edge => edge.sourceId === conclusion.id && edge.targetId === foundation.id && edge.type === 'prerequisite'));
  assert.ok(preview.relations.some(edge => edge.targetId === 'tangent-space' && edge.type === 'related')); assert.equal(preview.relations.some(edge => edge.targetId === 'tangent-space' && edge.type === 'prerequisite'), false);
  assert.equal(preview.warnings.some(value => value.includes('ghost')), false); assert.equal(preview.roadmap.mode, 'prerequisites');
  assert.ok(preview.roadmap.steps.findIndex(step => step.candidateId === foundation.id) < preview.roadmap.steps.findIndex(step => step.candidateId === conclusion.id));
});

test('preview token and roadmap remain stable when cloud snapshots reorder collection rows', t => {
  const store = fixture(t), first = note(store, '', { title: '基础甲' }), second = note(store, '', { title: '基础乙' });
  const source = note(store, '## 定义：有序来源\n\nA definition.');
  store.create('relations', { sourceId: source.id, targetId: first.id, type: 'prerequisite' });
  store.create('relations', { sourceId: source.id, targetId: second.id, type: 'prerequisite' });
  const input = { sourceIds: [source.id] }, original = previewExtraction(store, input);
  const reordered = { ...store, all(collection) { return store.all(collection).reverse(); } };
  const next = previewExtraction(reordered, input);
  assert.equal(next.token, original.token); assert.deepEqual(next.roadmap, original.roadmap); assert.deepEqual(next.candidates, original.candidates);
  assert.equal(confirmExtraction(reordered, { ...input, token: original.token }).createdEntryIds.length, 1);
});

test('preview rejects an oversized cloud mutation batch before creating entries or relations', t => {
  const store = fixture(t), targets = Array.from({ length: 20 }, (_, index) => note(store, '', { title: `基础条目 ${index}` }));
  const links = targets.map(entry => `[[${entry.title}]]`).join(' ');
  const source = note(store, Array.from({ length: 90 }, (_, index) => `## 定义：知识块 ${index}\n\n${links}`).join('\n\n'));
  const counts = [store.all('entries').length, store.all('relations').length];
  assert.throws(() => previewExtraction(store, { sourceIds: [source.id], generateRoadmap: false }), error => error.status === 413 && error.message.includes('1900') && error.message.includes('分批'));
  assert.deepEqual([store.all('entries').length, store.all('relations').length], counts);
  const selection = extractMarkdown(source).slice(0, 80).map(candidate => candidate.id);
  assert.equal(previewExtraction(store, { sourceIds: [source.id], candidateIds: selection, generateRoadmap: false }).selectedIds.length, 80);
});

test('ambiguous and missing links warn without arbitrary relations; candidate selection regenerates graph and roadmap', t => {
  const store = fixture(t); note(store, '', { title: '重名' }); note(store, '', { title: '重名' });
  const source = note(store, '## 定义：A\n\n[[重名]] [[missing]].\n\n## 定理：B\n\n先修：[[A]]');
  const all = previewExtraction(store, { sourceIds: [source.id] }), only = previewExtraction(store, { sourceIds: [source.id], candidateIds: [all.candidates[1].id] });
  assert.ok(all.warnings.some(value => value.includes('匹配多个'))); assert.ok(all.warnings.some(value => value.includes('missing')));
  assert.equal(only.relations.filter(edge => edge.type === 'contains').length, 1); assert.equal(only.roadmap.steps.length, 2);
  assert.equal(only.relations.some(edge => edge.type === 'prerequisite'), false); assert.notEqual(only.token, all.token);
});

test('existing external prerequisites are included transitively; cycles are labeled as unverified reading order', t => {
  const store = fixture(t), first = note(store, '', { title: 'First' }), second = note(store, '', { title: 'Second' }), third = note(store, '', { title: 'Third' });
  store.create('relations', { sourceId: first.id, targetId: second.id, type: 'prerequisite' }); store.create('relations', { sourceId: second.id, targetId: third.id, type: 'prerequisite' });
  let preview = previewExtraction(store, { sourceIds: [first.id] });
  assert.deepEqual(preview.roadmap.steps.map(step => step.entryId), [third.id, second.id, first.id]);
  store.create('relations', { sourceId: third.id, targetId: first.id, type: 'prerequisite' }); preview = previewExtraction(store, { sourceIds: [first.id] });
  assert.equal(preview.roadmap.mode, 'reading-order'); assert.ok(preview.roadmap.warnings.some(value => value.includes('循环')));
});

test('limits are explicit; typed/generated sources are rejected; empty selection still preserves ordinary notes in roadmap', t => {
  const store = fixture(t), source = note(store, 'Nothing labeled.');
  assert.throws(() => previewExtraction(store, { sourceIds: [] })); assert.throws(() => previewExtraction(store, { sourceIds: Array(101).fill(source.id) }));
  assert.throws(() => previewExtraction(store, { sourceIds: ['tangent-space'] }));
  const empty = save(store, { sourceIds: [source.id], candidateIds: [] }); assert.equal(empty.result.createdEntryIds.length, 0); assert.equal(store.get('roadmaps', empty.result.roadmapId).steps.length, 1);
  const huge = note(store, Array.from({ length: 201 }, (_, index) => `## 定义：D${index}\n\nText.`).join('\n\n'));
  assert.throws(() => previewExtraction(store, { sourceIds: [huge.id] }), error => error.status === 413);
  assert.equal(previewExtraction(store, { sourceIds: [huge.id], generateRoadmap: false }).candidates.length, 201);
});

test('preview byte limit rejects large Unicode responses with actionable batching guidance', t => {
  const store = fixture(t), sources = Array.from({ length: 7 }, (_, index) => note(store, `## 定义：D${index}\n\n${'字'.repeat(180000)}`));
  assert.throws(() => previewExtraction(store, { sourceIds: sources.map(item => item.id) }), error => error.status === 413 && error.message.includes('分批'));
});

test('renamed extraction labels warn about retained previous candidates instead of silently hiding duplicates', t => {
  const store = fixture(t), source = note(store, '## 定义：Old name\n\nText.'), input = { sourceIds: [source.id] };
  save(store, input); store.saveDraft(source.id, { body: '## 定义：New name\n\nText.' });
  const preview = previewExtraction(store, input); assert.equal(preview.candidates[0].status, 'new'); assert.ok(preview.warnings.some(value => value.includes('可能已改名或删除')));
});

test('confirm is atomic if relation persistence fails after creating extracted entries', t => {
  const store = fixture(t), source = note(store, '> [!corollary] New type\n> A result.'), input = { sourceIds: [source.id] }, preview = previewExtraction(store, input), count = store.all('entries').length;
  const wrapper = { ...store, create(collection, value) { if (collection === 'relations') throw new Error('simulated persistence failure'); return store.create(collection, value); } };
  assert.throws(() => confirmExtraction(wrapper, { ...input, token: preview.token }), /simulated/);
  assert.equal(store.all('entries').length, count); assert.equal(store.get('contentTypes', 'corollary'), null); assert.equal(store.get('relationTypes', 'contains'), null);
});

test('extraction routes require authentication and cloud confirmation uses a write snapshot', async t => {
  const store = fixture(t), source = note(store, '## 定义：HTTP\n\nA definition.'), snapshots = [];
  const app = express(); app.use(express.json());
  const cloud = { withSnapshot(token, callback, options) { snapshots.push({ token, ...options }); return callback(store); } };
  mountExtractionRoutes(app, { store: cloud, requireAuth(req, res, next) { if (req.headers.authorization !== 'test-owner') return res.status(401).json({ error: 'unauthorized' }); req.universeAccessToken = 'owner-token'; next(); } });
  app.use((error, req, res, next) => res.status(error.status || 500).json({ error: error.message }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/workbench/extraction`, input = { sourceIds: [source.id] };
  assert.equal((await fetch(`${url}/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) })).status, 401); assert.equal(snapshots.length, 0);
  const headers = { 'content-type': 'application/json', authorization: 'test-owner' };
  const response = await fetch(`${url}/preview`, { method: 'POST', headers, body: JSON.stringify(input) }); assert.equal(response.status, 200); const preview = await response.json();
  const saved = await fetch(`${url}/confirm`, { method: 'POST', headers, body: JSON.stringify({ ...input, token: preview.token }) }); assert.equal(saved.status, 201);
  assert.deepEqual(snapshots, [{ token: 'owner-token', write: false }, { token: 'owner-token', write: true }]);
});
