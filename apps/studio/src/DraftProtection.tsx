import { useEffect, useRef, useState } from 'react';

/** Recovery copies stay in this browser. They are never treated as published data. */
export function useDraftProtection<T>(key: string, value: T, restore: (value: T) => void, enabled = true, busy = false) {
  const storageKey = `universe:form-recovery:v4:${key}`;
  const baseline = useRef(JSON.stringify(value));
  const latest = useRef(value); latest.current = value;
  const [revision, setRevision] = useState(0);
  const [recovery, setRecovery] = useState<T | null>(null);
  const [error, setError] = useState('');
  const dirty = enabled && JSON.stringify(value) !== baseline.current;
  useEffect(() => { try { const saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); if (saved?.value !== undefined) setRecovery(saved.value); } catch {} }, [storageKey]);
  useEffect(() => {
    if (!dirty) return;
    try { localStorage.setItem(storageKey, JSON.stringify({ value, at: new Date().toISOString() })); setError(''); }
    catch { setError('浏览器副本保存失败，请及时保存到知识库。'); }
  }, [value, dirty, storageKey, revision]);
  useEffect(() => {
    if (!dirty) return;
    const leave = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    const navigate = (event: Event) => { if (!event.defaultPrevented && !window.confirm('还有未保存修改，浏览器已保留恢复副本。确定离开？')) event.preventDefault(); };
    const link = (event: MouseEvent) => { const anchor = (event.target as Element)?.closest?.('a[href]') as HTMLAnchorElement | null; if (!event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && anchor && anchor.target !== '_blank' && !anchor.hasAttribute('download') && !anchor.getAttribute('href')?.startsWith('#') && !window.confirm('还有未保存修改，确定离开此页面？')) { event.preventDefault(); event.stopPropagation(); } };
    window.addEventListener('beforeunload', leave); window.addEventListener('universe:before-navigate', navigate); document.addEventListener('click', link, true);
    return () => { window.removeEventListener('beforeunload', leave); window.removeEventListener('universe:before-navigate', navigate); document.removeEventListener('click', link, true); };
  }, [dirty]);
  const reset = (next: T) => { baseline.current = JSON.stringify(next); setRevision(n => n + 1); };
  const saved = (next: T = latest.current) => { reset(next); try { localStorage.removeItem(storageKey); } catch {} setRecovery(null); };
  const confirm = () => !dirty || window.confirm('当前修改尚未保存，浏览器已保留恢复副本。确定切换？');
  const banner = <div className="draft-status"><span role="status">{error || (busy ? '正在保存…' : dirty ? '有未保存修改 · 本浏览器已保留恢复副本' : '已保存 / 尚无修改')}</span>{recovery && !dirty && <><button type="button" className="studio-text-button" onClick={() => { restore(recovery); setRecovery(null); }}>恢复上次未保存内容</button><button type="button" className="studio-text-button" onClick={() => { try { localStorage.removeItem(storageKey); } catch {} setRecovery(null); }}>丢弃恢复副本</button></>}</div>;
  return { dirty, reset, saved, confirm, banner };
}
