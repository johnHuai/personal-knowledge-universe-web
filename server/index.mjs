import express from 'express';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createStore, ValidationError, fail } from './store.mjs';
import { mountImportRoutes } from './import-routes.mjs';
import { createCloudRuntime } from './cloud.mjs';
import { mountWorkspaceRoutes } from './workspace-routes.mjs';
import { mountExtensionRoutes } from './extensions.mjs';
import { mountRestoreRoutes } from './restore-jobs.mjs';
import { mountNextRoutes } from './next-routes.mjs';
import { mountExtractionRoutes } from './extraction-routes.mjs';
import { stateDigest,stableJSON } from './backup.mjs';
import { mountOperationsRoutes } from './operations.mjs';

const COOKIE = 'universe_session';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const localAddress = address => address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
const hash = token => createHash('sha256').update(token).digest('hex');
const xml = value => String(value).replace(/[<>&"']/g, character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[character]);
function cookieToken(req) {
  const value = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  return value && /^[a-f0-9]{64}$/.test(value) ? value : null;
}
function checkOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') fail('拒绝跨站写入请求。', 403);
  const origin = req.headers.origin;
  if (origin) {
    try { const parsed = new URL(origin); if (!['http:', 'https:'].includes(parsed.protocol) || parsed.host !== req.headers.host || parsed.origin !== origin) fail('写入请求必须来自同一站点。', 403); }
    catch (error) { if (error instanceof ValidationError) throw error; fail('请求来源无效。', 403); }
  }
}
function passwordKey(password, salt) { return scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }); }

