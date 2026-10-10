import { Children, isValidElement, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import type { Entry } from '@universe/knowledge';
import 'katex/dist/katex.min.css';


type MarkdownNode = {
  type: string;
  value?: string;
  depth?: number;
  url?: string;
  alt?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hName?: string; hProperties?: Record<string, unknown> };
};

export interface Heading { id: string; title: string; level: number }

function plainText(node: MarkdownNode): string {
  if (node.type === 'image') return node.alt || '';
  return node.value ?? (node.children || []).map(plainText).join('');
}

function headingSlug(title: string): string {
  return title.normalize('NFKC').toLowerCase().replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || target)
    .replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-') || 'section';
}

function collectHeadings(tree: MarkdownNode, assign = false): Heading[] {
  const headings: Heading[] = [];
  const used = new Set<string>();
  function visit(node: MarkdownNode) {
    if (node.type === 'heading') {
      const original = plainText(node).replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || target);
      const explicit = original.match(/\s*\{#([\p{L}\p{N}_:-]+)\}\s*$/u);
      const title = explicit ? original.slice(0, explicit.index).trim() : original;
      const base = explicit ? headingSlug(explicit[1]) : headingSlug(title);
      let id = base;
      let suffix = 1;
      while (used.has(id)) id = `${base}-${suffix++}`;
      used.add(id);
      headings.push({ id, title, level: node.depth || 2 });
      if (assign) {
        node.data = { ...node.data, hProperties: { ...node.data?.hProperties, id } };
        const last = node.children?.at(-1);
        if (explicit && last?.type === 'text') last.value = last.value?.replace(/\s*\{#[\p{L}\p{N}_:-]+\}\s*$/u, '');
      }
    }
    node.children?.forEach(visit);
  }
  visit(tree);
  return headings;
}

export function extractHeadings(content: string): Heading[] {
  return collectHeadings(unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(content) as MarkdownNode);
}

/** Read wikilinks from prose only: a code example must never become a backlink. */
export function getWikiLinkTargets(content: string): string[] {
  const targets: string[] = [];
  const tree = unified().use(remarkParse).use(remarkMath).parse(content) as MarkdownNode;
  function visit(node: MarkdownNode) {
    if (['code', 'inlineCode', 'html', 'math', 'inlineMath', 'link', 'linkReference', 'image'].includes(node.type)) return;
    if (node.type === 'text') {
      for (const match of (node.value || '').matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)) {
        targets.push(match[1].split('#')[0].trim());
      }
    }
    node.children?.forEach(visit);
  }
  visit(tree);
  return [...new Set(targets.filter(Boolean))];
}

export function resolveWikiEntry(target: string, entries: Entry[], historical: Record<string, string> = {}): Entry | undefined {
  const key = target.split('#')[0].trim().normalize('NFKC').toLowerCase();
  if (!key) return undefined;
  const exact = entries.find(entry => entry.id.toLowerCase() === key || entry.slug.normalize('NFKC').toLowerCase() === key || entry.title.normalize('NFKC').toLowerCase() === key);
  if (exact) return exact;
  const renamed = Object.entries(historical).find(([alias]) => alias.normalize('NFKC').toLowerCase() === key)?.[1];
  if (renamed) { const entry = entries.find(item => item.slug === renamed); if (entry) return entry; }
  const aliases = entries.filter(entry => String(entry.metadata?.aliases || '').split(/[\n,，;；]/).some(alias => alias.trim().normalize('NFKC').toLowerCase() === key));
  return aliases.length === 1 ? aliases[0] : undefined;
}

export function getCitationKeys(content: string): string[] {
  const keys = new Set<string>();
  const tree = unified().use(remarkParse).use(remarkMath).parse(content) as MarkdownNode;
  function visit(node: MarkdownNode) {
    if (['code', 'inlineCode', 'html', 'math', 'inlineMath', 'link', 'linkReference'].includes(node.type)) return;
    if (node.type === 'text') for (const match of (node.value || '').matchAll(/\[@([^\],\s]+)(?:,\s*(?:p\.?|第)?\s*(\d+)\s*页?)?\]/g)) keys.add(match[1]);
    node.children?.forEach(visit);
  }
  visit(tree); return [...keys];
}

function remarkKnowledge({ entries, aliases = {} }: { entries: Entry[]; aliases?: Record<string, string> }) {
  return (tree: MarkdownNode) => {
    // Assign before transforming wikilinks so the table of contents uses the same text.
    collectHeadings(tree, true);
    const equations = new Map<string, string>(); let equation = 0;
    const callouts: Record<string,string> = { theorem:'定理',definition:'定义',proof:'证明',lemma:'引理',proposition:'命题',example:'例子',counterexample:'反例',hint:'提示',solution:'解答',intuition:'直觉',note:'笔记',warning:'注意',tip:'提示' };
    function enrich(node: MarkdownNode) {
      if (node.type === 'math') {
        const original = node.value || '';
        const number = original.match(/\\tag\{([^}]+)\}/)?.[1] || String(equation + 1); equation++;
        const label = original.match(/\\label\{([^}]+)\}/)?.[1];
        if (label) equations.set(label,number);
        node.value = original.replace(/\\(?:label|tag)\{[^}]+\}/g,'');
        node.data = { ...node.data, hProperties: { ...node.data?.hProperties, 'data-latex': original, 'data-equation': String(number), id: `eq-${headingSlug(label || String(number))}` } };
      }
      if (node.type === 'blockquote' && node.children?.[0]?.type === 'paragraph') {
        const paragraph = node.children[0], first = paragraph.children?.[0];
        const match = first?.value?.match(/^\[!([a-z]+)\]([+-])?\s*([^\n]*)(?:\n|$)/i);
        if (match && callouts[match[1].toLowerCase()]) {
          const kind = match[1].toLowerCase();
          const collapsible = !!match[2] || ['proof','hint','solution'].includes(kind);
          first!.value = first!.value!.slice(match[0].length);
          if (!plainText(paragraph).trim()) node.children.shift();
          node.data = { hName: collapsible ? 'details' : 'aside', hProperties: { className: ['academic-callout', `callout-${kind}`], ...(collapsible && match[2] === '+' ? { open:true } : {}) } };
          node.children.unshift({ type:'paragraph', data:{hName:collapsible?'summary':'header'}, children:[{type:'text',value:match[3] || callouts[kind]}] });
        }
      }
      node.children?.forEach(enrich);
    }
    enrich(tree);
    function visit(node: MarkdownNode) {
      if (!node.children || ['link', 'linkReference', 'code', 'inlineCode', 'html', 'math', 'inlineMath'].includes(node.type)) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text' || !child.value || (!child.value.includes('[[') && !child.value.includes('\\eqref{') && !child.value.includes('[@'))) {
          visit(child);
          return [child];
        }
        const replacement: MarkdownNode[] = [];
        let cursor = 0;
        for (const match of child.value.matchAll(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\\eqref\{([^}]+)\}|\[@([^\],\s]+)(?:,\s*(?:p\.?|第)?\s*(\d+)\s*页?)?\]/g)) {
          const start = match.index!;
          if (start > cursor) replacement.push({ type: 'text', value: child.value.slice(cursor, start) });
          if (match[3]) {
            const number = equations.get(match[3]);
            replacement.push(number ? { type:'link',url:`#eq-${headingSlug(match[3])}`,children:[{type:'text',value:`式（${number}）`}] } : {type:'text',value:`式（${match[3]}，未找到）`});
            cursor = start + match[0].length; continue;
          }
          if (match[4]) {
            const reference = entries.find(entry => ['book', 'paper', 'resource'].includes(entry.type) && entry.metadata?.citationKey === match[4]);
            const page = match[5] ? Math.max(1, Math.min(100000, Number(match[5]))) : null;
            const label = reference ? `[${reference.metadata?.authors || reference.title}${reference.metadata?.year ? `, ${reference.metadata.year}` : ''}${page ? `, p. ${page}` : ''}]` : `[引用待补充：${match[4]}]`;
            replacement.push(reference ? { type: 'link', url: `/notes/${encodeURIComponent(reference.id)}${page ? `#pdf-page-${page}` : ''}`, children: [{ type: 'text', value: label }] } : { type: 'text', value: label });
            cursor = start + match[0].length; continue;
          }
          const [target, fragment] = match[1].split('#');
          const entry = resolveWikiEntry(target, entries, aliases);
          const label = match[2] || match[1];
          replacement.push(entry ? {
            type: 'link',
            url: `/notes/${encodeURIComponent(target === entry.id ? entry.id : entry.slug)}${fragment ? `#${headingSlug(fragment)}` : ''}`,
            children: [{ type: 'text', value: label }],
          } : { type: 'text', value: label });
          cursor = start + match[0].length;
        }
        if (cursor < child.value.length) replacement.push({ type: 'text', value: child.value.slice(cursor) });
        return replacement;
      });
    }
    visit(tree);
  };
}

