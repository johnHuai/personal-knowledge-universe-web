-- Execute after supabase-v03.sql in one BEGIN/ROLLBACK transaction.
insert into public.knowledge_workspace(id,value) values
('aliases:entries:v03-pub','[{"slug":"v04-old-address","name":"Old Bilingual","public":true}]'),
('aliases:entries:v03-private-note','[{"slug":"v04-private-address","name":"PRIVATE-ALIAS","public":true}]'),
('site','{"home":{"title":"v04 custom home","domainIds":["v03-public","v03-private"]},"symbols":[{"id":"open","symbol":"x","meaning":"variable","domainId":"v03-public"},{"id":"secret","symbol":"PRIVATE-SYMBOL","domainId":"v03-private"}]}');
update public.nodes set metadata=metadata||'{"aliases":"流形,manifold","citationKey":"v04-ref","pdfUrl":"/api/media/v04-pdf#page=7"}' where id='v03-target';
update public.nodes set body=body||' [@v04-ref, p. 7] [[Old Bilingual]]' where id='v03-pub';
insert into public.media(id,filename,object_path,mime_type,byte_size,visibility) values('v04-pdf','test.pdf','v04.pdf','application/pdf',12,'public');
set local role anon;
do $$ declare catalog jsonb; begin
 catalog:=public.universe_catalog();
 if catalog->'site'->'home'->>'title'<>'v04 custom home' then raise exception 'custom site missing';end if;
 if catalog::text like '%PRIVATE-ALIAS%' or catalog::text like '%PRIVATE-SYMBOL%' then raise exception 'private alias/symbol leak';end if;
 if public.read_node_by_slug('v04-old-address')->>'id'<>'v03-pub' then raise exception 'old address unresolved';end if;
 if public.read_node_by_slug('v04-private-address') is not null then raise exception 'private old address leak';end if;
 if (public.search_universe('{"q":"流形","domain":"v03-public"}')->>'total')::int<>1 then raise exception 'bilingual alias search failed';end if;
 if (public.search_universe('{"q":"Old Bilingual"}')->>'total')::int<>1 then raise exception 'historic alias search failed';end if;
 if not exists(select 1 from public.media where id='v04-pdf') then raise exception 'public PDF inaccessible';end if;
 if not exists(select 1 from jsonb_array_elements(catalog->'entries') n where n->>'id'='v03-pub' and n->'wikiTargets' ? '@v04-ref') then raise exception 'citation backlink missing';end if;
end $$;
reset role;
insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at) values(gen_random_uuid(),current_setting('universe.v03_owner')::uuid,'totp','verified',now(),now());
set local role authenticated;
do $$ begin
 if not public.is_site_owner_identity() then raise exception 'owner identity blocked before MFA';end if;
 if public.is_site_owner() then raise exception 'MFA bypass accepted aal1';end if;
 if exists(select 1 from public.knowledge_workspace) then raise exception 'MFA bypass read workspace';end if;
 begin perform public.mutate_universe('[]',0);raise exception 'MFA bypass wrote';exception when insufficient_privilege then null;end;
end $$;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('universe.v03_owner'),'session_id',current_setting('universe.v03_session'),'aal','aal2')::text,true);
set local role authenticated;
do $$ begin
 if not public.is_site_owner() then raise exception 'aal2 owner blocked';end if;
 if jsonb_array_length(public.site_sessions())<>1 then raise exception 'session list wrong';end if;
 perform public.revoke_site_session(current_setting('universe.v03_session')::uuid);
 if public.is_site_owner() or public.is_site_owner_identity() then raise exception 'revoked session accepted';end if;
 if exists(select 1 from public.knowledge_workspace) then raise exception 'revoked session read workspace';end if;
end $$;
reset role;
