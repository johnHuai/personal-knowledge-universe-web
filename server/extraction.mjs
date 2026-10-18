import { createHash, randomUUID } from 'node:crypto';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkMath from 'remark-math';
import { fail } from './store.mjs';

const parser = unified().use(remarkParse).use(remarkMath);
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const labels = { definition: '定义', concept: '概念', theorem: '定理', lemma: '引理', proposition: '命题', corollary: '推论', conjecture: '猜想' };
const kinds = { 定义: 'definition', 概念: 'concept', 定理: 'theorem', 引理: 'lemma', 命题: 'proposition', 推论: 'corollary', 猜想: 'conjecture', definition: 'definition', concept: 'concept', theorem: 'theorem', lemma: 'lemma', proposition: 'proposition', corollary: 'corollary', conjecture: 'conjecture' };
const labelPattern = /^(?:\d+(?:\.\d+)*[.)、]?\s+)?(定义|概念|定理|引理|命题|推论|猜想|definition\b|concept\b|theorem\b|lemma\b|proposition\b|corollary\b|conjecture\b)(.*)$/iu;
const plain = node => node.type === 'inlineMath' ? `$${node.value}$` : node.type === 'text' || node.type === 'inlineCode' ? node.value : (node.children || []).map(plain).join('');
const normalized = value => String(value || '').normalize('NFKC').trim().toLocaleLowerCase();
const stableRows = rows => [...rows].sort((a, b) => {
  const left = a.id || `${a.type}:${a.sourceId}:${a.targetId}`, right = b.id || `${b.type}:${b.sourceId}:${b.targetId}`;
  return left < right ? -1 : left > right ? 1 : 0;
});
const currentEntries = store => stableRows(store.all('entries').map(entry => store.getWorkspace(`draft:${entry.id}`)?.entry || entry));
const engine = Object.freeze({ id: 'markdown-rules', version: '1', aiAvailable: false });

function label(value, fallback) {
  const match = value.trim().match(labelPattern);
  if (!match) return null;
  const type = kinds[match[1].toLowerCase()];
  // A label must look structural; ordinary prose such as “定理告诉我们” is not a heading label.
  if (match[2] && !/^[\s:：.。\d（(\[【—–-]/u.test(match[2])) return null;
  const name = match[2].replace(/^[\s:：.。—–-]+/u, '').replace(/^\d+(?:\.\d+)*[.)、]?\s*/u, '').replace(/^[\s:：（(\[【]+/u, '').replace(/[）)\]】\s]+$/u, '').trim();
  return { type, title: (name || `${fallback} · ${labels[type]}`).slice(0, 250), label: value.trim() };
}

/** Pure provider contract. Future AI providers can return these candidates, but cannot persist or publish. */
export const extractionProviders = Object.freeze({
  'markdown-rules': Object.freeze({ ...engine, extract: extractMarkdown }),
});

export function extractMarkdown(source) {
  const body = source.body || '', tree = parser.parse(body), nodes = tree.children, markers = [];
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]; let parsed, callout = false;
    if (node.type === 'heading') parsed = label(plain(node), source.title);
    if (node.type === 'paragraph' && node.children?.[0]?.type === 'strong') parsed = label(plain(node.children[0]), source.title);
    if (node.type === 'blockquote') {
      const first = node.children?.[0];
      const header = first?.type === 'paragraph' ? plain(first).split('\n')[0].match(/^\[!([^\]]+)\][+-]?\s*(.*)$/u) : null;
      const type = header && kinds[header[1].toLowerCase()];
      if (type) { parsed = { type, title: (header[2].trim() || `${source.title} · ${labels[type]}`).slice(0, 250), label: header[0] }; callout = true; }
    }
    if (parsed) markers.push({ ...parsed, index, node, callout });
  }
  const occurrences = new Map();
  return markers.map((marker, position) => {
    const next = markers[position + 1];
    let endIndex = marker.callout ? marker.index + 1 : next?.index ?? nodes.length;
    if (!marker.callout) for (let i = marker.index + 1; i < endIndex; i++) {
      const node = nodes[i];
      if (node.type === 'heading' && (marker.node.type !== 'heading' || node.depth <= marker.node.depth) && !/^(证明|证|proof)(?:$|[\s:：])/iu.test(plain(node))) { endIndex = i; break; }
    }
    const last = nodes[Math.max(marker.index, endIndex - 1)];
    const fragment = body.slice(marker.node.position.start.offset, last.position.end.offset).trim();
    const signature = `${source.id}:${marker.type}:${normalized(marker.label)}`;
    const occurrence = occurrences.get(signature) || 0; occurrences.set(signature, occurrence + 1);
    const key = hash(`${signature}:${occurrence}`);
    return { id: `extract-${key.slice(0, 32)}`, key, sourceId: source.id, sourceTitle: source.title, sourceSlug: source.slug, title: marker.title, type: marker.type, body: fragment, startLine: marker.node.position.start.line, endLine: last.position.end.line, domainId: source.domainId, fingerprint: hash([marker.type, marker.title, fragment, source.domainId]), warnings: [] };
  });
}

