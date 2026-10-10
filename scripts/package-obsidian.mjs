import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { zipSync } from 'fflate';
const files={};
for(const name of ['manifest.json','main.js','sync-core.cjs','styles.css','README.md']) files[`knowledge-universe/${name}`]=new Uint8Array(readFileSync(new URL(`../plugins/obsidian-knowledge-universe/${name}`,import.meta.url)));
const output=new URL('../public/downloads/',import.meta.url);mkdirSync(output,{recursive:true});writeFileSync(new URL('knowledge-universe-obsidian.zip',output),zipSync(files,{level:9}));
console.log('Obsidian plugin packaged.');
