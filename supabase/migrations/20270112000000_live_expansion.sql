-- Live expansion: a dependable timer, warnings collected by themselves, national sources and the 15 missing states and territories.
--   1. ingest_timer_check / ingest_timer_report: the Cloudflare timer asks whether anything is due before it starts a run.
--   2. Official warnings (SACHET, USGS) may be collected on the schedule. Publishing one still takes a person.
--   3. Sensitive topics (deaths, accidents, crime, disasters) are never published automatically, whatever the source.
--   4. ingest_live_board: the numbers of the admin live board, in one read.
--   5. Adapters 'cricsheet', 'usgs' and 'html_list'; an official video and photo credit travel with a published post.
--   6. New sources, all off, with no rights recorded; the 15 regions.
--   7. The Technology arena: a topic on the post, a daily limit for automatic posts, and its sources (off).
-- Nothing starts fetching or publishing because of this file. Safe to re-run.
-- Apply before releasing the matching runner, timer, app and admin page.
-- Rollback: stop the timer (npx wrangler delete in workers/ingest-timer) and select public.set_ingest_pause(true);

begin;

-- ── 1. Timer ────────────────────────────────────────────────────────────────
alter table public.ingest_config
  add column if not exists timer_seen_at timestamptz,
  add column if not exists timer_dispatched_at timestamptz,
  add column if not exists timer_error text,
  add column if not exists technology_daily_cap integer not null default 15 check (technology_daily_cap between 0 and 100);

-- Says yes at most once per 9 minutes, and never while a run is working. The row lock makes two timers safe.
create or replace function public.ingest_timer_check()
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.ingest_config; v_due integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  select * into c from public.ingest_config where id for update;
  if not found then return jsonb_build_object('run', false, 'reason', 'not_set_up'); end if;
  update public.ingest_config set timer_seen_at = now() where id;
  if c.automation_paused then return jsonb_build_object('run', false, 'reason', 'paused'); end if;
  select count(*) into v_due from public.ingest_sources s join public.ingest_adapters a on a.key = s.adapter and a.schedulable
    where s.enabled and s.licensed and s.rights_state = 'enabled' and s.kind = 'automatic' and s.credential_status <> 'missing'
      and (not a.generic or s.feed_url is not null) and s.schedule_enabled and s.next_due_at <= now()
      and (s.lease_until is null or s.lease_until < now());
  if v_due = 0 then return jsonb_build_object('run', false, 'reason', 'nothing_due'); end if;
  if c.timer_dispatched_at > now() - interval '9 minutes' then return jsonb_build_object('run', false, 'reason', 'just_started', 'due', v_due); end if;
  -- A run reads its sources one after another. It is still at work while it holds one of them.
  if c.last_tick_at > now() - interval '20 minutes'
     and exists (select 1 from public.ingest_sources where schedule_enabled and lease_until > now() and last_started_at >= c.last_tick_at) then
    return jsonb_build_object('run', false, 'reason', 'running', 'due', v_due);
  end if;
  update public.ingest_config set timer_dispatched_at = now() where id;
  return jsonb_build_object('run', true, 'due', v_due);
end $$;

