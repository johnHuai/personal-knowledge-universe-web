-- Keep privileged code outside the exposed API schema. Public entrypoints are
-- invoker-only wrappers; all authorization stays inside the private functions.
-- Existing production ACLs were verified before migration: these five endpoints
-- already allow anon execution, and capabilities already allows authenticated.
-- This migration preserves those ACLs, moves elevated code out of public, and
-- repeats the authentication guard in every public wrapper. No new access.
do $$ declare name text; begin
 foreach name in array array['backup_snapshot()','backup_history()','backup_begin(uuid,text)','backup_finish(uuid,text,bigint,text,text)','backup_forget(uuid)'] loop
  if not has_function_privilege('anon','public.'||name,'execute') then raise exception 'Refusing to expand existing endpoint permissions'; end if;
 end loop;
end $$;
alter function public.backup_capabilities() set schema app_private;
alter function public.backup_snapshot() set schema app_private;
alter function public.backup_history() set schema app_private;
alter function public.backup_begin(uuid,text) set schema app_private;
alter function public.backup_finish(uuid,text,bigint,text,text) set schema app_private;
alter function public.backup_forget(uuid) set schema app_private;

create function public.backup_capabilities() returns jsonb language plpgsql stable security invoker set search_path='' as $$ begin if not app_private.is_owner() then raise exception using errcode='42501',message='Owner authentication required'; end if; return app_private.backup_capabilities(); end; $$;
create function public.backup_snapshot() returns jsonb language plpgsql stable security invoker set search_path='' as $$ begin if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if; return app_private.backup_snapshot(); end; $$;
create function public.backup_history() returns jsonb language plpgsql stable security invoker set search_path='' as $$ begin if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if; return app_private.backup_history(); end; $$;
create function public.backup_begin(requested_id uuid,requested_kind text) returns jsonb language plpgsql security invoker set search_path='' as $$ begin if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if; return app_private.backup_begin(requested_id,requested_kind); end; $$;
create function public.backup_finish(requested_id uuid,result_status text,byte_count bigint,content_revision text,result_message text) returns jsonb language plpgsql security invoker set search_path='' as $$ begin if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if; return app_private.backup_finish(requested_id,result_status,byte_count,content_revision,result_message); end; $$;
create function public.backup_forget(requested_id uuid) returns void language plpgsql security invoker set search_path='' as $$ begin if not (app_private.is_owner() or app_private.backup_job_authorized()) then raise exception using errcode='42501',message='Backup authentication required'; end if; perform app_private.backup_forget(requested_id); end; $$;

revoke all on function public.backup_capabilities(),public.backup_snapshot(),public.backup_history(),public.backup_begin(uuid,text),public.backup_finish(uuid,text,bigint,text,text),public.backup_forget(uuid) from public;
grant execute on function public.backup_capabilities() to authenticated;
grant execute on function public.backup_snapshot(),public.backup_history(),public.backup_begin(uuid,text),public.backup_finish(uuid,text,bigint,text,text),public.backup_forget(uuid) to anon,authenticated;
