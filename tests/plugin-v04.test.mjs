import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { webcrypto, randomUUID } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { createStore } from '../server/store.mjs';
import { mountExtensionRoutes } from '../server/extensions.mjs';
import { draftImportStore } from '../server/import.mjs';
import { unzipSync, strFromU8 } from 'fflate';
import { createObsidianArchive } from '../scripts/package-obsidian.mjs';

const require=createRequire(import.meta.url);
const core=require('../plugins/obsidian-knowledge-universe/sync-core.cjs');
const archive=unzipSync(await createObsidianArchive());
const main=strFromU8(archive['knowledge-universe/main.js']);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4xQAAAAASUVORK5CYII=','base64');

// A small Obsidian API double executes main.js from the actual release ZIP, including modal creation,
// Vault writes, settings persistence and requestUrl. It does not open a personal vault.
async function fixture(t,{saved={},network}={}){
  const modals=[],notices=[],commands=[],persisted=[],requests=[],files=new Map();
  class Element {
    constructor(){this.children=[];this.value='';this.text='';}
    setText(text){this.text=text;} empty(){this.children=[];}
    createEl(tag,options={}){const e=new Element();e.tag=tag;e.text=options.text||'';e.value=options.value||'';this.children.push(e);return e;}
    createDiv(options){return this.createEl('div',options);}
  }
  class Control {
    constructor(){this.inputEl={};} setValue(){return this;} onChange(callback){this.change=callback;return this;}
    setButtonText(){return this;} setCta(){return this;} setDisabled(){return this;} onClick(callback){this.click=callback;return this;} addOption(){return this;}
  }
  class Setting { setName(){return this;}setDesc(){return this;} addText(fn){fn(new Control());return this;} addTextArea(fn){fn(new Control());return this;} addButton(fn){fn(new Control());return this;} addDropdown(fn){fn(new Control());return this;} }
  class TFile {constructor(path,content){this.path=path;this.extension=path.split('.').pop();this.content=content;this.stat={size:Buffer.byteLength(content)};}}
  class Plugin {constructor(app){this.app=app;}async loadData(){return saved;}async saveData(value){persisted.push(structuredClone(value));}addSettingTab(tab){this.tab=tab;}addCommand(command){commands.push(command);} }
  class PluginSettingTab {constructor(){this.containerEl=new Element();}}
  class Modal {constructor(app){this.app=app;this.titleEl=new Element();this.contentEl=new Element();}open(){modals.push(this);this.onOpen?.();}close(){this.onClose?.();}}
  const put=(path,content)=>{const file=new TFile(path,content);files.set(path,file);return file;};
  const app={
    workspace:{getActiveFile:()=>files.values().next().value},
    vault:{getName:()=> 'Isolated v04 sample',getMarkdownFiles:()=>[...files.values()].filter(f=>f instanceof TFile&&f.extension==='md'),
      read:async file=>file.content,readBinary:async file=>new Uint8Array(Buffer.from(file.content)).buffer,
      getAbstractFileByPath:path=>files.get(path),createFolder:async path=>files.set(path,{path}),
      create:async(path,content)=>{assert.equal(files.has(path),false);return put(path,content);},
      createBinary:async(path,bytes)=>put(path,Buffer.from(bytes)),process:async(file,fn)=>{file.content=fn(file.content);}
    },
    fileManager:{processFrontMatter:async(file,fn)=>{const match=/^---\n([\s\S]*?)\n---\n/.exec(file.content);const data=match?parse(match[1]):{};fn(data);file.content=`---\n${stringify(data)}---\n${match?file.content.slice(match[0].length):file.content}`;},
      renameFile:async(file,path)=>{files.delete(file.path);file.path=path;files.set(path,file);}},
    metadataCache:{getFileCache:file=>({embeds:[...file.content.matchAll(/!\[\[([^\]]+)\]\]/g)].map(match=>({link:match[1].split('|')[0]})),links:[...file.content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map(match=>({link:match[1]}))}),getFirstLinkpathDest:path=>files.get(path)}
  };
  const store=createStore(':memory:'),directory=mkdtempSync(join(tmpdir(),'universe-plugin-v04-')),routes=[];
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const router=Object.fromEntries(['get','post'].map(method=>[method,(path,...handlers)=>routes.push({method:method.toUpperCase(),path,handlers})]));
  mountExtensionRoutes(router,{store,mediaDirectory:directory,requireAuth:(_req,_res,next)=>next()});
  const state={failPush:false};
  const requestUrl=async input=>{
    requests.push(structuredClone(input));
    if(network)return network(input);
    const path=new URL(input.url).pathname,method=input.method||'GET';
    if(path==='/api/obsidian/push'&&state.failPush)return{status:503,json:{error:'测试网络中断'}};
    for(const route of routes){
      if(route.method!==method)continue;
      const keys=[],pattern=route.path.replace(/:([^/]+)/g,(_all,key)=>{keys.push(key);return '([^/]+)';});
      const match=new RegExp(`^${pattern}$`).exec(path);if(!match)continue;
      const req={body:input.body?JSON.parse(input.body):{},params:Object.fromEntries(keys.map((key,i)=>[key,decodeURIComponent(match[i+1])])),query:{},universeAccessToken:'isolated-test'};
      const response={status:200,json:null},res={status(code){response.status=code;return this;},json(value){response.json=structuredClone(value);return this;}};
      try{await route.handlers.at(-1)(req,res);}catch(error){response.status=error.status||400;response.json={error:error.message};}return response;
    }
    throw new Error('Unexpected mock route '+method+' '+path);
  };
  const obsidian={Plugin,PluginSettingTab,Setting,Modal,TFile,normalizePath:path=>path,parseYaml:parse,stringifyYaml:stringify,requestUrl,Notice:class{constructor(text){notices.push(text);}}};
  const module={exports:{}};
  runInNewContext(main,{module,require:name=>{if(name==='obsidian')return obsidian;throw new Error(`Cannot find module '${name}' in Obsidian plugin loader`);},crypto:{subtle:webcrypto.subtle,randomUUID},TextEncoder,URL,Uint8Array,btoa,atob,console});
  const plugin=new module.exports(app);await plugin.onload();plugin.session={access_token:'isolated-access',refresh_token:'isolated-refresh',expiresAt:Date.now()+3600000};plugin.settings.domainId='mathematics';plugin.settings.sourceId='isolated-v04';
  return{plugin,store,put,files,modals,notices,commands,persisted,requests,state};
}