// Read links only from Markdown text nodes. Fenced code, inline code, math and HTML are not evidence.
function references(body) {
  const links = [], explicit = [];
  const mathTokens = new Map();
  let mathPrefix = '\u0000math:';
  while (body.includes(mathPrefix)) mathPrefix += ':';
  const readable = node => {
    // Keep formulas opaque until a surrounding wiki link has been recognized.
    // This preserves mathematical names without treating links inside formulas as evidence.
    if (node.type === 'inlineMath') {
      const token = `${mathPrefix}${mathTokens.size}\u0000`;
      mathTokens.set(token, `$${node.value}$`);
      return token;
    }
    return ['code', 'inlineCode', 'math', 'html'].includes(node.type) ? '' : node.type === 'text' ? node.value : (node.children || []).map(readable).join('');
  };
  function walk(node, prerequisite = false) {
    if (['code', 'inlineCode', 'math', 'inlineMath', 'html'].includes(node.type)) return;
    if (node.type === 'paragraph') {
      const marker = /^(?:先修(?:知识|要求)?|前置(?:知识|要求)?|依赖|prerequisites?|depends\s+on)\s*[:：]/iu;
      for (const line of readable(node).split('\n')) for (const match of line.matchAll(/(?<!!)\[\[([^\]\n]+)\]\]/gu)) {
        const target = match[1].split('|')[0].split('#')[0].trim().replace(/\.md$/iu, '').replace(/\u0000[^\u0000]+\u0000/gu, token => mathTokens.get(token) ?? token);
        if (target) (prerequisite || marker.test(line.trim()) ? explicit : links).push(target);
      }
      return;
    }
    let sectionPrerequisite = prerequisite;
    for (const child of node.children || []) {
      if (child.type === 'heading') sectionPrerequisite = /^(先修(?:知识|要求)?|前置(?:知识|要求)?|依赖|prerequisites?|depends\s+on)\s*[:：]?$/iu.test(plain(child).trim());
      walk(child, sectionPrerequisite);
    }
  }
  walk(parser.parse(body));
  return { related: [...new Set(links)], prerequisite: [...new Set(explicit)] };
}

function inputOptions(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.sourceIds) || !input.sourceIds.length || input.sourceIds.length > 100 || input.sourceIds.some(id => typeof id !== 'string' || !id || id.length > 120)) fail('请选择 1–100 篇原始笔记。');
  if (input.candidateIds !== undefined && (!Array.isArray(input.candidateIds) || input.candidateIds.length > 500 || input.candidateIds.some(id => typeof id !== 'string' || id.length > 120))) fail('提取条目选择无效，最多选择 500 项。');
  if (input.generateRoadmap !== undefined && typeof input.generateRoadmap !== 'boolean') fail('路线选项无效。');
  if (input.roadmapTitle !== undefined && (typeof input.roadmapTitle !== 'string' || input.roadmapTitle.length > 250)) fail('路线标题最多 250 个字符。');
  return { sourceIds: [...new Set(input.sourceIds)], candidateIds: input.candidateIds === undefined ? undefined : [...new Set(input.candidateIds)], generateRoadmap: input.generateRoadmap !== false, roadmapTitle: input.roadmapTitle?.trim() || '' };
}

