-- Withdrawal that really hides a post, and audited source-rights decisions.
--   1. Withdrawing only shortened expires_in, but an event with an end time stays live until that
--      time, so it remained in the feed, map and sitemap. A withdrawn post now becomes a draft:
--      hidden by row level security everywhere, its link answers 404, and nothing is deleted.
--   2. set_ingest_source_rights(): an admin allows or blocks a source, with written evidence.
--   3. ingest_source_events: every change to a source's rights is recorded, whoever makes it.
--   4. Registers the four newer adapters, switched off and not allowed.
-- Safe to re-run. Rollback: undo one withdrawal with
--   update public.tags set publish_status = 'published' where id = '<tag id>';

begin;

-- ── 1. Withdrawal ──────────────────────────────────────────────────────────
create or replace function public.withdraw_ingested_item(p_item_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_item public.ingested_items;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'a reason is required' using errcode = '22023';
  end if;
  select * into v_item from public.ingested_items where id = p_item_id for update;
  if not found or v_item.review_status <> 'approved' then
    raise exception 'item not published' using errcode = '22023';
  end if;
  update public.tags set publish_status = 'draft' where id = v_item.tag_id;
  update public.ingested_items set review_status = 'withdrawn', withdrawn_at = now(), updated_at = now(),
    rejection_reason = left(btrim(p_reason), 1000) where id = p_item_id;
  insert into public.ingest_publication_events (item_id, tag_id, action, method, actor, revision, reason)
    values (p_item_id, v_item.tag_id, 'withdrawn', 'manual', auth.uid(), v_item.revision, left(btrim(p_reason), 1000))
    on conflict do nothing;
end $$;
revoke all on function public.withdraw_ingested_item(uuid, text) from public, anon;
grant execute on function public.withdraw_ingested_item(uuid, text) to authenticated;

-- Same rules as 20261229000000; only the way the post is hidden changes.
create or replace function public.ingest_mark_missing(p_source text, p_present text[], p_run_id uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare r record; v_n integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.ingested_items set missed_runs = 0
    where source = p_source and missed_runs > 0 and external_id = any (p_present);
  for r in
    select id, review_status, tag_id, revision from public.ingested_items
    where source = p_source and review_status in ('pending', 'approved')
      and expires_at > now()
      and nullif(normalized->>'event_start', '')::timestamptz > now() + interval '1 hour'
      and external_id <> all (p_present)
    for update
  loop
    update public.ingested_items set missed_runs = missed_runs + 1 where id = r.id;
    if (select missed_runs from public.ingested_items where id = r.id) >= 2 then
      update public.tags set publish_status = 'draft' where id = r.tag_id;
      update public.ingested_items set review_status = 'withdrawn', withdrawn_at = now(), updated_at = now(),
        rejection_reason = 'source no longer lists this item (2 consecutive complete reads)' where id = r.id;
      insert into public.ingest_publication_events (item_id, tag_id, action, method, revision, run_id, reason)
        values (r.id, r.tag_id, 'withdrawn', 'system', r.revision, p_run_id, 'source cancellation/removal')
        on conflict do nothing;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;
revoke all on function public.ingest_mark_missing(text, text[], uuid) from public, anon, authenticated;
grant execute on function public.ingest_mark_missing(text, text[], uuid) to service_role;

-- Items withdrawn before this fix may still be showing.
update public.tags t set publish_status = 'draft'
  from public.ingested_items i
  where i.tag_id = t.id and i.review_status = 'withdrawn' and t.publish_status = 'published';

-- ── 2. Audit trail ─────────────────────────────────────────────────────────
create table if not exists public.ingest_source_events (
  id bigint generated always as identity primary key,
  source_key text not null,
  actor uuid,
  before jsonb,
  after jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists ingest_source_events_source_idx
  on public.ingest_source_events (source_key, created_at desc);
alter table public.ingest_source_events enable row level security;
revoke all on public.ingest_source_events from anon, authenticated;
grant select on public.ingest_source_events to authenticated;
drop policy if exists ingest_source_events_admin_select on public.ingest_source_events;
create policy ingest_source_events_admin_select on public.ingest_source_events
  for select to authenticated using (public.is_admin());

create or replace function public._ingest_source_rights(s public.ingest_sources)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('enabled', s.enabled, 'licensed', s.licensed, 'rights_state', s.rights_state,
    'approval_mode', s.approval_mode, 'license', s.license, 'rights_evidence', s.rights_evidence,
    'terms_url', s.terms_url, 'verified_at', s.verified_at)
$$;
revoke all on function public._ingest_source_rights(public.ingest_sources) from public, anon, authenticated;

create or replace function public.log_ingest_source_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_before jsonb; v_after jsonb := public._ingest_source_rights(new);
begin
  if tg_op = 'UPDATE' then v_before := public._ingest_source_rights(old); end if;
  if v_before is distinct from v_after then
    insert into public.ingest_source_events (source_key, actor, before, after)
      values (new.key, auth.uid(), v_before, v_after);
  end if;
  return null;
end $$;
revoke all on function public.log_ingest_source_change() from public, anon, authenticated;
drop trigger if exists log_ingest_source_change on public.ingest_sources;
create trigger log_ingest_source_change after insert or update on public.ingest_sources
  for each row execute function public.log_ingest_source_change();

-- ── 3. Rights decision ─────────────────────────────────────────────────────
-- Allowing a source does not start fetching or automatic approval: those stay separate switches.
create or replace function public.set_ingest_source_rights(
  p_key text, p_allowed boolean, p_evidence text, p_license text default null, p_terms_url text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_license text := nullif(btrim(p_license), '');
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_allowed is null or length(btrim(coalesce(p_evidence, ''))) < 10 then
    raise exception 'write down the evidence for this decision (at least 10 characters)' using errcode = '22023';
  end if;
  if p_allowed then
    update public.ingest_sources set licensed = true, rights_state = 'enabled',
      license = coalesce(v_license, license), rights_evidence = btrim(p_evidence),
      terms_url = coalesce(nullif(btrim(p_terms_url), ''), terms_url),
      verified_at = (now() at time zone 'Asia/Kolkata')::date, updated_at = now()
      where key = p_key and coalesce(v_license, license) is not null;
  else
    update public.ingest_sources set licensed = false, enabled = false, approval_mode = 'manual',
      rights_state = 'pending_permission',
      license = coalesce(v_license, license), rights_evidence = btrim(p_evidence),
      terms_url = coalesce(nullif(btrim(p_terms_url), ''), terms_url),
      verified_at = (now() at time zone 'Asia/Kolkata')::date, updated_at = now()
      where key = p_key;
  end if;
  if not found then
    raise exception 'source not found, or no licence or permission given' using errcode = '22023';
  end if;
end $$;
revoke all on function public.set_ingest_source_rights(text, boolean, text, text, text) from public, anon;
grant execute on function public.set_ingest_source_rights(text, boolean, text, text, text) to authenticated;

-- ── 4. Newer adapters: listed, but off and not allowed until the owner decides ─
insert into public.ingest_sources (key, name, kind, enabled, licensed, homepage, notes, rights_state) values
  ('kerala_districts', 'Kerala district press releases', 'automatic', false, false, 'https://pressrelease.kerala.gov.in/', 'Owner to confirm the copyright policy, then allow.', 'pending_permission'),
  ('technopark', 'Technopark jobs', 'automatic', false, false, 'https://technopark.in/job-search', 'Facts and a link only. Owner decision needed.', 'pending_permission'),
  ('asap_kerala', 'ASAP Kerala courses', 'automatic', false, false, 'https://asapkerala.gov.in/courses/', 'Facts and a link only. Owner decision needed.', 'pending_permission'),
  ('bic_bengaluru', 'Bangalore International Centre', 'automatic', false, false, 'https://bangaloreinternationalcentre.org/events/', 'Facts and a link only. Owner decision needed.', 'pending_permission')
on conflict (key) do nothing;

commit;

notify pgrst, 'reload schema';
