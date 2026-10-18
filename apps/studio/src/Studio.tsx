import { Children, cloneElement, isValidElement, useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ArrowDown, ArrowUp, BookOpen, Check, ChevronRight, Eye, FileText, GitBranch, GripVertical, LayoutDashboard, LogOut, Network, Plus, Save, Settings as SettingsIcon, Trash2, Upload, X } from 'lucide-react';
import { getSession, getStudioBootstrap, getUniverse, mutate } from '@universe/knowledge/api';
import type { WorkEntry } from './workbench';
import type { ContentTypeDef, Domain, Entry, Relation, RelationTypeDef, Roadmap, Session, Settings, UniverseData } from '@universe/knowledge';
import { domainTemplates, getDomainTemplate } from '@universe/knowledge';
import Markdown from '@universe/ui/markdown';
import GraphEditor from './GraphEditor';
import ImportPanel from './ImportPanel';
import NodeWorkspace from './NodeWorkspace';
import { PublishPanel, TrashPanel } from './PublishingPanels';
import LearningPanel, { ContinueLearning } from './LearningPanel';
import CurationPanel from './CurationPanel';
import RecoveryGate from './RecoveryGate';
import { useDraftProtection } from './DraftProtection';
import { MfaGate } from './SecurityPanel';
import OperationsPanel from './OperationsPanel';
import SitePanel from './SitePanel';
import ResearchPanel from './ResearchPanel';
import ExtractionPanel from './ExtractionPanel';
import { DiagnosticsPanel, InboxPanel, PrivateSearch, RenameImpact } from './KnowledgeTools';
import './studio.css';

