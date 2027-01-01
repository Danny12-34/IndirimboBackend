begin;
create schema if not exists indirimbo;
revoke all on schema indirimbo from public,anon,authenticated;
grant usage on schema indirimbo to authenticated;

create table if not exists indirimbo.songs (
 id uuid primary key default gen_random_uuid(),
 title text not null check(length(trim(title))>0),
 artist text not null default '',
 lyrics text not null default '',
 document text, audio text,
 created_at timestamptz default now(),
 check(length(trim(lyrics))>0 or document is not null or audio is not null)
);
alter table indirimbo.songs enable row level security;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('indirimbo-songs','indirimbo-songs',false, 26214400,array['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','audio/mpeg','audio/wav','audio/mp4','audio/ogg','application/json'])
on conflict(id) do nothing;
do $guard$ begin
 if exists(select from storage.buckets where id='indirimbo-songs' and public) then raise exception 'Indirimbo needs a private bucket'; end if;
end $guard$;

create table if not exists indirimbo.choirs (
 id uuid primary key default gen_random_uuid(),
 name text not null check(length(trim(name)) between 1 and 100)
);
create table if not exists indirimbo.memberships (
 user_id uuid primary key references auth.users(id) on delete cascade,
 choir_id uuid not null references indirimbo.choirs(id),
 role text not null default 'singer' check(role in ('singer','choir_admin')),
 active boolean not null default false,
 display_name text not null default ''
);
alter table indirimbo.choirs enable row level security;
alter table indirimbo.memberships enable row level security;
revoke all on indirimbo.choirs, indirimbo.memberships from public, anon, authenticated;
grant select on indirimbo.memberships to authenticated;
drop policy if exists own_membership on indirimbo.memberships;
create policy own_membership on indirimbo.memberships for select to authenticated
 using(user_id = (select auth.uid()));


-- Resolve duplicate names before upgrading. Never merge private libraries.
create unique index if not exists choir_name_key on indirimbo.choirs(lower(trim(name)));

-- A single verified identity is bound by the database owner, never by a signup.
create table if not exists indirimbo.platform_admin (
 singleton boolean primary key default true check(singleton),
 user_id uuid unique not null references auth.users(id) on delete cascade
);
alter table indirimbo.platform_admin enable row level security;
revoke all on indirimbo.platform_admin from public,anon,authenticated;
create or replace function indirimbo.is_platform_admin() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select from indirimbo.platform_admin a join auth.users u on u.id=a.user_id
 where u.id=auth.uid() and lower(u.email)='admin@example.com' and u.email_confirmed_at is not null)
$$;
revoke execute on function indirimbo.is_platform_admin() from public,anon;
grant execute on function indirimbo.is_platform_admin() to authenticated;
grant select,insert on indirimbo.choirs to authenticated;
drop policy if exists platform_choirs on indirimbo.choirs;
create policy platform_choirs on indirimbo.choirs for all to authenticated
 using((select indirimbo.is_platform_admin())) with check((select indirimbo.is_platform_admin()));

-- Each choir grants the first registration once, even if its admin is later suspended.
alter table indirimbo.choirs add column if not exists admin_assigned boolean not null default false;
alter table indirimbo.memberships drop constraint if exists memberships_role_check;
alter table indirimbo.memberships add constraint memberships_role_check check(role in ('singer','choir_admin'));
create unique index if not exists one_choir_admin on indirimbo.memberships(choir_id) where role='choir_admin';

-- Older memberships have no registration timestamp. Use Auth creation time.
with first_members as (
 select distinct on (m.choir_id) m.user_id
 from indirimbo.memberships m
 join indirimbo.choirs c on c.id=m.choir_id
 join auth.users u on u.id=m.user_id
 where not c.admin_assigned
 and not exists(select from indirimbo.platform_admin p where p.user_id=m.user_id)
 and not exists(select from indirimbo.memberships x where x.choir_id=c.id and x.role='choir_admin')
 order by m.choir_id,u.created_at,m.user_id
)
update indirimbo.memberships set role='choir_admin',active=true
where user_id in (select user_id from first_members);
update indirimbo.choirs c set admin_assigned=true where not admin_assigned and exists(
 select from indirimbo.memberships m where m.choir_id=c.id and m.role='choir_admin');