type HtmlNode = { type:string;tagName?:string;value?:string;properties?:Record<string,unknown>;children?:HtmlNode[] };
function rehypeEquations() {
  return (tree:HtmlNode) => {
    function visit(node:HtmlNode) {
      if (!node.children) return;
      node.children = node.children.map(child => {
        const code = child.tagName === 'pre' ? child.children?.find(item=>item.tagName==='code') : undefined;
        const properties = child.properties?.['data-latex'] ? child.properties : code?.properties;
        if (code && properties?.['data-latex']) {
          const { ['data-latex']:latex, ['data-equation']:number, id } = properties;
          delete properties.id;
          code.children = [{type:'text',value:String(latex).replace(/\\label\{[^}]+\}/g,'')}];
          return {type:'element',tagName:'figure',properties:{className:['reader-equation'],'data-latex':latex,'data-equation':number,id},children:[child]};
        }
        visit(child); return child;
      });
    }
    visit(tree);
  };
}

function Formula({source,number,children,id}:{source:string;number:string;children:ReactNode;id?:string}) {
  const [copied,setCopied] = useState(false), [error,setError] = useState(false);
  async function copy(){try{await navigator.clipboard.writeText(source);setCopied(true);setError(false);}catch{setError(true);}}
  return <figure id={id} className="reader-equation"><div className="equation-content">{children}</div><figcaption>（{number}）</figcaption><button type="button" className="equation-copy" onClick={()=>void copy()} aria-label={`复制公式 ${number} 的 LaTeX`}>{error?'复制失败，请选择源码':copied?'已复制':'复制 LaTeX'}</button>{error&&<details open><summary>LaTeX 源码</summary><pre>{source}</pre></details>}</figure>;
}

