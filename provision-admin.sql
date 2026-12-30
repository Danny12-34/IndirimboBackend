-- Run as database owner only after verifying ownership of this Auth account.
do $$
declare target uuid;
begin
 select id into strict target from auth.users
 where lower(email)='admin@example.com' and email_confirmed_at is not null;
 insert into indirimbo.platform_admin(user_id) values(target)
 on conflict(singleton) do update set user_id=excluded.user_id;
 delete from indirimbo.memberships where user_id=target;
end $$;
