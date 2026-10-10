import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { once } from 'node:events';
import { createStore } from '../server/store.mjs';
import { createApp } from '../server/index.mjs';
import { previewMarkdownImport, commitMarkdownImport, normalizeImportPath } from '../server/import.mjs';
import { createMediaService, validateImage } from '../server/media.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4xQAAAAASUVORK5CYII=';
const file = (name, content) => ({ name, content });
const input = files => ({ sourceId: '测试知识库', domainId: 'mathematics', files });
function fixture(t) { const store = createStore(':memory:'); t.after(() => store.close()); return store; }
function commit(store, data, decisions = {}) { const preview = previewMarkdownImport(store, data); return commitMarkdownImport(store, { ...data, revision: preview.revision, decisions }); }
function entryAt(store, path) { return store.all('entries').find(entry => entry.metadata?.importPath === path); }
function temporaryMedia(t) {
  const folder = mkdtempSync(join(tmpdir(), 'universe-import-test-'));
  t.after(() => { assert.equal(dirname(resolve(folder)), resolve(tmpdir())); assert.match(folder.split(/[\\/]/).at(-1), /^universe-import-test-/); rmSync(folder, { recursive: true, force: true }); });
  return folder;
}

test('folder preview is read-only; import retains paths, metadata and links while keeping prose examples intact', t => {
  const store = fixture(t); const count = store.all('entries').length;
  const data = input([
    file('Foundations/空间.md', '---\ntitle: 测试空间\nslug: imported-space\naliases: [空间别名]\ntags: [几何, 基础]\nstatus: published\nvisibility: public\n---\n# 测试空间\n定义。'),
    file('Geometry/曲率.md', '# 测试曲率\n见 [[../Foundations/空间#定义|空间]] 与 [[空间别名]]。\n\n`[[MissingInline]]`\n\n```text\n[[MissingCode]]\n```\n\n$$\n[[MissingMath]]\n$$'),
  ]);
  const preview = previewMarkdownImport(store, data);
  assert.deepEqual(preview.files.map(row => row.action), ['create', 'create']);
  assert.equal(store.all('entries').length, count);
  const result = commitMarkdownImport(store, { ...data, revision: preview.revision });
  assert.equal(result.created, 2); assert.deepEqual(result.warnings, []);
  const space = entryAt(store, 'Foundations/空间.md'); const curve = entryAt(store, 'Geometry/曲率.md');
  assert.equal(space.visibility, 'private'); assert.equal(space.status, 'draft'); assert.deepEqual(space.tags, ['几何', '基础']);
  assert.match(curve.body, /\[\[imported-space#定义\|空间\]\]/); assert.match(curve.body, /\[\[imported-space\|空间别名\]\]/);
  assert.match(curve.body, /`\[\[MissingInline\]\]`/); assert.match(curve.body, /```text\n\[\[MissingCode\]\]\n```/); assert.match(curve.body, /\$\$\n\[\[MissingMath\]\]\n\$\$/);
  assert.equal(store.all('relations').filter(item => item.sourceId === curve.id && item.targetId === space.id).length, 1);
});

test('same-source imports update in place, reuse unchanged aliases and replace only tracked links inside nested transactions', t => {
  const store = fixture(t);
  const initial = input([file('A.md', '# Imported A\n[[B]]'), file('B.md', '---\naliases: [BetaAlias]\n---\n# Imported B'), file('C.md', '# Imported C')]);
  commit(store, initial); const a = entryAt(store, 'A.md'); const b = entryAt(store, 'B.md'); const c = entryAt(store, 'C.md');
  const total = store.all('entries').length;
  const firstRelation = store.all('relations').find(item => item.sourceId === a.id && item.targetId === b.id);
  assert.ok(firstRelation);
  assert.deepEqual(previewMarkdownImport(store, initial).files.map(row => row.action), ['unchanged', 'unchanged', 'unchanged']);
  const unchanged = commit(store, initial); assert.equal(unchanged.unchanged, 3); assert.equal(unchanged.imported, 0);
  const manual = store.create('relations', { sourceId: a.id, targetId: 'tangent-space', type: 'related' });
  const updated = input([file('A.md', '# Imported A\nUpdated: [[C]].'), ...initial.files.slice(1)]);
  assert.deepEqual(previewMarkdownImport(store, updated).files.map(row => row.action), ['update', 'unchanged', 'unchanged']);
  assert.equal(commit(store, updated).updated, 1);
  assert.equal(entryAt(store, 'A.md').id, a.id); assert.equal(store.all('entries').length, total);
  assert.equal(store.get('relations', firstRelation.id), null); assert.ok(store.get('relations', manual.id));
  assert.ok(store.all('relations').some(item => item.sourceId === a.id && item.targetId === c.id));
  const aliasUpdate = input([file('A.md', '# Imported A\n[[BetaAlias]]')]);
  assert.deepEqual(commit(store, aliasUpdate).warnings, []);
  assert.match(entryAt(store, 'A.md').body, /\[\[imported-b\|BetaAlias\]\]/);
});

test('website changes require explicit conflict choices; stale previews cannot overwrite newer changes', t => {
  const store = fixture(t); const data = input([file('Conflict.md', '# Imported conflict\nOriginal')]);
  commit(store, data); const original = entryAt(store, 'Conflict.md');
  store.update('entries', original.id, { body: 'Website edit', status: 'published', visibility: 'public' });
  const preview = previewMarkdownImport(store, data); assert.equal(preview.files[0].action, 'conflict');
  assert.throws(() => commitMarkdownImport(store, { ...data, revision: preview.revision }), { status: 409 });
  assert.equal(commitMarkdownImport(store, { ...data, revision: preview.revision, decisions: { 'Conflict.md': 'skip' } }).skipped, 1);
  assert.equal(store.get('entries', original.id).body, 'Website edit');
  const stale = previewMarkdownImport(store, data);
  store.update('entries', original.id, { body: 'Even newer website edit' });
  assert.throws(() => commitMarkdownImport(store, { ...data, revision: stale.revision, decisions: { 'Conflict.md': 'replace' } }), { status: 409 });
  assert.equal(store.get('entries', original.id).body, 'Even newer website edit');
  assert.equal(commit(store, data, { 'Conflict.md': 'replace' }).updated, 1);
  const replaced = store.get('entries', original.id); assert.equal(replaced.visibility, 'private'); assert.equal(replaced.status, 'draft'); assert.match(replaced.body, /Original/);
});

test('imports reject traversal, duplicate paths and oversized requests; malformed frontmatter produces preview warnings', t => {
  const store = fixture(t);
  for (const path of ['../secret.md', '/absolute.md', 'C:\\vault\\note.md', '.obsidian/settings.md', 'a//b.md', 'a/./b.md']) assert.throws(() => normalizeImportPath(path), { status: 400 });
  assert.equal(normalizeImportPath('Geometry\\Curve.md'), 'Geometry/Curve.md');
  assert.throws(() => previewMarkdownImport(store, input([file('Same.md', '# First'), file('same.md', '# Second')])), /文件路径重复/);
  assert.throws(() => previewMarkdownImport(store, { ...input([file('A.md', '# A')]), assets: [{ name: 'image.png', hash: '0'.repeat(64) }, { name: 'image.png', hash: '1'.repeat(64) }] }), /图片路径重复/);
  assert.throws(() => previewMarkdownImport(store, input(Array.from({ length: 16 }, (_, i) => file(`${i}.md`, 'a'.repeat(190000))))), /3 MB/);
  const warning = previewMarkdownImport(store, input([file('broken.md', '---\ntitle: [broken\n---\ntext'), file('okay.md', '# Okay')]));
  assert.equal(warning.files.length, 1); assert.equal(warning.warnings.length, 1);
});

test('relative Markdown and Obsidian images map to media while unsafe and missing paths remain visible warnings', t => {
  const store = fixture(t); const id = randomUUID();
  const data = { ...input([file('Geometry/Note.md', '# 图片\n![[../assets/曲线.png|曲线]]\n![标准图片](../assets/%E6%9B%B2%E7%BA%BF.png)\n![站外](https://example.org/image.png)\n`![[../assets/曲线.png]]`\n![[missing.png]]')]), assets: [{ name: 'assets/曲线.png', hash: 'a'.repeat(64) }], media: [{ name: 'assets/曲线.png', id }] };
  const result = commit(store, data); const entry = entryAt(store, 'Geometry/Note.md');
  assert.equal((entry.body.match(new RegExp(`/api/media/${id}`, 'g')) || []).length, 2);
  assert.match(entry.body, /!\[站外\]\(https:\/\/example.org\/image.png\)/); assert.match(entry.body, /`!\[\[\.\.\/assets\/曲线.png\]\]`/);
  assert.equal(result.warnings.length, 1); assert.match(result.warnings[0], /missing.png/);
  assert.deepEqual(JSON.parse(entry.metadata.importAssets), [{ name: 'assets/曲线.png', id, hash: 'a'.repeat(64) }]);
  assert.equal(previewMarkdownImport(store, data).files[0].action, 'unchanged');
  assert.equal(previewMarkdownImport(store, { ...data, assets: [{ name: 'assets/曲线.png', hash: 'b'.repeat(64) }] }).files[0].action, 'update');
});

test('attachments reject active content, invalid encoding, traversal and oversized images', () => {
  assert.equal(validateImage({ name: 'images/test.png', base64: png }).mime, 'image/png');
  assert.throws(() => validateImage({ name: '../escape.png', base64: png }), { status: 400 });
  assert.throws(() => validateImage({ name: 'bad.svg', base64: Buffer.from('<svg onload="alert(1)"></svg>').toString('base64') }), /仅支持有效/);
  assert.throws(() => validateImage({ name: 'bad.png', base64: 'not!base64' }), { status: 400 });
  assert.throws(() => validateImage({ name: 'too-big.png', base64: 'A'.repeat(4000004) }), /3 MB/);
});

test('media stays private until a public published note references it; unlisted and private ancestry never expose attachments', async t => {
  const store = fixture(t); const media = createMediaService({ store, mediaDirectory: temporaryMedia(t) });
  const item = await media.upload({ name: 'assets/curve.png', base64: png });
  await assert.rejects(media.read(item.id, undefined, false), { status: 404 });
  assert.equal((await media.read(item.id, undefined, true)).mime, 'image/png');
  const entry = store.create('entries', { title: 'Media test', slug: 'import-media-test', domainId: 'mathematics', body: `![curve](${item.url})`, visibility: 'private', status: 'draft' });
  await assert.rejects(media.remove(item.id, undefined, store.all('entries')), { status: 409 });
  store.update('entries', entry.id, { visibility: 'public', status: 'published' });
  assert.equal((await media.read(item.id, undefined, false)).bytes.toString('base64'), png);
  store.update('entries', entry.id, { visibility: 'unlisted' });
  assert.ok(store.getPublicEntry(entry.slug));
  await assert.rejects(media.read(item.id, undefined, false), { status: 404 });
  store.update('entries', entry.id, { visibility: 'public', status: 'draft' });
  await assert.rejects(media.read(item.id, undefined, false), { status: 404 });
  store.update('entries', entry.id, { status: 'published' }); store.update('domains', 'mathematics', { visibility: 'private' });
  await assert.rejects(media.read(item.id, undefined, false), { status: 404 });
  store.update('entries', entry.id, { body: '' });
  await media.remove(item.id, undefined, store.all('entries'));
  assert.deepEqual(await media.list(), []); await assert.rejects(media.read(item.id, undefined, true), { status: 404 });
});

test('import and media endpoints require an owner session and media bytes carry safe response headers', async t => {
  const { app, store } = createApp({ dbPath: ':memory:', mode: 'local', mediaDirectory: temporaryMedia(t) });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const send = (path, body, cookie) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  for (const path of ['/api/import/preview', '/api/import', '/api/media']) assert.equal((await send(path, {})).status, 401);
  assert.equal((await fetch(base + '/api/media')).status, 401);
  const setup = await send('/api/setup', { password: 'import-test-password-only-2026' }); assert.equal(setup.status, 201); const cookie = setup.headers.get('set-cookie').split(';')[0];
  const upload = await send('/api/media', { name: 'test.png', base64: png }, cookie); assert.equal(upload.status, 201); const item = await upload.json();
  assert.equal((await fetch(base + item.url)).status, 404);
  const ownerRead = await fetch(base + item.url, { headers: { Cookie: cookie } }); assert.equal(ownerRead.status, 200);
  assert.equal(ownerRead.headers.get('content-type'), 'image/png'); assert.equal(ownerRead.headers.get('x-content-type-options'), 'nosniff'); assert.match(ownerRead.headers.get('content-security-policy'), /sandbox/);
  const data = input([file('A.md', '# HTTP import')]); const previewResponse = await send('/api/import/preview', data, cookie); assert.equal(previewResponse.status, 200); const preview = await previewResponse.json();
  assert.equal((await send('/api/import', { ...data, revision: preview.revision, media: [{ name: 'test.png', id: randomUUID() }] }, cookie)).status, 400);
  assert.equal((await send('/api/import', { ...data, revision: preview.revision, media: [{ name: 'test.png', id: item.id }] }, cookie)).status, 200);
});
