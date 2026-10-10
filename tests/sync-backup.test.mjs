import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createStore } from '../server/store.mjs';
import { previewMarkdownImport, commitMarkdownImport, draftImportStore } from '../server/import.mjs';
import { previewBackup, mergeBackup, stateDigest } from '../server/backup.mjs';
import { createMediaService } from '../server/media.mjs';
import { exportMarkdown } from '../server/extensions.mjs';
const { safePath, siteOrigin, classifyPull } = createRequire(import.meta.url)('../plugins/obsidian-knowledge-universe/sync-core.cjs');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4xQAAAAASUVORK5CYII=';
const fixture=t=>{const store=createStore(':memory:');t.after(()=>store.close());return store;};
const commit=(store,input,decisions={})=>commitMarkdownImport(store,{...input,revision:previewMarkdownImport(store,input).revision,decisions});
test('sync paths and origins cannot target vault config or credential URLs',()=>{
  for(const path of ['../x.md','.obsidian/config','/root','C:\\x.md','a/../b.md','a//b'])assert.throws(()=>safePath(path));
  assert.equal(safePath('几何/曲率.md'),'几何/曲率.md');
  assert.throws(()=>siteOrigin('https://user:secret@example.com'));
  assert.throws(()=>siteOrigin('http://remote.example.com'));
  assert.equal(siteOrigin('https://example.com/studio'),'https://example.com');
});
test('pull identifies both-side content and rename conflicts; local-only changes are never pulled over',()=>{
  const base={localHash:'a',remoteHash:'b',path:'A.md',remotePath:'A.md'};
  const input={localHash:'a',remoteHash:'b',base,path:'A.md',remotePath:'A.md'};
  assert.equal(classifyPull(input).action,'skip');
  assert.equal(classifyPull({...input,localHash:'changed'}).action,'skip');
  assert.equal(classifyPull({...input,remoteHash:'changed'}).action,'update');
  assert.equal(classifyPull({...input,localHash:'changed',remoteHash:'changed'}).action,'conflict');
  assert.equal(classifyPull({...input,path:'Renamed.md',remoteHash:'changed'}).action,'conflict');
  assert.equal(classifyPull({...input,base:null}).action,'conflict');
  assert.equal(classifyPull({...input,localHash:null}).action,'create');
});
test('imports use longest folder mapping and stable identity to preserve renamed node references',t=>{
  const raw=fixture(t),store=draftImportStore(raw),identity=randomUUID();
  const input={sourceId:'mapped',domainId:'mathematics',mappings:[{folder:'Science',domainId:'physics'},{folder:'Science/Code',domainId:'computer-science'}],files:[{name:'Science/Code/A.md',content:`---\nuniverse_id: ${identity}\n---\n# Mapped A\noriginal`}]};
  commit(store,input);const original=store.all('entries').find(e=>e.metadata?.importIdentity===identity);assert.equal(original.domainId,'computer-science');
  const renamed={...input,files:[{...input.files[0],name:'Science/Code/Renamed.md',content:input.files[0].content+'\nchanged'}]};
  const preview=previewMarkdownImport(store,renamed);assert.equal(preview.files[0].action,'update');assert.match(preview.files[0].reason,/重命名/);commit(store,renamed);
  assert.equal(store.all('entries').filter(e=>e.metadata?.importIdentity===identity).length,1);assert.equal(store.get('entries',original.id).metadata.importPath,'Science/Code/Renamed.md');
});
test('import updates preserve published body and relations until explicit publication',t=>{
  const raw=fixture(t),store=draftImportStore(raw),input={sourceId:'live',domainId:'mathematics',files:[{name:'A.md',content:'# Safe import\nold [[tangent-space]]'}]};
  commit(store,input);const original=store.all('entries').find(e=>e.metadata?.importSource==='live');raw.update('entries',original.id,{status:'published',visibility:'public'});
  const live=raw.get('entries',original.id),relations=raw.all('relations').filter(r=>r.sourceId===original.id);
  const next={...input,files:[{name:'A.md',content:'# Safe import\nnew [[manifolds-intuition]]'}]};commit(store,next,{'A.md':'replace'});
  assert.deepEqual(raw.get('entries',original.id),live);assert.deepEqual(raw.all('relations').filter(r=>r.sourceId===original.id),relations);
  assert.match(raw.getWorkspace(`draft:${original.id}`).entry.body,/new/);
  const sameTarget={...input,files:[{name:'A.md',content:'# Safe import\nnew again [[tangent-space]]'}]};commit(store,sameTarget,{'A.md':'replace'});
  raw.saveDraft(original.id,{visibility:'public'});raw.publishDraft(original.id);
  assert.equal(raw.all('relations').filter(r=>r.sourceId===original.id&&r.targetId==='tangent-space').length,1);
});
test('backup validates in isolation, restores relations and workspace, excludes credentials and preserves unrelated rows',t=>{
  const store=fixture(t);store.setConfig('password',{key:'DO-NOT-EXPORT'});store.setWorkspace('prefs:favorite',{ids:['manifolds-intuition']});
  const backup={schemaVersion:2,state:store.getState(true)},before=stateDigest(store.getState(true));
  assert.ok(!JSON.stringify(backup).includes('DO-NOT-EXPORT'));assert.equal(previewBackup(store,backup).revision,before);assert.equal(stateDigest(store.getState(true)),before);
  store.update('entries','manifolds-intuition',{body:'changed'});const extra=store.create('entries',{title:'keep',slug:'keep-extra',domainId:'mathematics',type:'note'});
  mergeBackup(store,backup);assert.equal(store.get('entries','manifolds-intuition').body,backup.state.entries.find(e=>e.id==='manifolds-intuition').body);assert.equal(store.getEditor('manifolds-intuition').entry.body,store.get('entries','manifolds-intuition').body);assert.ok(store.get('entries',extra.id));assert.equal(store.getWorkspace('prefs:favorite').ids[0],'manifolds-intuition');
  const invalid=structuredClone(backup);invalid.state.domains[0].parentId=invalid.state.domains[0].id;assert.throws(()=>previewBackup(store,invalid));
  const exported=exportMarkdown(store.get('entries','manifolds-intuition'));assert.match(exported,/universe_id:/);assert.ok(!exported.includes('importSnapshot'));
});
test('unlisted attachments require their permitted note link and are hidden after it becomes private',async t=>{
  const store=fixture(t),folder=mkdtempSync(join(tmpdir(),'universe-media-v03-'));t.after(()=>{assert.equal(dirname(resolve(folder)),resolve(tmpdir()));assert.match(folder.split(/[\\/]/).at(-1),/^universe-media-v03-/);rmSync(folder,{recursive:true,force:true});});
  const media=createMediaService({store,mediaDirectory:folder}),image=await media.upload({name:'figure.png',base64:png});
  const note=store.create('entries',{title:'Unlisted figure',slug:'unlisted-figure',domainId:'mathematics',type:'note',body:`![figure](/api/media/${image.id})`,visibility:'unlisted',status:'published'});
  await assert.rejects(media.read(image.id,null,false),{status:404});await assert.rejects(media.read(image.id,null,false,'manifolds-intuition'),{status:404});assert.equal((await media.read(image.id,null,false,note.slug)).mime,'image/png');
  store.update('entries',note.id,{visibility:'private'});await assert.rejects(media.read(image.id,null,false,note.slug),{status:404});
});