create or replace function indirimbo.can_manage_choir(target text) returns boolean
language sql stable security definer set search_path='' as $$
 select indirimbo.is_platform_admin() or exists(
   select from indirimbo.memberships m where m.user_id=auth.uid()
   and m.active and m.role='choir_admin' and m.choir_id::text=target)
$$;
revoke execute on function indirimbo.can_manage_choir(text) from public,anon;
grant execute on function indirimbo.can_manage_choir(text) to authenticated;

create or replace function indirimbo.register_choir_account() returns trigger
language plpgsql security definer set search_path='' as $$
declare
 requested text := trim(new.raw_user_meta_data->>'indirimbo_choir_name');
 target uuid;
 is_first boolean;
begin
 if new.email_confirmed_at is null or requested is null or requested='' or length(requested)>100 then return new; end if;
 if tg_op='UPDATE' and old.email_confirmed_at is not null then return new; end if;
 if lower(new.email)='admin@example.com' then return new; end if;
 if exists(select from indirimbo.memberships where user_id=new.id) then return new; end if;
 insert into indirimbo.choirs(name) values(requested)
 on conflict do nothing returning id into target;
 if target is null then
   select id into strict target from indirimbo.choirs where lower(trim(name))=lower(requested);
 end if;
 -- Concurrent signups contend for one row. Only the first update succeeds.
 update indirimbo.choirs set admin_assigned=true where id=target and not admin_assigned;
 is_first := found;
 insert into indirimbo.memberships(user_id,choir_id,role,active)
 values(new.id,target,case when is_first then 'choir_admin' else 'singer' end,is_first);
 return new;
end $$;
revoke execute on function indirimbo.register_choir_account() from public,anon,authenticated;
drop trigger if exists indirimbo_register_choir_account on auth.users;
create trigger indirimbo_register_choir_account after insert or update of email_confirmed_at on auth.users
 for each row execute function indirimbo.register_choir_account();


create or replace function indirimbo.my_choir() returns table(id uuid,name text,role text,display_name text)
language sql stable security definer set search_path='' as $$
 select null::uuid,'All choirs'::text,'admin'::text,''::text where indirimbo.is_platform_admin()
 union all
 select c.id,c.name,case when m.active then m.role else 'inactive' end,m.display_name
 from indirimbo.memberships m join indirimbo.choirs c on c.id=m.choir_id
 where m.user_id=auth.uid() and not indirimbo.is_platform_admin()
$$;
drop function if exists indirimbo.singer_accounts();
create function indirimbo.singer_accounts()
returns table(id uuid,email text,display_name text,active boolean,choir_id uuid,role text)
language sql stable security definer set search_path='' as $$
 select m.user_id,u.email::text,m.display_name,m.active,m.choir_id,m.role
 from indirimbo.memberships m join auth.users u on u.id=m.user_id
 where (indirimbo.is_platform_admin() or (m.role='singer' and indirimbo.can_manage_choir(m.choir_id::text))) and not exists(select from indirimbo.platform_admin a where a.user_id=m.user_id)
 order by m.active,u.email
