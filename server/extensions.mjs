import { resolve, dirname } from 'node:path';
import { stringify } from 'yaml';
import { createMediaService, validMediaId } from './media.mjs';
import { draftImportStore, previewMarkdownImport, importMarkdown, normalizeImportPath } from './import.mjs';
import { mergeBackup, previewBackup, stateDigest, backupState, stableJSON } from './backup.mjs';
import { fail } from './store.mjs';

export function exportMarkdown(entry) {
  return `---\n${stringify({ ...Object.fromEntries(Object.entries(entry.metadata||{}).filter(([key])=>!/^(import|internal|sync|draft|version)/i.test(key))), universe_id: entry.metadata?.importIdentity || entry.id, title: entry.title, slug: entry.slug, type: entry.type, domain: entry.domainId, tags: entry.tags, summary: entry.summary, maturity: entry.maturity, visibility: entry.visibility })}---\n\n${entry.body}`;
}
export function mountExtensionRoutes(app, { store, requireAuth, mediaDirectory }) {
  const localDb = store.db?.location?.();
  const media = createMediaService({ store, mediaDirectory: mediaDirectory || (localDb && localDb !== ':memory:' ? resolve(dirname(localDb), 'media') : undefined) });
  const snapshot = (req, callback, write = false) => store.mode === 'supabase' ? store.withSnapshot(req.universeAccessToken, callback, { write }) : callback(store);
  app.get('/api/backup', requireAuth, async (req, res) => {
    const state = backupState(await store.getState(true, req.universeAccessToken));
    res.json({ schemaVersion: 2, exportedAt: new Date().toISOString(), state, media: await media.list(req.universeAccessToken), markdown: state.entries.map(entry => ({ name: `notes/${entry.slug}.md`, content: exportMarkdown(entry) })) });
  });
  app.get('/api/backup/manifest', requireAuth, async (req,res) => {
    const state=backupState(await store.getState(true,req.universeAccessToken));
    const bytes=Buffer.from(`{"schemaVersion":2,"state":${stableJSON(state)}}`);
    if(bytes.length>64_000_000)fail('知识数据超过当前 64 MB 导出上限。',413);
    res.json({schemaVersion:2,exportedAt:new Date().toISOString(),revision:stateDigest(state),parts:Math.ceil(bytes.length/1_000_000),totalBytes:bytes.length,media:await media.list(req.universeAccessToken)});
  });
  app.get('/api/backup/chunks/:index',requireAuth,async(req,res)=>{
    const state=backupState(await store.getState(true,req.universeAccessToken));
    if(req.query.revision!==stateDigest(state))fail('导出期间知识库已改变，请重新导出以获得一致备份。',409);
    const bytes=Buffer.from(`{"schemaVersion":2,"state":${stableJSON(state)}}`),index=Number(req.params.index);
    if(!Number.isInteger(index)||index<0||index>=Math.ceil(bytes.length/1_000_000))fail('分块不存在。',404);
    res.json({base64:bytes.subarray(index*1_000_000,(index+1)*1_000_000).toString('base64')});
  });
  app.post('/api/backup/preview', requireAuth, async (req, res) => res.json(await snapshot(req, current => previewBackup(current, req.body))));
  app.post('/api/backup/restore', requireAuth, async (req, res) => {
    if (req.body.confirm !== 'RESTORE') fail('请先预览并确认恢复。');
    res.json(await snapshot(req, current => {
      if (req.body.revision !== stateDigest(current.getState(true))) fail('预览后知识库已改变，请重新预览以免覆盖新修改。', 409);
      return mergeBackup(current, req.body);
    }, true));
  });
  app.get('/api/obsidian/config', (_req, res) => res.json({ mode: store.mode === 'supabase' ? 'supabase' : 'local', supabaseUrl: process.env.SUPABASE_URL || '', publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || '' }));
  app.get('/api/obsidian/session', requireAuth, (_req, res) => res.json({ authenticated: true }));
  app.get('/api/obsidian/index', requireAuth, async (req, res) => res.json(await snapshot(req, current => {
    const working = draftImportStore(current);
    return { domains: current.all('domains'), entries: working.all('entries').map(entry => ({ id: entry.id, title: entry.title, slug: entry.slug, domainId: entry.domainId, identity: entry.metadata?.importIdentity || entry.id, path: entry.metadata?.importPath, sourceId: entry.metadata?.importSource, hash: stateDigest(entry), updatedAt: entry.updatedAt })), mappings: current.getWorkspace('obsidian:mappings') ?? {} };
  })));
  app.post('/api/obsidian/preview', requireAuth, async (req, res) => res.json(await snapshot(req, current => previewMarkdownImport(draftImportStore(current), req.body))));
  app.post('/api/obsidian/push', requireAuth, async (req, res) => {
    const available = new Set((await media.list(req.universeAccessToken)).map(item => item.id));
    if (req.body.media !== undefined && (!Array.isArray(req.body.media) || req.body.media.length > 100)) fail('图片映射无效。');
    for (const item of req.body.media ?? []) { normalizeImportPath(item?.name); if (!validMediaId(item?.id) || !available.has(item.id)) fail('引用图片不存在。'); }
    res.json(await snapshot(req, current => importMarkdown(draftImportStore(current), req.body), true));
  });
  app.get('/api/obsidian/pull/:id', requireAuth, async (req, res) => res.json(await snapshot(req, current => {
    const entry = draftImportStore(current).get('entries', req.params.id); if (!entry) fail('笔记不存在。', 404);
    const content=exportMarkdown(entry);
    return { id: entry.id, path: entry.metadata?.importPath || `${entry.slug}.md`, identity: entry.metadata?.importIdentity || entry.id, hash: stateDigest(entry), content, mediaIds: [...new Set([...content.matchAll(/\/api\/media\/([0-9a-f-]{36})/gi)].map(match => match[1]))] };
  })));
  app.post('/api/obsidian/media', requireAuth, async (req, res) => res.status(201).json(await media.upload(req.body, req.universeAccessToken)));
  app.get('/api/obsidian/media/:id', requireAuth, async (req, res) => {
    const file = await media.read(req.params.id, req.universeAccessToken, true);
    res.json({ name: file.name, mime: file.mime, base64: file.bytes.toString('base64') });
  });
}
