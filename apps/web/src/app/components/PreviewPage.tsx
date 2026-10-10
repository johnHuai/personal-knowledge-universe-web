import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import type { Entry, UniverseData } from '@universe/knowledge';
import EntryPage from './EntryPage';

export default function PreviewPage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const embedded = new URLSearchParams(location.search).get('embedded') === '1';
  const [payload, setPayload] = useState<{entry:Entry;state:UniverseData;version:number}|null>(null);
  const [error, setError] = useState(''), [login, setLogin] = useState(false), [mobile, setMobile] = useState(false), [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setPayload(null); setError(''); setLogin(false);
    fetch(`/api/workbench/preview/${encodeURIComponent(id)}`, { credentials:'same-origin', cache:'no-store', signal:controller.signal }).then(async response => {
      if (response.status === 401 || response.status === 403) { setLogin(true); throw new Error('请先登录管理员账号，再打开这份草稿预览。'); }
      if (!response.ok) throw new Error(response.status === 404 ? '没有找到这份草稿。' : '预览暂时无法加载，请重试。');
      setPayload(await response.json());
    }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [id, revision]);
  useEffect(() => {
    const meta = document.querySelector('meta[name="robots"]') || document.head.appendChild(document.createElement('meta'));
    meta.setAttribute('name', 'robots'); meta.setAttribute('content', 'noindex, nofollow');
    document.title = '私有草稿预览 · Knowledge Studio';
  }, []);
  if (error) return <div className="reader-state" role="alert"><h1>草稿预览</h1><p>{error}</p>{login && <Link className="button" to="/studio">登录工作室</Link>}<button className="button" type="button" onClick={() => setRevision(value=>value+1)}>重新加载</button></div>;
  if (!payload) return <div className="reader-state" role="status">正在读取已保存的草稿…</div>;
  return <div className={`draft-preview ${embedded?'preview-embedded':''}`}>
    {!embedded && <div className="preview-toolbar"><div><strong>访客视角预览</strong><p>仅管理员可见 · 已保存草稿版本 {payload.version} · 预览不会发布内容</p></div><div><button type="button" aria-pressed={!mobile} onClick={()=>setMobile(false)}>桌面</button><button type="button" aria-pressed={mobile} onClick={()=>setMobile(true)}>手机</button><button type="button" onClick={()=>setRevision(value=>value+1)}>刷新预览</button><Link to="/studio">回到工作室</Link></div></div>}
    {mobile && !embedded ? <iframe key={revision} className="preview-phone" title="手机阅读预览" src={`/studio/preview/${encodeURIComponent(id)}?embedded=1`}/> : <EntryPage key={`${id}-${payload.version}`} data={payload.state} initialEntry={payload.entry} preview/>}
  </div>;
}
