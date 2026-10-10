import {Link,useParams} from 'react-router-dom';
import type {UniverseData} from '@universe/knowledge';
import {Empty,EntryCard} from './Shared';
export type PublicPresentation={collections:{id:string;title:string;description:string;entryIds:string[];visibility:'public'|'private'}[];domains:Record<string,{intro:string;startEntryIds:string[];featuredEntryIds:string[];roadmapIds:string[]}>};
export function presentation(data:UniverseData):PublicPresentation{return (data as UniverseData&{presentation?:PublicPresentation}).presentation||{collections:[],domains:{}};}
export default function Topics({data}:{data:UniverseData}){
 const {id}=useParams();const all=presentation(data).collections.filter(item=>item.visibility==='public');const topic=id?all.find(item=>item.id===id):undefined;
 if(id&&!topic)return <Empty title="专题尚未公开" text="可以先浏览其他专题合集。"/>;
 const entries=topic?.entryIds.map(entryId=>data.entries.find(entry=>entry.id===entryId)).filter(item=>!!item)||[];
 return <div className="page-content topics-page"><div className="page-heading"><div className="eyebrow">CONNECTED READING</div><h1>{topic?.title||'沿着一个问题，深入阅读。'}</h1><p>{topic?.description||'把零散知识编成连续的章节，循着思考的次序前行。'}</p></div>{topic?<><Link className="button button-small" to="/collections">← 所有专题</Link><ol className="topic-chapters">{entries.map((entry,index)=><li key={entry.id}><span className="chapter-number">{String(index+1).padStart(2,'0')}</span><EntryCard entry={entry} data={data}/></li>)}</ol>{!entries.length&&<Empty title="章节正在编排" text="公开笔记加入后会出现在这里。"/>}</>:<div className="content-grid">{all.map(item=><Link className="topic-card" key={item.id} to={`/collections/${encodeURIComponent(item.id)}`}><span className="eyebrow">{item.entryIds.filter(entryId=>data.entries.some(entry=>entry.id===entryId)).length} CHAPTERS</span><h2>{item.title}</h2><p>{item.description}</p><span>开始阅读 →</span></Link>)}{!all.length&&<Empty title="专题正在编排" text="这里将连接值得连续阅读的知识。"/>}</div>}</div>;
}
export function ReadingSequence({data,entryId}:{data:UniverseData;entryId:string}){
 const topics=presentation(data).collections.filter(item=>item.visibility==='public'&&item.entryIds.includes(entryId));
 return <>{topics.map(topic=>{const entries=topic.entryIds.map(id=>data.entries.find(entry=>entry.id===id)).filter(item=>!!item);const index=entries.findIndex(item=>item.id===entryId);return <nav className="reading-sequence" key={topic.id} aria-label={`专题：${topic.title}`}><Link to={`/collections/${encodeURIComponent(topic.id)}`}>专题 · {topic.title}<small>第 {index+1} / {entries.length} 篇</small></Link><div>{entries[index-1]?<Link to={`/notes/${entries[index-1].slug}`}><small>← 上一篇</small>{entries[index-1].title}</Link>:<span/>}{entries[index+1]&&<Link to={`/notes/${entries[index+1].slug}`}><small>下一篇 →</small>{entries[index+1].title}</Link>}</div></nav>;})}</>;
}
