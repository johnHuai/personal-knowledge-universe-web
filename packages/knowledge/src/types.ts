export type ContentType = string;
export type Maturity = 'seed' | 'growing' | 'evergreen';
export type DomainTemplate = string;
export { domainTemplates, getDomainTemplate } from './templates';
export interface Domain {
  id: string; slug: string; name: string; englishName: string; description: string;
  color: string; icon: string; parentId: string | null; sortOrder: number;
  visibility: 'public' | 'private'; template: DomainTemplate;
}
export interface Entry {
  id: string; slug: string; title: string; summary: string; body: string;
  type: ContentType; domainId: string; tags: string[]; maturity: Maturity;
  status: 'draft' | 'published'; visibility: 'public' | 'private' | 'unlisted';
  featured: boolean; createdAt: string; updatedAt: string; url: string;
  metadata?: Record<string, string | number>; level?: string;
  summaryOnly?: boolean; wikiTargets?: string[];
}
export interface Relation { id: string; sourceId: string; targetId: string; type: string; }
export interface RoadmapStep { id: string; title: string; entryId: string | null; completed: boolean; }
export interface Roadmap { id: string; title: string; description: string; domainId: string; visibility: 'public' | 'private'; steps: RoadmapStep[]; }
export interface Settings { title: string; subtitle: string; author: string; bio: string; now: string; }
export interface ContentTypeDef { id: string; label: string; description: string; fields: { key: string; label: string; type: 'text' | 'number' | 'url' | 'date' | 'select' | 'multiselect' | 'node' | 'markdown'; options?: string[] }[]; }
export interface RelationTypeDef { id: string; label: string; }
export interface ReadingCollection { id: string; title: string; description: string; entryIds: string[]; visibility: 'public' | 'private'; }
export interface DomainCuration { intro: string; startEntryIds: string[]; featuredEntryIds: string[]; roadmapIds: string[]; }
export interface Presentation { collections: ReadingCollection[]; domains: Record<string, DomainCuration>; }
export interface WorkspaceRecord { id: string; value: unknown; version: number; updatedAt: string; }
export interface SiteConfig {
  home: { eyebrow: string; title: string; description: string; domainIds: string[]; modules: string[]; domainLimit: number; featuredLimit: number; latestLimit: number };
  templates: import('./templates').DomainTemplateDef[];
  mathMacros: Record<string, string>;
  symbols: { id: string; symbol: string; meaning: string; convention: string; domainId?: string }[];
}
export interface PublicAliases { entries: Record<string,string>; domains: Record<string,string> }
export interface InboxItem { id:string; title:string; text:string; url:string; archived:boolean; createdAt:string; updatedAt:string; entryId?:string }
export interface PracticeAttempt { id:string; entryId:string; prompt:string; answer:string; result:'unsure'|'correct'|'incorrect'; createdAt:string }
export interface BibliographyRecord { key:string; title:string; authors:string; year:string; doi:string; url:string; journal:string; type:string }
export interface UniverseData { domains: Domain[]; entries: Entry[]; relations: Relation[]; roadmaps: Roadmap[]; settings: Settings; contentTypes: ContentTypeDef[]; relationTypes: RelationTypeDef[]; presentation?: Presentation; workspace?: WorkspaceRecord[]; site?:SiteConfig; aliases?:PublicAliases; }
export interface Session { authenticated: boolean; needsSetup: boolean; mode?: 'local' | 'supabase'; canSignup?: boolean; }