test('release ZIP loads and registers settings and commands with only the Obsidian host module',async t=>{
  assert.deepEqual(Object.keys(archive).sort(),['knowledge-universe/README.md','knowledge-universe/main.js','knowledge-universe/manifest.json','knowledge-universe/styles.css']);
  const manifest=JSON.parse(strFromU8(archive['knowledge-universe/manifest.json']));
  assert.equal(manifest.id,'knowledge-universe');assert.equal(manifest.version,'0.4.1');
  const f=await fixture(t);f.plugin.tab.display();
  assert.deepEqual(f.commands.map(command=>command.id).sort(),['pull','push-active','push-folder','sync-status']);
});

test('plugin ignore rules cover nested folders, wildcard files, active note and both sync directions',async t=>{
  assert.equal(core.ignored('Math/Drafts/A.md','**/Drafts'),true);
  assert.equal(core.ignored('Drafts/A.md','**/Drafts'),true);
  assert.equal(core.ignored('A.tmp.md','**/*.tmp.md'),true);
  assert.equal(core.ignored('Math/A.tmp.md','**/*.tmp.md'),true);
  assert.equal(core.ignored('Math/A.md','Private\n# comment\n**/Drafts'),false);
  assert.throws(()=>core.ignoreRules('../Secrets'));
  const f=await fixture(t);f.put('Private/A.md','# Secret');f.put('Math/Drafts/B.md','# Draft');f.put('Math/Good.md','# Good');f.put('.obsidian/config.md','# Hidden');
  f.plugin.settings.ignore='Private\n**/Drafts';
  assert.deepEqual(Array.from(f.plugin.files(),row=>row.path),['Math/Good.md']);
  assert.deepEqual(Array.from(await f.plugin.pendingFiles(),row=>row.path),['Math/Good.md']);
  await assert.rejects(f.plugin.push(true),/被忽略/);assert.equal(f.requests.length,0);
  f.plugin.tab.display();assert.ok(f.commands.some(row=>row.id==='sync-status'));
  f.store.create('entries',{slug:'ignored-remote',title:'Hidden remote',type:'note',domainId:'mathematics',metadata:{importSource:'isolated-v04',importPath:'Private/Remote.md',importIdentity:randomUUID()}});
  await assert.rejects(f.plugin.pull(),/同步范围内没有/);
  assert.equal(f.requests.some(row=>new URL(row.url).pathname.startsWith('/api/obsidian/pull/')),false);
});

