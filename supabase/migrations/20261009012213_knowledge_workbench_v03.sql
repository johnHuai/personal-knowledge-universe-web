begin;

create table public.knowledge_workspace (
  id text primary key check(length(id) between 1 and 240),
  value jsonb not null,
  version integer not null default 1 check(version > 0),
  updated_at timestamptz not null default now()
);
alter table public.knowledge_workspace enable row level security;
revoke all on public.knowledge_workspace from public,anon,authenticated;
grant select,insert,update,delete on public.knowledge_workspace to authenticated;
create policy owner_workspace on public.knowledge_workspace for all to authenticated
using ((select app_private.is_owner())) with check ((select app_private.is_owner()));

create function app_private.public_metadata(value jsonb) returns jsonb
language sql immutable security invoker set search_path='' as $$
select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from jsonb_each(coalesce($1,'{}'::jsonb))
where key !~* '^(import|internal|sync|draft|version|_|publication|deleted|working)';
$$;
revoke all on function app_private.public_metadata(jsonb) from public;
grant execute on function app_private.public_metadata(jsonb) to anon,authenticated;

-- Only these narrowly filtered readers may project private workspace curation.
create function app_private.public_presentation() returns jsonb
language sql stable security definer set search_path='' as $$
with source as (select value from public.knowledge_workspace where id='curation')
select jsonb_build_object(
  'collections',coalesce((select jsonb_agg(item || jsonb_build_object('entryIds',coalesce((select jsonb_agg(ref) from jsonb_array_elements_text(item->'entryIds') ref where app_private.node_is_public(ref)),'[]'::jsonb))) from source,jsonb_array_elements(value->'collections') item where item->>'visibility'='public'),'[]'::jsonb),
  'domains',coalesce((select jsonb_object_agg(d.key,jsonb_build_object('intro',coalesce(d.value->>'intro',''),'startEntryIds',coalesce((select jsonb_agg(ref) from jsonb_array_elements_text(d.value->'startEntryIds') ref where app_private.node_is_public(ref)),'[]'::jsonb),'featuredEntryIds',coalesce((select jsonb_agg(ref) from jsonb_array_elements_text(d.value->'featuredEntryIds') ref where app_private.node_is_public(ref)),'[]'::jsonb),'roadmapIds',coalesce((select jsonb_agg(ref) from jsonb_array_elements_text(d.value->'roadmapIds') ref where exists(select 1 from public.roadmaps r where r.id=ref and r.visibility='public' and app_private.domain_is_public(r.domain_id))),'[]'::jsonb))) from source,jsonb_each(value->'domains') d where app_private.domain_is_public(d.key)),'{}'::jsonb)
);
$$;
revoke all on function app_private.public_presentation() from public;
grant execute on function app_private.public_presentation() to anon,authenticated;

create function app_private.public_node(n public.nodes, summary_only boolean default false) returns jsonb
language sql stable security definer set search_path='' as $$
select jsonb_build_object('id',n.id,'slug',n.slug,'title',n.title,'summary',n.summary,'body',case when summary_only then '' else n.body end,'summaryOnly',summary_only,'type',n.type,'domainId',n.domain_id,'maturity',n.maturity,'status',n.status,'visibility',n.visibility,'featured',n.featured,'url',n.url,'metadata',app_private.public_metadata(n.metadata),'level',n.level,'createdAt',n.created_at,'updatedAt',n.updated_at,'tags',coalesce((select jsonb_agg(t.name order by t.name) from public.node_tags nt join public.tags t on t.id=nt.tag_id where nt.node_id=n.id),'[]'::jsonb),'wikiTargets',coalesce((select jsonb_agg(distinct target.slug) from regexp_matches(regexp_replace(regexp_replace(n.body,'```[\s\S]*?```|~~~[\s\S]*?~~~','','g'),'`[^`]*`|\$\$[\s\S]*?\$\$','','g'),'\[\[([^\]|#]+)','g') matched join public.nodes target on (lower(target.slug)=lower(trim(matched[1])) or lower(target.title)=lower(trim(matched[1]))) where app_private.node_is_public(target.id)),'[]'::jsonb));
$$;
revoke all on function app_private.public_node(public.nodes,boolean) from public,anon,authenticated;

