import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fail } from './store.mjs';
import { normalizeImportPath } from './import.mjs';

export const validMediaId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export function validateImage(input) {
  const name = normalizeImportPath(input?.name);
  if (typeof input.base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.base64) || input.base64.length > 4_000_000) fail('图片编码无效或超过 3 MB。');
  const bytes = Buffer.from(input.base64, 'base64');
  if (!bytes.length || bytes.length > 3_000_000 || bytes.toString('base64') !== input.base64) fail('图片大小或编码无效。');
  let mime; let extension;
  if (bytes.length > 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.subarray(12, 16).toString() === 'IHDR') {
    const width = bytes.readUInt32BE(16); const height = bytes.readUInt32BE(20);
    if (!width || !height || width * height > 40_000_000) fail('图片尺寸过大或无效。');
    mime = 'image/png'; extension = 'png';
  } else if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) { mime = 'image/jpeg'; extension = 'jpg'; }
  else if (bytes.length > 16 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' && bytes.readUInt32LE(4) + 8 === bytes.length) { mime = 'image/webp'; extension = 'webp'; }
  else fail('仅支持有效的 PNG、JPEG、WebP 图片；SVG 与可执行内容不接受。');
  return { name, bytes, mime, extension };
}
export function validateMedia(input) {
  const name = normalizeImportPath(input?.name);
  if (!/\.pdf$/i.test(name)) return validateImage(input);
  if (typeof input.base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.base64) || input.base64.length > 4_000_000) fail('PDF 编码无效或超过 3 MB。');
  const bytes = Buffer.from(input.base64, 'base64');
  if (!bytes.length || bytes.length > 3_000_000 || bytes.toString('base64') !== input.base64) fail('PDF 大小或编码无效。');
  if (!/^%PDF-[12]\.[0-9]/.test(bytes.subarray(0, 12).toString('ascii')) || !/%%EOF\s*$/.test(bytes.subarray(-2048).toString('latin1')) || !bytes.includes(Buffer.from('obj')) || !bytes.includes(Buffer.from('endobj'))) fail('文件头或结束标记无效，请上传完整的 PDF 文档。');
  if (input.mime && input.mime !== 'application/pdf') fail('PDF 文件类型与 MIME 不一致。');
  return { name, bytes, mime: 'application/pdf', extension: 'pdf' };
}
export function mediaReferenced(entry, id) { return (entry.body || '').includes(`/api/media/${id}`) || String(entry.metadata?.pdfUrl || '').includes(`/api/media/${id}`); }
function localMedia(store) { const result = store.getConfig('media') ?? []; return Array.isArray(result) ? result : []; }
const toPublicItem = row => ({ id: row.id, name: row.filename, mime: row.mime_type, size: row.byte_size, createdAt: row.created_at, url: `/api/media/${row.id}` });

