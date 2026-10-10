import { useEffect, useState } from 'react';

type SavedPosition = { ratio: number; heading?: string; updatedAt: number };

/** Store position by stable entry ID; a rename must not lose reading progress. */
export default function ReadingPosition({ entryId, enabled = true }: { entryId: string; enabled?: boolean }) {
  const [saved, setSaved] = useState<SavedPosition | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const key = `universe:reading-position:${entryId}`;
    try {
      const previous = JSON.parse(localStorage.getItem(key) || 'null');
      if (!window.location.hash && previous && previous.ratio > .02 && previous.ratio < .98) setSaved(previous);
    } catch { /* Browser storage is optional. */ }
    let moved = false, timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      if (!moved) return;
      const extent = document.documentElement.scrollHeight - window.innerHeight;
      const headings = [...document.querySelectorAll<HTMLElement>('.reader-article [id]')];
      const heading = headings.filter(item => item.getBoundingClientRect().top < 180).at(-1)?.id;
      const position: SavedPosition = { ratio: extent > 0 ? Math.max(0, Math.min(1, window.scrollY / extent)) : 0, heading, updatedAt: Date.now() };
      try { localStorage.setItem(key, JSON.stringify(position)); } catch { /* Optional preference. */ }
    };
    const scroll = () => { moved = true; clearTimeout(timer); timer = setTimeout(save, 250); };
    window.addEventListener('scroll', scroll, { passive: true }); window.addEventListener('pagehide', save);
    return () => { clearTimeout(timer); save(); window.removeEventListener('scroll', scroll); window.removeEventListener('pagehide', save); };
  }, [entryId, enabled]);
  if (!saved) return null;
  return <div className="reading-resume" role="status"><span>上次读到约 {Math.round(saved.ratio * 100)}%</span><button type="button" onClick={() => {
    const heading = saved.heading ? document.getElementById(saved.heading) : null;
    if (heading) heading.scrollIntoView({ block: 'start', behavior: 'smooth' });
    else window.scrollTo({ top: (document.documentElement.scrollHeight - window.innerHeight) * saved.ratio, behavior: 'smooth' });
    setSaved(null);
  }}>继续阅读</button><button type="button" onClick={() => setSaved(null)}>从头开始</button></div>;
}
