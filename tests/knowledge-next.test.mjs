import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { createStore } from '../server/store.mjs';
import { readSite, validateSite, parseBibliography, importBibliography, diagnostics, searchOwner } from '../server/knowledge-next.mjs';
import { mountNextRoutes } from '../server/next-routes.mjs';
import { createMediaService, validateMedia } from '../server/media.mjs';

function fixture(t){const store=createStore(':memory:');t.after(()=>store.close());return store;}
test('historical links follow published renames, stable IDs survive, hidden ancestors and private names remain private',t=>{
 const store=fixture(t),entry=store.get('entries','tangent-space');
 store.update('entries',entry.id,{slug:'tangent-new',title:'New public title'});
 assert.equal(store.getPublicEntry(entry.slug).slug,'tangent-new');assert.equal(store.getPublicEntry(entry.id).slug,'tangent-new');
 assert.equal(store.getState(false).aliases.entries[entry.slug],'tangent-new');
 assert.throws(()=>store.create('entries',{slug:entry.slug,title:'Hijack',domainId:entry.domainId,type:'note'}),e=>e.status===409);
 store.update('entries',entry.id,{visibility:'private',slug:'secret-tangent',title:'Private title'});
 assert.equal(store.getPublicEntry(entry.slug),null);assert.equal(store.getState(false).aliases.entries[entry.slug],undefined);
 store.update('entries',entry.id,{slug:'public-again',title:'Public again',visibility:'public'});
 assert.equal(store.getState(false).aliases.entries['secret-tangent'],undefined);assert.equal(store.getPublicEntry('secret-tangent'),null);
 store.update('domains',entry.domainId,{visibility:'private'});assert.equal(store.getPublicEntry(entry.slug),null);
});
test('draft renames have no public effect and unlisted historical links never enter public catalog',t=>{
 const store=fixture(t),entry=store.get('entries','tangent-space');store.saveDraft(entry.id,{slug:'staged-tangent',title:'Working title'});
 assert.equal(store.getPublicEntry(entry.slug).slug,entry.slug);assert.equal(store.getPublicEntry('staged-tangent'),null);store.publishDraft(entry.id);assert.equal(store.getPublicEntry(entry.slug).slug,'staged-tangent');
 const hidden=store.create('entries',{slug:'hidden-link',title:'Unlisted note',domainId:'mathematics',type:'note',status:'published',visibility:'unlisted'});store.update('entries',hidden.id,{slug:'hidden-new'});
 assert.equal(store.getPublicEntry('hidden-link').id,hidden.id);assert.equal(store.getState(false).aliases.entries['hidden-link'],undefined);
 store.update('entries',hidden.id,{visibility:'public'});assert.equal(store.getState(false).aliases.entries['hidden-link'],undefined);
});
test('site templates and typed fields validate persisted values and protect references',t=>{
 const store=fixture(t),site=readSite(store);site.templates=[{id:'lab',label:'实验',description:'',modules:[{id:'overview',label:'总览'},{id:'notes',label:'记录',types:['note']}]}];site.mathMacros={'\\RR':'\\mathbb{R}'};site.symbols=[{id:'r',symbol:'R',meaning:'曲率',convention:'正号',domainId:'mathematics'}];
 store.setWorkspace('site',validateSite(site,store));const domain=store.create('domains',{slug:'custom-lab',name:'实验室',template:'lab'});assert.equal(domain.template,'lab');
 assert.throws(()=>validateSite({...site,templates:[]},store),e=>e.status===409);
 store.create('contentTypes',{id:'lab-note',label:'实验记录',fields:[{key:'date',label:'日期',type:'date'},{key:'status',label:'状态',type:'select',options:['done','todo']},{key:'tools',label:'工具',type:'multiselect',options:['A','B']},{key:'target',label:'目标',type:'node'},{key:'results',label:'结果',type:'markdown'}]});
 const base={slug:'experiment',title:'Experiment',domainId:domain.id,type:'lab-note',metadata:{date:'2026-10-09',status:'done',tools:'["A"]',target:'tangent-space',results:'**valid**'}};
 const note=store.create('entries',base);assert.equal(note.metadata.tools,'["A"]');
 for(const metadata of [{date:'2026-02-30'},{status:'unknown'},{tools:'["C"]'},{target:'missing'}])assert.throws(()=>store.update('entries',note.id,{metadata}));
 store.update('domains','mathematics',{visibility:'private'});assert.equal(store.getState(false).site.symbols.length,0);
});
test('BibTeX nested braces and RIS authors import as private references, duplicate identifiers are atomic',t=>{
 const store=fixture(t),input={format:'bibtex',text:'@article{gauss, title={On {Curved} Surfaces}, author={Gauss, C. and Riemann, B.}, year={1854}, doi={10.1000/example}, journal={Geometry}}',domainId:'mathematics'};
 const preview=parseBibliography(input);assert.equal(preview.items[0].title,'On Curved Surfaces');const result=store.transaction(()=>importBibliography(store,input));assert.equal(result.entries[0].visibility,'private');assert.equal(result.entries[0].metadata.citationKey,'gauss');
 assert.throws(()=>store.transaction(()=>importBibliography(store,input)),e=>e.status===409);assert.equal(store.getState(false).entries.some(e=>e.id===result.entries[0].id),false);
 const ris=parseBibliography({format:'ris',text:'TY  - JOUR\nID  - two\nTI  - A title\nAU  - Author One\nAU  - Author Two\nPY  - 2025\nER  -\n'});assert.equal(ris.items[0].authors,'Author One; Author Two');assert.throws(()=>parseBibliography({format:'bibtex',text:'@article{x, title={unclosed}'}));
});
test('owner search finds aliases in drafts and diagnostics identify broken/private references',t=>{
 const store=fixture(t);store.saveDraft('tangent-space',{metadata:{aliases:'切空间别名\nTangent alias'},body:'Draft search needle [[unresolved-note]]'});
 assert.equal(searchOwner(store,{q:'切空间别名'}).items[0].id,'tangent-space');assert.match(searchOwner(store,{q:'needle'}).items[0].snippet,/needle/);
 assert.ok(diagnostics(store).items.some(i=>i.entryId==='tangent-space'&&i.kind==='broken-link'));assert.equal(store.getPublicEntry('tangent-space').body.includes('needle'),false);
});
test('diagnostics inspect PDF and citation references but ignore fenced examples',t=>{
 const store=fixture(t);const entry=store.create('entries',{title:'Audit reference',slug:'audit-reference',type:'note',domainId:'mathematics',body:'```md\n[[literal-example]]\n```\n[@missing-key]',metadata:{pdfUrl:'/api/media/11111111-1111-4111-8111-111111111111'}});
 const issues=diagnostics(store,new Set()).items.filter(i=>i.entryId===entry.id);assert.ok(issues.some(i=>i.kind==='missing-media'));assert.ok(issues.some(i=>i.kind==='broken-citation'));assert.ok(!issues.some(i=>i.target==='literal-example'));
});
test('PDF attachment validation and node-scoped authorization share image privacy rules',async t=>{
 const store=fixture(t),folder=mkdtempSync(join(tmpdir(),'knowledge-pdf-'));t.after(()=>rmSync(folder,{recursive:true,force:true}));const media=createMediaService({store,mediaDirectory:folder});
 const body=Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');const input={name:'paper.pdf',mime:'application/pdf',base64:body.toString('base64')};assert.equal(validateMedia(input).mime,'application/pdf');assert.throws(()=>validateMedia({...input,base64:Buffer.from('<script>bad</script>').toString('base64')}));assert.throws(()=>validateMedia({...input,mime:'text/html'}));
 const uploaded=await media.upload(input);await assert.rejects(media.read(uploaded.id,null,false),e=>e.status===404);
 const entry=store.create('entries',{slug:'private-paper',title:'Private paper',domainId:'mathematics',type:'paper',status:'published',visibility:'unlisted',metadata:{pdfUrl:uploaded.url}});await assert.rejects(media.read(uploaded.id,null,false),e=>e.status===404);assert.equal((await media.read(uploaded.id,null,false,entry.slug)).mime,'application/pdf');
 store.update('domains','mathematics',{visibility:'private'});await assert.rejects(media.read(uploaded.id,null,false,entry.slug),e=>e.status===404);
});
test('private preview, inbox conversion and review history require owner session and preserve draft isolation',async t=>{
 const store=fixture(t),app=express();app.use(express.json());const requireAuth=(req,res,next)=>req.headers.authorization==='test-owner'?next():res.status(401).json({error:'login'});mountNextRoutes(app,{store,requireAuth});app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.message}));const server=app.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));const base=`http://127.0.0.1:${server.address().port}`;
 const request=async(path,method='GET',body,auth=true)=>{const res=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:'test-owner'}:{})},body:body===undefined?undefined:JSON.stringify(body)});return{status:res.status,data:await res.json()};};
 for(const path of ['/api/workbench/site','/api/workbench/preview/tangent-space','/api/workbench/search?q=secret','/api/workbench/inbox','/api/workbench/reviews','/api/workbench/practice'])assert.equal((await request(path,'GET',undefined,false)).status,401);
 store.saveDraft('tangent-space',{body:'Private working copy'});const preview=await request('/api/workbench/preview/tangent-space');assert.equal(preview.data.entry.body,'Private working copy');assert.equal(preview.data.state.workspace,undefined);assert.notEqual(store.getPublicEntry('tangent-space').body,'Private working copy');
 const capture=await request('/api/workbench/inbox','POST',{title:'Question',text:'Why is curvature intrinsic?'});const converted=await request(`/api/workbench/inbox/${capture.data.id}/convert`,'POST',{domainId:'mathematics'});assert.equal(converted.data.entry.visibility,'private');assert.equal((await request(`/api/workbench/inbox/${capture.data.id}/convert`,'POST',{domainId:'mathematics'})).status,409);
 const practice=await request('/api/workbench/practice','POST',{entryId:converted.data.entry.id,prompt:'Explain',answer:'Draft answer',result:'unsure',reviewAt:'2026-10-10'});assert.equal(practice.status,201);const due=await request('/api/workbench/reviews?date=2026-10-10');assert.ok(due.data.items.some(i=>i.entry.id===converted.data.entry.id));assert.equal((await request(`/api/workbench/practice?entryId=${converted.data.entry.id}`)).data.items.length,1);
});
