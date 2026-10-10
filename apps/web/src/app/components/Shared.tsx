import { Atom, Orbit, Binary, Compass, Sparkles, BookOpen, ArrowUpRight, Braces, Globe2, Sigma, Network } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { CSSProperties } from 'react';
import type { Domain, Entry, UniverseData } from '@universe/knowledge';
export const typeNames: Record<string,string> = {note:'笔记',article:'随笔',concept:'概念',definition:'定义',theorem:'定理',project:'项目',resource:'资源',book:'书籍',paper:'论文',lemma:'引理',proposition:'命题',conjecture:'猜想',problem:'问题',topic:'专题',person:'人物',course:'课程'};
export const maturityNames: Record<string,string> = {seed:'萌芽',growing:'生长中',evergreen:'常青'};
export const levelNames: Record<string,string> = {foundation:'基础',undergraduate:'本科',graduate:'研究生',advanced:'进阶',research:'研究',frontier:'前沿'};
export const accentStyle = (color?:string) => ({'--domain-color':color || '#a5c7dd'} as CSSProperties);
export function DomainIcon({icon,size=24}:{icon:string;size?:number}) { const I=({atom:Atom,orbit:Orbit,binary:Binary,compass:Compass,sparkles:Sparkles,book:BookOpen,code:Braces,code2:Braces,globe:Globe2,sigma:Sigma,network:Network} as Record<string,typeof Atom>)[icon.toLowerCase()] || Orbit; return <I size={size} strokeWidth={1.4}/>; }
export function typeLabel(type:string,data:UniverseData) { return data.contentTypes?.find(t=>t.id===type)?.label || typeNames[type] || type; }
export function descendants(id:string,domains:Domain[]):Set<string> {const ids = new Set([id]);let changed=true;while(changed){changed=false;for(const d of domains)if(d.parentId && ids.has(d.parentId) && !ids.has(d.id)){ids.add(d.id);changed=true;}}return ids;}
export function entryDate(date:string) {return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Asia/Shanghai'}).format(new Date(date));}
export function EntryCard({entry,data,compact=false}:{entry:Entry;data:UniverseData;compact?:boolean}) {const d=data.domains.find(d=>d.id===entry.domainId);return <Link className={`entry-card ${compact?'compact':''}`} to={`/notes/${entry.slug}`} style={accentStyle(d?.color)}><div className="entry-meta"><span className="domain-dot"/>{d?.name}<span className="meta-separator">/</span><span>{typeLabel(entry.type,data)}</span></div><h3>{entry.title}<ArrowUpRight size={17}/></h3>{!compact && <p>{entry.summary}</p>}<div className="entry-bottom"><span className={`maturity maturity-${entry.maturity}`}><span/>{maturityNames[entry.maturity]}</span><span>{entry.tags.slice(0,2).map(t=>`#${t}`).join('  ')}</span></div></Link>;}
export function Empty({title='这里还在等待第一颗种子',text='前往 Knowledge Studio，添加内容后便会出现在这里。'}:{title?:string;text?:string}) {return <div className="empty-state"><Sparkles size={28}/><h3>{title}</h3><p>{text}</p></div>;}
