# V04 shared API contract

All `/api/workbench/*` endpoints require owner authentication; writes have existing CSRF protections. Errors use `{error}`.

- `GET/PUT /api/workbench/site`: `SiteConfig` (below). PUT entire object; response saved object.
- `GET /api/workbench/diagnostics`: `{items:[{kind,entryId?,domainId?,message,target?}], totals:{entries,issues}}`.
- `GET /api/workbench/rename-impact/:collection/:id`: collection `entries|domains`, `{aliases:string[], references:[{id,title,slug}], currentSlug}`.
- `GET /api/workbench/search?q=&domain=&type=&page=`: `{items:[Entry & {snippet:string}],total,page,limit}` includes drafts/private and metadata aliases.
- `GET /api/workbench/preview/:id`: `{entry:Entry,state:UniverseData,version:number}` owner draft substituted into full state. Render through existing reading components in an owner-only preview panel; no public preview URL/token.
- `GET /api/workbench/inbox`: `{items:InboxItem[]}`. `POST` body `{text,url?,title?}`. `PUT /:id` body `{text?,title?,url?,archived?}`. `DELETE /:id`. `POST /:id/convert` `{domainId,type?}` creates private draft and marks inbox converted; returns `{entry}`.
- `GET /api/workbench/reviews?date=YYYY-MM-DD`: `{items:[{entry:Entry,learning:object}], date}` due on/before day, excluding missing/trashed entries.
- `GET /api/workbench/practice?entryId=`: `{items:PracticeAttempt[]}`. `POST` `{entryId,prompt,answer,result:'unsure'|'correct'|'incorrect',reviewAt?}` returns attempt; updates review date if supplied.
- `POST /api/workbench/library/import-preview` `{format:'bibtex'|'ris',text}` -> `{items:BibliographyRecord[],warnings:string[]}`. `POST /api/workbench/library/import` same + `domainId` -> `{entries:Entry[],warnings:string[]}`; imported as private draft paper nodes, bibliographic metadata flattened strings.
- Existing `POST /api/media` now also accepts `{name,base64}` PDF <=3MB; validated `%PDF-` header and EOF, PDFs use existing node-reference access rules. Existing media list and `/api/media/:id?entry=slug` URLs work for PDF.
- Public catalog/state adds optional `site:SiteConfig` and `aliases:{entries:Record<oldSlug,currentSlug>,domains:Record<oldSlug,currentSlug>}`; only currently public entries/domains are exposed, and aliases created on private edits are excluded. Unlisted old links resolve through explicit read endpoint but are never listed in public catalog. Public entry lookup accepts historical slug and returns canonical `entry.slug`.

```ts
interface SiteConfig {
 home: {eyebrow:string; title:string; description:string; domainIds:string[]; modules:string[]; domainLimit:number; featuredLimit:number; latestLimit:number};
 templates: {id:string;label:string;description:string;modules:{id:string;label:string;types?:string[]}[]}[];
 mathMacros: Record<string,string>;
 symbols: {id:string;symbol:string;meaning:string;convention:string;domainId?:string}[];
}
interface InboxItem {id:string;title:string;text:string;url:string;archived:boolean;createdAt:string;updatedAt:string;entryId?:string}
interface PracticeAttempt {id:string;entryId:string;prompt:string;answer:string;result:'unsure'|'correct'|'incorrect';createdAt:string}
interface BibliographyRecord {key:string;title:string;authors:string;year:string;doi:string;url:string;journal:string;type:string}
```

Content type field kinds extended to `date|select|multiselect|node|markdown` plus text/number/url. `options?:string[]` on field definitions. Keep metadata scalar-compatible: multiselect stored JSON array string; node stores target ID; date ISO YYYY-MM-DD; markdown text. All validated server-side.

Academic metadata conventions: `aliases` newline-delimited names; `symbols` explanatory Markdown; `assumptions`, `statement`, `counterexamples`, `applications` Markdown; `proofs` JSON string array `{id,title,body,prerequisites}`; `citationKey`, `authors`, `year`, `doi`, `journal`, `edition`, `pdfUrl` strings. Citations in body use `[@citationKey]`, renderer resolves only accessible bibliography nodes. Stable references can use `[[slug#heading]]` with aliases.

Home module IDs: hero, stats, domains, exploration, featured, latest, closing. Stable entry ID accepted by readPublicEntry API. `getDomainTemplate(id, state.site?.templates)` supports custom modules.
