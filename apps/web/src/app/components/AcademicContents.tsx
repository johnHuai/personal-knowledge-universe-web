import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import Markdown, { getCitationKeys } from '@universe/ui/markdown';
import type { Entry, UniverseData } from '@universe/knowledge';

export const academicFields = new Set(['aliases', 'symbols', 'assumptions', 'statement', 'proofs', 'counterexamples', 'applications', 'citationKey', 'authors', 'year', 'doi', 'journal', 'edition', 'pdfUrl']);

export function readablePdfUrl(value: unknown, slug: string): string | null {
  if (typeof value !== 'string' || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
  if (/^\/api\/media\/[\w-]+(?:[?#]|$)/.test(value)) {
    const url = new URL(value, 'https://knowledge.invalid'); url.searchParams.set('entry', slug);
    return url.pathname + url.search;
  }
  try { const url = new URL(value); return url.protocol === 'https:' ? url.href : null; } catch { return null; }
}

function PdfReader({ entry }: { entry: Entry }) {
  const url = readablePdfUrl(entry.metadata?.pdfUrl, entry.slug);
  const [page, setPage] = useState(1), [opened, setOpened] = useState(false);
  useEffect(() => {
    const restore = () => {
      const match = window.location.hash.match(/^#pdf-page-(\d+)$/);
      if (match) { setPage(Math.min(100000, Math.max(1, Number(match[1])))); setOpened(true); document.getElementById('paper-document')?.scrollIntoView({ block: 'start' }); }
    };
    restore(); window.addEventListener('hashchange', restore); return () => window.removeEventListener('hashchange', restore);
  }, [entry.id]);
  if (!url) return null;
  const source = `${url.split('#')[0]}#page=${page}`;
  return <section className="reader-pdf" id="paper-document"><h2>原始文献</h2><div className="reader-pdf-controls"><button type="button" onClick={() => setOpened(!opened)}>{opened ? '收起 PDF' : '阅读 PDF'}</button><label>跳到页码 <input type="number" min="1" max="100000" value={page} onChange={event => setPage(Math.min(100000, Math.max(1, Number(event.target.value) || 1)))}/></label><a href={source} target="_blank" rel="noopener noreferrer">新窗口阅读 ↗</a></div>{opened && <><iframe title={`${entry.title} PDF，第 ${page} 页`} className="reader-pdf-frame" src={source} sandbox="" referrerPolicy="no-referrer"/><p className="reader-caption">页码对应 PDF 文件页序。若浏览器不支持内嵌 PDF，请在新窗口阅读。</p></>}</section>;
}

export default function AcademicContents({ entry, entries, data, position }: { entry: Entry; entries: Entry[]; data: UniverseData; position: 'before' | 'after' }) {
  const metadata = entry.metadata || {};
  const markdown = (content: string) => <Markdown content={content} entries={entries} entrySlug={entry.slug} macros={data.site?.mathMacros} aliases={data.aliases?.entries}/>;
  const fields = position === 'before' ? [['assumptions', '假设与适用条件'], ['statement', '陈述与结论']] : [['counterexamples', '反例与边界'], ['applications', '应用']];
  const symbols = (data.site?.symbols || []).filter(item => !item.domainId || item.domainId === entry.domainId);
  let proofs: { id: string; title: string; body: string; prerequisites?: string }[] = [];
  try { const parsed = JSON.parse(String(metadata.proofs || '[]')); if (Array.isArray(parsed)) proofs = parsed.filter(item => item && typeof item.body === 'string').slice(0, 30); } catch { /* Older free-form notes remain readable. */ }
  const citationText = [entry.body, ...['assumptions','statement','counterexamples','applications','symbols'].map(key => metadata[key]), ...proofs.map(item => item.body)].join('\n');
  const keys = getCitationKeys(citationText);
  const references = keys.map(key => entries.find(item => item.metadata?.citationKey === key && ['paper', 'book', 'resource'].includes(item.type))).filter((item): item is Entry => !!item);
  const citedBy = entries.filter(item => item.id !== entry.id && (metadata.citationKey && (item.wikiTargets?.includes(`@${metadata.citationKey}`) || getCitationKeys(item.body).includes(String(metadata.citationKey)))));
  const isLiterature = ['book', 'paper', 'resource'].includes(entry.type);
  return <div className={`academic-contents academic-contents-${position}`}>
    {position === 'before' && isLiterature && ['authors', 'year', 'journal', 'edition', 'doi'].some(key => metadata[key]) && <dl className="bibliographic-details">{([['authors', '作者'], ['year', '年份'], ['journal', '期刊 / 出版信息'], ['edition', '版本'], ['doi', 'DOI']] as const).map(([key, label]) => metadata[key] ? <div key={key}><dt>{label}</dt><dd>{key === 'doi' ? <a href={`https://doi.org/${encodeURIComponent(String(metadata[key]).replace(/^https?:\/\/(?:dx\.)?doi\.org\//, ''))}`} target="_blank" rel="noopener noreferrer">{metadata[key]}</a> : metadata[key]}</dd></div> : null)}</dl>}
    {position === 'before' && (symbols.length > 0 || metadata.symbols) && <details className="reader-symbols"><summary>符号与约定</summary>{metadata.symbols && markdown(String(metadata.symbols))}{symbols.length > 0 && <dl>{symbols.map(symbol => <div key={symbol.id}><dt>{markdown(`$${symbol.symbol}$`)}</dt><dd><strong>{symbol.meaning}</strong>{symbol.convention && <p>{symbol.convention}</p>}</dd></div>)}</dl>}</details>}
    {fields.map(([key, label]) => metadata[key] ? <section key={key} id={`academic-${key}`} className="academic-section"><h2>{label}</h2>{markdown(String(metadata[key]))}</section> : null)}
    {position === 'after' && proofs.length > 0 && <section className="academic-section"><h2>证明与不同思路</h2>{proofs.map((proof, index) => <details className="academic-proof" id={`proof-${String(proof.id || index + 1).replace(/[^\p{L}\p{N}_-]/gu, '')}`} key={proof.id || index}><summary>{proof.title || `证明 ${index + 1}`}</summary>{typeof proof.prerequisites === 'string' && proof.prerequisites && <div className="proof-prerequisites"><strong>使用的前置知识</strong>{markdown(proof.prerequisites)}</div>}{markdown(proof.body)}</details>)}</section>}
    {position === 'after' && <PdfReader entry={entry}/>}
    {position === 'after' && references.length > 0 && <section className="reader-bibliography"><h2>参考文献</h2><ol>{references.map(reference => <li key={reference.id} id={`reference-${reference.id}`}><Link to={`/notes/${encodeURIComponent(reference.id)}`}>{reference.title}</Link><span>{[reference.metadata?.authors, reference.metadata?.year, reference.metadata?.journal].filter(Boolean).join(' · ')}</span></li>)}</ol></section>}
    {position === 'after' && citedBy.length > 0 && <section className="reader-bibliography"><h2>引用这份文献的笔记</h2><ul>{citedBy.map(item => <li key={item.id}><Link to={`/notes/${encodeURIComponent(item.slug)}`}>{item.title}</Link></li>)}</ul></section>}
  </div>;
}