create function app_private.public_state(summary_only boolean) returns jsonb
language sql stable security definer set search_path='' as $$
select jsonb_build_object(
 'domains',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'slug',d.slug,'name',d.name,'englishName',d.english_name,'description',d.description,'color',d.color,'icon',d.icon,'parentId',d.parent_id,'sortOrder',d.sort_order,'visibility',d.visibility,'template',d.template) order by d.sort_order,d.name) from public.domains d where app_private.domain_is_public(d.id)),'[]'::jsonb),
 'entries',coalesce((select jsonb_agg(app_private.public_node(n,summary_only) order by n.updated_at desc) from public.nodes n where app_private.node_is_public(n.id)),'[]'::jsonb),
 'relations',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'sourceId',r.source_id,'targetId',r.target_id,'type',r.type)) from public.relations r where app_private.node_is_public(r.source_id) and app_private.node_is_public(r.target_id)),'[]'::jsonb),
 'roadmaps',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'title',r.title,'description',r.description,'domainId',r.domain_id,'visibility',r.visibility,'steps',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'title',s.title,'entryId',s.node_id,'completed',s.completed) order by s.sort_order) from public.roadmap_nodes s where s.roadmap_id=r.id and (s.node_id is null or app_private.node_is_public(s.node_id))),'[]'::jsonb))) from public.roadmaps r where r.visibility='public' and app_private.domain_is_public(r.domain_id)),'[]'::jsonb),
 'contentTypes',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'label',t.label,'description',t.description,'fields',t.fields) order by t.id) from public.content_types t),'[]'::jsonb),
 'relationTypes',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'label',t.label) order by t.id) from public.relation_types t),'[]'::jsonb),
 'settings',coalesce((select value from public.settings where key='site' and is_public),'{}'::jsonb),
 'presentation',app_private.public_presentation()
);
$$;
revoke all on function app_private.public_state(boolean) from public;
grant execute on function app_private.public_state(boolean) to anon,authenticated;
create function public.universe_catalog() returns jsonb language sql stable security invoker set search_path='' as $$ select app_private.public_state(true); $$;
revoke all on function public.universe_catalog() from public;
grant execute on function public.universe_catalog() to anon,authenticated;

