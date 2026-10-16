import { memo, useEffect, useRef, useState } from 'react';
import type { Entry } from '@universe/knowledge';
import { mutate } from '@universe/knowledge/api';
import Markdown from '@universe/ui/markdown';

// Keep expensive math/diagram rendering out of the keystroke update. Memo is
// essential: the parent editor still renders immediately with the new text.
const Preview = memo(function Preview({ value, entries }: { value: string; entries: Entry[] }) {
  return value ? <Markdown content={value} entries={entries} /> : <p className="studio-empty">写下第一句话，公式与笔记链接将在这里呈现。</p>;
});

const templates: Record<string, string> = {
  '定理与证明': '## 定理\n\n写下假设与结论。\n\n## 直觉\n\n为什么这个结论自然？\n\n## 证明\n\n> [!proof]- 证明\n> 逐步给出证明，并注明使用的前提。\n\n## 例子\n\n## 反例与边界\n\n## 相关知识\n\n',
  '定义与概念': '## 定义\n\n## 直觉\n\n## 例子\n\n## 非例子\n\n## 与其他概念的联系\n\n',
  '物理推导': '## 物理问题\n\n## 假设与适用范围\n\n## 推导\n\n$$\nE = mc^2\n\\tag{1}\\label{eq:energy}\n$$\n\n参见式 \\eqref{eq:energy}。\n\n## 量纲与极限检查\n\n## 物理解释\n\n',
  '例题与解答': '## 题目\n\n> [!hint]- 提示\n> 提示写在这里。\n\n> [!solution]- 解答\n> 解答写在这里。\n\n## 反思\n\n',
  '项目作品': '## 项目概览\n\n## 问题与动机\n\n## 数学背景\n\n## 技术架构\n\n## 实现过程\n\n## 演示与截图\n\n## 我学到了什么\n\n## 相关知识\n\n',
};

export default function MarkdownEditor({ value, onChange, entries, disabled = false }: { value: string; onChange: (value: string) => void; entries: Entry[]; disabled?: boolean }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const valueRef = useRef(value); valueRef.current = value;
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>('split');
  const [preview, setPreview] = useState({ value, entries });
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    if (mode === 'edit' || composing) return;
    const timer = setTimeout(() => setPreview({ value, entries }), mode === 'preview' ? 0 : 700);
    return () => clearTimeout(timer);
  }, [value, entries, mode, composing]);
  const [suggest, setSuggest] = useState<{ start: number; end: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState('');
  const options = suggest ? entries.filter(entry => `${entry.title} ${entry.slug}`.toLowerCase().includes(suggest.query.toLowerCase())).slice(0, 7) : [];
  function inspect(text: string, caret: number) {
    const match = /\[\[([^\]\n]*)$/.exec(text.slice(Math.max(0, caret - 200), caret));
    setSuggest(match ? { start: caret - match[0].length, end: caret, query: match[1] } : null); setActive(0);
  }
  function insert(text: string, start = area.current?.selectionStart ?? valueRef.current.length, end = area.current?.selectionEnd ?? start) {
    onChange(valueRef.current.slice(0, start) + text + valueRef.current.slice(end));
    setSuggest(null); requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(start + text.length, start + text.length); });
  }
  function choose(entry: Entry) { if (suggest) insert(`[[${entry.title}]]`, suggest.start, suggest.end); }
  async function upload(files: File[]) {
    if (uploading || disabled) return;
    const images = files.filter(file => file.type.startsWith('image/'));
    if (!images.length) return;
    setUploading(true); setMessage('正在上传图片…');
    try {
      const links: string[] = [];
      for (const file of images) {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 3_000_000) throw new Error('每张图片须为 PNG、JPEG 或 WebP，且不超过 3 MB。');
        const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('无法读取图片。')); reader.readAsDataURL(file); });
        const media = await mutate<{ url: string }>('/media', 'POST', { name: file.name, base64 });
        links.push(`![${file.name.replace(/[\[\]\\]/g, '')}](${media.url})`);
      }
      insert(`\n${links.join('\n')}\n`); setMessage(`已插入 ${links.length} 张图片。`);
    } catch (error) { setMessage(error instanceof Error ? error.message : '上传失败，请重试。'); }
    finally { setUploading(false); }
  }
  return <div className="writing-workbench">
    <div className="studio-writing-toolbar"><span>正文 · Markdown / LaTeX / WikiLinks</span><div className="studio-segment">{([['edit', '编辑'], ['split', '分栏'], ['preview', '预览']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>)}</div></div>
    <div className="studio-toolbar writing-tools"><select aria-label="插入学术模板" defaultValue="" onChange={event => { if (event.target.value) insert(`\n${templates[event.target.value]}`); event.target.value = ''; }} disabled={disabled}><option value="">插入学术模板…</option>{Object.keys(templates).map(label => <option key={label}>{label}</option>)}</select><label className="button button-ghost">{uploading ? '上传中…' : '插入图片'}<input className="studio-sr-only" aria-label="插入图片" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={disabled || uploading} onChange={event => { void upload(Array.from(event.target.files || [])); event.target.value = ''; }} /></label><small>支持粘贴或拖入图片 · 输入 [[ 连接笔记</small></div>
    <div className={`writing-panes writing-${mode}`}>
      {mode !== 'preview' && <div className="writing-source"><textarea ref={area} className="studio-body-input" aria-label="Markdown 正文" rows={20} value={value} disabled={disabled} onChange={event => { onChange(event.target.value); if (!composing) inspect(event.target.value, event.target.selectionStart); }} onClick={event => inspect(value, event.currentTarget.selectionStart)} onCompositionStart={() => { setComposing(true); setSuggest(null); }} onCompositionEnd={event => { setComposing(false); inspect(event.currentTarget.value, event.currentTarget.selectionStart); }} onKeyDown={event => { if (event.nativeEvent.isComposing || composing || !suggest) return; if (event.key === 'Escape') setSuggest(null); if (options.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setActive(index => (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length); } if (options.length && (event.key === 'Enter' || event.key === 'Tab')) { event.preventDefault(); choose(options[active]); } }} onPaste={event => { const files = Array.from(event.clipboardData.files); if (files.length) { event.preventDefault(); void upload(files); } }} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void upload(Array.from(event.dataTransfer.files)); } }} placeholder={'## 一个值得探索的想法\n\n输入 [[ 选择相关笔记。'} />
      {suggest && <div role="listbox" aria-label="笔记链接建议" className="writing-suggestions">{options.length ? options.map((entry, index) => <button key={entry.id} type="button" role="option" aria-selected={active === index} onMouseDown={event => event.preventDefault()} onClick={() => choose(entry)}>{entry.title}<small>{entry.type}</small></button>) : <p>没有匹配笔记，可继续输入新名称。</p>}</div>}</div>}
      {mode !== 'edit' && <div className="studio-markdown-preview" aria-label="正文实时预览">{preview.value !== value && <small className="studio-help">输入暂停后更新预览</small>}<Preview value={preview.value} entries={preview.entries} /></div>}
    </div>{message && <p className="studio-help" role="status">{message}</p>}
  </div>;
}
