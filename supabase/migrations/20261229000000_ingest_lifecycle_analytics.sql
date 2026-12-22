-- File 04: nullable coordinates, source-cancellation lifecycle, calendar analytics (admin only).
-- Additive/non-destructive. Back up first. Enable ingest_config.allow_unlocated_posts only after the
-- Angular release that tolerates null lat/lng is deployed.
begin;

-- 1) Posts without a map position (state/national/online). Local map posts still need real coordinates:
--    auto/manual publication refuses coordinates-less posts unless allow_unlocated_posts and a non-local scope.
alter table public.tags alter column lat drop not null;
alter table public.tags alter column lng drop not null;

-- 2) Cancellation lifecycle: only an item missing from TWO consecutive complete, successful reads is withdrawn.
alter table public.ingested_items add column if not exists missed_runs integer not null default 0;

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
      if r.tag_id is not null then
        update public.tags set expires_in = greatest(1, ceil(extract(epoch from (now() - created_at)) / 60)::int) where id = r.tag_id;
      end if;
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

-- 3) Calendar analytics. p_from..p_to are IST dates, inclusive. Day popup = (d, d); month = (1st, last).
-- Only recorded data: unavailable values are JSON null (never 0); zero means "recorded, none".
create or replace function public.admin_calendar_analytics(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz := (p_from::timestamp) at time zone 'Asia/Kolkata';
  v_to timestamptz := ((p_to + 1)::timestamp) at time zone 'Asia/Kolkata';
  v_out jsonb;
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 62 then raise exception 'range must be 1..62 days' using errcode = '22023'; end if;
  with
  it as (
    select i.*, a.name as area_name, a.state as area_state,
      coalesce(nullif(btrim(i.normalized->>'state'), ''), a.state) as st,
      case when lower(coalesce(i.normalized->>'online_only', '')) = 'true' then 'online'
           when i.region_scope = 'city' then 'local'
           when i.region_scope in ('district', 'state') then 'regional'
           when i.region_scope = 'national' then 'national' else 'unknown' end as scope,
      (jsonb_typeof(i.normalized->'lat') = 'number' and jsonb_typeof(i.normalized->'lng') = 'number') as has_geo
    from public.ingested_items i left join public.ingest_areas a on a.key = i.area_key
  ),
  pub as (select * from it where first_published_at >= v_from and first_published_at < v_to),
  col as (select * from it where collected_at >= v_from and collected_at < v_to),
  led as (select e.action, e.method, i.source from public.ingest_publication_events e join public.ingested_items i on i.id = e.item_id
          where e.created_at >= v_from and e.created_at < v_to),
  rn as (select * from public.ingest_runs where coalesce(started_at, created_at) >= v_from and coalesce(started_at, created_at) < v_to)
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'totals', jsonb_build_object(
      'published', (select count(*) from pub),
      'auto', (select count(*) from pub where first_publish_method = 'auto'),
      'manual', (select count(*) from pub where first_publish_method = 'manual'),
      'unknown_method', (select count(*) from pub where first_publish_method is null or first_publish_method = 'unknown'),
      'new_collected', (select count(*) from col),
      'updated', (select count(*) from led where action in ('updated', 'restored')),
      'withdrawn', (select count(*) from led where action = 'withdrawn'),
      'expired', (select count(*) from led where action = 'expired') + (select count(*) from it where review_status = 'expired' and updated_at >= v_from and updated_at < v_to),
      'rejected', (select count(*) from led where action = 'rejected'),
      -- Duplicates are dropped at insert, so only runs record them; null when no run was recorded.
      'duplicates', (select sum(nullif(counts->>'duplicate', '')::numeric) from rn)),
    'scope', jsonb_build_object(
      'published', coalesce((select jsonb_object_agg(scope, c) from (select scope, count(*) c from pub group by 1) x), '{}'::jsonb),
      'collected', coalesce((select jsonb_object_agg(scope, c) from (select scope, count(*) c from col group by 1) x), '{}'::jsonb)),
    'by_tag', coalesce((select jsonb_object_agg(t, jsonb_build_object('published', p, 'collected', c))
      from (select t, coalesce((select count(*) from pub where coalesce(normalized->>'tag', '?') = t), 0) p,
                   coalesce((select count(*) from col where coalesce(normalized->>'tag', '?') = t), 0) c
            from (select distinct coalesce(normalized->>'tag', '?') t from (select normalized from pub union all select normalized from col) u) tt) y), '{}'::jsonb),
    'by_source', coalesce((select jsonb_object_agg(s, jsonb_build_object('published', p, 'collected', c))
      from (select s, (select count(*) from pub where source = s) p, (select count(*) from col where source = s) c
            from (select distinct source s from (select source from pub union all select source from col) u) ss) y), '{}'::jsonb),
    'states', coalesce((select jsonb_agg(jsonb_build_object('state', st, 'published', p, 'collected', c) order by st)
      from (select st, (select count(*) from pub where pub.st is not distinct from s.st) p, (select count(*) from col where col.st is not distinct from s.st) c
            from (select distinct st from (select st from pub union all select st from col) u) s) y), '[]'::jsonb),
    -- All configured areas always listed (zero rows are real zeros); items with no area key go to "unassigned".
    'areas', coalesce((select jsonb_agg(jsonb_build_object(
        'key', a.key, 'name', a.name, 'state', a.state,
        'published', (select count(*) from pub where pub.area_key = a.key),
        'collected', (select count(*) from col where col.area_key = a.key),
        'pending', (select count(*) from col where col.area_key = a.key and review_status = 'pending'),
        'blocked', (select count(*) from col where col.area_key = a.key and review_status = 'rights_blocked'),
        'unresolved', (select count(*) from col where col.area_key = a.key and not has_geo),
        'by_tag', coalesce((select jsonb_object_agg(t, c) from (select coalesce(normalized->>'tag', '?') t, count(*) c from pub where pub.area_key = a.key group by 1) z), '{}'::jsonb),
        'by_source', coalesce((select jsonb_object_agg(source, c) from (select source, count(*) c from pub where pub.area_key = a.key group by 1) z), '{}'::jsonb)
      ) order by a.state, a.name) from public.ingest_areas a), '[]'::jsonb),
    'unassigned', jsonb_build_object(
      'published', (select count(*) from pub where area_key is null),
      'collected', (select count(*) from col where area_key is null),
      'by_state', coalesce((select jsonb_agg(jsonb_build_object('state', st, 'published', p, 'collected', c) order by st)
        from (select st, (select count(*) from pub where pub.area_key is null and pub.st is not distinct from s.st) p,
                         (select count(*) from col where col.area_key is null and col.st is not distinct from s.st) c
              from (select distinct st from (select st from pub where area_key is null union all select st from col where area_key is null) u) s) y), '[]'::jsonb)),
    'unresolved_locations', jsonb_build_object(
      'total', (select count(*) from col where not has_geo),
      'by_source', coalesce((select jsonb_object_agg(source, c) from (select source, count(*) c from col where not has_geo group by 1) z), '{}'::jsonb)),
    'runs', coalesce((select jsonb_agg(jsonb_build_object(
        'source', s, 'runs', n, 'failed', f, 'last_status', ls, 'last_error', left(le, 200),
        'fetched', t_f, 'new', t_n, 'duplicate', t_d, 'blocked', t_b, 'pending', t_p, 'auto_published', t_a,
        'requests', t_req, 'usd', t_usd) order by s)
      from (select source s, count(*) n, count(*) filter (where status = 'failed') f,
              (array_agg(status order by coalesce(started_at, created_at) desc))[1] ls,
              (array_agg(error order by coalesce(started_at, created_at) desc) filter (where error is not null))[1] le,
              sum(nullif(counts->>'fetched', '')::numeric) t_f, sum(nullif(counts->>'new', '')::numeric) t_n,
              sum(nullif(counts->>'duplicate', '')::numeric) t_d, sum(nullif(counts->>'blocked', '')::numeric) t_b,
              sum(nullif(counts->>'pending', '')::numeric) t_p, sum(nullif(counts->>'auto_published', '')::numeric) t_a,
              sum(nullif(counts->>'requests', '')::numeric) t_req, sum(nullif(counts->>'usd', '')::numeric) t_usd
            from rn group by source) y), '[]'::jsonb),
    'warnings', coalesce((select jsonb_agg(jsonb_build_object('source', source, 'area', area_key, 'note', review_note, 'n', c) order by c desc)
      from (select source, area_key, review_note, count(*) c from col
            where review_note is not null and review_note <> 'auto_published' group by 1, 2, 3 limit 40) y), '[]'::jsonb),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'name', name, 'enabled', enabled, 'licensed', licensed,
        'rights_state', rights_state, 'quota', health->'quota', 'last_error', health->>'last_error', 'cost_note', cost_note) order by key)
      from public.ingest_sources where kind = 'automatic'), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $$;
