import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fail } from './store.mjs';
import { readSite, publicSite, publicAliases } from './knowledge-next.mjs';

const safeKey = key => { if (typeof key !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}:_.-]{0,239}$/u.test(key)) fail('工作区标识无效。'); return key; };
const timestamp = () => new Date().toISOString();
const list = value => Array.isArray(value) ? value : [];
export function publicEntry(entry, summaryOnly = false) {
  if (!entry) return null;
  const metadata = Object.fromEntries(Object.entries(entry.metadata || {}).filter(([key]) => !/^(import|internal|sync|draft|version)/i.test(key)));
  return { ...entry, metadata, ...(summaryOnly ? { body: '', summaryOnly: true } : {}) };
}
export function presentationFor(value, state) {
  const entryIds = new Set(state.entries.map(item => item.id));
  const domainIds = new Set(state.domains.map(item => item.id));
  const roadmapIds = new Set(state.roadmaps.map(item => item.id));
  const only = (ids, allowed) => list(ids).filter(id => allowed.has(id));
  return {
    collections: list(value?.collections).filter(item => item.visibility === 'public').map(item => ({ ...item, entryIds: only(item.entryIds, entryIds) })),
    domains: Object.fromEntries(Object.entries(value?.domains || {}).filter(([id]) => domainIds.has(id)).map(([id, item]) => [id, { intro: item.intro || '', startEntryIds: only(item.startEntryIds, entryIds), featuredEntryIds: only(item.featuredEntryIds, entryIds), roadmapIds: only(item.roadmapIds, roadmapIds) }])),
  };
}

