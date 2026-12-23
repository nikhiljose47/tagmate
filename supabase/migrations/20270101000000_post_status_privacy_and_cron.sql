-- Post status, draft privacy, map index and cron clean-up. Safe to re-run.
--   1. tags.current_status + post_status_history: "End post", "Mark sold/full"
--      and status changes had nowhere to save in the live database.
--   2. Drafts and scheduled posts are hidden from logged-out visitors too, and
--      from the map query (which bypasses row level security).
--   3. Index for the map query, so it stays fast as posts grow.
--   4. Records the cron changes made by hand on 2026-12-23.

begin;

-- ── 1. Post status ─────────────────────────────────────────────────────────
alter table public.tags
  add column if not exists current_status text not null default 'active',
  add column if not exists status_updated_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tags_current_status_check' and conrelid = 'public.tags'::regclass
  ) then
    alter table public.tags add constraint tags_current_status_check
      check (current_status in ('active', 'resolved', 'cancelled', 'closed'));
  end if;
end $$;

create table if not exists public.post_status_history (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.tags(id) on delete cascade,
  actor_id text references public.users(uid) on delete set null,
  status text not null check (status in ('active', 'resolved', 'cancelled', 'closed')),
  note text check (char_length(note) <= 250),
  created_at timestamptz not null default now()
);
create index if not exists post_status_history_post_idx
  on public.post_status_history (post_id, created_at desc);
create index if not exists post_status_history_actor_idx
  on public.post_status_history (actor_id);

alter table public.post_status_history enable row level security;
revoke all on public.post_status_history from anon, authenticated;
grant select on public.post_status_history to anon, authenticated;
-- id and created_at always come from the server.
grant insert (post_id, actor_id, status, note) on public.post_status_history to authenticated;

-- Readable wherever the post itself is readable (tags' own policies apply).
drop policy if exists "status history follows the post" on public.post_status_history;
create policy "status history follows the post" on public.post_status_history
  for select to anon, authenticated
  using (exists (select 1 from public.tags t where t.id = post_id));

-- Only the post's author or an admin can change its status, as themselves.
drop policy if exists "author or admin sets status" on public.post_status_history;
create policy "author or admin sets status" on public.post_status_history
  for insert to authenticated
  with check (
    actor_id = (select auth.uid())::text
    and (
      (select public.is_admin())
      or exists (
        select 1 from public.tags t
        where t.id = post_id and t.user_id = (select auth.uid())::text
      )
    )
  );

-- Copies each new status onto the post. Runs as owner so admins can end posts
-- they did not write; the insert policy above has already checked permission.
create or replace function public.apply_post_status()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.tags
    set current_status = new.status, status_updated_at = new.created_at
    where id = new.post_id;
  return null;
end;
$$;
revoke all on function public.apply_post_status() from public, anon, authenticated;

drop trigger if exists apply_post_status on public.post_status_history;
create trigger apply_post_status after insert on public.post_status_history
  for each row execute function public.apply_post_status();

-- ── 2. Draft privacy ───────────────────────────────────────────────────────
-- Previously limited to `authenticated`, which left logged-out visitors out.
drop policy if exists "drafts and scheduled posts stay private" on public.tags;
create policy "drafts and scheduled posts stay private" on public.tags
  as restrictive for select to public
  using (publish_status = 'published' or user_id = (select auth.uid())::text);

-- ── 3. Map query ───────────────────────────────────────────────────────────
-- Skipped where PostGIS is absent (tests).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'postgis') then
    -- The query filters on location::geometry, which the existing geography
    -- index cannot serve.
    execute 'create index if not exists tags_location_geom_gist
      on public.tags using gist ((location::geometry))';
    execute $fn$
      create or replace function public.fetch_tags_in_bounds(
        min_lng double precision, min_lat double precision,
        max_lng double precision, max_lat double precision
      )
      returns setof public.tags
      language sql
      stable
      security definer
      set search_path = public, pg_temp
      as $body$
        select * from public.tags
        where publish_status = 'published'
          and st_within(location::geometry, st_makeenvelope(min_lng, min_lat, max_lng, max_lat, 4326))
        order by created_at desc limit 500;
      $body$
    $fn$;
  end if;
end $$;

-- ── 4. Cron jobs (18:30 UTC = midnight IST) ────────────────────────────────
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    -- Failed on every run; the app hides expired posts by time on its own.
    perform cron.unschedule(jobid) from cron.job
      where jobname in ('expire-tagmate-posts', 'delete-expired-hot-now-posts');

    perform cron.alter_job(job_id := jobid, schedule := '30 18 * * *') from cron.job
      where jobname in ('delete-expired-hot-now-tags', 'expire-oauth-states');

    -- Paused by the owner: permanently deletes old posts. Resume deliberately.
    perform cron.alter_job(job_id := jobid, active := false) from cron.job
      where jobname = 'cleanup-expired-content';

    -- Existed only in the live database until now.
    if not exists (select 1 from cron.job where jobname = 'publish-scheduled-tagmate-posts') then
      perform cron.schedule('publish-scheduled-tagmate-posts', '*/5 * * * *', $job$
        update public.tags
        set publish_status = 'published', published_at = now(), scheduled_for = null
        where publish_status = 'scheduled' and scheduled_for <= now()
      $job$);
    end if;
  end if;
end $$;

commit;

-- Let the API see the new column and table straight away.
notify pgrst, 'reload schema';