-- Keep the owner snapshot and existing production readers backwards compatible.
alter function public.universe_state() rename to universe_state_core;
revoke all on function public.universe_state_core() from public,anon;
create function public.universe_state() returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
 if app_private.is_owner() then
  result:=public.universe_state_core();
  return jsonb_set(result,'{state,workspace}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'value',value,'version',version,'updatedAt',updated_at) order by id) from public.knowledge_workspace),'[]'::jsonb));
 end if;
 return jsonb_build_object('revision',0,'state',app_private.public_state(false));
end; $$;
revoke all on function public.universe_state() from public;
grant execute on function public.universe_state() to anon,authenticated;

alter function public.mutate_universe(jsonb,bigint) rename to mutate_universe_core;
create function public.mutate_universe(changes jsonb,expected_revision bigint) returns bigint
language plpgsql security invoker set search_path='' as $$
declare next_revision bigint; item jsonb; row_value jsonb; regular jsonb;
begin
 if not app_private.is_owner() then raise exception using errcode='42501',message='Owner authentication required'; end if;
 if jsonb_typeof(changes)<>'array' or jsonb_array_length(changes)>2000 then raise exception using errcode='22023',message='Invalid changes'; end if;
 regular:=coalesce((select jsonb_agg(value) from jsonb_array_elements(changes) where value->>'collection'<>'workspace'),'[]'::jsonb);
 next_revision:=public.mutate_universe_core(regular,expected_revision);
 for item in select value from jsonb_array_elements(changes) where value->>'collection'='workspace' loop
  if item->>'id' is null or length(item->>'id') not between 1 and 240 then raise exception using errcode='22023',message='Invalid workspace key'; end if;
  row_value:=item->'value';
  if row_value is null or row_value='null'::jsonb then delete from public.knowledge_workspace where id=item->>'id';
  else
   if jsonb_typeof(row_value)<>'object' or not(row_value ? 'value') then raise exception using errcode='22023',message='Invalid workspace value'; end if;
   insert into public.knowledge_workspace(id,value,version,updated_at) values(item->>'id',row_value->'value',(row_value->>'version')::integer,(row_value->>'updatedAt')::timestamptz)
   on conflict(id) do update set value=excluded.value,version=excluded.version,updated_at=excluded.updated_at;
  end if;
 end loop;
 return next_revision;
end; $$;
revoke all on function public.mutate_universe(jsonb,bigint) from public,anon;
grant execute on function public.mutate_universe(jsonb,bigint) to authenticated;

create or replace function app_private.read_node_by_slug(requested_slug text)
returns jsonb language sql stable security definer set search_path='' as $$
select (to_jsonb(n)-'metadata') || jsonb_build_object('metadata',app_private.public_metadata(n.metadata),'tags',coalesce((select jsonb_agg(t.name order by t.name) from public.node_tags nt join public.tags t on t.id=nt.tag_id where nt.node_id=n.id),'[]'::jsonb))
from public.nodes n where n.slug=requested_slug and length(requested_slug) between 1 and 180 and n.status='published' and n.visibility in('public','unlisted') and app_private.domain_is_public(n.domain_id) limit 1;
$$;

create function app_private.search_public(filters jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
with args as (select greatest(1,least(100,coalesce((filters->>'limit')::integer,20))) lim,greatest(1,least(100000,coalesce((filters->>'page')::integer,1))) page),
matches as(select n.* from public.nodes n where app_private.node_is_public(n.id)
 and (coalesce(filters->>'domain','')='' or n.domain_id=filters->>'domain')
 and (coalesce(filters->>'type','')='' or n.type=filters->>'type')
 and (coalesce(filters->>'level','')='' or n.level=filters->>'level')
 and (coalesce(filters->>'tag','')='' or exists(select 1 from public.node_tags nt join public.tags t on t.id=nt.tag_id where nt.node_id=n.id and t.name=filters->>'tag'))
 and (coalesce(filters->>'q','')='' or position(lower(left(filters->>'q',200)) in lower(n.title || ' ' || n.summary || ' ' || n.body))>0)),
page_items as(select * from matches order by updated_at desc,id limit(select lim from args) offset(select (page-1)*lim from args))
select jsonb_build_object('items',coalesce((select jsonb_agg(app_private.public_node(p::public.nodes,true)) from page_items p),'[]'::jsonb),'total',(select count(*) from matches),'page',page,'limit',lim) from args;
$$;
revoke all on function app_private.search_public(jsonb) from public;
grant execute on function app_private.search_public(jsonb) to anon,authenticated;
create function public.search_universe(filters jsonb default '{}'::jsonb) returns jsonb language sql stable security invoker set search_path='' as $$ select app_private.search_public(filters); $$;
revoke all on function public.search_universe(jsonb) from public;
grant execute on function public.search_universe(jsonb) to anon,authenticated;

-- A scoped attachment URL grants only the image actually referenced by that note.
create function app_private.media_is_readable(media_id text) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare requested text; encoded text;
begin
 begin
  encoded:=current_setting('request.headers',true)::jsonb->>'x-universe-entry';
  if encoded is not null and length(encoded)<=800 then requested:=convert_from(decode(encoded,'base64'),'UTF8'); end if;
 exception when others then requested:=null;
 end;
 return exists(select 1 from public.nodes n where n.status='published' and app_private.domain_is_public(n.domain_id)
 and (n.visibility='public' or (n.visibility='unlisted' and n.slug=requested and length(requested)<=120))
 and position('/api/media/' || media_id in n.body)>0);
end; $$;
revoke all on function app_private.media_is_readable(text) from public;
grant execute on function app_private.media_is_readable(text) to anon,authenticated;
drop policy public_media on public.media;
create policy public_media on public.media for select to anon,authenticated using(visibility='public' and app_private.media_is_readable(id));

-- Direct anonymous table reads must not bypass the sanitized API and reveal
-- import paths or raw tracking data. Website public requests use scoped RPCs.
revoke select on public.nodes from anon;
drop policy public_nodes on public.nodes;
create policy public_nodes on public.nodes for select to anon using(status='published' and visibility='public' and app_private.domain_is_public(domain_id));

commit;
