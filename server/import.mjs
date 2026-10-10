import { parseDocument } from 'yaml';
import { fail } from './store.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkMath from 'remark-math';

function slugify(value) {
  return value.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 105).replace(/-$/g, '') || 'imported-note';
}

const coreFrontmatter = new Set(['universe_id', 'id', 'title', 'slug', 'type', 'domain', 'domainId', 'tags', 'summary', 'description', 'maturity', 'visibility', 'status', 'featured', 'createdAt', 'updatedAt', 'url', 'level']);
function frontmatterMetadata(meta) {
  const result = {};
  for (const [name, raw] of Object.entries(meta)) {
    if (coreFrontmatter.has(name) || /^(import|internal|sync|draft|version)/i.test(name)) continue;
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,49}$/.test(name) || ['constructor', 'prototype', '__proto__'].includes(name)) continue;
    let value = raw;
    if (Array.isArray(value) && ['aliases', 'authors'].includes(name)) value = value.filter(item => typeof item === 'string').join(name === 'aliases' ? '\n' : '; ');
    else if (value && typeof value === 'object') {
      try { value = JSON.stringify(value); } catch { fail(`Frontmatter 字段 ${name} 不能包含循环引用。`); }
    }
    if (value === null || value === undefined) continue;
    if (typeof value === 'boolean') value = String(value);
    if ((typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'number' && !Number.isFinite(value))) fail(`Frontmatter 字段 ${name} 应为文本或有限数字。`);
    if (typeof value === 'string' && value.length > 10000) fail(`Frontmatter 字段 ${name} 超过 10000 字。`);
    result[name] = value;
  }
  // Leave room for the server-owned import identity, checksums and relationship tracking.
  if (Object.keys(result).length > 40) fail('Frontmatter 扩展字段最多 40 项。');
  return result;
}
const metadataAliases = metadata => String(metadata.aliases || '').split(/[\n,，;；]/).map(value => value.trim()).filter(value => value && value.length <= 250).slice(0, 30);

