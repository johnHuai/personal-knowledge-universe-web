-- Run against the target project using a database administrator connection.
-- Every fixture, temporary user, owner configuration change and mutation rolls back.
begin;
select set_config('universe.rls_owner',gen_random_uuid()::text,true);
select set_config('universe.rls_other',gen_random_uuid()::text,true);
insert into auth.users(id,email,email_confirmed_at)
values(current_setting('universe.rls_owner')::uuid,'rls-owner@example.invalid',now()),
(current_setting('universe.rls_other')::uuid,'rls-other@example.invalid',now());
update app_private.owner_emails set email='rls-owner@example.invalid' where singleton;
insert into public.domains(id,slug,name,visibility,status) values
('rls-public','rls-public','RLS public','public','published'),
('rls-private','rls-private','RLS private','private','published');
insert into public.domains(id,slug,name,parent_id,visibility,status)
values('rls-child','rls-child','RLS child','rls-private','public','published');
insert into public.nodes(id,slug,title,type,domain_id,status,visibility) values
('rls-node-public','rls-node-public','Public fixture','note','rls-public','published','public'),
('rls-node-private','rls-node-private','Private fixture','note','rls-public','published','private'),
('rls-node-unlisted','rls-node-unlisted','Unlisted fixture','note','rls-public','published','unlisted'),
('rls-node-draft','rls-node-draft','Draft fixture','note','rls-public','draft','public'),
('rls-node-hidden','rls-node-hidden','Hidden ancestry','note','rls-child','published','public');
insert into public.relations(id,source_id,target_id,type) values
('rls-relation','rls-node-public','rls-node-private','related');
insert into public.roadmaps(id,title,domain_id,visibility)
values('rls-roadmap','RLS roadmap','rls-public','public');
insert into public.roadmap_nodes(id,roadmap_id,node_id,title)
values('rls-step-private','rls-roadmap','rls-node-private','Private step');
insert into public.media(id,filename,object_path,mime_type,byte_size,visibility) values
('rls-image-visible','visible.png','rls-visible.png','image/png',10,'public'),
('rls-image-hidden','hidden.png','rls-hidden.png','image/png',10,'public');
update public.nodes set body='![image](/api/media/rls-image-visible)' where id='rls-node-public';
update public.nodes set body='![image](/api/media/rls-image-hidden)' where id='rls-node-private';
insert into storage.objects(bucket_id,name) values
('knowledge-media','rls-visible.png'),('knowledge-media','rls-hidden.png');

set local role anon;
do $$ declare state jsonb; begin
  if (select count(*) from public.domains where id like 'rls-%')<>1 then raise exception 'anon domain ancestry leak'; end if;
  if (select count(*) from public.nodes where id like 'rls-%')<>1 then raise exception 'anon node visibility leak'; end if;
  if exists(select 1 from public.relations where id='rls-relation') then raise exception 'relation leak'; end if;
  if exists(select 1 from public.roadmap_nodes where id='rls-step-private') then raise exception 'roadmap private step leak'; end if;
  if public.read_node_by_slug('rls-node-unlisted')->>'id' is distinct from 'rls-node-unlisted' then raise exception 'unlisted lookup unavailable'; end if;
  if public.read_node_by_slug('rls-node-private') is not null or public.read_node_by_slug('rls-node-draft') is not null or public.read_node_by_slug('rls-node-hidden') is not null then raise exception 'direct read leak'; end if;
  state:=public.universe_state()->'state';
  if exists(select 1 from jsonb_array_elements(state->'entries') n where n->>'id' in ('rls-node-private','rls-node-unlisted','rls-node-draft','rls-node-hidden')) then raise exception 'state RPC leak'; end if;
  if (select count(*) from public.media where id like 'rls-%')<>1 then raise exception 'media metadata leak'; end if;
  if (select count(*) from storage.objects where name like 'rls-%')<>1 then raise exception 'private object listing leak'; end if;
  begin insert into public.domains(id,slug,name) values('rls-unauthorized','rls-unauthorized','No'); raise exception 'anonymous wrote data'; exception when insufficient_privilege then null; end;
  begin perform public.mutate_universe('[]',0); raise exception 'anonymous invoked writer'; exception when insufficient_privilege then null; end;
end $$;

