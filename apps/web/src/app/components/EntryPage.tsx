import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight, BookOpen, CalendarDays, GitBranch, Link2, Sprout } from 'lucide-react';
import Markdown, { extractHeadings, getWikiLinkTargets, resolveWikiEntry } from '@universe/ui/markdown';
import type { Entry, UniverseData } from '@universe/knowledge';
import ReadingTools, {useReadingPreferences} from './ReadingTools';
import ProjectPortfolio from './ProjectPortfolio';
import {ReadingSequence} from './Topics';
import AcademicContents, { academicFields } from './AcademicContents';
import ReadingPosition from './ReadingPosition';


const maturityLabels: Record<string, string> = { seed: '萌芽笔记', growing: '持续生长', evergreen: '常青知识' };
const typeLabels: Record<string, string> = { note: '笔记', concept: '概念', definition: '定义', theorem: '定理', lemma: '引理', proposition: '命题', corollary: '推论', conjecture: '猜想', problem: '问题', article: '文章', book: '书籍', paper: '论文', project: '项目', resource: '资源', course: '课程', person: '人物', topic: '专题', roadmap: '学习路线' };
const prerequisiteTypes = new Set(['prerequisite', 'prerequisites', 'depends_on', 'depends-on', 'depends on']);
const sourceNoteTypes = new Set(['note', 'article']);
const containedKnowledgeTypes = new Set(['concept', 'definition', 'theorem', 'lemma', 'proposition', 'corollary', 'conjecture', 'problem']);

function validExternalUrl(value: string): string | null {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { return null; }
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Shanghai' }).format(date);
}

function EntryLinks({ title, entries, icon = false, level = 3, typeNames }: { title: string; entries: Entry[]; icon?: boolean; level?: 2 | 3; typeNames?: Record<string, string> }) {
  if (!entries.length) return null;
  const Heading = level === 2 ? 'h2' : 'h3';
  return <section className="reader-related-group"><Heading>{icon && <Link2 size={13} aria-hidden="true" />}{title}<span>{entries.length}</span></Heading>
    <ul>{entries.map(entry => <li key={entry.id}><Link to={`/notes/${encodeURIComponent(entry.slug)}`}><span>{entry.title}</span>{typeNames && <small className="reader-related-type">{typeNames[entry.type] || entry.type}</small>}<ArrowUpRight size={13} aria-hidden="true" /></Link></li>)}</ul>
  </section>;
}

