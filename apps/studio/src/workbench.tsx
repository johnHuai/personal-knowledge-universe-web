import type { ReactNode } from 'react';
import type { Entry, UniverseData } from '@universe/knowledge';
export type Run = (action: () => Promise<unknown>, message: string) => Promise<boolean>;
export interface PanelProps { data: UniverseData; run: Run; busy: boolean; onDraftSaved?: (result: WorkEntry, message?: string) => void }
export interface Revision { id: string; at: string; reason: string; entry: Entry }
export interface WorkEntry { entry: Entry; published: Entry | null; version: number; history: Revision[] }
export interface Preferences { favorites?: string[]; pinned?: string[]; graphLayout?: Record<string, { x: number; y: number }>; [key: string]: unknown }
export interface Learning { status: string; mastery: number; resource: string; exercises: string; questions: string; reviewAt: string }
export interface Collection { id: string; title: string; description: string; entryIds: string[]; visibility: 'public' | 'private' }
export interface Curation { collections: Collection[]; domains: Record<string, { intro: string; startEntryIds: string[]; featuredEntryIds: string[]; roadmapIds: string[] }> }
export function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) { return <label className={`studio-field ${wide ? 'studio-wide' : ''}`}><span>{label}</span>{children}</label>; }
export const slugify = (value: string) => value.trim().toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-+|-+$/g, '');
export function domainLabel(data: UniverseData, id: string) {
  const names: string[] = []; const seen = new Set<string>(); let current = data.domains.find(item => item.id === id);
  while (current && !seen.has(current.id)) { seen.add(current.id); names.unshift(current.name); current = data.domains.find(item => item.id === current!.parentId); }
  return names.join(' / ');
}
export function Diff({ before, after }: { before: Entry | null; after: Entry }) {
  const previous = before?.body.split('\n') || []; const next = after.body.split('\n');
  const labels: Record<string, string> = { title: '标题', summary: '摘要', domainId: '所属领域', visibility: '可见性', status: '发布状态', type: '内容类型', url: '外部链接', tags: '标签', maturity: '成熟度', featured: '首页精选' };
  const changed = Object.keys(labels).filter(key => JSON.stringify(before?.[key as keyof Entry]) !== JSON.stringify(after[key as keyof Entry]));
  const display = (value: unknown) => value === undefined ? '—' : Array.isArray(value) ? value.join('、') : String(value);
  return <div className="workbench-diff"><p className="studio-help">{before ? '彩色行显示两版正文的不同之处。' : '新内容，尚无发布版本。'}</p>{changed.length > 0 && <div className="diff-fields">{changed.map(key => <div key={key}><strong>{labels[key]}</strong><del>{display(before?.[key as keyof Entry])}</del><span>→ {display(after[key as keyof Entry])}</span></div>)}</div>}<div className="workbench-diff-grid"><section><h4>之前</h4><strong>{before?.title || '未发布'}</strong><pre>{previous.map((line, index) => <span className={line !== next[index] ? 'diff-removed' : ''} key={index}>{line || ' '}<br /></span>)}</pre></section><section><h4>当前草稿</h4><strong>{after.title}</strong><pre>{next.map((line, index) => <span className={line !== previous[index] ? 'diff-added' : ''} key={index}>{line || ' '}<br /></span>)}</pre></section></div></div>;
}
