import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/index.mjs';
import { diffStates } from '../server/cloud.mjs';
import { seedData } from '../server/seed.mjs';

const ownerEmail = 'owner@example.test';
const password = 'cloud-test-password-2026';
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('MFA pending sessions keep cookies but cannot read private state; verification upgrades session',async t=>{
 const factor='11111111-1111-4111-8111-111111111111',challenge='22222222-2222-4222-8222-222222222222';
 const jwt=aal=>`header.${Buffer.from(JSON.stringify({aal,session_id:challenge})).toString('base64url')}.signature`;
 const {login,request,setCookie,calls}=await fixture(t,{
  '/auth/v1/token':()=>json({access_token:jwt('aal1'),refresh_token:'refresh',expires_in:3600}),
  '/auth/v1/user':()=>json({id:'owner-id',email_confirmed_at:'2026-10-07',factors:[{id:factor,status:'verified',factor_type:'totp'}]}),
  '/rest/v1/rpc/is_site_owner_identity':()=>json(true),
  '/rest/v1/rpc/site_sessions':()=>json([]),
  [`/auth/v1/factors/${factor}/challenge`]:()=>json({id:challenge}),
  [`/auth/v1/factors/${factor}/verify`]:({input})=>input.code==='123456'?json({access_token:jwt('aal2'),refresh_token:'upgraded',expires_in:3600}):json({error_code:'mfa_verification_failed'},422),
 });
 const result=await login();assert.equal(result.data.mfaRequired,true);assert.equal(result.data.authenticated,false);
 const boot=await request('/api/studio/bootstrap');assert.equal(boot.data.session.mfaRequired,true);assert.equal(boot.data.state,null);assert.ok(!calls.some(call=>call.path==='/rest/v1/rpc/universe_state'));
 assert.equal((await request('/api/admin/state')).status,401);const session=await request('/api/session');assert.equal(session.data.mfaRequired,true);assert.equal(session.headers.getSetCookie().length,0);
 const info=await request('/api/security');assert.equal(info.data.factors[0].id,factor);assert.deepEqual(info.data.sessions,[]);
 assert.equal((await request('/api/security/challenge',{method:'POST',body:{factorId:factor}})).status,200);
 assert.equal((await request('/api/security/verify',{method:'POST',body:{factorId:factor,challengeId:challenge,code:'000000'}})).status,400);
 const verified=await request('/api/security/verify',{method:'POST',body:{factorId:factor,challengeId:challenge,code:'123456'}});assert.equal(verified.status,200);
 setCookie(verified.headers.getSetCookie().map(v=>v.split(';')[0]).join('; '));assert.equal((await request('/api/admin/state')).status,200);assert.ok(calls.some(c=>c.path.endsWith('is_site_owner_identity')));
});

test('revoked cloud sessions are rejected even when Auth user is still valid',async t=>{
 const {request,setCookie}=await fixture(t,{'/rest/v1/rpc/is_site_owner':()=>json(false)});setCookie('universe_cloud_access=old-jwt; universe_cloud_refresh=old-refresh');assert.equal((await request('/api/admin/state')).status,401);assert.equal((await request('/api/security')).status,403);
});

