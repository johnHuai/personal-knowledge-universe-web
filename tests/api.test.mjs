import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createApp } from '../server/index.mjs';
import { createStore } from '../server/store.mjs';

const password = 'test-only-password-2026';
async function fixture(t, setup = true) {
  const { app, store } = createApp({ dbPath: ':memory:' });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  async function request(path, { method = 'GET', body, auth = true, origin, headers = {} } = {}) {
    const response = await fetch(base + path, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(auth && cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text(); let data;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data, headers: response.headers };
  }
  if (setup) { const result = await request('/api/setup', { method: 'POST', body: { password }, origin: base }); assert.equal(result.status, 201); cookie = result.headers.get('set-cookie').split(';')[0]; }
  return { request, store, base, setCookie: value => { cookie = value; } };
}
const publicEntry = extras => ({ title: '测试条目', slug: 'test-entry', domainId: 'mathematics', type: 'note', status: 'published', visibility: 'public', ...extras });

test('large owner state loads in bounded authenticated chunks without temporary restore payloads',async t=>{
 const {request,store}=await fixture(t);for(let i=0;i<12;i++)store.create('entries',{title:`Large ${i}`,slug:`chunked-${i}`,type:'note',domainId:'mathematics',body:'中'.repeat(35000)});
 store.setWorkspace('restore-stage:test',{payload:'internal transfer bytes'});
 const manifest=(await request('/api/admin/state?format=chunks')).data;assert.equal(manifest.chunked,true);assert.ok(manifest.parts>1);
 const parts=[];for(let i=0;i<manifest.parts;i++){assert.equal((await request(`/api/admin/state-chunks/${i}?revision=${manifest.revision}`,{auth:false})).status,401);const response=await request(`/api/admin/state-chunks/${i}?revision=${manifest.revision}`);assert.equal(response.status,200);const part=Buffer.from(response.data.base64,'base64');assert.ok(part.length<=1e6);parts.push(part);}
 const full=Buffer.concat(parts);assert.equal(full.length,manifest.totalBytes);const state=JSON.parse(full);assert.equal(state.entries.find(e=>e.slug==='chunked-11').body.length,35000);assert.ok(!state.workspace.some(w=>w.id.startsWith('restore-stage:')));
 store.updateSettings({author:'Changed during loading'});assert.equal((await request(`/api/admin/state-chunks/0?revision=${manifest.revision}`)).status,409);
});

test('studio bootstrap authenticates before loading and omits archives without discarding them', async t => {
  const { request, store } = await fixture(t);
  store.saveDraft('tangent-space', { body: 'unsaved public version stays separate' });
  const history = Array.from({ length: 30 }, (_, index) => ({ id: `old-${index}`, entry: { body: '历史'.repeat(10000) } }));
  store.setWorkspace('history:tangent-space', history);
  store.setWorkspace('trash:old-note', { body: 'deleted notes stay recoverable' });
  store.setWorkspace('restore-stage:pending', { payload: 'staged bytes' });
  store.setWorkspace('preferences', { view: 'list' });
  const anonymous = await request('/api/studio/bootstrap?format=chunks', { auth: false });
  assert.equal(anonymous.status, 200);
  assert.equal(anonymous.data.session.authenticated, false);
  assert.equal(anonymous.data.state, null);
  const bootstrap = await request('/api/studio/bootstrap?format=chunks');
  assert.equal(bootstrap.data.session.authenticated, true);
  const studio = bootstrap.data.state;
  assert.equal(studio.chunked, undefined, 'login must not download archived note revisions');
  assert.ok(studio.entries.some(entry => entry.id === 'tangent-space'));
  assert.equal(studio.workspace.find(row => row.id === 'draft:tangent-space').value.entry.body, 'unsaved public version stays separate');
  assert.deepEqual(studio.workspace.find(row => row.id === 'preferences').value, { view: 'list' });
  assert.ok(!studio.workspace.some(row => /^(history|trash|restore-stage):/.test(row.id)));
  assert.deepEqual((await request('/api/admin/state?view=studio')).data, studio);
  const full = (await request('/api/admin/state')).data;
  assert.equal(full.workspace.find(row => row.id === 'history:tangent-space').value.length, 30);
  assert.ok(full.workspace.some(row => row.id === 'trash:old-note'));
  assert.ok(Buffer.byteLength(JSON.stringify(studio)) < Buffer.byteLength(JSON.stringify(full)) / 5);
});

test('studio chunk manifests and chunks use the same compact view and reject mismatched revisions', async t => {
  const { request, store } = await fixture(t);
  for (let index = 0; index < 2; index++) store.create('entries', { title: `Long note ${index}`, slug: `large-studio-note-${index}`, type: 'note', domainId: 'mathematics', body: '长'.repeat(180000) });
  store.setWorkspace('history:large-studio-note', [{ body: 'history must not enter login chunks' }]);
  const { session, state: manifest } = (await request('/api/studio/bootstrap?format=chunks')).data;
  assert.equal(session.authenticated, true);
  assert.equal(manifest.chunked, true);
  const parts = await Promise.all(Array.from({ length: manifest.parts }, (_, index) => request(`/api/admin/state-chunks/${index}?view=studio&revision=${manifest.revision}`)));
  assert.ok(parts.every(part => part.status === 200));
  const bytes = Buffer.concat(parts.map(part => Buffer.from(part.data.base64, 'base64')));
  assert.equal(bytes.length, manifest.totalBytes);
  const state = JSON.parse(bytes);
  assert.equal(state.entries.find(entry => entry.slug === 'large-studio-note-0').body.length, 180000);
  assert.ok(!state.workspace.some(row => row.id.startsWith('history:')));
  assert.equal((await request(`/api/admin/state-chunks/0?revision=${manifest.revision}`)).status, 409);
});

test('first-run setup is local, one-time, scrypt-backed, and sessions are HttpOnly', async t => {
  const { request, store, base, setCookie } = await fixture(t, false);
  assert.deepEqual((await request('/api/session')).data, { authenticated: false, needsSetup: true });
  assert.equal((await request('/api/admin/state')).status, 401);
  const externalStatus = await new Promise((resolve, reject) => {
    const raw = httpRequest(base + '/api/setup', { method: 'POST', headers: { Host: 'external.example', 'Content-Type': 'application/json' } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
    raw.on('error', reject); raw.end(JSON.stringify({ password }));
  });
  assert.equal(externalStatus, 403);
  assert.equal((await request('/api/setup', { method: 'POST', body: { password: 'short' } })).status, 400);
  const setup = await request('/api/setup', { method: 'POST', body: { password }, origin: base });
  assert.equal(setup.status, 201);
  assert.match(setup.headers.get('set-cookie'), /HttpOnly/); assert.match(setup.headers.get('set-cookie'), /SameSite=Strict/);
  setCookie(setup.headers.get('set-cookie').split(';')[0]);
  assert.deepEqual((await request('/api/session')).data, { authenticated: true, needsSetup: false });
  assert.equal((await request('/api/setup', { method: 'POST', body: { password } })).status, 409);
  const saved = store.getConfig('password'); assert.notEqual(saved.key, password); assert.equal(saved.key.length, 128); assert.equal(saved.salt.length, 32);
  const exported = await request('/api/export'); assert.equal(exported.status, 200);
  assert.ok(!JSON.stringify(exported.data).includes(saved.key)); assert.ok(!JSON.stringify(exported.data).includes(saved.salt));
  assert.equal((await request('/api/logout', { method: 'POST', body: {} })).status, 200);
  assert.equal((await request('/api/admin/state')).status, 401);
  assert.equal((await request('/api/login', { method: 'POST', body: { password: 'incorrect' } })).status, 401);
  const login = await request('/api/login', { method: 'POST', body: { password } }); assert.equal(login.status, 200);
  setCookie(login.headers.get('set-cookie').split(';')[0]); assert.equal((await request('/api/admin/state')).status, 200);
});

test('every write endpoint and full export require authentication; cross-origin writes fail', async t => {
  const { request, base } = await fixture(t);
  for (const path of ['domains', 'entries', 'relations', 'roadmaps', 'content-types', 'relation-types']) {
    assert.equal((await request(`/api/${path}`, { method: 'POST', body: {}, auth: false })).status, 401);
    assert.equal((await request(`/api/${path}/missing`, { method: 'PUT', body: {}, auth: false })).status, 401);
    assert.equal((await request(`/api/${path}/missing`, { method: 'DELETE', auth: false })).status, 401);
  }
  assert.equal((await request('/api/settings', { method: 'PUT', body: {}, auth: false })).status, 401);
  assert.equal((await request('/api/import', { method: 'POST', body: {}, auth: false })).status, 401);
  assert.equal((await request('/api/export', { auth: false })).status, 401);
  assert.equal((await request('/api/entries', { method: 'POST', body: publicEntry(), origin: 'https://hostile.example' })).status, 403);
  assert.equal((await request('/api/entries', { method: 'POST', body: publicEntry(), origin: base, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await request('/api/logout', { method: 'POST', body: {}, origin: 'null' })).status, 403);
  assert.equal((await request('/api/entries', { method: 'POST', body: publicEntry(), origin: base })).status, 201);
});

test('public state, direct reading, graph, roadmaps, sitemap and RSS exclude private ancestry', async t => {
  const { request, store } = await fixture(t);
  const parent = store.create('domains', { slug: 'private-parent', name: '私有父领域', visibility: 'private' });
  const child = store.create('domains', { slug: 'public-child', name: '公开子领域', parentId: parent.id, visibility: 'public' });
  const hidden = store.create('entries', publicEntry({ slug: 'hidden-by-parent', domainId: child.id }));
  const draft = store.create('entries', publicEntry({ slug: 'public-draft', status: 'draft' }));
  const privateNote = store.create('entries', publicEntry({ slug: 'private-note', visibility: 'private' }));
  const unlisted = store.create('entries', publicEntry({ slug: 'unlisted-link', visibility: 'unlisted' }));
  const visible = store.create('entries', publicEntry({ slug: 'visible-note' }));
  for (const item of [hidden, draft, privateNote, unlisted]) store.create('relations', { sourceId: visible.id, targetId: item.id, type: 'related' });
  store.create('roadmaps', { title: 'Public roadmap', domainId: 'mathematics', visibility: 'public', steps: [hidden, draft, privateNote, unlisted, visible].map(item => ({ id: item.id, title: item.slug, entryId: item.id, completed: false })) });
  store.create('roadmaps', { title: 'hidden-roadmap', domainId: child.id, visibility: 'public', steps: [] });
  const state = (await request('/api/state', { auth: false })).data;
  assert.ok(!state.domains.some(item => [parent.id, child.id].includes(item.id)));
  for (const item of [hidden, draft, privateNote, unlisted]) {
    assert.ok(!state.entries.some(entry => entry.id === item.id));
    assert.ok(!state.relations.some(edge => edge.sourceId === item.id || edge.targetId === item.id));
    assert.ok(!state.roadmaps.some(roadmap => roadmap.steps.some(step => step.entryId === item.id)));
    for (const path of ['/sitemap.xml', '/feed.xml']) assert.ok(!(await request(path, { auth: false })).data.includes(item.slug));
  }
  assert.ok(!state.roadmaps.some(item => item.title === 'hidden-roadmap'));
  for (const item of [hidden, draft, privateNote]) assert.equal((await request(`/api/entries/${item.slug}`, { auth: false })).status, 404);
  assert.equal((await request(`/api/entries/${unlisted.slug}`, { auth: false })).status, 200);
  assert.equal((await request(`/api/entries/${visible.slug}`, { auth: false })).status, 200);
  assert.ok((await request('/api/admin/state')).data.entries.some(item => item.id === hidden.id));
});

test('domain CRUD validates hierarchy cycles, duplicates and deletion dependencies', async t => {
  const { request } = await fixture(t);
  const parent = await request('/api/domains', { method: 'POST', body: { name: '新领域', slug: '新领域' } }); assert.equal(parent.status, 201);
  const child = await request('/api/domains', { method: 'POST', body: { name: '子领域', slug: 'child', parentId: parent.data.id } }); assert.equal(child.status, 201);
  assert.equal((await request(`/api/domains/${parent.data.id}`, { method: 'PUT', body: { parentId: child.data.id } })).status, 400);
  assert.equal((await request(`/api/domains/${child.data.id}`, { method: 'PUT', body: { parentId: child.data.id } })).status, 400);
  assert.equal((await request('/api/domains', { method: 'POST', body: { name: '重复', slug: '新领域' } })).status, 409);
  assert.equal((await request('/api/domains', { method: 'POST', body: { name: '缺失父级', slug: 'bad-parent', parentId: 'missing' } })).status, 400);
  assert.equal((await request(`/api/domains/${parent.data.id}`, { method: 'DELETE' })).status, 409);
  assert.equal((await request(`/api/domains/${child.data.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await request(`/api/domains/${parent.data.id}`, { method: 'DELETE' })).status, 204);
});

test('entry validation checks enums, slugs, URLs and types; deletion removes dangling references', async t => {
  const { request, store } = await fixture(t);
  for (const bad of [{ status: 'unknown' }, { visibility: 'unknown' }, { maturity: 'unknown' }, { type: 'missing' }, { domainId: 'missing' }, { slug: '../escape' }, { url: 'javascript:alert(1)' }, { tags: 'one-tag' }, { featured: 'yes' }]) {
    assert.equal((await request('/api/entries', { method: 'POST', body: publicEntry(bad) })).status, 400);
  }
  const created = await request('/api/entries', { method: 'POST', body: publicEntry() }); assert.equal(created.status, 201);
  assert.equal((await request('/api/entries', { method: 'POST', body: publicEntry() })).status, 409);
  const updated = await request(`/api/entries/${created.data.id}`, { method: 'PUT', body: { title: '更新后的标题' } }); assert.equal(updated.data.title, '更新后的标题'); assert.equal(updated.data.createdAt, created.data.createdAt);
  const relation = store.create('relations', { sourceId: created.data.id, targetId: 'manifolds-intuition', type: 'related' });
  const roadmap = store.create('roadmaps', { title: 'Test', domainId: 'mathematics', steps: [{ title: 'Keep title', entryId: created.data.id }] });
  assert.equal((await request(`/api/entries/${created.data.id}`, { method: 'DELETE' })).status, 204);
  assert.equal(store.get('relations', relation.id), null); assert.equal(store.get('roadmaps', roadmap.id).steps[0].entryId, null);
  assert.equal((await request('/api/entries/test-entry')).status, 404);
});

test('dynamic content types and relation types support metadata and safe deletion', async t => {
  const { request } = await fixture(t);
  const custom = { id: 'experiment', label: '实验', description: '可扩展类型', fields: [{ key: 'score', label: '数值', type: 'number' }, { key: 'source', label: '来源', type: 'url' }] };
  assert.equal((await request('/api/content-types', { method: 'POST', body: custom })).status, 201);
  assert.equal((await request('/api/entries', { method: 'POST', body: publicEntry({ type: 'experiment', metadata: { score: 'invalid' } }) })).status, 400);
  assert.equal((await request('/api/entries', { method: 'POST', body: publicEntry({ type: 'experiment', metadata: { source: 'data:text/plain,test' } }) })).status, 400);
  const entry = await request('/api/entries', { method: 'POST', body: publicEntry({ type: 'experiment', metadata: { score: 3.14, source: 'https://example.org/' } }) }); assert.equal(entry.status, 201);
  assert.equal((await request('/api/content-types/experiment', { method: 'DELETE' })).status, 409);
  assert.equal((await request('/api/content-types/experiment', { method: 'PUT', body: { fields: [{ key: 'score', label: '数值', type: 'text' }] } })).status, 400);
  assert.equal((await request('/api/relation-types', { method: 'POST', body: { id: 'supports', label: '支持' } })).status, 201);
  const relation = await request('/api/relations', { method: 'POST', body: { sourceId: entry.data.id, targetId: 'manifolds-intuition', type: 'supports' } }); assert.equal(relation.status, 201);
  assert.equal((await request('/api/relation-types/supports', { method: 'DELETE' })).status, 409);
  assert.equal((await request(`/api/relations/${relation.data.id}`, { method: 'PUT', body: { targetId: 'tangent-space' } })).status, 200);
  assert.equal((await request(`/api/relations/${relation.data.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await request('/api/relation-types/supports', { method: 'DELETE' })).status, 204);
  assert.equal((await request(`/api/entries/${entry.data.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await request('/api/content-types/experiment', { method: 'DELETE' })).status, 204);
});

test('relations and roadmaps reject missing endpoints and duplicate steps', async t => {
  const { request } = await fixture(t);
  for (const body of [{ sourceId: 'missing', targetId: 'tangent-space', type: 'related' }, { sourceId: 'tangent-space', targetId: 'tangent-space', type: 'related' }, { sourceId: 'manifolds-intuition', targetId: 'tangent-space', type: 'missing' }]) assert.equal((await request('/api/relations', { method: 'POST', body })).status, 400);
  assert.equal((await request('/api/roadmaps', { method: 'POST', body: { title: 'Test', domainId: 'mathematics', steps: [{ title: 'Bad', entryId: 'missing' }] } })).status, 400);
  assert.equal((await request('/api/roadmaps', { method: 'POST', body: { title: 'Test', domainId: 'mathematics', steps: [{ id: 'same', title: 'A' }, { id: 'same', title: 'B' }] } })).status, 400);
  const roadmap = await request('/api/roadmaps', { method: 'POST', body: { title: 'Test', domainId: 'mathematics', steps: [{ title: 'Valid', entryId: 'tangent-space' }] } }); assert.equal(roadmap.status, 201);
  assert.equal((await request(`/api/roadmaps/${roadmap.data.id}`, { method: 'PUT', body: { steps: [{ title: 'Updated', completed: true }] } })).data.steps[0].completed, true);
  assert.equal((await request(`/api/roadmaps/${roadmap.data.id}`, { method: 'DELETE' })).status, 204);
});

test('Markdown import forces private drafts, handles YAML and collisions, and resolves wikilinks', async t => {
  const { request, store } = await fixture(t);
  const files = [
    { name: 'Alpha.md', content: '---\ntitle: Alpha\nslug: imported-alpha\nstatus: published\nvisibility: public\ntags: [one, two]\n---\n# Alpha\nSee [[Beta|第二条]] and [[Missing]].' },
    { name: 'Beta.md', content: '---\ntitle: Beta\n---\n# Beta\nA note.' },
    { name: 'broken.md', content: '---\ntitle: [broken\n---\nText' },
  ];
  const result = await request('/api/import', { method: 'POST', body: { domainId: 'mathematics', files } }); assert.equal(result.status, 200); assert.equal(result.data.imported, 2); assert.equal(result.data.warnings.length, 2);
  const alpha = store.all('entries').find(item => item.slug === 'imported-alpha'); const beta = store.all('entries').find(item => item.slug === 'beta');
  assert.equal(alpha.status, 'draft'); assert.equal(alpha.visibility, 'private'); assert.deepEqual(alpha.tags, ['one', 'two']); assert.match(alpha.body, /\[\[beta\|第二条\]\]/);
  assert.ok(store.all('relations').some(item => item.sourceId === alpha.id && item.targetId === beta.id && item.type === 'references'));
  assert.equal((await request('/api/entries/imported-alpha', { auth: false })).status, 404);
  const second = await request('/api/import', { method: 'POST', body: { domainId: 'mathematics', files: files.slice(0, 2) } }); assert.equal(second.data.imported, 2); assert.ok(second.data.warnings.some(item => item.includes('标识冲突')));
  const alpha2 = store.all('entries').find(item => item.slug === 'imported-alpha-2'); const beta2 = store.all('entries').find(item => item.slug === 'beta-2');
  assert.match(alpha2.body, /\[\[beta-2\|第二条\]\]/); assert.ok(store.all('relations').some(item => item.sourceId === alpha2.id && item.targetId === beta2.id));
});

test('SQLite content and administrator configuration survive reopening', () => {
  const folder = mkdtempSync(join(tmpdir(), 'universe-test-')); const filename = join(folder, 'test.sqlite');
  try {
    const first = createStore(filename); const entry = first.create('entries', publicEntry({ slug: 'persisted-note' })); first.setConfig('password', { salt: 'test', key: 'test' }); first.close();
    const second = createStore(filename); assert.equal(second.get('entries', entry.id).slug, 'persisted-note'); assert.deepEqual(second.getConfig('password'), { salt: 'test', key: 'test' }); assert.equal(second.all('entries').length, 15); second.close();
  } finally { if (!folder.startsWith(join(tmpdir(), 'universe-test-'))) throw new Error('Unexpected temporary directory'); rmSync(folder, { recursive: true, force: true }); }
});
