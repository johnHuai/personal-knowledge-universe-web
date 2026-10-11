import { useState } from 'react';
import { Download } from 'lucide-react';
import { zip, unzip, strToU8, strFromU8 } from 'fflate';
import { stringify } from 'yaml';
import { request, mutate } from '@universe/knowledge/api';
import type { UniverseData } from '@universe/knowledge';
type Run=(action:()=>Promise<unknown>,message:string)=>Promise<boolean>;
interface Archive {schemaVersion:number;exportedAt:string;state:UniverseData;media:{id:string;name:string;mime:string;url:string;size:number;archivePath?:string}[]}
interface Preview {revision:string;counts:Record<string,{total:number;overwrite:number}>;warning:string}
interface Job {id:string;status:string;done:number;total:number|null;received:number[]}
interface Resume {id:string;sha256:string;mediaMap:Record<string,string>;preview?:Preview}
const key='universe-restore-job-v04';
const labels:Record<string,string>={entries:'笔记与知识节点',domains:'领域',relations:'关系',roadmaps:'学习路线',contentTypes:'内容类型',relationTypes:'关系类型'};
function download(bytes:Uint8Array,name:string){const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:'application/zip'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function base64(bytes:Uint8Array){let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(binary);}
const hash=async(bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),b=>b.toString(16).padStart(2,'0')).join('');
const compress=(files:Record<string,Uint8Array>)=>new Promise<Uint8Array>((resolve,reject)=>zip(files,{level:6},(err,data)=>err?reject(err):resolve(data)));
function unpack(bytes:Uint8Array){return new Promise<Record<string,Uint8Array>>((resolve,reject)=>{let total=0,count=0,invalid=false;unzip(bytes,{filter:item=>{const limit=item.name==='universe.json'?64_000_000:5_000_000;if(++count>20000||item.name.includes('\\')||item.name.startsWith('/')||item.name.split('/').some(p=>p==='..')||(total+=item.originalSize)>250_000_000||item.originalSize>limit){invalid=true;return false;}return item.name==='universe.json'||item.name.startsWith('media/');}},(err,data)=>err?reject(err):invalid?reject(new Error('压缩包路径、文件数或解压大小超出限制。')):resolve(data));});}
function readResume():Resume|null{try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}}
function saveResume(value:Resume){try{localStorage.setItem(key,JSON.stringify(value));}catch{}}
export default function TransferPanel({run,busy}:{run:Run;busy:boolean}){
 const [status,setStatus]=useState(''),[error,setError]=useState(''),[working,setWorking]=useState(false);
 const [archive,setArchive]=useState<Archive|null>(null),[images,setImages]=useState<Record<string,Uint8Array>>({}),[preview,setPreview]=useState<Preview|null>(null);
 const [confirmed,setConfirmed]=useState(false),[resume,setResume]=useState<Resume|null>(()=>readResume()),[job,setJob]=useState<Job|null>(null);
 async function backup(markdownOnly=false){setWorking(true);setError('');try{
  const manifest=await request<Omit<Archive,'state'>&{revision:string;parts:number;totalBytes:number}>('/backup/manifest');const buffer=new Uint8Array(manifest.totalBytes);let offset=0;
  for(let i=0;i<manifest.parts;i++){setStatus(`正在导出知识分块 ${i+1}/${manifest.parts}…`);const part=await request<{base64:string}>(`/backup/chunks/${i}?revision=${manifest.revision}`);const bytes=Uint8Array.from(atob(part.base64),c=>c.charCodeAt(0));buffer.set(bytes,offset);offset+=bytes.length;}
  if(offset!==manifest.totalBytes)throw new Error('导出分块大小不一致，请重试。');const data={...manifest,...JSON.parse(strFromU8(buffer))} as Archive;const files:Record<string,Uint8Array>={};
  for(const [i,item]of data.media.entries()){setStatus(`正在收集附件 ${i+1}/${data.media.length}…`);const response=await fetch(item.url,{credentials:'include'});if(!response.ok)throw new Error(`附件 ${item.name} 下载失败；未生成不完整备份。`);item.archivePath=`media/${item.id}.${item.mime==='image/jpeg'?'jpg':item.mime.split('/')[1]}`;files[item.archivePath]=new Uint8Array(await response.arrayBuffer());if(files[item.archivePath].length!==item.size)throw new Error(`附件 ${item.name} 大小不一致。`);}
  for(const entry of data.state.entries){let body=entry.body;for(const item of data.media)body=body.replaceAll(`/api/media/${item.id}`,`../${item.archivePath}`);files[`notes/${entry.slug}.md`]=strToU8(`---\n${stringify({...Object.fromEntries(Object.entries(entry.metadata||{}).filter(([key])=>!/^(import|internal|sync|draft|version)/i.test(key))),universe_id:entry.metadata?.importIdentity||entry.id,title:entry.title,slug:entry.slug,type:entry.type,domain:entry.domainId,tags:entry.tags,summary:entry.summary,maturity:entry.maturity,visibility:entry.visibility})}---\n\n${body}`);}
  for(const name of Object.keys(files).filter(name=>name.startsWith('notes/'))){let note=strFromU8(files[name]);for(const item of data.media)note=note.replaceAll('/api/media/'+item.id,'../'+item.archivePath);files[name]=strToU8(note);}
  if(!markdownOnly)files['universe.json']=strToU8(JSON.stringify(data));files['README.txt']=strToU8('包含私人内容，请妥善保存。notes 为 Markdown；media 为附件。完整恢复请选择 universe.json 所在的 ZIP。无登录凭据。');
  if(Object.keys(files).length>20000||Object.values(files).reduce((sum,value)=>sum+value.length,0)>250_000_000||(files['universe.json']?.length||0)>64_000_000)throw new Error('完整备份超过恢复容量上限，请减少附件或分开导出。');setStatus('正在打包备份…');const bytes=await compress(files);if(bytes.length>100_000_000)throw new Error('ZIP 超过 100 MB 上限，请拆分保管。');download(bytes,`knowledge-universe-${markdownOnly?'markdown-':''}${new Date().toISOString().slice(0,10)}.zip`);
  if(!markdownOnly)await mutate('/operations/backup-record','POST',{bytes:bytes.length,revision:manifest.revision}).catch(()=>{});setStatus('下载已生成，知识数据与全部附件已收集。');
 }catch(e){setError(e instanceof Error?e.message:'导出失败。');}finally{setWorking(false);}}
 async function inspect(file?:File){setArchive(null);setPreview(null);setConfirmed(false);setError('');if(!file)return;setWorking(true);try{
  if(file.size>100_000_000)throw new Error('备份压缩包最多 100 MB。');const content=await unpack(new Uint8Array(await file.arrayBuffer()));if(!content['universe.json'])throw new Error('压缩包缺少 universe.json，请选择完整备份。');const value=JSON.parse(strFromU8(content['universe.json'])) as Archive;
  if(!Array.isArray(value.media)||value.media.length>10000)throw new Error('附件索引无效。');for(const item of value.media)if(!item.archivePath||!item.archivePath.startsWith('media/')||!content[item.archivePath]||content[item.archivePath].length!==item.size)throw new Error(`附件 ${item.name} 缺失或大小不一致。`);
  const bytes=strToU8(JSON.stringify({schemaVersion:value.schemaVersion,state:value.state})),sha256=await hash(bytes),parts=Math.ceil(bytes.length/1_000_000);if(bytes.length>64_000_000)throw new Error('知识数据最多 64 MB。');let saved=readResume(),current:Job|null=null;
  if(saved?.sha256===sha256){try{current=await request<Job>(`/backup/jobs/${saved.id}`);}catch{saved=null;}}else if(saved)throw new Error('已有恢复任务，请先移除该任务再选择另一份备份。');
  if(!saved){current=await mutate<Job>('/backup/jobs','POST',{parts,totalBytes:bytes.length,sha256});saved={id:current.id,sha256,mediaMap:{}};saveResume(saved);}setResume(saved);
  if(!current||current.status==='uploading')for(let i=0;i<parts;i++){if(current?.received?.includes(i))continue;const chunk=bytes.subarray(i*1_000_000,(i+1)*1_000_000);setStatus(`正在校验并上传分块 ${i+1}/${parts}…`);await mutate(`/backup/jobs/${saved.id}/chunks/${i}`,'PUT',{base64:base64(chunk),sha256:await hash(chunk)});}
  const check=current?.status==='restoring'||current?.status==='complete'?saved.preview:await mutate<Preview>(`/backup/jobs/${saved.id}/preview`,'POST',{});if(!check)throw new Error('恢复预览记录缺失，请检查后台任务。');saved.preview=check;saveResume(saved);setResume(saved);setArchive(value);setImages(content);setPreview(check);setJob(current);setStatus(current?.status==='restoring'?'发现中断的恢复任务，可继续处理剩余记录。':'备份已校验，请核对恢复范围。');
 }catch(e){setError(e instanceof Error?e.message:'备份读取失败。');}finally{setWorking(false);}}
 async function restore(){if(!archive||!preview||!confirmed||!resume)return;setWorking(true);setError('');const saved=resume;
  const ok=await run(async()=>{let current=await request<Job>(`/backup/jobs/${saved.id}`);if(current.status!=='restoring'&&current.status!=='complete'){
   for(const [i,item]of archive.media.entries()){if(saved.mediaMap[item.id])continue;setStatus(`正在恢复附件 ${i+1}/${archive.media.length}…`);const uploaded=await mutate<{id:string}>('/media','POST',{name:item.name,base64:base64(images[item.archivePath!])});saved.mediaMap[item.id]=uploaded.id;saveResume(saved);}
   current=await mutate<Job>(`/backup/jobs/${saved.id}/start`,'POST',{revision:preview.revision,confirm:'RESTORE',mediaMap:saved.mediaMap});}
   while(current.status!=='complete'){current=await mutate<Job>(`/backup/jobs/${saved.id}/step`,'POST',{});setJob(current);setStatus(`正在恢复知识记录 ${current.done}/${current.total||'…'}…`);}
   localStorage.removeItem(key);setResume(null);setArchive(null);setPreview(null);setJob(null);setStatus('恢复完成。其他未出现在备份中的内容已保留。');
  },'完整备份已恢复。');if(!ok)setError('恢复暂停。已完成的批次保留，可点击继续；刷新页面后重新选择同一 ZIP 即可恢复进度。');setWorking(false);
 }
 async function cancel(){if(!resume)return;setWorking(true);try{await mutate(`/backup/jobs/${resume.id}`,'DELETE');localStorage.removeItem(key);setResume(null);setJob(null);setArchive(null);setPreview(null);setStatus('临时恢复任务已移除，已恢复的内容与附件保留。');}catch(e){setError(e instanceof Error?e.message:'移除失败。');}finally{setWorking(false);}}
 return <><section className="studio-card"><h3>完整备份与 Markdown 导出</h3><p className="studio-help">完整 ZIP 包含私有笔记、独立草稿、版本、回收站、领域、关系、学习记录和全部附件，不包含登录凭据。导出期间请暂缓编辑。</p><div className="transfer-actions"><button className="button button-primary" disabled={busy||working} onClick={()=>void backup()}>下载完整备份 ZIP</button><button className="button button-ghost" disabled={busy||working} onClick={()=>void backup(true)}>导出 Markdown 与附件</button></div></section>
 <section className="studio-card"><h3>从完整备份恢复</h3><p className="studio-help">支持 64 MB 知识数据、100 MB ZIP、250 MB 解压数据。分块校验，分批恢复；中断后可继续。相同标识采用备份版本，未包含的现有记录保留。恢复期间请勿编辑知识库。</p>
 {resume&&<p className="studio-help">待完成任务：{resume.id.slice(0,8)}。重新选择同一 ZIP 可续传。<button type="button" className="button button-ghost" disabled={working||busy} onClick={()=>void cancel()}>移除临时任务</button></p>}
 <label className="studio-field"><span>选择完整备份 ZIP</span><input type="file" accept=".zip" disabled={busy||working} onChange={e=>void inspect(e.target.files?.[0])}/></label>
 {preview&&<div className="backup-preview"><p>{preview.warning}</p><ul>{Object.entries(preview.counts).map(([k,v])=><li key={k}>{labels[k]||k}：{v.total} 项，其中 {v.overwrite} 项覆盖</li>)}</ul><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> 我已保存当前备份，并确认恢复上述内容和发布状态</label><button className="button button-primary" disabled={busy||working||!confirmed} onClick={()=>void restore()}>{job?.status==='restoring'?'继续恢复':'确认恢复备份'}</button></div>}
 {status&&<p role="status" className="studio-help">{status}</p>}{error&&<p role="alert" className="studio-alert">{error}</p>}</section>
 <section className="studio-card">
  <h3>Obsidian 原生插件</h3>
  <p className="studio-help">预览并推送笔记或指定文件夹，也可将网站草稿拉回本地。两端同时修改时需选择处理方式。密码与会话只保留在本次运行内存中。</p>
  <div className="studio-actions">
   <a className="button button-primary" href="/downloads/knowledge-universe-obsidian.zip?v=0.4.1" download="knowledge-universe-obsidian-0.4.1.zip"><Download size={18} aria-hidden="true" />下载 Obsidian 插件</a>
   <span className="studio-help">版本 0.4.1 · ZIP 安装包</span>
  </div>
  <ol className="studio-help"><li>点击上方按钮下载，将 ZIP 内的 <code>knowledge-universe</code> 文件夹解压到知识库的 <code>.obsidian/plugins/</code>。</li><li>在 Obsidian 设置 → 第三方插件中启用 Knowledge Universe。更新时覆盖插件文件并保留 data.json，然后重启 Obsidian。</li><li>填入本站地址，使用管理员账号连接，选择默认领域与同步文件夹。</li><li>运行「预览并推送」或「预览并拉取」。发布仍在本站发布中心完成。</li></ol>
  <code>{typeof window!=='undefined'?window.location.origin:''}</code>
 </section></>;
}
