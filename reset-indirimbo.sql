-- One-time reset in the Supabase SQL Editor. Only run when clearing Indirimbo.
-- Keeps the Global Admin, shared Auth directory, private bucket and schema.
begin;
lock table indirimbo.choirs, indirimbo.memberships, indirimbo.songs
  in access exclusive mode;

do $reset$
begin
  if not exists (
    select 1 from indirimbo.platform_admin a
    join auth.users u on u.id = a.user_id
    where lower(u.email) = 'admin@example.com'
      and u.email_confirmed_at is not null
  ) then
    raise exception 'Global Admin could not be verified. No changes made.';
  end if;
  if exists (select 1 from storage.objects where bucket_id = 'indirimbo-songs') then
    raise exception 'The Indirimbo bucket still contains uploads. No changes made.';
  end if;
end
$reset$;

delete from indirimbo.songs;
delete from indirimbo.memberships;
delete from indirimbo.choirs;

-- Delete only the two inventoried app aliases after removing memberships.
-- A constraint failure leaves the shared directory intact and reports the reason.
do $aliases$
begin
  delete from auth.users u
  where u.id in ('127673a3-1e38-41fc-a698-e3561e477c91',
                 '5d31f539-b0a5-43f4-bb30-e90442a2a061')
    and lower(u.email) like '%.indirimbo.invalid'
    and nullif(u.raw_user_meta_data->>'indirimbo_choir_name','') is not null
    and nullif(u.phone,'') is null
    and not exists (select from auth.identities i where i.user_id=u.id and i.provider <> 'email')
    and not exists (select from indirimbo.platform_admin a where a.user_id=u.id);
exception when others then
  raise warning 'Auth cleanup failed (%) %', sqlstate, sqlerrm;
end
$aliases$;

select (select count(*) from indirimbo.songs) as songs,
       (select count(*) from indirimbo.memberships) as memberships,
       (select count(*) from indirimbo.choirs) as choirs,
       (select count(*) from indirimbo.platform_admin) as global_admins,
       (select count(*) from auth.users where id in
         ('127673a3-1e38-41fc-a698-e3561e477c91',
          '5d31f539-b0a5-43f4-bb30-e90442a2a061')) as remaining_test_logins;
commit;
