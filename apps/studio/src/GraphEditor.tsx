import { useEffect, useRef, useState } from 'react';
import type { FormEvent, PointerEvent } from 'react';
import { ArrowRight, Maximize2, Minus, Plus, Save, Trash2, X } from 'lucide-react';
import type { Relation, UniverseData } from '@universe/knowledge';
import { mutate, request } from '@universe/knowledge/api';
import type { Curation, Preferences } from './workbench';
import { useDraftProtection } from './DraftProtection';

type Point = { x: number; y: number };
type Drag = { kind: 'node'; id: string; offset: Point } | { kind: 'link'; source: string; point: Point } | { kind: 'pan'; start: Point; offset: Point };
type Run = (action: () => Promise<unknown>, message: string) => Promise<boolean>;
const layoutKey = 'universe:studio-graph-layout:v1';

export default function GraphEditor({ data, run, busy, onEditNode }: { data: UniverseData; run: Run; busy: boolean; onEditNode: (id: string | null) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [positions, setPositions] = useState<Record<string, Point>>({});
  const positionsRef = useRef(positions);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [query, setQuery] = useState('');
  const [domainId, setDomainId] = useState('');
  const [topicId, setTopicId] = useState('');
  const [topics, setTopics] = useState<Curation['collections']>([]);
  const [neighborsOnly, setNeighborsOnly] = useState(false);
  const [layoutDirty, setLayoutDirty] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const blankRelation = (): Relation => ({ id: '', sourceId: '', targetId: '', type: data.relationTypes[0]?.id || '' });
  const [draft, setDraft] = useState<Relation>(blankRelation);
  const [localMessage, setLocalMessage] = useState('');
  const layoutGuard = useDraftProtection('graph-layout', positions, next => { setPositions(next); positionsRef.current = next; setLayoutDirty(true); }, true, busy);
  const relationGuard = useDraftProtection('graph-relation', draft, setDraft, true, busy);
  const selectRelation = (next: Relation) => { if (relationGuard.confirm()) { relationGuard.reset(next); setDraft(next); } };
  const editNode = (id: string) => { if (layoutGuard.confirm() && relationGuard.confirm()) onEditNode(id); };
  useEffect(() => { try { const saved = JSON.parse(localStorage.getItem(layoutKey) || '{}'); const valid = Object.fromEntries(Object.entries(saved).filter(([, value]) => { const point = value as Point; return point && Number.isFinite(point.x) && Number.isFinite(point.y); })); setPositions(valid as Record<string, Point>); positionsRef.current = valid as Record<string, Point>; layoutGuard.reset(valid as Record<string, Point>); } catch {} }, []);
  useEffect(() => { void request<Preferences>('/workbench/preferences').then(result => { if (result.graphLayout) { setPositions(result.graphLayout); positionsRef.current = result.graphLayout; layoutGuard.reset(result.graphLayout); } }).catch(error => setLocalMessage(`云端布局加载失败：${error.message}`)); void request<Curation>('/workbench/curation').then(result => setTopics(result.collections)).catch(error => setLocalMessage(error.message)); }, []);
  const neighborIds = new Set([selectedId, ...data.relations.filter(relation => relation.sourceId === selectedId || relation.targetId === selectedId).flatMap(relation => [relation.sourceId, relation.targetId])]);
  const topicIds = topics.find(topic => topic.id === topicId)?.entryIds;
  const allFiltered = data.entries.filter(entry => (!domainId || entry.domainId === domainId) && (!topicIds || topicIds.includes(entry.id)) && (!neighborsOnly || !selectedId || neighborIds.has(entry.id)) && `${entry.title} ${entry.tags.join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  const visible = allFiltered.slice(0, 100);
  const ids = new Set(visible.map(entry => entry.id));
  const relations = data.relations.filter(relation => ids.has(relation.sourceId) && ids.has(relation.targetId));
  const selected = data.entries.find(entry => entry.id === selectedId);
  const related = selected ? data.relations.filter(relation => relation.sourceId === selected.id || relation.targetId === selected.id) : [];
  const title = (id: string) => data.entries.find(entry => entry.id === id)?.title || id;
  const pointFor = (id: string): Point => positions[id] || { x: 125 + Math.max(0, visible.findIndex(entry => entry.id === id)) % 4 * 240, y: 80 + Math.floor(Math.max(0, visible.findIndex(entry => entry.id === id)) / 4) * 125 };
  const screenPoint = (event: { clientX: number; clientY: number }) => { const point = svg.current!.createSVGPoint(); point.x = event.clientX; point.y = event.clientY; return point.matrixTransform(svg.current!.getScreenCTM()!.inverse()); };
  const worldPoint = (event: { clientX: number; clientY: number }): Point => { const point = screenPoint(event); return { x: (point.x - pan.x) / zoom, y: (point.y - pan.y) / zoom }; };
  const begin = (event: PointerEvent, value: Drag) => { if (busy || event.button !== 0) return; event.preventDefault(); event.stopPropagation(); dragRef.current = value; setDrag(value); svg.current?.setPointerCapture(event.pointerId); };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const current = dragRef.current; if (!current) return;
    if (current.kind === 'node') { const point = worldPoint(event); const next = { ...positionsRef.current, [current.id]: { x: point.x - current.offset.x, y: point.y - current.offset.y } }; positionsRef.current = next; setPositions(next); }
    else if (current.kind === 'link') { const next = { ...current, point: worldPoint(event) }; dragRef.current = next; setDrag(next); }
    else { const point = screenPoint(event); setPan({ x: current.offset.x + point.x - current.start.x, y: current.offset.y + point.y - current.start.y }); }
  };
  const saveRelation = async (value: Relation) => {
    if (!value.sourceId || !value.targetId || value.sourceId === value.targetId) { setLocalMessage('请选择两个不同的知识节点。'); return; }
    setLocalMessage('');
    const ok = await run(() => mutate(value.id ? `/relations/${value.id}` : '/relations', value.id ? 'PUT' : 'POST', { ...value, id: value.id || undefined }), value.id ? '图谱关系已更新。' : '图谱关系已建立。');
    if (ok) { const fresh = { ...blankRelation(), type: value.type }; relationGuard.saved(fresh); setDraft(fresh); }
  };
  const finish = (event: PointerEvent<SVGSVGElement>) => {
    const current = dragRef.current; dragRef.current = null; setDrag(null);
    if (svg.current?.hasPointerCapture(event.pointerId)) svg.current.releasePointerCapture(event.pointerId);
    if (current?.kind === 'node') { setLayoutDirty(true); try { localStorage.setItem(layoutKey, JSON.stringify(positionsRef.current)); } catch {} }
    if (current?.kind === 'link') { const targetId = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-graph-node]')?.getAttribute('data-graph-node'); if (targetId && current.source !== targetId) void saveRelation({ ...blankRelation(), type: draft.type, sourceId: current.source, targetId }); else setLocalMessage('将连接点拖到另一个节点上，或在下方选择起点与终点。'); }
  };
  const cancelDrag = () => { dragRef.current = null; setDrag(null); };
  const remove = (relation: Relation) => { if (window.confirm(`移除“${title(relation.sourceId)}”与“${title(relation.targetId)}”之间的关系？`)) void run(() => mutate(`/relations/${relation.id}`, 'DELETE'), '图谱关系已移除。').then(ok => { if (ok && draft.id === relation.id) { const fresh = blankRelation(); relationGuard.saved(fresh); setDraft(fresh); } }); };
  const submit = (event: FormEvent) => { event.preventDefault(); void saveRelation(draft); };
  return <>
    <div className="studio-panel-title"><div><span className="eyebrow">VISUAL KNOWLEDGE EDITOR</span><h2>让联系浮现</h2></div><button className="button button-primary" onClick={() => editNode('new')}><Plus size={16} />新增节点</button></div>
    <p className="studio-intro">拖动节点整理画布；从节点右侧的圆点拖向另一个节点，建立当前选定的关系。点击连线可以编辑。</p>
    {layoutGuard.banner}{relationGuard.banner}<div className="studio-toolbar"><input aria-label="筛选图谱节点" value={query} placeholder="搜索节点或标签…" onChange={event => setQuery(event.target.value)} /><select aria-label="图谱领域" value={domainId} onChange={event => setDomainId(event.target.value)}><option value="">全部领域</option>{data.domains.map(domain => <option key={domain.id} value={domain.id}>{domain.name}</option>)}</select><select aria-label="拖拽连线关系" value={draft.type} onChange={event => setDraft({ ...draft, type: event.target.value })}>{data.relationTypes.map(type => <option key={type.id} value={type.id}>{type.label}</option>)}</select><select aria-label="图谱专题" value={topicId} onChange={event => setTopicId(event.target.value)}><option value="">全部专题</option>{topics.map(topic => <option key={topic.id} value={topic.id}>{topic.title}</option>)}</select><label className="studio-checkbox"><input type="checkbox" checked={neighborsOnly} onChange={event => setNeighborsOnly(event.target.checked)} />只看选中节点邻居</label><span>{visible.length} 个节点 · {relations.length} 条联系</span><button className="button button-ghost" disabled={busy || !layoutDirty} onClick={async () => { if (await run(async () => { const current = await request<Preferences>("/workbench/preferences"); await mutate("/workbench/preferences", "PUT", { ...current, graphLayout: positionsRef.current }); }, "图谱布局已保存到账号。")) { layoutGuard.saved(positionsRef.current); setLayoutDirty(false); } }}><Save size={14} />保存布局到账号</button></div>
    {allFiltered.length > 100 && <p className="studio-help">当前显示前 100 个匹配节点。可按领域或关键词缩小范围，下方选择器仍可连接全部节点。</p>}
    {draft.type === 'prerequisite' && <p className="studio-help">先修关系：从需要先修的后续知识，指向需要先掌握的知识。</p>}
    <div className="studio-graph-layout">
      <div className="studio-graph-canvas">
        <div className="studio-graph-controls"><button className="studio-icon-button" aria-label="图谱放大" onClick={() => setZoom(value => Math.min(2, value + .15))}><Plus size={17} /></button><span>{Math.round(zoom * 100)}%</span><button className="studio-icon-button" aria-label="图谱缩小" onClick={() => setZoom(value => Math.max(.25, value - .15))}><Minus size={17} /></button><button className="studio-icon-button" aria-label="重置图谱视图" onClick={() => { setPan({ x: 0, y: 0 }); setZoom(1); }}><Maximize2 size={16} /></button></div>
        <svg ref={svg} viewBox="0 0 1000 560" className="studio-graph-svg" aria-label="可编辑知识图谱" onPointerMove={move} onPointerUp={finish} onPointerCancel={cancelDrag} onPointerDown={event => { if (event.target === event.currentTarget) begin(event, { kind: 'pan', start: screenPoint(event), offset: pan }); }}>
          <defs><marker id="studio-graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8594a9" /></marker></defs>
          <g transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
            {relations.map(relation => { const source = pointFor(relation.sourceId), target = pointFor(relation.targetId); const path = `M ${source.x + 86} ${source.y} C ${source.x + 160} ${source.y}, ${target.x - 160} ${target.y}, ${target.x - 86} ${target.y}`; return <g key={relation.id} style={{ opacity: selectedId && ![relation.sourceId, relation.targetId].includes(selectedId) ? .2 : 1 }} className={`studio-graph-edge ${draft.id === relation.id ? 'is-selected' : ''}`} role="button" tabIndex={0} aria-label={`编辑连线 ${title(relation.sourceId)} 到 ${title(relation.targetId)}`} onClick={() => selectRelation({ ...relation })} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectRelation({ ...relation }); } }}><path d={path} fill="none" stroke="transparent" strokeWidth="20" /><path d={path} fill="none" stroke="#8594a9" strokeWidth="1.3" markerEnd="url(#studio-graph-arrow)" pointerEvents="none" /><title>{data.relationTypes.find(type => type.id === relation.type)?.label}</title></g>; })}
            {drag?.kind === 'link' && <line x1={pointFor(drag.source).x + 86} y1={pointFor(drag.source).y} x2={drag.point.x} y2={drag.point.y} stroke="#c7ac7d" strokeWidth="2" strokeDasharray="5 4" pointerEvents="none" />}
            {visible.map(entry => { const point = pointFor(entry.id); const domain = data.domains.find(item => item.id === entry.domainId); return <g key={entry.id} data-graph-node={entry.id} transform={`translate(${point.x} ${point.y})`} style={{ opacity: selectedId && !neighborIds.has(entry.id) ? .3 : 1 }} className={`studio-graph-node ${selectedId === entry.id ? 'is-selected' : ''}`} role="button" tabIndex={0} aria-label={`选择节点 ${entry.title}`} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(entry.id); } }} onPointerDown={event => { setSelectedId(entry.id); const cursor = worldPoint(event); begin(event, { kind: 'node', id: entry.id, offset: { x: cursor.x - point.x, y: cursor.y - point.y } }); }}><rect x="-86" y="-30" width="172" height="60" rx="8" /><circle cx="-70" cy="-11" r="3" fill={domain?.color || '#a6bedc'} pointerEvents="none" /><text x="-58" y="-8" className="studio-graph-node-type" pointerEvents="none">{data.contentTypes.find(type => type.id === entry.type)?.label || entry.type} · {entry.status === 'draft' ? '草稿' : entry.visibility === 'public' ? '公开' : '私有 / 链接'}</text><text x="-70" y="14" pointerEvents="none">{entry.title.length > 15 ? entry.title.slice(0, 14) + '…' : entry.title}</text><circle data-graph-node={entry.id} className="studio-graph-port" cx="86" cy="0" r="8" role="button" tabIndex={0} aria-label={`从 ${entry.title} 建立连接`} onPointerDown={event => begin(event, { kind: 'link', source: entry.id, point })} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.stopPropagation(); event.preventDefault(); setDraft({ ...draft, id: '', sourceId: entry.id }); setLocalMessage('起点已选中，请在下方选择终点并建立关系。'); } }} /><title>{entry.title}</title></g>; })}
          </g>
        </svg>
        {!visible.length && <div className="studio-graph-empty">没有匹配的知识节点。</div>}
        <p className="studio-graph-caption">拖动画布可平移 · 拖动后点击「保存布局到账号」，即可在其他设备继续整理</p>
      </div>
      <aside className="studio-card studio-graph-detail"><h3>{selected ? selected.title : '查看知识节点'}</h3>{selected ? <><p className="studio-help">{selected.summary || '选中一个知识节点，即可查看与编辑它的联系。'}</p><button className="button button-ghost" onClick={() => editNode(selected.id)}>编辑节点 <ArrowRight size={14} /></button><h4 className="studio-spaced">相连的知识 · {related.length}</h4>{related.length ? related.map(relation => <button key={relation.id} className="studio-graph-relation" onClick={() => selectRelation({ ...relation })}><span>{data.relationTypes.find(type => type.id === relation.type)?.label || relation.type}{relation.sourceId === selected.id ? ' →' : ' ←'}</span><strong>{title(relation.sourceId === selected.id ? relation.targetId : relation.sourceId)}</strong></button>) : <p className="studio-help">还没有联系，从右侧圆点开始连接。</p>}</> : <p className="studio-help">点击图中的节点查看内容与关系。手机上也可使用下方选择器建立联系。</p>}</aside>
    </div>
    {localMessage && <p role="status" className="studio-help">{localMessage}</p>}
    <form className="studio-card" onSubmit={submit}><div className="studio-card-heading"><h3>{draft.id ? '编辑图谱关系' : '建立图谱关系'}</h3>{draft.id && <button type="button" className="studio-icon-button" aria-label="取消图谱关系编辑" onClick={() => selectRelation(blankRelation())}><X size={17} /></button>}</div><fieldset disabled={busy}><div className="studio-relation-form"><label className="studio-field"><span>图谱起点</span><select aria-label="图谱起点" required value={draft.sourceId} onChange={event => setDraft({ ...draft, sourceId: event.target.value })}><option value="">选择起点</option>{data.entries.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label><label className="studio-field"><span>图谱关系类型</span><select aria-label="图谱关系类型" value={draft.type} onChange={event => setDraft({ ...draft, type: event.target.value })}>{data.relationTypes.map(type => <option key={type.id} value={type.id}>{type.label}</option>)}</select></label><label className="studio-field"><span>图谱终点</span><select aria-label="图谱终点" required value={draft.targetId} onChange={event => setDraft({ ...draft, targetId: event.target.value })}><option value="">选择终点</option>{data.entries.filter(entry => entry.id !== draft.sourceId).map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label></div><div className="studio-actions"><button className="button button-primary" type="submit" disabled={busy}><Save size={15} />{draft.id ? '保存图谱关系' : '建立图谱关系'}</button>{draft.id && <button className="button button-ghost" type="button" onClick={() => remove(draft)}><Trash2 size={15} />删除图谱关系</button>}</div></fieldset></form>
  </>;
}
