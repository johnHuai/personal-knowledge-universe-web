-- Integrated into the versioned migration by root. No auth schema writes.
create table if not exists app_private.revoked_site_sessions (
 session_id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
 revoked_at timestamptz not null default now()
);
alter table app_private.revoked_site_sessions enable row level security;
revoke all on app_private.revoked_site_sessions from public,anon,authenticated;

create or replace function app_private.is_owner_identity()
returns boolean language sql stable security definer set search_path=''
as $$ select (
 exists(select 1 from app_private.app_owners o where o.user_id=auth.uid()) or
 exists(select 1 from app_private.owner_emails e join auth.users u on lower(u.email)=e.email where u.id=auth.uid() and u.email_confirmed_at is not null)
) and exists(select 1 from auth.sessions s where s.id::text=auth.jwt()->>'session_id' and s.user_id=auth.uid())
 and not exists(select 1 from app_private.revoked_site_sessions r where r.session_id::text=auth.jwt()->>'session_id' and r.user_id=auth.uid()); $$;
revoke all on function app_private.is_owner_identity() from public;
grant execute on function app_private.is_owner_identity() to anon,authenticated;
create or replace function public.is_site_owner_identity()
returns boolean language sql stable security invoker set search_path='' as $$ select app_private.is_owner_identity(); $$;
revoke all on function public.is_site_owner_identity() from public;
grant execute on function public.is_site_owner_identity() to authenticated;

create or replace function app_private.is_owner()
returns boolean language sql stable security definer set search_path=''
as $$ select app_private.is_owner_identity() and (
 not exists(select 1 from auth.mfa_factors f where f.user_id=auth.uid() and f.status='verified') or auth.jwt()->>'aal'='aal2'
); $$;

create or replace function app_private.site_sessions()
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not app_private.is_owner() then raise insufficient_privilege; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'created_at',s.created_at,'updated_at',s.updated_at,'user_agent',left(s.user_agent,300),'ip',s.ip::text,'current',s.id::text=auth.jwt()->>'session_id') order by s.updated_at desc) from auth.sessions s where s.user_id=auth.uid() and not exists(select 1 from app_private.revoked_site_sessions r where r.session_id=s.id)), '[]'::jsonb);
end; $$;
revoke all on function app_private.site_sessions() from public;
grant execute on function app_private.site_sessions() to authenticated;
create or replace function public.site_sessions() returns jsonb language sql stable security invoker set search_path='' as $$ select app_private.site_sessions(); $$;
revoke all on function public.site_sessions() from public;
grant execute on function public.site_sessions() to authenticated;