type Section = 'dashboard' | 'domains' | 'nodes' | 'relations' | 'graph' | 'roadmaps' | 'integrations' | 'settings' | 'publish' | 'trash' | 'learning' | 'curation' | 'site' | 'research' | 'diagnostics' | 'inbox' | 'search' | 'operations' | 'extraction';
type Run = (action: () => Promise<unknown>, message: string) => Promise<boolean>;
interface PanelProps { data: UniverseData; run: Run; busy: boolean }
const levelOptions = [['foundation', '基础'], ['undergraduate', '本科'], ['graduate', '研究生'], ['advanced', '进阶'], ['research', '研究'], ['frontier', '前沿']];
const navigation: { id: Section; title: string; icon: typeof LayoutDashboard }[] = [
  { id: 'dashboard', title: '总览', icon: LayoutDashboard }, { id: 'domains', title: '知识领域', icon: BookOpen },
  { id: 'nodes', title: '知识节点', icon: FileText }, { id: 'relations', title: '知识关系', icon: Network },
  { id: 'extraction', title: '知识提取', icon: GitBranch },
  { id: 'publish', title: '发布中心', icon: Upload }, { id: 'trash', title: '回收站', icon: Trash2 },
  { id: 'graph', title: '图谱编辑', icon: Network },
  { id: 'roadmaps', title: '学习路线', icon: GitBranch }, { id: 'learning', title: '学习与复习', icon: BookOpen }, { id: 'curation', title: '领域编排与专题', icon: LayoutDashboard }, { id: 'integrations', title: '导入与备份', icon: Upload },
  { id: 'settings', title: '设置与类型', icon: SettingsIcon },
  { id: 'inbox', title: '灵感收件箱', icon: Plus }, { id: 'search', title: '私人知识搜索', icon: FileText },
  { id: 'diagnostics', title: '全站知识检查', icon: Check }, { id: 'research', title: '文献与符号', icon: BookOpen },
  { id: 'site', title: '首页与领域模板', icon: LayoutDashboard }, { id: 'operations', title: '运行与账号', icon: SettingsIcon },
];
const slugify = (value: string) => value.trim().toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-+|-+$/g, '');
const idForStep = () => crypto.randomUUID();
const withOptionalId = <T extends { id: string }>(value: T) => ({ ...value, id: value.id || undefined });
function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={`studio-field ${wide ? 'studio-wide' : ''}`}><span>{label}</span>{Children.map(children, child => isValidElement<{ 'aria-label'?: string }>(child) && typeof child.type === 'string' && ['input','select','textarea'].includes(child.type) ? cloneElement(child, { 'aria-label': label }) : child)}</label>;
}
function Empty({ children }: { children: ReactNode }) { return <p className="studio-empty">{children}</p>; }
function Submit({ busy, editing }: { busy: boolean; editing?: boolean }) {
  return <button className="button button-primary" type="submit" disabled={busy}><Save size={15} />{busy ? '正在保存…' : editing ? '保存修改' : '创建'}</button>;
}
function PanelTitle({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return <div className="studio-panel-title"><div><span className="eyebrow">{eyebrow}</span><h2>{title}</h2></div>{children}</div>;
}
function DeleteButton({ busy, onClick, title }: { busy: boolean; onClick: () => void; title: string }) {
  return <button type="button" className="studio-icon-button studio-danger" disabled={busy} onClick={onClick} aria-label={title} title={title}><Trash2 size={16} /></button>;
}

export default function Studio({ onRefresh }: { onRefresh: () => Promise<void> | void }) {
  const [session, setSession] = useState<(Session & { mfaRequired?: boolean }) | null>(null);
  const [data, setData] = useState<UniverseData | null>(null);
  const [section, setSection] = useState<Section>('dashboard');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [entryToEdit, setEntryToEdit] = useState<string | null>(null);
  const [domainToEdit, setDomainToEdit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [forgot, setForgot] = useState(false);
  const [recoveryToken, setRecoveryToken] = useState('');
  const [importedIds, setImportedIds] = useState<string[]>([]);
  const [extractionIds, setExtractionIds] = useState<string[]>([]);
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    if (hash.get('type') === 'recovery' && hash.get('access_token')) { setRecoveryToken(hash.get('access_token')!); history.replaceState(null, '', location.pathname + location.search); }
    const imported = (event: Event) => { const ids = (event as CustomEvent<{ entryIds: string[] }>).detail?.entryIds || []; setImportedIds(ids); setSection('nodes'); setEntryToEdit(null); };
    const extract = (event: Event) => {
      if (!window.dispatchEvent(new Event('universe:before-navigate', { cancelable: true }))) return;
      setExtractionIds((event as CustomEvent<{ entryIds: string[] }>).detail?.entryIds || []);
      setSection('extraction'); setEntryToEdit(null); setNotice(''); setError('');
    };
    window.addEventListener('universe:imported', imported); window.addEventListener('universe:extract', extract);
    return () => { window.removeEventListener('universe:imported', imported); window.removeEventListener('universe:extract', extract); };
  }, []);
  const navigate = (next: Section) => { if (!window.dispatchEvent(new Event('universe:before-navigate', { cancelable: true }))) return; setSection(next); setEntryToEdit(null); setNotice(''); setError(''); };
  const load = useCallback(async () => {
    const result = await getStudioBootstrap();
    setSession(result.session);
    setData(result.state);
  }, []);
  useEffect(() => { load().catch(e => setError(e.message)); }, [load]);
  const run: Run = async (action, message) => {
    setBusy(true); setError(''); setNotice('');
    try { await action(); setData(await getUniverse(true)); setNotice(message); void Promise.resolve(onRefresh()).catch(() => {}); return true; }
    catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试。');
      const current = await getSession().catch(() => null);
      if (current && !current.authenticated) { setSession(current); setData(null); }
      return false;
    }
    finally { setBusy(false); }
  };
  const onDraftSaved = useCallback((result: WorkEntry, message?: string) => {
    setData(previous => {
      if (!previous) return previous;
      const entry = result.published || result.entry;
      const exists = previous.entries.some(item => item.id === entry.id);
      return { ...previous,
        entries: exists ? previous.entries.map(item => item.id === entry.id ? entry : item) : [...previous.entries, entry],
        workspace: [...(previous.workspace || []).filter(row => row.id !== `draft:${entry.id}`), { id: `draft:${entry.id}`, value: { entry: result.entry }, version: result.version, updatedAt: result.entry.updatedAt }],
      };
    });
    if (message) setNotice(message);
  }, []);
  const authenticate = async (event: FormEvent) => {
    event.preventDefault();
    const cloud = session?.mode === 'supabase';
    const setup = !cloud && session?.needsSetup;
    setBusy(true); setError('');
    try {
      const current = await mutate<Session & { mfaRequired?: boolean }>(setup ? '/setup' : '/login', 'POST', cloud ? { email: email.trim(), password } : { password });
      setSession(current); setPassword('');
      if (current.authenticated && !current.mfaRequired) setData(await getUniverse(true));
      setNotice(setup ? '工作室已创建。现在可以管理你的知识宇宙。' : '欢迎回来。');
    } catch (e) { setError(e instanceof Error ? e.message : '登录失败，请重试。'); }
    finally { setBusy(false); }
  };
  const logout = async () => {
    if (!window.dispatchEvent(new Event('universe:before-navigate', { cancelable: true }))) return;
    setBusy(true);
    try { const current = await mutate<Session>('/logout', 'POST'); setData(null); setSession(current); setNotice(''); setSection('dashboard'); }
    catch (e) { setError(e instanceof Error ? e.message : '退出失败，请重试。'); }
    finally { setBusy(false); }
  };
  if (forgot || recoveryToken) return <RecoveryGate token={recoveryToken || undefined} onDone={() => { setForgot(false); setRecoveryToken(''); }} />;
  if (!session) return <div className="studio-gate"><span className="eyebrow">KNOWLEDGE STUDIO</span><h1>正在打开工作室</h1>{error ? <><p role="alert" className="studio-alert">{error}</p><button className="button" onClick={() => { setError(''); void load().catch(e => setError(e.message)); }}>重新连接</button></> : <p>正在检查登录状态…</p>}</div>;
  if (session.mfaRequired) return <MfaGate onDone={() => void load().catch(error => setError(error.message))} />;
  if (!session.authenticated) return <div className="studio-gate">
    <div className="studio-gate-mark"><Network size={29} strokeWidth={1} /></div><span className="eyebrow">YOUR PRIVATE WORKSPACE</span>
    <h1>{session.needsSetup && session.mode !== 'supabase' ? '建立你的知识工作室' : '回到知识工作室'}</h1>
    <p>{session.mode === 'supabase' ? '使用你的管理员邮箱登录，管理云端知识库。' : session.needsSetup ? '设置管理员密码，开始整理、连接与发布你的知识。首次设置仅限本机访问。' : '登录后管理领域、内容、知识关系与学习路线。'}</p>
    <form onSubmit={authenticate}>
      {session.mode === 'supabase' && <Field label="管理员邮箱"><input name="email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} disabled={busy} /></Field>}
      <Field label={session.mode !== 'supabase' && session.needsSetup ? '设置管理员密码（至少 12 位）' : '管理员密码'}><input name="password" type="password" autoComplete={session.mode !== 'supabase' && session.needsSetup ? 'new-password' : 'current-password'} required maxLength={256} minLength={session.mode !== 'supabase' && session.needsSetup ? 12 : 1} value={password} onChange={e => setPassword(e.target.value)} disabled={busy} /></Field>
      {error && <p role="alert" className="studio-alert">{error}</p>}<button className="button button-primary" disabled={busy} type="submit">{busy ? '正在验证…' : session.needsSetup && session.mode !== 'supabase' ? '创建工作室' : '进入工作室'}<ChevronRight size={16} /></button>
      {session.mode === 'supabase' && <button type="button" className="studio-text-button" onClick={() => setForgot(true)}>忘记密码？</button>}
    </form>{session.mode === 'supabase' && <p className="studio-help">仅站点管理员可登录，不开放注册。忘记密码时可通过管理员邮箱找回。</p>}<a href="/" className="studio-return">返回公开首页</a>
  </div>;
  if (!data) return <div className="studio-gate"><p>{error || '正在加载知识库…'}</p><button className="button" onClick={() => void load().catch(e => setError(e.message))}>重新加载</button></div>;
  const props = { data, run, busy, onDraftSaved };
  return <div className="studio-shell">
    <aside className="studio-sidebar"><a className="studio-brand" href="/"><Network size={23} strokeWidth={1.2} /><span>Knowledge Studio<small>让知识持续生长</small></span></a>
      <span className="studio-nav-label">WORKSPACE</span><nav aria-label="工作室导航">{navigation.map(item => <button key={item.id} aria-current={section === item.id ? 'page' : undefined} onClick={() => navigate(item.id)}><item.icon size={17} strokeWidth={1.5} />{item.title}</button>)}</nav>
      <div className="studio-sidebar-bottom"><a href="/" className="studio-sidebar-link"><Eye size={16} />查看公开网站</a><button disabled={busy} onClick={() => void logout()}><LogOut size={16} />退出登录</button></div>
    </aside>
    <section className="studio-main"><div className="studio-topline"><span>KNOWLEDGE / {navigation.find(item => item.id === section)?.title}</span><span className="studio-private"><span />私人工作室</span></div>
      {error && <div role="alert" className="studio-alert">{error}<button aria-label="关闭错误提示" onClick={() => setError('')}><X size={16} /></button></div>}
      {notice && <div role="status" className="studio-notice"><Check size={16} />{notice}<button aria-label="关闭成功提示" onClick={() => setNotice('')}><X size={16} /></button></div>}
      {section === 'dashboard' && <><Dashboard data={data} navigate={navigate} /><ContinueLearning data={data} onContinue={() => navigate('learning')} /></>}
      {section === 'domains' && <DomainManager {...props} initialDomainId={domainToEdit} />}
      {section === 'nodes' && <NodeWorkspace {...props} initialEntryId={entryToEdit} importedIds={importedIds} />}
      {section === 'extraction' && <ExtractionPanel {...props} initialEntryIds={extractionIds} onNavigate={navigate} onEdit={id => { setEntryToEdit(id); setSection('nodes'); }} />}
      {section === 'publish' && <PublishPanel {...props} />}
      {section === 'trash' && <TrashPanel {...props} />}
      {section === 'learning' && <LearningPanel {...props} />}
      {section === 'curation' && <CurationPanel {...props} />}
      {section === 'relations' && <RelationManager {...props} />}
      {section === 'graph' && <GraphEditor {...props} onEditNode={id => { setEntryToEdit(id); setSection('nodes'); }} />}
      {section === 'roadmaps' && <RoadmapManager {...props} />}
      {section === 'integrations' && <ImportPanel {...props} />}
      {section === 'settings' && <SettingsPanel {...props} />}
      {section === 'site' && <SitePanel {...props} />}
      {section === 'research' && <ResearchPanel {...props} onEdit={id => { setEntryToEdit(id); setSection('nodes'); }} />}
      {section === 'inbox' && <InboxPanel {...props} onEdit={id => { setEntryToEdit(id); setSection('nodes'); }} />}
      {section === 'search' && <PrivateSearch data={data} onEdit={id => { setEntryToEdit(id); setSection('nodes'); }} />}
      {section === 'diagnostics' && <DiagnosticsPanel onEdit={id => { setEntryToEdit(id); setSection('nodes'); }} onDomain={id => { setDomainToEdit(id); setSection('domains'); }} />}
      {section === 'operations' && <OperationsPanel />}
    </section>
  </div>;
}