/** Imports are a staging operation: frontmatter can never publish or expose content. */
export function importMarkdown(store, input) {
  if (input?.sourceId) return commitMarkdownImport(store, input);
  if (!input || typeof input !== 'object' || !Array.isArray(input.files) || !input.files.length || input.files.length > 100) fail('请提供 1–100 个 Markdown 文件。');
  if (typeof input.domainId !== 'string' || !store.get('domains', input.domainId)) fail('导入目标领域不存在。');
  const warnings = [];
  const pending = [];
  let totalSize = 0;
  for (const file of input.files) {
    if (!file || typeof file.name !== 'string' || typeof file.content !== 'string') fail('导入文件必须包含名称与文本内容。');
    totalSize += Buffer.byteLength(file.content, 'utf8');
    if (totalSize > 3000000) fail('一次导入文本总量不能超过 3 MB。');
    if (!/\.(?:md|markdown|mdown)$/i.test(file.name) || file.name.length > 500) { warnings.push(`${file.name.slice(0, 100)}：仅支持 Markdown 文件。`); continue; }
    if (file.content.length > 200000) { warnings.push(`${file.name}：文件超过 200 KB，已跳过。`); continue; }
    let body = file.content.replace(/^\uFEFF/, ''); let meta = {};
    if (/^---\r?\n/.test(body)) {
      const match = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
      if (!match) { warnings.push(`${file.name}：YAML frontmatter 未闭合，已跳过。`); continue; }
      try {
        const doc = parseDocument(match[1], { uniqueKeys: true });
        if (doc.errors.length) throw doc.errors[0];
        meta = doc.toJS({ maxAliasCount: 30 }) ?? {};
        if (typeof meta !== 'object' || Array.isArray(meta)) throw new Error('YAML 应为键值对象');
        body = body.slice(match[0].length);
      } catch { warnings.push(`${file.name}：YAML frontmatter 无法解析，已跳过。`); continue; }
    }
    const basename = file.name.replace(/\\/g, '/').split('/').pop().replace(/\.(?:md|markdown|mdown)$/i, '');
    const heading = body.match(/^#\s+(.+)$/m)?.[1];
    const title = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : heading || basename;
    const tags = Array.isArray(meta.tags) ? meta.tags.filter(tag => typeof tag === 'string') : typeof meta.tags === 'string' ? meta.tags.split(/[,，\s]+/).filter(Boolean) : [];
    const type = typeof meta.type === 'string' && store.get('contentTypes', meta.type) ? meta.type : 'note';
    if (!store.get('contentTypes', type)) { warnings.push(`${file.name}：默认 note 类型不存在，请先恢复该内容类型。`); continue; }
    const metadata = frontmatterMetadata(meta);
    pending.push({ name: file.name, basename, metadata, aliases: metadataAliases(metadata), rawSlug: typeof meta.slug === 'string' ? meta.slug : title, body, title, summary: typeof meta.summary === 'string' ? meta.summary : typeof meta.description === 'string' ? meta.description : '', tags, type, maturity: ['seed', 'growing', 'evergreen'].includes(meta.maturity) ? meta.maturity : 'seed' });
  }
  const imported = [];
  store.transaction(() => {
    const usedSlugs = new Set(store.all('entries').map(item => item.slug));
    for (const data of pending) {
      const base = slugify(data.rawSlug); let nextSlug = base; let suffix = 2;
      while (usedSlugs.has(nextSlug)) nextSlug = `${base}-${suffix++}`;
      if (nextSlug !== base) warnings.push(`${data.name}：标识冲突，已使用 ${nextSlug}。`);
      try {
        const entry = store.create('entries', { slug: nextSlug, title: data.title, summary: data.summary, body: data.body, domainId: input.domainId, type: data.type, tags: data.tags, maturity: data.maturity, metadata: data.metadata, status: 'draft', visibility: 'private', featured: false });
        usedSlugs.add(nextSlug); imported.push({ ...data, entry });
      } catch (error) { if (!error.status) throw error; warnings.push(`${data.name}：${error.message}`); }
    }
    // Import-local names take precedence so repeated imports remain internally coherent.
    const lookup = new Map(); const ambiguous = new Set();
    const remember = (key, value) => { const normalized = key.normalize('NFC').toLowerCase(); if (lookup.has(normalized) && lookup.get(normalized).id !== value.id) ambiguous.add(normalized); else lookup.set(normalized, value); };
    for (const { entry, basename, aliases } of imported) for (const key of [entry.slug, entry.title, basename, ...aliases]) remember(key, entry);
    const existing = store.all('entries');
    for (const item of imported) {
      const targets = new Set();
      const rewritten = item.entry.body.replace(/(?<!!)\[\[([^\]\n]+)\]\]/g, (original, spec) => {
        const raw = spec.split('|')[0].split('#')[0].trim(); if (!raw) return original;
        const key = raw.replace(/\\/g, '/').split('/').pop().replace(/\.md$/i, '').normalize('NFC').toLowerCase();
        const matches = existing.filter(entry => entry.slug.toLowerCase() === key || entry.title.toLowerCase() === key);
        const target = ambiguous.has(key) ? null : lookup.get(key) ?? (matches.length === 1 ? matches[0] : null);
        if (!target) { warnings.push(`${item.name}：未能唯一解析 [[${raw}]]，保留原始链接。`); return original; }
        if (target.id !== item.entry.id) targets.add(target.id);
        const anchor = spec.split('|')[0].includes('#') ? `#${spec.split('|')[0].split('#').slice(1).join('#')}` : '';
        const label = spec.includes('|') ? spec.split('|').slice(1).join('|') : raw;
        return `[[${target.slug}${anchor}|${label}]]`;
      });
      if (rewritten !== item.entry.body) store.update('entries', item.entry.id, { body: rewritten });
      const relationType = store.get('relationTypes', 'references') ? 'references' : store.get('relationTypes', 'related') ? 'related' : null;
      if (targets.size && !relationType) warnings.push(`${item.name}：没有 references 或 related 关系类型，双链已保留但未创建图关系。`);
      if (relationType) for (const targetId of targets) store.create('relations', { sourceId: item.entry.id, targetId, type: relationType });
      if (/!\[\[/.test(item.entry.body)) warnings.push(`${item.name}：Obsidian 嵌入附件尚未导入，请单独迁移媒体。`);
    }
  });
  return { imported: imported.length, warnings };
}

const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(name => [name, canonical(value[name])])) : value;
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const key = value => value.normalize('NFC').toLowerCase();
const withoutExtension = value => value.replace(/\.(?:md|markdown|mdown)$/i, '');
const importKeys = new Set(['importSource', 'importPath', 'importHash', 'importSnapshot', 'importRelations', 'importAssets', 'importAliases', 'importIdentity', 'importContentHash']);
export function normalizeImportPath(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || /[\x00-\x1f\x7f:]/.test(value)) fail('文件路径无效。');
  const path = value.replace(/\\/g, '/').normalize('NFC');
  if (path.startsWith('/') || path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) fail('文件必须使用知识库内的相对路径，且不能包含隐藏目录。');
  return path;
}
function entryDigest(entry) {
  const { id, createdAt, updatedAt, metadata, ...rest } = entry;
  return digest({ ...rest, tags: [...rest.tags].sort(), metadata: Object.fromEntries(Object.entries(metadata ?? {}).filter(([name]) => !importKeys.has(name)).sort(([a], [b]) => a.localeCompare(b))) });
}
function parseImport(store, input) {
  if (!input || typeof input.sourceId !== 'string' || !input.sourceId.trim() || input.sourceId.length > 120) fail('请填写稳定的知识库名称（最多 120 字）。');
  if (!Array.isArray(input.files) || !input.files.length || input.files.length > 100) fail('请提供 1–100 个 Markdown 文件。');
  if (!store.get('domains', input.domainId)) fail('导入目标领域不存在。');
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > 4000000) fail('一次导入请求不能超过 4 MB，请分批选择笔记。');
  const sourceId = input.sourceId.trim().normalize('NFC'); const warnings = []; const files = []; const seen = new Set(); let bytes = 0;
  const mappings = input.mappings ?? [];
  if (!Array.isArray(mappings) || mappings.length > 200) fail('文件夹映射无效。');
  const normalizedMappings = mappings.map(item => ({ folder: item?.folder === '' ? '' : normalizeImportPath(item?.folder), domainId: item?.domainId }));
  for (const item of normalizedMappings) if (!store.get('domains', item.domainId)) fail('映射的领域不存在。');
  const identities = new Set();
  const assets = input.assets ?? [];
  if (!Array.isArray(assets) || assets.length > 50) fail('每次最多导入 50 张图片。');
  const assetNames = new Set();
  for (const asset of assets) {
    const name = key(normalizeImportPath(asset?.name));
    if (assetNames.has(name)) fail('图片路径重复。');
    assetNames.add(name);
    if (!/^[a-f0-9]{64}$/.test(asset?.hash)) fail('图片指纹无效。');
  }
  for (const file of input.files) {
    const name = normalizeImportPath(file?.name);
    if (seen.has(key(name))) fail(`文件路径重复：${name}`);
    seen.add(key(name));
    if (typeof file.content !== 'string') fail('Markdown 文件必须包含文本。');
    bytes += Buffer.byteLength(file.content, 'utf8'); if (bytes > 3000000) fail('一次导入文本总量不能超过 3 MB。');
    if (!/\.(?:md|markdown|mdown)$/i.test(name)) { warnings.push(`${name}：仅支持 Markdown 文件，已跳过。`); continue; }
    if (Buffer.byteLength(file.content, 'utf8') > 200000) { warnings.push(`${name}：超过 200 KB，已跳过。`); continue; }
    let body = file.content.replace(/^\uFEFF/, ''); let meta = {};
    if (/^---\r?\n/.test(body)) {
      const frontmatter = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
      if (!frontmatter) { warnings.push(`${name}：YAML frontmatter 未闭合，已跳过。`); continue; }
      try {
        const doc = parseDocument(frontmatter[1], { uniqueKeys: true }); if (doc.errors.length) throw doc.errors[0];
        meta = doc.toJS({ maxAliasCount: 30 }) ?? {};
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error();
      } catch { warnings.push(`${name}：YAML frontmatter 无法解析，已跳过。`); continue; }
      body = body.slice(frontmatter[0].length);
    }
    const basename = withoutExtension(posix.basename(name));
    const title = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : body.match(/^#\s+(.+)$/m)?.[1] || basename;
    const type = typeof meta.type === 'string' && store.get('contentTypes', meta.type) ? meta.type : 'note';
    if (!store.get('contentTypes', type)) { warnings.push(`${name}：默认 note 内容类型不存在。`); continue; }
    const tags = Array.isArray(meta.tags) ? meta.tags.filter(tag => typeof tag === 'string') : typeof meta.tags === 'string' ? meta.tags.split(/[,，\s]+/).filter(Boolean) : [];
    if (title.length > 250 || tags.length > 30 || tags.some(tag => tag.length > 50)) { warnings.push(`${name}：标题或标签超过长度限制，已跳过。`); continue; }
    const identity = typeof meta.universe_id === 'string' ? meta.universe_id.trim() : '';
    if (identity && (!/^[a-zA-Z0-9_-]{1,120}$/.test(identity) || identities.has(identity))) fail(`${name}：universe_id 无效或重复。`);
    if (identity) identities.add(identity);
    const mapped = normalizedMappings.filter(item => !item.folder || key(name).startsWith(key(item.folder) + '/')).sort((a,b) => b.folder.length-a.folder.length)[0];
    const domainId = mapped?.domainId || input.domainId;
    const metadata = frontmatterMetadata(meta);
    files.push({ name, body, basename, title, type, tags, domainId, identity, metadata, contentHash: digest(file.content), summary: (typeof meta.summary === 'string' ? meta.summary : typeof meta.description === 'string' ? meta.description : '').slice(0, 2000), maturity: ['seed', 'growing', 'evergreen'].includes(meta.maturity) ? meta.maturity : 'seed', rawSlug: typeof meta.slug === 'string' ? meta.slug : title, aliases: metadataAliases(metadata), hash: digest({ content: file.content, domainId, assets: assets.map(({ name, hash }) => ({ name, hash })).sort((a,b) => a.name.localeCompare(b.name)) }) });
  }
  return { sourceId, files, warnings };
}
function prepareImport(store, input) {
  const parsed = parseImport(store, input); const existing = store.all('entries');
  const rows = parsed.files.map(file => {
    const sameSource = existing.filter(entry => entry.metadata?.importSource === parsed.sourceId);
    let matches = file.identity ? sameSource.filter(entry => entry.metadata?.importIdentity === file.identity || entry.id === file.identity) : [];
    if (!matches.length) matches = sameSource.filter(entry => key(String(entry.metadata?.importPath ?? '')) === key(file.name));
    if (!matches.length) {
      const renamed = sameSource.filter(entry => entry.metadata?.importContentHash === file.contentHash && !parsed.files.some(other => key(other.name) === key(String(entry.metadata?.importPath ?? ''))));
      if (renamed.length === 1) matches = renamed;
      else if (renamed.length > 1) parsed.warnings.push(`${file.name}：存在多个内容相同的旧文件，请使用 universe_id 明确标识，未自动合并。`);
    }
    if (matches.length > 1) fail(`同源路径有多个节点，请先整理：${file.name}`, 409);
    const entry = matches[0]; let action = 'create'; let reason = '新笔记';
    if (entry) {
      if (entry.metadata.importHash === file.hash && entry.metadata.importSnapshot === entryDigest(entry) && entry.metadata.importPath === file.name) { action = 'unchanged'; reason = '内容未变化'; }
      else if (entry.metadata.importSnapshot !== entryDigest(entry) || entry.status !== 'draft' || entry.visibility !== 'private') { action = 'conflict'; reason = entry.status === 'published' ? '网站已发布；导入将保存独立草稿，线上版本保持' : '网站内容或权限已修改'; }
      else { action = 'update'; reason = '更新同源私有草稿'; }
      if (entry.metadata.importPath !== file.name) reason += `；识别重命名 ${entry.metadata.importPath} → ${file.name}`;
    }
    return { ...file, entry, action, reason };
  });
  const revision = digest({ source: parsed.sourceId, domain: input.domainId, files: rows.map(row => [row.name, row.hash, row.entry ? entryDigest(row.entry) : null, row.action]), all: existing.map(entry => [entry.id, entry.slug, entry.updatedAt]), relationTypes: store.all('relationTypes') });
  return { ...parsed, rows, revision };
}
export function previewMarkdownImport(store, input) {
  const plan = prepareImport(store, input);
  return { sourceId: plan.sourceId, revision: plan.revision, warnings: plan.warnings, files: plan.rows.map(({ name, title, type, action, reason, entry, body, domainId }) => ({ name, title, type, action, reason, entryId: entry?.id, domainId, before: entry?.body ?? '', beforeHash: entry ? entryDigest(entry) : null, after: body })) };
}

