import type { Entry, UniverseData } from '@universe/knowledge';

// Cloud SSR reads Supabase directly. It must not call localhost inside a
// serverless function, or forward a visitor/owner cookie into a public render.
async function publicRequest(path: string, rpc?: Record<string, string>) {
  const cloud = process.env.DATABASE_MODE === 'supabase';
  const url = cloud ? process.env.SUPABASE_URL : `http://127.0.0.1:${process.env.PORT || '3001'}`;
  if (!url) throw new Error('Public data source is not configured');
  return fetch(url.replace(/\/$/, '') + path, {
    method: cloud ? 'POST' : 'GET',
    headers: cloud ? { apikey: process.env.SUPABASE_PUBLISHABLE_KEY || '', 'Content-Type': 'application/json' } : {},
    body: cloud ? JSON.stringify(rpc || {}) : undefined,
    signal: AbortSignal.timeout(15000),
  });
}
export async function readPublicState(): Promise<UniverseData> {
  const cloud = process.env.DATABASE_MODE === 'supabase';
  const response = await publicRequest(cloud ? '/rest/v1/rpc/universe_catalog' : '/api/public/catalog');
  if (!response.ok) throw new Error('Public knowledge is unavailable');
  const data = await response.json();
  return cloud ? (data.state || data) : data;
}
export async function readPublicEntry(slug: string): Promise<Entry | null> {
  const cloud = process.env.DATABASE_MODE === 'supabase';
  const response = await publicRequest(cloud ? '/rest/v1/rpc/read_node_by_slug' : `/api/public/entries/${encodeURIComponent(slug)}`, { requested_slug: slug });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Public knowledge is unavailable');
  const row = await response.json();
  if (!cloud || !row) return row;
  return { id: row.id, slug: row.slug, title: row.title, summary: row.summary, body: row.body, type: row.type, domainId: row.domain_id, maturity: row.maturity, status: row.status, visibility: row.visibility, featured: row.featured, url: row.url, metadata: row.metadata, level: row.level, createdAt: row.created_at, updatedAt: row.updated_at, tags: row.tags || [] };
}