function Dashboard({ data, navigate }: { data: UniverseData; navigate: (section: Section) => void }) {
  const published = data.entries.filter(e => e.status === 'published' && e.visibility === 'public').length;
  return <><PanelTitle eyebrow="A SPACE FOR GROWING IDEAS" title="知识从这里生长"><button className="button button-primary" onClick={() => navigate('nodes')}><Plus size={16} />创建知识节点</button></PanelTitle>
    <p className="studio-intro">整理一个想法，建立一条联系，继续一段探索。</p>
    <div className="studio-stats">{[[data.domains.length, '知识领域', 'domains'], [data.entries.length, '知识节点', 'nodes'], [data.relations.length, '知识连接', 'relations'], [data.roadmaps.length, '学习路线', 'roadmaps']].map(([count, title, target]) => <button key={title} onClick={() => navigate(target as Section)}><span>{title}</span><strong>{count}</strong><ChevronRight size={17} /></button>)}</div>
    <div className="studio-dashboard-grid"><section className="studio-card"><div className="studio-card-heading"><h3>最近更新</h3><button className="studio-text-button" onClick={() => navigate('nodes')}>管理全部 →</button></div>{data.entries.length ? <div className="studio-recent">{[...data.entries].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6).map(entry => <div key={entry.id}><FileText size={17} /><span><strong>{entry.title}</strong><small>{data.contentTypes.find(t => t.id === entry.type)?.label || entry.type} · {data.domains.find(d => d.id === entry.domainId)?.name || '未归类'}</small></span><span className="studio-pill">{entry.status === 'draft' ? '草稿' : entry.visibility === 'private' ? '私有' : entry.visibility === 'unlisted' ? '不公开列出' : '公开'}</span></div>)}</div> : <Empty>从第一个概念、笔记或项目开始。</Empty>}</section>
    <section className="studio-card"><h3>知识库状态</h3><div className="studio-summary-row"><span>已发布公开节点</span><strong>{published}</strong></div><div className="studio-summary-row"><span>待整理草稿</span><strong>{data.entries.filter(e => e.status === 'draft').length}</strong></div><div className="studio-summary-row"><span>内容类型</span><strong>{data.contentTypes.length}</strong></div><p className="studio-help">公开页面只展示已发布且位于公开领域中的内容。私有领域下的内容会保持私有。</p><button className="button button-ghost" onClick={() => navigate('integrations')}><Upload size={15} />从 Markdown 开始</button></section></div>
  </>;
}