function planRoadmap(items, relations) {
  const byId = new Map(items.map(item => [item.id, item]));
  const pending = new Map(items.map(item => [item.id, new Set()]));
  for (const edge of relations) if (edge.type === 'prerequisite' && byId.has(edge.sourceId) && byId.has(edge.targetId)) pending.get(edge.sourceId).add(edge.targetId);
  const hasDependencies = [...pending.values()].some(set => set.size), ordered = [];
  while (pending.size) {
    const ready = items.filter(item => pending.has(item.id) && !pending.get(item.id).size);
    if (!ready.length) return { ordered: items, mode: 'reading-order', warnings: ['先修关系存在循环；以下仅按原笔记与章节排序，请先在图谱中修正循环，不能将此顺序当作已验证的学习依赖。'] };
    for (const item of ready) { ordered.push(item); pending.delete(item.id); for (const deps of pending.values()) deps.delete(item.id); }
  }
  return { ordered, mode: hasDependencies ? 'prerequisites' : 'reading-order', warnings: hasDependencies ? ['路线只遵循明确标注的先修关系；未标注的部分按所选笔记与章节排序，仍需人工调整。'] : ['未发现明确的先修关系；这是按所选笔记与章节生成的建议阅读顺序，不是自动证明的知识依赖。'] };
}

