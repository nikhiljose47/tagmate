-- One stored value per Indian state: 'KA', never 'Karnataka' / 'karnataka' / 'KA '.
-- Mirrors src/app/core/data/state-codes.ts: change both together.
--
-- Safe to apply before or after the app release: the app reads both forms, and the triggers
-- convert writes from old app versions and from ingestion. Regions outside India are untouched.

begin;

create table if not exists public.india_states (
  code text primary key check (code ~ '^[A-Z]{2}$'),
  name text not null unique,
  aliases text[] not null default '{}'
);
alter table public.india_states enable row level security;
revoke all on public.india_states from anon, authenticated;
grant select on public.india_states to anon, authenticated;
drop policy if exists india_states_read on public.india_states;
create policy india_states_read on public.india_states for select using (true);

insert into public.india_states (code, name, aliases) values
  ('AN', 'Andaman and Nicobar Islands', '{"Andaman and Nicobar"}'),
  ('AP', 'Andhra Pradesh', '{}'),
  ('AR', 'Arunachal Pradesh', '{}'),
  ('AS', 'Assam', '{}'),
  ('BR', 'Bihar', '{}'),
  ('CH', 'Chandigarh', '{}'),
  ('CG', 'Chhattisgarh', '{"CT","Chattisgarh"}'),
  ('DH', 'Dadra and Nagar Haveli and Daman and Diu', '{"Dadra and Nagar Haveli","Daman and Diu"}'),
  ('DL', 'Delhi', '{"New Delhi","NCT of Delhi","National Capital Territory of Delhi"}'),
  ('GA', 'Goa', '{}'),
  ('GJ', 'Gujarat', '{}'),
  ('HR', 'Haryana', '{}'),
  ('HP', 'Himachal Pradesh', '{}'),
  ('JK', 'Jammu and Kashmir', '{}'),
  ('JH', 'Jharkhand', '{}'),
  ('KA', 'Karnataka', '{}'),
  ('KL', 'Kerala', '{}'),
  ('LA', 'Ladakh', '{}'),
  ('LD', 'Lakshadweep', '{}'),
  ('MP', 'Madhya Pradesh', '{}'),
  ('MH', 'Maharashtra', '{}'),
  ('MN', 'Manipur', '{}'),
  ('ML', 'Meghalaya', '{}'),
  ('MZ', 'Mizoram', '{}'),
  ('NL', 'Nagaland', '{}'),
  ('OD', 'Odisha', '{"OR","Orissa"}'),
  ('PY', 'Puducherry', '{"Pondicherry"}'),
  ('PB', 'Punjab', '{}'),
  ('RJ', 'Rajasthan', '{}'),
  ('SK', 'Sikkim', '{}'),
  ('TN', 'Tamil Nadu', '{}'),
  ('TS', 'Telangana', '{"TG"}'),
  ('TR', 'Tripura', '{}'),
  ('UP', 'Uttar Pradesh', '{}'),
  ('UK', 'Uttarakhand', '{"UT","Uttaranchal"}'),
  ('WB', 'West Bengal', '{}')
on conflict (code) do update set name = excluded.name, aliases = excluded.aliases;

-- Unknown spellings are kept as they are, so nothing a user wrote is ever lost.
create or replace function public.canonical_state(p_state text, p_country text)
returns text language sql stable security definer set search_path = public as $$
  select case
    when lower(btrim(coalesce(p_country, ''))) not in ('', 'in', 'india', 'bharat') then p_state
    else coalesce(
      (select s.code from india_states s
        where lower(regexp_replace(replace(btrim(p_state), '&', ' and '), '\s+', ' ', 'g'))
          = any (select lower(x) from unnest(s.aliases || s.code || s.name) x)),
      p_state)
  end
$$;

create or replace function public.tags_canonical_state()
returns trigger language plpgsql set search_path = public as $$
begin
  new.state := canonical_state(new.state, new.country);
  return new;
end $$;

create or replace function public.users_canonical_state()
returns trigger language plpgsql set search_path = public as $$
begin
  new.home_state := canonical_state(new.home_state, new.home_country);
  return new;
end $$;

-- Existing rows. User triggers are off for this step only: renaming a state is not the user
-- moving home (30-day limit), and not an edit to the post.
alter table public.tags disable trigger user;
update public.tags set state = canonical_state(state, country)
  where state is distinct from canonical_state(state, country);
alter table public.tags enable trigger user;

alter table public.users disable trigger user;
update public.users set home_state = canonical_state(home_state, home_country)
  where home_state is distinct from canonical_state(home_state, home_country);
alter table public.users enable trigger user;

-- Named to run first ("a0"), so other triggers compare codes with codes.
drop trigger if exists a0_canonical_state on public.tags;
create trigger a0_canonical_state before insert or update of state, country on public.tags
  for each row execute function public.tags_canonical_state();
drop trigger if exists a0_canonical_state on public.users;
create trigger a0_canonical_state before insert or update of home_state, home_country on public.users
  for each row execute function public.users_canonical_state();

commit;

-- After applying, this lists Indian posts whose state is still not a known code:
-- select state, country, count(*) from public.tags
--  where country = 'India' and state is not null
--    and state not in (select code from public.india_states) group by 1, 2;
