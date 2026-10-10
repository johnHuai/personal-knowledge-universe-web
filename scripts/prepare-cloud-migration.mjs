import { createStore } from '../server/store.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const store = createStore(process.env.UNIVERSE_DB || 'data/universe.sqlite');
const snapshot = store.getState(true);
store.close();
mkdirSync('data/backups', { recursive: true });
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const payload = quote(JSON.stringify(snapshot));
const sql = `
begin;
do $$ begin if exists(select 1 from public.domains) or exists(select 1 from public.nodes) then
raise exception 'Cloud contains knowledge already; refusing to overwrite'; end if; end $$;
create temporary table bootstrap_payload(data jsonb) on commit drop;
insert into bootstrap_payload values(${payload}::jsonb);
insert into public.content_types(id,label,description,fields)
select x->>'id',x->>'label',x->>'description',x->'fields' from bootstrap_payload,jsonb_array_elements(data->'contentTypes') x;
insert into public.relation_types(id,label)
select x->>'id',x->>'label' from bootstrap_payload,jsonb_array_elements(data->'relationTypes') x;
insert into public.domains(id,slug,name,english_name,description,color,icon,parent_id,sort_order,visibility,status,template)
select x->>'id',x->>'slug',x->>'name',x->>'englishName',x->>'description',x->>'color',x->>'icon',x->>'parentId',(x->>'sortOrder')::integer,x->>'visibility','published',x->>'template' from bootstrap_payload,jsonb_array_elements(data->'domains') x;
insert into public.nodes(id,slug,title,summary,body,type,domain_id,maturity,status,visibility,featured,url,metadata,level,created_at,updated_at)
select x->>'id',x->>'slug',x->>'title',x->>'summary',x->>'body',x->>'type',x->>'domainId',x->>'maturity',x->>'status',x->>'visibility',(x->>'featured')::boolean,x->>'url',x->'metadata',x->>'level',(x->>'createdAt')::timestamptz,(x->>'updatedAt')::timestamptz from bootstrap_payload,jsonb_array_elements(data->'entries') x;
insert into public.tags(name)
select distinct tag from bootstrap_payload,jsonb_array_elements(data->'entries') x,jsonb_array_elements_text(x->'tags') tag;
insert into public.node_tags(node_id,tag_id)
select x->>'id',t.id from bootstrap_payload,jsonb_array_elements(data->'entries') x,jsonb_array_elements_text(x->'tags') tag join public.tags t on t.name=tag;
insert into public.relations(id,source_id,target_id,type)
select x->>'id',x->>'sourceId',x->>'targetId',x->>'type' from bootstrap_payload,jsonb_array_elements(data->'relations') x;
insert into public.roadmaps(id,title,description,domain_id,visibility)
select x->>'id',x->>'title',x->>'description',x->>'domainId',x->>'visibility' from bootstrap_payload,jsonb_array_elements(data->'roadmaps') x;
insert into public.roadmap_nodes(id,roadmap_id,node_id,title,sort_order,completed)
select s->>'id',x->>'id',s->>'entryId',s->>'title',ord-1,(s->>'completed')::boolean from bootstrap_payload,jsonb_array_elements(data->'roadmaps') x,jsonb_array_elements(x->'steps') with ordinality as step(s,ord);
insert into public.settings(key,value,is_public) select 'site',data->'settings',true from bootstrap_payload;
update public.universe_revision set revision=revision+1 where singleton;
commit;
select jsonb_build_object('domains',(select count(*) from public.domains),'entries',(select count(*) from public.nodes),'relations',(select count(*) from public.relations),'roadmaps',(select count(*) from public.roadmaps),'author',(select value->>'author' from public.settings where key='site')) as imported;
`;
writeFileSync('data/backups/cloud-bootstrap.sql', sql);
writeFileSync('data/backups/before-cloud.json', JSON.stringify({ schemaVersion: 1, ...snapshot }, null, 2));
console.log(JSON.stringify({ prepared: 'data/backups/cloud-bootstrap.sql', domains: snapshot.domains.length, entries: snapshot.entries.length, author: snapshot.settings.author }));