export function previewExtraction(store, input) {
  const options = inputOptions(input), entries = currentEntries(store), byId = new Map(entries.map(entry => [entry.id, entry]));
  const storedRelations = stableRows(store.all('relations'));
  const sources = options.sourceIds.map(id => {
    const entry = byId.get(id); if (!entry) fail('所选笔记已不存在，请重新选择。', 404);
    if (!['note', 'article'].includes(entry.type) || entry.metadata?.internalExtractionKey) fail('请仅选择原始笔记或文章，不能再次提取已生成的知识条目。');
    return entry;
  });
  if (sources.reduce((sum, entry) => sum + entry.body.length, 0) > 5_000_000) fail('本次笔记正文超过 500 万字符，请分批提取。', 413);
  const warnings = [], candidates = sources.flatMap(extractMarkdown);
  if (candidates.length > 500) fail('本次识别超过 500 个知识条目，请减少笔记数量后分批提取。', 413);
  const selected = new Set(options.candidateIds ?? candidates.map(candidate => candidate.id));
  if ([...selected].some(id => !candidates.some(candidate => candidate.id === id))) fail('选择的提取条目已变化，请重新预览。', 409);
  const existingByKey = new Map();
  for (const entry of entries) if (entry.metadata?.internalExtractionKey) {
    const list = existingByKey.get(entry.metadata.internalExtractionKey) || []; list.push(entry); existingByKey.set(entry.metadata.internalExtractionKey, list);
  }
  for (const candidate of candidates) {
    const matches = existingByKey.get(candidate.key) || [], existing = matches[0];
    candidate.status = !existing ? 'new' : existing.metadata.internalExtractionHash === candidate.fingerprint ? 'existing' : 'changed';
    candidate.selected = selected.has(candidate.id);
    if (existing) {
      candidate.existingEntryId = existing.id;
      if (candidate.status === 'changed') candidate.warnings.push('原笔记中的此段已改变，本次跳过；请对照原文手动更新已有知识条目。');
      if (existing.body !== candidate.body || existing.title !== candidate.title) candidate.warnings.push('已有条目与提取内容不同，将保留已有内容，不覆盖你的编辑。');
      if (matches.length > 1) { candidate.status = 'changed'; candidate.warnings.push('发现多个相同来源的条目，请先手工整理，本次跳过。'); }
    }
  }
  for (const source of sources) if (!candidates.some(candidate => candidate.sourceId === source.id)) warnings.push(`《${source.title}》没有识别到定义、概念或定理标签；原笔记仍可进入路线。`);
  const currentKeys = new Set(candidates.map(candidate => candidate.key));
  for (const entry of entries) if (options.sourceIds.includes(entry.metadata?.internalExtractionSourceId) && entry.metadata?.internalExtractionKey && !currentKeys.has(entry.metadata.internalExtractionKey)) warnings.push(`已有提取条目《${entry.title}》在当前原笔记中未匹配到同名标签，可能已改名或删除；请检查是否与新候选重复，本次保留已有条目。`);
  const active = candidates.filter(candidate => candidate.selected && candidate.status !== 'changed');
  const effectiveId = candidate => candidate.existingEntryId || candidate.id;
  const lookup = new Map();
  function addLookup(name, id) { const key = normalized(name); if (!key) return; if (!lookup.has(key)) lookup.set(key, new Set()); lookup.get(key).add(id); }
  for (const entry of entries) { addLookup(entry.title, entry.id); addLookup(entry.slug, entry.id); for (const alias of String(entry.metadata?.aliases || '').split(/[\n,，]/u)) addLookup(alias, entry.id); }
  for (const candidate of active) addLookup(candidate.title, effectiveId(candidate));
  const relations = [], seen = new Set();
  function edge(sourceId, targetId, type, evidence) {
    const key = `${sourceId}:${targetId}:${type}`;
    if (sourceId !== targetId && !seen.has(key)) { seen.add(key); relations.push({ sourceId, targetId, type, evidence }); }
  }
  for (const candidate of active) edge(candidate.sourceId, effectiveId(candidate), 'contains', '原笔记中的标题或定理块');
  const scanItems = [...sources, ...active.map(candidate => candidate.existingEntryId ? byId.get(candidate.existingEntryId) : ({ ...candidate, id: effectiveId(candidate) }))];
  for (const item of scanItems) {
    const refs = references(item.body);
    // Entry-level explicit prerequisites are optional metadata and never inferred from co-occurrence.
    for (const name of String(item.metadata?.prerequisites || '').split(/[\n,，]/u).map(value => value.trim()).filter(Boolean)) refs.prerequisite.push(name.replace(/^\[\[|\]\]$/gu, ''));
    for (const type of ['related', 'prerequisite']) for (const name of refs[type]) {
      const matches = lookup.get(normalized(name));
      if (!matches?.size) { warnings.push(`《${item.title}》中的${type === 'prerequisite' ? '先修' : '双链'}“${name}”尚未匹配到条目，请检查名称或勾选相应提取条目。`); continue; }
      if (matches.size > 1) { warnings.push(`“${name}”匹配多个条目，本次不自动连线；请改用唯一的条目地址。`); continue; }
      edge(item.id, [...matches][0], type, type === 'prerequisite' ? '明确标注的先修要求' : 'Markdown 双链');
    }
  }
  // Leave room below the cloud RPC's 2,000-change limit for types and roadmap records.
  // Counting all preview relations is deliberately conservative, including existing edges.
  const estimatedChanges = active.filter(candidate => !candidate.existingEntryId).length + relations.length + 12;
  if (estimatedChanges > 1900) fail('本次提取的知识条目与关系较多，超过单批 1900 项写入预算；请减少来源笔记或勾选条目后分批提取。', 413);
  let roadmap = null;
  if (options.generateRoadmap) {
    const items = sources.flatMap(source => [{ id: source.id, title: source.title, entryId: source.id }, ...active.filter(candidate => candidate.sourceId === source.id).map(candidate => ({ id: effectiveId(candidate), title: candidate.existingEntryId ? byId.get(candidate.existingEntryId).title : candidate.title, candidateId: candidate.id, ...(candidate.existingEntryId ? { entryId: candidate.existingEntryId } : {}) }))]);
    const itemIds = new Set(items.map(item => item.id));
    const allRelations = stableRows([...storedRelations, ...relations]);
    for (let i = 0; i < items.length; i++) for (const relation of allRelations) if (relation.type === 'prerequisite' && relation.sourceId === items[i].id && !itemIds.has(relation.targetId)) {
      const entry = byId.get(relation.targetId); if (!entry) continue;
      itemIds.add(entry.id); items.push({ id: entry.id, title: entry.title, entryId: entry.id });
      warnings.push(`路线已补入明确先修条目《${entry.title}》。`);
      if (items.length > 200) fail('路线包含超过 200 个步骤（含先修条目），请缩小选择范围或关闭生成路线。', 413);
    }
    if (items.length > 200) fail('路线最多支持 200 个步骤，请减少提取选择或关闭生成路线。', 413);
    const plan = planRoadmap(items, allRelations);
    roadmap = { title: options.roadmapTitle || `${sources[0].title.slice(0, 210)} · 学习路线`, domainId: sources[0].domainId, mode: plan.mode, steps: plan.ordered.map(({ id, ...step }) => step), warnings: plan.warnings };
    if (new Set(sources.map(source => source.domainId)).size > 1) roadmap.warnings.push('这是跨领域路线，默认归入第一篇笔记的领域，可在路线编辑器中修改。');
  }
  const token = hash({ engine, options, entries, relations: storedRelations, roadmaps: stableRows(store.all('roadmaps')), contentTypes: stableRows(store.all('contentTypes')), relationTypes: stableRows(store.all('relationTypes')), domains: stableRows(store.all('domains')) });
  const preview = { token, engine, sources: sources.map(({ id, title, slug }) => ({ id, title, slug })), candidates, relations, roadmap, warnings: [...new Set(warnings)], selectedIds: [...selected] };
  if (Buffer.byteLength(JSON.stringify(preview)) > 3_500_000) fail('提取预览内容过大，请减少笔记数量后分批提取。', 413);
  return preview;
}

