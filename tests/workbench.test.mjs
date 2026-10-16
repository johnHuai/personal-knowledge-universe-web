import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/index.mjs';
async function fixture(t) {
 const {app,store}=createApp({dbPath:':memory:'}),server=app.listen(0,'127.0.0.1');await once(server,'listening');const base=`http://127.0.0.1:${server.address().port}`;let cookie='';
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));store.close();});
 async function request(path,method='GET',body,auth=true){const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(auth?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});const text=await response.text();return{status:response.status,data:text?JSON.parse(text):null,headers:response.headers};}
 const setup=await request('/api/setup','POST',{password:'workbench-test-password-2026'});cookie=setup.headers.get('set-cookie').split(';')[0];return{store,request};
}
test('workbench, backup and plugin routes deny anonymous access; owner drafts reject stale writes',async t=>{
 const {store,request}=await fixture(t);
 for(const path of ['/api/workspace/preferences','/api/workbench/entries/tangent-space','/api/workbench/trash','/api/workbench/publish','/api/backup','/api/obsidian/index','/api/obsidian/pull/tangent-space'])assert.equal((await request(path,'GET',undefined,false)).status,401,path);
 const id='tangent-space',live=store.get('entries',id);const saved=await request(`/api/workbench/entries/${id}`,'PUT',{entry:{body:'working version',visibility:'public'},baseVersion:0});assert.equal(saved.status,200);assert.equal(store.get('entries',id).body,live.body);
 assert.equal((await request(`/api/workbench/entries/${id}`,'PUT',{entry:{body:'stale'},baseVersion:0})).status,409);
 const preview=await request('/api/workbench/publish');assert.ok(preview.data.items.some(item=>item.id===id));
 assert.equal((await request('/api/workbench/publish','POST',{ids:[id],versions:{[id]:0}})).status,409);
 assert.equal((await request('/api/workbench/publish','POST',{ids:[id],versions:{[id]:saved.data.version}})).status,200);assert.equal(store.get('entries',id).body,'working version');
});
test('batch operations roll back and trash restoration retains relationships without republishing',async t=>{
 const {store,request}=await fixture(t);const privateNote=store.create('entries',{slug:'batch-private',title:'private',domainId:'mathematics',type:'note'});store.saveDraft('tangent-space',{body:'unpublished'});
 assert.equal((await request('/api/workbench/publish','POST',{ids:['tangent-space',privateNote.id]})).status,400);assert.notEqual(store.get('entries','tangent-space').body,'unpublished');
 const before=store.all('relations').filter(row=>row.sourceId==='tangent-space'||row.targetId==='tangent-space');
 assert.equal((await request('/api/entries/tangent-space','DELETE')).status,204);assert.equal((await request('/api/workbench/trash')).data.items[0].id,'tangent-space');
 assert.equal((await request('/api/workbench/trash/tangent-space/restore','POST',{})).status,200);assert.equal(store.get('entries','tangent-space').visibility,'private');assert.equal(store.get('entries','tangent-space').status,'draft');
 for(const relation of before)assert.ok(store.get('relations',relation.id));assert.equal(store.getEditor('tangent-space').entry.body,'unpublished');
});

test('compact editor responses keep revision history durable and publication still explicit', async t => {
 const {store,request}=await fixture(t);
 const entry=store.create('entries',{slug:'private-compact-draft',title:'Compact draft',domainId:'mathematics',type:'note',body:'original',visibility:'private'});
 const first=await request(`/api/workbench/entries/${entry.id}?history=omit`,'PUT',{baseVersion:0,entry:{body:'changed draft'}});
 assert.equal(first.status,200);assert.deepEqual(first.data.history,[]);assert.equal(first.data.entry.body,'changed draft');assert.equal(first.data.version,1);
 const opened=await request(`/api/workbench/entries/${entry.id}?history=omit`);assert.deepEqual(opened.data.history,[]);assert.equal(opened.data.version,1);
 const history=(await request(`/api/workbench/entries/${entry.id}`)).data.history;assert.equal(history[0].entry.body,'original');
 const preview=(await request('/api/workbench/publish')).data.items.find(item=>item.id===entry.id);
 assert.deepEqual(preview.history,[]);assert.equal(preview.version,1);assert.ok(preview.warnings.some(w=>w.includes('私有草稿')));
 assert.equal((await request('/api/workbench/publish','POST',{ids:[entry.id],versions:{[entry.id]:1}})).status,400);
 assert.equal((await request(`/api/workbench/entries/${entry.id}?history=omit`,'PUT',{baseVersion:0,entry:{visibility:'public'}})).status,409);
 const ready=await request(`/api/workbench/entries/${entry.id}?history=omit`,'PUT',{baseVersion:1,entry:{visibility:'unlisted'}});
 assert.equal(ready.status,200);assert.equal(ready.data.version,2);assert.equal(store.get('entries',entry.id).visibility,'private');assert.equal(store.getPublicEntry(entry.slug),null);
 assert.equal((await request('/api/workbench/publish','POST',{ids:[entry.id],versions:{[entry.id]:2}})).status,200);
 assert.equal(store.getPublicEntry(entry.slug).body,'changed draft');assert.equal(store.getPublicEntry(entry.slug).visibility,'unlisted');
 assert.ok((await request(`/api/workbench/entries/${entry.id}`)).data.history.some(item=>item.entry.body==='original'));
});
test('learning is separate from mastery and public curation omits private or unlisted members',async t=>{
 const {store,request}=await fixture(t);const saved=await request('/api/workbench/learning/step-g1','PUT',{status:'completed',mastery:42,resource:'Chapter 1',exercises:'1.2',questions:'Why?',reviewAt:'2026-10-20'});assert.equal(saved.status,200);assert.equal(store.getWorkspace('learning:step-g1').mastery,42);assert.equal(store.get('roadmaps','geometry-path').steps[0].completed,true);
 const secret=store.create('entries',{slug:'curated-secret',title:'secret',domainId:'mathematics',type:'note',status:'published',visibility:'unlisted'});
 assert.equal((await request('/api/workbench/curation','PUT',{collections:[{id:'topic',title:'Ordered',description:'',visibility:'public',entryIds:['tangent-space',secret.id,'riemannian-metric']}],domains:{geometry:{intro:'Start here',startEntryIds:[secret.id,'tangent-space'],featuredEntryIds:[],roadmapIds:[]}}})).status,200);
 const catalog=(await request('/api/public/catalog','GET',undefined,false)).data;assert.deepEqual(catalog.presentation.collections[0].entryIds,['tangent-space','riemannian-metric']);assert.deepEqual(catalog.presentation.domains.geometry.startEntryIds,['tangent-space']);assert.ok(catalog.entries.every(entry=>entry.body===''));assert.equal(catalog.workspace,undefined);
});
test('restore endpoint requires reviewed revision, and preview never changes live state',async t=>{
 const {store,request}=await fixture(t);const backup=(await request('/api/backup')).data;const before=store.get('entries','tangent-space').body;const preview=await request('/api/backup/preview','POST',backup);assert.equal(preview.status,200);assert.equal(store.get('entries','tangent-space').body,before);
 assert.equal((await request('/api/backup/restore','POST',{...backup,revision:preview.data.revision})).status,400);
 store.update('entries','tangent-space',{body:'new since preview'});assert.equal((await request('/api/backup/restore','POST',{...backup,revision:preview.data.revision,confirm:'RESTORE'})).status,409);assert.equal(store.get('entries','tangent-space').body,'new since preview');
});
