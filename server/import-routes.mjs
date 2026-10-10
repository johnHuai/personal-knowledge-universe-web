import { resolve, dirname } from 'node:path';
import { importMarkdown, previewMarkdownImport, normalizeImportPath, draftImportStore } from './import.mjs';
import { createMediaService, validMediaId } from './media.mjs';
import { fail } from './store.mjs';

export function mountImportRoutes(app, { store, requireAuth, sessionValid, mediaDirectory }) {
  const localDb = store.db?.location?.();
  const media = createMediaService({ store, mediaDirectory: mediaDirectory || (localDb && localDb !== ':memory:' ? resolve(dirname(localDb), 'media') : undefined) });
  const snapshot = (req, callback, write = false) => store.mode === 'supabase' ? store.withSnapshot(req.universeAccessToken, callback, { write }) : callback(store);
  app.post('/api/import/preview', requireAuth, async (req, res) => res.json(await snapshot(req, current => previewMarkdownImport(draftImportStore(current), req.body))));
  app.post('/api/import', requireAuth, async (req, res) => {
    if (req.body?.media !== undefined) {
      if (!Array.isArray(req.body.media) || req.body.media.length > 100) fail('图片映射无效。');
      const available = new Set((await media.list(req.universeAccessToken)).map(item => item.id));
      for (const item of req.body.media) { normalizeImportPath(item?.name); if (!validMediaId(item?.id) || !available.has(item.id)) fail('引用的图片不存在。'); }
    }
    res.json(await snapshot(req, current => importMarkdown(draftImportStore(current), req.body), true));
  });
  app.get('/api/media', requireAuth, async (req, res) => res.json({ items: await media.list(req.universeAccessToken) }));
  app.post('/api/media', requireAuth, async (req, res) => res.status(201).json(await media.upload(req.body, req.universeAccessToken)));
  app.get('/api/media/:id', async (req, res) => {
    const authenticated = await sessionValid(req, res);
    const file = await media.read(req.params.id, req.universeAccessToken, authenticated, req.query.entry);
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file.bytes);
  });
  app.delete('/api/media/:id', requireAuth, async (req, res) => {
    const entries = await snapshot(req, current => [...current.all('entries'), ...(current.listWorkspace?.('') ?? []).map(row => ({body:JSON.stringify(row.value)}))]);
    await media.remove(req.params.id, req.universeAccessToken, entries);
    res.status(204).end();
  });
}