export default function EntryPage({ data, initialEntry, preview = false }: { data: UniverseData; initialEntry?:Entry|null; preview?:boolean }) {
  const { slug = '' } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const listedEntry = preview || initialEntry?.slug===slug || initialEntry?.id===slug ? initialEntry : undefined;
  const reading=useReadingPreferences();
  const [remote, setRemote] = useState<{ slug: string; entry: Entry | null; error?: string; missing?: boolean }>();
  useEffect(() => {
    if (listedEntry) return;
    const controller = new AbortController();
    setRemote(undefined);
    async function loadEntry() {
      try {
        const response = await fetch(`/api/public/entries/${encodeURIComponent(slug)}`, { credentials: 'same-origin', signal: controller.signal });
        if (response.status === 404 || response.status === 403) {
          setRemote({ slug, entry: null, missing: true });
          return;
        }
        if (!response.ok) throw new Error('内容暂时无法读取，请稍后重试。');
        const payload = await response.json() as Entry | { entry: Entry };
        const entry = 'entry' in payload ? payload.entry : payload;
        if (!entry || entry.status !== 'published' || !['public', 'unlisted'].includes(entry.visibility)) {
          setRemote({ slug, entry: null, missing: true });
          return;
        }
        setRemote({ slug, entry });
      } catch (error) {
        if (controller.signal.aborted) return;
        setRemote({ slug, entry: null, error: error instanceof Error ? error.message : '内容加载失败。' });
      }
    }
    void loadEntry();
    return () => controller.abort();
  }, [slug, listedEntry]);

  const currentRemote = remote?.slug === slug ? remote : undefined;
  const entry = listedEntry || currentRemote?.entry;
  useEffect(() => {
    if (!entry) return;
    let frame = 0;
    const follow = () => { frame = requestAnimationFrame(() => {
      let id = ''; try { id = decodeURIComponent(window.location.hash.slice(1)); } catch { return; }
      if (!id) return;
      const target = document.getElementById(id); if (!target) return;
      let parent: Element | null = target;
      while (parent) { if (parent instanceof HTMLDetailsElement) parent.open = true; parent = parent.parentElement; }
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    }); };
    follow(); window.addEventListener('hashchange', follow);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('hashchange', follow); };
  }, [entry?.id, entry?.body]);
  useEffect(() => {
    if (entry && !preview && slug !== entry.slug) navigate(`/notes/${encodeURIComponent(entry.slug)}${window.location.hash}`, { replace: true });
  }, [entry, preview, slug, navigate]);
  useEffect(() => { if (entry) document.title = `${entry.title} · ${data.settings.title}`; }, [entry, data.settings.title]);
  const publicEntries = useMemo(() => data.entries.filter(item => item.status === 'published' && item.visibility === 'public'), [data.entries]);
  const allEntries = useMemo(() => entry && !publicEntries.some(item => item.id === entry.id) ? [...publicEntries, entry] : publicEntries, [publicEntries, entry]);
  const noteKnowledge = useMemo(() => {
    const byId = new Map(publicEntries.map(item => [item.id, item]));
    const contained = new Map<string, Entry>();
    const sources = new Map<string, Entry>();
    // Provenance metadata is private. Reader links use only the public catalog and public relations.
    if (entry && byId.has(entry.id)) data.relations.forEach(relation => {
      if (relation.type.toLowerCase() !== 'contains') return;
      const source = byId.get(relation.sourceId);
      const target = byId.get(relation.targetId);
      if (!source || !target || source.id === target.id || !sourceNoteTypes.has(source.type) || !containedKnowledgeTypes.has(target.type)) return;
      if (source.id === entry.id) contained.set(target.id, target);
      if (target.id === entry.id) sources.set(source.id, source);
    });
    return { contained: [...contained.values()], sources: [...sources.values()] };
  }, [entry, publicEntries, data.relations]);
  const knowledgeTypeNames = useMemo(() => ({ ...typeLabels, ...Object.fromEntries(data.contentTypes.map(type => [type.id, type.label])) }), [data.contentTypes]);
  const connections = useMemo(() => {
    if (!entry) return { prerequisites: [], outgoing: [], backlinks: [] };
    const byId = new Map(allEntries.map(item => [item.id, item]));
    const prerequisites = new Set<string>();
    const outgoing = new Set<string>();
    const backlinks = new Set<string>();
    data.relations.forEach(relation => {
      const relationType = relation.type.toLowerCase();
      if (relation.sourceId === entry.id && byId.has(relation.targetId)) {
        if (prerequisiteTypes.has(relationType)) prerequisites.add(relation.targetId);
        else outgoing.add(relation.targetId);
      }
      if (relation.targetId === entry.id && byId.has(relation.sourceId)) {
        backlinks.add(relation.sourceId);
      }
    });
    getWikiLinkTargets(entry.body).forEach(target => { const linked = resolveWikiEntry(target, allEntries, data.aliases?.entries); if (linked) outgoing.add(linked.id); });
    allEntries.forEach(candidate => {
      if (candidate.id !== entry.id && ((candidate as Entry & {wikiTargets?:string[]}).wikiTargets||getWikiLinkTargets(candidate.body)).some(target => resolveWikiEntry(target, allEntries, data.aliases?.entries)?.id === entry.id)) backlinks.add(candidate.id);
    });
    const entriesFor = (ids: Set<string>) => [...ids].filter(id => id !== entry.id).map(id => byId.get(id)!).filter(Boolean);
    return { prerequisites: entriesFor(prerequisites), outgoing: entriesFor(outgoing), backlinks: entriesFor(backlinks) };
  }, [entry, allEntries, data.relations, data.aliases?.entries]);
  const headings = useMemo(() => extractHeadings(entry?.body || ''), [entry?.body]);

  if (!entry) return <div className="reader-state" aria-live="polite">
    <BookOpen size={30} strokeWidth={1.3} aria-hidden="true" />
    <p className="reader-eyebrow">KNOWLEDGE LIBRARY</p>
    <h1>{currentRemote?.missing ? '这页知识尚未公开' : currentRemote?.error ? '暂时无法打开这页内容' : '正在打开知识页面…'}</h1>
    <p>{currentRemote?.missing ? '链接可能已变更，或内容仍在整理中。' : currentRemote?.error || '为思考留一点安静的空间。'}</p>
    {currentRemote && <Link className="reader-return" to="/knowledge"><ArrowLeft size={15} /> 返回知识库</Link>}
  </div>;

  const domain = data.domains.find(item => item.id === entry.domainId);
  const typeDefinition = data.contentTypes.find(item => item.id === entry.type);
  const typeLabel = typeDefinition?.label || typeLabels[entry.type] || entry.type;
  const projectUrl = validExternalUrl(entry.url);
  const updatedAt = formatDate(entry.updatedAt);
  const projectFields=new Set(['problem','motivation','architecture','implementation','lessons','demoUrl','sourceUrl','screenshots','relatedEntryIds']);
  const metadataFields = Object.entries(entry.metadata || {}).filter(([key, value]) => !/^(?:import|internal|_|publication|deleted|working|version)/i.test(key) && !projectFields.has(key) && !academicFields.has(key) && typeDefinition?.fields.some(field=>field.key===key) && value !== '' && value !== null && value !== undefined);
  const contentWords = entry.body.replace(/```[\s\S]*?```/g, '').replace(/[^\p{L}\p{N}\s]/gu, '');
  const chineseCount = (contentWords.match(/\p{Script=Han}/gu) || []).length;
  const wordCount = contentWords.replace(/\p{Script=Han}/gu, '').split(/\s+/).filter(Boolean).length;
  const readingMinutes = Math.max(1, Math.ceil(chineseCount / 350 + wordCount / 220));
  const hasConnections = connections.prerequisites.length + connections.outgoing.length + connections.backlinks.length > 0;

  return <div className={`reader-page reader-width-${reading.value.width}`} data-reader-theme={reading.value.theme} style={reading.style}>
    <ReadingTools value={reading.value} onChange={reading.update}/>
    <ReadingPosition key={entry.id} entryId={entry.id} enabled={!preview}/>
    <nav className="reader-breadcrumb" aria-label="面包屑导航"><Link to="/knowledge">知识库</Link><span>/</span>{domain && <><Link to={`/domains/${encodeURIComponent(domain.slug)}`}>{domain.name}</Link><span>/</span></>}<span>{typeLabel}</span></nav>
    <div className="reader-layout">
      <article className="reader-article">
        <header className="reader-header">
          <div className="reader-kicker"><span className="reader-type" style={domain ? { color: domain.color } : undefined}>{typeLabel}</span><span className="reader-maturity"><Sprout size={13} aria-hidden="true" />{maturityLabels[entry.maturity] || entry.maturity}</span>{entry.visibility === 'unlisted' && <span className="reader-unlisted">仅通过链接访问</span>}</div>
          <h1>{entry.title}</h1>
          {entry.summary && <p className="reader-summary">{entry.summary}</p>}
          <div className="reader-meta">{updatedAt && <span><CalendarDays size={13} aria-hidden="true" /><time dateTime={entry.updatedAt}>{updatedAt}</time> 更新</span>}<span><BookOpen size={13} aria-hidden="true" />约 {readingMinutes} 分钟阅读</span>{entry.level && <span>{entry.level}</span>}</div>
          {!!entry.tags.length && <ul className="reader-tags" aria-label="标签">{entry.tags.map(tag => <li key={tag}>#{tag}</li>)}</ul>}
          {projectUrl && <a className="reader-project-link" href={projectUrl} target="_blank" rel="noopener noreferrer">{entry.type === 'project' ? '访问项目' : '访问原始资源'}<ArrowUpRight size={15} aria-hidden="true" /></a>}
        </header>
        {noteKnowledge.sources.length > 0 && <div className="reader-note-knowledge reader-source-notes"><EntryLinks title="来源笔记" entries={noteKnowledge.sources} level={2} icon /></div>}
        {!!headings.length && <details className="reader-mobile-toc"><summary>本页目录 · {headings.length} 节</summary><nav aria-label="本页目录">{headings.map(heading => <a key={heading.id} href={`#${heading.id}`} style={{ paddingInlineStart: `${Math.min(heading.level - 1, 3) * 12}px` }}>{heading.title}</a>)}</nav></details>}
        <AcademicContents entry={entry} entries={allEntries} data={data} position="before"/>
        {entry.body ? <Markdown content={entry.body} entries={allEntries} entrySlug={entry.slug} macros={data.site?.mathMacros} aliases={data.aliases?.entries}/> : <p className="reader-empty-content">这页知识正在整理，正文即将补充。可以通过右侧的知识联系继续探索。</p>}
        <AcademicContents entry={entry} entries={allEntries} data={data} position="after"/>
        {noteKnowledge.contained.length > 0 && <div className="reader-note-knowledge"><EntryLinks title="本文知识条目" entries={noteKnowledge.contained} level={2} typeNames={knowledgeTypeNames}/><p>在独立页面阅读定义、概念与定理，也可以继续在原文中查看上下文。</p></div>}
        {entry.type==='project'&&<ProjectPortfolio entry={entry} entries={allEntries}/>}
        <ReadingSequence data={data} entryId={entry.id}/>
        {!!metadataFields.length && <section className="reader-metadata"><h2>补充信息</h2><dl>{metadataFields.map(([key, value]) => {
          const field = typeDefinition?.fields.find(item => item.key === key);
          const url = field?.type === 'url' ? validExternalUrl(String(value)) : null;
          const target = field?.type === 'node' ? allEntries.find(item=>item.id===value) : undefined;
          let text=String(value); if(field?.type==='multiselect'){try{const list=JSON.parse(text);if(Array.isArray(list))text=list.join(' · ');}catch{}}
          return <div key={key}><dt>{field?.label || key}</dt><dd>{field?.type==='markdown'?<Markdown content={text} entries={allEntries} entrySlug={entry.slug} macros={data.site?.mathMacros} aliases={data.aliases?.entries}/>:field?.type==='node'?(target?<Link to={`/notes/${encodeURIComponent(target.id)}`}>{target.title}</Link>:<span>关联内容尚未公开</span>):url ? <a href={url} target="_blank" rel="noopener noreferrer">{text}<ArrowUpRight size={12} aria-hidden="true" /></a> : text}</dd></div>;
        })}</dl></section>}
        <footer className="reader-footer"><span><GitBranch size={15} aria-hidden="true" />知识在连接中生长</span><Link to="/garden">继续探索数字花园<ArrowUpRight size={14} aria-hidden="true" /></Link></footer>
      </article>
      <aside className="reader-sidebar" aria-label="目录与知识联系">
        <div className="reader-sidebar-inner">
          {!!headings.length && <nav className="reader-toc" aria-label="本页目录"><h2>ON THIS PAGE <span>目录</span></h2><ol>{headings.map(heading => <li key={heading.id} style={{ paddingInlineStart: `${Math.min(heading.level - 1, 3) * 12}px` }}><a href={`#${heading.id}`}>{heading.title}</a></li>)}</ol></nav>}
          <div className="reader-connections"><h2>CONNECTED KNOWLEDGE <span>知识联系</span></h2><EntryLinks title="前置知识" entries={connections.prerequisites} /><EntryLinks title="向外连接" entries={connections.outgoing} icon /><EntryLinks title="反向链接" entries={connections.backlinks} icon />{!hasConnections && <p className="reader-connections-empty">这颗知识种子正在等待新的连接。</p>}</div>
        </div>
      </aside>
    </div>
  </div>;
}