/** Bucket objects remain private. Anonymous reads are decided by database RLS. */
export function createMediaService({ store, mediaDirectory }) {
  const isCloud = store.mode === 'supabase';
  const folder = resolve(mediaDirectory || process.env.UNIVERSE_MEDIA || 'data/media');
  async function cloud(path, { token, method = 'GET', body, headers = {}, binary = false } = {}) {
    const url = process.env.SUPABASE_URL?.replace(/\/$/, ''); const apiKey = process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!url || !apiKey) fail('云端媒体尚未配置。', 503);
    const response = await fetch(`${url}${path}`, { method, headers: { apikey: apiKey, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, ...(body !== undefined ? { body } : {}), signal: AbortSignal.timeout(30000) });
    if (!response.ok) { const status = [401,403,404].includes(response.status) ? 404 : 502; fail(status === 404 ? '图片不存在或不可访问。' : '云端媒体操作失败，请稍后重试。', status); }
    if (binary) return Buffer.from(await response.arrayBuffer());
    if (response.status === 204) return null;
    return response.json().catch(() => null);
  }
  const objectPath = row => `/storage/v1/object/${row.storage_bucket}/${encodeURIComponent(row.object_path)}`;
  async function list(token) {
    const rows = isCloud ? await cloud('/rest/v1/media?select=*&order=created_at.desc', { token }) : localMedia(store);
    return rows.map(toPublicItem);
  }
  async function row(id, token, entrySlug) {
    if (!validMediaId(id)) fail('图片不存在。', 404);
    return isCloud ? (await cloud(`/rest/v1/media?id=eq.${id}&select=*`, { token, headers: entrySlug ? { 'x-universe-entry': Buffer.from(entrySlug, 'utf8').toString('base64') } : {} }))?.[0] : localMedia(store).find(item => item.id === id);
  }
  async function upload(input, token) {
    const image = validateMedia(input); const id = randomUUID();
    const record = { id, filename: image.name, storage_bucket: 'knowledge-media', object_path: `${id}.${image.extension}`, mime_type: image.mime, byte_size: image.bytes.length, visibility: 'public', created_at: new Date().toISOString() };
    if (isCloud) {
      await cloud(objectPath(record), { token, method: 'POST', body: image.bytes, headers: { 'Content-Type': image.mime, 'x-upsert': 'false' } });
      try { await cloud('/rest/v1/media', { token, method: 'POST', body: JSON.stringify(record), headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' } }); }
      catch (error) { await cloud(`/storage/v1/object/${record.storage_bucket}`, { token, method: 'DELETE', body: JSON.stringify({ prefixes: [record.object_path] }), headers: { 'Content-Type': 'application/json' } }).catch(() => {}); throw error; }
    } else {
      mkdirSync(folder, { recursive: true });
      const filename = resolve(folder, record.object_path);
      writeFileSync(filename, image.bytes, { flag: 'wx' });
      try { store.setConfig('media', [record, ...localMedia(store)]); } catch (error) { unlinkSync(filename); throw error; }
    }
    return toPublicItem(record);
  }
  async function read(id, token, authenticated, entrySlug) {
    if (entrySlug && (typeof entrySlug !== 'string' || entrySlug.length > 120)) fail('图片不存在或不可访问。', 404);
    const record = await row(id, token, entrySlug); if (!record) fail('图片不存在或不可访问。', 404);
    if (!isCloud && !authenticated) {
      const published = store.getState(false).entries.some(entry => mediaReferenced(store.getPublicEntry(entry.slug) || entry, id));
      const scoped = entrySlug ? store.getPublicEntry(entrySlug) : null;
      if (!published && !(scoped && mediaReferenced(scoped, id))) fail('图片不存在或不可访问。', 404);
    }
    const bytes = isCloud ? await cloud(objectPath(record), { token, binary: true, headers: entrySlug ? { 'x-universe-entry': Buffer.from(entrySlug, 'utf8').toString('base64') } : {} }) : (() => { const file = resolve(folder, basename(record.object_path)); if (!existsSync(file)) fail('图片文件不存在。', 404); return readFileSync(file); })();
    return { bytes, mime: record.mime_type, name: record.filename };
  }
  async function remove(id, token, entries) {
    const record = await row(id, token); if (!record) fail('图片不存在。', 404);
    if (entries.some(entry => mediaReferenced(entry, id))) fail('这张图片仍被知识节点引用，请先移除引用。', 409);
    if (isCloud) {
      await cloud(`/storage/v1/object/${record.storage_bucket}`, { token, method: 'DELETE', body: JSON.stringify({ prefixes: [record.object_path] }), headers: { 'Content-Type': 'application/json' } });
      await cloud(`/rest/v1/media?id=eq.${id}`, { token, method: 'DELETE' });
    } else {
      const filename = resolve(folder, basename(record.object_path));
      if (existsSync(filename)) unlinkSync(filename);
      store.setConfig('media', localMedia(store).filter(item => item.id !== id));
    }
  }
  return { list, upload, read, remove };
}
