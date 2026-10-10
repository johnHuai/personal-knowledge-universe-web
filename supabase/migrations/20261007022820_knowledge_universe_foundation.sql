-- Knowledge Universe cloud foundation. Apply to an empty Supabase project.
-- Public reads obey RLS; only the verified, explicitly allowlisted author can write.
begin;

create schema if not exists app_private;
revoke all on schema app_private from public;
grant usage on schema app_private to anon, authenticated;

-- Only a database administrator may bootstrap/change the one allowed owner.
-- There is deliberately no signup trigger, self-claim RPC, or client write grant.
create table app_private.app_owners (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table app_private.app_owners enable row level security;
revoke all on table app_private.app_owners from public, anon, authenticated;

create table app_private.owner_emails (
  singleton boolean primary key default true check (singleton),
  email text not null unique check (email = lower(email)),
  created_at timestamptz not null default now()
);
alter table app_private.owner_emails enable row level security;
revoke all on table app_private.owner_emails from public, anon, authenticated;

create function app_private.is_owner()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from app_private.app_owners o
    where o.user_id = (select auth.uid())
  ) or exists (
    select 1 from app_private.owner_emails e
    join auth.users u on lower(u.email) = e.email
    where u.id = (select auth.uid()) and u.email_confirmed_at is not null
  );
$$;
revoke all on function app_private.is_owner() from public;
grant execute on function app_private.is_owner() to anon, authenticated;

create table public.content_types (
  id text primary key,
  label text not null,
  description text not null default '',
  fields jsonb not null default '[]'::jsonb check (jsonb_typeof(fields) = 'array')
);

create table public.relation_types (
  id text primary key,
  label text not null,
  description text not null default ''
);

create table public.domains (
  id text primary key default gen_random_uuid()::text,
  slug text not null unique check (length(slug) between 1 and 180 and slug !~ '[/?#[:space:]]'),
  name text not null check (length(name) between 1 and 240),
  english_name text not null default '',
  description text not null default '',
  color text not null default '#a5c7dd' check (color ~ '^#[0-9a-fA-F]{6}$'),
  icon text not null default 'orbit',
  parent_id text references public.domains(id) on delete restrict,
  sort_order integer not null default 0,
  visibility text not null default 'private' check (visibility in ('public', 'private')),
  status text not null default 'draft' check (status in ('draft', 'published')),
  template text not null default 'standard',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (id is distinct from parent_id)
);
create index domains_parent_order_idx on public.domains(parent_id, sort_order);

