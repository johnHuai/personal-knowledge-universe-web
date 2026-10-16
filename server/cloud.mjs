import { createStore, fail, ValidationError } from './store.mjs';
import { isDeepStrictEqual } from 'node:util';
import { publicEntry } from './workspace.mjs';

const COLLECTIONS = ['contentTypes', 'relationTypes', 'domains', 'entries', 'roadmaps', 'relations'];
const ACCESS_COOKIE = 'universe_cloud_access';
const REFRESH_COOKIE = 'universe_cloud_refresh';
const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;
function tokenClaims(token) { try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); } catch { return {}; } }
const readCookie = (req, name) => {
  const raw = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
  if (!raw || raw.length > 12000) return null;
  try { return decodeURIComponent(raw); } catch { return null; }
};

/** Only the configured publishable key and the current user's JWT leave this process. */
export function createCloudRuntime({
  url = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_PUBLISHABLE_KEY,
  ownerEmail = process.env.SUPABASE_OWNER_EMAIL || '',
  fetchImpl = fetch,
} = {}) {
  let origin;
  try { const parsed = new URL(url); if (parsed.protocol !== 'https:' || parsed.pathname !== '/' || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error(); origin = parsed.origin; }
  catch { throw new Error('Supabase 模式需要有效的 HTTPS SUPABASE_URL。'); }
  if (!key || typeof key !== 'string' || key.length > 8192) throw new Error('Supabase 模式需要 SUPABASE_PUBLISHABLE_KEY。');
  ownerEmail = ownerEmail.trim().toLowerCase();

  async function request(path, { token, method = 'GET', body, headers = {}, raw = false, allowEmpty = false } = {}) {
    let response;
    try {
      response = await fetchImpl(`${origin}${path}`, {
        method, signal: AbortSignal.timeout(15000),
        headers: { apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
    } catch { fail('暂时无法连接云端，请稍后重试。', 503); }
    const text = await response.text();
    let data, invalidJson = false; try { data = text ? JSON.parse(text) : null; } catch { data = null; invalidJson = true; }
    if (!response.ok) {
      const code = data?.code || data?.error_code;
      if (response.status === 429) fail('云端请求过于频繁，请稍后重试。', 429);
      if (code === '40001' || code === 'PT409' || code === 'revision_conflict') fail('内容已在另一窗口更新，请刷新后再保存。', 409);
      if (code === '23505' || code === '23503') fail('该标识已存在，或仍有其他内容引用它。', 409);
      if (code === '23514' || code === '22023') fail('提交的内容不符合数据库规则。');
      if (response.status === 401 || code === 'PGRST301' || code === 'bad_jwt') fail('登录已失效，请重新登录。', 401);
      if (response.status === 403 || code === '42501') fail('此账号没有网站管理权限。', 403);
      if (path.startsWith('/auth/')) {
        if (code === 'email_not_confirmed') fail('请先通过邮箱中的链接确认邮箱，再登录。', 401);
        if (code === 'invalid_credentials') fail('邮箱或密码不正确。', 401);
        if (code === 'user_already_exists') fail('此邮箱已注册，请使用登录。', 409);
        if (response.status < 500) fail('认证失败，请检查邮箱、密码与邮箱确认状态。', 400);
      }
      fail('云端操作失败，请稍后重试。', 502);
    }
    if (!allowEmpty && invalidJson) fail('云端返回了无效的数据。', 502);
    return data;
  }
  const rpc = (name, body, token) => request(`/rest/v1/rpc/${name}`, { method: 'POST', body, token });
  function cookieOptions(req, maxAge) { return { httpOnly: true, sameSite: 'strict', secure: req.secure || process.env.COOKIE_SECURE === 'true', path: '/', ...(maxAge === undefined ? {} : { maxAge }) }; }
  function clearSession(req, res) { for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) res.clearCookie(name, cookieOptions(req)); }
  function setSession(req, res, session) {
    if (typeof session?.access_token !== 'string' || typeof session?.refresh_token !== 'string') fail('云端登录信息无效。', 502);
    res.cookie(ACCESS_COOKIE, session.access_token, cookieOptions(req, SESSION_AGE));
    res.cookie(REFRESH_COOKIE, session.refresh_token, cookieOptions(req, SESSION_AGE));
  }
  async function validateOwner(token, allowMfa = false) {
    // Both checks use the same JWT and are independent. Keep checking revocation
    // on every request, but do not spend two serial cloud round trips on it.
    const [userResult, ownerResult] = await Promise.allSettled([
      request('/auth/v1/user', { token }), rpc('is_site_owner', {}, token),
    ]);
    // An expired Auth token must retain its 401 so authenticate can refresh it.
    if (userResult.status === 'rejected') throw userResult.reason;
    const user = userResult.value;
    if (!user?.id || !user.email_confirmed_at) fail('请先确认管理员邮箱。', 403);
    const pending = user.factors?.some(factor => factor.status === 'verified') && tokenClaims(token).aal !== 'aal2';
    if (!pending && ownerResult.status === 'rejected') throw ownerResult.reason;
    const owner = pending ? await rpc('is_site_owner_identity', {}, token) : ownerResult.value;
    if (owner !== true) fail('此账号没有网站管理权限，或此设备会话已被撤销。', 403);
    if (pending && !allowMfa) { const error = new ValidationError('请完成双因素认证后再进入工作室。', 403); error.mfaRequired = true; throw error; }
    return user;
  }
  const refreshed = new Map();
  async function refreshSession(refreshToken) {
    const now = Date.now();
    for (const [token, cached] of refreshed) if (cached.expires < now) refreshed.delete(token);
    // Browsers often request the session and admin state together. Sharing one
    // refresh avoids racing Supabase's rotating refresh tokens across requests.
    let cached = refreshed.get(refreshToken);
    if (!cached) {
      cached = { expires: now + 10000, promise: request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } }) };
      refreshed.set(refreshToken, cached);
      cached.promise.catch(() => { if (refreshed.get(refreshToken) === cached) refreshed.delete(refreshToken); });
    }
    return cached.promise;
  }
  const requestSessions = new WeakMap();
  async function authenticate(req, res) {
    if (requestSessions.has(req)) return requestSessions.get(req);
    const operation = (async () => {
      if (/^\/api\/obsidian\//.test(req.path || '') && typeof req.headers.authorization === 'string') {
        const bearer = /^Bearer ([^\s]+)$/i.exec(req.headers.authorization)?.[1];
        if (!bearer || bearer.length > 12000) return false;
        try { await validateOwner(bearer); req.universeAccessToken = bearer; return true; }
        catch (error) { if (error instanceof ValidationError && [400, 401, 403].includes(error.status)) return false; throw error; }
      }
      let token = readCookie(req, ACCESS_COOKIE);
      const refreshToken = readCookie(req, REFRESH_COOKIE);
      if (!token && !refreshToken) return false;
      try {
        if (token) {
          try { await validateOwner(token); req.universeAccessToken = token; return true; }
          catch (error) { if (!(error instanceof ValidationError) || error.status !== 401 || !refreshToken) throw error; }
        }
        const session = await refreshSession(refreshToken);
        token = session.access_token;
        setSession(req, res, session);
        await validateOwner(session.access_token);
        req.universeAccessToken = session.access_token; return true;
      } catch (error) {
        if (error.mfaRequired) { req.universeMfaRequired = true; req.universeAccessToken = token; return false; }
        if (error instanceof ValidationError && [400, 401, 403].includes(error.status)) { clearSession(req, res); return false; }
        throw error;
      }
    })();
    requestSessions.set(req, operation); return operation;
  }
  // This is a provisioned, single-owner workspace. Accounts are managed through
  // Supabase; the public website must never offer an administrator signup flow.
  const sessionInfo = (authenticated, req) => ({ mode: 'supabase', authenticated, needsSetup: false, canSignup: false, ...(req?.universeMfaRequired ? { mfaRequired: true } : {}) });
  const credentials = body => {
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('请填写有效的邮箱。');
    if (typeof body?.password !== 'string' || !body.password || body.password.length > 256) fail('请填写有效的密码。');
    return { email, password: body.password };
  };
  async function login(req, res) {
    const session = await request('/auth/v1/token?grant_type=password', { method: 'POST', body: credentials(req.body) });
    const user = await validateOwner(session?.access_token, true);
    req.universeMfaRequired = !!user.factors?.some(factor => factor.status === 'verified') && tokenClaims(session.access_token).aal !== 'aal2';
    setSession(req, res, session); res.json(sessionInfo(!req.universeMfaRequired, req));
  }
  async function signup() {
    // Keep an explicit denial for old browser bundles and direct API requests.
    fail('本站不开放管理员注册。请使用已有管理员账号登录，或通过“忘记密码？”找回。', 403);
  }
  async function logout(req, res) {
    const token = readCookie(req, ACCESS_COOKIE); clearSession(req, res);
    if (token) {
      try { await request('/auth/v1/logout?scope=local', { method: 'POST', token, allowEmpty: true }); }
      catch { /* Clearing local cookies must still succeed after expiry/outage. */ }
    }
    res.json(sessionInfo(false));
  }
  async function forgotPassword(req, res) {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254) fail('请填写管理员邮箱。');
    // A uniform response avoids exposing which account is the owner.
    if (email === ownerEmail) {
      const site = process.env.PUBLIC_SITE_URL;
      let path = '/auth/v1/recover';
      if (site) { const redirect = new URL('/studio', site); if (['http:', 'https:'].includes(redirect.protocol)) path += `?redirect_to=${encodeURIComponent(redirect.href)}`; }
      await request(path, { method: 'POST', body: { email } });
    }
    res.json({ sent: true, message: '如果邮箱对应管理员账号，将收到密码重置邮件。' });
  }
  async function resetPassword(req, res) {
    let token = req.body?.accessToken; const password = req.body?.password;
    if (typeof token !== 'string' || token.length > 12000 || !token || typeof password !== 'string' || password.length < 12 || password.length > 256) fail('请从密码重置邮件打开页面，并设置 12–256 位新密码。');
    const user = await validateOwner(token, true);
    const factor = user.factors?.find(factor=>factor.status==='verified' && factor.factor_type==='totp');
    if (factor && tokenClaims(token).aal !== 'aal2') {
      if (!/^\d{6}$/.test(req.body?.code || '')) fail('此账号已启用双因素认证，请填写认证器中的六位验证码。');
      const challenge = await request(`/auth/v1/factors/${factor.id}/challenge`, {token,method:'POST',body:{}});
      const verified = await request(`/auth/v1/factors/${factor.id}/verify`, {token,method:'POST',body:{challenge_id:challenge.id,code:req.body.code}});
      token=verified.access_token;
    }
    await validateOwner(token);
    await request('/auth/v1/user', { method: 'PUT', token, body: { password } });
    await request('/auth/v1/logout?scope=global', { method: 'POST', token, allowEmpty: true });
    clearSession(req, res); res.json({ reset: true });
  }
  async function snapshot(token) {
    const result = await rpc('universe_state', {}, token);
    if (!result?.state || !COLLECTIONS.every(name => Array.isArray(result.state[name])) || !result.state.settings || result.revision === undefined) fail('云端知识数据格式无效，请检查数据库迁移。', 502);
    return result;
  }
  async function withSnapshot(token, callback, { write = true } = {}) {
    if (write && !token) fail('请先登录 Knowledge Studio。', 401);
    const { state: initialState, revision } = await snapshot(token);
    const memory = createStore(':memory:', { initialState });
    try {
      const result = await callback(memory);
      if (write) {
        const changes = diffStates(initialState, memory.getState(true));
        if (changes.length) await rpc('mutate_universe', { changes, expected_revision: revision }, token);
      }
      return result;
    } finally { memory.close(); }
  }
  const store = {
    mode: 'supabase', close() { refreshed.clear(); }, withSnapshot,
    // Storage integration uses the same scoped client; callers supply the
    // authenticated request JWT, never a service-role credential.
    cloudRequest: request,
    async getState(admin = false, token) { if (admin && !token) fail('请先登录 Knowledge Studio。', 401); const state = (await snapshot(admin ? token : undefined)).state; if (!admin) { delete state.workspace; state.entries = state.entries.map(entry => publicEntry(entry)); return state; } const memory=createStore(':memory:',{initialState:state});try{return memory.getState(true);}finally{memory.close();} },
    async getPublicEntry(slug) { const value = await rpc('read_node_by_slug', { requested_slug: slug }); return value ? publicEntry(nodeFromDatabase(value)) : null; },
    getCatalog() { return rpc('universe_catalog', {}); },
    searchPublic(filters) { return rpc('search_universe', { filters }); },
    create(collection, input, token) { return withSnapshot(token, memory => memory.create(collection, input)); },
    update(collection, id, input, token) { return withSnapshot(token, memory => memory.update(collection, id, input)); },
    remove(collection, id, token) { return withSnapshot(token, memory => memory.remove(collection, id)); },
    updateSettings(input, token) { return withSnapshot(token, memory => memory.updateSettings(input)); },
    async getWorkspace(key, token) {
      if (!token) fail('请先登录 Knowledge Studio。', 401);
      if (typeof key !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}:_.-]{0,239}$/u.test(key)) fail('工作区标识无效。');
      // Preferences and single workspace settings do not need all notes and
      // their complete revision history. This table keeps the same owner RLS.
      const rows = await request(`/rest/v1/knowledge_workspace?select=value&id=eq.${encodeURIComponent(key)}&limit=1`, { token });
      if (!Array.isArray(rows)) fail('云端工作区数据格式无效。', 502);
      return rows[0]?.value ?? null;
    },
    setWorkspace(key, value, token) { return withSnapshot(token, memory => memory.setWorkspace(key, value)); },
    listWorkspace(prefix, token) { return withSnapshot(token, memory => memory.listWorkspace(prefix), { write: false }); },
    getEditor(id, token) { return withSnapshot(token, memory => memory.getEditor(id), { write: false }); },
    saveDraft(id, input, options, token) { return withSnapshot(token, memory => memory.saveDraft(id, input, options)); },
    publishDraft(id, options, token) { return withSnapshot(token, memory => memory.publishDraft(id, options)); },
    restoreVersion(id, versionId, token) { return withSnapshot(token, memory => memory.restoreVersion(id, versionId)); },
    trashEntry(id, token) { return withSnapshot(token, memory => memory.trashEntry(id)); },
    restoreTrash(id, token) { return withSnapshot(token, memory => memory.restoreTrash(id)); },
  };
  async function securityContext(req, res) {
    await authenticate(req, res);
    const token = req.universeAccessToken || readCookie(req, ACCESS_COOKIE);
    if (!token) fail('请先登录管理员账号。', 401);
    const user = await validateOwner(token, true);
    return { token, user, aal: tokenClaims(token).aal || 'aal1', claims: tokenClaims(token) };
  }
  async function security(req, res, action = 'info') {
    const { token, user, aal } = await securityContext(req, res);
    const factors = (user.factors || []).map(({id, factor_type, status, friendly_name}) => ({id, factor_type, status, friendly_name}));
    const pending = factors.some(factor => factor.status === 'verified') && aal !== 'aal2';
    if (!['info', 'challenge', 'verify'].includes(action) && pending) fail('请先完成双因素认证。', 403);
    const factorId = req.body?.factorId;
    if (['challenge', 'verify', 'unenroll'].includes(action) && (!/^[0-9a-f-]{36}$/i.test(factorId || '') || !factors.some(factor => factor.id === factorId))) fail('认证器不存在。', 404);
    if (action === 'info') return res.json({ mode: 'supabase', available: true, mfaRequired: pending, factors, aal, sessions: pending ? [] : await rpc('site_sessions', {}, token) });
    if (action === 'enroll') {
      if (factors.some(factor => factor.status === 'unverified')) fail('已有待验证的认证器，请完成验证或先移除。', 409);
      return res.json(await request('/auth/v1/factors', { token, method: 'POST', body: { factor_type: 'totp', friendly_name: String(req.body?.friendlyName || 'Knowledge Studio').slice(0, 60), issuer: 'Knowledge Universe' } }));
    }
    if (action === 'challenge') return res.json(await request(`/auth/v1/factors/${factorId}/challenge`, {token, method: 'POST', body: {}}));
    if (action === 'verify') {
      if (!/^[0-9]{6}$/.test(req.body?.code || '') || !/^[0-9a-f-]{36}$/i.test(req.body?.challengeId || '')) fail('请填写有效的六位验证码。');
      const session = await request(`/auth/v1/factors/${factorId}/verify`, {token, method: 'POST', body: {challenge_id: req.body.challengeId, code: req.body.code}});
      await validateOwner(session.access_token); setSession(req, res, session); return res.json(sessionInfo(true));
    }
    if (action === 'unenroll') { await request(`/auth/v1/factors/${factorId}`, {token, method: 'DELETE', allowEmpty: true}); return res.json({removed: true}); }
    if (action === 'revoke') {
      const id = req.body?.sessionId;
      if (req.body?.scope !== 'others' && !/^[0-9a-f-]{36}$/i.test(id || '')) fail('请选择要退出的设备。');
      const result = await rpc('revoke_site_session', {requested_id: req.body.scope === 'others' ? null : id}, token);
      if (result.current) clearSession(req, res);
      return res.json(result);
    }
    fail('未知账号操作。', 404);
  }
  return { store, authenticate, sessionInfo, login, signup, logout, forgotPassword, resetPassword, security };
}

