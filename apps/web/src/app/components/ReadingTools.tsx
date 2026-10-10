import { useEffect, useState, type CSSProperties } from 'react';
export type ReadingPreferences = {theme:'dark'|'light'|'paper';size:number;width:'normal'|'wide'};
const defaults:ReadingPreferences={theme:'dark',size:17,width:'normal'};
export function useReadingPreferences(){
 const [value,setValue]=useState<ReadingPreferences>(defaults);
 useEffect(()=>{try{const saved=JSON.parse(localStorage.getItem('universe:reading')||'null');if(saved)setValue({theme:['dark','light','paper'].includes(saved.theme)?saved.theme:'dark',size:Math.min(23,Math.max(15,Number(saved.size)||17)),width:saved.width==='wide'?'wide':'normal'});}catch{}},[]);
 function update(patch:Partial<ReadingPreferences>){setValue(previous=>{const next={...previous,...patch};try{localStorage.setItem('universe:reading',JSON.stringify(next));}catch{}return next;});}
 return {value,update,style:{'--reader-font-size':`${value.size}px`} as CSSProperties};
}
export default function ReadingTools({value,onChange}:{value:ReadingPreferences;onChange:(patch:Partial<ReadingPreferences>)=>void}){
 useEffect(()=>{let expanded:HTMLDetailsElement[]=[];const before=()=>{expanded=[...document.querySelectorAll<HTMLDetailsElement>('.reader-article details:not([open])')];expanded.forEach(item=>item.open=true);};const after=()=>{expanded.forEach(item=>item.open=false);expanded=[];};window.addEventListener('beforeprint',before);window.addEventListener('afterprint',after);return()=>{window.removeEventListener('beforeprint',before);window.removeEventListener('afterprint',after);};},[]);
 return <details className="reader-controls"><summary>阅读设置</summary><div><fieldset><legend>阅读主题</legend>{([['dark','深色'],['light','浅色'],['paper','暖纸']] as const).map(([key,label])=><button key={key} type="button" aria-pressed={value.theme===key} onClick={()=>onChange({theme:key})}>{label}</button>)}</fieldset><label>字号 <input type="range" min="15" max="23" value={value.size} onChange={event=>onChange({size:Number(event.target.value)})}/><output>{value.size}px</output></label><label>正文宽度 <select value={value.width} onChange={event=>onChange({width:event.target.value as ReadingPreferences['width']})}><option value="normal">适中</option><option value="wide">宽屏</option></select></label><button type="button" onClick={()=>window.print()}>打印 / 保存 PDF</button></div></details>;
}