create table public.nodes (
  id text primary key default gen_random_uuid()::text,
  slug text not null unique check (length(slug) between 1 and 180 and slug !~ '[/?#[:space:]]'),
  title text not null check (length(title) between 1 and 400),
  summary text not null default '',
  body text not null default '',
  type text not null references public.content_types(id) on delete restrict,
  domain_id text not null references public.domains(id) on delete restrict,
  maturity text not null default 'seed' check (maturity in ('seed', 'growing', 'evergreen')),
  status text not null default 'draft' check (status in ('draft', 'published')),
  visibility text not null default 'private' check (visibility in ('public', 'private', 'unlisted')),
  featured boolean not null default false,
  url text not null default '' check (url = '' or url ~ '^https?://'),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  level text not null default 'foundation',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index nodes_domain_idx on public.nodes(domain_id);
create index nodes_type_idx on public.nodes(type);
create index nodes_public_recent_idx on public.nodes(updated_at desc) where visibility = 'public' and status = 'published';

create table public.relations (
  id text primary key default gen_random_uuid()::text,
  source_id text not null references public.nodes(id) on delete cascade,
  target_id text not null references public.nodes(id) on delete cascade,
  type text not null references public.relation_types(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (source_id, target_id, type),
  check (source_id <> target_id)
);
comment on column public.relations.type is 'prerequisite: source requires target; source is the dependent node.';
create index relations_target_idx on public.relations(target_id);
create index relations_type_idx on public.relations(type);

create table public.tags (
  id text primary key default gen_random_uuid()::text,
  name text not null unique check (length(name) between 1 and 100)
);
create table public.node_tags (
  node_id text not null references public.nodes(id) on delete cascade,
  tag_id text not null references public.tags(id) on delete cascade,
  primary key (node_id, tag_id)
);
create index node_tags_tag_idx on public.node_tags(tag_id);

create table public.roadmaps (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  description text not null default '',
  domain_id text not null references public.domains(id) on delete restrict,
  visibility text not null default 'private' check (visibility in ('public', 'private')),
  route_type text not null default 'standard',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index roadmaps_domain_idx on public.roadmaps(domain_id);

create table public.roadmap_nodes (
  id text primary key default gen_random_uuid()::text,
  roadmap_id text not null references public.roadmaps(id) on delete cascade,
  node_id text references public.nodes(id) on delete set null,
  title text not null,
  sort_order integer not null default 0,
  role text not null default 'core' check (role in ('prerequisite', 'optional', 'core', 'advanced', 'research')),
  completed boolean not null default false
);
create index roadmap_nodes_order_idx on public.roadmap_nodes(roadmap_id, sort_order);
create index roadmap_nodes_node_idx on public.roadmap_nodes(node_id);

-- Owner learning records are private by default; public step completion is explicit.
create table public.progress (
  id text primary key default gen_random_uuid()::text,
  node_id text unique references public.nodes(id) on delete cascade,
  domain_id text unique references public.domains(id) on delete cascade,
  roadmap_id text unique references public.roadmaps(id) on delete cascade,
  state text not null default 'not-started' check (state in ('not-started', 'learning', 'reviewing', 'completed', 'mastered')),
  percent smallint not null default 0 check (percent between 0 and 100),
  updated_at timestamptz not null default now(),
  check (num_nonnulls(node_id, domain_id, roadmap_id) = 1)
);

create table public.settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  is_public boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Storage access is separate from row access. This does NOT create a public bucket.
create table public.media (
  id text primary key default gen_random_uuid()::text,
  filename text not null,
  storage_bucket text not null default 'knowledge-media',
  object_path text not null,
  mime_type text not null,
  byte_size bigint not null check (byte_size >= 0),
  node_id text references public.nodes(id) on delete cascade,
  visibility text not null default 'private' check (visibility in ('public', 'private', 'unlisted')),
  created_at timestamptz not null default now(),
  unique (storage_bucket, object_path)
);
create index media_node_idx on public.media(node_id);

create function app_private.prevent_domain_cycle()
returns trigger language plpgsql set search_path = ''
as $$
begin
  -- A transaction-scoped lock also serializes concurrent parent moves.
  perform pg_catalog.pg_advisory_xact_lock(78321651);
  if new.parent_id is not null and exists (
    with recursive parents as (
      select d.id, d.parent_id, array[d.id] as path
      from public.domains d where d.id = new.parent_id
      union all
      select d.id, d.parent_id, p.path || d.id
      from public.domains d join parents p on d.id = p.parent_id
      where not d.id = any(p.path)
    ) select 1 from parents where id = new.id
  ) then
    raise exception 'A domain cannot be moved beneath itself or its descendants.';
  end if;
  return new;
end;
$$;
revoke all on function app_private.prevent_domain_cycle() from public, anon, authenticated;
create trigger domains_acyclic before insert or update of parent_id on public.domains
for each row execute function app_private.prevent_domain_cycle();

create function app_private.touch_updated_at()
returns trigger language plpgsql set search_path = ''
as $$ begin new.updated_at := now(); return new; end; $$;
revoke all on function app_private.touch_updated_at() from public, anon, authenticated;
create trigger domains_updated before update on public.domains for each row execute function app_private.touch_updated_at();
create trigger nodes_updated before update on public.nodes for each row execute function app_private.touch_updated_at();
create trigger roadmaps_updated before update on public.roadmaps for each row execute function app_private.touch_updated_at();
create trigger progress_updated before update on public.progress for each row execute function app_private.touch_updated_at();
create trigger settings_updated before update on public.settings for each row execute function app_private.touch_updated_at();

-- SECURITY DEFINER avoids recursive RLS evaluation; search_path is empty and every
-- relation is qualified. Only booleans are returned. Cycles fail closed.
create function app_private.domain_is_public(requested_id text)
returns boolean language sql stable security definer set search_path = ''
as $$
  with recursive ancestors as (
    select d.id, d.parent_id, d.visibility, d.status, array[d.id] as path, false as cycle
    from public.domains d where d.id = requested_id
    union all
    select d.id, d.parent_id, d.visibility, d.status, a.path || d.id, d.id = any(a.path)
    from public.domains d join ancestors a on d.id = a.parent_id
    where not a.cycle
  )
  select exists(select 1 from ancestors)
    and not exists(select 1 from ancestors where visibility <> 'public' or status <> 'published' or cycle);
$$;
revoke all on function app_private.domain_is_public(text) from public;
grant execute on function app_private.domain_is_public(text) to anon, authenticated;

create function app_private.node_is_public(requested_id text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists(select 1 from public.nodes n where n.id = requested_id
    and n.status = 'published' and n.visibility = 'public'
    and app_private.domain_is_public(n.domain_id));
$$;
revoke all on function app_private.node_is_public(text) from public;
grant execute on function app_private.node_is_public(text) to anon, authenticated;

-- Revoke default grants explicitly; RLS and SQL grants are separate checks.
do $$
declare table_name text;
begin
  foreach table_name in array array['domains', 'content_types', 'relation_types', 'nodes', 'relations', 'roadmaps', 'roadmap_nodes', 'progress', 'settings', 'media', 'tags', 'node_tags']
  loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on table public.%I from public, anon, authenticated', table_name);
    execute format('grant select on table public.%I to anon', table_name);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', table_name);
    execute format('create policy owner_manage on public.%I for all to authenticated using ((select app_private.is_owner())) with check ((select app_private.is_owner()))', table_name);
  end loop;
end;
$$;

create policy public_domains on public.domains for select to anon, authenticated
  using (app_private.domain_is_public(id));
create policy public_nodes on public.nodes for select to anon, authenticated
  using (status = 'published' and visibility = 'public' and app_private.domain_is_public(domain_id));
create policy public_relations on public.relations for select to anon, authenticated
  using (app_private.node_is_public(source_id) and app_private.node_is_public(target_id));
create policy public_content_types on public.content_types for select to anon, authenticated using (true);
create policy public_relation_types on public.relation_types for select to anon, authenticated using (true);
create policy public_roadmaps on public.roadmaps for select to anon, authenticated
  using (visibility = 'public' and app_private.domain_is_public(domain_id));
create policy public_roadmap_nodes on public.roadmap_nodes for select to anon, authenticated
  using (exists(select 1 from public.roadmaps r where r.id = roadmap_id
      and r.visibility = 'public' and app_private.domain_is_public(r.domain_id))
    and (node_id is null or app_private.node_is_public(node_id)));
create policy public_node_tags on public.node_tags for select to anon, authenticated
  using (app_private.node_is_public(node_id));
create policy public_tags on public.tags for select to anon, authenticated
  using (exists(select 1 from public.node_tags nt where nt.tag_id = id and app_private.node_is_public(nt.node_id)));
create policy public_settings on public.settings for select to anon, authenticated
  using (is_public and key in ('site', 'appearance', 'navigation'));
create policy public_media on public.media for select to anon, authenticated
  using (visibility = 'public' and node_id is not null and app_private.node_is_public(node_id));
-- progress deliberately has no public policy.

-- Lists, graphs, tags and ordinary table queries NEVER expose unlisted rows.
-- This RPC returns one exact slug only, and still enforces publication and ancestors.
-- Knowing an unlisted URL is access; this is not a substitute for Private.
create function public.read_node_by_slug(requested_slug text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select to_jsonb(n) || jsonb_build_object('tags', coalesce((
    select jsonb_agg(t.name order by t.name) from public.node_tags nt
    join public.tags t on t.id = nt.tag_id where nt.node_id = n.id
  ), '[]'::jsonb))
  from public.nodes n
  where n.slug = requested_slug and length(requested_slug) between 1 and 180
    and n.status = 'published' and n.visibility in ('public', 'unlisted')
    and app_private.domain_is_public(n.domain_id)
  limit 1;
$$;
revoke all on function public.read_node_by_slug(text) from public;
grant execute on function public.read_node_by_slug(text) to anon, authenticated;

-- Verified owner check used by the server after Auth validates each session.
create function public.is_site_owner()
returns boolean language sql stable security invoker set search_path = ''
as $$ select app_private.is_owner(); $$;
revoke all on function public.is_site_owner() from public, anon;
grant execute on function public.is_site_owner() to authenticated;

create table public.universe_revision (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0
);
insert into public.universe_revision(singleton,revision) values(true,0);
alter table public.universe_revision enable row level security;
revoke all on public.universe_revision from public, anon, authenticated;
grant select,update on public.universe_revision to authenticated;
create policy owner_revision on public.universe_revision for all to authenticated
using ((select app_private.is_owner())) with check ((select app_private.is_owner()));
-- Anon needs SELECT privilege for the invoker RPC; policy returns zero rows.
grant select on public.universe_revision to anon;

create function public.universe_state()
returns jsonb language sql stable security invoker set search_path = ''
as $$
select jsonb_build_object(
  'revision', coalesce((select revision from public.universe_revision where singleton),0),
  'state',jsonb_build_object(
    'domains',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'slug',d.slug,'name',d.name,'englishName',d.english_name,'description',d.description,'color',d.color,'icon',d.icon,'parentId',d.parent_id,'sortOrder',d.sort_order,'visibility',d.visibility,'template',d.template) order by d.sort_order,d.name) from public.domains d),'[]'::jsonb),
    'entries',coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'slug',n.slug,'title',n.title,'summary',n.summary,'body',n.body,'type',n.type,'domainId',n.domain_id,'maturity',n.maturity,'status',n.status,'visibility',n.visibility,'featured',n.featured,'url',n.url,'metadata',n.metadata,'level',n.level,'createdAt',n.created_at,'updatedAt',n.updated_at,'tags',coalesce((select jsonb_agg(t.name order by t.name) from public.node_tags nt join public.tags t on t.id=nt.tag_id where nt.node_id=n.id),'[]'::jsonb)) order by n.updated_at desc) from public.nodes n),'[]'::jsonb),
    'relations',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'sourceId',r.source_id,'targetId',r.target_id,'type',r.type)) from public.relations r),'[]'::jsonb),
    'roadmaps',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'title',r.title,'description',r.description,'domainId',r.domain_id,'visibility',r.visibility,'steps',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'title',s.title,'entryId',s.node_id,'completed',s.completed) order by s.sort_order) from public.roadmap_nodes s where s.roadmap_id=r.id),'[]'::jsonb))) from public.roadmaps r),'[]'::jsonb),
    'contentTypes',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'label',t.label,'description',t.description,'fields',t.fields) order by t.id) from public.content_types t),'[]'::jsonb),
    'relationTypes',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'label',t.label) order by t.id) from public.relation_types t),'[]'::jsonb),
    'settings',coalesce((select value from public.settings where key='site'),'{"title":"知域","subtitle":"","author":"","bio":"","now":""}'::jsonb)
  )
);
$$;
revoke all on function public.universe_state() from public;
grant execute on function public.universe_state() to anon,authenticated;