function blankDomain(): Domain { return { id: '', name: '', englishName: '', slug: '', description: '', color: '#a6bedc', icon: '◈', parentId: null, sortOrder: 0, visibility: 'public', template: 'standard' }; }
function DomainManager({ data, run, busy, initialDomainId }: PanelProps & { initialDomainId?: string | null }) {
  const [draft, setDraft] = useState<Domain>(blankDomain);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState(false);
  const guard = useDraftProtection('domain', draft, next => { setDraft(next); setOpen(true); }, open, busy);
  const templates = [...domainTemplates, ...(data.site?.templates || [])];
  useEffect(() => { const item = data.domains.find(domain => domain.id === initialDomainId); if (item) { guard.reset(item); setDraft({ ...item }); setOpen(true); } }, [initialDomainId]);
  const close = () => { if (guard.confirm()) setOpen(false); };
  const update = <K extends keyof Domain>(key: K, value: Domain[K]) => setDraft(previous => ({ ...previous, [key]: value }));
  const descendants = new Set<string>(draft.id ? [draft.id] : []);
  let changed = true;
  while (changed) { changed = false; for (const domain of data.domains) if (domain.parentId && descendants.has(domain.parentId) && !descendants.has(domain.id)) { descendants.add(domain.id); changed = true; } }
  const save = async (event: FormEvent) => {
    event.preventDefault(); const editing = Boolean(draft.id);
    if (await run(() => mutate(editing ? `/domains/${draft.id}` : '/domains', editing ? 'PUT' : 'POST', withOptionalId({ ...draft, slug: draft.slug || slugify(draft.englishName || draft.name) })), editing ? '领域已更新。' : '新领域已创建，公开导航、图谱与搜索会自动同步。')) { const fresh = blankDomain(); guard.saved(fresh); setDraft(fresh); setOpen(false); }
  };
  const domains = data.domains.filter(domain => `${domain.name} ${domain.englishName}`.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => a.sortOrder - b.sortOrder);
  return <><PanelTitle eyebrow="DOMAINS" title="知识领域"><button className="button button-primary" onClick={() => { if (!guard.confirm()) return; const fresh = blankDomain(); guard.reset(fresh); setDraft(fresh); setOpen(true); }}><Plus size={16} />新增领域</button></PanelTitle><p className="studio-intro">领域组织成树；新兴趣可以随时成为一片新的知识空间。</p>
    {guard.banner}{open && <form onSubmit={save} className="studio-card studio-editor"><div className="studio-card-heading"><h3>{draft.id ? '编辑领域' : '新增领域'}</h3><button type="button" className="studio-icon-button" aria-label="关闭领域编辑器" onClick={close}><X size={18} /></button></div><fieldset disabled={busy}><div className="studio-form-grid">
      <Field label="领域名称"><input required value={draft.name} onChange={e => update('name', e.target.value)} placeholder="例如：天文学" /></Field><Field label="英文名称"><input value={draft.englishName} onChange={e => update('englishName', e.target.value)} placeholder="Astronomy" /></Field>
      <Field label="链接标识 Slug"><input value={draft.slug} onChange={e => update('slug', e.target.value)} placeholder={slugify(draft.englishName || draft.name) || 'astronomy'} /></Field><Field label="父级领域"><select value={draft.parentId || ''} onChange={e => update('parentId', e.target.value || null)}><option value="">无，作为一级领域</option>{data.domains.filter(domain => !descendants.has(domain.id)).map(domain => <option key={domain.id} value={domain.id}>{domain.name}</option>)}</select></Field>
      <Field label="领域模板"><select value={draft.template} onChange={e => update('template', e.target.value as Domain['template'])}>{templates.map(template => <option key={template.id} value={template.id}>{template.label} · {template.modules.slice(1, 4).map(module => module.label).join('、')}</option>)}</select></Field><Field label="可见性"><select value={draft.visibility} onChange={e => update('visibility', e.target.value as Domain['visibility'])}><option value="public">公开</option><option value="private">私有（包含所有子领域）</option></select></Field>
      <div className="studio-wide studio-template-preview"><strong>领域主页预览 · {getDomainTemplate(draft.template, data.site?.templates).label}</strong><p className="studio-help">{getDomainTemplate(draft.template, data.site?.templates).description} 更换模板会调整页面栏目，已有内容会保留。</p><div>{getDomainTemplate(draft.template, data.site?.templates).modules.map(module => <span className="studio-pill" key={module.id}>{module.label}</span>)}</div></div>
      <Field label="图标 / 符号"><input value={draft.icon} maxLength={16} onChange={e => update('icon', e.target.value)} /></Field><Field label="点缀颜色"><div className="studio-color-input"><input type="color" value={draft.color} onChange={e => update('color', e.target.value)} /><span>{draft.color}</span></div></Field><Field label="排序（数字越小越靠前）"><input type="number" step="1" value={draft.sortOrder} onChange={e => update('sortOrder', Number(e.target.value))} /></Field>
      <Field label="领域描述" wide><textarea rows={3} value={draft.description} onChange={e => update('description', e.target.value)} /></Field>
    </div><RenameImpact collection="domains" id={draft.id} /><div className="studio-actions"><Submit busy={busy} editing={Boolean(draft.id)} /><button className="button button-ghost" type="button" onClick={close}>取消</button></div></fieldset></form>}
    <div className="studio-toolbar"><input aria-label="筛选领域" placeholder="搜索领域…" value={filter} onChange={e => setFilter(e.target.value)} /><span>{domains.length} 个领域</span></div>
    <div className="studio-list">{domains.length ? domains.map(domain => <div key={domain.id} className="studio-list-row"><span className="studio-domain-symbol" style={{ color: domain.color }}>{domain.icon || '◈'}</span><div className="studio-row-title"><strong>{domain.name}</strong><small>{domain.parentId ? `${data.domains.find(d => d.id === domain.parentId)?.name || ''} / ` : ''}{domain.englishName || domain.slug} · 排序 {domain.sortOrder}</small></div><span className="studio-pill">{domain.visibility === 'private' ? '私有' : '公开'}</span><button className="button button-ghost" onClick={() => { if (!guard.confirm()) return; guard.reset(domain); setDraft({ ...domain }); setOpen(true); }}>编辑</button><DeleteButton busy={busy} title={`删除领域 ${domain.name}`} onClick={() => { if (window.confirm(`删除领域“${domain.name}”？有子领域或内容时，需先移动这些内容。`)) void run(() => mutate(`/domains/${domain.id}`, 'DELETE'), '领域已删除。'); }} /></div>) : <Empty>还没有匹配的领域。点击“新增领域”开始创建。</Empty>}</div>
  </>;
}