reset role;
select set_config('request.jwt.claim.sub',current_setting('universe.rls_other'),true);
set local role authenticated;
do $$ begin
  if public.is_site_owner() then raise exception 'ordinary user became owner'; end if;
  if (select count(*) from public.nodes where id like 'rls-%')<>1 then raise exception 'ordinary authenticated user leak'; end if;
  begin insert into public.domains(id,slug,name) values('rls-unauthorized','rls-unauthorized','No'); raise exception 'ordinary account wrote'; exception when insufficient_privilege then null; end;
  begin perform public.mutate_universe('[]',0); raise exception 'ordinary account invoked writer'; exception when insufficient_privilege then null; end;
end $$;

reset role;
select set_config('request.jwt.claim.sub',current_setting('universe.rls_owner'),true);
set local role authenticated;
do $$ declare rev bigint; changed bigint; state jsonb; note jsonb; begin
  if not public.is_site_owner() then raise exception 'verified owner rejected'; end if;
  if (select count(*) from public.nodes where id like 'rls-%')<>5 then raise exception 'owner cannot manage all nodes'; end if;
  state:=public.universe_state(); rev:=(state->>'revision')::bigint;
  changed:=public.mutate_universe(jsonb_build_array(jsonb_build_object('collection','domains','id','rls-created','value',jsonb_build_object('id','rls-created','slug','rls-created','name','新增领域','englishName','','description','','color','#8899aa','icon','orbit','parentId',null,'sortOrder',0,'visibility','private','template','mathematics'))),rev);
  if changed<=rev or not exists(select 1 from public.domains where id='rls-created') then raise exception 'owner mutation failed'; end if;
  begin perform public.mutate_universe('[]',rev); raise exception 'stale edit overwrote state'; exception when sqlstate 'PT409' then null; end;
  select value into note from jsonb_array_elements(state->'state'->'entries') where value->>'id'='rls-node-public';
  note:=note || jsonb_build_object('id','rls-created-note','slug','rls-created-note','title','事务保存测试','domainId','rls-created','tags',jsonb_build_array('rls-tag'),'status','draft','visibility','private','metadata',jsonb_build_object('importSource','RLS fixture','importPath','Geometry/Note.md'));
  rev:=public.mutate_universe(jsonb_build_array(
    jsonb_build_object('collection','entries','id','rls-created-note','value',note),
    jsonb_build_object('collection','roadmaps','id','rls-created-roadmap','value',jsonb_build_object('title','新路线','description','','domainId','rls-created','visibility','private','steps',jsonb_build_array(jsonb_build_object('id','same-step-id','title','阅读新笔记','entryId','rls-created-note','completed',true)))),
    jsonb_build_object('collection','roadmaps','id','rls-created-roadmap-2','value',jsonb_build_object('title','另一条路线','description','','domainId','rls-created','visibility','private','steps',jsonb_build_array(jsonb_build_object('id','same-step-id','title','复习','entryId','rls-created-note','completed',false)))),
    jsonb_build_object('collection','relations','id','rls-created-relation','value',jsonb_build_object('sourceId','rls-created-note','targetId','rls-node-public','type','related'))
  ),changed);
  if not exists(select 1 from public.node_tags nt join public.tags t on t.id=nt.tag_id where nt.node_id='rls-created-note' and t.name='rls-tag') then raise exception 'tag transaction failed'; end if;
  if (select count(*) from public.roadmap_nodes where id='same-step-id')<>2 then raise exception 'route step identifiers conflict'; end if;
  if not exists(select 1 from public.relations where id='rls-created-relation') then raise exception 'relation transaction failed'; end if;
  perform public.mutate_universe(jsonb_build_array(jsonb_build_object('collection','entries','id','rls-created-note','value',null)),rev);
  if exists(select 1 from public.relations where id='rls-created-relation') or exists(select 1 from public.roadmap_nodes where node_id='rls-created-note') then raise exception 'deletion left a dangling reference'; end if;
  if (select count(*) from public.roadmap_nodes where id='same-step-id')<>2 then raise exception 'node deletion lost roadmap step titles'; end if;
  begin update public.domains set parent_id='rls-child' where id='rls-private'; raise exception using errcode='PT500',message='cycle accepted'; exception when raise_exception then null; end;
end $$;

reset role;
update auth.users set email_confirmed_at=null where id=current_setting('universe.rls_owner')::uuid;
set local role authenticated;
do $$ begin if public.is_site_owner() then raise exception 'unconfirmed email became owner'; end if; end $$;
reset role;
rollback;
select 'PASS: anonymous/authenticated/owner, confirmed email, private ancestry, unlisted, graph, roadmap, media Storage, atomic mutations and stale-write rejection; all fixtures rolled back' as result;
