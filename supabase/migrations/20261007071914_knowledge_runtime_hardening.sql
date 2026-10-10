begin;
-- Step identifiers belong to a route, matching the application model.
alter table public.roadmap_nodes drop constraint roadmap_nodes_pkey;
alter table public.roadmap_nodes add primary key(roadmap_id,id);

-- Keep the narrow unlisted reader outside exposed schemas. The public wrapper
-- uses invoker security and exposes only the explicitly checked slug lookup.
alter function public.read_node_by_slug(text) set schema app_private;
create function public.read_node_by_slug(requested_slug text)
returns jsonb language sql stable security invoker set search_path=''
as $$ select app_private.read_node_by_slug(requested_slug); $$;
revoke all on function public.read_node_by_slug(text) from public;
grant execute on function public.read_node_by_slug(text) to anon,authenticated;

-- Deny-by-default owner configuration; only database administration can edit.
create policy no_client_owner_access on app_private.app_owners
for all to anon,authenticated using(false) with check(false);
create policy no_client_email_access on app_private.owner_emails
for all to anon,authenticated using(false) with check(false);

-- Supabase's platform-created event-trigger helper is not an application RPC.
do $$ begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke execute on function public.rls_auto_enable() from public,anon,authenticated';
  end if;
end $$;
commit;
