import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, GitBranch, Network, ScanText } from 'lucide-react';
import type { Entry, UniverseData } from '@universe/knowledge';
import { mutate } from '@universe/knowledge/api';
import Markdown from '@universe/ui/markdown';
import type { PanelProps } from './workbench';
import { domainLabel } from './workbench';
import './extraction.css';

interface Candidate {
  id: string; sourceId: string; sourceTitle: string; sourceSlug: string;
  title: string; type: string; body: string; startLine: number; endLine: number; domainId: string;
  status: 'new' | 'existing' | 'changed'; existingEntryId?: string; warnings: string[]; selected: boolean;
}
interface ExtractionInput { sourceIds: string[]; candidateIds?: string[]; generateRoadmap: boolean; roadmapTitle: string }
interface Preview {
  token: string; engine: { id: string; version: string; aiAvailable: boolean };
  sources: { id: string; title: string; slug: string }[]; candidates: Candidate[];
  relations: { sourceId: string; targetId: string; type: string; evidence: string }[];
  roadmap: null | { title: string; domainId: string; mode: 'prerequisites' | 'reading-order'; steps: { candidateId?: string; entryId?: string; title: string }[]; warnings: string[] };
  warnings: string[]; selectedIds: string[];
}
interface Result { createdEntryIds: string[]; reusedEntryIds: string[]; createdRelationIds: string[]; roadmapId: string | null; warnings: string[] }
const labels: Record<string, string> = { definition: '定义', concept: '概念', theorem: '定理', lemma: '引理', proposition: '命题', corollary: '推论', conjecture: '猜想', problem: '问题' };
const pageSize = 20;
const eligible = (entry: Entry) => ['note', 'article'].includes(entry.type) && !Object.keys(entry.metadata || {}).some(key => key.startsWith('internalExtraction'));

function Pager({ page, count, onChange, name }: { page: number; count: number; onChange: (page: number) => void; name: string }) {
  if (count <= pageSize) return null;
  return <nav className="extraction-pager" aria-label={name}><button className="button" disabled={!page} onClick={() => onChange(page - 1)}>上一页</button><span>{page + 1} / {Math.ceil(count / pageSize)}</span><button className="button" disabled={(page + 1) * pageSize >= count} onClick={() => onChange(page + 1)}>下一页</button></nav>;
}
function Snippet({ candidate, data }: { candidate: Candidate; data: UniverseData }) {
  const [open, setOpen] = useState(false);
  return <details className="extraction-snippet" onToggle={event => setOpen(event.currentTarget.open)}><summary>查看原文片段</summary>{open && <Markdown content={candidate.body} entries={data.entries} macros={data.site?.mathMacros} aliases={data.aliases?.entries} />}</details>;
}

