begin;
drop index if exists indirimbo.one_choir_admin;
drop function if exists indirimbo.singer_accounts();
create function indirimbo.singer_accounts()
returns table(id uuid,email text,display_name text,active boolean,choir_id uuid,role text)
language sql stable security definer set search_path='' as $$
 select m.user_id,u.email::text,m.display_name,m.active,m.choir_id,m.role
 from indirimbo.memberships m join auth.users u on u.id=m.user_id
 where (indirimbo.is_platform_admin() or (m.user_id<>auth.uid() and indirimbo.can_manage_choir(m.choir_id::text))) and not exists(select from indirimbo.platform_admin a where a.user_id=m.user_id)
 order by m.active,u.email
$$;
create or replace function indirimbo.edit_singer(account_id uuid,new_name text,new_active boolean,new_choir uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not indirimbo.can_manage_choir(new_choir::text) or length(new_name)>100 then return false; end if;
 update indirimbo.memberships set display_name=trim(new_name),active=new_active,choir_id=new_choir
 where user_id=account_id
 and (role='singer' or choir_id=new_choir)
 and (indirimbo.is_platform_admin() or (user_id<>auth.uid() and choir_id=new_choir))
 and not exists(select from indirimbo.platform_admin a where a.user_id=account_id);
 return found;
end $$;
revoke execute on function indirimbo.my_choir(),indirimbo.singer_accounts(),indirimbo.edit_singer(uuid,text,boolean,uuid) from public,anon;
grant execute on function indirimbo.my_choir(),indirimbo.singer_accounts(),indirimbo.edit_singer(uuid,text,boolean,uuid) to authenticated;

create or replace function indirimbo.edit_member_role(
 account_id uuid,new_name text,new_active boolean,new_choir uuid,new_role text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not indirimbo.can_manage_choir(new_choir::text) or new_role is null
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
notify pgrst, 'reload schema';
commit;