test('Obsidian bearer tokens authorize only plugin routes and always verify owner',async t=>{
 const {request,calls}=await fixture(t);
 const headers={Authorization:'Bearer valid-owner-jwt'};
 assert.equal((await request('/api/obsidian/session',{auth:false,headers})).status,200);
 assert.ok(calls.some(call=>call.path==='/auth/v1/user'&&call.token==='Bearer valid-owner-jwt'));
 assert.ok(calls.some(call=>call.path==='/rest/v1/rpc/is_site_owner'));
 assert.equal((await request('/api/admin/state',{auth:false,headers})).status,401);
 assert.equal((await request('/api/obsidian/index',{auth:false,headers})).status,200);
});
test('forgot password does not send mail to non-owner and reset requires owner validation',async t=>{
 let recoveryCalls=0;
 const {request}=await fixture(t,{'/auth/v1/recover':()=>{recoveryCalls++;return json({});},'/auth/v1/user':({options})=>options.method==='PUT'?json({id:'owner-id'}):json({id:'owner-id',email:ownerEmail,email_confirmed_at:'2026-10-07T00:00:00Z'})});
 assert.equal((await request('/api/forgot-password',{method:'POST',body:{email:'other@example.test'},auth:false})).status,200);assert.equal(recoveryCalls,0);
 assert.equal((await request('/api/forgot-password',{method:'POST',body:{email:ownerEmail},auth:false})).status,200);assert.equal(recoveryCalls,1);
 assert.equal((await request('/api/reset-password',{method:'POST',body:{accessToken:'valid-owner-jwt',password:'short'},auth:false})).status,400);
 assert.equal((await request('/api/reset-password',{method:'POST',body:{accessToken:'valid-owner-jwt',password},auth:false})).status,200);
});
async function fixture(t, overrides = {}) {
  const state = seedData();
  const calls = [];
  let mutations = [], revision = 5;
  const fetchImpl = async (url, options) => {
    const path = new URL(url).pathname, query = new URL(url).search;
    const input = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, query, input, token: options.headers.Authorization });
    const override = overrides[path];
    if (override) return override({ url, options, input, state, calls });
    if (path === '/auth/v1/token') return json({ access_token: 'valid-owner-jwt', refresh_token: 'valid-refresh-token', expires_in: 3600 });
    if (path === '/auth/v1/user') return json({ id: 'owner-id', email: ownerEmail, email_confirmed_at: '2026-10-07T00:00:00Z' });
    if (path === '/rest/v1/rpc/is_site_owner') return json(true);
    if (path === '/rest/v1/rpc/universe_state') return json({ state, revision });
    if (path === '/rest/v1/knowledge_workspace') {
      const key = new URL(url).searchParams.get('id')?.slice(3);
      const row = (state.workspace || []).find(row => row.id === key);
      return json(row ? [{ value: row.value }] : []);
    }
    if (path === '/rest/v1/rpc/mutate_universe') { mutations = input.changes; revision++; return json(revision); }
    if (path === '/rest/v1/rpc/read_node_by_slug') return json(input.requested_slug === 'known-unlisted' ? { id: 'known', slug: 'known-unlisted', title: 'Unlisted', domain_id: 'mathematics', visibility: 'unlisted', status: 'published', tags: ['tag'] } : null);
    if (path === '/auth/v1/logout') return new Response(null, { status: 204 });
    throw new Error(`Unexpected mock request ${path}`);
  };
  const { app, store } = createApp({ mode: 'supabase', cloudOptions: { url: 'https://cloud.example.test', key: 'publishable-test-key', ownerEmail, fetchImpl } });
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  async function request(path, { method = 'GET', body, auth = true, headers = {} } = {}) {
    const response = await fetch(base + path, { method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(auth && cookie ? { Cookie: cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data, headers: response.headers };
  }
  async function login() { const result = await request('/api/login', { method: 'POST', body: { email: ownerEmail, password } }); cookie = result.headers.getSetCookie().map(value => value.split(';')[0]).join('; '); return result; }
  return { request, login, calls, state, store, setCookie(value) { cookie = value; }, mutations: () => mutations };
}

test('cloud login verifies confirmed user and owner RPC, keeps tokens only in HttpOnly cookies', async t => {
  const { request, login, calls } = await fixture(t);
  assert.deepEqual((await request('/api/session')).data, { mode: 'supabase', authenticated: false, needsSetup: false, canSignup: false });
  assert.equal((await request('/api/admin/state')).status, 401);
  assert.equal((await request('/api/setup', { method: 'POST', body: { password } })).status, 409);
  const result = await login(); assert.equal(result.status, 200);
  assert.equal(result.data.canSignup, false);
  assert.equal(result.headers.getSetCookie().length, 2);
  for (const value of result.headers.getSetCookie()) { assert.match(value, /HttpOnly/); assert.match(value, /SameSite=Strict/); }
  assert.ok(!JSON.stringify(result.data).includes('jwt')); assert.ok(!JSON.stringify(result.data).includes('refresh'));
  assert.ok(calls.some(call => call.path === '/auth/v1/user'));
  assert.ok(calls.some(call => call.path === '/rest/v1/rpc/is_site_owner'));
  assert.equal((await request('/api/admin/state')).status, 200);
  assert.equal((await request('/api/session')).data.authenticated, true);
});

test('cloud bootstrap performs one fresh identity check and one state read; anonymous bootstrap reads no data', async t => {
  const { request, login, calls } = await fixture(t);
  const anonymous = await request('/api/studio/bootstrap?format=chunks');
  assert.equal(anonymous.data.state, null);assert.equal(calls.length, 0);
  await login();
  const before = calls.length;
  const bootstrap = await request('/api/studio/bootstrap?format=chunks');
  assert.equal(bootstrap.status, 200);assert.equal(bootstrap.data.session.authenticated, true);assert.ok(bootstrap.data.state.entries.length);
  assert.deepEqual(calls.slice(before).map(call => call.path).sort(), ['/auth/v1/user', '/rest/v1/rpc/is_site_owner', '/rest/v1/rpc/universe_state'].sort());
});

test('cloud validates owner and identity concurrently without caching the revocation check', async t => {
  let releaseUser, ownerStarted = false, userWaitedForOwner = false, revoked = false;
  const { request, setCookie } = await fixture(t, {
    '/auth/v1/user': async () => {
      await new Promise(resolve => { releaseUser = resolve; setTimeout(resolve, 200).unref(); });
      userWaitedForOwner = ownerStarted;
      return json({ id: 'owner-id', email_confirmed_at: '2026-10-07' });
    },
    '/rest/v1/rpc/is_site_owner': () => { ownerStarted = true; releaseUser?.(); return json(!revoked); },
  });
  setCookie('universe_cloud_access=valid-owner-jwt');
  assert.equal((await request('/api/studio/bootstrap')).data.session.authenticated, true);
  assert.equal(userWaitedForOwner, true, 'owner check starts while identity lookup is still in progress');
  revoked = true;
  assert.equal((await request('/api/studio/bootstrap')).data.session.authenticated, false);
});

test('cloud preferences use an owner-scoped row read instead of loading all history', async t => {
  const { request, setCookie, calls, state } = await fixture(t);
  state.workspace = [{ id: 'preferences', value: { view: 'table', favorites: ['tangent-space'] } }];
  setCookie('universe_cloud_access=valid-owner-jwt');
  const result = await request('/api/workbench/preferences');
  assert.equal(result.status, 200);assert.deepEqual(result.data, state.workspace[0].value);
  assert.ok(!calls.some(call => call.path === '/rest/v1/rpc/universe_state'));
  const rowRead = calls.find(call => call.path === '/rest/v1/knowledge_workspace');
  assert.equal(rowRead.token, 'Bearer valid-owner-jwt');assert.match(rowRead.query, /id=eq.preferences/);
});

test('cloud public endpoints always use anonymous RLS even when owner cookies are sent', async t => {
  const { request, login, calls } = await fixture(t); await login();
  assert.equal((await request('/api/state')).status, 200);
  assert.equal(calls.at(-1).path, '/rest/v1/rpc/universe_state'); assert.equal(calls.at(-1).token, undefined);
  const unlisted = await request('/api/entries/known-unlisted'); assert.equal(unlisted.status, 200); assert.equal(unlisted.data.domainId, 'mathematics');
  assert.equal(calls.at(-1).token, undefined); assert.equal(calls.at(-1).input.requested_slug, 'known-unlisted');
  assert.equal((await request('/api/entries/missing')).status, 404);
});

test('cloud rejects unauthorized accounts and disables website signup for every email', async t => {
  const { request, calls } = await fixture(t, { '/rest/v1/rpc/is_site_owner': () => json(false) });
  const login = await request('/api/login', { method: 'POST', body: { email: ownerEmail, password } });
  assert.equal(login.status, 403); assert.equal(login.headers.getSetCookie().length, 0);
  const before = calls.length;
  assert.equal((await request('/api/signup', { method: 'POST', body: { email: 'stranger@example.test', password } })).status, 403);
  assert.equal(calls.length, before);
  const signup = await request('/api/signup', { method: 'POST', body: { email: ownerEmail, password } });
  assert.equal(signup.status, 403); assert.match(signup.data.error, /不开放管理员注册/); assert.equal(signup.headers.getSetCookie().length, 0);
  assert.equal(calls.length, before, 'blocked signup must not contact Supabase Auth or send email');
  assert.equal((await request('/api/signup', { method: 'POST', body: {} })).status, 403);
  assert.equal(calls.length, before);
});

test('cloud mutation validates the exact owner snapshot and commits only a minimal optimistic diff', async t => {
  const { request, login, mutations, calls } = await fixture(t); await login();
  const invalid = await request('/api/domains', { method: 'POST', body: { name: 'Invalid', slug: '../bad', visibility: 'public' } });
  assert.equal(invalid.status, 400); assert.equal(mutations().length, 0);
  const created = await request('/api/domains', { method: 'POST', body: { name: '新学科', slug: 'new-topic', visibility: 'private', template: 'standard' } });
  assert.equal(created.status, 201); assert.equal(mutations().length, 1);
  assert.equal(mutations()[0].collection, 'domains'); assert.equal(mutations()[0].value.name, '新学科');
  assert.equal(calls.at(-1).input.expected_revision, 5); assert.equal(calls.at(-1).token, 'Bearer valid-owner-jwt');
});

test('cloud concurrent edits report conflict without retrying over a newer snapshot', async t => {
  const { request, login, calls } = await fixture(t, { '/rest/v1/rpc/mutate_universe': () => json({ code: '40001' }, 409) }); await login();
  const result = await request('/api/settings', { method: 'PUT', body: { author: 'Concurrent test author' } });
  assert.equal(result.status, 409); assert.match(result.data.error, /另一窗口/);
  assert.equal(calls.filter(call => call.path === '/rest/v1/rpc/mutate_universe').length, 1);
});

test('expired cloud sessions refresh once across simultaneous admin requests', async t => {
  const { request, setCookie, calls } = await fixture(t, { '/auth/v1/user': ({ options }) => options.headers.Authorization === 'Bearer expired' ? json({ code: 'bad_jwt' }, 401) : json({ id: 'owner-id', email_confirmed_at: '2026-10-07T00:00:00Z' }) });
  setCookie('universe_cloud_access=expired; universe_cloud_refresh=refresh-me');
  const results = await Promise.all([request('/api/session'), request('/api/admin/state')]);
  for (const result of results) { assert.equal(result.status, 200); assert.equal(result.headers.getSetCookie().length, 2); }
  assert.equal(calls.filter(call => call.path === '/auth/v1/token' && call.query.includes('refresh_token')).length, 1);
});

test('cloud import previews stay read-only and confirmed imports commit private notes atomically', async t => {
  const { request, login, mutations } = await fixture(t);
  const input = { sourceId: 'cloud-test-vault', domainId: 'mathematics', files: [{ name: 'Geometry/Test.md', content: '---\nvisibility: public\nstatus: published\n---\n# Cloud import test\n\nA private imported note.' }] };
  assert.equal((await request('/api/import/preview', { method: 'POST', body: input })).status, 401);
  assert.equal((await request('/api/media')).status, 401);
  assert.equal((await request('/api/media', { method: 'POST', body: {} })).status, 401);
  await login();
  const preview = await request('/api/import/preview', { method: 'POST', body: input });
  assert.equal(preview.status, 200); assert.equal(preview.data.files[0].action, 'create'); assert.equal(mutations().length, 0);
  const imported = await request('/api/import', { method: 'POST', body: { ...input, revision: preview.data.revision } });
  assert.equal(imported.status, 200); assert.equal(imported.data.created, 1);
  assert.equal(mutations().length, 1); const entry = mutations()[0].value;
  assert.equal(entry.status, 'draft'); assert.equal(entry.visibility, 'private'); assert.equal(entry.metadata.importPath, 'Geometry/Test.md');
});

test('state diff ignores object key ordering and preserves dependent deletion order', () => {
  const original = seedData();
  const reordered = Object.fromEntries(Object.entries(original).map(([key, value]) => [key, Array.isArray(value) ? value.map(row => Object.fromEntries(Object.entries(row).reverse())) : value]));
  assert.deepEqual(diffStates(original, reordered), []);
  const next = structuredClone(original); const removed = next.entries.pop();
  next.relations = next.relations.filter(row => row.sourceId !== removed.id && row.targetId !== removed.id);
  const changes = diffStates(original, next); const entryIndex = changes.findIndex(item => item.collection === 'entries');
  assert.ok(changes.slice(entryIndex + 1).every(item => item.collection !== 'relations'));
});