export default function ExtractionPanel({ data, run, busy, initialEntryIds = [], onEdit, onNavigate }: PanelProps & {
  initialEntryIds?: string[]; onEdit: (id: string) => void;
  onNavigate: (section: 'nodes' | 'graph' | 'roadmaps' | 'publish' | 'integrations') => void;
}) {
  const sources = useMemo(() => {
    const drafts = new Map((data.workspace || []).map(row => [row.id, (row.value as { entry?: Entry })?.entry]));
    return data.entries.map(entry => drafts.get(`draft:${entry.id}`) || entry).filter(eligible).sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }));
  }, [data.entries, data.workspace]);
  const [sourceIds, setSourceIds] = useState(() => initialEntryIds.filter(id => sources.some(entry => entry.id === id)));
  const [query, setQuery] = useState(''); const [domainId, setDomainId] = useState('');
  const [sourcePage, setSourcePage] = useState(0); const [candidatePage, setCandidatePage] = useState(0); const [relationPage, setRelationPage] = useState(0);
  const [generateRoadmap, setGenerateRoadmap] = useState(true); const [roadmapTitle, setRoadmapTitle] = useState('');
  const [candidateIds, setCandidateIds] = useState<string[]>([]); const [preview, setPreview] = useState<Preview | null>(null);
  const [previewInput, setPreviewInput] = useState<ExtractionInput | null>(null); const [dirty, setDirty] = useState(false);
  const [working, setWorking] = useState(false); const [error, setError] = useState(''); const [result, setResult] = useState<Result | null>(null);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  const filtered = useMemo(() => {
    const domains = new Set(domainId ? [domainId] : []);
    for (let changed = true; changed;) { changed = false; for (const domain of data.domains) if (domain.parentId && domains.has(domain.parentId) && !domains.has(domain.id)) { domains.add(domain.id); changed = true; } }
    return sources.filter(entry => (!domainId || domains.has(entry.domainId)) && `${entry.title} ${entry.tags.join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  }, [sources, domainId, query, data.domains]);
  const names = useMemo(() => new Map([...data.entries.map(entry => [entry.id, entry.title] as const), ...(preview?.candidates.map(item => [item.id, item.title] as const) || [])]), [data.entries, preview]);
  const locked = busy || working;
  const selectedCandidates = preview?.candidates.filter(candidate => candidateIds.includes(candidate.id)) || [];
  function changeSources(ids: string[]) { generation.current++; setSourceIds(ids); setPreview(null); setPreviewInput(null); setResult(null); setCandidateIds([]); setDirty(false); setError(''); }
  function changeCandidates(ids: string[]) { setCandidateIds(ids); setDirty(true); setError(''); }
  async function analyze(refresh = false) {
    const scope = ++generation.current;
    const input: ExtractionInput = { sourceIds, generateRoadmap, roadmapTitle, ...(refresh ? { candidateIds } : {}) };
    setWorking(true); setError(''); setResult(null);
    try {
      const next = await mutate<Preview>('/workbench/extraction/preview', 'POST', input);
      if (scope !== generation.current) return;
      setPreview(next); setPreviewInput(input); setCandidateIds(next.selectedIds); setCandidatePage(0); setRelationPage(0); setDirty(false);
    } catch (error) { if (scope === generation.current) setError(error instanceof Error ? error.message : '分析失败，请重试。'); }
    finally { if (scope === generation.current) setWorking(false); }
  }
  async function confirm() {
    if (!preview || !previewInput || dirty) return;
    const scope = ++generation.current;
    setWorking(true); setError('');
    let completed: Result | null = null;
    const saved = await run(async () => {
      try { completed = await mutate<Result>('/workbench/extraction/confirm', 'POST', { ...previewInput, token: preview.token }); }
      catch (error) { if (scope === generation.current) { setDirty(true); setError(error instanceof Error ? error.message : '保存失败，请重新分析。'); } throw error; }
    }, '提取结果已保存为私有草稿。原笔记保持完整，公开发布仍由你决定。');
    if (scope === generation.current) { setWorking(false); if (completed) { setResult(completed); setPreview(null); setPreviewInput(null); setDirty(false); } else if (!saved) setError(previous => previous || '保存未完成，请重新分析后重试。'); }
  }
  return <div className="extraction-panel">
    <div className="studio-panel-title"><div><span className="eyebrow">FROM NOTES TO KNOWLEDGE</span><h2>知识提取</h2></div><ScanText size={26} strokeWidth={1.3} /></div>
    <p className="studio-intro">把笔记中的定义、概念与定理整理成独立条目，再连接成图谱与学习路线。先预览、后保存，原笔记完整保留。</p>
    <details className="studio-card extraction-help"><summary>支持哪些格式？如何生成学习路线？</summary><p>识别中文与英文的 Markdown 标题、加粗标记和 Obsidian 定理块；代码示例不会被当作知识。普通自然语言中未标记的定理可能无法识别。</p><pre>{'## 定义：度量\n设 d 满足非负性、对称性和三角不等式。\n\n## 定理：三角不等式的应用\n前置知识：[[度量]]\n这里写完整的条件与结论。\n\n> [!concept] 开集\n> 这里写概念的解释。'}</pre><p>双链用于建立联系；明确的“前置知识”及已有先修关系用于排序。没有足够先修关系时生成“建议阅读顺序”，可以在学习路线中调整。规则不会验证定理、证明或先修关系的正确性。</p><p>当前使用本地规则引擎，不需要 AI 账号，不向 AI 服务发送笔记。已预留增强接口；此版本尚未启用 AI 识别。</p><a className="studio-reference-link" href="/guides/knowledge-extraction.md" download>下载知识提取使用说明</a></details>
    {error && <p role="alert" className="studio-alert">{error}</p>}
    {result && <section className="studio-card extraction-result" role="status"><h3><Check size={18} />提取结果已保存</h3><p>新增 {result.createdEntryIds.length} 个知识条目，复用 {result.reusedEntryIds.length} 个已有条目，建立 {result.createdRelationIds.length} 条关系{result.roadmapId ? '，生成 1 条私有学习路线' : ''}。</p><p className="studio-help">在知识节点中检查和修改条目；需要对外展示时，进入发布中心选择范围并发布。学习路线可在路线编辑器中调整顺序与可见性。</p>{result.warnings.length > 0 && <ul>{result.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>}<div className="studio-actions"><button className="button" onClick={() => onNavigate('nodes')}><BookOpen size={15} />检查知识条目</button><button className="button" onClick={() => onNavigate('graph')}><Network size={15} />查看知识图谱</button>{result.roadmapId && <button className="button" onClick={() => onNavigate('roadmaps')}><GitBranch size={15} />编辑学习路线</button>}<button className="button" onClick={() => onNavigate('publish')}>前往发布中心</button></div></section>}
    <fieldset disabled={locked} className="extraction-fieldset">
      <section className="studio-card"><h3>1 · 选择来源笔记</h3><p className="studio-help">使用网站里最新保存的工作版本，支持已发布笔记与草稿。每批最多 100 篇；大型知识库可以分批整理，再选择同一领域生成路线。</p>
        <div className="studio-toolbar"><input aria-label="筛选来源笔记" placeholder="搜索笔记标题或标签…" value={query} onChange={event => { setQuery(event.target.value); setSourcePage(0); }} /><select aria-label="提取领域" value={domainId} onChange={event => { setDomainId(event.target.value); setSourcePage(0); }}><option value="">全部领域及子领域</option>{data.domains.map(domain => <option key={domain.id} value={domain.id}>{domainLabel(data, domain.id)}</option>)}</select></div>
        <div className="studio-actions"><button className="button" onClick={() => changeSources([...new Set([...sourceIds, ...filtered.map(entry => entry.id)])])}>全选当前筛选</button><button className="button" onClick={() => changeSources([])}>清空选择</button><span className="studio-help">已选 {sourceIds.length} 篇 · 当前筛选 {filtered.length} 篇</span></div>
        <div className="extraction-sources">{filtered.slice(sourcePage * pageSize, (sourcePage + 1) * pageSize).map(entry => <label key={entry.id} className="extraction-source"><input type="checkbox" aria-label={`提取来源 ${entry.title}`} checked={sourceIds.includes(entry.id)} onChange={event => changeSources(event.target.checked ? [...sourceIds, entry.id] : sourceIds.filter(id => id !== entry.id))} /><span><strong>{entry.title}</strong><small>{domainLabel(data, entry.domainId)} · {entry.status === 'draft' ? '草稿' : '已发布'}</small></span></label>)}</div>
        {!filtered.length && <p className="studio-empty">没有符合筛选的笔记。可先导入 Markdown，或把内容类型设为“笔记”或“文章”。</p>}
        <Pager page={sourcePage} count={filtered.length} onChange={setSourcePage} name="来源笔记翻页" />
        {sourceIds.length > 100 && <p className="studio-alert">所选超过 100 篇，请按领域或标题筛选后分批处理。</p>}
        <div className="studio-form-grid extraction-roadmap-options"><label className="studio-checkbox"><input type="checkbox" checked={generateRoadmap} aria-label="同时生成学习路线" onChange={event => { setGenerateRoadmap(event.target.checked); setDirty(Boolean(preview)); }} />同时生成学习路线</label>{generateRoadmap && <label className="studio-field"><span>路线名称（留空自动命名）</span><input aria-label="路线名称" maxLength={200} value={roadmapTitle} onChange={event => { setRoadmapTitle(event.target.value); setDirty(Boolean(preview)); }} placeholder="例如：数学分析 · 第一轮学习" /></label>}</div>
        <button className="button button-primary" disabled={!sourceIds.length || sourceIds.length > 100} onClick={() => void analyze(false)}>{working ? '正在分析…' : '分析所选笔记'}</button>
      </section>
      {preview && <>
        <section className="studio-card"><h3>2 · 检查知识条目</h3><p className="studio-help">识别 {preview.candidates.length} 项，当前选择 {candidateIds.length} 项。新增条目保存为私有草稿；已有条目保留你的编辑，不会被扫描结果覆盖。</p>
          {preview.warnings.length > 0 && <div className="studio-alert"><ul>{preview.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul></div>}
          <div className="studio-actions"><button className="button" onClick={() => changeCandidates(preview.candidates.map(candidate => candidate.id))}>选择全部条目</button><button className="button" onClick={() => changeCandidates([])}>取消全部条目</button></div>
          {!preview.candidates.length && <p className="studio-empty">没有识别到带有类型标记的知识块。可以参考上方格式整理原笔记后再试；仍可依据来源笔记生成建议阅读顺序。</p>}
          {preview.candidates.slice(candidatePage * pageSize, (candidatePage + 1) * pageSize).map(candidate => <article className="extraction-candidate" key={candidate.id}><div className="extraction-candidate-heading"><label className="studio-checkbox"><input type="checkbox" aria-label={`提取条目 ${candidate.title}`} checked={candidateIds.includes(candidate.id)} onChange={event => changeCandidates(event.target.checked ? [...candidateIds, candidate.id] : candidateIds.filter(id => id !== candidate.id))} /><strong>{candidate.title}</strong></label><span className="studio-pill">{labels[candidate.type] || candidate.type} · {candidate.status === 'new' ? '新建私有草稿' : candidate.status === 'changed' ? '来源已变动 · 保留已有条目' : '已有条目 · 复用'}</span></div><p className="studio-help">来源：{candidate.sourceTitle} · 第 {candidate.startLine}–{candidate.endLine} 行</p>{candidate.warnings.map((warning, i) => <p key={i} className="studio-alert">{warning}</p>)}<Snippet candidate={candidate} data={data} />{candidate.existingEntryId && <button className="studio-text-button" onClick={() => onEdit(candidate.existingEntryId!)}>查看已有条目</button>}</article>)}
          <Pager page={candidatePage} count={preview.candidates.length} onChange={setCandidatePage} name="提取条目翻页" />
        </section>
        <section className="studio-card"><h3>3 · 检查图谱与路线</h3>
          {dirty ? <div className="studio-notice">选择或路线设置已改变，请更新预览后保存。<button className="button" onClick={() => void analyze(true)}>更新关系与路线预览</button></div> : <>
            <p className="studio-help">包含关系连接原笔记与知识条目；相关关系来自双链；先修关系来自明确标记或已有关系。A → B（先修）表示学习 A 前需要 B。</p>
            <details className="extraction-relations"><summary>查看 {preview.relations.length} 条图谱关系</summary><ul>{preview.relations.slice(relationPage * pageSize, (relationPage + 1) * pageSize).map((relation, i) => <li key={i}><strong>{names.get(relation.sourceId) || relation.sourceId}</strong><span>{relation.type === 'contains' ? '包含' : relation.type === 'prerequisite' ? '先修要求 →' : data.relationTypes.find(type => type.id === relation.type)?.label || relation.type} {relation.type !== 'prerequisite' && '→'}</span><strong>{names.get(relation.targetId) || relation.targetId}</strong><small>{relation.evidence}</small></li>)}</ul><Pager page={relationPage} count={preview.relations.length} onChange={setRelationPage} name="知识关系翻页" /></details>
            {preview.roadmap && <div className="extraction-roadmap"><h4>{preview.roadmap.title}</h4><p className="studio-help">{preview.roadmap.mode === 'prerequisites' ? '按已知先修关系排序；没有确定关系的部分仍是建议顺序。' : '建议阅读顺序，依据笔记与知识块的排列，不代表已验证的先修依赖。'} · {preview.roadmap.steps.length} 步 · 私有</p>{preview.roadmap.warnings.map((warning, i) => <p key={i} className="studio-alert">{warning}</p>)}<ol>{preview.roadmap.steps.map((step, i) => <li key={i}>{step.title}</li>)}</ol></div>}
            <p className="studio-help">本次新增 {selectedCandidates.filter(candidate => candidate.status === 'new').length} 项，复用 {selectedCandidates.filter(candidate => candidate.status === 'existing').length} 项，跳过来源已变化的 {selectedCandidates.filter(candidate => candidate.status === 'changed').length} 项。保存不改变原笔记，也不会自动公开任何新条目。</p>
            <button className="button button-primary" onClick={() => void confirm()}>{working ? '正在保存…' : '保存提取结果'}</button>
          </>}
        </section>
      </>}
    </fieldset>
  </div>;
}
