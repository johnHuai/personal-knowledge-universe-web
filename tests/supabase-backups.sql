-- Run as database administrator inside BEGIN; caller must always ROLLBACK.
-- Fixture values are deliberately public test data, never deployment secrets.
select set_config('universe.backup_owner',gen_random_uuid()::text,true);
select set_config('universe.backup_other',gen_random_uuid()::text,true);
select set_config('universe.backup_session',gen_random_uuid()::text,true);
select set_config('universe.backup_job',gen_random_uuid()::text,true);
select set_config('universe.backup_download',gen_random_uuid()::text,true);
insert into auth.users(id,email,email_confirmed_at) values
(current_setting('universe.backup_owner')::uuid,'backup-owner@example.invalid',now()),
(current_setting('universe.backup_other')::uuid,'backup-other@example.invalid',now());
update app_private.owner_emails set email='backup-owner@example.invalid' where singleton;
insert into auth.sessions(id,user_id,created_at,updated_at) values(current_setting('universe.backup_session')::uuid,current_setting('universe.backup_owner')::uuid,now(),now());
update app_private.backup_job_config set secret_hash=encode(sha256(convert_to('backup-test-capability-not-a-production-secret','UTF8')),'hex') where singleton;
insert into public.domains(id,slug,name,visibility,status) values('backup-fixture-domain','backup-fixture-domain','Private backup fixture','private','published');
insert into public.nodes(id,slug,title,type,domain_id,status,visibility,body) values('backup-fixture-node','backup-fixture-node','Private backup note','note','backup-fixture-domain','draft','private','PRIVATE-BACKUP-CONTENT');
insert into public.knowledge_workspace(id,value) values
('draft:backup-fixture-node','{"entry":{"body":"PRIVATE-BACKUP-DRAFT"}}'),
('restore-stage:backup-fixture','{"secret":"EXCLUDED-BACKUP-STAGE"}'),
('security:backup-fixture','{"secret":"EXCLUDED-BACKUP-TOKEN"}');
insert into public.media(id,filename,object_path,mime_type,byte_size,visibility) values('backup-fixture-media','private.pdf','backup-fixture-media.pdf','application/pdf',30,'private');
insert into storage.objects(bucket_id,name) values('knowledge-media','backup-fixture-media.pdf'),('knowledge-backups',current_setting('universe.backup_job')||'.zip');
insert into public.knowledge_backup_runs(id,status,kind,bytes,revision) values(current_setting('universe.backup_download')::uuid,'running','download',0,'');
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
select set_config('request.headers','{}',true);
set local role anon;
do $$ begin
 if app_private.backup_job_authorized() then raise exception 'No-header caller authorized';end if;
 begin perform public.backup_snapshot();raise exception 'Anonymous snapshot exposed';exception when insufficient_privilege then null;end;
 begin perform public.backup_history();raise exception 'Anonymous history exposed';exception when insufficient_privilege then null;end;
 begin perform secret_hash from app_private.backup_job_config;raise exception 'Backup hash exposed';exception when insufficient_privilege then null;end;
 if exists(select 1 from storage.objects where name='backup-fixture-media.pdf' or name=current_setting('universe.backup_job')||'.zip') then raise exception 'Private object metadata exposed';end if;
end $$;
select set_config('request.headers','{"x-universe-backup-secret":"wrong-capability-that-is-long-enough"}',true);
do $$ begin
 if app_private.backup_job_authorized() then raise exception 'Wrong backup capability accepted';end if;
 begin perform public.backup_snapshot();raise exception 'Wrong capability read snapshot';exception when insufficient_privilege then null;end;
