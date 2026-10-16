import { useEffect, useState } from 'react';
import type { Entry } from '@universe/knowledge';
import { mutate, request } from '@universe/knowledge/api';
import { Diff } from './workbench';
import type { PanelProps, WorkEntry } from './workbench';

interface Pending extends WorkEntry { id: string; warnings: string[]; assets: string[] }
export function PublishPanel({ data, run, busy, onDraftSaved }: PanelProps) {
  const [items, setItems] = useState<Pending[]>([]); const [selected, setSelected] = useState<string[]>([]); const [detail, setDetail] = useState(''); const [error, setError] = useState('');
  const [loading, setLoading] = useState(true); const [updating, setUpdating] = useState(''); const [notice, setNotice] = useState('');
  const publicDomain = (id: string) => {
    const seen = new Set<string>(); let domain = data.domains.find(item => item.id === id);
    while (domain) { if (seen.has(domain.id) || domain.visibility !== 'public') return false; seen.add(domain.id); if (!domain.parentId) return true; domain = data.domains.find(item => item.id === domain!.parentId); }
    return false;
  };
  const load = async () => { setLoading(true); setError(''); try { const result = await request<{ items: Pending[] }>('/workbench/publish'); setItems(result.items); setSelected(previous => previous.filter(id => result.items.some(item => item.id === id && item.entry.visibility !== 'private' && publicDomain(item.entry.domainId)))); } catch (e) { setError(e instanceof Error ? e.message : '加载失败，请重试。'); } finally { setLoading(false); } };
  useEffect(() => { void load(); }, []);
  async function visibility(item: Pending, value: Entry['visibility']) {
    if (updating || busy || value === item.entry.visibility) return;
    setUpdating(item.id); setError(''); setNotice('');
    try {
      const result = await mutate<WorkEntry>(`/workbench/entries/${item.id}?history=omit`, 'PUT', { entry: { ...item.entry, visibility: value }, baseVersion: item.version });
      setItems(previous => previous.map(row => row.id === item.id ? { ...row, ...result, warnings: row.warnings.filter(warning => !warning.startsWith('当前是私有草稿')) } : row));
      if (value === 'private') setSelected(previous => previous.filter(id => id !== item.id));
      onDraftSaved?.(result);
      setNotice('可见性已保存为草稿。勾选笔记后点击“发布所选”，才会更新网站。');
    } catch (e) { setError(e instanceof Error ? e.message : '保存可见性失败，请重试。'); }
    finally { setUpdating(''); }
  }
  const publish = async () => {
    if (!selected.length || updating || busy) return;
    setError(''); setNotice('');
    if (await run(() => mutate('/workbench/publish', 'POST', { ids: selected, versions: Object.fromEntries(items.filter(item=>selected.includes(item.id)).map(item=>[item.id,item.version])) }), '所选内容已发布。')) { setSelected([]); await load(); }
  };
  return <><div className="studio-panel-title"><div><span className="eyebrow">PUBLISH WITH INTENTION</span><h2>发布中心</h2></div><button className="button button-primary" disabled={busy || loading || !!updating || !selected.length} onClick={() => void publish()}>{busy ? '正在发布…' : `发布所选 ${selected.length} 篇`}</button></div><p className="studio-intro">先选择发布范围，再勾选笔记并发布。“待发布版本”表示草稿已准备好，仍需在这里确认发布。</p>
    {error && <div role="alert" className="studio-alert">{error}<button className="button button-ghost" disabled={busy || !!updating || loading} onClick={() => void load()}>重新读取最新草稿</button></div>}{notice && <p role="status" className="studio-notice">{notice}</p>}
    {loading && <p role="status">正在读取待发布草稿…</p>}{!loading && !error && !items.length && <p className="studio-empty">没有待发布的修改。</p>}{items.map(item => {
      const domainReady = publicDomain(item.entry.domainId);
      const blocked = item.entry.visibility === 'private' ? '先在下方选择“公开”或“仅链接分享”，保存后即可勾选。' : !domainReady ? '所属领域或父级领域尚未公开，请先在“知识领域”中调整。' : '';
      const warnings = item.warnings.filter(warning => !warning.startsWith('当前是私有草稿') && warning !== '所属领域或父级领域尚未公开。');
      return <section key={item.id} className="studio-card"><div className="studio-card-heading"><label className="studio-checkbox"><input type="checkbox" disabled={busy || !!updating || loading || !!blocked} aria-describedby={blocked ? `publish-blocked-${item.id}` : undefined} aria-label={`选择发布 ${item.entry.title}`} checked={selected.includes(item.id)} onChange={event => setSelected(previous => event.target.checked ? [...previous, item.id] : previous.filter(id => id !== item.id))} /><strong>{item.entry.title}</strong></label><span className="studio-pill">{item.published ? '更新' : '新笔记'} · {item.entry.visibility === 'public' ? '公开' : item.entry.visibility === 'unlisted' ? '仅链接分享' : '私有'}</span><button className="studio-text-button" onClick={() => setDetail(detail === item.id ? '' : item.id)}>{detail === item.id ? '收起差异' : '检查差异与引用'}</button></div>
        <div className="studio-toolbar"><label className="studio-field"><span>发布范围</span><select aria-label={`发布范围 ${item.entry.title}`} value={item.entry.visibility} disabled={busy || !!updating || loading} onChange={event => void visibility(item, event.target.value as Entry['visibility'])}><option value="private">私有 · 不发布</option><option value="public">公开 · 网站展示与搜索</option><option value="unlisted">仅链接分享 · 不在列表展示</option></select></label><span role="status">{updating === item.id ? '正在保存发布范围…' : !blocked ? '可以勾选发布' : ''}</span></div>
        {blocked && <p id={`publish-blocked-${item.id}`} className="publish-warnings">{blocked}</p>}
        {warnings.length > 0 && <ul className="publish-warnings">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
        {detail === item.id && <><p className="studio-help">关联图片：{item.assets.length} 张。请确认图片和引用也适合对外展示。</p>{item.assets.length > 0 && <div className="publish-assets">{item.assets.map((url, index) => <a key={index} href={url} target="_blank" rel="noreferrer">查看图片 {index + 1}</a>)}</div>}<Diff before={item.published} after={item.entry} /></>}
      </section>;
    })}<p className="studio-help">修改发布范围只保存工作草稿；点击“发布所选”才会发布。私有笔记不会自动对外公开。</p></>;
}

export function TrashPanel({ run, busy }: PanelProps) {
  const [items, setItems] = useState<{ id: string; entry: Entry; deletedAt: string; relations: unknown[] }[]>([]); const [error, setError] = useState('');
  const load = () => request<{ items: typeof items }>('/workbench/trash').then(result => setItems(result.items)).catch(error => setError(error.message));
  useEffect(() => { void load(); }, []);
  return <><div className="studio-panel-title"><div><span className="eyebrow">RECOVER YOUR WORK</span><h2>回收站</h2></div></div><p className="studio-intro">删除的笔记保留在这里，可恢复正文与仍有效的知识关系。</p>{error && <p role="alert" className="studio-alert">{error}</p>}{items.length ? items.map(item => <section key={item.id} className="studio-list-row"><div className="studio-row-title"><strong>{item.entry.title}</strong><small>删除于 {new Date(item.deletedAt).toLocaleString('zh-CN')} · {item.relations?.length || 0} 条关系</small></div><button className="button button-ghost" disabled={busy} onClick={async () => { if (await run(() => mutate(`/workbench/trash/${item.id}/restore`, 'POST'), '笔记及可恢复的关系已还原。')) await load(); }}>恢复笔记</button></section>) : <p className="studio-empty">回收站为空。</p>}</>;
}