/** Owner-only durable state: revisions, working copies, trash and personal preferences. */
export function attachWorkspace(store, initial = []) {
  const { db } = store;
  db.exec('CREATE TABLE IF NOT EXISTS workspace (id TEXT PRIMARY KEY,value TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,updatedAt TEXT NOT NULL)');
  const query = db.prepare('SELECT * FROM workspace WHERE id=?');
  const write = db.prepare('INSERT INTO workspace(id,value,version,updatedAt) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,version=excluded.version,updatedAt=excluded.updatedAt');
  for (const row of initial) write.run(row.id, JSON.stringify(row.value), row.version || 1, row.updatedAt || timestamp());
  function getWorkspace(key) { const row = query.get(safeKey(key)); return row ? JSON.parse(row.value) : null; }
  function setWorkspace(key, value) {
    safeKey(key);
    if (value === null) { db.prepare('DELETE FROM workspace WHERE id=?').run(key); return null; }
    const serialized = JSON.stringify(value);
    if (!serialized || Buffer.byteLength(serialized) > 16_000_000) fail('工作区内容过大。');
    write.run(key, serialized, (query.get(key)?.version || 0) + 1, timestamp()); return value;
  }
  function listWorkspace(prefix = '') {
    if (typeof prefix !== 'string' || prefix.length > 240) fail('工作区前缀无效。');
    return db.prepare('SELECT * FROM workspace ORDER BY id').all().filter(row => row.id.startsWith(prefix)).map(row => ({ ...row, value: JSON.parse(row.value) }));
  }
  const originalState = store.getState;
  const originalPublicEntry = store.getPublicEntry;
  const originalRemove = store.remove;
  const originalUpdate = store.update;
  function getState(admin = false) {
    const state = originalState(admin);
    if (admin) { state.workspace = listWorkspace(); state.site=readSite(store); return state; }
    state.entries = state.entries.map(entry => publicEntry(entry));
    state.presentation = presentationFor(getWorkspace('curation'), state); state.site=publicSite(readSite(store),state);state.aliases=publicAliases(store,state);return state;
  }
  function update(collection,id,input){return store.transaction(()=>{const old=store.get(collection,id);if(old&&['entries','domains'].includes(collection)){const publicState=store.getState(false);const wasPublic=publicState[collection].some(item=>item.id===id);const next=originalUpdate(collection,id,input);if(old.slug!==next.slug||((old.title||old.name)!==(next.title||next.name))){const key=`aliases:${collection}:${id}`,aliases=getWorkspace(key)||[];const previous={slug:old.slug,name:old.title||old.name,public:wasPublic,accessible:wasPublic||collection==='entries'&&old.status==='published'&&old.visibility==='unlisted'};if(!aliases.some(a=>a.slug===previous.slug&&a.name===previous.name))setWorkspace(key,[...aliases,previous]);}return next;}return originalUpdate(collection,id,input);});}
  function getPublicEntry(slug){
    let entry=originalPublicEntry(slug);
    if(!entry){const direct=store.get('entries',slug);if(direct)entry=originalPublicEntry(direct.slug);}
    if(!entry)for(const row of listWorkspace('aliases:entries:')){if(!row.value.some(alias=>(alias.public||alias.accessible)&&(alias.slug===slug||alias.name===slug)))continue;const target=store.get('entries',row.id.slice('aliases:entries:'.length));if(target)entry=originalPublicEntry(target.slug);if(entry)break;}
    return publicEntry(entry);
  }
  function getEditor(id) {
    const published = store.get('entries', id); if (!published) fail('条目不存在。', 404);
    const draft = getWorkspace(`draft:${id}`);
    return { entry: draft?.entry || published, published: published.status === 'published' ? published : null, version: getWorkspace(`revision:${id}`) || 0, history: getWorkspace(`history:${id}`) || [] };
  }
  function bump(id) { const version = (getWorkspace(`revision:${id}`) || 0) + 1; setWorkspace(`revision:${id}`, version); return version; }
  function checkVersion(editor, baseVersion) {
    if (baseVersion !== undefined && (!Number.isInteger(baseVersion) || baseVersion !== editor.version)) fail('草稿已在另一窗口更新，请刷新或复制当前内容后重试。', 409);
  }
  function remember(id, entry, reason) {
    const history = getWorkspace(`history:${id}`) || [];
    if (history[0]?.entry && isDeepStrictEqual({ ...history[0].entry, updatedAt: '' }, { ...entry, updatedAt: '' })) return;
    setWorkspace(`history:${id}`, [{ id: randomUUID(), at: timestamp(), reason, entry }, ...history].slice(0, 60));
  }
  function saveDraft(id, input, { baseVersion } = {}) {
    return store.transaction(() => {
      const editor = getEditor(id); checkVersion(editor, baseVersion);
      const entry = store.validate('entries', input, id, editor.entry);
      remember(id, editor.entry, 'edit');
      setWorkspace(`draft:${id}`, { entry, savedAt: timestamp() }); bump(id);
      return getEditor(id);
    });
  }
  function tracked(entry) { try { const value = JSON.parse(entry?.metadata?.importRelations || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } }
  function publishDraft(id, { baseVersion } = {}) {
    return store.transaction(() => {
      const editor = getEditor(id); checkVersion(editor, baseVersion);
      if (editor.entry.visibility === 'private') fail('请先将草稿可见性设为公开或不公开列出。');
      const old = store.get('entries', id);
      remember(id, old, 'before-publish');
      const entry = store.update('entries', id, { ...editor.entry, status: 'published' });
      // Imported relations follow the explicitly published working copy.
      for (const previous of tracked(old)) {
        const relation = store.get('relations', previous.id);
        if (relation?.sourceId === id && relation.targetId === previous.targetId && relation.type === previous.type) originalRemove('relations', relation.id);
      }
      for (const relation of tracked(entry)) {
        if (!store.get('entries', relation.targetId) || !store.get('relationTypes', relation.type) || relation.targetId === id) continue;
        if (!store.all('relations').some(item => item.sourceId === id && item.targetId === relation.targetId && item.type === relation.type)) store.create('relations', { ...relation, sourceId: id });
      }
      setWorkspace(`draft:${id}`, null); bump(id); remember(id, entry, 'publish'); return getEditor(id);
    });
  }
  function restoreVersion(id, versionId) {
    const editor = getEditor(id); const version = editor.history.find(item => item.id === versionId);
    if (!version) fail('历史版本不存在。', 404);
    return saveDraft(id, version.entry, { baseVersion: editor.version });
  }
  function trashEntry(id) {
    return store.transaction(() => {
      const entry = store.get('entries', id); if (!entry) fail('条目不存在。', 404);
      const item = { id, entry, draft: getWorkspace(`draft:${id}`), deletedAt: timestamp(), relations: store.all('relations').filter(item => item.sourceId === id || item.targetId === id), roadmapSteps: store.all('roadmaps').flatMap(roadmap => roadmap.steps.filter(step => step.entryId === id).map(step => ({ roadmapId: roadmap.id, stepId: step.id }))) };
      setWorkspace(`trash:${id}`, item); setWorkspace(`draft:${id}`, null); originalRemove('entries', id); return item;
    });
  }
  function restoreTrash(id) {
    return store.transaction(() => {
      const item = getWorkspace(`trash:${id}`); if (!item) fail('回收站条目不存在。', 404);
      // Restoring never silently republishes deleted work.
      const entry = store.create('entries', { ...item.entry, status: 'draft', visibility: 'private' });
      if (item.draft) setWorkspace(`draft:${id}`, { ...item.draft, entry: { ...item.draft.entry, status: 'draft', visibility: 'private' } });
      for (const relation of item.relations || []) if (store.get('entries', relation.sourceId) && store.get('entries', relation.targetId) && !store.get('relations', relation.id)) store.create('relations', relation);
      for (const ref of item.roadmapSteps || []) { const roadmap = store.get('roadmaps', ref.roadmapId); if (roadmap) store.update('roadmaps', roadmap.id, { steps: roadmap.steps.map(step => step.id === ref.stepId && !step.entryId ? { ...step, entryId: id } : step) }); }
      setWorkspace(`trash:${id}`, null); bump(id); return entry;
    });
  }
  return Object.assign(store, { getWorkspace, setWorkspace, listWorkspace, getState, getEditor, saveDraft, publishDraft, restoreVersion, trashEntry, restoreTrash,update,getPublicEntry,
    remove: (collection, id) => collection === 'entries' ? trashEntry(id) : originalRemove(collection, id),
  });
}
