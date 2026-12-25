-- Optional area for a post: a circle around lat/lng. Null means an ordinary pin.
-- Display only: feeds, nearby search and fetch_tags_in_bounds still use the centre point. That
-- function returns whole tags rows, so it includes the new column without being changed.
-- Existing posts, and state/national posts without a position, stay null and valid.
-- Apply before releasing the app version that lets people mark an area. Safe to re-run.
-- Rollback (loses saved areas): alter table public.tags drop column radius_m;

begin;

-- A nullable column without a default does not rewrite the table.
alter table public.tags add column if not exists radius_m integer;

alter table public.tags drop constraint if exists tags_radius_m_check;
alter table public.tags add constraint tags_radius_m_check
  check (radius_m is null
    or (radius_m between 50 and 2500 and lat is not null and lng is not null));

comment on column public.tags.radius_m is
  'Radius in metres (50-2500) of the area around lat/lng; null for a pin. Display only.';

commit;

-- Let the API see the column straight away.
notify pgrst, 'reload schema';
