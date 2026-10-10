import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { seedData } from './seed.mjs';
import { createPersistence } from './persistence.mjs';
import { attachWorkspace } from './workspace.mjs';
import { fieldValue } from './knowledge-next.mjs';

export class ValidationError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export const fail = (message, status) => { throw new ValidationError(message, status); };
const own = (object, key) => Object.hasOwn(object, key);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function object(value) { if (!isObject(value)) fail('请提交有效的对象。'); return value; }
function str(value, field, { max = 250, empty = false, trim = true } = {}) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) fail(`${field}必须是${empty ? '' : '非空'}文本，最多 ${max} 个字符。`);
  return trim ? value.trim() : value;
}
function enumeration(value, choices, field) { if (!choices.includes(value)) fail(`${field}不在允许范围内。`); return value; }
function boolean(value, field) { if (typeof value !== 'boolean') fail(`${field}必须是布尔值。`); return value; }
function slug(value, field = 'Slug') { const result = str(value, field, { max: 120 }); if (!/^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(result) || result !== result.toLowerCase()) fail(`${field}只允许中文、小写字母、数字和连字符。`); return result.normalize('NFC'); }
function url(value) {
  const result = str(value, '链接', { max: 2048, empty: true });
  if (result) { try { if (!['http:', 'https:'].includes(new URL(result).protocol)) fail('链接仅支持 http 或 https。'); } catch { fail('请提供完整的 http 或 https 链接。'); } }
  return result;
}
const collections = ['domains', 'entries', 'relations', 'roadmaps', 'contentTypes', 'relationTypes'];
const allCollections = new Set(collections);
const initialSettings = { title: '知域', subtitle: '', author: '', bio: '', now: '' };

