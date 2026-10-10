-- Run inside a transaction; caller supplies BEGIN and always ROLLBACK.
select set_config('universe.v03_owner',gen_random_uuid()::text,true);
select set_config('universe.v03_other',gen_random_uuid()::text,true);
insert into auth.users(id,email,email_confirmed_at) values
(current_setting('universe.v03_owner')::uuid,'v03-owner@example.invalid',now()),
(current_setting('universe.v03_other')::uuid,'v03-other@example.invalid',now());
update app_private.owner_emails set email='v03-owner@example.invalid' where singleton;
select set_config('universe.v03_session',gen_random_uuid()::text,true);
insert into auth.sessions(id,user_id,created_at,updated_at) values(current_setting('universe.v03_session')::uuid,current_setting('universe.v03_owner')::uuid,now(),now());
insert into public.domains(id,slug,name,visibility,status) values
('v03-public','v03-public','Public','public','published'),('v03-private','v03-private','Private','private','published');
insert into public.nodes(id,slug,title,type,domain_id,status,visibility,body,metadata) values
('v03-pub','v03-pub','public needle v03','note','v03-public','published','public','[[v03-target]] ```[[v03-private-note]]```','{"importPath":"SECRET-PATH","custom":"safe"}'),
('v03-target','v03-target','target','concept','v03-public','published','public','target','{}'),
('v03-unlisted','v03-unlisted','unlisted needle v03','note','v03-public','published','unlisted','![asset](/api/media/v03-media)','{"importSnapshot":"SECRET-HASH"}'),
('v03-private-note','v03-private-note','private needle v03','note','v03-public','published','private','secret','{}'),
('v03-hidden','v03-hidden','hidden needle v03','note','v03-private','published','public','secret','{}');
insert into public.media(id,filename,object_path,mime_type,byte_size,visibility) values('v03-media','unlisted.png','v03-unlisted.png','image/png',10,'public');
insert into storage.objects(bucket_id,name) values('knowledge-media','v03-unlisted.png');
insert into public.knowledge_workspace(id,value) values('draft:v03-pub','{"entry":{"body":"PRIVATE-DRAFT"}}'),('curation','{"collections":[{"id":"v03-public-topic","title":"topic","visibility":"public","entryIds":["v03-pub","v03-unlisted","v03-private-note"]},{"id":"v03-private-topic","title":"SECRET-TOPIC","visibility":"private","entryIds":[]}],"domains":{}}');

set local role anon;
do $$ declare catalog jsonb; result jsonb; begin
 catalog:=public.universe_catalog();
 if catalog::text like '%SECRET-%' or catalog::text like '%PRIVATE-DRAFT%' then raise exception 'Catalog leaked internal content'; end if;
 if exists(select 1 from jsonb_array_elements(catalog->'entries') n where n->>'id' in('v03-unlisted','v03-private-note','v03-hidden') or n->>'body'<>'') then raise exception 'Catalog leaked hidden nodes or body'; end if;
 if not exists(select 1 from jsonb_array_elements(catalog->'entries') n where n->>'id'='v03-pub' and n->'wikiTargets' ? 'v03-target') then raise exception 'Wiki targets absent'; end if;
 if exists(select 1 from jsonb_array_elements(catalog->'presentation'->'collections') c where c->>'id'='v03-public-topic' and jsonb_array_length(c->'entryIds')<>1) then raise exception 'Collection leaked hidden members'; end if;
 result:=public.search_universe('{"q":"needle v03","limit":1,"page":1}');
 if (result->>'total')::int<>1 or jsonb_array_length(result->'items')<>1 then raise exception 'Search visibility or pagination wrong'; end if;
 if public.read_node_by_slug('v03-unlisted') is null or public.read_node_by_slug('v03-private-note') is not null or public.read_node_by_slug('v03-hidden') is not null then raise exception 'Direct reader visibility wrong'; end if;
 if public.read_node_by_slug('v03-unlisted')::text like '%SECRET-%' then raise exception 'Direct reader metadata leak'; end if;
 begin perform * from public.knowledge_workspace;raise exception 'Anon workspace SELECT granted';exception when insufficient_privilege then null;end;
 begin perform metadata from public.nodes;raise exception 'Anon raw metadata SELECT granted';exception when insufficient_privilege then null;end;
 if exists(select 1 from public.media where id='v03-media') then raise exception 'Unscoped media visible'; end if;
end $$;
select set_config('request.headers','{"x-universe-entry":"djAzLXVubGlzdGVk"}',true);
do $$ begin
 if not exists(select 1 from public.media where id='v03-media') then raise exception 'Scoped unlisted media unavailable';end if;
 if not exists(select 1 from storage.objects where name='v03-unlisted.png') then raise exception 'Scoped storage object unavailable';end if;
end $$;
select set_config('request.headers','{"x-universe-entry":"not-base64"}',true);
do $$ begin if exists(select 1 from public.media where id='v03-media') then raise exception 'Invalid scope accepted';end if;end $$;
reset role;
select set_config('request.jwt.claim.sub',current_setting('universe.v03_other'),true);
set local role authenticated;
do $$ begin
 if public.is_site_owner() then raise exception 'Ordinary user became owner'; end if;
 if exists(select 1 from public.knowledge_workspace) then raise exception 'Ordinary user saw workspace';end if;
 if exists(select 1 from public.nodes where id='v03-pub') then raise exception 'Ordinary user read raw metadata';end if;
 begin perform public.mutate_universe('[]',0);raise exception 'Ordinary user mutated';exception when insufficient_privilege then null;end;
end $$;
reset role;
select set_config('request.jwt.claim.sub',current_setting('universe.v03_owner'),true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('universe.v03_owner'),'session_id',current_setting('universe.v03_session'),'aal','aal1')::text,true);
set local role authenticated;
do $$ declare rev bigint; next_rev bigint; state jsonb;begin
 if not public.is_site_owner() then raise exception 'Owner rejected';end if;
 state:=public.universe_state();rev:=(state->>'revision')::bigint;
 if not exists(select 1 from jsonb_array_elements(state->'state'->'workspace') w where w->>'id'='draft:v03-pub') then raise exception 'Owner workspace snapshot missing';end if;
 next_rev:=public.mutate_universe(jsonb_build_array(jsonb_build_object('collection','workspace','id','learning:v03-test','value',jsonb_build_object('value',jsonb_build_object('status','learning','mastery',35),'version',1,'updatedAt',now()))),rev);
 if next_rev<>rev+1 or not exists(select 1 from public.knowledge_workspace where id='learning:v03-test' and value->>'mastery'='35') then raise exception 'Workspace transaction failed';end if;
 begin perform public.mutate_universe('[]',rev);raise exception 'Stale revision accepted';exception when sqlstate 'PT409' then null;end;
 if not exists(select 1 from public.nodes where id='v03-pub' and body like '[[v03-target]]%') then raise exception 'Workspace write modified live body';end if;
end $$;
reset role;