function ReaderImage({src,alt,title}:{src:string;alt:string;title?:string}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open,setOpen] = useState(false);
  useEffect(()=>{if(open)dialog.current?.showModal();},[open]);
  return <span className="reader-image"><button ref={trigger} type="button" className="reader-image-open" aria-label={`放大图片：${alt || '正文图片'}`} onClick={() => setOpen(true)}><img src={src} alt={alt} title={title} loading="lazy" decoding="async" referrerPolicy="no-referrer" /></button>{(title || alt) && <span className="reader-image-caption">{title || alt}</span>}{open && createPortal(<dialog ref={dialog} className="reader-lightbox" aria-label={alt || '图片查看'} onClose={() => {setOpen(false);trigger.current?.focus();}} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}><button type="button" className="reader-lightbox-close" onClick={() => dialog.current?.close()} autoFocus>关闭图片 ×</button><img src={src} alt={alt} referrerPolicy="no-referrer"/>{(title || alt) && <p>{title || alt}</p>}</dialog>,document.body)}</span>;
}

function KnowledgeLink({href,entry,children,title}:{href:string;entry:Entry;children:ReactNode;title?:string}) {
  const [open,setOpen] = useState(false); const id=useId();
  return <span className="knowledge-link" onMouseEnter={()=>setOpen(true)} onMouseLeave={()=>setOpen(false)}><a href={href} title={title} onFocus={()=>setOpen(true)} onBlur={()=>setOpen(false)} aria-describedby={open?id:undefined}>{children}</a><button type="button" className="concept-preview-toggle" aria-label={`预览：${entry.title}`} aria-expanded={open} onClick={()=>setOpen(!open)}>◌</button>{open&&<span id={id} role="tooltip" className="concept-preview"><strong>{entry.title}</strong><span>{entry.summary || '这个概念正在整理中。'}</span><a href={href}>打开完整笔记 →</a></span>}</span>;
}

/** For authored content allow relative site URLs and HTTPS/HTTP, never executable URLs. */
function safeUrl(value: string): string {
  const url = value.trim();
  if (/[\u0000-\u0020\u007f\\]/.test(url)) return '';
  if (url.startsWith('#') || (url.startsWith('/') && !url.startsWith('//'))) return url;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
  } catch { return ''; }
}

