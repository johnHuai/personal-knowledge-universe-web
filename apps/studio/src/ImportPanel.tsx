import { useEffect, useState } from 'react';
import { Download, FileText, FolderOpen, Image, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { UniverseData } from '@universe/knowledge';
import { mutate, request } from '@universe/knowledge/api';
import './import.css';
import TransferPanel from './TransferPanel';

type Run = (action: () => Promise<unknown>, message: string) => Promise<boolean>;
interface Props { data: UniverseData; run: Run; busy: boolean }
interface ImportFile { name: string; content: string }
interface Asset { name: string; hash: string; file: File }
interface MediaItem { id: string; name: string; mime: string; size: number; url: string; createdAt: string }
interface Preview { revision: string; warnings: string[]; files: { name: string; title: string; type: string; domainId?: string; before?: string; after?: string; action: 'create' | 'update' | 'unchanged' | 'conflict'; reason: string }[] }
const labels = { create: '新增', update: '更新', unchanged: '无变化', conflict: '需要选择' };
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试。';
function encodeFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('无法读取图片。')); reader.readAsDataURL(file); });
}
async function fileHash(file: File) { return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())), byte => byte.toString(16).padStart(2, '0')).join(''); }

export default function ImportPanel({ data, run, busy }: Props) {
  const [domainId, setDomainId] = useState(data.domains[0]?.id ?? '');
  const [sourceId, setSourceId] = useState('我的 Obsidian 知识库');
  const [files, setFiles] = useState<ImportFile[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [decisions, setDecisions] = useState<Record<string, string>>({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [selectionNote, setSelectionNote] = useState('');
  const [result, setResult] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [analysisAttempt, setAnalysisAttempt] = useState(0);
  const [fileKey, setFileKey] = useState(0);
  const [mappings,setMappings] = useState<{folder:string;domainId:string}[]>([]);
  const [mappedSource,setMappedSource] = useState('');
  useEffect(()=>{ let active=true; void request<{value:Record<string,{folder:string;domainId:string}[]>|null}>('/workspace/obsidian%3Amappings').then(saved=>{if(active){setMappings(saved.value?.[sourceId] ?? []);setMappedSource(sourceId);}}).catch(()=>{if(active){setMappings([]);setMappedSource(sourceId);}});return()=>{active=false;};},[sourceId]);
  const payload = () => ({ sourceId, domainId, files, mappings, assets: assets.map(({ name, hash }) => ({ name, hash })) });
  useEffect(() => {
    setPreview(null); setDecisions({});
    if (!files.length || !domainId || !sourceId.trim()) { setWorking(false); return; }
    let active = true; const controller = new AbortController(); setWorking(true); setError('');
    const timer = setTimeout(() => {
      void request<Preview>('/import/preview', { method: 'POST', body: JSON.stringify({ sourceId, domainId, files, mappings, assets: assets.map(({ name, hash }) => ({ name, hash })) }), signal: controller.signal })
        .then(value => { if (active) setPreview(value); }).catch(e => { if (active) setError(errorText(e)); }).finally(() => { if (active) setWorking(false); });
    }, 200);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [files, assets, domainId, sourceId, mappings, analysisAttempt]);
  const choose = async (selected: FileList | null, directory = false) => {
    setError(''); setResult(''); setWarnings([]); setPreview(null); setWorking(true);
    try {
      const raw = Array.from(selected ?? []);
      const list = raw.map(file => ({ file, name: directory ? file.webkitRelativePath.split('/').slice(1).join('/') : file.name })).filter(item => !item.name.split('/').some(part => part.startsWith('.')));
      const notes = list.filter(item => /\.(md|markdown|mdown)$/i.test(item.name));
      const pictures = list.filter(item => /\.(png|jpe?g|webp)$/i.test(item.name));
      if (!notes.length) throw new Error('没有找到可导入的 Markdown 笔记。');
      if (notes.length > 100 || notes.reduce((sum, item) => sum + item.file.size, 0) > 3_000_000) throw new Error('每次最多 100 篇笔记，文本总量不超过 3 MB。');
      if (pictures.length > 50 || pictures.some(item => item.file.size > 3_000_000) || pictures.reduce((sum, item) => sum + item.file.size, 0) > 30_000_000) throw new Error('每次最多 50 张图片，单张不超过 3 MB，图片总量不超过 30 MB。');
      const nextFiles = await Promise.all(notes.map(async item => ({ name: item.name, content: await item.file.text() })));
      const nextAssets = await Promise.all(pictures.map(async item => ({ ...item, hash: await fileHash(item.file) })));
      setFiles(nextFiles); setAssets(nextAssets);
      const ignored = raw.length - notes.length - pictures.length;
      setSelectionNote(`${notes.length} 篇笔记 · ${pictures.length} 张图片${ignored ? ` · 已跳过 ${ignored} 个其他文件或隐藏配置` : ''}`);
    } catch (e) { setFiles([]); setAssets([]); setError(errorText(e)); }
    finally { setWorking(false); }
  };
  const importFiles = async () => {
    if (!preview) return;
    const ok = await run(async () => {
      const media: { name: string; id: string }[] = [];
      const needsWrite = preview.files.some(file => ['create', 'update'].includes(file.action) || (file.action === 'conflict' && decisions[file.name] === 'replace'));
      if (needsWrite && assets.length) {
        const available = new Set((await request<{ items: MediaItem[] }>('/media')).items.map(item => item.id));
        const previous: { name: string; id: string; hash: string }[] = [];
        for (const entry of data.entries.filter(entry => entry.metadata?.importSource === sourceId.trim())) {
          try { const tracked = JSON.parse(String(entry.metadata?.importAssets ?? '[]')); if (Array.isArray(tracked)) previous.push(...tracked.filter(item => item && typeof item.name === 'string' && typeof item.id === 'string' && typeof item.hash === 'string')); } catch { /* no prior assets */ }
        }
        for (const asset of assets) {
          const existing = previous.find(item => item.name === asset.name && item.hash === asset.hash && available.has(item.id));
          const item = existing ?? await mutate<MediaItem>('/media', 'POST', { name: asset.name, base64: await encodeFile(asset.file) });
          media.push({ name: asset.name, id: item.id });
        }
      }
      const imported = await mutate<{ imported: number; created: number; updated: number; unchanged: number; skipped: number; warnings: string[]; entryIds?:string[] }>('/import', 'POST', { ...payload(), revision: preview.revision, decisions, media });
      setWarnings(imported.warnings ?? []);
      setResult(`新增 ${imported.created} 篇，更新 ${imported.updated} 篇，无变化 ${imported.unchanged} 篇，跳过 ${imported.skipped} 篇。写入的内容均为私有草稿。`);
      setRefresh(value => value + 1);
      if(imported.entryIds?.length) window.dispatchEvent(new CustomEvent('universe:imported',{detail:{entryIds:imported.entryIds}}));
    }, 'Markdown 导入完成，请在知识节点中检查和发布。');
    if (ok) { setFiles([]); setAssets([]); setPreview(null); setFileKey(value => value + 1); }
    else setAnalysisAttempt(value => value + 1);
  };
  const exportData = () => void run(async () => {
    const exported = await request('/export'); const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `knowledge-universe-${new Date().toISOString().slice(0, 10)}.json`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, '知识库备份已生成，浏览器将下载 JSON 文件。');
  const unresolved = preview?.files.some(file => file.action === 'conflict' && !decisions[file.name]);
  return <>
    <div className="studio-panel-title"><div><span className="eyebrow">IMPORT & EXPORT</span><h2>让现有知识进入宇宙</h2></div></div>
    <p className="studio-intro">从 Obsidian 知识库导入笔记、图片和双向链接，保留原有文件夹路径。</p>
    <p className="studio-help">导入完成后，可从“知识提取”批量识别定义、概念与定理，再生成图谱和学习路线。原笔记会保留，提取结果由你检查后保存。</p>
    <section className="studio-card"><h3>导入 Markdown 与 Obsidian</h3><p className="studio-help">选择文件或知识库文件夹，先分析再确认。文件路径、universe_id 和原文指纹用于识别重复导入与重命名；无法确定的文件需要选择。网页导入保留本地原文件；原生插件可在预览后双向同步。</p>
      <div className="studio-form-grid">
        <label className="studio-field"><span>知识库名称（重复导入时保持一致）</span><input aria-label="知识库名称（重复导入时保持一致）" maxLength={120} value={sourceId} onChange={e => setSourceId(e.target.value)} disabled={busy} /></label>
        <label className="studio-field"><span>导入到领域</span><select aria-label="导入到领域" value={domainId} onChange={e => setDomainId(e.target.value)} disabled={busy}><option value="">选择领域</option>{data.domains.map(domain => <option key={domain.id} value={domain.id}>{domain.name}</option>)}</select></label>
        <label className="studio-field"><span>选择 Markdown 文件（可多选）</span><input aria-label="选择 Markdown 文件（可多选）" key={`files-${fileKey}`} type="file" multiple accept=".md,.markdown,.mdown" disabled={busy || working} onChange={e => void choose(e.target.files)} /></label>
        <label className="studio-field"><span><FolderOpen size={14} /> 选择 Obsidian 文件夹</span><input aria-label="选择 Obsidian 文件夹" key={`folder-${fileKey}`} type="file" multiple {...{ webkitdirectory: '', directory: '' }} disabled={busy || working} onChange={e => void choose(e.target.files, true)} /></label>
      </div>
      <fieldset className="import-mappings"><legend>文件夹 → 领域映射</legend><p className="studio-help">未匹配的文件进入默认领域；子文件夹使用最长匹配。映射按知识库名称保存，也供原生插件读取。</p>{mappings.map((mapping,index)=><div className="import-mapping" key={index}><input aria-label={`文件夹 ${index+1}`} placeholder="例如 Geometry" value={mapping.folder} onChange={e=>setMappings(mappings.map((m,i)=>i===index?{...m,folder:e.target.value}:m))}/><select aria-label={`映射领域 ${index+1}`} value={mapping.domainId} onChange={e=>setMappings(mappings.map((m,i)=>i===index?{...m,domainId:e.target.value}:m))}>{data.domains.map(domain=><option key={domain.id} value={domain.id}>{domain.name}</option>)}</select><button className="studio-text-button" onClick={()=>setMappings(mappings.filter((_,i)=>i!==index))}>移除</button></div>)}<div className="transfer-actions"><button className="button button-ghost" disabled={busy||mappedSource!==sourceId} onClick={()=>setMappings([...mappings,{folder:'',domainId}])}>添加映射</button><button className="button button-ghost" disabled={busy||mappedSource!==sourceId} onClick={()=>void run(async()=>{const saved=await request<{value:Record<string,unknown>|null}>('/workspace/obsidian%3Amappings');await mutate('/workspace/obsidian%3Amappings','PUT',{value:{...saved.value,[sourceId]:mappings}});},'文件夹领域映射已保存。')}>保存映射</button></div></fieldset>
      {selectionNote && files.length > 0 && <p className="studio-help">{selectionNote}</p>}
      {working && <p role="status" className="studio-help">正在分析笔记与同步记录…</p>}
      {error && <p role="alert" className="studio-alert">{error}</p>}
      {preview && <div className="studio-import-preview"><h4>导入预览 · {preview.files.length} 个文件</h4>
        <ul>{preview.files.map(file => <li key={file.name} className={`import-file import-${file.action}`}><FileText size={15} /><div><strong>{file.title}</strong><small>{file.name} · {data.domains.find(d=>d.id===file.domainId)?.name} · {file.reason}</small>{file.before!==undefined&&file.before!==file.after&&<details><summary>查看正文差异</summary><div className="import-diff"><div><b>网站工作版本</b><pre>{file.before||'（空）'}</pre></div><div><b>导入文件版本</b><pre>{file.after||'（空）'}</pre></div></div></details>}</div><span className="import-action">{labels[file.action]}</span>{file.action === 'conflict' && <select aria-label={`处理冲突 ${file.name}`} value={decisions[file.name] ?? ''} onChange={e => setDecisions({ ...decisions, [file.name]: e.target.value })}><option value="">选择处理方式</option><option value="skip">跳过，保留网站版本</option><option value="replace">采用文件版本保存草稿</option></select>}</li>)}</ul>
        {preview.warnings.length > 0 && <ul className="studio-help">{preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
        <p className="studio-help">导入内容保存为私有工作草稿，已发布版本保持原样。请在发布中心检查后发布。</p>
        <button className="button button-primary" disabled={busy || working || unresolved || !preview.files.length} onClick={() => void importFiles()}><Upload size={15} />{busy ? '正在导入…' : preview.files.every(file => file.action === 'create') ? `确认导入 ${preview.files.length} 个私有草稿` : '确认导入与更新'}</button>
      </div>}
      {result && <p role="status" className="studio-import-result">{result}</p>}
      {warnings.length > 0 && <div className="studio-import-warnings"><h4>需要检查的链接或字段</h4><ul>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
    </section>
    <MediaPanel {...{ data, run, busy }} key={refresh} />
    <TransferPanel run={run} busy={busy}/>
    <section className="studio-card studio-export"><div><h3>导出知识库</h3><p className="studio-help">下载领域、节点、关系、学习路线、导入追踪和设置。JSON 包含私有内容；图片文件需从媒体库另行保存。</p></div><button className="button button-ghost" disabled={busy} onClick={exportData}><Download size={16} />导出 JSON</button></section>
  </>;
}

export function MediaPanel({ data, run, busy }: Props) {
  const [items, setItems] = useState<MediaItem[]>([]); const [error, setError] = useState(''); const [copied, setCopied] = useState('');
  const load = async () => { setError(''); try { setItems((await request<{ items: MediaItem[] }>('/media')).items); } catch (e) { setError(errorText(e)); } };
  useEffect(() => { void load(); }, []);
  const upload = async (file?: File) => {
    if (!file) return;
    await run(async () => { if (file.size > 3_000_000) throw new Error('单张图片不能超过 3 MB。'); await mutate('/media', 'POST', { name: file.name, base64: await encodeFile(file) }); await load(); }, '图片已保存，可复制 Markdown 引用到节点正文。');
  };
  return <section className="studio-card"><div className="import-media-title"><h3><Image size={18} /> 媒体库</h3><button className="studio-text-button" onClick={() => void load()} disabled={busy}><RefreshCw size={14} />刷新</button></div><p className="studio-help">PNG、JPEG、WebP，单张最多 3 MB。公开笔记引用的图片允许访客读取；未列出笔记的图片通过该笔记链接读取。草稿、私有与未引用图片仅管理员可见。</p>
    <label className="studio-field"><span>上传图片</span><input aria-label="上传图片" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={e => { void upload(e.target.files?.[0]); e.target.value = ''; }} /></label>
    {error && <p role="alert" className="studio-alert">{error}</p>}
    {!items.length && <p className="studio-empty">还没有图片。导入知识库文件夹时，支持的图片也会进入这里。</p>}
    <div className="import-media-grid">{items.map(item => { const used = data.entries.filter(entry => entry.body.includes(item.url)).length; return <article key={item.id} className="import-media-item"><a href={item.url} target="_blank" rel="noreferrer"><img src={item.url} alt={item.name} loading="lazy" /></a><strong title={item.name}>{item.name}</strong><small>{Math.ceil(item.size / 1024)} KB · {used ? `${used} 篇笔记引用` : '尚未引用'}</small><div><button className="studio-text-button" onClick={() => { void navigator.clipboard.writeText(`![${item.name.replace(/[\[\]\\]/g, '')}](${item.url})`).then(() => setCopied(item.id)).catch(() => setError('复制失败，请从图片链接复制地址。')); }}>{copied === item.id ? '已复制' : '复制 Markdown'}</button><button className="studio-icon-button studio-danger" aria-label={`删除图片 ${item.name}`} disabled={busy || used > 0} onClick={() => { if (window.confirm(`删除未引用图片“${item.name}”？`)) void run(async () => { await mutate(`/media/${item.id}`, 'DELETE'); await load(); }, '图片已删除。'); }}><Trash2 size={14} /></button></div></article>; })}</div>
  </section>;
}
