import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,unlink} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const require=createRequire(new URL('../apps/web/package.json',import.meta.url));
const {build}=require('esbuild');
const output=new URL(`../artifacts/reader-test-${process.pid}.mjs`,import.meta.url);
let Markdown;
before(async()=>{await mkdir(new URL('../artifacts/',import.meta.url),{recursive:true});await build({entryPoints:[new URL('../packages/ui/src/Markdown.tsx',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],outfile:output.pathname.replace(/^\/(\w:)/,'$1'),bundle:true,platform:'node',format:'esm',external:['react','react-dom','mermaid'],loader:{'.css':'empty'},jsx:'automatic'});Markdown=(await import(output.href)).default;});
after(async()=>{await unlink(output).catch(()=>{});});
const render=(content,extra={})=>renderToStaticMarkup(React.createElement(Markdown,{content,...extra}));
test('academic callouts, equations and references are rendered semantically',()=>{
 const html=render('> [!theorem] 平方\n> 每个数都有平方。\n\n> [!proof]- 证明\n> 证明内容。\n\n$$\nx^2 \\label{eq:square}\n$$\n\n见 \\eqref{eq:square}。');
 assert.match(html,/<aside class="academic-callout callout-theorem">/);
 assert.match(html,/<details class="academic-callout callout-proof">/);
 assert.match(html,/<summary>证明<\/summary>/);
 assert.match(html,/id="eq-eqsquare"/);assert.match(html,/href="#eq-eqsquare"/);
 assert.match(html,/复制公式 1 的 LaTeX/);assert.doesNotMatch(html,/mathcolor|katex-error/);
});
test('code examples remain literal and unlisted assets carry only their article scope',()=>{
 const html=render('```latex\n\\eqref{eq:hidden}\n[[Secret]]\n```\n\n![图片](/api/media/abc-123)\n\n[bad](javascript:alert(1))',{entrySlug:'shared-note'});
 assert.doesNotMatch(html,/href="#eq-hidden"|href="javascript/);
 assert.match(html,/src="\/api\/media\/abc-123\?entry=shared-note"/);
});
test('knowledge links offer a focusable preview while unknown links remain prose',()=>{
 const html=render('[[切空间]] 与 [[未公开概念]]',{entries:[{id:'x',slug:'tangent-space',title:'切空间',summary:'一点处的线性近似'}]});
 assert.match(html,/href="\/notes\/tangent-space"/);assert.match(html,/aria-label="预览：切空间"/);
 assert.doesNotMatch(html,/href="[^\"]*未公开/);
});
test('same-line standalone display math is numbered while inline and code math remain unchanged',()=>{
 const html=render('$$x^2 \\tag{A}\\label{eq:a}$$\n\n见 \\eqref{eq:a} 与 $x$。\n\n```text\n$$not a formula$$\n```');
 assert.match(html,/reader-equation/);assert.match(html,/复制公式 A 的 LaTeX/);assert.match(html,/式（A）/);
 assert.equal((html.match(/class="reader-equation"/g)||[]).length,1);
});