revoke all on function public.admin_calendar_analytics(date, date) from public, anon;
grant execute on function public.admin_calendar_analytics(date, date) to authenticated;

-- Posts behind one location row (area key, or unassigned by state) for the same IST range.
create or replace function public.admin_calendar_location_items(
  p_from date, p_to date, p_area text default null, p_state text default null, p_limit int default 50)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_from timestamptz := (p_from::timestamp) at time zone 'Asia/Kolkata';
  v_to timestamptz := ((p_to + 1)::timestamp) at time zone 'Asia/Kolkata';
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_to < p_from or p_to - p_from > 62 then raise exception 'range must be 1..62 days' using errcode = '22023'; end if;
  return coalesce((select jsonb_agg(x) from (
    select i.id, i.normalized->>'title' as title,
           coalesce(nullif(i.normalized->>'venue', ''), nullif(i.normalized->>'hood_id', '')) as venue,
           i.source, i.source_url, i.review_status, i.first_publish_method as method, i.normalized->>'tag' as tag,
           case when jsonb_typeof(i.normalized->'lat') = 'number' then (i.normalized->>'lat')::float8 end as lat,
           case when jsonb_typeof(i.normalized->'lng') = 'number' then (i.normalized->>'lng')::float8 end as lng,
           i.location_precision, i.review_note, i.first_published_at, i.collected_at, i.normalized->>'event_start' as event_start
    from public.ingested_items i
    where ((i.first_published_at >= v_from and i.first_published_at < v_to) or (i.collected_at >= v_from and i.collected_at < v_to))
      and ((p_area is not null and i.area_key = p_area)
        or (p_area is null and i.area_key is null and coalesce(nullif(btrim(i.normalized->>'state'), ''), '') = coalesce(p_state, '')))
    order by coalesce(i.first_published_at, i.collected_at) desc
    limit least(greatest(p_limit, 1), 200)) x), '[]'::jsonb);
end $$;
revoke all on function public.admin_calendar_location_items(date, date, text, text, int) from public, anon;
grant execute on function public.admin_calendar_location_items(date, date, text, text, int) to authenticated;

commit;
