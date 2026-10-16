import { fail } from './store.mjs';
import { publicEntry, presentationFor } from './workspace.mjs';
import { createMediaService } from './media.mjs';
import { entryAliases } from './knowledge-next.mjs';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const number = (value, fallback, min, max) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Math.floor(Number(value)))) : fallback;
function curation(input, state) {
  if (!object(input) || !Array.isArray(input.collections) || !object(input.domains)) fail('专题编排格式无效。');
  if (input.collections.length > 100 || Object.keys(input.domains).length > 1000) fail('编排内容过多。');
  const ids = value => { if (!Array.isArray(value) || value.length > 500 || value.some(id => typeof id !== 'string' || id.length > 120)) fail('编排引用无效。'); return [...new Set(value)]; };
  const text = (value, max = 2000) => { if (typeof value !== 'string' || value.length > max) fail('编排文本无效或过长。'); return value; };
  const collections = input.collections.map(item => ({ id: text(item.id, 120), title: text(item.title, 250), description: text(item.description || ''), visibility: item.visibility === 'public' ? 'public' : 'private', entryIds: ids(item.entryIds || []) }));
  if (new Set(collections.map(item => item.id)).size !== collections.length || collections.some(item => !/^[\p{L}\p{N}_-]+$/u.test(item.id))) fail('专题标识无效或重复。');
  const domainIds = new Set(state.domains.map(item => item.id));
  const domains = Object.fromEntries(Object.entries(input.domains).map(([id, item]) => { if (!domainIds.has(id) || !object(item)) fail('编排领域不存在。'); return [id, { intro: text(item.intro || '', 5000), startEntryIds: ids(item.startEntryIds || []), featuredEntryIds: ids(item.featuredEntryIds || []), roadmapIds: ids(item.roadmapIds || []) }]; }));
  return { collections, domains };
}
export function mountWorkspaceRoutes(app, { store, requireAuth, cloud, mediaDirectory }) {
  const run = (req, callback, write = true) => store.withSnapshot ? store.withSnapshot(req.universeAccessToken, callback, { write }) : write ? store.transaction(() => callback(store)) : callback(store);
  const editorResponse = (req, editor) => req.query.history === 'omit' ? { ...editor, history: [] } : editor;
  app.get('/api/workspace/:key', requireAuth, async (req, res) => res.json({ value: await store.getWorkspace(req.params.key, req.universeAccessToken) }));
  app.put('/api/workspace/:key', requireAuth, async (req, res) => res.json({ value: await store.setWorkspace(req.params.key, req.body.value, req.universeAccessToken) }));
  app.get('/api/workbench/entries/:id', requireAuth, async (req, res) => res.json(editorResponse(req, await store.getEditor(req.params.id, req.universeAccessToken))));
  app.put('/api/workbench/entries/:id', requireAuth, async (req, res) => {
    if (!Number.isInteger(req.body.baseVersion)) fail('保存草稿时必须提供版本号。');
    res.json(editorResponse(req, await store.saveDraft(req.params.id, req.body.entry, { baseVersion: req.body.baseVersion }, req.universeAccessToken)));
  });
  app.post('/api/workbench/entries/:id/publish', requireAuth, async (req, res) => res.json(await store.publishDraft(req.params.id, { baseVersion: req.body.baseVersion }, req.universeAccessToken)));
  app.post('/api/workbench/entries/:id/restore', requireAuth, async (req, res) => res.json(await store.restoreVersion(req.params.id, req.body.versionId, req.universeAccessToken)));
  app.get('/api/workbench/trash', requireAuth, async (req, res) => res.json({ items: (await store.listWorkspace('trash:', req.universeAccessToken)).map(row => row.value) }));
  app.post('/api/workbench/trash/:id/restore', requireAuth, async (req, res) => res.json(await store.restoreTrash(req.params.id, req.universeAccessToken)));
  app.get('/api/workbench/preferences', requireAuth, async (req, res) => res.json(await store.getWorkspace('preferences', req.universeAccessToken) || {}));
  app.put('/api/workbench/preferences', requireAuth, async (req, res) => { if (!object(req.body) || JSON.stringify(req.body).length > 250000) fail('偏好配置无效或过大。'); res.json(await store.setWorkspace('preferences', req.body, req.universeAccessToken)); });
  app.get('/api/workbench/curation', requireAuth, async (req, res) => res.json(await store.getWorkspace('curation', req.universeAccessToken) || { collections: [], domains: {} }));
  app.put('/api/workbench/curation', requireAuth, async (req, res) => res.json(await run(req, memory => memory.setWorkspace('curation', curation(req.body, memory.getState(true))))));
  app.get('/api/workbench/learning', requireAuth, async (req, res) => res.json(Object.fromEntries((await store.listWorkspace('learning:', req.universeAccessToken)).map(row => [row.id.slice(9), row.value]))));
  app.get('/api/workbench/learning/:id', requireAuth, async (req, res) => res.json(await store.getWorkspace(`learning:${req.params.id}`, req.universeAccessToken) || { status: 'not_started', mastery: 0 }));
  app.put('/api/workbench/learning/:id', requireAuth, async (req, res) => {
    const { status, mastery } = req.body;
    if (!['not_started', 'learning', 'reviewing', 'completed', 'mastered'].includes(status) || !Number.isFinite(mastery) || mastery < 0 || mastery > 100) fail('学习状态或掌握程度无效。');
    const value = { status, mastery };
    for (const key of ['resource', 'exercises', 'questions', 'reviewAt']) { if (typeof (req.body[key] || '') !== 'string' || (req.body[key]?.length || 0) > 10000) fail('学习记录过长。'); value[key] = req.body[key] || ''; }
    if (value.reviewAt && !Number.isFinite(Date.parse(value.reviewAt))) fail('复习日期无效。');
    res.json(await run(req, memory => {
      for (const route of memory.all('roadmaps')) if (route.steps.some(step => step.id === req.params.id)) memory.update('roadmaps', route.id, { steps: route.steps.map(step => step.id === req.params.id ? { ...step, completed: ['completed', 'mastered'].includes(status) } : step) });
      return memory.setWorkspace(`learning:${req.params.id}`, { ...value, updatedAt: new Date().toISOString() });
    }));
  });
  function selected(input) { if (!Array.isArray(input) || !input.length || input.length > 200 || input.some(id => typeof id !== 'string')) fail('请选中 1–200 篇笔记。'); return [...new Set(input)]; }
  app.post('/api/workbench/bulk', requireAuth, async (req, res) => res.json(await run(req, memory => {
    const ids = selected(req.body.ids), action = req.body.action;
    if (!['move', 'tags', 'publish', 'trash', 'private'].includes(action)) fail('批量操作无效。');
    for (const id of ids) {
      const editor = memory.getEditor(id);
      if (action === 'trash') memory.trashEntry(id);
      else if (action === 'publish') memory.publishDraft(id);
      else if (action === 'private') { memory.update('entries', id, { visibility: 'private' }); if (memory.getWorkspace(`draft:${id}`)) memory.saveDraft(id, { visibility: 'private' }); }
      else memory.saveDraft(id, action === 'move' ? { domainId: req.body.domainId } : { tags: [...new Set([...editor.entry.tags, ...selected(req.body.tags)])] });
    }
    return { updated: ids.length };
  })));
  app.get('/api/workbench/publish', requireAuth, async (req, res) => {
    const media = await createMediaService({ store, mediaDirectory }).list(req.universeAccessToken);
    const mediaIds = new Set(media.map(item => item.id));
    res.json(await run(req, memory => {
      const state = memory.getState(true), byName = new Map(state.entries.flatMap(entry => [[entry.slug.toLowerCase(), entry], [entry.title.toLowerCase(), entry]]));
      const publicDomains = new Set(memory.getState(false).domains.map(item => item.id));
      return { items: state.entries.filter(entry => entry.status !== 'published' || memory.getWorkspace(`draft:${entry.id}`)).map(entry => {
        const editor = memory.getEditor(entry.id); const warnings = [];
        if (!publicDomains.has(editor.entry.domainId)) warnings.push('所属领域或父级领域尚未公开。');
        if (editor.entry.visibility === 'private') warnings.push('当前是私有草稿，发布前请选择公开或不公开列出。');
        for (const match of editor.entry.body.matchAll(/(?<!!)\[\[([^\]|#]+)(?:[^\]]*)\]\]/g)) { const target = byName.get(match[1].trim().toLowerCase()); if (!target) warnings.push(`失效双链：${match[1]}`); else if (target.status !== 'published' || target.visibility !== 'public' || !publicDomains.has(target.domainId)) warnings.push(`链接目标尚未公开：${match[1]}`); }
        const assets = [...new Set([...editor.entry.body.matchAll(/\/api\/media\/([0-9a-f-]{36})/gi)].map(match => `/api/media/${match[1]}`))];
        for (const asset of assets) if (!mediaIds.has(asset.split('/').at(-1))) warnings.push(`附件不存在：${asset}`);
        return { id: entry.id, ...editor, history: [], warnings: [...new Set(warnings)], assets };
      }) };
    }, false));
  });
  app.post('/api/workbench/publish', requireAuth, async (req, res) => res.json(await run(req, memory => { const ids = selected(req.body.ids); for (const id of ids) memory.publishDraft(id,{baseVersion:req.body.versions?.[id]}); return { published: ids.length }; })));

  app.get('/api/public/catalog', async (_req, res) => res.json(await publicCatalog(store)));
  app.get('/api/public/entries/:slug', async (req, res) => { const entry = await store.getPublicEntry(req.params.slug.normalize('NFC')); if (!entry) fail('条目不存在或尚未公开。', 404); res.json(entry); });
  app.get('/api/public/search', async (req, res) => {
    const page = number(req.query.page, 1, 1, 100000), limit = number(req.query.limit, 20, 1, 100);
    const filters = { q: String(req.query.q || '').slice(0, 200), domain: String(req.query.domain || ''), type: String(req.query.type || ''), tag: String(req.query.tag || ''), level: String(req.query.level || ''), page, limit };
    if (store.searchPublic) return res.json(await store.searchPublic(filters));
    const state = await store.getState(false), needle = filters.q.toLowerCase();
    const matches = state.entries.filter(item => (!filters.domain || item.domainId === filters.domain) && (!filters.type || item.type === filters.type) && (!filters.tag || item.tags.includes(filters.tag)) && (!filters.level || item.level === filters.level) && (!needle || `${item.title} ${item.summary} ${item.body} ${item.tags.join(' ')} ${entryAliases(item).join(' ')} ${Object.entries(state.aliases?.entries||{}).filter(([,slug])=>slug===item.slug).map(([alias])=>alias).join(' ')}`.toLowerCase().includes(needle)));
    res.json({ items: matches.slice((page - 1) * limit, page * limit).map(item => {const text=`${item.title}\n${item.summary}\n${item.body}`,start=Math.max(0,text.toLowerCase().indexOf(needle)-70);return{...publicEntry(item,true),snippet:text.slice(start,start+280)};}), total: matches.length, page, limit });
  });
  app.get('/api/public/graph', async (req, res) => {
    const state = await publicCatalog(store), limit = number(req.query.limit, 120, 1, 500), depth = number(req.query.depth, 1, 0, 3);
    let entries = state.entries;
    const domainId = typeof req.query.node === 'string' && req.query.node.startsWith('d:') ? req.query.node.slice(2) : req.query.domain;
    if (domainId) {
      const domains = new Set([domainId]); let previous;
      do { previous = domains.size; for (const domain of state.domains) if (domains.has(domain.parentId)) domains.add(domain.id); } while (previous !== domains.size);
      entries = entries.filter(entry => domains.has(entry.domainId));
    }
    if (req.query.node && !String(req.query.node).startsWith('d:')) {
      const visible = new Set([req.query.node]);
      for (let i = 0; i < depth; i++) for (const relation of state.relations.filter(item => visible.has(item.sourceId) || visible.has(item.targetId))) { visible.add(relation.sourceId); visible.add(relation.targetId); }
      entries = entries.filter(entry => visible.has(entry.id));
    }
    if (req.query.collection) { const collection = state.presentation?.collections?.find(item => item.id === req.query.collection); const selected = new Set(collection?.entryIds || []); entries = entries.filter(entry => selected.has(entry.id)); }
    const total = entries.length; entries = entries.slice(0, limit); const ids = new Set(entries.map(entry => entry.id));
    res.json({ domains: state.domains, entries, relations: state.relations.filter(item => ids.has(item.sourceId) && ids.has(item.targetId)), total });
  });
}

export async function publicCatalog(store) {
  if (store.getCatalog) return store.getCatalog();
  const state = await store.getState(false);
  const published = new Map(state.entries.flatMap(entry => [entry.id,entry.slug,entry.title,...entryAliases(entry)].map(name=>[name.toLowerCase(),entry.slug])));
  for(const [old,slug] of Object.entries(state.aliases?.entries||{}))if(!published.has(old.toLowerCase()))published.set(old.toLowerCase(),slug);
  const citations=new Set(state.entries.map(entry=>String(entry.metadata?.citationKey||'')).filter(Boolean));
  return { ...state, entries: state.entries.map(entry => ({ ...publicEntry(entry, true), wikiTargets: [...new Set([...entry.body.matchAll(/(?<!!)\[\[([^\]|#]+)(?:[^\]]*)\]\]/g)].map(match => published.get(match[1].trim().toLowerCase())).filter(Boolean).concat([...entry.body.matchAll(/\[@([^\],;\s]+)/g)].map(match=>match[1]).filter(key=>citations.has(key)).map(key=>`@${key}`)))] })) };
}
