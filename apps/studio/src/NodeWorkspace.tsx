import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { FileText, Plus, Save, Star, Pin, Trash2, X } from 'lucide-react';
import type { Entry } from '@universe/knowledge';
import { mutate, request } from '@universe/knowledge/api';
import MarkdownEditor from './MarkdownEditor';
import AcademicFields, { CustomFields } from './AcademicFields';
import { RenameImpact } from './KnowledgeTools';
import { Diff, Field, domainLabel, slugify } from './workbench';
import type { PanelProps, Preferences, WorkEntry } from './workbench';

const recoveryKey = 'universe:editing-recovery:v3';
export default function NodeWorkspace({ data, run, busy, onDraftSaved, initialEntryId, importedIds }: PanelProps & { initialEntryId?: string | null; importedIds?: string[] }) {
  const workingEntries = useMemo(() => {
    const drafts = new Map((data.workspace || []).map(row => [row.id, (row.value as { entry?: Entry })?.entry]));
    return data.entries.map(entry => drafts.get(`draft:${entry.id}`) || entry);
  }, [data.entries, data.workspace]);
  const blank = (): Entry => ({ id: '', slug: '', title: '', summary: '', body: '', type: data.contentTypes.some(type => type.id === 'note') ? 'note' : data.contentTypes[0]?.id || '', domainId: data.domains[0]?.id || '', tags: [], maturity: 'seed', status: 'draft', visibility: 'private', featured: false, createdAt: '', updatedAt: '', url: '', metadata: {}, level: 'undergraduate' });
  const [draft, setDraft] = useState<Entry>(blank); const [open, setOpen] = useState(false); const [work, setWork] = useState<WorkEntry | null>(null);
  const [saveState, setSaveState] = useState(''); const [error, setError] = useState(''); const [saving, setSaving] = useState(false); const [loading, setLoading] = useState(false); const [tick, setTick] = useState(0);
  const [recovery, setRecovery] = useState<Entry | null>(null); const [historyId, setHistoryId] = useState(''); const [historyLoaded, setHistoryLoaded] = useState(false);
  const version = useRef(0); const baseline = useRef<Entry | null>(null); const current = useRef(draft); current.current = draft;
  const epoch = useRef(0); const active = useRef(open); active.current = open; const inFlight = useRef<Promise<boolean> | null>(null);
  const recoverySlot = useRef(`${recoveryKey}:new-${crypto.randomUUID()}`);
  const recoverySource = useRef(recoveryKey);
  const [search, setSearch] = useState(''); const [typeFilter, setTypeFilter] = useState(''); const [domainFilter, setDomainFilter] = useState(''); const [quick, setQuick] = useState(importedIds?.length ? 'imported' : '');
  const [selected, setSelected] = useState<string[]>([]); const [moveDomain, setMoveDomain] = useState(''); const [batchTags, setBatchTags] = useState(''); const [preferences, setPreferences] = useState<Preferences>({});
  // Reference identity is sufficient for immutable form updates; never serialize
  // a potentially huge body on the input/render path.
  const dirty = open && draft !== baseline.current;
  function findRecovery() {
    try {
      const copies = Object.keys(localStorage).filter(key => key === recoveryKey || key.startsWith(`${recoveryKey}:`)).flatMap(key => {
        try { const saved = JSON.parse(localStorage.getItem(key) || 'null'); return saved?.entry && typeof saved.entry.body === 'string' ? [{ ...saved, key }] : []; } catch { return []; }
      }).sort((a, b) => b.at - a.at);
      recoverySource.current = copies[0]?.key || recoveryKey; setRecovery(copies[0]?.entry || null);
    } catch {}
  }
  function flushRecovery() {
    if (!active.current || current.current === baseline.current) return;
    try { localStorage.setItem(recoverySlot.current, JSON.stringify({ entry: current.current, at: Date.now(), version: version.current })); recoverySource.current = recoverySlot.current; setRecovery(current.current); }
    catch { setSaveState('浏览器恢复副本保存失败，请及时保存。'); }
  }
  useEffect(() => { void request<Preferences>('/workbench/preferences').then(setPreferences).catch(error => setError(error.message)); findRecovery(); }, []);
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => { flushRecovery(); if (active.current && current.current !== baseline.current) { event.preventDefault(); event.returnValue = ''; } };
    const navigate = (event: Event) => { flushRecovery(); if (active.current && current.current !== baseline.current && !window.confirm('修改尚未保存到知识库，已保留浏览器恢复副本。仍要离开编辑器吗？')) event.preventDefault(); };
    const hide = () => { if (document.visibilityState === 'hidden') flushRecovery(); };
    window.addEventListener('beforeunload', leave); window.addEventListener('universe:before-navigate', navigate); document.addEventListener('visibilitychange', hide);
    return () => { flushRecovery(); epoch.current++; window.removeEventListener('beforeunload', leave); window.removeEventListener('universe:before-navigate', navigate); document.removeEventListener('visibilitychange', hide); };
  }, []);
  async function edit(entry: Entry) {
    flushRecovery(); const scope = ++epoch.current;
    recoverySlot.current = `${recoveryKey}:${entry.id}`;
    baseline.current = entry; current.current = entry; setDraft(entry); setOpen(true); setWork(null); setHistoryId(''); setHistoryLoaded(false); setLoading(true); setSaving(false); setError(''); setSaveState('正在读取最新草稿…');
    try {
      const result = await request<WorkEntry>(`/workbench/entries/${entry.id}?history=omit`);
      if (scope !== epoch.current) return;
      version.current = result.version; baseline.current = result.entry; current.current = result.entry; setWork(result); setDraft(result.entry); setSaveState('已保存');
    } catch (error) { if (scope === epoch.current) { setError(error instanceof Error ? error.message : '无法打开草稿。'); setSaveState('读取失败，请关闭后重试'); return; } }
    finally { if (scope === epoch.current) setLoading(false); }
  }
  function create() {
    flushRecovery(); ++epoch.current; const fresh = blank(); baseline.current = fresh; current.current = fresh; version.current = 0;
    recoverySlot.current = `${recoveryKey}:new-${crypto.randomUUID()}`;
    setDraft(fresh); setOpen(true); setWork(null); setLoading(false); setSaving(false); setHistoryId(''); setHistoryLoaded(false); setSaveState(''); setError('');
  }
  useEffect(() => { if (!initialEntryId) return; const entry = data.entries.find(item => item.id === initialEntryId); if (entry) void edit(entry); else if (initialEntryId === 'new') create(); }, [initialEntryId]);
  useEffect(() => { if (importedIds?.length) setQuick('imported'); }, [importedIds]);
  useEffect(() => {
    if (!dirty || loading) return;
    const recoveryTimer = setTimeout(flushRecovery, 400);
    setSaveState(draft.id ? '等待自动保存…' : '新草稿将保留浏览器恢复副本；点击创建保存到知识库。');
    const timer = draft.id ? setTimeout(() => void persist(false), 1200) : undefined;
    return () => { clearTimeout(recoveryTimer); clearTimeout(timer); };
  }, [draft, open, tick, loading]);
  async function persist(manual: boolean): Promise<boolean> {
    const scope = epoch.current;
    if (loading || (current.current.id && !work)) return false;
    while (inFlight.current) { await inFlight.current; if (scope !== epoch.current) return false; }
    const value = current.current;
    const slot = recoverySlot.current;
    if (value.id && value === baseline.current) return true;
    if (!value.title.trim() || !value.domainId) { if (manual) setError('请填写标题并选择领域。'); return false; }
    const operation = async () => {
      let succeeded = false; setSaving(true); setSaveState('正在保存…'); setError(''); flushRecovery();
      try {
        const payload = { ...value, slug: value.slug || slugify(value.title) };
        let result: WorkEntry;
        if (!value.id) {
          const created = await mutate<Entry>('/entries', 'POST', { ...payload, id: undefined, status: 'draft' });
          // Creation starts at version zero, with no history or published copy.
          result = { entry: created, published: null, version: 0, history: [] };
        } else result = await mutate<WorkEntry>(`/workbench/entries/${value.id}?history=omit`, 'PUT', { entry: payload, baseVersion: version.current });
        onDraftSaved?.(result, manual ? value.id ? '知识节点已更新。修改保存在工作草稿，前往发布中心更新公开版本。' : '知识节点已创建。' : undefined);
        if (scope !== epoch.current) return false;
        version.current = result.version; baseline.current = result.entry; setWork(result); setHistoryLoaded(false);
        if (current.current === value) { current.current = result.entry; setDraft(result.entry); try { localStorage.removeItem(slot); } catch {} findRecovery(); }
        else if (!value.id) { current.current = { ...current.current, id: result.entry.id, slug: current.current.slug || result.entry.slug }; setDraft(current.current); }
        const clean = current.current === baseline.current;
        setSaveState(clean ? '已保存 · 工作草稿' : '已保存上一版，正在保存后续修改…');
        if (!clean) flushRecovery();
        succeeded = true; return clean;
      } catch (error) { if (scope === epoch.current) { setError(error instanceof Error ? error.message : '保存失败。'); setSaveState('保存失败 · 恢复副本仍在本浏览器'); } return false; }
      finally { if (scope === epoch.current) { setSaving(false); if (succeeded) setTick(value => value + 1); } }
    };
    const pending = operation(); inFlight.current = pending;
    try { return await pending; } finally { if (inFlight.current === pending) inFlight.current = null; }
  }
  function close() { flushRecovery(); if (dirty && !window.confirm('尚有未保存到知识库的修改，保留浏览器恢复副本并关闭？')) return; ++epoch.current; setOpen(false); }
  const update = <K extends keyof Entry>(key: K, value: Entry[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  const save = async (event: FormEvent) => { event.preventDefault(); const scope = epoch.current; if (await persist(true) && scope === epoch.current) setOpen(false); };
  async function recover() {
    if (!recovery) return;
    flushRecovery(); recoverySlot.current = recoverySource.current;
    const scope = ++epoch.current;
    if (recovery.id) {
      try { const result = await request<WorkEntry>(`/workbench/entries/${recovery.id}?history=omit`); if (scope !== epoch.current) return; version.current = result.version; baseline.current = result.entry; setWork(result); }
      catch (error) { setError(error instanceof Error ? error.message : '无法恢复。'); return; }
    } else { baseline.current = blank(); version.current = 0; setWork(null); }
    current.current = recovery; setDraft(recovery); setOpen(true); setLoading(false); setHistoryLoaded(false); setRecovery(null); setSaveState('已恢复浏览器副本，请检查内容。');
  }
  async function loadHistory() {
    if (!current.current.id || historyLoaded) return;
    const scope = epoch.current;
    try { const result = await request<WorkEntry>(`/workbench/entries/${current.current.id}`); if (scope === epoch.current) { setWork(previous => previous ? { ...previous, history: result.history } : previous); setHistoryLoaded(true); } }
    catch (e) { if (scope === epoch.current) setError(e instanceof Error ? e.message : '历史版本加载失败'); }
  }
  async function preference(id: string, key: 'favorites' | 'pinned') {
    const list = preferences[key] || []; const next = { ...preferences, [key]: list.includes(id) ? list.filter(value => value !== id) : [...list, id] };
    try { await mutate('/workbench/preferences', 'PUT', next); setPreferences(next); } catch (error) { setError(error instanceof Error ? error.message : '保存偏好失败。'); }
  }
  async function bulk(action: string) {
    if (action === 'trash' && !window.confirm(`将 ${selected.length} 篇笔记移入回收站？`)) return;
    if (await run(() => mutate('/workbench/bulk', 'POST', { ids: selected, action, domainId: moveDomain, tags: batchTags.split(/[,，]/).map(item => item.trim()).filter(Boolean) }), action === 'publish' ? '所选笔记已发布。' : '批量整理已完成。')) setSelected([]);
  }
  const entries = useMemo(() => {
  const domainIds = new Set(domainFilter ? [domainFilter] : []); let expanded = true; while (expanded) { expanded = false; for (const domain of data.domains) if (domain.parentId && domainIds.has(domain.parentId) && !domainIds.has(domain.id)) { domainIds.add(domain.id); expanded = true; } }
  const connected = new Set(data.relations.flatMap(relation => [relation.sourceId, relation.targetId]));
  return workingEntries.filter(entry => (!typeFilter || entry.type === typeFilter) && (!domainFilter || domainIds.has(entry.domainId)) && `${entry.title} ${entry.summary} ${entry.tags.join(' ')}`.toLowerCase().includes(search.toLowerCase()) && (!quick || quick === 'recent' || quick === 'draft' && entry.status === 'draft' || quick === 'isolated' && !connected.has(entry.id) || quick === 'summary' && !entry.summary.trim() || quick === 'favorites' && preferences.favorites?.includes(entry.id) || quick === 'pinned' && preferences.pinned?.includes(entry.id) || quick === 'imported' && importedIds?.includes(entry.id))).sort((a, b) => Number(preferences.pinned?.includes(b.id) || false) - Number(preferences.pinned?.includes(a.id) || false) || b.updatedAt.localeCompare(a.updatedAt));
  }, [workingEntries, data.domains, data.relations, domainFilter, typeFilter, search, quick, preferences, importedIds]);
  const fields = data.contentTypes.find(type => type.id === draft.type)?.fields || [];
  const extractionSource = workingEntries.find(entry => entry.id === draft.metadata?.internalExtractionSourceId);
  const selectedRevision = work?.history.find(item => item.id === historyId);
  const nodeList = useMemo(() => (<div className="studio-list">{entries.map(entry => <div className="studio-list-row" key={entry.id}><input type="checkbox" aria-label={`选择笔记 ${entry.title}`} checked={selected.includes(entry.id)} onChange={event => setSelected(previous => event.target.checked ? [...previous, entry.id] : previous.filter(id => id !== entry.id))} /><FileText size={17} className="studio-muted" /><div className="studio-row-title"><strong>{entry.title}</strong><small>{data.contentTypes.find(type => type.id === entry.type)?.label || entry.type} · {domainLabel(data, entry.domainId)}</small></div><span className="studio-pill">{entry.status === 'draft' ? '草稿' : entry.visibility === 'public' ? '公开' : entry.visibility === 'unlisted' ? '链接分享' : '私有'}</span><button className="studio-icon-button" aria-label={`收藏 ${entry.title}`} aria-pressed={preferences.favorites?.includes(entry.id) || false} onClick={() => void preference(entry.id, 'favorites')}><Star size={16} /></button><button className="studio-icon-button" aria-label={`固定 ${entry.title}`} aria-pressed={preferences.pinned?.includes(entry.id) || false} onClick={() => void preference(entry.id, 'pinned')}><Pin size={16} /></button><button className="button button-ghost" onClick={() => { if (dirty && !window.confirm('保留当前恢复副本并切换笔记？')) return; void edit(entry); }}>编辑</button><button className="studio-icon-button studio-danger" disabled={busy} aria-label={`删除节点 ${entry.title}`} onClick={() => { if (window.confirm(`将“${entry.title}”移入回收站？之后可恢复正文与关系。`)) void run(() => mutate(`/entries/${entry.id}`, 'DELETE'), '知识节点已移入回收站。'); }}><Trash2 size={16} /></button></div>)}{!entries.length && <p className="studio-empty">暂无匹配的知识节点。</p>}</div>), [entries, selected, preferences, data, busy, dirty, run]);
  return <><div className="studio-panel-title"><div><span className="eyebrow">KNOWLEDGE NODES</span><h2>知识节点</h2></div><button className="button button-primary" onClick={() => { if (dirty && !window.confirm('保留当前恢复副本并新建？')) return; create(); }}><Plus size={16} />新增节点</button></div><p className="studio-intro">整理、连接并打磨知识。草稿会自动保存，公开更新由发布中心控制。</p>
    <div className="studio-actions"><button type="button" className="button button-ghost" disabled={busy || saving} onClick={() => window.dispatchEvent(new CustomEvent('universe:extract', { detail: { entryIds: selected.length ? selected : quick === 'imported' ? importedIds : [] } }))}>从笔记提取定义、概念与定理</button><span className="studio-help">{selected.length ? `带入所选 ${selected.length} 篇；使用已保存的版本。` : '可批量扫描笔记，保留原文，并生成图谱与学习路线。'}</span></div>
    {error && <p className="studio-alert" role="alert">{error}</p>}{recovery && !open && <div className="studio-notice">发现尚未保存的“{recovery.title || '未命名笔记'}”<button className="button button-ghost" onClick={() => void recover()}>恢复编辑</button><button className="studio-text-button" onClick={() => { localStorage.removeItem(recoverySource.current); findRecovery(); }}>丢弃恢复副本</button></div>}
    {open && <form className="studio-card studio-editor" onSubmit={save}><div className="studio-card-heading"><h3>{draft.id ? '编辑知识节点' : '新增知识节点'}</h3><span role="status" className="autosave-state">{saveState}</span><button type="button" className="studio-icon-button" aria-label="关闭节点编辑器" onClick={close}><X size={18} /></button></div><fieldset disabled={busy || loading || !!draft.id && !work}><div className="studio-form-grid">
      <Field label="标题" wide><input aria-label="标题" required value={draft.title} onChange={event => update('title', event.target.value)} /></Field><Field label="链接标识 Slug"><input aria-label="链接标识 Slug" value={draft.slug} onChange={event => update('slug', event.target.value)} placeholder={slugify(draft.title)} /></Field><Field label="所属领域"><select aria-label="所属领域" required value={draft.domainId} onChange={event => update('domainId', event.target.value)}><option value="">选择领域</option>{data.domains.map(domain => <option key={domain.id} value={domain.id}>{domainLabel(data, domain.id)}</option>)}</select></Field>
      <Field label="内容类型"><select aria-label="内容类型" value={draft.type} onChange={event => update('type', event.target.value)}>{data.contentTypes.map(type => <option key={type.id} value={type.id}>{type.label}</option>)}</select></Field><Field label="知识层级"><select aria-label="知识层级" value={draft.level} onChange={event => update('level', event.target.value)}>{[['foundation', '基础'], ['undergraduate', '本科'], ['graduate', '研究生'], ['advanced', '进阶'], ['research', '研究'], ['frontier', '前沿']].map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
      <Field label="摘要" wide><textarea aria-label="摘要" rows={2} value={draft.summary} onChange={event => update('summary', event.target.value)} /></Field><Field label="标签（用逗号分隔）"><input aria-label="标签（用逗号分隔）" value={draft.tags.join(', ')} onChange={event => update('tags', event.target.value.split(/[,，]/).map(item => item.trim()))} /></Field><Field label="成熟度"><select aria-label="成熟度" value={draft.maturity} onChange={event => update('maturity', event.target.value as Entry['maturity'])}><option value="seed">幼苗 · 初步想法</option><option value="growing">生长中 · 持续完善</option><option value="evergreen">常青 · 成熟知识</option></select></Field>
      <Field label="发布状态"><select aria-label="发布状态" value={draft.status} onChange={event => update('status', event.target.value as Entry['status'])}><option value="draft">草稿</option><option value="published">待发布版本</option></select></Field><Field label="可见性"><select aria-label="可见性" value={draft.visibility} onChange={event => update('visibility', event.target.value as Entry['visibility'])}><option value="private">私有</option><option value="unlisted">不公开列出 · 通过链接访问</option><option value="public">公开</option></select></Field><Field label="外部链接（资源 / 项目）" wide><input aria-label="外部链接（资源 / 项目）" type="url" value={draft.url} onChange={event => update('url', event.target.value)} /></Field>
      <CustomFields fields={fields} value={draft.metadata || {}} entries={data.entries} onChange={metadata => update('metadata', metadata)} />
      <label className="studio-checkbox"><input type="checkbox" checked={draft.featured} onChange={event => update('featured', event.target.checked)} />在首页精选中展示（需发布）</label>
    </div>{draft.type === 'project' && <details className="studio-spaced"><summary>项目作品集信息</summary><div className="studio-form-grid">{[['problem', '项目问题'], ['motivation', '项目动机'], ['architecture', '技术架构'], ['implementation', '实现过程'], ['lessons', '收获与反思'], ['demoUrl', '演示链接'], ['sourceUrl', '源码链接'], ['screenshots', '截图链接（每行一个）'], ['relatedEntryIds', '相关知识 ID（逗号分隔）']].map(([key, label]) => <Field key={key} label={label} wide><textarea rows={2} value={draft.metadata?.[key] ?? ''} onChange={event => update('metadata', { ...draft.metadata, [key]: event.target.value })} /></Field>)}</div></details>}
    <RenameImpact collection="entries" id={draft.id} /><AcademicFields entry={draft} onChange={metadata => update('metadata', metadata)} />
    {draft.metadata?.internalExtractionSourceId && <div className="studio-template-preview studio-spaced"><strong>提取出处</strong><p className="studio-help">{extractionSource ? extractionSource.title : '来源笔记已移除'} · 提取时第 {draft.metadata.internalExtractionStartLine}–{draft.metadata.internalExtractionEndLine} 行。原笔记后续编辑可能改变行号；此条目可以独立修改，重新扫描不会覆盖你的编辑。</p>{extractionSource && <button type="button" className="button button-ghost" onClick={() => { if (dirty && !window.confirm('保留当前恢复副本并打开来源笔记？')) return; void edit(extractionSource); }}>打开来源笔记</button>}</div>}
    <MarkdownEditor key={draft.id || "new"} value={draft.body} onChange={body => update('body', body)} entries={data.entries} disabled={busy} /><p className="studio-help">保存仅更新工作草稿。发布中心可检查差异、图片和引用，再更新公开版本。</p><div className="studio-actions"><button className="button button-primary" type="submit" disabled={busy || saving}><Save size={15} />{saving ? '正在保存…' : draft.id ? '保存修改' : '创建'}</button><button type="button" className="button button-ghost" disabled={!draft.id || saving || busy} onClick={async () => { const preview = window.open('', '_blank'); if (preview) preview.opener = null; if (await persist(false)) { const url = '/studio/preview/' + draft.id; if (preview) preview.location.href = url; else window.location.assign(url); } else preview?.close(); }}>保存并以访客视角预览</button><button type="button" className="button button-ghost" onClick={close}>关闭编辑器</button></div></fieldset>
    {work && <details key={draft.id} className="revision-history" onToggle={event => { if (event.currentTarget.open) void loadHistory(); }}><summary>版本历史{historyLoaded ? ` · ${work.history.length}` : " · 点击加载"}</summary><label className="studio-field"><span>选择历史版本</span><select aria-label="选择历史版本" value={historyId} onChange={event => setHistoryId(event.target.value)}><option value="">选择一个版本查看差异</option>{work.history.map(item => <option key={item.id} value={item.id}>{new Date(item.at).toLocaleString('zh-CN')} · {item.reason}</option>)}</select></label>{selectedRevision && <><Diff before={selectedRevision.entry} after={draft} /><button type="button" className="button button-ghost" disabled={saving || busy} onClick={async () => { if (!window.confirm('将此版本恢复为工作草稿？当前内容仍保留在版本历史中。')) return; const ok = await run(async () => { const result = await mutate<WorkEntry>(`/workbench/entries/${draft.id}/restore`, 'POST', { versionId: historyId }); version.current = result.version; baseline.current = result.entry; setDraft(result.entry); setWork(result); setHistoryId(''); }, '历史版本已恢复为工作草稿。'); if (ok) setSaveState('已恢复并保存'); }}>恢复此版本为草稿</button></>}</details>}</form>}
    <div className="studio-toolbar"><input aria-label="搜索知识节点" placeholder="搜索标题、摘要与标签…" value={search} onChange={event => setSearch(event.target.value)} /><select aria-label="按类型筛选" value={typeFilter} onChange={event => setTypeFilter(event.target.value)}><option value="">全部类型</option>{data.contentTypes.map(type => <option key={type.id} value={type.id}>{type.label}</option>)}</select><select aria-label="按领域筛选" value={domainFilter} onChange={event => setDomainFilter(event.target.value)}><option value="">全部领域及子领域</option>{data.domains.map(domain => <option key={domain.id} value={domain.id}>{domainLabel(data, domain.id)}</option>)}</select><select aria-label="快捷筛选" value={quick} onChange={event => setQuick(event.target.value)}>{[['', '全部笔记'], ['recent', '最近编辑'], ['draft', '待整理草稿'], ['isolated', '没有关系'], ['summary', '缺少摘要'], ['favorites', '我的收藏'], ['pinned', '固定主题'], ['imported', '本批导入']].map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select><span>{entries.length} 个节点</span></div>
    <div className="studio-toolbar bulk-tools"><label className="studio-checkbox"><input type="checkbox" aria-label="选择当前列表全部笔记" checked={entries.length > 0 && entries.every(entry => selected.includes(entry.id))} onChange={event => setSelected(event.target.checked ? entries.map(entry => entry.id) : [])} />全选</label><span>已选 {selected.length}</span><select aria-label="批量移动到领域" value={moveDomain} onChange={event => setMoveDomain(event.target.value)}><option value="">移动到领域…</option>{data.domains.map(domain => <option key={domain.id} value={domain.id}>{domainLabel(data, domain.id)}</option>)}</select><button className="button button-ghost" disabled={busy || !selected.length || !moveDomain} onClick={() => void bulk('move')}>批量移动</button><input aria-label="批量添加标签" value={batchTags} onChange={event => setBatchTags(event.target.value)} placeholder="添加标签，逗号分隔" /><button className="button button-ghost" disabled={busy || !selected.length || !batchTags.trim()} onClick={() => void bulk('tags')}>添加标签</button><button className="button button-ghost" disabled={busy || !selected.length} onClick={() => void bulk('private')}>设为私有</button><button className="button button-ghost" disabled={busy || !selected.length} onClick={() => void bulk('trash')}>移入回收站</button><p className="studio-help">批量发布请进入发布中心，检查引用后选择发布。</p></div>
    {nodeList}
  </>;
}
