import { createHash } from 'node:crypto';
import { createStore, fail } from './store.mjs';

export const collections = ['contentTypes', 'relationTypes', 'domains', 'entries', 'relations', 'roadmaps'];
export const backupState = state => ({...state, workspace: (state.workspace || []).filter(row => !/^(?:session|password|auth|security|restore-stage|operations):/i.test(row.id))});
export function stableJSON(value) {
  const normalize = item => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === 'object') return Object.fromEntries(Object.keys(item).sort().map(key => [key, normalize(item[key])]));
    if (typeof item === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(item) && Number.isFinite(Date.parse(item))) return new Date(item).toISOString();
    return item;
  };
  const result = normalize(value);
  for (const key of [...collections, 'workspace']) if (Array.isArray(result?.[key])) result[key].sort((a,b) => a.id.localeCompare(b.id));
  return JSON.stringify(result);
}
export const stateDigest = state => createHash('sha256').update(stableJSON(state)).digest('hex');
export function validateBackup(input) {
  if (!input || input.schemaVersion !== 2 || !input.state || typeof input.state !== 'object') fail('请选择此站点导出的第 2 版完整备份。');
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > 64_000_000) fail('知识数据超过 64 MB，请拆分备份。');
  for (const key of collections) {
    if (!Array.isArray(input.state[key]) || input.state[key].length > 100_000) fail(`备份中的 ${key} 无效或条目过多。`);
    const ids = new Set();
    for (const item of input.state[key]) { if (!item || typeof item.id !== 'string' || ids.has(item.id)) fail('备份条目标识缺失或重复。'); ids.add(item.id); }
  }
  if (!Array.isArray(input.state.workspace ?? [])) fail('工作区备份无效。');
  return input.state;
}
export function orderedDomains(rows) {
  const result = [], remaining = [...rows], ids = new Set(rows.map(row => row.id));
  while (remaining.length) {
    const index = remaining.findIndex(row => !row.parentId || !ids.has(row.parentId) || result.some(parent => parent.id === row.parentId));
    if (index < 0) fail('备份领域层级存在循环。');
    result.push(...remaining.splice(index, 1));
  }
  return result;
}
export function mergeBackup(store, input) {
  const state = validateBackup(input);
  return store.transaction(() => {
    const site = state.workspace?.find(item => item.id === 'site');
    if (site) store.setWorkspace('site', site.value);
    for (const key of collections) for (const item of key === 'domains' ? orderedDomains(state[key]) : state[key]) {
      if (key === 'entries' && store.get(key, item.id) && store.getEditor) {
        // Save the pre-restore content in ordinary version history before replacing it.
        const original = store.get(key, item.id);
        store.saveDraft(item.id, original, {});
        store.setWorkspace(`draft:${item.id}`, null);
      }
      if (store.get(key, item.id)) store.update(key, item.id, item); else store.create(key, item);
    }
    if (state.settings) store.updateSettings(state.settings);
    for (const item of state.workspace ?? []) {
      if (!item || typeof item.id !== 'string' || /^(?:session|password|auth|security|restore-stage|operations)/i.test(item.id)) fail('备份包含不允许恢复的工作区字段。');
      store.setWorkspace(item.id, item.value);
    }
    return { restored: Object.fromEntries(collections.map(key => [key, state[key].length])), workspace: state.workspace?.length ?? 0 };
  });
}
export function previewBackup(store, input) {
  const state = validateBackup(input), current = store.getState(true);
  const simulation = createStore(':memory:', { initialState: current });
  try { mergeBackup(simulation, input); } finally { simulation.close(); }
  return { revision: stateDigest(current), counts: Object.fromEntries(collections.map(key => [key, { total: state[key].length, overwrite: state[key].filter(row => store.get(key, row.id)).length }])), warning: '同标识内容将恢复为备份版本（包括可见性与发布状态）；当前库中其他内容保留。建议先下载当前完整备份。' };
}