-- Minimal, optimistic mutations. One RPC is a database transaction, including
-- all tag and roadmap-step changes. Concurrent saves return PT409, never overwrite.
create function public.mutate_universe(changes jsonb,expected_revision bigint)
returns bigint language plpgsql security invoker set search_path = ''
as $$
declare current_revision bigint; item jsonb; v jsonb; kind text; item_id text;
  tag_name text; tag_key text; step jsonb; step_index integer;
begin
  if not app_private.is_owner() then raise exception using errcode='42501',message='Owner authentication required'; end if;
  if jsonb_typeof(changes)<>'array' or jsonb_array_length(changes)>2000 then
    raise exception using errcode='22023',message='Invalid changes';
  end if;
  select revision into current_revision from public.universe_revision where singleton for update;
  if expected_revision is distinct from current_revision then
    raise exception using errcode='PT409',message='知识库已经更新，请刷新后重试。';
  end if;
  for item in select value from jsonb_array_elements(changes)
  loop
    kind:=item->>'collection'; item_id:=item->>'id'; v:=item->'value';
    if item_id is null or length(item_id)>120 then raise exception 'Invalid identifier'; end if;
    if v is null or v='null'::jsonb then
      case kind
        when 'domains' then delete from public.domains where id=item_id;
        when 'entries' then delete from public.nodes where id=item_id;
        when 'relations' then delete from public.relations where id=item_id;
        when 'roadmaps' then delete from public.roadmaps where id=item_id;
        when 'contentTypes' then delete from public.content_types where id=item_id;
        when 'relationTypes' then delete from public.relation_types where id=item_id;
        else raise exception 'Unsupported deletion';
      end case;
    else
      if jsonb_typeof(v)<>'object' then raise exception 'Invalid value'; end if;
      case kind
        when 'contentTypes' then
          insert into public.content_types(id,label,description,fields)
          values(item_id,v->>'label',coalesce(v->>'description',''),coalesce(v->'fields','[]'::jsonb))
          on conflict(id) do update set label=excluded.label,description=excluded.description,fields=excluded.fields;
        when 'relationTypes' then
          insert into public.relation_types(id,label) values(item_id,v->>'label')
          on conflict(id) do update set label=excluded.label;
        when 'domains' then
          insert into public.domains(id,slug,name,english_name,description,color,icon,parent_id,sort_order,visibility,status,template)
          values(item_id,v->>'slug',v->>'name',coalesce(v->>'englishName',''),coalesce(v->>'description',''),v->>'color',v->>'icon',v->>'parentId',(v->>'sortOrder')::integer,v->>'visibility','published',v->>'template')
          on conflict(id) do update set slug=excluded.slug,name=excluded.name,english_name=excluded.english_name,description=excluded.description,color=excluded.color,icon=excluded.icon,parent_id=excluded.parent_id,sort_order=excluded.sort_order,visibility=excluded.visibility,status=excluded.status,template=excluded.template;
        when 'entries' then
          insert into public.nodes(id,slug,title,summary,body,type,domain_id,maturity,status,visibility,featured,url,metadata,level,created_at,updated_at)
          values(item_id,v->>'slug',v->>'title',coalesce(v->>'summary',''),coalesce(v->>'body',''),v->>'type',v->>'domainId',v->>'maturity',v->>'status',v->>'visibility',(v->>'featured')::boolean,coalesce(v->>'url',''),coalesce(v->'metadata','{}'::jsonb),coalesce(v->>'level','foundation'),(v->>'createdAt')::timestamptz,(v->>'updatedAt')::timestamptz)
          on conflict(id) do update set slug=excluded.slug,title=excluded.title,summary=excluded.summary,body=excluded.body,type=excluded.type,domain_id=excluded.domain_id,maturity=excluded.maturity,status=excluded.status,visibility=excluded.visibility,featured=excluded.featured,url=excluded.url,metadata=excluded.metadata,level=excluded.level,updated_at=excluded.updated_at;
          delete from public.node_tags where node_id=item_id;
          for tag_name in select jsonb_array_elements_text(coalesce(v->'tags','[]'::jsonb))
          loop
            insert into public.tags(name) values(tag_name) on conflict(name) do update set name=excluded.name returning id into tag_key;
            insert into public.node_tags(node_id,tag_id) values(item_id,tag_key) on conflict do nothing;
          end loop;
        when 'relations' then
          insert into public.relations(id,source_id,target_id,type)
          values(item_id,v->>'sourceId',v->>'targetId',v->>'type')
          on conflict(id) do update set source_id=excluded.source_id,target_id=excluded.target_id,type=excluded.type;
        when 'roadmaps' then
          insert into public.roadmaps(id,title,description,domain_id,visibility)
          values(item_id,v->>'title',coalesce(v->>'description',''),v->>'domainId',v->>'visibility')
          on conflict(id) do update set title=excluded.title,description=excluded.description,domain_id=excluded.domain_id,visibility=excluded.visibility;
          delete from public.roadmap_nodes where roadmap_id=item_id;
          step_index:=0;
          for step in select value from jsonb_array_elements(coalesce(v->'steps','[]'::jsonb))
          loop
            insert into public.roadmap_nodes(id,roadmap_id,node_id,title,sort_order,completed)
            values(step->>'id',item_id,step->>'entryId',step->>'title',step_index,(step->>'completed')::boolean);
            step_index:=step_index+1;
          end loop;
        when 'settings' then
          if item_id<>'site' then raise exception 'Invalid settings key'; end if;
          insert into public.settings(key,value,is_public) values('site',v,true)
          on conflict(key) do update set value=excluded.value,is_public=true;
        else raise exception 'Unknown collection';
      end case;
    end if;
  end loop;
  update public.universe_revision set revision=revision+1 where singleton returning revision into current_revision;
  return current_revision;
end;
$$;
revoke all on function public.mutate_universe(jsonb,bigint) from public,anon;
grant execute on function public.mutate_universe(jsonb,bigint) to authenticated;

-- Assets stay in a private bucket. An attachment becomes publicly readable only
-- while an actual published, public note references its generated URL.
drop policy public_media on public.media;
create policy public_media on public.media for select to anon,authenticated
using (visibility='public' and exists(
  select 1 from public.nodes n where n.visibility='public' and n.status='published'
    and app_private.domain_is_public(n.domain_id)
    and position('/api/media/' || media.id in n.body)>0
));
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('knowledge-media','knowledge-media',false,5242880,array['image/png','image/jpeg','image/webp'])
on conflict(id) do nothing;
create policy knowledge_media_owner on storage.objects for all to authenticated
using(bucket_id='knowledge-media' and (select app_private.is_owner()))
with check(bucket_id='knowledge-media' and (select app_private.is_owner()));
create policy knowledge_media_public on storage.objects for select to anon,authenticated
using(bucket_id='knowledge-media' and exists(
  select 1 from public.media m where m.storage_bucket=storage.objects.bucket_id and m.object_path=storage.objects.name
));

commit;
