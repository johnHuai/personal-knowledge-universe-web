import { randomUUID, createHash } from 'node:crypto';
import { backupState, stateDigest, validateBackup, previewBackup, collections, orderedDomains } from './backup.mjs';
import {fail} from './store.mjs';
import {createMediaService} from './media.mjs';
const prefix = 'restore-stage:';
const digest = value => createHash('sha256').update(value).digest('hex');
// PostgreSQL touches row timestamps and sorts tag joins at commit. Compare the
// content that matters to recovery, rather than those server-generated values.
const revision = store => {
 const normalize=value=>Array.isArray(value)?value.map(normalize):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).filter(([key])=>key!=='updatedAt').map(([key,item])=>[key,key==='tags'&&Array.isArray(item)?[...item].sort():normalize(item)])):value;
 return stateDigest(normalize(backupState(store.getState(true))));
};
const key = id => { if (!/^[a-f0-9-]{36}$/i.test(id || '')) fail('恢复任务无效。'); return prefix + id; };
function job(store,id) { const value = store.getWorkspace(key(id)); if (!value) fail('恢复任务不存在。',404); if (Date.now()-Date.parse(value.createdAt)>7*86400000) fail('恢复任务已过期，请重新上传备份。',410); return value; }
export function createRestoreJob(store,input) {
 if (!Number.isInteger(input.parts)||input.parts<1||input.parts>128||!Number.isInteger(input.totalBytes)||input.totalBytes<1||input.totalBytes>64_000_000||!/^[a-f0-9]{64}$/.test(input.sha256||'')) fail('恢复分块清单无效。');
 for(const row of store.listWorkspace(prefix).filter(row=>!row.id.includes(':part:')&&Date.now()-Date.parse(row.value.createdAt)>=7*86400000))for(const part of store.listWorkspace(row.id))store.setWorkspace(part.id,null);
 const existing=store.listWorkspace(prefix).filter(row=>!row.id.includes(':part:')&&Date.now()-Date.parse(row.value.createdAt)<7*86400000&&row.value.status!=='complete');
 if (existing.length>=3) fail('请先完成或移除已有恢复任务。',409);
 const id=randomUUID();const value={id,parts:input.parts,totalBytes:input.totalBytes,sha256:input.sha256,createdAt:new Date().toISOString(),status:'uploading',done:0};store.setWorkspace(key(id),value);return value;
}
export function putRestorePart(store,id,index,input) {
 const value=job(store,id);if(value.status!=='uploading')fail('恢复任务已经锁定。',409);
 if(!Number.isInteger(index)||index<0||index>=value.parts||typeof input.base64!=='string'||input.base64.length>1_400_000||!/^[A-Za-z0-9+/]*={0,2}$/.test(input.base64))fail('分块无效。');
 const bytes=Buffer.from(input.base64,'base64');if(bytes.length>1_000_000||digest(bytes)!==input.sha256)fail('分块校验失败。');
 const partKey=`${key(id)}:part:${index}`;const prior=store.getWorkspace(partKey);if(prior&&prior.sha256!==input.sha256)fail('已上传分块内容不同，请重新创建恢复任务。',409);
 if(!prior)store.setWorkspace(partKey,{base64:input.base64,sha256:input.sha256});return {index,received:true};
}
function readJob(store,value){
 const parts=Array.from({length:value.parts},(_,i)=>store.getWorkspace(`${key(value.id)}:part:${i}`));if(parts.some(part=>!part))fail('备份分块尚未上传完整。',409);
 const bytes=Buffer.concat(parts.map(part=>Buffer.from(part.base64,'base64')));if(bytes.length!==value.totalBytes||digest(bytes)!==value.sha256)fail('完整备份校验失败。');
 let archive;try{archive=JSON.parse(bytes.toString('utf8'));}catch{fail('备份不是有效JSON。');}validateBackup(archive);return archive;
}
export function inspectRestoreJob(store,id){
 const value=job(store,id),archive=readJob(store,value);
 const result=previewBackup(store,archive);value.revision=revision(store);value.status='reviewed';store.setWorkspace(key(id),value);
 return {...result,revision:value.revision,id,status:value.status,warning:'分批恢复会逐步替换同标识内容及发布状态。中断后可继续，恢复期间请勿编辑知识库。开始前请保存当前备份。'};
}
export function beginRestoreJob(store,id,input){
 const value=job(store,id);if(value.status==='restoring'||value.status==='complete')return statusRestoreJob(store,id);
 if(value.status!=='reviewed'||input.confirm!=='RESTORE'||input.revision!==value.revision||revision(store)!==value.revision)fail('预览后内容已改变，请重新预览。',409);
 const map=input.mediaMap||{};if(Object.keys(map).length>20000||Object.entries(map).some(([a,b])=>!/^[a-f0-9-]{36}$/i.test(a)||!/^[a-f0-9-]{36}$/i.test(b)))fail('附件映射无效。');
 value.mediaMap=map;value.status='restoring';value.done=0;value.expected=revision(store);store.setWorkspace(key(id),value);return statusRestoreJob(store,id);
}
function operations(archive){const state=archive.state;return [...(state.workspace||[]).filter(row=>row.id==='site').map(value=>({collection:'workspace',value})),...collections.flatMap(collection=>(collection==='domains'?orderedDomains(state[collection]):state[collection]).map(value=>({collection,value}))),...(state.settings?[{collection:'settings',value:state.settings}]:[]),...(state.workspace||[]).filter(row=>row.id!=='site').map(value=>({collection:'workspace',value}))];}
export function stepRestoreJob(store,id){
 return store.transaction(()=>{const value=job(store,id);if(value.status==='complete')return statusRestoreJob(store,id);if(value.status!=='restoring')fail('请先确认恢复任务。',409);if(revision(store)!==value.expected)fail('恢复期间知识库发生变化，已停止以保护新修改。',409);
 let json=JSON.stringify(readJob(store,value));for(const [oldId,newId]of Object.entries(value.mediaMap||{}))json=json.replaceAll(oldId,newId);
 const ops=operations(JSON.parse(json));
 for(const op of ops.slice(value.done,value.done+25)){
  if(op.collection==='settings')store.updateSettings(op.value);
  else if(op.collection==='workspace'){if(/^(session|password|auth|security|operations|restore-stage)/i.test(op.value.id))fail('备份包含内部工作区。');store.setWorkspace(op.value.id,op.value.value);}
  else {if(op.collection==='entries'&&store.get('entries',op.value.id)){store.saveDraft(op.value.id,store.get('entries',op.value.id),{});store.setWorkspace(`draft:${op.value.id}`,null);}if(store.get(op.collection,op.value.id))store.update(op.collection,op.value.id,op.value);else store.create(op.collection,op.value);}
 }
 value.done=Math.min(value.done+25,ops.length);value.total=ops.length;value.expected=revision(store);value.status=value.done===ops.length?'complete':'restoring';
 if(value.status==='complete'){value.completedAt=new Date().toISOString();for(let i=0;i<value.parts;i++)store.setWorkspace(`${key(id)}:part:${i}`,null);delete value.mediaMap;}
 store.setWorkspace(key(id),value);return statusRestoreJob(store,id);});
}
export function statusRestoreJob(store,id){const value=job(store,id);return {id,status:value.status,done:value.done,total:value.total||null,createdAt:value.createdAt,received:store.listWorkspace(`${key(id)}:part:`).map(row=>Number(row.id.split(':').at(-1)))};}
export function removeRestoreJob(store,id){job(store,id);for(const row of store.listWorkspace(key(id)))store.setWorkspace(row.id,null);return {removed:true};}
export function mountRestoreRoutes(app,{store,requireAuth,mediaDirectory}){
 const run=(req,callback)=>store.withSnapshot?store.withSnapshot(req.universeAccessToken,callback):store.transaction(()=>callback(store));
 app.post('/api/backup/jobs',requireAuth,async(req,res)=>res.json(await run(req,s=>createRestoreJob(s,req.body))));
 app.put('/api/backup/jobs/:id/chunks/:part',requireAuth,async(req,res)=>res.json(await run(req,s=>putRestorePart(s,req.params.id,Number(req.params.part),req.body))));
 for(const [suffix,fn]of [['preview',inspectRestoreJob],['start',beginRestoreJob],['step',stepRestoreJob]])app.post(`/api/backup/jobs/:id/${suffix}`,requireAuth,async(req,res)=>{
  if(suffix==='start'&&req.body.mediaMap){const available=new Set((await createMediaService({store,mediaDirectory}).list(req.universeAccessToken)).map(item=>item.id));if(Object.values(req.body.mediaMap).some(id=>!available.has(id)))fail('恢复附件不存在，请重新上传附件。',409);}
  res.json(await run(req,s=>fn(s,req.params.id,req.body)));
 });
 app.get('/api/backup/jobs/:id',requireAuth,async(req,res)=>res.json(await run(req,s=>statusRestoreJob(s,req.params.id))));
 app.delete('/api/backup/jobs/:id',requireAuth,async(req,res)=>res.json(await run(req,s=>removeRestoreJob(s,req.params.id))));
}
