import assert from 'node:assert/strict';
import { mkdir,writeFile } from 'node:fs/promises';
import {chromium} from '@playwright/test';
import {unzipSync,strFromU8} from 'fflate';
const base=process.env.VERIFY_URL||'https://personal-knowledge-universe-seven.vercel.app';
const checks=[];
async function json(path){const response=await fetch(base+path);assert.equal(response.status,200,path);return response.json();}
await mkdir('artifacts',{recursive:true});
const state=await json('/api/public/catalog');assert.equal(state.settings.author,'刘怀睿');assert.ok(state.entries.length>0);assert.ok(state.entries.every(entry=>entry.body===''&&!Object.keys(entry.metadata||{}).some(key=>/^(import|internal|sync|draft|version)/i.test(key))));assert.equal(state.workspace,undefined);checks.push('public summaries and sanitized metadata');
assert.ok((await json('/api/public/search?q='+encodeURIComponent('流形')+'&limit=2')).total>0);assert.ok((await json('/api/public/graph?limit=3')).entries.length<=3);checks.push('server search and bounded graph');
const entry=await json('/api/public/entries/riemannian-metric');assert.ok(entry.body.length>0);assert.equal((await json('/api/session')).mode,'supabase');
for(const path of ['/api/admin/state','/api/workbench/publish','/api/workbench/trash','/api/backup','/api/workspace/preferences','/api/obsidian/index','/api/workbench/site','/api/workbench/inbox','/api/workbench/search','/api/backup/manifest','/api/security','/api/operations'])assert.equal((await fetch(base+path)).status,401,path);checks.push('anonymous admin, inbox, private search, security and backup access rejected');
for(const path of ['/.env','/.vercel/cli-auth/auth.json','/data/universe.sqlite','/not-a-real-route-v03'])assert.equal((await fetch(base+path)).status,404,path);checks.push('private files and unknown route unavailable');
const archiveResponse=await fetch(base+'/downloads/knowledge-universe-obsidian.zip');assert.equal(archiveResponse.status,200);const archive=unzipSync(new Uint8Array(await archiveResponse.arrayBuffer()));assert.equal(JSON.parse(strFromU8(archive['knowledge-universe/manifest.json'])).version,'0.4.0');assert.ok(archive['knowledge-universe/sync-core.cjs']);checks.push('Obsidian ZIP downloadable');
const browser=await chromium.launch({channel:'chrome',headless:true,...(process.env.HTTPS_PROXY?{proxy:{server:process.env.HTTPS_PROXY}}:{})});const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
try{
 await page.goto(base);await page.locator('.site-header[data-ready="true"]').waitFor();await page.keyboard.press('Control+k');await page.getByRole('textbox',{name:'搜索知识宇宙'}).fill('流形');await page.locator('.search-results>button').first().waitFor();await page.keyboard.press('Escape');checks.push('production hydration and search UI');
 await page.goto(base+'/notes/riemannian-metric');await page.locator('.site-header[data-ready="true"]').waitFor();await page.locator('.reader-equation').first().waitFor();await page.locator('.reader-controls summary').click();await page.getByRole('button',{name:'暖纸',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.reader-page')?.getAttribute('data-reader-theme')==='paper');await page.reload();await page.locator('.site-header[data-ready="true"]').waitFor();await page.waitForFunction(()=>document.querySelector('.reader-page')?.getAttribute('data-reader-theme')==='paper');await page.screenshot({path:'artifacts/v04-production-reader.png'});checks.push('equation controls and persistent reading theme');
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:'artifacts/v04-production-mobile.png'});checks.push('mobile reader has no horizontal overflow');
 await page.goto(base+'/studio');await page.getByRole('heading',{name:'回到知识工作室'}).waitFor();await page.getByRole('button',{name:'忘记密码？',exact:true}).click();await page.getByRole('heading',{name:'找回管理员密码'}).waitFor();checks.push('cloud login and password recovery interface');await page.screenshot({path:'artifacts/v04-production-studio.png'});
 assert.deepEqual(errors,[]);
 const report={verifiedAt:new Date().toISOString(),url:base,author:state.settings.author,domains:state.domains.length,entries:state.entries.length,checks,pageErrors:errors};await writeFile('artifacts/v04-production-verification.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{await browser.close();}