-- Null = started. An error clears the start, so the next check tries again.
create or replace function public.ingest_timer_report(p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.ingest_config set timer_error = left(p_error, 300),
    timer_dispatched_at = case when p_error is null then timer_dispatched_at end where id;
end $$;
revoke all on function public.ingest_timer_check(), public.ingest_timer_report(text) from public, anon, authenticated;
grant execute on function public.ingest_timer_check(), public.ingest_timer_report(text) to service_role;

-- As in 20270103000000; warnings go first.
create or replace function public.ingest_claim_source(p_key text default null)
returns setof public.ingest_sources language plpgsql security definer set search_path = public as $$
declare v_key text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  -- Runs whose worker died: a worker never lives this long.
  update public.ingest_runs set status = 'failed', error = 'stopped without reporting', finished_at = now()
    where status in ('queued', 'running') and coalesce(started_at, created_at) < now() - interval '90 minutes';
  select s.key into v_key from public.ingest_sources s join public.ingest_adapters a on a.key = s.adapter and a.schedulable
    where s.enabled and s.licensed and s.rights_state = 'enabled' and s.kind = 'automatic' and s.credential_status <> 'missing'
      and (not a.generic or s.feed_url is not null)
      and (s.lease_until is null or s.lease_until < now())
      and case when p_key is not null then s.key = p_key
          else s.schedule_enabled and s.next_due_at <= now()
            and not (select automation_paused from public.ingest_config where id) end
    order by (s.adapter = 'sachet') desc, s.next_due_at nulls last limit 1 for update of s skip locked;
  if v_key is null then return; end if;
  return query update public.ingest_sources set lease_token = gen_random_uuid(), last_started_at = now(),
    lease_until = now() + make_interval(mins => max_run_minutes + 10) where key = v_key returning *;
end $$;

-- Warnings are read every hour.
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.ingest_sources'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%interval_minutes%' loop
    execute format('alter table public.ingest_sources drop constraint %I', c);
  end loop;
end $$;
alter table public.ingest_sources add constraint ingest_sources_interval_minutes_check check (interval_minutes between 60 and 10080);

-- ── 2. Modes: as in 20270103000000, plus the lines marked NEW ───────────────
create or replace function public.set_ingest_source_mode(p_key text, p_mode text)
returns void language plpgsql security definer set search_path = public as $$
declare s public.ingest_sources; a public.ingest_adapters; v_mode text := case p_mode when 'auto' then 'auto_publish' else p_mode end;
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  if v_mode is null or v_mode not in ('disabled', 'manual', 'auto_collect', 'auto_publish', 'paused', 'resume') then
    raise exception 'unknown mode' using errcode = '22023';
  end if;
  select * into s from public.ingest_sources where key = p_key for update;
  if not found then raise exception 'source not found' using errcode = '22023'; end if;

  if v_mode = 'paused' then
    if s.rights_state <> 'enabled' then raise exception 'only an allowed source can be paused' using errcode = '22023'; end if;
    update public.ingest_sources set rights_state = 'paused', updated_at = now() where key = p_key;
    return;
  elsif v_mode = 'resume' then
    if s.rights_state <> 'paused' then raise exception 'the source is not paused' using errcode = '22023'; end if;
    update public.ingest_sources set rights_state = 'enabled', consecutive_failures = 0, last_error = null,
      next_due_at = case when schedule_enabled then now() end, updated_at = now() where key = p_key;
    return;
  elsif v_mode = 'disabled' then
    update public.ingest_sources set enabled = false, schedule_enabled = false, approval_mode = 'manual', updated_at = now() where key = p_key;
    return;
  end if;

  if s.rights_state = 'blocked' or (s.kind = 'automatic' and (not s.licensed or s.rights_state not in ('enabled', 'paused'))) then
    raise exception 'allow the rights first' using errcode = '22023';
  end if;
  if v_mode in ('auto_collect', 'auto_publish') then
    select * into a from public.ingest_adapters where key = s.adapter;
    if s.kind <> 'automatic' or a.key is null or not a.schedulable then
      raise exception 'needs an adapter: this source can only be used by hand' using errcode = '22023';
    end if;
    if a.generic and s.feed_url is null then raise exception 'add the feed address first' using errcode = '22023'; end if;
    if s.credential_status = 'missing' then raise exception 'the access key for this source is missing' using errcode = '22023'; end if;
    -- NEW: official warnings may be collected on the schedule. Publishing one always takes a person.
    if exists (select 1 from public.ingest_source_arenas where source_key = p_key and arena = 'alerts')
       and not (v_mode = 'auto_collect' and s.adapter in ('sachet', 'usgs')) then
      raise exception 'emergency alerts are always published by a person' using errcode = '22023';
    end if;
  end if;
  if v_mode = 'auto_publish' then
    if s.last_success_at is null or s.consecutive_failures > 0 then
      raise exception 'collect successfully at least once before publishing automatically' using errcode = '22023';
    end if;
    if cardinality(s.allowed_tags) = 0 then raise exception 'choose the categories this source may publish' using errcode = '22023'; end if;
    if exists (select 1 from public.ingest_source_arenas where source_key = p_key)
       and not exists (select 1 from public.ingest_source_arenas where source_key = p_key and arena not in ('polls', 'social', 'partners')) then
      raise exception 'polls, social and partner content is always reviewed by a person' using errcode = '22023';
    end if;
  end if;
  update public.ingest_sources set enabled = true, schedule_enabled = v_mode in ('auto_collect', 'auto_publish'),
    approval_mode = case v_mode when 'auto_publish' then 'auto' else 'manual' end,
    rights_state = case when rights_state = 'paused' then 'enabled' else rights_state end, updated_at = now()
    where key = p_key;
end $$;

-- ── 3. Sensitive topics ─────────────────────────────────────────────────────
-- Wide on purpose: a false alarm costs one click in Review, a miss could hurt somebody.
create or replace function public._ingest_sensitive(p_text text)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(p_text, '') ~* '\m(dead|deaths?|die[sd]?|dying|deceased|condol\w*|kill\w*|murder\w*|suicid\w*|rap(e|es|ed|ist)|molest\w*|assault\w*|abduct\w*|kidnap\w*|accidents?|crash\w*|collision|derail\w*|collaps\w*|blast|explosion|bomb\w*|stampede|riots?|clash(es|ed)?|terror\w*|militants?|attack\w*|shooting|shot dead|stabb\w*|injur\w*|arrest\w*|accused|alleg\w*|drown\w*|earthquake|floods?|cyclone|landslide|evacuat\w*|outbreak|epidemic|missing (child|girl|boy|woman|man|person))\M'
    or coalesce(p_text, '') ~ '(मौत|मृत्यु|निधन|हत्या|दुर्घटना|हादसा|हादसे|आत्महत्या|बलात्कार|आतंक|हमला|गिरफ्तार|घायल|भूकंप|बाढ़)'
$$;

-- As in 20270104000000, plus the line marked NEW.
create or replace function public._ingest_auto_reason(p_item_id uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_item public.ingested_items; v_src public.ingest_sources; v_cfg public.ingest_config; n jsonb;
  v_geo boolean;
begin
  select * into v_item from public.ingested_items where id = p_item_id;
  if not found then return 'item_missing'; end if;
  select * into v_cfg from public.ingest_config where id;
  if not found then return 'no_system_account'; end if;
  if not v_cfg.auto_approve_enabled then return 'global_auto_off'; end if;
  if v_cfg.automation_paused then return 'global_pause'; end if;
  select * into v_src from public.ingest_sources where key = v_item.source;
  if not found then return 'source_unregistered'; end if;
  if v_src.kind <> 'automatic' then return 'manual_source'; end if;
  if v_src.approval_mode <> 'auto' then return 'source_manual_mode'; end if;
  if not v_src.enabled or v_src.rights_state <> 'enabled' then return 'source_paused_or_not_enabled'; end if;
  if not v_src.licensed then return 'source_unlicensed'; end if;
  if v_src.auto_since is null or greatest(v_item.collected_at, v_item.updated_at) < v_src.auto_since then return 'legacy_item'; end if;
  if v_item.permission_state in ('unknown', 'blocked') then return 'permission_' || v_item.permission_state; end if;
  n := v_item.normalized;
  if n->>'tag' in ('alert', 'health', 'help') then return 'needs_a_person'; end if; -- emergency, health, personal
  if not (coalesce(n->>'tag', '') = any (v_src.allowed_tags)) then return 'category_not_allowed'; end if;
  if cardinality(v_src.allowed_regions) > 0 and coalesce(v_item.area_key, '') <> all (v_src.allowed_regions) then
    return 'region_not_allowed';
  end if;
  if lower(coalesce(n->>'needs_review', '')) = 'true' then return 'needs_review:' || coalesce(n->>'review_reason', 'flagged'); end if;
  if n->>'tag' <> 'game' and public._ingest_sensitive(concat_ws(' ', n->>'title', n->>'highlight')) then return 'sensitive_topic'; end if; -- NEW
  if v_item.expires_at is null or v_item.expires_at < now() + interval '1 hour' then return 'expiry_unknown_or_imminent'; end if;
  if v_item.source_url is null or v_item.source_url !~* '^https://' then return 'no_source_url'; end if;
  if coalesce(btrim(n->>'title'), '') = '' then return 'no_title'; end if;
  if n->>'tag' = 'event' and nullif(n->>'event_start', '') is null then return 'event_date_unknown'; end if;
  v_geo := jsonb_typeof(n->'lat') = 'number' and jsonb_typeof(n->'lng') = 'number';
  if v_geo then
    if coalesce(v_item.location_precision, '') not in ('exact', 'venue') then return 'location_not_verified'; end if;
  elsif not (v_cfg.allow_unlocated_posts and coalesce(v_item.region_scope, '') in ('district', 'state', 'national', 'international')) then
    return 'no_coordinates';
  elsif public._ingest_needs_pin(n) then
    return 'pin_required';
  end if;
  -- NEW: technology posts are limited per day, so that paper records never flood the app. The rest is tried again tomorrow.
  if n ? 'topic' and v_cfg.technology_daily_cap <= (select count(*) from public.ingested_items
      where normalized ? 'topic' and first_publish_method = 'auto' and first_published_at >= date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') then
    return 'daily_cap_reached';
  end if;
  return null;
end $$;

create or replace function public.set_technology_daily_cap(p_cap integer)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_cap is null or p_cap not between 0 and 100 then raise exception 'choose 0 to 100' using errcode = '22023'; end if;
  update public.ingest_config set technology_daily_cap = p_cap where id;
end $$;
revoke all on function public.set_technology_daily_cap(integer) from public, anon;
grant execute on function public.set_technology_daily_cap(integer) to authenticated;

-- ── 4. Live board ───────────────────────────────────────────────────────────
create index if not exists ingested_items_source_collected_idx on public.ingested_items (source, collected_at desc);
create or replace function public.ingest_live_board()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_today timestamptz := date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'; v_week timestamptz := now() - interval '7 days';
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'timer', (select jsonb_build_object('seen_at', timer_seen_at, 'dispatched_at', timer_dispatched_at, 'error', timer_error) from public.ingest_config where id),
    -- First publications of the last 7 days, without samples. held = items of auto publish sources that a rule kept for a person.
    'week', (select jsonb_build_object('published', count(*), 'auto', count(*) filter (where e.method = 'auto'))
      from public.ingest_publication_events e join public.ingested_items i on i.id = e.item_id
      where e.action = 'published' and e.created_at > v_week and i.source <> 'samples'),
    'held', (select count(*) from public.ingested_items i join public.ingest_sources s on s.key = i.source
      where s.approval_mode = 'auto' and s.key <> 'samples' and i.collected_at > greatest(v_week, s.auto_since)
        and i.first_publish_method is distinct from 'auto' and i.review_status in ('pending', 'approved')),
    -- Passes every rule and is still not out: with 'auto' this gives the share of eligible items that went out by themselves.
    'missed', (select count(*) from public.ingested_items i join public.ingest_sources s on s.key = i.source
      where s.approval_mode = 'auto' and s.key <> 'samples' and i.collected_at > v_week and i.review_status = 'pending' and public._ingest_auto_reason(i.id) is null),
    'oldest_review', (select min(collected_at) from public.ingested_items where review_status = 'pending' and source <> 'samples' and (expires_at is null or expires_at > now())),
    'last_published', (select max(e.created_at) from public.ingest_publication_events e join public.ingested_items i on i.id = e.item_id where e.action = 'published' and i.source <> 'samples'),
    'technology', (select jsonb_build_object('cap', c.technology_daily_cap, 'today', (select count(*) from public.ingested_items where normalized ? 'topic' and first_publish_method = 'auto' and first_published_at >= v_today))
      from public.ingest_config c where c.id),
    'sources', coalesce((select jsonb_object_agg(k.source, jsonb_strip_nulls(jsonb_build_object('today', k.today, 'auto_today', k.auto_today, 'yesterday', k.yesterday,
        'title', left(l.normalized->>'title', 160), 'at', l.collected_at, 'status', l.review_status, 'tag_id', l.tag_id))) from
      (select source, count(*) filter (where collected_at >= v_today) today, count(*) filter (where collected_at < v_today and collected_at >= v_today - interval '1 day') yesterday,
          count(*) filter (where first_publish_method = 'auto' and first_published_at >= v_today) auto_today
        from public.ingested_items group by source) k
      cross join lateral (select normalized, collected_at, review_status, tag_id from public.ingested_items where source = k.source order by collected_at desc, id limit 1) l), '{}'::jsonb));
end $$;
revoke all on function public.ingest_live_board() from public, anon;
grant execute on function public.ingest_live_board() to authenticated;

-- ── 5. Media ────────────────────────────────────────────────────────────────
-- normalized.video = the 11 characters of an official YouTube video; normalized.photo_credit = who made a licensed photo.
-- normalized.topic = a Technology topic from the list below; normalized.research = what kind of record a paper is.
-- Copied when an item is published or edited, so the publishing function itself stays as it is.
create or replace function public.ingest_copy_media()
returns trigger language plpgsql security definer set search_path = public as $$
declare v jsonb := jsonb_strip_nulls(jsonb_build_object(
  'video', case when new.normalized->>'video' ~ '^[A-Za-z0-9_-]{11}$' then new.normalized->>'video' end,
  'photo_credit', nullif(left(btrim(new.normalized->>'photo_credit'), 300), '')));
  v_topic jsonb := case when new.normalized->>'topic' in ('AI & computing', 'Engineering & robotics', 'Space', 'Research', 'Useful technology') then
    jsonb_strip_nulls(jsonb_build_object('id', 'technology', 'name', new.normalized->>'topic',
      'research', case when new.normalized->>'research' in ('preprint', 'article') then new.normalized->>'research' end)) end;
  v_new jsonb := case when v = '{}'::jsonb then v else jsonb_build_object('media', v) end || case when v_topic is null then '{}'::jsonb else jsonb_build_object('topic', v_topic) end;
begin
  if new.tag_id is not null then
    update public.tags set template_data = (coalesce(template_data, '{}'::jsonb) - 'media' - 'topic') || v_new
      where id = new.tag_id and (coalesce(template_data->'media', '{}'::jsonb) is distinct from v or template_data->'topic' is distinct from v_topic);
  end if;
  return null;
end $$;
revoke all on function public.ingest_copy_media() from public, anon, authenticated;
drop trigger if exists ingest_copy_media on public.ingested_items;
create trigger ingest_copy_media after update of tag_id, normalized on public.ingested_items for each row execute function public.ingest_copy_media();
create index if not exists tags_topic_idx on public.tags ((template_data->'topic'->>'id'), created_at desc) where template_data ? 'topic';

-- ── 6. Sources. An address is a lead, not permission: every one is off until the owner decides its rights. ──
insert into public.ingest_adapters (key, name, generic, schedulable) values
  ('html_list', 'Dated list on a web page', true, true), ('cricsheet', 'Cricket results (Cricsheet)', false, true), ('usgs', 'Earthquakes near India (USGS)', false, true),
  ('arxiv', 'New research preprints (arXiv)', false, true), ('openalex', 'New Indian journal articles (OpenAlex)', false, true)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://sachet.ndma.gov.in/CapFeed', 'https://sachet.ndma.gov.in/cap_public_website/rss/' || v.feed || '.xml',
  '{sachet.ndma.gov.in}', 'sachet', 'html_adapter', 'auto_collect', 60, 50, 'pending_permission', 'not_required', v.state,
  'Source: NDMA SACHET (https://sachet.ndma.gov.in)', 'Official warnings, word for word. Collected every hour; every warning is reviewed. Not an emergency service'
from (values
  ('sachet_arunachalpradesh', 'SACHET warnings: Arunachal Pradesh', 'rss_arunachal', 'Arunachal Pradesh'),
  ('sachet_goa', 'SACHET warnings: Goa', 'rss_goa', 'Goa'),
  ('sachet_manipur', 'SACHET warnings: Manipur', 'rss_manipur', 'Manipur'),
  ('sachet_meghalaya', 'SACHET warnings: Meghalaya', 'rss_meghalaya', 'Meghalaya'),
  ('sachet_mizoram', 'SACHET warnings: Mizoram', 'rss_mizoram', 'Mizoram'),
  ('sachet_nagaland', 'SACHET warnings: Nagaland', 'rss_nagaland', 'Nagaland'),
  ('sachet_sikkim', 'SACHET warnings: Sikkim', 'rss_sikkim', 'Sikkim'),
  ('sachet_tripura', 'SACHET warnings: Tripura', 'rss_tripura', 'Tripura'),
  ('sachet_andaman', 'SACHET warnings: Andaman and Nicobar Islands', 'rss_andaman', 'Andaman and Nicobar Islands'),
  ('sachet_chandigarh', 'SACHET warnings: Chandigarh', 'rss_chandigarh', 'Chandigarh'),
  ('sachet_dnhdd', 'SACHET warnings: Dadra and Nagar Haveli and Daman and Diu', 'rss_dadra', 'Dadra and Nagar Haveli and Daman and Diu'),
  ('sachet_jammukashmir', 'SACHET warnings: Jammu and Kashmir', 'rss_jammu', 'Jammu and Kashmir'),
  ('sachet_ladakh', 'SACHET warnings: Ladakh', 'rss_ladakh', 'Ladakh'),
  ('sachet_lakshadweep', 'SACHET warnings: Lakshadweep', 'rss_lakshadweep', 'Lakshadweep'),
  ('sachet_puducherry', 'SACHET warnings: Puducherry', 'rss_puducherry', 'Puducherry')
) v(key, name, feed, state)
on conflict (key) do nothing;
update public.ingest_sources set interval_minutes = 60, recommended_mode = 'auto_collect',
  notes = replace(notes, 'Press Run to collect; every warning is reviewed', 'Collected every hour; every warning is reviewed')
  where adapter = 'sachet' and interval_minutes = 360;

-- National and international first. Terms and feeds read on 25 December 2026.
insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, adapter_config, source_type, recommended_mode, interval_minutes, max_items,
  rights_state, credential_status, state, allowed_tags, permitted_fields, ttl_hours, terms_url, attribution_text, notes) values
  ('rbi_press', 'Reserve Bank of India', 'automatic', 'https://www.rbi.org.in/', 'https://www.rbi.org.in/pressreleases_rss.xml', '{www.rbi.org.in}', 'rss',
    '{"announce": true, "scope": "national", "skip": ["auction", "treasury bill", "government stock", "money market", "reserve money", "money supply", "underwriting", "repo operation", "vrr", "vrrr", "penalty", "declaration of result"]}', 'rss', 'auto_publish', 180, 30,
    'pending_permission', 'not_required', null, '{notice}', '{}', 48, 'https://www.rbi.org.in/Scripts/Disclaimer.aspx', 'Source: Reserve Bank of India', 'Headline word for word with a link: the terms allow accurate copies without changes. Auctions, market tables and penalties are left out'),
  ('nasa_news', 'NASA news', 'automatic', 'https://www.nasa.gov/', 'https://www.nasa.gov/news-release/feed/', '{www.nasa.gov}', 'rss',
    '{"announce": true, "scope": "international", "topic": "Space", "skip": ["APOD", "blog", "award", "awards", "contract"]}', 'rss', 'auto_publish', 360, 20,
    'pending_permission', 'not_required', null, '{notice}', '{description}', 48, 'https://www.nasa.gov/nasa-brand-center/images-and-media/', 'Source: NASA', 'Science and space. Text only: pictures may belong to others, and no NASA logo'),
  ('nasa_technology', 'NASA technology', 'automatic', 'https://www.nasa.gov/technology/', 'https://www.nasa.gov/technology/feed/', '{www.nasa.gov}', 'rss',
    '{"announce": true, "scope": "international", "topic": "Space", "skip": ["APOD", "blog", "award", "awards", "contract", "contracts", "webinar"]}', 'rss', 'auto_publish', 120, 20,
    'pending_permission', 'not_required', null, '{notice}', '{description}', 72, 'https://www.nasa.gov/nasa-brand-center/images-and-media/', 'Source: NASA', 'Space technology, a few posts a week. Text only: pictures may belong to others, and no NASA logo'),
  ('isro', 'ISRO press releases', 'automatic', 'https://www.isro.gov.in/Press.html', 'https://www.isro.gov.in/Press.html', '{www.isro.gov.in}', 'html_list',
    '{"announce": true, "scope": "national", "topic": "Space", "row": "<tr", "link": ".html"}', 'html_adapter', 'auto_collect', 360, 20,
    'pending_permission', 'not_required', null, '{notice}', '{}', 72, 'https://www.isro.gov.in/Website_Policy.html', 'Source: ISRO', 'Free reuse with credit. Headline and link only. Newest release seen: 12 August 2026, so expect long gaps'),
  ('gv_india', 'Global Voices: India', 'automatic', 'https://globalvoices.org/-/world/south-asia/india/', 'https://globalvoices.org/-/world/south-asia/india/feed/', '{globalvoices.org}', 'rss',
    '{"announce": true, "byline": true, "scope": "national"}', 'rss', 'auto_collect', 720, 15,
    'pending_permission', 'not_required', null, '{notice}', '{description}', 48, 'https://globalvoices.org/about/global-voices-attribution-policy/', 'Source: Global Voices', 'CC BY 3.0: name the author and link. One or two stories a month, often opinion: review each one'),
  ('gv_world', 'Global Voices: world', 'automatic', 'https://globalvoices.org/', 'https://globalvoices.org/feed/', '{globalvoices.org}', 'rss',
    '{"announce": true, "byline": true, "scope": "international"}', 'rss', 'auto_collect', 720, 15,
    'pending_permission', 'not_required', null, '{notice}', '{description}', 48, 'https://globalvoices.org/about/global-voices-attribution-policy/', 'Source: Global Voices', 'CC BY 3.0: name the author and link. World stories, often opinion: review each one'),
  ('goa_gov', 'Goa government notices', 'automatic', 'https://www.goa.gov.in/', 'https://www.goa.gov.in/feed/', '{www.goa.gov.in}', 'rss',
    '{"announce": true, "skip": ["tender", "quotation"]}', 'rss', 'auto_publish', 360, 20,
    'pending_permission', 'not_required', 'Goa', '{notice}', '{description}', 72, 'https://www.goa.gov.in/copyright/', 'Source: Government of Goa', 'Power cuts and public notices. Free reuse with credit. Newest item seen: 10 December 2026, so expect few'),
  ('sikkim_press', 'Sikkim press releases', 'automatic', 'https://www.sikkim.gov.in/media/pressrelease', 'https://www.sikkim.gov.in/media/pressrelease', '{www.sikkim.gov.in}', 'html_list',
    '{"announce": true, "row": "<tr", "link": "press-info?", "title": "strong", "review": "title_says_too_little"}', 'html_adapter', 'auto_collect', 720, 20,
    'pending_permission', 'not_required', 'Sikkim', '{notice}', '{}', 72, 'https://www.sikkim.gov.in/legal-link/copyright', 'Source: Information and Public Relations Department, Government of Sikkim', 'Free reuse with credit. Titles only name the office, so a person reads the release and writes the title'),
  ('arunachal_ipr', 'Arunachal Pradesh IPR', 'automatic', 'https://arunachalipr.gov.in/press-releases', 'https://arunachalipr.gov.in/press-releases', '{arunachalipr.gov.in}', 'html_list',
    '{"announce": true, "row": "<tr", "link": "/post/"}', 'html_adapter', 'disabled', 360, 30,
    'pending_permission', 'not_required', 'Arunachal Pradesh', '{notice}', '{}', 72, null, 'Source: Department of Information and Public Relations, Government of Arunachal Pradesh', 'Very current and the connector is ready. No reuse policy found: ask first'),
  ('mizoram_dipr', 'Mizoram DIPR', 'automatic', 'https://dipr.mizoram.gov.in/category/english-press-releases', 'https://dipr.mizoram.gov.in/category/english-press-releases', '{dipr.mizoram.gov.in}', 'html_list',
    '{"announce": true, "row": "<li>", "link": "/post/"}', 'html_adapter', 'disabled', 360, 30,
    'pending_permission', 'not_required', 'Mizoram', '{notice}', '{}', 72, null, 'Source: Directorate of Information and Public Relations, Government of Mizoram', 'Very current and the connector is ready. No reuse policy found: ask first')
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, adapter, source_type, recommended_mode, interval_minutes, max_items,
  rights_state, credential_status, allowed_tags, terms_url, attribution_text, notes) values
  ('cricsheet', 'Cricket results', 'automatic', 'https://cricsheet.org/downloads/', 'cricsheet', 'json_api', 'auto_publish', 720, 40,
    'pending_permission', 'not_required', '{game}', 'https://cricsheet.org/matches/', 'Source: Cricsheet', 'Results of India and Indian tournaments, one to several days after the match. Never call it live'),
  ('arxiv', 'arXiv preprints', 'automatic', 'https://arxiv.org/', 'arxiv', 'rss', 'auto_collect', 1440, 8,
    'pending_permission', 'not_required', '{notice}', 'https://info.arxiv.org/help/api/tou.html', 'Source: arXiv', 'AI, vision, robotics, machine learning and graphics. Title, authors and the start of the abstract (CC0), marked as preprint. No PDF or figure. None at weekends'),
  ('openalex', 'Indian research (OpenAlex)', 'automatic', 'https://openalex.org/', 'openalex', 'json_api', 'auto_collect', 720, 8,
    'pending_permission', 'not_required', '{notice}', 'https://help.openalex.org/api/', 'Source: OpenAlex', 'Journal articles with an author in India: title, authors, journal and link (CC0). Works without a key on a small shared budget; a free key goes in the GitHub secret OPENALEX_API_KEY'),
  ('usgs_quakes', 'Earthquakes near India', 'automatic', 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php', 'usgs', 'json_api', 'auto_collect', 60, 20,
    'pending_permission', 'not_required', '{}', 'https://www.usgs.gov/faqs/are-usgs-reportspublications-copyrighted', 'Source: U.S. Geological Survey', 'Measured facts only, magnitude 4.5 and above. Always reviewed. Not a warning and no advice')