function Mermaid({ source }: { source: string }) {
  const reactId = useId();
  const [result, setResult] = useState<{ source: string; svg?: string; error?: string }>();
  useEffect(() => {
    let cancelled = false;
    const renderId = `knowledge-diagram-${reactId.replace(/[^\w-]/g, '')}`;
    async function render() {
      try {
        if (source.length > 40_000) throw new Error('图表内容过长，请缩小图表后重试。');
        const { default: mermaid } = await import('mermaid');
        if (cancelled) return;
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark', suppressErrorRendering: true,
          flowchart: { htmlLabels: false }, themeVariables: { fontFamily: 'system-ui, sans-serif', primaryColor: '#1c2b3d', primaryTextColor: '#e6eaf0', lineColor: '#8ca5bc' } });
        const rendered = await mermaid.render(renderId, source);
        if (!cancelled) setResult({ source, svg: rendered.svg });
      } catch {
        if (!cancelled) setResult({ source, error: '图表暂时无法绘制，请检查 Mermaid 语法。' });
      }
    }
    void render();
    return () => { cancelled = true; };
  }, [source, reactId]);
  const current = result?.source === source ? result : undefined;
  return <figure className="reader-diagram" aria-label="Mermaid 图表">
    {current?.svg ? <div className="reader-diagram-svg" dangerouslySetInnerHTML={{ __html: current.svg }} />
      : <p className="reader-diagram-status" role="status">{current?.error || '正在绘制图表…'}</p>}
    <details open={!!current?.error}><summary>查看图表源码</summary><pre><code>{source}</code></pre></details>
  </figure>;
}

function normalizeDisplayMath(content: string) {
  const tree=unified().use(remarkParse).use(remarkMath).parse(content) as MarkdownNode;
  const replacements: { start:number; end:number; value:string }[]=[];
  for(const paragraph of tree.children || []) {
    const item=paragraph.children?.[0]; const start=paragraph.position?.start.offset,end=paragraph.position?.end.offset;
    if(paragraph.type==='paragraph' && paragraph.children?.length===1 && item?.type==='inlineMath' && start!==undefined && end!==undefined && /^\$\$[^\n]+\$\$$/.test(content.slice(start,end))) replacements.push({start,end,value:`$$\n${item.value}\n$$`});
  }
  for(const item of replacements.reverse()) content=content.slice(0,item.start)+item.value+content.slice(item.end);
  return content;
}

export default function Markdown({ content, entries = [], entrySlug, macros = {}, aliases = {} }: { content: string; entries?: Entry[]; entrySlug?:string; macros?:Record<string,string>; aliases?:Record<string,string> }) {
  return <div className="reader-prose"><ReactMarkdown
    skipHtml
    remarkPlugins={[remarkGfm, remarkMath, [remarkKnowledge, { entries, aliases }]]}
    rehypePlugins={[rehypeEquations, [rehypeKatex, { strict: 'ignore', trust: false, throwOnError: false, macros: {...macros}, maxExpand: 1000 }], [rehypeHighlight, { detect: false, ignoreMissing: true }]]}
    urlTransform={safeUrl}
    components={{
      a({ href, children, title }) {
        if (!href) return <span>{children}</span>;
        const external = /^https?:\/\//i.test(href);
        const noteSlug = href.match(/^\/notes\/([^#?]+)/)?.[1];
        const entry = noteSlug && entries.find(item=>encodeURIComponent(item.slug)===noteSlug || encodeURIComponent(item.id)===noteSlug);
        if (entry) return <KnowledgeLink href={href} entry={entry} title={title}>{children}</KnowledgeLink>;
        return <a href={href} title={title} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{children}</a>;
      },
      img({ src, alt, title }) {
        let imageSrc=src;
        if(src&&entrySlug&&/^\/api\/media\/[\w-]+(?:\?|$)/.test(src)){const url=new URL(src,'https://knowledge.invalid');url.searchParams.set('entry',entrySlug);imageSrc=url.pathname+url.search;}
        return imageSrc ? <ReaderImage src={imageSrc} alt={alt || ''} title={title}/> : <span>{alt}</span>;
      },
      figure({node,children,...props}) {
        const source = node?.properties?.['data-latex'] ?? node?.properties?.dataLatex;
        const number = node?.properties?.['data-equation'] ?? node?.properties?.dataEquation;
        return source ? <Formula source={String(source)} number={String(number)} id={props.id}>{children}</Formula> : <figure {...props}>{children}</figure>;
      },
      code({ className, children }) {
        return className?.split(' ').includes('language-mermaid')
          ? <Mermaid source={String(children).replace(/\n$/, '')} />
          : <code className={className}>{children}</code>;
      },
      pre({ children }) {
        const child = Children.toArray(children)[0];
        const isMermaid = isValidElement<{ className?: string }>(child) && child.props.className?.split(' ').includes('language-mermaid');
        return isMermaid ? <>{children}</> : <pre tabIndex={0}>{children}</pre>;
      },
      table({ children }) { return <div className="reader-table-scroll" tabIndex={0}><table>{children}</table></div>; },
    }}
  >{normalizeDisplayMath(content)}</ReactMarkdown></div>;
}

import './reader.css';