function RelationManager({ data, run, busy }: PanelProps) {
  const [draft, setDraft] = useState<Relation>({ id: '', sourceId: '', targetId: '', type: data.relationTypes[0]?.id || '' });
  const guard = useDraftProtection('relation', draft, setDraft, true, busy);
  const selectDraft = (next: Relation) => { if (guard.confirm()) { guard.reset(next); setDraft(next); } };
  const [search, setSearch] = useState('');
  const title = (id: string) => data.entries.find(entry => entry.id === id)?.title || data.domains.find(domain => domain.id === id)?.name || id;
  const choices = data.entries.map(entry => ({ id: entry.id, title: entry.title }));
  const save = async (event: FormEvent) => {
    event.preventDefault(); const editing = Boolean(draft.id);
    if (await run(() => mutate(editing ? `/relations/${draft.id}` : '/relations', editing ? 'PUT' : 'POST', withOptionalId(draft)), editing ? '关系已更新。' : '知识关系已建立。')) { const fresh = { id: '', sourceId: '', targetId: '', type: data.relationTypes[0]?.id || '' }; guard.saved(fresh); setDraft(fresh); }
  };
  const relations = data.relations.filter(relation => `${title(relation.sourceId)} ${title(relation.targetId)} ${relation.type}`.toLowerCase().includes(search.toLowerCase()));
  return <><PanelTitle eyebrow="CONNECTIONS" title="建立知识之间的联系" /><p className="studio-intro">树告诉我们知识在哪里，关系告诉我们它如何与其他知识相连。</p>
    {guard.banner}<form className="studio-card" onSubmit={save}><h3>{draft.id ? '编辑关系' : '新增关系'}</h3><fieldset disabled={busy}><div className="studio-relation-form"><Field label={draft.type === 'prerequisite' ? '后续知识（需要先修）' : '起点'}><select required value={draft.sourceId} onChange={e => setDraft({ ...draft, sourceId: e.target.value })}><option value="">选择知识节点</option>{choices.map(choice => <option key={choice.id} value={choice.id}>{choice.title}</option>)}</select></Field><Field label="关系（由起点指向终点）"><select required value={draft.type} onChange={e => setDraft({ ...draft, type: e.target.value })}>{data.relationTypes.map(type => <option value={type.id} key={type.id}>{type.label}</option>)}</select></Field><Field label={draft.type === 'prerequisite' ? '先修知识（需要先掌握）' : '终点'}><select required value={draft.targetId} onChange={e => setDraft({ ...draft, targetId: e.target.value })}><option value="">选择知识节点</option>{choices.filter(choice => choice.id !== draft.sourceId).map(choice => <option key={choice.id} value={choice.id}>{choice.title}</option>)}</select></Field></div><div className="studio-actions"><Submit busy={busy} editing={Boolean(draft.id)} />{draft.id && <button className="button button-ghost" type="button" onClick={() => selectDraft({ id: '', sourceId: '', targetId: '', type: data.relationTypes[0]?.id || '' })}>取消编辑</button>}</div></fieldset></form>
    <div className="studio-toolbar"><input value={search} onChange={e => setSearch(e.target.value)} aria-label="搜索知识关系" placeholder="搜索关联的知识…" /><span>{relations.length} 条联系</span></div>
    <div className="studio-list">{relations.length ? relations.map(relation => <div className="studio-list-row" key={relation.id}><div className="studio-relation-pair"><strong>{title(relation.sourceId)}</strong><span>{data.relationTypes.find(type => type.id === relation.type)?.label || relation.type} →</span><strong>{title(relation.targetId)}</strong></div><button className="button button-ghost" onClick={() => selectDraft({ ...relation })}>编辑</button><DeleteButton busy={busy} title="删除关系" onClick={() => { if (window.confirm(`移除“${title(relation.sourceId)}”与“${title(relation.targetId)}”之间的这条关系？`)) void run(() => mutate(`/relations/${relation.id}`, 'DELETE'), '知识关系已移除。'); }} /></div>) : <Empty>联系让孤立的笔记成为相互连接的知识。</Empty>}</div>
  </>;
}