test('actual plugin pushes selected note through actual import routes, logs failure, retries with fresh preview, and writes stable identity',async t=>{
  const f=await fixture(t);const a=f.put('Math/A.md','# A\n\n![[Pictures/a.png]]'),b=f.put('Math/B.md','# B\n\n![[Pictures/b.png]]');f.put('Pictures/a.png',png);f.put('Pictures/b.png',png);
  await f.plugin.push(false);assert.equal(f.modals.length,1);assert.equal(f.store.all('entries').some(row=>row.title==='A'),false);
  f.state.failPush=true;
  await assert.rejects(f.modals.at(-1).onConfirm({'Math/A.md':'replace','Math/B.md':'skip'}),/测试网络中断/);
  assert.ok(f.plugin.settings.logs.some(row=>row.path==='Math/A.md'&&row.status==='failed'));
  assert.ok(f.plugin.settings.logs.some(row=>row.path==='Math/B.md'&&row.status==='skipped'));
  assert.equal(f.requests.filter(row=>new URL(row.url).pathname==='/api/obsidian/media').some(row=>JSON.parse(row.body).name==='Pictures/b.png'),false);
  f.state.failPush=false;
  await f.plugin.retry(f.plugin.settings.logs.find(row=>row.status==='failed'));assert.equal(f.modals.length,2);
  await f.modals.at(-1).onConfirm({'Math/A.md':'replace'});
  const entries=draftImportStore(f.store).all('entries').filter(row=>row.metadata?.importSource==='isolated-v04');assert.equal(entries.length,1);assert.equal(entries[0].status,'draft');assert.equal(entries[0].visibility,'private');
  assert.match(a.content,/universe_id:/);assert.equal(b.content.includes('universe_id'),false);assert.match(entries[0].body,/\/api\/media\//);
  assert.equal(f.plugin.settings.lastSync.direction,'push');assert.equal(f.plugin.settings.lastSync.count,1);
  assert.deepEqual(Array.from(await f.plugin.pendingFiles(),row=>row.path),['Math/B.md']);
  a.content+='\nChanged';assert.deepEqual(Array.from(await f.plugin.pendingFiles(),row=>row.path),['Math/A.md','Math/B.md']);
  assert.equal(f.persisted.some(row=>JSON.stringify(row).includes('isolated-access')),false);
});

test('actual plugin pulls PDF metadata, logs per-file conflict and retries without overwriting changed local content',async t=>{
  const f=await fixture(t),mediaId=randomUUID(),identity=randomUUID();
  const entry=f.store.create('entries',{slug:'paper-sample',title:'Paper sample',type:'paper',domainId:'mathematics',body:'# Paper\nText',metadata:{importSource:'isolated-v04',importPath:'Math/Paper.md',importIdentity:identity,pdfUrl:`/api/media/${mediaId}`,doi:'10.1000/test'}});
  const originalApi=f.plugin.api.bind(f.plugin);f.plugin.api=async(path,body)=>path==='/media/'+mediaId?{mime:'application/pdf',base64:Buffer.from('%PDF-1.4\nmock\n%%EOF').toString('base64')}:originalApi(path,body);
  await f.plugin.pull();await f.modals.at(-1).onConfirm({'Math/Paper.md':'replace'});
  const local=f.files.get('Math/Paper.md');assert.match(local.content,/Knowledge%20Universe%20Assets/);assert.match(local.content,/doi: 10.1000\/test/);assert.ok(f.files.has(`Knowledge Universe Assets/${mediaId}.pdf`));
  const remote=f.store.get('entries',entry.id);f.store.update('entries',entry.id,{...remote,body:'# Paper\nRemote edit'});
  await f.plugin.pull();local.content+='\nLocal edit after preview';
  await assert.rejects(f.modals.at(-1).onConfirm({'Math/Paper.md':'replace'}),/1 篇失败/);assert.match(local.content,/Local edit after preview/);
  const failed=f.plugin.settings.logs.findLast(row=>row.status==='failed');assert.equal(failed.remoteId,entry.id);
  await f.plugin.retry(failed);const preview=f.modals.at(-1);assert.equal(preview.rows[0].action,'conflict');await preview.onConfirm({'Math/Paper.md':'skip'});assert.match(local.content,/Local edit after preview/);
});

test('actual plugin and import routes round-trip academic metadata, PDF-only frontmatter and PDF embeds as private drafts',async t=>{
  const f=await fixture(t),pdf=Buffer.from('%PDF-1.4\n1 0 obj<</Type /Catalog>>endobj\n%%EOF');
  f.put('References/paper sample.pdf',pdf);f.put('References/metadata only.pdf',pdf);
  const proofs=[{id:'proof-a',title:'几何证明',body:'由假设得到 $K=0$。',prerequisites:'[[Metric]]'}];
  const note=f.put('Math/Paper.md',`---\n${stringify({title:'往返论文',type:'paper',authors:['Ada','Emmy'],year:2026,doi:'10.1000/original',citationKey:'test2026',aliases:['论文别名','Paper Alias'],proofs,pdfUrl:'../References/metadata%20only.pdf#page=2',importSource:'attacker-source',status:'published',visibility:'public'})}---\n# 论文\n\n![[../References/paper sample.pdf#page=4|第 4 页]]\n\n[正文附件](../References/paper%20sample.pdf#page=5)\n\n\`![[../References/paper sample.pdf]]\``);
  await f.plugin.push(false);await f.modals.at(-1).onConfirm({'Math/Paper.md':'replace'});
  const imported=()=>draftImportStore(f.store).all('entries').find(row=>row.metadata?.importSource==='isolated-v04');
  const first=imported();assert.ok(first);assert.equal(first.status,'draft');assert.equal(first.visibility,'private');
  assert.equal(first.metadata.authors,'Ada; Emmy');assert.equal(first.metadata.year,2026);assert.equal(first.metadata.doi,'10.1000/original');
  assert.equal(first.metadata.aliases,'论文别名\nPaper Alias');assert.deepEqual(JSON.parse(first.metadata.proofs),proofs);
  assert.match(first.metadata.pdfUrl,/^\/api\/media\/[a-f0-9-]+#page=2$/);assert.match(first.body,/\[第 4 页\]\(\/api\/media\/[a-f0-9-]+#page=4\)/);
  assert.match(first.body,/\[正文附件\]\(\/api\/media\/[a-f0-9-]+#page=5\)/);assert.doesNotMatch(first.body,/!\[[^\]]*\]\(\/api\/media/);
  assert.match(first.body,/`!\[\[\.\.\/References\/paper sample.pdf\]\]`/);assert.equal(JSON.parse(first.metadata.importAssets).length,2);
  assert.equal(f.requests.filter(row=>new URL(row.url).pathname==='/api/obsidian/media').length,2);
  f.store.update('entries',first.id,{metadata:{...first.metadata,doi:'10.1000/from-website'}});
  await f.plugin.pull();await f.modals.at(-1).onConfirm({'Math/Paper.md':'replace'});
  assert.match(note.content,/doi: 10.1000\/from-website/);assert.match(note.content,/pdfUrl: .*Knowledge%20Universe%20Assets\/.*\.pdf#page=2/);
  assert.equal([...f.files.keys()].filter(path=>path.startsWith('Knowledge Universe Assets/')&&path.endsWith('.pdf')).length,2);
  note.content=note.content.replace('10.1000/from-website','10.1000/from-vault');
  await f.plugin.push(false);await f.modals.at(-1).onConfirm({'Math/Paper.md':'replace'});
  const again=imported();assert.equal(again.id,first.id);assert.equal(again.metadata.doi,'10.1000/from-vault');
  assert.equal(again.metadata.authors,'Ada; Emmy');assert.deepEqual(JSON.parse(again.metadata.proofs),proofs);assert.match(again.metadata.pdfUrl,/^\/api\/media\/[a-f0-9-]+#page=2$/);
  assert.doesNotMatch(again.body,/!\[[^\]]*\]\(\/api\/media/);assert.equal(again.visibility,'private');
  assert.equal(f.store.all('entries').filter(row=>row.metadata?.importSource==='isolated-v04').length,1);
});

test('push rejects website metadata changes after preview even when the note body is unchanged',async t=>{
  const f=await fixture(t),note=f.put('Math/Race.md','---\ndoi: 10.1000/first\n---\n# Race\nBody');
  await f.plugin.push(false);await f.modals.at(-1).onConfirm({'Math/Race.md':'replace'});
  const entry=f.store.all('entries').find(row=>row.metadata?.importPath==='Math/Race.md');
  note.content=note.content.replace('10.1000/first','10.1000/local');await f.plugin.push(false);
  f.store.update('entries',entry.id,{metadata:{...entry.metadata,doi:'10.1000/newer-website'}});
  await assert.rejects(f.modals.at(-1).onConfirm({'Math/Race.md':'replace'}),/网站在预览后改变/);
  assert.equal(f.store.get('entries',entry.id).metadata.doi,'10.1000/newer-website');
  assert.equal(f.plugin.settings.logs.at(-1).status,'failed');
});

test('plugin MFA keeps pending tokens off disk, rejects wrong code, verifies owner with AAL2 session and refreshes in memory',async t=>{
  let refreshes=0;
  const f=await fixture(t,{saved:{access_token:'do-not-persist',password:'do-not-persist'},network:async input=>{
    const url=new URL(input.url),body=input.body?JSON.parse(input.body):{};
    if(url.pathname==='/api/obsidian/config')return{status:200,json:{mode:'supabase',supabaseUrl:'https://auth.example.test',publishableKey:'public-key'}};
    if(url.pathname==='/auth/v1/token'&&url.searchParams.get('grant_type')==='password')return{status:200,json:{access_token:'aal1-access',refresh_token:'aal1-refresh',expires_in:3600}};
    if(url.pathname==='/auth/v1/user')return{status:200,json:{factors:[{id:'totp-factor',factor_type:'totp',status:'verified'}]}};
    if(url.pathname.endsWith('/challenge'))return{status:200,json:{id:'challenge-1'}};
    if(url.pathname.endsWith('/verify')){assert.equal(body.challenge_id,'challenge-1');return body.code==='123456'?{status:200,json:{access_token:'aal2-access',refresh_token:'aal2-refresh',expires_in:3600}}:{status:422,json:{error:'验证码不正确'}};}
    if(url.pathname==='/auth/v1/token'){assert.equal(body.refresh_token,'aal2-refresh');refreshes++;return{status:200,json:{access_token:'aal2-refreshed',refresh_token:'rotated',expires_in:3600}};}
    if(url.pathname==='/api/obsidian/session'){assert.match(input.headers.Authorization,/^Bearer aal2-/);return{status:200,json:{authenticated:true}};}
    if(url.pathname==='/auth/v1/logout')return{status:204,json:null};
    throw new Error('Unexpected auth mock '+input.url);
  }});
  const result=await f.plugin.login('owner@example.test','password-secret');assert.equal(result.mfaRequired,true);assert.equal(f.plugin.session,null);assert.equal(f.persisted.length,0);
  await assert.rejects(f.plugin.api('/index'),/先在插件设置中登录/);
  await assert.rejects(f.plugin.verifyMfa('000000'),/验证码不正确/);assert.equal(f.plugin.session,null);
  await f.plugin.verifyMfa('123456');assert.equal(f.plugin.pendingMfa,null);assert.equal(f.plugin.session.access_token,'aal2-access');
  f.plugin.session.expiresAt=Date.now()-1;await f.plugin.api('/session');assert.equal(refreshes,1);
  await f.plugin.saveSettings();const disk=JSON.stringify(f.persisted);for(const secret of ['password-secret','aal1-access','aal2-access','aal2-refreshed','rotated','do-not-persist'])assert.equal(disk.includes(secret),false,secret);
  await f.plugin.disconnect();assert.equal(f.plugin.session,null);assert.equal(f.plugin.pendingMfa,null);
});

test('per-file logs are bounded and scrub bearer tokens',async t=>{
  const f=await fixture(t);for(let i=0;i<205;i++)await f.plugin.log('push',`Sample/${i}.md`,'failed',new Error('Bearer secret-token'));
  assert.equal(f.plugin.settings.logs.length,200);assert.equal(f.plugin.settings.logs[0].path,'Sample/5.md');assert.equal(JSON.stringify(f.persisted).includes('secret-token'),false);
});