$$;
create or replace function indirimbo.edit_singer(account_id uuid,new_name text,new_active boolean,new_choir uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not indirimbo.can_manage_choir(new_choir::text) or length(new_name)>100 then return false; end if;
 update indirimbo.memberships set display_name=trim(new_name),active=new_active,choir_id=new_choir
 where user_id=account_id
 and (role='singer' or choir_id=new_choir)
 and (indirimbo.is_platform_admin() or (role='singer' and choir_id=new_choir))
 and not exists(select from indirimbo.platform_admin a where a.user_id=account_id);
 return found;
end $$;
revoke execute on function indirimbo.my_choir(),indirimbo.singer_accounts(),indirimbo.edit_singer(uuid,text,boolean,uuid) from public,anon;
grant execute on function indirimbo.my_choir(),indirimbo.singer_accounts(),indirimbo.edit_singer(uuid,text,boolean,uuid) to authenticated;

create or replace function indirimbo.edit_member_role(
 account_id uuid,new_name text,new_active boolean,new_choir uuid,new_role text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not indirimbo.is_platform_admin() or new_role is null
    or new_role not in ('singer','choir_admin') then return false; end if;
 if not indirimbo.edit_singer(account_id,new_name,new_active,new_choir) then return false; end if;
 if new_role='choir_admin' then
   update indirimbo.choirs set admin_assigned=true where id=new_choir and not admin_assigned;
 end if;
 update indirimbo.memberships set role=new_role where user_id=account_id;
 return found;
end $$;
revoke execute on function indirimbo.edit_member_role(uuid,text,boolean,uuid,text) from public,anon;
grant execute on function indirimbo.edit_member_role(uuid,text,boolean,uuid,text) to authenticated;

alter table indirimbo.songs add column if not exists choir_id uuid not null references indirimbo.choirs(id);
create index if not exists songs_by_choir on indirimbo.songs(choir_id,created_at desc);
revoke all on indirimbo.songs from public,anon,authenticated;
grant select,insert,delete on indirimbo.songs to authenticated;
-- Check both the immutable owner ID and legacy free-text choir labels.
create or replace function indirimbo.singer_can_read(owner_id uuid,credit text)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from indirimbo.memberships m join indirimbo.choirs c on c.id=m.choir_id
 where m.user_id=auth.uid() and m.active and m.choir_id=owner_id
 and (trim(credit)='' or lower(trim(credit))=lower(trim(c.name))))
$$;
revoke execute on function indirimbo.singer_can_read(uuid,text) from public,anon;
grant execute on function indirimbo.singer_can_read(uuid,text) to authenticated;
drop policy if exists choir_read on indirimbo.songs;
create policy choir_read on indirimbo.songs for select to authenticated
 using(indirimbo.singer_can_read(choir_id,artist));
drop policy if exists choir_manage on indirimbo.songs;
create policy choir_manage on indirimbo.songs for all to authenticated
 using(indirimbo.can_manage_choir(choir_id::text)) with check(indirimbo.can_manage_choir(choir_id::text));
drop policy if exists indirimbo_files_read on storage.objects;
create policy indirimbo_files_read on storage.objects for select to authenticated
 using(bucket_id='indirimbo-songs' and storage.extension(name) in ('mp3','m4a','wav','ogg','json')
 and exists (
   select from indirimbo.songs s where s.choir_id::text=split_part(objects.name,'/',1)
   and (objects.name=s.choir_id::text||'/'||s.audio
     or objects.name=s.choir_id::text||'/'||regexp_replace(s.document,'[.][^.]+$','.json'))
 ));
drop policy if exists indirimbo_files_manage on storage.objects;
create policy indirimbo_files_manage on storage.objects for all to authenticated
 using(bucket_id='indirimbo-songs' and indirimbo.can_manage_choir(split_part(objects.name,'/',1)))
 with check(bucket_id='indirimbo-songs' and indirimbo.can_manage_choir(split_part(objects.name,'/',1)));

-- Other apps may grant broad storage access. Limit those grants for this bucket only.
drop policy if exists indirimbo_anon_guard on storage.objects;
create policy indirimbo_anon_guard on storage.objects as restrictive for all to anon
 using(bucket_id <> 'indirimbo-songs') with check(bucket_id <> 'indirimbo-songs');
drop policy if exists indirimbo_read_guard on storage.objects;
create policy indirimbo_read_guard on storage.objects as restrictive for select to authenticated
 using(bucket_id <> 'indirimbo-songs' or indirimbo.can_manage_choir(split_part(objects.name,'/',1)) or
  (storage.extension(name) in ('mp3','m4a','wav','ogg','json') and exists(
   select from indirimbo.songs s where objects.name=s.choir_id::text||'/'||s.audio
    or objects.name=s.choir_id::text||'/'||regexp_replace(s.document,'[.][^.]+$','.json')
  )));
drop policy if exists indirimbo_insert_guard on storage.objects;
create policy indirimbo_insert_guard on storage.objects as restrictive for insert to authenticated
 with check(bucket_id <> 'indirimbo-songs' or indirimbo.can_manage_choir(split_part(objects.name,'/',1)));
drop policy if exists indirimbo_update_guard on storage.objects;
create policy indirimbo_update_guard on storage.objects as restrictive for update to authenticated
 using(bucket_id <> 'indirimbo-songs' or indirimbo.can_manage_choir(split_part(objects.name,'/',1)))
 with check(bucket_id <> 'indirimbo-songs' or indirimbo.can_manage_choir(split_part(objects.name,'/',1)));
drop policy if exists indirimbo_delete_guard on storage.objects;
create policy indirimbo_delete_guard on storage.objects as restrictive for delete to authenticated
 using(bucket_id <> 'indirimbo-songs' or indirimbo.can_manage_choir(split_part(objects.name,'/',1)));
notify pgrst, 'reload schema';
commit;
