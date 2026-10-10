-- Scoped backup capability. Configure only a SHA-256 hash via a privileged migration;
-- BACKUP_JOB_SECRET remains in the server environment and is never sent to a browser.
create table if not exists app_private.backup_job_config (
 singleton boolean primary key default true check(singleton), secret_hash text check(secret_hash ~ '^[a-f0-9]{64}$')
);
insert into app_private.backup_job_config(singleton) values(true) on conflict do nothing;
alter table app_private.backup_job_config enable row level security;
revoke all on app_private.backup_job_config from public,anon,authenticated;

create or replace function app_private.backup_job_authorized() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from app_private.backup_job_config c where c.singleton
 and length(coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb->>'x-universe-backup-secret') between 32 and 256
 and c.secret_hash=encode(sha256(convert_to(coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb->>'x-universe-backup-secret','UTF8')),'hex'));
$$;
revoke all on function app_private.backup_job_authorized() from public;
grant execute on function app_private.backup_job_authorized() to anon,authenticated;

create table if not exists public.knowledge_backup_runs (
 id uuid primary key, at timestamptz not null default now(), status text not null check(status in ('running','success','failed')),
 bytes bigint not null default 0 check(bytes between 0 and 100000000), message text not null default '',
 revision text not null default '', downloadable boolean not null default false,
 kind text not null check(kind in ('archive','download'))
);
alter table public.knowledge_backup_runs enable row level security;
revoke all on public.knowledge_backup_runs from public,anon,authenticated;
grant select on public.knowledge_backup_runs to authenticated;
create policy owner_backup_runs on public.knowledge_backup_runs for select to authenticated using((select app_private.is_owner()));

create or replace function public.backup_capabilities() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not app_private.is_owner() then raise exception using errcode='42501',message='Owner authentication required'; end if;
 return jsonb_build_object('configured',exists(select 1 from app_private.backup_job_config where secret_hash is not null));
end; $$;
revoke all on function public.backup_capabilities() from public,anon;
grant execute on function public.backup_capabilities() to authenticated;

create or replace function public.backup_snapshot() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
 if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if;
 -- The core reader runs as this narrowly scoped definer, yielding every private row.
 result:=public.universe_state_core();
 result:=jsonb_set(result,'{state,workspace}',coalesce((select jsonb_agg(jsonb_build_object('id',id,'value',value,'version',version,'updatedAt',updated_at) order by id) from public.knowledge_workspace where id !~* '^(session|password|auth|security|restore-stage|operations):'),'[]'::jsonb));
 return result || jsonb_build_object('media',coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from public.media m),'[]'::jsonb),
 'plan',coalesce((select value from public.knowledge_workspace where id='operations:backup-plan'),'{"enabled":false,"interval":"weekly","destination":"cloud"}'::jsonb));
end; $$;
revoke all on function public.backup_snapshot() from public;
grant execute on function public.backup_snapshot() to anon,authenticated;

create or replace function public.backup_history() returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if;
 return coalesce((select jsonb_agg(to_jsonb(r) order by r.at desc) from public.knowledge_backup_runs r),'[]'::jsonb);
end; $$;
revoke all on function public.backup_history() from public;
grant execute on function public.backup_history() to anon,authenticated;

create or replace function public.backup_begin(requested_id uuid,requested_kind text) returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.knowledge_backup_runs;
begin
 if not (app_private.is_owner() or app_private.backup_job_authorized()) or requested_kind not in ('archive','download') or (requested_kind='download' and not app_private.is_owner()) then raise exception using errcode='42501',message='Backup authentication required'; end if;
 perform pg_advisory_xact_lock(78321654);
 update public.knowledge_backup_runs set status='failed',message='Previous backup was interrupted; retry is available' where status='running' and at<now()-interval '15 minutes';
 if requested_kind='archive' and exists(select 1 from public.knowledge_backup_runs where status='running' and kind='archive') then raise exception using errcode='PT409',message='Backup already running'; end if;
 insert into public.knowledge_backup_runs(id,status,kind) values(requested_id,'running',requested_kind) returning * into result;
 delete from public.knowledge_backup_runs where id in(select id from public.knowledge_backup_runs where not downloadable and status<>'running' order by at desc offset 100);
 return to_jsonb(result);
end; $$;
revoke all on function public.backup_begin(uuid,text) from public;
grant execute on function public.backup_begin(uuid,text) to anon,authenticated;

create or replace function public.backup_finish(requested_id uuid,result_status text,byte_count bigint,content_revision text,result_message text) returns jsonb language plpgsql security definer set search_path='' as $$
declare result public.knowledge_backup_runs;
begin
 if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if;
 if result_status is null or result_status not in ('success','failed') or byte_count is null or byte_count not between 0 and 100000000 or content_revision is null or (content_revision<>'' and content_revision !~ '^[a-f0-9]{64}$') or result_message is null or length(result_message)>300 then raise exception using errcode='22023',message='Invalid backup record'; end if;
 update public.knowledge_backup_runs set status=result_status,bytes=byte_count,revision=content_revision,message=result_message,
 downloadable=result_status='success' and kind='archive' where id=requested_id and status='running' and (app_private.is_owner() or kind='archive') returning * into result;
 if result.id is null then raise exception using errcode='22023',message='Backup job missing or already finished'; end if;
 return to_jsonb(result);
end; $$;
revoke all on function public.backup_finish(uuid,text,bigint,text,text) from public;
grant execute on function public.backup_finish(uuid,text,bigint,text,text) to anon,authenticated;

create or replace function public.backup_forget(requested_id uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if;
 delete from public.knowledge_backup_runs where id=requested_id and status<>'running' and (app_private.is_owner() or kind='archive');
end; $$;
revoke all on function public.backup_forget(uuid) from public;
grant execute on function public.backup_forget(uuid) to anon,authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('knowledge-backups','knowledge-backups',false,100000000,array['application/zip']) on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
create policy owner_backup_objects on storage.objects for all to authenticated using(bucket_id='knowledge-backups' and (select app_private.is_owner())) with check(bucket_id='knowledge-backups' and (select app_private.is_owner()));
create policy backup_job_media_read on storage.objects for select to anon,authenticated using(bucket_id='knowledge-media' and (select app_private.backup_job_authorized()));
create policy backup_job_archive_insert on storage.objects for insert to anon,authenticated with check(bucket_id='knowledge-backups' and name ~ '^[0-9a-f-]{36}\.zip$' and (select app_private.backup_job_authorized()));
create policy backup_job_archive_read on storage.objects for select to anon,authenticated using(bucket_id='knowledge-backups' and (select app_private.backup_job_authorized()));
create policy backup_job_archive_delete on storage.objects for delete to anon,authenticated using(bucket_id='knowledge-backups' and (select app_private.backup_job_authorized()));