on conflict (key) do nothing;

-- By hand. Pages opened on 25 December 2026.
insert into public.ingest_sources (key, name, kind, homepage, source_type, recommended_mode, interval_minutes, rights_state, credential_status, state, terms_url, contact, notes) values
  ('tripura_ica', 'Tripura press releases', 'automatic', 'https://ica.tripura.gov.in/press-release', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Tripura', 'https://ica.tripura.gov.in/copyright-policy', null, 'Free reuse with credit. Many releases a day, but the list gives no dates and the text is in PDF files: read by hand'),
  ('nagaland_dipr', 'Nagaland DIPR', 'automatic', 'https://ipr.nagaland.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Nagaland', null, 'iprnagaland@gmail.com', 'No reuse policy found: ask first. The site often times out'),
  ('manipur_gov', 'Manipur government', 'automatic', 'https://manipur.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Manipur', null, null, 'A feed works at https://manipur.gov.in/feed/ but it held a test post and staff transfer orders, and no reuse policy was found'),
  ('meghalaya_gov', 'Meghalaya government', 'automatic', 'https://meghalaya.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Meghalaya', null, null, 'The press site megipr.gov.in has an incomplete security certificate, so our reader refuses it. Ask for a feed'),
  ('puducherry_gov', 'Puducherry press releases', 'automatic', 'https://py.gov.in/press-releases', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Puducherry', 'https://py.gov.in/copyright-policy', null, 'Policy: no reproduction without permission. Ask first'),
  ('dnhdd_gov', 'Dadra, Nagar Haveli, Daman and Diu', 'automatic', 'https://ddd.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Dadra and Nagar Haveli and Daman and Diu', 'https://ddd.gov.in/website-policies/', null, 'Policy: reuse only after permission by email'),
  ('lakshadweep_gov', 'Lakshadweep press releases', 'automatic', 'https://lakshadweep.gov.in/category/press-release/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Lakshadweep', 'https://lakshadweep.gov.in/website-policies/', null, 'Policy: reuse only after permission by email'),
  ('chandigarh_gov', 'Chandigarh administration', 'automatic', 'https://chandigarh.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Chandigarh', null, null, 'The site has an incomplete security certificate, so our reader refuses it. Terms not read'),
  ('ladakh_gov', 'Ladakh administration', 'automatic', 'https://ladakh.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Ladakh', null, null, 'The site has an incomplete security certificate, so our reader refuses it. Terms not read'),
  ('andaman_gov', 'Andaman and Nicobar administration', 'automatic', 'https://andaman.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Andaman and Nicobar Islands', null, null, 'The site did not open for our reader on 25 December 2026. Terms not read'),
  ('jk_dipr', 'Jammu and Kashmir information department', 'automatic', 'https://jkdirinf.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Jammu and Kashmir', null, null, 'The site did not open for our reader on 25 December 2026. Terms not read'),
  ('uppsc', 'Uttar Pradesh PSC', 'automatic', 'https://uppsc.up.nic.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttar Pradesh', 'https://uppsc.up.nic.in/FooterPages/CopyrightPolicy.aspx', null, 'Free reuse with credit. State jobs and exams, read by hand: the page is filled in by scripts'),
  ('nasa_jpl', 'NASA JPL news', 'automatic', 'https://www.jpl.nasa.gov/news/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', null, 'https://www.jpl.nasa.gov/jpl-image-use-policy/', null, 'The site refuses our reader (HTTP 403 on 25 December 2026, feed and policy pages). Not worked around: ask JPL for access, or read by hand')
on conflict (key) do nothing;

alter table public.ingest_source_arenas drop constraint if exists ingest_source_arenas_arena_check;
alter table public.ingest_source_arenas add constraint ingest_source_arenas_arena_check
  check (arena in ('news', 'technology', 'sports', 'events', 'alerts', 'jobs', 'trade', 'offers', 'polls', 'social', 'partners'));
insert into public.ingest_source_arenas (source_key, arena)
select key, 'alerts' from public.ingest_sources where adapter in ('sachet', 'usgs')
union all select k, a from (values ('sports', '{cricsheet}'::text[]), ('jobs', '{uppsc}'),
  ('technology', '{nasa_news,nasa_technology,nasa_jpl,isro,arxiv,openalex}'),
  ('news', '{rbi_press,gv_india,gv_world,goa_gov,sikkim_press,arunachal_ipr,mizoram_dipr,tripura_ica,nagaland_dipr,manipur_gov,meghalaya_gov,puducherry_gov,dnhdd_gov,lakshadweep_gov,chandigarh_gov,ladakh_gov,andaman_gov,jk_dipr}')) v(a, ks), unnest(ks) k
on conflict (source_key, arena) do nothing;

insert into public.ingest_regions (key, name, state, cities, items_per_day) values
  ('arunachalpradesh', 'Arunachal Pradesh', 'Arunachal Pradesh', 'Itanagar, Naharlagun, Pasighat, Tawang, Ziro, Bomdila, Tezu, Aalo', 10),
  ('goa', 'Goa', 'Goa', 'Panaji, Margao, Vasco da Gama, Mapusa, Ponda, Bicholim', 10),
  ('manipur', 'Manipur', 'Manipur', 'Imphal, Thoubal, Bishnupur, Churachandpur, Ukhrul, Senapati', 10),
  ('meghalaya', 'Meghalaya', 'Meghalaya', 'Shillong, Tura, Jowai, Nongstoin, Nongpoh, Williamnagar', 10),
  ('mizoram', 'Mizoram', 'Mizoram', 'Aizawl, Lunglei, Champhai, Kolasib, Serchhip, Siaha', 10),
  ('nagaland', 'Nagaland', 'Nagaland', 'Kohima, Dimapur, Mokokchung, Tuensang, Wokha, Mon, Zunheboto', 10),
  ('sikkim', 'Sikkim', 'Sikkim', 'Gangtok, Namchi, Gyalshing, Mangan, Pakyong, Soreng', 10),
  ('tripura', 'Tripura', 'Tripura', 'Agartala, Udaipur, Dharmanagar, Kailashahar, Ambassa, Khowai, Belonia', 10),
  ('andaman', 'Andaman and Nicobar Islands', 'Andaman and Nicobar Islands', 'Sri Vijaya Puram, Diglipur, Mayabunder, Rangat, Car Nicobar', 10),
  ('chandigarh', 'Chandigarh', 'Chandigarh', 'Chandigarh', 10),
  ('dnhdd', 'Dadra and Nagar Haveli and Daman and Diu', 'Dadra and Nagar Haveli and Daman and Diu', 'Silvassa, Daman, Diu', 10),
  ('jammukashmir', 'Jammu and Kashmir', 'Jammu and Kashmir', 'Srinagar, Jammu, Anantnag, Baramulla, Udhampur, Kathua, Pulwama, Rajouri', 10),
  ('ladakh', 'Ladakh', 'Ladakh', 'Leh, Kargil', 10),
  ('lakshadweep', 'Lakshadweep', 'Lakshadweep', 'Kavaratti, Agatti, Minicoy, Amini, Andrott', 10),
  ('puducherry', 'Puducherry', 'Puducherry', 'Puducherry, Karaikal, Mahe, Yanam', 10)
on conflict (key) do nothing;

-- Local announcements stay 72 hours unless they carry a real end date (owner decision, 25 December 2026).
update public.ingest_sources set ttl_hours = 72 where key = 'telangana_gov' and ttl_hours = 168;

-- Next steps for the owner, shown in the admin calendar.
insert into public.admin_tasks (title, due_at, all_day, source_key, note)
select v.title, (v.day || 'T00:00:00+05:30')::timestamptz, true, v.source_key, v.note
from (values
  ('Connect the 10-minute timer', '2026-12-28', null, 'tagmate docs/ingestion.md, "Cloudflare timer". Until then GitHub starts the runs, often late'),
  ('Ask Puducherry DIPR for permission', '2026-12-30', 'puducherry_gov', 'Its policy asks for permission. https://py.gov.in/press-releases'),
  ('Ask Nagaland DIPR for permission', '2026-12-30', 'nagaland_dipr', 'No reuse policy is published. iprnagaland@gmail.com, after checking it on https://ipr.nagaland.gov.in/'),
  ('Ask Lakshadweep for permission', '2026-12-30', 'lakshadweep_gov', 'Its policy asks for permission by email. https://lakshadweep.gov.in/website-policies/')
) v(title, day, source_key, note)
where not exists (select 1 from public.admin_tasks t where t.title = v.title);

commit;

notify pgrst, 'reload schema';
