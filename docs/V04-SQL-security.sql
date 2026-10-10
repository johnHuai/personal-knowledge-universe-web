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