create or replace function app_private.revoke_site_session(requested_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 if not app_private.is_owner() then raise insufficient_privilege; end if;
 if requested_id is not null and not exists(select 1 from auth.sessions s where s.id=requested_id and s.user_id=auth.uid()) then raise exception 'Session not found' using errcode='22023'; end if;
 insert into app_private.revoked_site_sessions(session_id,user_id)
 select s.id,s.user_id from auth.sessions s where s.user_id=auth.uid() and (case when requested_id is null then s.id::text<>auth.jwt()->>'session_id' else s.id=requested_id end)
 on conflict(session_id) do nothing;
 get diagnostics n=row_count;
 return jsonb_build_object('revoked',n,'current',coalesce(requested_id::text=auth.jwt()->>'session_id',false));
end; $$;
revoke all on function app_private.revoke_site_session(uuid) from public;
grant execute on function app_private.revoke_site_session(uuid) to authenticated;
create or replace function public.revoke_site_session(requested_id uuid) returns jsonb language sql security invoker set search_path='' as $$ select app_private.revoke_site_session(requested_id); $$;
revoke all on function public.revoke_site_session(uuid) from public;
grant execute on function public.revoke_site_session(uuid) to authenticated;
-- Root integrates these statements in the v0.4 migration transaction.
-- No changes to owner identity, MFA, session rules, or mutation privileges.

create or replace function app_private.public_site() returns jsonb
language sql stable security definer set search_path='' as $$
with source as (select coalesce((select value from public.knowledge_workspace where id='site'),'{}'::jsonb) v)
select jsonb_build_object(
 'home',jsonb_build_object('eyebrow',coalesce(v#>>'{home,eyebrow}','PERSONAL KNOWLEDGE UNIVERSE'),'title',coalesce(v#>>'{home,title}',''),'description',coalesce(v#>>'{home,description}',''),'domainIds',coalesce((select jsonb_agg(id) from jsonb_array_elements_text(coalesce(v#>'{home,domainIds}','[]'::jsonb)) id where app_private.domain_is_public(id)),'[]'::jsonb),'modules',coalesce(v#>'{home,modules}','["hero","stats","domains","exploration","featured","latest","closing"]'::jsonb),'domainLimit',coalesce(v#>'{home,domainLimit}','3'::jsonb),'featuredLimit',coalesce(v#>'{home,featuredLimit}','4'::jsonb),'latestLimit',coalesce(v#>'{home,latestLimit}','3'::jsonb)),
 'templates',coalesce((select jsonb_agg(jsonb_build_object('id',t->>'id','label',t->>'label','description',t->>'description','modules',t->'modules')) from jsonb_array_elements(coalesce(v->'templates','[]'::jsonb)) t),'[]'::jsonb),
 'mathMacros',coalesce(v->'mathMacros','{}'::jsonb),
 'symbols',coalesce((select jsonb_agg(jsonb_build_object('id',s->>'id','symbol',s->>'symbol','meaning',s->>'meaning','convention',s->>'convention') || case when s ? 'domainId' then jsonb_build_object('domainId',s->>'domainId') else '{}'::jsonb end) from jsonb_array_elements(coalesce(v->'symbols','[]'::jsonb)) s where coalesce(s->>'domainId','')='' or app_private.domain_is_public(s->>'domainId')),'[]'::jsonb)
) from source;
$$;
revoke all on function app_private.public_site() from public;
grant execute on function app_private.public_site() to anon,authenticated;

create or replace function app_private.public_aliases() returns jsonb
language sql stable security definer set search_path='' as $$
select jsonb_build_object(
 'entries',coalesce((select jsonb_object_agg(keys.alias,n.slug) from public.knowledge_workspace w join public.nodes n on w.id='aliases:entries:'||n.id cross join lateral jsonb_array_elements(w.value) a cross join lateral (values(a->>'slug'),(a->>'name')) keys(alias) where a->>'public'='true' and keys.alias is not null and app_private.node_is_public(n.id)),'{}'::jsonb),
 'domains',coalesce((select jsonb_object_agg(keys.alias,d.slug) from public.knowledge_workspace w join public.domains d on w.id='aliases:domains:'||d.id cross join lateral jsonb_array_elements(w.value) a cross join lateral (values(a->>'slug'),(a->>'name')) keys(alias) where a->>'public'='true' and keys.alias is not null and app_private.domain_is_public(d.id)),'{}'::jsonb)
);
$$;
revoke all on function app_private.public_aliases() from public;
grant execute on function app_private.public_aliases() to anon,authenticated;

alter function app_private.public_state(boolean) rename to public_state_v03;
revoke all on function app_private.public_state_v03(boolean) from public,anon,authenticated;
create function app_private.public_state(summary_only boolean) returns jsonb
language sql stable security definer set search_path='' as $$
select app_private.public_state_v03(summary_only) || jsonb_build_object('site',app_private.public_site(),'aliases',app_private.public_aliases());
$$;
revoke all on function app_private.public_state(boolean) from public;
grant execute on function app_private.public_state(boolean) to anon,authenticated;

create or replace function app_private.read_node_by_slug(requested_slug text)
returns jsonb language sql stable security definer set search_path='' as $$
select (to_jsonb(n)-'metadata') || jsonb_build_object('metadata',app_private.public_metadata(n.metadata),'tags',coalesce((select jsonb_agg(t.name order by t.name) from public.node_tags nt join public.tags t on t.id=nt.tag_id where nt.node_id=n.id),'[]'::jsonb))
from public.nodes n where length(requested_slug) between 1 and 250 and n.status='published' and n.visibility in('public','unlisted') and app_private.domain_is_public(n.domain_id)
and (n.slug=requested_slug or n.id=requested_slug or exists(select 1 from public.knowledge_workspace w cross join lateral jsonb_array_elements(w.value) a where w.id='aliases:entries:'||n.id and (a->>'public'='true' or a->>'accessible'='true') and (a->>'slug'=requested_slug or a->>'name'=requested_slug)))
order by case when n.slug=requested_slug then 0 when n.id=requested_slug then 1 else 2 end,n.id limit 1;
$$;

create or replace function app_private.search_public(filters jsonb) returns jsonb
language sql stable security definer set search_path='' as $$
with args as(select greatest(1,least(100,coalesce((filters->>'limit')::integer,20))) lim,greatest(1,least(100000,coalesce((filters->>'page')::integer,1))) page,lower(left(coalesce(filters->>'q',''),200)) needle),
matches as(select n.* from public.nodes n,args a where app_private.node_is_public(n.id)
 and (coalesce(filters->>'domain','')='' or n.domain_id=filters->>'domain') and (coalesce(filters->>'type','')='' or n.type=filters->>'type') and (coalesce(filters->>'level','')='' or n.level=filters->>'level')
 and (coalesce(filters->>'tag','')='' or exists(select 1 from public.node_tags nt join public.tags t on t.id=nt.tag_id where nt.node_id=n.id and t.name=filters->>'tag'))
 and (a.needle='' or position(a.needle in lower(n.title||' '||n.summary||' '||n.body||' '||coalesce(n.metadata->>'aliases','')))>0 or exists(select 1 from public.knowledge_workspace w cross join lateral jsonb_array_elements(w.value) old where w.id='aliases:entries:'||n.id and old->>'public'='true' and position(a.needle in lower(coalesce(old->>'name','')||' '||coalesce(old->>'slug','')))>0))),
page_items as(select * from matches order by updated_at desc,id limit(select lim from args) offset(select (page-1)*lim from args))
select jsonb_build_object('items',coalesce((select jsonb_agg(app_private.public_node(p::public.nodes,true)||jsonb_build_object('snippet',substring(p.title||E'\n'||p.summary||E'\n'||p.body from greatest(1,position(needle in lower(p.title||E'\n'||p.summary||E'\n'||p.body))-70) for 280))) from page_items p),'[]'::jsonb),'total',(select count(*) from matches),'page',page,'limit',lim) from args;
$$;

create or replace function app_private.media_is_readable(media_id text) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare requested text; encoded text;
begin
 begin
  encoded:=current_setting('request.headers',true)::jsonb->>'x-universe-entry';
  if encoded is not null and length(encoded)<=800 then requested:=convert_from(decode(encoded,'base64'),'UTF8'); end if;
 exception when others then requested:=null;
 end;
 return exists(select 1 from public.nodes n where n.status='published' and app_private.domain_is_public(n.domain_id)
 and (n.visibility='public' or (n.visibility='unlisted' and (n.slug=requested or n.id=requested) and length(requested)<=120))
 and (position('/api/media/'||media_id in n.body)>0 or position('/api/media/'||media_id in coalesce(n.metadata->>'pdfUrl',''))>0));
end; $$;
update storage.buckets set allowed_mime_types=array['image/png','image/jpeg','image/webp','application/pdf'] where id='knowledge-media';

-- Catalog summaries retain only links/citations to other publicly visible nodes.
-- This lets the reader render bibliography backlinks without fetching every body.
alter function app_private.public_node(public.nodes,boolean) rename to public_node_v03;
revoke all on function app_private.public_node_v03(public.nodes,boolean) from public,anon,authenticated;
create function app_private.public_node(n public.nodes,summary_only boolean default false) returns jsonb
language sql stable security definer set search_path='' as $$
select app_private.public_node_v03(n,summary_only) || jsonb_build_object('wikiTargets',coalesce((select jsonb_agg(distinct target) from (
 select x as target from jsonb_array_elements_text(app_private.public_node_v03(n,true)->'wikiTargets') x
 union all
 select '@'||(ref.metadata->>'citationKey') from regexp_matches(n.body,'\[@([^\],;\s]+)','g') match join public.nodes ref on ref.metadata->>'citationKey'=match[1] where app_private.node_is_public(ref.id)
 union all
 select ref.slug from regexp_matches(n.body,'\[\[([^\]|#]+)','g') match join public.nodes ref on ref.id=trim(match[1]) or exists(select 1 from regexp_split_to_table(coalesce(ref.metadata->>'aliases',''),E'[\\n,，;；]') alias where lower(trim(alias))=lower(trim(match[1]))) or exists(select 1 from public.knowledge_workspace w cross join lateral jsonb_array_elements(w.value) old where w.id='aliases:entries:'||ref.id and old->>'public'='true' and lower(trim(match[1])) in(lower(old->>'slug'),lower(old->>'name'))) where app_private.node_is_public(ref.id)
) resolved),'[]'::jsonb));
$$;
revoke all on function app_private.public_node(public.nodes,boolean) from public,anon,authenticated;
