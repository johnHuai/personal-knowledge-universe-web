import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, unlink } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';

const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { build } = require('esbuild');
const output = new URL(`../artifacts/reader-v04-test-${process.pid}.mjs`, import.meta.url);
let view;
before(async () => {
  await mkdir(new URL('../artifacts/', import.meta.url), { recursive:true });
  await build({ stdin:{contents:"export {default as Markdown, extractHeadings, resolveWikiEntry, getCitationKeys} from './packages/ui/src/Markdown.tsx'; export {default as AcademicContents,readablePdfUrl} from './apps/web/src/app/components/AcademicContents.tsx'; export {default as Home} from './apps/web/src/app/components/Home.tsx';", resolveDir:new URL('../',import.meta.url).pathname.replace(/^\/(\w:)/,'$1'), loader:'tsx'}, outfile:output.pathname.replace(/^\/(\w:)/,'$1'), bundle:true, platform:'node', format:'esm', external:['react','react-dom','react-router-dom','mermaid','lucide-react'], loader:{'.css':'empty'}, jsx:'automatic' });
  view=await import(output.href);
});
after(async()=>{await unlink(output).catch(()=>{});});
const render=(Component,props)=>renderToStaticMarkup(React.createElement(StaticRouter,{location:'/'},React.createElement(Component,props)));
const entry=(patch={})=>({id:'node-a',slug:'new-title',title:'曲率',summary:'曲率的意义',body:'',metadata:{aliases:'旧名称\nCurvature'},type:'concept',domainId:'math',status:'published',visibility:'public',tags:[],maturity:'growing',url:'',createdAt:'2026-10-09',updatedAt:'2026-10-09',...patch});
const data=(patch={})=>({entries:[],domains:[],relations:[],roadmaps:[],settings:{title:'知域',author:'刘怀睿'},contentTypes:[],relationTypes:[],...patch});

test('stable ID, historical slug, aliases and explicit anchors survive title changes',()=>{
  const target=entry();
  const html=render(view.Markdown,{content:'## 新标题 {#persistent-anchor}\n\n[[node-a#persistent-anchor|稳定引用]] [[旧名称]] [[old-title]]',entries:[target],aliases:{'old-title':'new-title'}});
  assert.match(html,/id="persistent-anchor"/);assert.doesNotMatch(html,/\{#persistent-anchor\}/);
  assert.match(html,/href="\/notes\/node-a#persistent-anchor"/);
  assert.equal((html.match(/href="\/notes\/new-title"/g)||[]).length,2);
  assert.equal(view.extractHeadings('## 新标题 {#persistent-anchor}')[0].id,'persistent-anchor');
  assert.equal(view.resolveWikiEntry('Curvature',[target]).id,'node-a');
  assert.equal(view.resolveWikiEntry('Curvature',[target,entry({id:'other',slug:'other'})]),undefined,'ambiguous aliases must not point at an arbitrary note');
});

test('citations resolve only accessible bibliography and preserve explicit PDF page',()=>{
  const reference=entry({id:'paper-id',slug:'paper',title:'可公开论文',type:'paper',metadata:{citationKey:'doe2020',authors:'Doe',year:'2020'}});
  const html=render(view.Markdown,{content:'见 [@doe2020, p. 12] 与 [@privateKey]。\n\n`[@codeKey]`\n\n```text\n[@exampleKey]\n```',entries:[reference]});
  assert.match(html,/href="\/notes\/paper-id#pdf-page-12"/);assert.match(html,/Doe, 2020, p\. 12/);
  assert.match(html,/引用待补充：privateKey/);assert.doesNotMatch(html,/href="[^\"]*privateKey|href="[^\"]*codeKey/);
  assert.deepEqual(view.getCitationKeys('[@doe2020]\n`[@not-real]`\n$$[@mathKey]$$'),['doe2020']);
});

test('configured LaTeX macros render with non-executable trust boundary and images have captions',()=>{
  const html=render(view.Markdown,{content:'$\\RR$\n\n![曲面示意](/api/media/image-id "局部曲率")\n\n$\\href{javascript:alert(1)}{x}$',macros:{'\\RR':'\\mathbb{R}'},entrySlug:'new-title'});
  assert.match(html,/mathbb/);assert.doesNotMatch(html,/href="javascript:/);
  assert.match(html,/reader-image-caption">局部曲率/);assert.match(html,/aria-label="放大图片：曲面示意"/);
  assert.match(html,/src="\/api\/media\/image-id\?entry=new-title"/);
});

test('academic structure, multiple proofs and bibliography render without private node lookup',()=>{
  const theorem=entry({type:'theorem',body:'[@reference]',metadata:{assumptions:'紧致流形。',statement:'结论。',proofs:JSON.stringify([{id:'geometric',title:'几何证明',body:'证明正文',prerequisites:'[[node-a]]'}])}});
  const paper=entry({id:'ref',type:'paper',title:'参考论文',metadata:{citationKey:'reference',authors:'Author'}});
  const before=render(view.AcademicContents,{entry:theorem,entries:[paper],data:data(),position:'before'});
  const after=render(view.AcademicContents,{entry:theorem,entries:[paper],data:data(),position:'after'});
  assert.match(before,/假设与适用条件/);assert.match(before,/陈述与结论/);
  assert.match(after,/id="proof-geometric"/);assert.match(after,/参考文献/);assert.match(after,/href="\/notes\/ref"/);
  assert.equal(view.readablePdfUrl('javascript:alert(1)','shared'),null);
  assert.equal(view.readablePdfUrl('/api/media/pdf-id','shared'),'/api/media/pdf-id?entry=shared');
});

test('homepage uses saved copy, module order and unlimited domain discovery beyond star preview',()=>{
  const domains=Array.from({length:15},(_,i)=>({id:`domain-${i}`,slug:`field-${i}`,name:`领域 ${i}`,englishName:`Field ${i}`,description:'描述',parentId:null,sortOrder:i,icon:'compass',color:'#abc'}));
  const html=render(view.Home,{data:data({domains,site:{home:{title:'我的知识宇宙',eyebrow:'PERSONAL LAB',description:'自定义介绍',modules:['hero','latest','domains'],domainIds:['domain-14','domain-1'],domainLimit:1,featuredLimit:1,latestLimit:1}}})});
  assert.match(html,/我的知识宇宙/);assert.match(html,/自定义介绍/);assert.match(html,/探索全部 15 个领域/);
  assert.ok(html.indexOf('home-module-latest')<html.indexOf('home-module-domains'));
  assert.match(html,/<a[^>]*class="domain-card"[^>]*href="\/domains\/field-14"/);
  assert.doesNotMatch(html,/home-module-exploration/);
});