export function createStore(filename = resolve('data/universe.sqlite'), { initialState } = {}) {
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
  const persistence = createPersistence(db);
  const removeRow = { run: (collection, id) => persistence.remove(collection, id) };
  const getConfig = key => { const row = db.prepare('SELECT value FROM config WHERE key=?').get(key); return row ? JSON.parse(row.value) : null; };
  const setConfig = (key, value) => db.prepare('INSERT INTO config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value));
  const all = collection => { if (!allCollections.has(collection)) fail('未知集合。'); return persistence.all(collection); };
  const get = (collection, id) => { if (!allCollections.has(collection)) fail('未知集合。'); if (typeof id !== 'string') return null; return persistence.get(collection, id); };
  const put = (collection, data) => persistence.put(collection, data);
  let transactionDepth = 0;
  function transaction(fn) {
    const nested = transactionDepth > 0;
    const marker = `knowledge_tx_${transactionDepth++}`;
    db.exec(nested ? `SAVEPOINT ${marker}` : 'BEGIN IMMEDIATE');
    try {
      const result = fn();
      if (result && typeof result.then === 'function') throw new Error('SQLite transactions require a synchronous callback.');
      db.exec(nested ? `RELEASE ${marker}` : 'COMMIT');
      return result;
    } catch (error) {
      db.exec(nested ? `ROLLBACK TO ${marker}; RELEASE ${marker}` : 'ROLLBACK');
      throw error;
    } finally { transactionDepth--; }
  }
  if (!getConfig('initialized')) transaction(() => {
    const initial = initialState ?? seedData();
    for (const key of collections) for (const data of initial[key]) put(key, data);
    setConfig('settings', initial.settings); setConfig('initialized', true);
  });

  function publicDomainIds(domains = all('domains')) {
    const byId = new Map(domains.map(item => [item.id, item]));
    const visible = new Set();
    for (const domain of domains) {
      const visited = new Set(); let cursor = domain; let allowed = true;
      while (cursor) {
        if (cursor.visibility !== 'public' || visited.has(cursor.id)) { allowed = false; break; }
        visited.add(cursor.id);
        if (cursor.parentId && !byId.has(cursor.parentId)) { allowed = false; break; }
        cursor = byId.get(cursor.parentId);
      }
      if (allowed) visible.add(domain.id);
    }
    return visible;
  }
  function getState(admin = false) {
    const result = Object.fromEntries(collections.map(key => [key, all(key)]));
    result.settings = getConfig('settings') || initialSettings;
    result.domains.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    result.entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (admin) return result;
    const domainIds = publicDomainIds(result.domains);
    result.domains = result.domains.filter(item => domainIds.has(item.id));
    result.entries = result.entries.filter(item => domainIds.has(item.domainId) && item.status === 'published' && item.visibility === 'public');
    const entryIds = new Set(result.entries.map(item => item.id));
    result.relations = result.relations.filter(item => entryIds.has(item.sourceId) && entryIds.has(item.targetId));
    result.roadmaps = result.roadmaps.filter(item => domainIds.has(item.domainId) && item.visibility === 'public').map(item => ({ ...item, steps: item.steps.filter(step => !step.entryId || entryIds.has(step.entryId)) }));
    return result;
  }
  function getPublicEntry(entrySlug) {
    const item = all('entries').find(entry => entry.slug === entrySlug);
    if (!item || item.status !== 'published' || item.visibility === 'private' || !publicDomainIds().has(item.domainId)) return null;
    return item;
  }
  function workspace(key) { const row = db.prepare('SELECT value FROM workspace WHERE id=?').get(key); return row ? JSON.parse(row.value) : null; }
  function unique(collection, field, value, id) {
    if (all(collection).some(item => item.id !== id && item[field] === value)) fail(`${field} 已存在，请换一个。`, 409);
    if (field === 'slug' && ['entries','domains'].includes(collection)) for (const row of db.prepare('SELECT id,value FROM workspace WHERE id LIKE ?').all(`aliases:${collection}:%`)) if (row.id !== `aliases:${collection}:${id}` && JSON.parse(row.value).some(alias => alias.slug === value)) fail('这个地址已被历史链接保留，请选择其他地址。',409);
  }
  function validate(collection, input, id, existing) {
    object(input);
    const data = { ...existing, ...input, id };
    if (own(input, 'id') && input.id !== id) fail('不能更改条目标识。');
    if (collection === 'domains') {
      const templateIds = ['standard', 'research', 'project', 'mathematics', 'physics', 'computing', ...(workspace('site')?.templates || []).map(t=>t.id)];
      const value = { id, slug: slug(data.slug), name: str(data.name, '名称', { max: 100 }), englishName: str(data.englishName ?? '', '英文名称', { max: 100, empty: true }), description: str(data.description ?? '', '描述', { max: 2000, empty: true }), color: str(data.color ?? '#9b8afb', '颜色', { max: 7 }), icon: str(data.icon ?? 'Sparkles', '图标', { max: 40 }), parentId: data.parentId ?? null, sortOrder: data.sortOrder ?? 0, visibility: enumeration(data.visibility ?? 'public', ['public', 'private'], '可见性'), template: enumeration(data.template ?? 'standard', templateIds, '模板') };
      if (!/^#[0-9a-fA-F]{6}$/.test(value.color)) fail('颜色应为六位十六进制格式。');
      if (!Number.isInteger(value.sortOrder) || Math.abs(value.sortOrder) > 100000) fail('排序值应为合理范围内的整数。');
      if (value.parentId !== null && typeof value.parentId !== 'string') fail('父领域标识无效。');
      const seen = new Set([id]); let parentId = value.parentId;
      while (parentId) { if (seen.has(parentId)) fail('领域层级不能包含循环。'); seen.add(parentId); const parent = get('domains', parentId); if (!parent) fail('父领域不存在。'); parentId = parent.parentId; }
      unique(collection, 'slug', value.slug, id); return value;
    }
    if (collection === 'entries') {
      const type = get('contentTypes', data.type ?? 'note'); if (!type) fail('内容类型不存在。');
      if (typeof data.domainId !== 'string' || !get('domains', data.domainId)) fail('领域不存在。');
      const tags = data.tags ?? []; if (!Array.isArray(tags) || tags.length > 30) fail('标签应为最多 30 项的数组。');
      const metadata = data.metadata ?? {}; object(metadata); if (Object.keys(metadata).length > 50) fail('扩展字段过多。');
      const cleanMetadata = {};
      for (const [key, value] of Object.entries(metadata)) {
        if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,49}$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key)) fail('扩展字段名称无效。');
        if ((typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'number' && !Number.isFinite(value))) fail('扩展字段仅支持文本或有限数字。');
        if (typeof value === 'string' && value.length > 10000) fail('扩展字段内容过长。');
        const field = type.fields.find(field => field.key === key);
        if (field) fieldValue(field,value,get);
        if (field?.type === 'number' && typeof value !== 'number') fail(`${field.label}应为数字。`);
        if (field?.type === 'url') url(value);
        if (field?.type === 'text' && typeof value !== 'string') fail(`${field.label}应为文本。`);
        cleanMetadata[key] = value;
      }
      const now = new Date().toISOString();
      const value = { id, slug: slug(data.slug), title: str(data.title, '标题'), summary: str(data.summary ?? '', '摘要', { max: 2000, empty: true }), body: str(data.body ?? '', '正文', { max: 200000, empty: true, trim: false }), type: type.id, domainId: data.domainId, tags: [...new Set(tags.map(tag => str(tag, '标签', { max: 50 })))], maturity: enumeration(data.maturity ?? 'seed', ['seed', 'growing', 'evergreen'], '生长状态'), status: enumeration(data.status ?? 'draft', ['draft', 'published'], '发布状态'), visibility: enumeration(data.visibility ?? 'private', ['public', 'private', 'unlisted'], '可见性'), featured: boolean(data.featured ?? false, '精选'), createdAt: existing?.createdAt ?? now, updatedAt: now, url: url(data.url ?? ''), metadata: cleanMetadata, level: str(data.level ?? 'foundation', '难度', { max: 50 }) };
      unique(collection, 'slug', value.slug, id); return value;
    }
    if (collection === 'relations') {
      if (!get('relationTypes', data.type)) fail('关系类型不存在。');
      if (typeof data.sourceId !== 'string' || typeof data.targetId !== 'string' || !get('entries', data.sourceId) || !get('entries', data.targetId)) fail('关系两端必须是存在的知识条目。');
      if (data.sourceId === data.targetId) fail('不能建立指向自己的关系。');
      if (all('relations').some(item => item.id !== id && item.sourceId === data.sourceId && item.targetId === data.targetId && item.type === data.type)) fail('关系已经存在。', 409);
      return { id, sourceId: data.sourceId, targetId: data.targetId, type: data.type };
    }
    if (collection === 'roadmaps') {
      if (typeof data.domainId !== 'string' || !get('domains', data.domainId)) fail('路线所属领域不存在。');
      if (!Array.isArray(data.steps ?? []) || (data.steps ?? []).length > 200) fail('路线步骤应为最多 200 项的数组。');
      const stepIds = new Set();
      const steps = (data.steps ?? []).map(step => {
        object(step); const stepId = str(step.id ?? randomUUID(), '步骤标识', { max: 100 }); if (stepIds.has(stepId)) fail('步骤标识不能重复。'); stepIds.add(stepId);
        const entryId = step.entryId ?? null; if (entryId !== null && (typeof entryId !== 'string' || !get('entries', entryId))) fail('路线引用的条目不存在。');
        return { id: stepId, title: str(step.title, '步骤标题'), entryId, completed: boolean(step.completed ?? false, '完成状态') };
      });
      return { id, title: str(data.title, '路线标题'), description: str(data.description ?? '', '路线说明', { max: 2000, empty: true }), domainId: data.domainId, visibility: enumeration(data.visibility ?? 'private', ['public', 'private'], '可见性'), steps };
    }
    if (collection === 'contentTypes') {
      slug(id, '类型标识');
      if (!Array.isArray(data.fields ?? []) || (data.fields ?? []).length > 30) fail('自定义字段应为最多 30 项的数组。');
      const keys = new Set();
      const fields = (data.fields ?? []).map(field => { object(field); const key = str(field.key, '字段名称', { max: 50 }); if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key) || ['constructor', 'prototype', '__proto__'].includes(key) || keys.has(key)) fail('字段名称无效或重复。'); keys.add(key); const result = { key, label: str(field.label, '字段标签', { max: 100 }), type: enumeration(field.type, ['text', 'number', 'url','date','select','multiselect','node','markdown'], '字段类型') }; if(['select','multiselect'].includes(result.type)){if(!Array.isArray(field.options)||!field.options.length||field.options.length>100)fail('选择字段需要 1–100 个选项。');result.options=[...new Set(field.options.map(value=>str(value,'字段选项',{max:100})))];}return result; });
      const value = { id, label: str(data.label, '类型名称', { max: 100 }), description: str(data.description ?? '', '类型描述', { max: 1000, empty: true }), fields };
      for (const item of all('entries').filter(item => item.type === id)) for (const field of fields) { const value = item.metadata?.[field.key]; if (value === undefined) continue; fieldValue(field,value,get); if (field.type === 'number' && typeof value !== 'number') fail('已有条目字段与新类型不兼容。'); if (field.type === 'text' && typeof value !== 'string') fail('已有条目字段与新类型不兼容。'); if (field.type === 'url') url(value); }
      return value;
    }
    if (collection === 'relationTypes') return { id: slug(id, '关系类型标识'), label: str(data.label, '关系名称', { max: 100 }) };
    fail('未知集合。');
  }
  function create(collection, input) {
    object(input); const id = input.id === undefined ? randomUUID() : str(input.id, '标识', { max: 120 });
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(id)) fail('标识格式无效。');
    if (get(collection, id)) fail('标识已存在。', 409);
    const value = validate(collection, input, id); put(collection, value); return value;
  }
  function update(collection, id, input) { const existing = get(collection, id); if (!existing) fail('条目不存在。', 404); const value = validate(collection, input, id, existing); put(collection, value); return value; }
  function remove(collection, id) {
    if (!get(collection, id)) fail('条目不存在。', 404);
    if (collection === 'domains' && (all('domains').some(item => item.parentId === id) || all('entries').some(item => item.domainId === id) || all('roadmaps').some(item => item.domainId === id))) fail('请先迁移子领域、条目和学习路线，再删除领域。', 409);
    if (collection === 'contentTypes' && all('entries').some(item => item.type === id)) fail('该类型仍被条目使用。', 409);
    if (collection === 'relationTypes' && all('relations').some(item => item.type === id)) fail('该类型仍被关系使用。', 409);
    transaction(() => {
      removeRow.run(collection, id);
      if (collection === 'entries') {
        for (const item of all('relations')) if (item.sourceId === id || item.targetId === id) removeRow.run('relations', item.id);
        for (const item of all('roadmaps')) if (item.steps.some(step => step.entryId === id)) put('roadmaps', { ...item, steps: item.steps.map(step => step.entryId === id ? { ...step, entryId: null } : step) });
      }
    });
  }
  function updateSettings(input) {
    object(input); const merged = { ...(getConfig('settings') || initialSettings), ...input };
    const value = Object.fromEntries(Object.keys(initialSettings).map(key => [key, str(merged[key], key, { max: key === 'bio' ? 5000 : 500, empty: key !== 'title' })]));
    setConfig('settings', value); return value;
  }
  return attachWorkspace({ db, all, get, create, update, remove, validate, getState, getPublicEntry, updateSettings, getConfig, setConfig, transaction, close: () => db.close() }, initialState?.workspace || []);
}