export function createApp({ dbPath = process.env.UNIVERSE_DB || resolve('data/universe.sqlite'), mode = process.env.DATABASE_MODE || 'local', cloudOptions, mediaDirectory } = {}) {
  if (!['local', 'supabase'].includes(mode)) throw new Error('DATABASE_MODE 仅支持 local 或 supabase。');
  const cloud = mode === 'supabase' ? createCloudRuntime(cloudOptions) : null;
  const store = cloud?.store || createStore(dbPath);
  const app = express();
  app.disable('x-powered-by');
  // Reverse proxies must preserve Host; never trust forwarding headers for local setup.
  app.set('trust proxy', false);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', express.json({ limit: '12mb', strict: true }));
  app.use('/api', (req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      checkOrigin(req);
      if (req.method !== 'DELETE' && !req.is('application/json')) fail('请求应使用 application/json。', 415);
    }
    next();
  });
  const sessionValid = (req, res) => {
    if (cloud) return cloud.authenticate(req, res);
    const token = cookieToken(req); if (!token) return false;
    const row = store.db.prepare('SELECT expires FROM sessions WHERE token=?').get(hash(token));
    return !!row && row.expires > Date.now();
  };
  const requireAuth = async (req, res, next) => { if (!await sessionValid(req, res)) fail('请先登录 Knowledge Studio。', 401); next(); };
  function setSession(req, res) {
    const old = cookieToken(req); if (old) store.db.prepare('DELETE FROM sessions WHERE token=?').run(hash(old));
    const token = randomBytes(32).toString('hex');
    store.db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    store.db.prepare('INSERT INTO sessions(token,expires) VALUES(?,?)').run(hash(token), Date.now() + SESSION_TTL);
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: req.secure || process.env.COOKIE_SECURE === 'true', path: '/', maxAge: SESSION_TTL });
  }
  const attempts = new Map();
  function loginRateLimit(req) {
    const key = req.socket.remoteAddress || 'unknown'; const now = Date.now(); const cutoff = now - 15 * 60 * 1000;
    for (const [address, values] of attempts) if (!values.some(time => time > cutoff)) attempts.delete(address);
    const times = (attempts.get(key) ?? []).filter(time => time > cutoff);
    if (times.length >= 10) fail('尝试过于频繁，请 15 分钟后再试。', 429);
    times.push(now); attempts.set(key, times);
  }
  app.get('/api/session', async (req, res) => {
    const authenticated = await sessionValid(req, res);
    res.json(cloud ? cloud.sessionInfo(authenticated, req) : { authenticated, needsSetup: !store.getConfig('password') });
  });
  app.post('/api/setup', (req, res) => {
    if (cloud) fail('云端模式请使用已有管理员账号登录。', 409);
    let hostname; try { hostname = new URL(`http://${req.headers.host}`).hostname; } catch { fail('主机名无效。', 403); }
    if (!localAddress(req.socket.remoteAddress) || !['localhost', '127.0.0.1', '[::1]'].includes(hostname)) fail('首次设置仅允许从本机 localhost 访问。', 403);
    if (store.getConfig('password')) fail('管理员已经设置，请使用登录。', 409);
    const password = req.body?.password;
    if (typeof password !== 'string' || password.length < 12 || password.length > 256) fail('密码须为 12–256 个字符。');
    const salt = randomBytes(16).toString('hex');
    store.setConfig('password', { salt, key: passwordKey(password, salt).toString('hex') });
    setSession(req, res); res.status(201).json({ authenticated: true, needsSetup: false });
  });
  app.post('/api/login', async (req, res) => {
    loginRateLimit(req);
    if (cloud) { await cloud.login(req, res); attempts.delete(req.socket.remoteAddress || 'unknown'); return; }
    const saved = store.getConfig('password');
    const password = req.body?.password;
    if (!saved) fail('请先在本机完成管理员设置。', 409);
    if (typeof password !== 'string' || password.length > 256 || !timingSafeEqual(passwordKey(password, saved.salt), Buffer.from(saved.key, 'hex'))) fail('密码不正确。', 401);
    attempts.delete(req.socket.remoteAddress || 'unknown');
    setSession(req, res); res.json({ authenticated: true, needsSetup: false });
  });
  app.post('/api/signup', async (req, res) => {
    if (!cloud) fail('本地模式请在本机设置管理员密码。', 409);
    loginRateLimit(req); await cloud.signup(req, res);
  });
  app.post('/api/forgot-password', async (req, res) => { if (!cloud) fail('本地管理员请通过本机管理恢复账号。', 409); loginRateLimit(req); await cloud.forgotPassword(req, res); });
  app.post('/api/reset-password', async (req, res) => { if (!cloud) fail('本地模式不支持邮件重置。', 409); loginRateLimit(req); await cloud.resetPassword(req, res); });
  app.get('/api/security', async (req, res) => {
    if (cloud) return cloud.security(req, res);
    if (!await sessionValid(req, res)) fail('请先登录。', 401);
    res.json({mode: 'local', available: false, factors: [], sessions: [], mfaRequired: false, aal: 'aal1'});
  });
  for (const action of ['enroll', 'challenge', 'verify', 'unenroll', 'revoke']) app.post(`/api/security/${action}`, async (req, res) => {
    if (!cloud) fail('此账号功能仅在 Supabase 云端模式可用。', 409);
    loginRateLimit(req); await cloud.security(req, res, action);
  });
  app.post('/api/logout', async (req, res) => {
    if (cloud) { await cloud.logout(req, res); return; }
    const token = cookieToken(req); if (token) store.db.prepare('DELETE FROM sessions WHERE token=?').run(hash(token));
    res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', secure: req.secure || process.env.COOKIE_SECURE === 'true', path: '/' });
    res.json({ authenticated: false, needsSetup: !store.getConfig('password') });
  });
  app.get('/api/state', async (req, res) => res.json(await store.getState(false)));
  app.get('/api/entries/:slug', async (req, res) => { const entry = await store.getPublicEntry(req.params.slug.normalize('NFC')); if (!entry) fail('条目不存在或尚未公开。', 404); res.json(entry); });
  // The editor loads a note's revision history on demand. Shipping every saved
  // revision and every trashed note during login grows with all past edits.
  const adminState = async (req, studio = req.query.view === 'studio') => {
    const state = await store.getState(true, req.universeAccessToken);
    state.workspace = (state.workspace || []).filter(row => !row.id.startsWith('restore-stage:') && (!studio || !/^(history|trash):/.test(row.id)));
    return state;
  };
  function stateResponse(state, chunked) {
    if (chunked) {
      const serialized = stableJSON(state), bytes = Buffer.byteLength(serialized);
      if (bytes > 1_000_000) return { chunked: true, parts: Math.ceil(bytes / 1_000_000), totalBytes: bytes, revision: stateDigest(state) };
    }
    return state;
  }
  app.get('/api/studio/bootstrap', async (req, res) => {
    const authenticated = await sessionValid(req, res);
    const session = cloud ? cloud.sessionInfo(authenticated, req) : { authenticated, needsSetup: !store.getConfig('password') };
    res.json({ session, state: authenticated ? stateResponse(await adminState(req, true), req.query.format === 'chunks') : null });
  });
  app.get('/api/admin/state', requireAuth, async (req, res) => {
    res.json(stateResponse(await adminState(req), req.query.format === 'chunks'));
  });
  app.get('/api/admin/state-chunks/:index',requireAuth,async(req,res)=>{
    const state=await adminState(req);if(req.query.revision!==stateDigest(state))fail('加载期间知识库发生变化，请刷新重试。',409);
    const bytes=Buffer.from(stableJSON(state)),index=Number(req.params.index);if(!Number.isInteger(index)||index<0||index>=Math.ceil(bytes.length/1_000_000))fail('数据分块不存在。',404);
    res.json({base64:bytes.subarray(index*1_000_000,(index+1)*1_000_000).toString('base64')});
  });
  for (const [path, collection] of [['domains', 'domains'], ['entries', 'entries'], ['relations', 'relations'], ['roadmaps', 'roadmaps'], ['content-types', 'contentTypes'], ['relation-types', 'relationTypes']]) {
    app.post(`/api/${path}`, requireAuth, async (req, res) => res.status(201).json(await store.create(collection, req.body, req.universeAccessToken)));
    app.put(`/api/${path}/:id`, requireAuth, async (req, res) => res.json(await store.update(collection, req.params.id, req.body, req.universeAccessToken)));
    app.delete(`/api/${path}/:id`, requireAuth, async (req, res) => { await store.remove(collection, req.params.id, req.universeAccessToken); res.status(204).end(); });
  }
  app.put('/api/settings', requireAuth, async (req, res) => res.json(await store.updateSettings(req.body, req.universeAccessToken)));
  mountImportRoutes(app, { store, requireAuth, sessionValid, mediaDirectory });
  mountWorkspaceRoutes(app, { store, requireAuth, cloud, mediaDirectory });
  mountExtensionRoutes(app, { store, requireAuth, sessionValid, cloud, mediaDirectory });
  mountRestoreRoutes(app, {store,requireAuth,mediaDirectory});
  mountNextRoutes(app,{store,requireAuth,mediaDirectory});
  mountExtractionRoutes(app,{store,requireAuth});
  const operations=mountOperationsRoutes(app,{store,requireAuth,mediaDirectory});
  app.get('/api/export', requireAuth, async (req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="knowledge-universe.json"');
    res.json({ schemaVersion: 1, exportedAt: new Date().toISOString(), ...await store.getState(true, req.universeAccessToken) });
  });
  function siteUrl(req) {
    const candidate = process.env.PUBLIC_SITE_URL || `${req.protocol}://${req.headers.host}`;
    try { const parsed = new URL(candidate); if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(); return parsed.origin; }
    catch { return 'http://localhost:3001'; }
  }
  app.get('/sitemap.xml', async (req, res) => {
    const base = siteUrl(req); const state = await store.getState(false);
    const paths = ['/', '/explore', '/knowledge', '/atlas', '/garden', '/blog', '/projects', '/resources', '/roadmaps', '/about', ...state.domains.map(item => `/domains/${encodeURIComponent(item.slug)}`), ...state.entries.map(item => `/notes/${encodeURIComponent(item.slug)}`)];
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(path => `<url><loc>${xml(base + path)}</loc></url>`).join('')}</urlset>`);
  });
  app.get('/feed.xml', async (req, res) => {
    const base = siteUrl(req); const state = await store.getState(false);
    res.type('application/rss+xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${xml(state.settings.title)}</title><link>${xml(base)}</link><description>${xml(state.settings.subtitle)}</description><language>zh-CN</language>${state.entries.filter(item => item.type === 'article').sort((a,b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50).map(item => `<item><title>${xml(item.title)}</title><link>${xml(`${base}/notes/${encodeURIComponent(item.slug)}`)}</link><guid isPermaLink="true">${xml(`${base}/notes/${encodeURIComponent(item.slug)}`)}</guid><description>${xml(item.summary)}</description><pubDate>${new Date(item.createdAt).toUTCString()}</pubDate></item>`).join('')}</channel></rss>`);
  });
  app.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nAllow: /\nDisallow: /studio\nDisallow: /api/\nSitemap: ${siteUrl(req)}/sitemap.xml\n`));
  app.use('/api', (req, res) => res.status(404).json({ error: 'API 路径不存在。' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error instanceof ValidationError ? error.status : error.type === 'entity.too.large' ? 413 : error instanceof SyntaxError ? 400 : 500;
    operations.recordIncident(req.route?.path,status);
    if (status === 500) console.error('[API]', error.message);
    res.status(status).json({ error: status === 500 ? '服务暂时不可用，请重试。' : status === 413 ? '请求内容过大。' : error instanceof SyntaxError ? 'JSON 格式无效。' : error.message });
  });
  return { app, store };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { app, store } = createApp();
  const port = Number(process.env.PORT || 3001); const host = process.env.HOST || '127.0.0.1';
  const server = app.listen(port, host, () => console.log(`Knowledge Universe API: http://${host}:${port}`));
  const shutdown = () => server.close(() => { store.close(); process.exit(0); });
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
}
