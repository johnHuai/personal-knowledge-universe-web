import { useEffect, useState } from 'react';
import type { Entry } from '@universe/knowledge';
import { mutate, request } from '@universe/knowledge/api';
import { Diff } from './workbench';
import type { PanelProps, WorkEntry } from './workbench';

interface Pending extends WorkEntry { id: string; warnings: string[]; assets: string[] }
export function PublishPanel({ run, busy }: PanelProps) {
  const [items, setItems] = useState<Pending[]>([]); const [selected, setSelected] = useState<string[]>([]); const [detail, setDetail] = useState(''); const [error, setError] = useState('');
  const load = () => request<{ items: Pending[] }>('/workbench/publish').then(result => setItems(result.items)).catch(error => setError(error.message));
  useEffect(() => { void load(); }, []);
  const publish = async () => { if (!selected.length) return; if (await run(() => mutate('/workbench/publish', 'POST', { ids: selected, versions: Object.fromEntries(items.filter(item=>selected.includes(item.id)).map(item=>[item.id,item.version])) }), '所选内容已发布。')) { setSelected([]); await load(); } };
  return <><div className="studio-panel-title"><div><span className="eyebrow">PUBLISH WITH INTENTION</span><h2>发布中心</h2></div><button className="button button-primary" disabled={busy || !selected.length} onClick={() => void publish()}>发布所选 {selected.length} 篇</button></div><p className="studio-intro">编辑与发布分开。访客继续阅读上次发布的版本，直到你确认更新。</p>{error && <p role="alert" className="studio-alert">{error}</p>}
    {!items.length && <p className="studio-empty">没有待发布的修改。</p>}{items.map(item => <section key={item.id} className="studio-card"><div className="studio-card-heading"><label className="studio-checkbox"><input type="checkbox" disabled={item.entry.visibility === 'private'} aria-label={`选择发布 ${item.entry.title}`} checked={selected.includes(item.id)} onChange={event => setSelected(previous => event.target.checked ? [...previous, item.id] : previous.filter(id => id !== item.id))} /><strong>{item.entry.title}</strong></label><span className="studio-pill">{item.published ? '更新' : '新笔记'} · {item.entry.visibility === 'public' ? '公开' : item.entry.visibility === 'unlisted' ? '仅链接分享' : '私有'}</span><button className="studio-text-button" onClick={() => setDetail(detail === item.id ? '' : item.id)}>{detail === item.id ? '收起差异' : '检查差异与引用'}</button></div>
      {item.warnings.length > 0 && <ul className="publish-warnings">{item.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
      {detail === item.id && <><p className="studio-help">关联图片：{item.assets.length} 张。请确认图片和引用也适合对外展示。</p>{item.assets.length > 0 && <div className="publish-assets">{item.assets.map((url, index) => <a key={index} href={url} target="_blank" rel="noreferrer">查看图片 {index + 1}</a>)}</div>}<Diff before={item.published} after={item.entry} /></>}
    </section>)}<p className="studio-help">私有草稿不能发布。请先在节点编辑器将可见性设置为公开或仅链接分享，并确认所属领域公开。</p></>;
}

export function TrashPanel({ run, busy }: PanelProps) {
  const [items, setItems] = useState<{ id: string; entry: Entry; deletedAt: string; relations: unknown[] }[]>([]); const [error, setError] = useState('');
  const load = () => request<{ items: typeof items }>('/workbench/trash').then(result => setItems(result.items)).catch(error => setError(error.message));
  useEffect(() => { void load(); }, []);
  return <><div className="studio-panel-title"><div><span className="eyebrow">RECOVER YOUR WORK</span><h2>回收站</h2></div></div><p className="studio-intro">删除的笔记保留在这里，可恢复正文与仍有效的知识关系。</p>{error && <p role="alert" className="studio-alert">{error}</p>}{items.length ? items.map(item => <section key={item.id} className="studio-list-row"><div className="studio-row-title"><strong>{item.entry.title}</strong><small>删除于 {new Date(item.deletedAt).toLocaleString('zh-CN')} · {item.relations?.length || 0} 条关系</small></div><button className="button button-ghost" disabled={busy} onClick={async () => { if (await run(() => mutate(`/workbench/trash/${item.id}/restore`, 'POST'), '笔记及可恢复的关系已还原。')) await load(); }}>恢复笔记</button></section>) : <p className="studio-empty">回收站为空。</p>}</>;
}