export function nodeFromDatabase(row) {
  return { id: row.id, slug: row.slug, title: row.title, summary: row.summary, body: row.body, type: row.type, domainId: row.domain_id, maturity: row.maturity, status: row.status, visibility: row.visibility, featured: row.featured, url: row.url, metadata: row.metadata, level: row.level, createdAt: row.created_at, updatedAt: row.updated_at, tags: row.tags || [] };
}

export function diffStates(before, after) {
  const upserts = [], deletes = [];
  for (const collection of COLLECTIONS) {
    const previous = new Map(before[collection].map(item => [item.id, item]));
    const current = new Set(after[collection].map(item => item.id));
    let rows = after[collection];
    if (collection === 'domains') {
      const byId = new Map(rows.map(item => [item.id, item]));
      const depth = row => { let n = 0, cursor = row; const seen = new Set(); while (cursor?.parentId && !seen.has(cursor.id)) { seen.add(cursor.id); n++; cursor = byId.get(cursor.parentId); } return n; };
      rows = [...rows].sort((a, b) => depth(a) - depth(b));
    }
    for (const row of rows) if (!isDeepStrictEqual(previous.get(row.id), row)) upserts.push({ collection, id: row.id, value: row });
    for (const row of before[collection]) if (!current.has(row.id)) deletes.unshift({ collection, id: row.id, value: null });
  }
  if (!isDeepStrictEqual(before.settings, after.settings)) upserts.push({ collection: 'settings', id: 'site', value: after.settings });
  const previousWorkspace = new Map((before.workspace || []).map(row => [row.id, row]));
  const currentWorkspace = new Map((after.workspace || []).map(row => [row.id, row]));
  for (const [id, row] of currentWorkspace) if (!isDeepStrictEqual(previousWorkspace.get(id), row)) upserts.push({ collection: 'workspace', id, value: row });
  for (const id of previousWorkspace.keys()) if (!currentWorkspace.has(id)) deletes.push({ collection: 'workspace', id, value: null });
  return [...upserts, ...deletes];
}
