import { previewExtraction, confirmExtraction } from './extraction.mjs';

export function mountExtractionRoutes(app, { store, requireAuth }) {
  const run = (req, callback, write = false) => store.withSnapshot ? store.withSnapshot(req.universeAccessToken, callback, { write }) : callback(store);
  app.post('/api/workbench/extraction/preview', requireAuth, async (req, res) => res.json(await run(req, current => previewExtraction(current, req.body))));
  app.post('/api/workbench/extraction/confirm', requireAuth, async (req, res) => res.status(201).json(await run(req, current => confirmExtraction(current, req.body), true)));
}
