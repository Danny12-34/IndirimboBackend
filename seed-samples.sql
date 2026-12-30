-- Run in the Supabase SQL Editor. Sample singers are provisioned through
-- Supabase Auth separately. Never reassign existing members or grant roles.
begin;
create temporary table sample_song (
  n int primary key, choir text, title text, lyrics text
) on commit drop;
insert into sample_song values
  (1,'Sample 01 - Amahoro','Amahoro mu Mutima',E'Amahoro ature mu mutima\nDusangire ibyishimo uyu munsi.'),
  (2,'Sample 02 - Ibyiringiro','Ejo Hazaza',E'Dutere intambwe dufite ibyiringiro\nEjo hazaza tuhazamukana.'),
  (3,'Sample 03 - Umuseke','Mu Gitondo',E'Umuseke uratambitse ku misozi\nTuririmbane umutima ushima.'),
  (4,'Sample 04 - Ubumwe','Ijwi Rimwe',E'Amajwi yacu arahuye\nTuririmbire hamwe mu bumwe.'),
  (5,'Sample 05 - Ishimwe','Turagushima',E'Turagushima ku bw''uyu munsi\nTuragushima ku bw''urukundo.'),
  (6,'Sample 06 - Urukundo','Dukundane',E'Dufatane mu biganza\nDukundane uko turi.'),
  (7,'Sample 07 - Umucyo','Mu Mucyo',E'Umucyo urabagirana\nUkamurikira inzira yacu.'),
  (8,'Sample 08 - Impano','Impano Yacu',E'Ijwi ryacu ni impano\nTurikoreshe duhumuriza abandi.'),
  (9,'Sample 09 - Ibyishimo','Twishimane',E'Twishimane mu ndirimbo\nDuhimbaze uyu munsi mwiza.'),
  (10,'Sample 10 - Ubuntu','Tugirane Ubuntu',E'Tugirane ubuntu buri munsi\nDusangire ibyo dufite.');

insert into indirimbo.choirs(name)
select choir from sample_song order by n on conflict do nothing;

insert into indirimbo.songs(id,choir_id,title,artist,lyrics)
select ('38b5c673-723c-47a3-b14d-' || lpad(s.n::text,12,'0'))::uuid,
       c.id,s.title,c.name,s.lyrics
from sample_song s
join indirimbo.choirs c on c.name=s.choir
on conflict (id) do nothing;

do $check$
begin
 if (select count(*) from sample_song s
     join indirimbo.choirs c on c.name=s.choir
     join indirimbo.songs t on t.choir_id=c.id and t.title=s.title
       and t.id=('38b5c673-723c-47a3-b14d-' || lpad(s.n::text,12,'0'))::uuid) <> 10
 then raise exception 'Sample name or song ID conflict. No changes committed.';
 end if;
end $check$;
commit;

select (select count(*) from indirimbo.choirs) as choirs,
       (select count(*) from indirimbo.songs) as songs,
       (select count(*) from indirimbo.memberships) as memberships,
       (select count(*) from indirimbo.platform_admin) as platform_admin;
