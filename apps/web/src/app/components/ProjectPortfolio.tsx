import {useState} from 'react';
import {Link} from 'react-router-dom';
import Markdown from '@universe/ui/markdown';
import type {Entry} from '@universe/knowledge';
function http(value:unknown){try{const url=new URL(String(value));return url.protocol==='https:'?url.href:null;}catch{return null;}}
export default function ProjectPortfolio({entry,entries}:{entry:Entry;entries:Entry[]}){
 const metadata=entry.metadata||{};const [showDemo,setShowDemo]=useState(false);
 const sections=[['problem','问题背景'],['motivation','动机'],['architecture','技术架构'],['implementation','实现过程'],['lessons','学到了什么']] as const;
 const demo=http(metadata.demoUrl), source=http(metadata.sourceUrl);const images=String(metadata.screenshots||'').split(/\n/).map(http).filter((url):url is string=>!!url).slice(0,12);
 const related=String(metadata.relatedEntryIds||'').split(',').map(id=>entries.find(item=>item.id===id.trim())).filter((item):item is Entry=>!!item);
 return <div className="project-portfolio">{sections.filter(([key])=>metadata[key]).map(([key,label])=><section key={key}><h2>{label}</h2><Markdown content={String(metadata[key])} entries={entries} entrySlug={entry.slug}/></section>)}{(demo||source)&&<section><h2>项目演示与源码</h2><div className="portfolio-actions">{demo&&<><a href={demo} target="_blank" rel="noopener noreferrer">在新窗口打开演示 ↗</a><button type="button" onClick={()=>setShowDemo(!showDemo)}>{showDemo?'关闭嵌入演示':'加载嵌入演示'}</button></>}{source&&<a href={source} target="_blank" rel="noopener noreferrer">查看源代码 ↗</a>}</div>{demo&&showDemo&&<iframe className="project-demo" title={`${entry.title}演示`} src={demo} sandbox="allow-scripts" loading="lazy" referrerPolicy="no-referrer" allow=""/>}</section>}{images.length>0&&<section><h2>项目截图</h2><div className="project-screenshots">{images.map((url,index)=><figure key={url}><img src={url} alt={`${entry.title} 截图 ${index+1}`} loading="lazy" referrerPolicy="no-referrer"/></figure>)}</div></section>}{related.length>0&&<section><h2>相关知识</h2><ul>{related.map(item=><li key={item.id}><Link to={`/notes/${item.slug}`}>{item.title}</Link></li>)}</ul></section>}</div>;
}