end $$;
select set_config('request.headers','{"x-universe-backup-secret":"backup-test-capability-not-a-production-secret"}',true);
do $$ declare snapshot jsonb; job jsonb; begin
 if not app_private.backup_job_authorized() then raise exception 'Correct backup capability rejected';end if;
 snapshot:=public.backup_snapshot();
 if not exists(select 1 from jsonb_array_elements(snapshot->'state'->'entries') n where n->>'id'='backup-fixture-node' and n->>'body'='PRIVATE-BACKUP-CONTENT') then raise exception 'Backup omitted private draft node';end if;
 if not exists(select 1 from jsonb_array_elements(snapshot->'state'->'workspace') w where w->>'id'='draft:backup-fixture-node') then raise exception 'Backup omitted editor draft';end if;
 if snapshot::text like '%EXCLUDED-BACKUP-%' then raise exception 'Backup leaked staging or token workspace';end if;
 if not exists(select 1 from jsonb_array_elements(snapshot->'media') m where m->>'id'='backup-fixture-media') then raise exception 'Backup omitted private media';end if;
 if not exists(select 1 from storage.objects where name='backup-fixture-media.pdf') then raise exception 'Backup could not read private media object';end if;
 begin insert into storage.objects(bucket_id,name) values('knowledge-media','backup-forbidden.pdf');raise exception 'Backup capability wrote original media';exception when insufficient_privilege then null;end;
 begin perform public.mutate_universe('[]',0);raise exception 'Backup capability modified knowledge';exception when insufficient_privilege then null;end;
 begin perform public.backup_begin(gen_random_uuid(),'download');raise exception 'Backup capability created browser download record';exception when insufficient_privilege then null;end;
 begin perform public.backup_finish(current_setting('universe.backup_download')::uuid,'success',100,repeat('a',64),'test');raise exception 'Backup capability finished owner download';exception when invalid_parameter_value then null;end;
 job:=public.backup_begin(current_setting('universe.backup_job')::uuid,'archive');
 if job->>'status'<>'running' then raise exception 'Archive job not started';end if;
 begin perform public.backup_begin(gen_random_uuid(),'archive');raise exception 'Concurrent archive job accepted';exception when sqlstate 'PT409' then null;end;
 job:=public.backup_finish(current_setting('universe.backup_job')::uuid,'success',100,repeat('a',64),'test');
 if job->>'status'<>'success' or not (job->>'downloadable')::boolean then raise exception 'Archive job not completed';end if;
end $$;
reset role;
select set_config('request.headers','{}',true);
select set_config('request.jwt.claim.sub',current_setting('universe.backup_other'),true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('universe.backup_other'),'aal','aal1')::text,true);
set local role authenticated;
do $$ begin
 begin perform public.backup_snapshot();raise exception 'Non-owner read backup';exception when insufficient_privilege then null;end;
 if exists(select 1 from public.knowledge_backup_runs) then raise exception 'Non-owner read backup records';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub',current_setting('universe.backup_owner'),true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('universe.backup_owner'),'session_id',current_setting('universe.backup_session'),'aal','aal1')::text,true);
set local role authenticated;
do $$ begin
 if not (public.backup_capabilities()->>'configured')::boolean then raise exception 'Owner cannot inspect backup configuration';end if;
 if public.backup_snapshot()::text not like '%PRIVATE-BACKUP-CONTENT%' then raise exception 'Owner cannot read private backup';end if;
end $$;
reset role;
insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at) values(gen_random_uuid(),current_setting('universe.backup_owner')::uuid,'totp','verified',now(),now());
set local role authenticated;
do $$ begin
 begin perform public.backup_snapshot();raise exception 'Owner bypassed MFA to read backup';exception when insufficient_privilege then null;end;
end $$;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('universe.backup_owner'),'session_id',current_setting('universe.backup_session'),'aal','aal2')::text,true);
set local role authenticated;
do $$ begin
 if public.backup_snapshot()::text not like '%PRIVATE-BACKUP-CONTENT%' then raise exception 'Verified MFA owner cannot read backup';end if;
 perform public.revoke_site_session(current_setting('universe.backup_session')::uuid);
 begin perform public.backup_snapshot();raise exception 'Revoked owner session read backup';exception when insufficient_privilege then null;end;
end $$;
reset role;