/** Only rewrite prose/images; fenced examples, inline code and math remain byte-for-byte. */
function rewriteLinks(body, transformText, transformImage, transformLink) {
  const tree = unified().use(remarkParse).use(remarkMath).parse(body); const patches = [];
  const visit = node => {
    if (['code', 'inlineCode', 'html', 'math', 'inlineMath'].includes(node.type)) return;
    const start = node.position?.start.offset; const end = node.position?.end.offset;
    if (node.type === 'text' && start !== undefined && end !== undefined) {
      const original = body.slice(start, end); const next = transformText(original);
      if (next !== original) patches.push({ start, end, next });
    } else if (node.type === 'image' && start !== undefined && end !== undefined) {
      const next = transformImage(node.url, node.alt || ''); if (next) patches.push({ start, end, next });
    } else if (node.type === 'link' && start !== undefined && end !== undefined) {
      const next = transformLink(node.url, node.children?.map(child => child.value || '').join('') || '附件');
      if (next) { patches.push({ start, end, next }); return; }
    }
    node.children?.forEach(visit);
  };
  visit(tree);
  for (const patch of patches.sort((a, b) => b.start - a.start)) body = body.slice(0, patch.start) + patch.next + body.slice(patch.end);
  return body;
}
export function commitMarkdownImport(store, input) {
  const plan = prepareImport(store, input);
  if (input.revision !== plan.revision) fail('笔记或网站内容已变化，请重新分析导入预览。', 409);
  const decisions = input.decisions ?? {};
  if (!decisions || typeof decisions !== 'object' || Array.isArray(decisions)) fail('冲突处理选项无效。');
  if (plan.rows.some(row => row.action === 'conflict' && !['skip', 'replace'].includes(decisions[row.name]))) fail('请为每个冲突选择跳过，或覆盖并转为私有草稿。', 409);
  const warnings = [...plan.warnings]; const counts = { imported: 0, created: 0, updated: 0, unchanged: 0, skipped: 0 };
  store.transaction(() => {
    const imported = []; const used = new Set(store.all('entries').map(entry => entry.slug));
    for (const row of plan.rows) {
      if (row.action === 'unchanged') { counts.unchanged++; continue; }
      if (row.action === 'conflict' && decisions[row.name] === 'skip') { counts.skipped++; continue; }
      let slug = row.entry?.slug ?? slugify(row.rawSlug); let suffix = 2; const base = slug;
      if (!row.entry) while (used.has(slug)) slug = `${base}-${suffix++}`;
      const payload = { title: row.title, slug, summary: row.summary, body: row.body, type: row.type, domainId: row.domainId, tags: row.tags, maturity: row.maturity, visibility: 'private', status: 'draft', featured: false, metadata: { ...row.entry?.metadata, ...row.metadata, importSource: plan.sourceId, importPath: row.name, importHash: row.hash, importAliases: JSON.stringify(row.aliases), importIdentity: row.identity || row.entry?.metadata?.importIdentity || randomUUID(), importContentHash: row.contentHash } };
      const entry = row.entry ? store.update('entries', row.entry.id, payload) : store.create('entries', payload);
      used.add(entry.slug); imported.push({ ...row, entry }); counts.imported++; counts[row.entry ? 'updated' : 'created']++;
    }
    const allEntries = store.all('entries'); const localEntries = allEntries.filter(entry => entry.metadata?.importSource === plan.sourceId);
    const resolveEntry = (raw, source) => {
      const target = key(withoutExtension(raw.replace(/\\/g, '/')));
      const relative = key(withoutExtension(posix.normalize(posix.join(posix.dirname(source.name), target))));
      const byPath = localEntries.filter(entry => [target, relative].includes(key(withoutExtension(String(entry.metadata?.importPath ?? '')))));
      if (byPath.length === 1) return byPath[0];
      const importedMatches = imported.filter(row => [row.title, row.basename, ...row.aliases].some(alias => key(alias) === target)).map(row => row.entry);
      if (importedMatches.length === 1) return importedMatches[0];
      const localMatches = localEntries.filter(entry => {
        let aliases = []; try { aliases = JSON.parse(String(entry.metadata?.importAliases ?? '[]')); } catch { /* old metadata may not contain aliases */ }
        return key(entry.title) === target || key(withoutExtension(posix.basename(String(entry.metadata?.importPath ?? '')))) === target || (Array.isArray(aliases) && aliases.some(alias => typeof alias === 'string' && key(alias) === target));
      });
      if (localMatches.length === 1) return localMatches[0];
      const matches = allEntries.filter(entry => [entry.title, entry.slug].some(value => key(value) === target));
      return matches.length === 1 ? matches[0] : null;
    };
    const media = input.media ?? [];
    for (const row of imported) {
      const targets = new Set(); const usedAssets = new Map();
      const assetUrl = path => {
        if (/^(?:[a-z]+:|\/|#)/i.test(path)) return null;
        const hashIndex = path.indexOf('#'); const anchor = hashIndex >= 0 ? path.slice(hashIndex) : '';
        let clean; try { clean = decodeURIComponent(hashIndex >= 0 ? path.slice(0, hashIndex) : path).replace(/\\/g, '/'); } catch { warnings.push(`${row.name}：附件路径编码无效。`); return null; }
        const relative = key(posix.normalize(posix.join(posix.dirname(row.name), clean)));
        const direct = key(clean); const base = key(posix.basename(clean));
        const candidates = media.filter(item => key(item.name) === relative || key(item.name) === direct);
        const match = candidates.length === 1 ? candidates[0] : media.filter(item => key(posix.basename(item.name)) === base).length === 1 ? media.find(item => key(posix.basename(item.name)) === base) : null;
        if (!match) { warnings.push(`${row.name}：附件 ${path} 未导入或名称不唯一。`); return null; }
        usedAssets.set(match.id, { name: match.name, id: match.id, hash: (input.assets ?? []).find(asset => asset.name === match.name)?.hash ?? '' });
        return { url: `/api/media/${match.id}${anchor}`, pdf: /\.pdf$/i.test(match.name) };
      };
      const assetLink = (path, label, image = true) => { const asset = assetUrl(path); return asset ? `${image && !asset.pdf ? '!' : ''}[${label.replace(/[\[\]\\\n]/g, '')}](${asset.url})` : null; };
      const body = rewriteLinks(row.body, text => text.replace(/(!?)\[\[([^\]\n]+)\]\]/g, (original, embed, spec) => {
        const [location, ...labelParts] = spec.split('|'); const [raw, ...anchors] = location.split('#');
        if (!raw.trim()) return original;
        if (embed || /\.(?:pdf|png|jpe?g|webp)$/i.test(raw)) return assetLink(location.trim(), labelParts.join('|') || posix.basename(raw), !!embed) ?? original;
        const target = resolveEntry(raw.trim(), row);
        if (!target) { warnings.push(`${row.name}：未能唯一解析 [[${raw}]]，保留原始链接。`); return original; }
        if (target.id !== row.entry.id) targets.add(target.id);
        return `[[${target.slug}${anchors.length ? '#' + anchors.join('#') : ''}|${labelParts.join('|') || raw}]]`;
      }), assetLink, (path, label) => /\.(?:pdf|png|jpe?g|webp)(?:#.*)?$/i.test(path) ? assetLink(path, label, false) : null);
      const metadata = { ...row.entry.metadata };
      if (typeof metadata.pdfUrl === 'string' && metadata.pdfUrl.trim()) {
        const path = metadata.pdfUrl.trim().replace(/^\[\[([^|\]]+)(?:\|[^\]]*)?\]\]$/, '$1');
        const asset = assetUrl(path); if (asset) metadata.pdfUrl = asset.url;
      }
      let previous = []; try { previous = JSON.parse(String(row.entry.metadata?.importRelations ?? '[]')); } catch { /* earlier malformed tracking is not trusted */ }
      for (const tracked of Array.isArray(previous) ? previous : []) { const current = store.get('relations', tracked?.id); if (current && current.sourceId === row.entry.id && current.targetId === tracked.targetId && current.type === tracked.type) store.remove('relations', current.id); }
      const relationType = store.get('relationTypes', 'references') ? 'references' : store.get('relationTypes', 'related') ? 'related' : null;
      const tracked = [];
      if (relationType) for (const targetId of targets) {
        if (store.all('relations').some(relation => relation.sourceId === row.entry.id && relation.targetId === targetId && relation.type === relationType)) continue;
        const relation = store.create('relations', { sourceId: row.entry.id, targetId, type: relationType }); tracked.push({ id: relation.id, targetId, type: relationType });
      }
      const updated = store.update('entries', row.entry.id, { body, metadata: { ...metadata, importRelations: JSON.stringify(tracked), importAssets: JSON.stringify([...usedAssets.values()]) } });
      store.update('entries', updated.id, { metadata: { ...updated.metadata, importSnapshot: entryDigest(updated) } });
    }
  });
  return { ...counts, entryIds: plan.rows.filter(row => row.action !== 'unchanged' && !(row.action === 'conflict' && decisions[row.name] === 'skip')).map(row => row.entry?.id || store.all('entries').find(entry => entry.metadata?.importSource === plan.sourceId && entry.metadata?.importPath === row.name)?.id).filter(Boolean), warnings: [...new Set(warnings)] };
}

/** Imports operate on private working copies while live rows stay published. */
export function draftImportStore(store) {
  if (typeof store.saveDraft !== 'function') return store;
  const removedRelations = new Set(), pendingRelations = [];
  const working = entry => store.getWorkspace?.(`draft:${entry.id}`)?.entry || entry;
  const isProtected = id => store.get('entries', id)?.status === 'published' || !!store.getWorkspace?.(`draft:${id}`);
  return {
    ...store,
    all: collection => collection === 'relations' ? [...store.all(collection).filter(item => !removedRelations.has(item.id)), ...pendingRelations] : store.all(collection).map(item => collection === 'entries' ? working(item) : item),
    get: (collection, id) => { if(collection==='relations'&&removedRelations.has(id))return null;const item = collection==='relations'?pendingRelations.find(row=>row.id===id)||store.get(collection,id):store.get(collection,id); return collection === 'entries' && item ? working(item) : item; },
    update(collection,id,input) {
      if (collection === 'entries' && isProtected(id)) {
        const current = working(store.get('entries',id));
        return store.saveDraft(id,{...current,...input,status:'draft'},{ }).entry;
      }
      return store.update(collection,id,input);
    },
    create(collection,input) {
      if (collection === 'relations' && isProtected(input.sourceId)) { const relation={id:randomUUID(),...input};pendingRelations.push(relation);return relation; }
      return store.create(collection,input);
    },
    remove(collection,id) {
      if (collection === 'relations' && isProtected(store.get(collection,id)?.sourceId || pendingRelations.find(row=>row.id===id)?.sourceId)) { removedRelations.add(id);const index=pendingRelations.findIndex(row=>row.id===id);if(index>=0)pendingRelations.splice(index,1);return; }
      return store.remove(collection,id);
    },
  };
}