function blankRoadmap(data: UniverseData): Roadmap { return { id: '', title: '', description: '', domainId: data.domains[0]?.id || '', visibility: 'private', steps: [] }; }
function RoadmapManager({ data, run, busy }: PanelProps) {
  const [draft, setDraft] = useState<Roadmap>(() => blankRoadmap(data));
  const [open, setOpen] = useState(false);
  const guard = useDraftProtection('roadmap', draft, next => { setDraft(next); setOpen(true); }, open, busy);
  const close = () => { if (guard.confirm()) { guard.saved(); setOpen(false); } };
  const [draggedStep, setDraggedStep] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [orderNotice, setOrderNotice] = useState('');
  const reorder = (sourceId: string, targetId: string) => {
    const steps = [...draft.steps]; const from = steps.findIndex(step => step.id === sourceId); const to = steps.findIndex(step => step.id === targetId);
    if (from >= 0 && to >= 0 && from !== to) { const [step] = steps.splice(from, 1); steps.splice(to, 0, step); setDraft({ ...draft, steps }); setOrderNotice(`已将“${step.title || '未命名步骤'}”移动到第 ${to + 1} 步。保存路线后生效。`); }
    setDraggedStep(null); setDropTarget(null);
  };
  const move = (index: number, offset: number) => { const steps = [...draft.steps]; const destination = index + offset; if (destination < 0 || destination >= steps.length) return; [steps[index], steps[destination]] = [steps[destination], steps[index]]; setDraft({ ...draft, steps }); };
  const save = async (event: FormEvent) => { event.preventDefault(); const editing = Boolean(draft.id); if (await run(() => mutate(editing ? `/roadmaps/${draft.id}` : '/roadmaps', editing ? 'PUT' : 'POST', withOptionalId(draft)), editing ? '学习路线已更新。' : '学习路线已创建。')) { guard.saved(); setOpen(false); } };
  return <><PanelTitle eyebrow="LEARNING PATHS" title="学习路线"><button className="button button-primary" onClick={() => { if (!guard.confirm()) return; const fresh = blankRoadmap(data); guard.reset(fresh); setDraft(fresh); setOpen(true); }}><Plus size={16} />新增路线</button></PanelTitle><p className="studio-intro">将知识串成路径，用每一个完成的步骤记录进展。</p>
    {guard.banner}{open && <form className="studio-card studio-editor" onSubmit={save}><div className="studio-card-heading"><h3>{draft.id ? '编辑学习路线' : '新增学习路线'}</h3><button type="button" className="studio-icon-button" aria-label="关闭路线编辑器" onClick={close}><X size={18} /></button></div><fieldset disabled={busy}><div className="studio-form-grid"><Field label="路线名称" wide><input value={draft.title} required onChange={e => setDraft({ ...draft, title: e.target.value })} placeholder="例如：从线性代数到微分几何" /></Field><Field label="所属领域"><select required value={draft.domainId} onChange={e => setDraft({ ...draft, domainId: e.target.value })}><option value="">选择领域</option>{data.domains.map(domain => <option key={domain.id} value={domain.id}>{domain.name}</option>)}</select></Field><Field label="可见性"><select value={draft.visibility} onChange={e => setDraft({ ...draft, visibility: e.target.value as Roadmap['visibility'] })}><option value="private">私有</option><option value="public">公开</option></select></Field><Field label="路线说明" wide><textarea rows={2} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} /></Field></div>
    <div className="studio-card-heading studio-spaced"><h3>路线步骤</h3><button className="button button-ghost" type="button" onClick={() => setDraft({ ...draft, steps: [...draft.steps, { id: idForStep(), title: '', entryId: null, completed: false }] })}><Plus size={15} />添加步骤</button></div>
    <p className="studio-help">拖动步骤左侧的手柄调整顺序，也可以使用上移、下移按钮。完成后保存路线。</p><p className="studio-sr-only" role="status">{orderNotice}</p><div className="studio-steps">{draft.steps.map((step, index) => <div className={`studio-step ${draggedStep === step.id ? 'is-dragging' : ''} ${dropTarget === step.id ? 'is-drop-target' : ''}`} key={step.id} data-step-id={step.id} onDragOver={e => { if (draggedStep) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDropTarget(step.id); } }} onDrop={e => { e.preventDefault(); if (draggedStep) reorder(draggedStep, step.id); }}><button type="button" className="studio-icon-button studio-drag-handle" draggable={!busy} aria-label={`拖动步骤 ${index + 1} 调整顺序`} title="拖动调整顺序" onDragStart={e => { setDraggedStep(step.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', step.id); }} onDragEnd={() => { setDraggedStep(null); setDropTarget(null); }}><GripVertical size={16} /></button><span className="studio-step-number">{String(index + 1).padStart(2, '0')}</span><div className="studio-step-fields"><input required aria-label={`步骤 ${index + 1} 名称`} placeholder="步骤名称" value={step.title} onChange={e => setDraft({ ...draft, steps: draft.steps.map((item, i) => i === index ? { ...item, title: e.target.value } : item) })} /><select aria-label={`步骤 ${index + 1} 关联节点`} value={step.entryId || ''} onChange={e => setDraft({ ...draft, steps: draft.steps.map((item, i) => i === index ? { ...item, entryId: e.target.value || null } : item) })}><option value="">关联节点（可选）</option>{data.entries.map(entry => <option value={entry.id} key={entry.id}>{entry.title}</option>)}</select></div><label className="studio-checkbox"><input type="checkbox" checked={step.completed} onChange={e => setDraft({ ...draft, steps: draft.steps.map((item, i) => i === index ? { ...item, completed: e.target.checked } : item) })} />完成</label><div className="studio-step-controls"><button className="studio-icon-button" type="button" aria-label={`上移步骤 ${index + 1}`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={15} /></button><button className="studio-icon-button" type="button" aria-label={`下移步骤 ${index + 1}`} disabled={index === draft.steps.length - 1} onClick={() => move(index, 1)}><ArrowDown size={15} /></button><DeleteButton busy={busy} title={`移除步骤 ${index + 1}`} onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, i) => i !== index) })} /></div></div>)}</div>
    {!draft.steps.length && <Empty>添加步骤，并将其关联到已有知识节点。</Empty>}<div className="studio-actions"><Submit busy={busy} editing={Boolean(draft.id)} /><button className="button button-ghost" type="button" onClick={close}>取消</button></div></fieldset></form>}
    <div className="studio-roadmap-grid">{data.roadmaps.map(roadmap => { const completed = roadmap.steps.filter(step => step.completed).length; const percent = roadmap.steps.length ? Math.round(completed / roadmap.steps.length * 100) : 0; return <section className="studio-card" key={roadmap.id}><div className="studio-card-heading"><span className="studio-pill">{data.domains.find(domain => domain.id === roadmap.domainId)?.name || '学习路线'}</span><span className="studio-muted">{roadmap.visibility === 'public' ? '公开' : '私有'}</span></div><h3>{roadmap.title}</h3><p className="studio-help">{roadmap.description}</p><div className="studio-progress"><span style={{ width: `${percent}%` }} /></div><div className="studio-progress-caption"><span>{completed} / {roadmap.steps.length} 步骤已完成</span><strong>{percent}%</strong></div><div className="studio-actions"><button className="button button-ghost" onClick={() => { if (!guard.confirm()) return; guard.reset(roadmap); setDraft({ ...roadmap, steps: roadmap.steps.map(step => ({ ...step })) }); setOpen(true); }}>编辑路线</button><DeleteButton busy={busy} title={`删除路线 ${roadmap.title}`} onClick={() => { if (window.confirm(`删除学习路线“${roadmap.title}”？知识节点不会被删除。`)) void run(() => mutate(`/roadmaps/${roadmap.id}`, 'DELETE'), '学习路线已删除。'); }} /></div></section>; })}</div>{!data.roadmaps.length && <Empty>还没有学习路线，为下一个探索主题规划一条路径。</Empty>}
  </>;
}

function SettingsPanel({ data, run, busy }: PanelProps) {
  const [settings, setSettings] = useState<Settings>({ ...data.settings });
  const [type, setType] = useState<ContentTypeDef>({ id: '', label: '', description: '', fields: [] });
  const [editingType, setEditingType] = useState('');
  const [relationType, setRelationType] = useState<RelationTypeDef>({ id: '', label: '' });
  const [editingRelation, setEditingRelation] = useState('');
  const settingsGuard = useDraftProtection('settings', settings, setSettings, true, busy);
  const typeGuard = useDraftProtection('content-type', { type, editingType }, saved => { setType(saved.type); setEditingType(saved.editingType); }, true, busy);
  const relationGuard = useDraftProtection('relation-type', { relationType, editingRelation }, saved => { setRelationType(saved.relationType); setEditingRelation(saved.editingRelation); }, true, busy);
  const resetType = () => { typeGuard.saved({ type: { id: '', label: '', description: '', fields: [] }, editingType: '' }); setType({ id: '', label: '', description: '', fields: [] }); setEditingType(''); };
  const saveSettings = async (event: FormEvent) => { event.preventDefault(); if (await run(() => mutate('/settings', 'PUT', settings), '站点设置已更新。')) settingsGuard.saved(); };
  const saveType = async (event: FormEvent) => { event.preventDefault(); if (await run(() => mutate(editingType ? `/content-types/${editingType}` : '/content-types', editingType ? 'PUT' : 'POST', type), '内容类型已保存，可在节点编辑器中使用。')) resetType(); };
  const saveRelationType = async (event: FormEvent) => { event.preventDefault(); if (await run(() => mutate(editingRelation ? `/relation-types/${editingRelation}` : '/relation-types', editingRelation ? 'PUT' : 'POST', relationType), '关系类型已保存。')) { const fresh = { id: '', label: '' }; relationGuard.saved({ relationType: fresh, editingRelation: '' }); setRelationType(fresh); setEditingRelation(''); } };
  return <><PanelTitle eyebrow="MAKE IT YOURS" title="设置与类型" /><p className="studio-intro">调整公开介绍，定义适合自己知识体系的内容和关系类型。</p>
    {settingsGuard.banner}<form className="studio-card" onSubmit={saveSettings}><h3>网站与个人介绍</h3><fieldset disabled={busy}><div className="studio-form-grid"><Field label="网站名称"><input required value={settings.title} onChange={e => setSettings({ ...settings, title: e.target.value })} /></Field><Field label="作者名称"><input value={settings.author} onChange={e => setSettings({ ...settings, author: e.target.value })} /></Field><Field label="网站副标题" wide><input value={settings.subtitle} onChange={e => setSettings({ ...settings, subtitle: e.target.value })} /></Field><Field label="个人简介" wide><textarea rows={3} value={settings.bio} onChange={e => setSettings({ ...settings, bio: e.target.value })} /></Field><Field label="最近在探索" wide><textarea rows={2} value={settings.now} onChange={e => setSettings({ ...settings, now: e.target.value })} /></Field></div><div className="studio-actions"><Submit busy={busy} editing /></div></fieldset></form>
    <section className="studio-card"><h3>内容类型</h3><p className="studio-help">新增的类型会自动进入节点编辑器与搜索筛选，无需修改代码。</p><div className="studio-type-list">{data.contentTypes.map(item => <div key={item.id}><span><strong>{item.label}</strong><small>{item.id} · {item.fields.length} 个扩展字段</small></span><button type="button" className="studio-text-button" onClick={() => { if (!typeGuard.confirm()) return; typeGuard.reset({ type: item, editingType: item.id }); setType({ ...item, fields: item.fields.map(field => ({ ...field })) }); setEditingType(item.id); }}>编辑</button><DeleteButton busy={busy} title={`删除内容类型 ${item.label}`} onClick={() => { if (window.confirm(`删除内容类型“${item.label}”？已有节点使用的类型不能删除。`)) void run(() => mutate(`/content-types/${item.id}`, 'DELETE'), '内容类型已删除。'); }} /></div>)}</div>
      {typeGuard.banner}<form onSubmit={saveType} className="studio-type-form"><h4>{editingType ? `编辑：${type.label}` : '新增内容类型'}</h4><fieldset disabled={busy}><div className="studio-form-grid"><Field label="类型标识（英文、数字、短横线）"><input required pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*" value={type.id} readOnly={Boolean(editingType)} onChange={e => setType({ ...type, id: e.target.value })} placeholder="conjecture" /></Field><Field label="显示名称"><input required value={type.label} onChange={e => setType({ ...type, label: e.target.value })} placeholder="猜想" /></Field><Field label="类型说明" wide><input value={type.description} onChange={e => setType({ ...type, description: e.target.value })} /></Field></div>
      {type.fields.map((field, index) => <div className="studio-custom-field" key={index}><Field label={`字段 ${index + 1} 标识`}><input required pattern="[a-z][a-z0-9_]*" value={field.key} placeholder="statement" onChange={e => setType({ ...type, fields: type.fields.map((item, i) => i === index ? { ...item, key: e.target.value } : item) })} /></Field><Field label="字段名称"><input required value={field.label} placeholder="命题陈述" onChange={e => setType({ ...type, fields: type.fields.map((item, i) => i === index ? { ...item, label: e.target.value } : item) })} /></Field><Field label="字段类型"><select value={field.type} onChange={e => setType({ ...type, fields: type.fields.map((item, i) => i === index ? { ...item, type: e.target.value as ContentTypeDef['fields'][number]['type'] } : item) })}><option value="text">文本</option><option value="number">数字</option><option value="url">链接</option><option value="date">日期</option><option value="select">单选</option><option value="multiselect">多选</option><option value="node">关联节点</option><option value="markdown">Markdown</option></select></Field>{['select', 'multiselect'].includes(field.type) && <Field label="选项（每行一个）"><textarea aria-label="选项（每行一个）" rows={3} value={(field.options || []).join('\n')} onChange={e => setType({ ...type, fields: type.fields.map((item, i) => i === index ? { ...item, options: e.target.value.split('\n') } : item) })} /></Field>}<DeleteButton busy={busy} title={`移除字段 ${index + 1}`} onClick={() => setType({ ...type, fields: type.fields.filter((_, i) => i !== index) })} /></div>)}
      <div className="studio-actions"><button className="button button-ghost" type="button" onClick={() => setType({ ...type, fields: [...type.fields, { key: '', label: '', type: 'text' }] })}><Plus size={14} />添加扩展字段</button><Submit busy={busy} editing={Boolean(editingType)} />{editingType && <button className="button button-ghost" type="button" onClick={() => { if (typeGuard.confirm()) resetType(); }}>取消</button>}</div></fieldset></form>
    </section>
    <section className="studio-card"><h3>关系类型</h3><div className="studio-type-list">{data.relationTypes.map(item => <div key={item.id}><span><strong>{item.label}</strong><small>{item.id}</small></span><button className="studio-text-button" type="button" onClick={() => { if (!relationGuard.confirm()) return; relationGuard.reset({ relationType: item, editingRelation: item.id }); setRelationType({ ...item }); setEditingRelation(item.id); }}>编辑</button><DeleteButton busy={busy} title={`删除关系类型 ${item.label}`} onClick={() => { if (window.confirm(`删除关系类型“${item.label}”？使用中的类型不能删除。`)) void run(() => mutate(`/relation-types/${item.id}`, 'DELETE'), '关系类型已删除。'); }} /></div>)}</div>{relationGuard.banner}<form className="studio-type-form" onSubmit={saveRelationType}><h4>{editingRelation ? '编辑关系类型' : '新增关系类型'}</h4><fieldset disabled={busy}><div className="studio-form-grid"><Field label="关系标识"><input required pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*" readOnly={Boolean(editingRelation)} value={relationType.id} onChange={e => setRelationType({ ...relationType, id: e.target.value })} placeholder="motivates" /></Field><Field label="显示名称"><input required value={relationType.label} onChange={e => setRelationType({ ...relationType, label: e.target.value })} placeholder="启发" /></Field></div><div className="studio-actions"><Submit busy={busy} editing={Boolean(editingRelation)} />{editingRelation && <button type="button" className="button button-ghost" onClick={() => { if (!relationGuard.confirm()) return; const fresh = { id: '', label: '' }; relationGuard.reset({ relationType: fresh, editingRelation: '' }); setRelationType(fresh); setEditingRelation(''); }}>取消</button>}</div></fieldset></form></section>
  </>;
}