export function confirmExtraction(store, input) {
  return store.transaction(() => {
    if (typeof input?.token !== 'string' || !/^[a-f\d]{64}$/u.test(input.token)) fail('请先预览提取结果。');
    const preview = previewExtraction(store, input);
    if (input.token !== preview.token) fail('笔记、知识条目或关系已更新，请重新预览后再确认。', 409);
    const result = { createdEntryIds: [], reusedEntryIds: [], createdRelationIds: [], roadmapId: null, warnings: [...preview.warnings] };
    const mapping = new Map();
    for (const candidate of preview.candidates.filter(item => item.selected)) {
      if (candidate.status === 'changed') { result.warnings.push(`已跳过发生变化的条目《${candidate.title}》，请手动核对。`); continue; }
      if (candidate.existingEntryId) { mapping.set(candidate.id, candidate.existingEntryId); result.reusedEntryIds.push(candidate.existingEntryId); continue; }
      if (!store.get('contentTypes', candidate.type)) store.create('contentTypes', { id: candidate.type, label: labels[candidate.type], description: '从笔记中提取并可独立编辑的知识条目', fields: [] });
      const entry = store.create('entries', { slug: `knowledge-${randomUUID()}`, title: candidate.title, type: candidate.type, domainId: candidate.domainId, body: candidate.body, status: 'draft', visibility: 'private', metadata: { internalExtractionKey: candidate.key, internalExtractionHash: candidate.fingerprint, internalExtractionSourceId: candidate.sourceId, internalExtractionStartLine: candidate.startLine, internalExtractionEndLine: candidate.endLine, internalExtractionEngine: `${engine.id}@${engine.version}` } });
      mapping.set(candidate.id, entry.id); result.createdEntryIds.push(entry.id);
    }
    for (const relation of preview.relations) {
      const sourceId = mapping.get(relation.sourceId) || relation.sourceId, targetId = mapping.get(relation.targetId) || relation.targetId;
      if (!store.get('entries', sourceId) || !store.get('entries', targetId)) fail('提取结果中的关系端点已失效，请重新预览。', 409);
      if (!store.get('relationTypes', relation.type)) store.create('relationTypes', { id: relation.type, label: { contains: '包含', related: '相关', prerequisite: '先修' }[relation.type] });
      if (store.all('relations').some(item => item.sourceId === sourceId && item.targetId === targetId && item.type === relation.type)) continue;
      result.createdRelationIds.push(store.create('relations', { sourceId, targetId, type: relation.type }).id);
    }
    if (preview.roadmap) {
      const steps = preview.roadmap.steps.map(step => ({ id: randomUUID(), title: step.title, entryId: step.entryId || mapping.get(step.candidateId), completed: false }));
      const signature = hash([preview.roadmap.title, preview.roadmap.domainId, steps.map(step => step.entryId)]);
      const oldId = store.getWorkspace(`extraction-roadmap:${signature}`)?.roadmapId;
      if (oldId && store.get('roadmaps', oldId)) { result.roadmapId = oldId; result.warnings.push('已复用此前生成的路线，保留你对路线的编辑。'); }
      else {
        const roadmap = store.create('roadmaps', { title: preview.roadmap.title, domainId: preview.roadmap.domainId, description: `${preview.roadmap.mode === 'prerequisites' ? '基于明确先修关系生成' : '建议阅读顺序'}。${preview.roadmap.warnings.join(' ')}`.slice(0, 2000), visibility: 'private', steps });
        store.setWorkspace(`extraction-roadmap:${signature}`, { roadmapId: roadmap.id }); result.roadmapId = roadmap.id;
      }
    }
    return result;
  });
}
