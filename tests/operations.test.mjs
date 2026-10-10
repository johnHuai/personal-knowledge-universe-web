import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { createStore } from '../server/store.mjs';
import { createMediaService } from '../server/media.mjs';
import { createOperationsService, backupDue } from '../server/operations.mjs';
import { previewBackup, mergeBackup } from '../server/backup.mjs';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4xQAAAAASUVORK5CYII=';
function fixture(t) {
  const folder=mkdtempSync(join(tmpdir(),'universe-operations-')),store=createStore(':memory:');
  t.after(()=>{store.close();assert.equal(dirname(resolve(folder)),resolve(tmpdir()));assert.match(folder.split(/[\\/]/).at(-1),/^universe-operations-/);rmSync(folder,{recursive:true,force:true});});
  const options={store,mediaDirectory:join(folder,'media'),backupDirectory:join(folder,'backups'),env:{}};
  return {store,folder,media:createMediaService(options),operations:createOperationsService(options)};
}
test('full backup includes private content, drafts and all media; never sessions or job staging, and restores independently',async t=>{
  const {store,media,operations}=fixture(t);
  const image=await media.upload({name:'figure.png',base64:png});
  const pdf=await media.upload({name:'paper.pdf',base64:Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF').toString('base64')});
  const note=store.create('entries',{slug:'private-backup-check',title:'私有样本',domainId:'mathematics',body:`![图](/api/media/${image.id})`,visibility:'private',metadata:{doi:'10.1234/backup-test',pdfUrl:`/api/media/${pdf.id}#page=7`,authors:'Test Author',importPath:'not-exported.md'}});
  store.saveDraft(note.id,{body:'尚未发布的草稿'});
  store.setWorkspace('restore-stage:task',{base64:'SECRET-STAGING'});
  store.setWorkspace('security:token',{secret:'NEVER-SAVE'});
  const record=await operations.execute();assert.equal(record.status,'success');assert.equal(record.downloadable,true);
  const zipped=await operations.download(record.id),files=unzipSync(zipped.bytes),text=strFromU8(files['universe.json']),archive=JSON.parse(text);
  assert.ok(!text.includes('SECRET-STAGING'));assert.ok(!text.includes('NEVER-SAVE'));assert.ok(!text.includes('operations:'));
  assert.match(text,/尚未发布的草稿/);assert.equal(archive.media.length,2);assert.deepEqual(Buffer.from(files[archive.media.find(item=>item.id===image.id).archivePath]),Buffer.from(png,'base64'));
  const markdown=strFromU8(files['notes/private-backup-check.md']);assert.match(markdown,/10\.1234\/backup-test/);assert.ok(markdown.includes(`../media/${pdf.id}.pdf#page=7`));assert.ok(!markdown.includes('not-exported.md'));assert.ok(!markdown.includes(`/api/media/${image.id}`));
  const empty=createStore(':memory:');try{previewBackup(empty,archive);mergeBackup(empty,archive);assert.equal(empty.get('entries',note.id).visibility,'private');assert.match(empty.getEditor(note.id).entry.body,/尚未发布/);}finally{empty.close();}
});
test('failed attachment read cannot produce a successful partial archive',async t=>{
  const {media,operations,folder}=fixture(t);const image=await media.upload({name:'figure.png',base64:png});unlinkSync(join(folder,'media',`${image.id}.png`));
  await assert.rejects(operations.execute(),{status:404});const info=await operations.info();assert.equal(info.backup.history[0].status,'failed');assert.equal(info.backup.lastSuccess,null);assert.equal(info.backup.history[0].downloadable,false);
});
test('browser success is a non-downloadable record; plan is inactive until configured and private incidents are sanitized',async t=>{
  const {operations}=fixture(t);const initial=await operations.info();assert.equal(initial.backup.scheduler.status,'disabled');
  await operations.savePlan({enabled:true,interval:'weekly',destination:'cloud'});assert.equal((await operations.info()).backup.scheduler.status,'unconfigured');
  const record=await operations.recordDownload({bytes:100,revision:'a'.repeat(64)});assert.equal(record.downloadable,false);await assert.rejects(operations.download(record.id),{status:404});
  assert.equal((await operations.info()).backup.due,true,'browser download does not postpone cloud backup');
  operations.recordIncident('/api/private-title?token=secret',503);operations.recordIncident('/api/workbench/inbox',400);const info=await operations.info();assert.deepEqual(info.incidents.map(item=>item.route),['/api/[request]']);assert.equal(info.incidents[0].status,503);
  await assert.rejects(operations.savePlan({enabled:true,interval:'sometimes',destination:'cloud'}),{status:400});
});
test('retention keeps seven complete archives and never removes original media',async t=>{
  const {media,operations,folder}=fixture(t);const image=await media.upload({name:'figure.png',base64:png});
  for(let index=0;index<9;index++)await operations.execute();
  assert.equal(readdirSync(join(folder,'backups')).length,7);assert.equal((await operations.info()).backup.history.filter(row=>row.downloadable).length,7);assert.equal((await media.read(image.id,null,true)).bytes.length,Buffer.from(png,'base64').length);
});
test('schedule uses successful archive time, honors disabled plan and authenticates cron without leaking the secret',()=>{
  const plan={enabled:true,interval:'weekly',destination:'cloud'},today=Date.parse('2026-10-10T02:15:00Z');
  const browser={status:'success',kind:'download',at:'2026-10-10T02:00:00Z'};
  assert.equal(backupDue(plan,[browser],today),true);
  assert.equal(backupDue(plan,[{...browser,kind:'archive'}],today),false);
  assert.equal(backupDue(plan,[{...browser,kind:'archive',at:'2026-10-02T02:00:00Z'}],today),true);
  assert.equal(backupDue({...plan,enabled:false},[],today),false);
  const service=createOperationsService({store:{mode:'supabase'},env:{CRON_SECRET:'s'.repeat(48)}});
  assert.equal(service.cronAuthorized('Bearer '+'s'.repeat(48)),true);assert.equal(service.cronAuthorized('Bearer wrong'),false);assert.equal(service.cronAuthorized(undefined),false);
});
test('cloud downloads use an owner scoped short-lived signed redirect; cron secrets are only passed on scheduled operations',async()=>{
  const id='0c5b6f56-8d47-4aec-9321-4e0d6cbe3de1',calls=[];
  const env={SUPABASE_URL:'https://backup-test.example.com',SUPABASE_PUBLISHABLE_KEY:'public-test',BACKUP_JOB_SECRET:'private-job-secret'};
  const service=createOperationsService({store:{mode:'supabase'},env,fetchImpl:async(url,options)=>{
    calls.push({url,options});const data=url.endsWith('/backup_history')?[{id,status:'success',downloadable:true,at:'2026-10-10T00:00:00Z'}]:{signedURL:`/object/sign/knowledge-backups/${id}.zip?token=short-lived`};return new Response(JSON.stringify(data),{status:200});
  }});
  const result=await service.download(id,'owner-jwt');assert.match(result.url,/^https:\/\/backup-test\.example\.com\/storage\/v1\/object\/sign\//);assert.equal(calls[1].options.headers.Authorization,'Bearer owner-jwt');assert.ok(!calls[1].options.headers['x-universe-backup-secret']);assert.equal(JSON.parse(calls[1].options.body).expiresIn,60);
});

test('scheduled cloud backup uses only the scoped capability and produces a complete restorable archive',async t=>{
  const {store}=fixture(t),calls=[];let archiveBytes,started,completed;
  const env={SUPABASE_URL:'https://backup-test.example.com',SUPABASE_PUBLISHABLE_KEY:'public-test',BACKUP_JOB_SECRET:'j'.repeat(48)};
  store.create('entries',{slug:'scheduled-private',title:'定时私有笔记',domainId:'mathematics',body:'SCHEDULED-PRIVATE-BODY',visibility:'private'});
  const service=createOperationsService({store:{mode:'supabase'},env,fetchImpl:async(url,options)=>{
    calls.push({url,options});let result;
    if(url.endsWith('/backup_snapshot'))result={state:store.getState(true),media:[],plan:{enabled:true,interval:'weekly',destination:'cloud'}};
    else if(url.endsWith('/backup_history'))result=completed?[completed]:[];
    else if(url.endsWith('/backup_begin')){const body=JSON.parse(options.body);result=started={id:body.requested_id,kind:body.requested_kind,status:'running',at:'2026-10-10T00:00:00Z'};}
    else if(url.includes('/storage/v1/object/knowledge-backups/')){archiveBytes=options.body;result={Key:'backup.zip'};}
    else if(url.endsWith('/backup_finish')){const body=JSON.parse(options.body);result=completed={...started,status:body.result_status,bytes:body.byte_count,revision:body.content_revision,downloadable:true};}
    else throw new Error('Unexpected cloud operation');
    return new Response(JSON.stringify(result),{status:200});
  }});
  const result=await service.execute(null,{scheduled:true});assert.equal(result.status,'success');
  for(const call of calls){assert.equal(call.options.headers['x-universe-backup-secret'],env.BACKUP_JOB_SECRET);assert.ok(!call.options.headers.Authorization);}
  const files=unzipSync(archiveBytes),archive=JSON.parse(strFromU8(files['universe.json']));assert.ok(archive.state.entries.some(entry=>entry.slug==='scheduled-private'&&entry.body==='SCHEDULED-PRIVATE-BODY'));
  previewBackup(store,archive);
});

test('storage signed redirects cannot send a backup download to another origin',async()=>{
  const id='0c5b6f56-8d47-4aec-9321-4e0d6cbe3de1';
  const service=createOperationsService({store:{mode:'supabase'},env:{SUPABASE_URL:'https://backup-test.example.com',SUPABASE_PUBLISHABLE_KEY:'public-test'},fetchImpl:async(url)=>new Response(JSON.stringify(url.endsWith('/backup_history')?[{id,status:'success',downloadable:true,at:'2026-10-10T00:00:00Z'}]:{signedURL:'https://untrusted.example.com/backup.zip'}),{status:200})});
  await assert.rejects(service.download(id,'owner-jwt'),{status:502});
});
