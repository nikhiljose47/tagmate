-- Todbook File 03: automation + server-enforced auto approval.
-- Additive. Builds on 20261226. Adds: global auto toggle, deterministic auto-eligibility with recorded
-- reason codes, unlocated (state/national) publishing behind an owner flag, admin controls.
-- Back up before applying; rollback = set auto_approve_enabled=false and pause sources (no destructive step).
begin;

alter table public.ingest_config
  add column if not exists auto_approve_enabled boolean not null default false,
  add column if not exists allow_unlocated_posts boolean not null default false;
alter table public.ingested_items
  add column if not exists review_note text check (length(review_note) <= 500);

-- Pausing an auto source must keep its mode (auto_publish still requires rights_state = 'enabled'),
-- so the guard accepts rights_state 'paused' alongside 'enabled'.
create or replace function public.ingest_sources_policy_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.approval_mode = 'auto' and (new.rights_state not in ('enabled', 'paused') or new.kind <> 'automatic'
       or not new.licensed or cardinality(new.allowed_tags) = 0) then
    raise exception 'auto approval needs an automatic, licensed, rights-enabled source with allowed categories'
      using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    if new.approval_mode = 'auto' then new.auto_since := now(); end if;
  elsif new.approval_mode is distinct from old.approval_mode
     or new.allowed_tags is distinct from old.allowed_tags
     or new.allowed_regions is distinct from old.allowed_regions
     or new.rights_state is distinct from old.rights_state
     or new.licensed is distinct from old.licensed then
    new.policy_version := old.policy_version + 1;
    -- Resuming/pausing must not re-open the legacy backlog: keep the original auto_since while auto.
    new.auto_since := case when new.approval_mode <> 'auto' then null
                           when old.approval_mode = 'auto' then old.auto_since else now() end;
  end if;
  return new;
end $$;

create or replace function public._publish_ingested_item(
  p_item_id uuid, p_method text, p_actor uuid, p_run_id uuid, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.ingested_items;
  v_src public.ingest_sources;
  v_cfg public.ingest_config;
  n jsonb;
  v_tag_id uuid;
  v_title text;
  v_highlight text;
  v_tag text;
  v_link text;
  v_expires_in int;
  v_images text[] := '{}'::text[];
  v_has_geo boolean := true;
begin
  select * into v_cfg from public.ingest_config where id;
  if not found then
    raise exception 'ingest_config system account not set' using errcode = '55000';
  end if;
  select * into v_item from public.ingested_items where id = p_item_id for update;
  if not found then
    raise exception 'item not found' using errcode = 'P0002';
  end if;
  if v_item.review_status <> 'pending' or v_item.tag_id is not null then
    raise exception 'item is not pending' using errcode = '22023';
  end if;
  if v_item.expires_at is not null and v_item.expires_at <= now() then
    update public.ingested_items set review_status = 'expired', updated_at = now() where id = p_item_id;
    insert into public.ingest_publication_events (item_id, action, method, actor, revision, run_id, reason)
      values (p_item_id, 'expired', 'system', p_actor, v_item.revision, p_run_id, 'expired before publish')
      on conflict do nothing;
    return null;
  end if;

  -- Rights: never overridable by a human approval.
  select * into v_src from public.ingest_sources where key = v_item.source;
  if not found or v_item.permission_state = 'blocked'
     or (v_src.kind = 'automatic' and (not v_src.licensed or v_src.rights_state not in ('enabled', 'paused')))
     or (v_src.kind = 'manual' and v_src.rights_state not in ('enabled', 'paused')) then
    raise exception 'source rights not confirmed' using errcode = '42501';
  end if;

  n := v_item.normalized;
  v_title := nullif(btrim(n->>'title'), '');
  v_highlight := coalesce(nullif(btrim(n->>'highlight'), ''), v_title);
  v_tag := nullif(btrim(n->>'tag'), '');
  v_link := nullif(btrim(n->>'product_link'), '');

  if v_highlight is null or length(v_highlight) > 2000 then
    raise exception 'invalid highlight/title' using errcode = '22023';
  end if;
  if v_tag is null then
    raise exception 'missing category (tag)' using errcode = '22023';
  end if;
  -- Coordinates are never invented. Without them only state/national scoped posts may publish,
  -- and only if the owner enabled ingest_config.allow_unlocated_posts (needs tags.lat/lng nullable).
  if jsonb_typeof(n->'lat') is distinct from 'number' and jsonb_typeof(n->'lng') is distinct from 'number'
     and v_cfg.allow_unlocated_posts and v_item.region_scope in ('state', 'national') then
    v_has_geo := false;
  elsif jsonb_typeof(n->'lat') <> 'number' or jsonb_typeof(n->'lng') <> 'number'
     or (n->>'lat')::float8 not between -90 and 90
     or (n->>'lng')::float8 not between -180 and 180 then
    raise exception 'invalid location' using errcode = '22023';
  end if;
  if n ? 'expires_in' and (jsonb_typeof(n->'expires_in') <> 'number'
     or (n->>'expires_in')::numeric <= 0
     or (n->>'expires_in')::numeric <> trunc((n->>'expires_in')::numeric)) then
    raise exception 'invalid expires_in' using errcode = '22023';
  end if;
  v_expires_in := least(
    (n->>'expires_in')::int,
    case when v_item.expires_at is not null
      then ceil(extract(epoch from (v_item.expires_at - now())) / 60)::int end);
  if v_expires_in is null or v_expires_in <= 0 then
    raise exception 'expires_in or expires_at required' using errcode = '22023';
  end if;
  if v_link is not null and v_link !~* '^https://' then
    raise exception 'unsafe link' using errcode = '22023';
  end if;
  if v_highlight ~ '<[a-zA-Z/!]' or coalesce(v_title, '') ~ '<[a-zA-Z/!]' then
    raise exception 'raw html not allowed' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.ingested_items o join public.tags t on t.id = o.tag_id
    where o.id <> v_item.id and o.review_status = 'approved'
      and t.created_at + make_interval(mins => t.expires_in) > now()
      and ((v_item.source_url is not null and o.source_url = v_item.source_url)
        or (lower(btrim(o.normalized->>'title')) = lower(v_title)
            and abs((o.normalized->>'lat')::float8 - (n->>'lat')::float8) < 0.001
            and abs((o.normalized->>'lng')::float8 - (n->>'lng')::float8) < 0.001))
  ) then
    raise exception 'duplicate of an already published post' using errcode = '23505';
  end if;
  if jsonb_typeof(n->'images') = 'array' and jsonb_array_length(n->'images') > 0 then
    if nullif(btrim(v_item.license), '') is null then
      raise exception 'images need a recorded license/permission' using errcode = '22023';
    end if;
    select coalesce(array_agg(value), '{}') into v_images
      from (select value from jsonb_array_elements_text(n->'images') limit 4) x;
    if exists (select 1 from unnest(v_images) u where u !~* '^https://[^\s<>"]+$') then
      raise exception 'unsafe image url' using errcode = '22023';
    end if;
  end if;

  insert into public.tags (
    user_id, username, highlight, title, tag, lat, lng, expires_in, created_at,
    state, country, hood_id,
    images, event_start, event_end, product_link, post_type,
    template_data, publish_status, published_at
  ) values (
    v_cfg.system_user_id, v_cfg.system_username, v_highlight, v_title, v_tag,
    case when v_has_geo then (n->>'lat')::float8 end, case when v_has_geo then (n->>'lng')::float8 end, v_expires_in, now(),
    nullif(left(btrim(n->>'state'), 100), ''),
    nullif(left(btrim(n->>'country'), 100), ''),
    nullif(left(btrim(n->>'hood_id'), 300), ''),
    v_images,
    nullif(n->>'event_start', '')::timestamptz,
    nullif(n->>'event_end', '')::timestamptz,
    v_link, 'personal',
    jsonb_build_object(
      'ingest', jsonb_build_object(
        'item_id', v_item.id, 'source', v_item.source,
        'external_id', v_item.external_id, 'source_url', v_item.source_url,
        'attribution', coalesce(v_item.attribution, v_src.attribution_text),
        'license', v_item.license,
        'collected_at', v_item.collected_at,
        'approval_method', p_method, 'approved_by', p_actor)),
    'published', now()
  )
  returning id into v_tag_id;

  update public.ingested_items
    set review_status = 'approved', tag_id = v_tag_id,
        reviewed_by = p_actor, reviewed_at = now(), updated_at = now(),
        first_published_at = coalesce(first_published_at, now()),
        first_publish_method = coalesce(first_publish_method, p_method)
    where id = p_item_id;

  insert into public.ingest_publication_events (item_id, tag_id, action, method, actor, policy_version, revision, run_id, reason)
    values (p_item_id, v_tag_id,
            case when v_item.first_published_at is null then 'published' else 'restored' end,
            p_method, p_actor, v_src.policy_version, v_item.revision, p_run_id, left(p_reason, 1000))
    on conflict (item_id, action, revision) do nothing;

  return v_tag_id;
end;
$$;
revoke all on function public._publish_ingested_item(uuid, text, uuid, uuid, text) from public, anon, authenticated;

-- Deterministic auto-eligibility. NULL = eligible, otherwise a reason code. One rule set, used by
-- auto_publish_ingested_item and visible to File 04 via ingested_items.review_note.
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
  select * into v_src from public.ingest_sources where key = v_item.source;
  if not found then return 'source_unregistered'; end if;
  if v_src.kind <> 'automatic' then return 'manual_source'; end if;
  if v_src.approval_mode <> 'auto' then return 'source_manual_mode'; end if;
  if not v_src.enabled or v_src.rights_state <> 'enabled' then return 'source_paused_or_not_enabled'; end if;
  if not v_src.licensed then return 'source_unlicensed'; end if;
  if v_src.auto_since is null or greatest(v_item.collected_at, v_item.updated_at) < v_src.auto_since then return 'legacy_item'; end if;
  if v_item.permission_state in ('unknown', 'blocked') then return 'permission_' || v_item.permission_state; end if;
  n := v_item.normalized;
  if not (coalesce(n->>'tag', '') = any (v_src.allowed_tags)) then return 'category_not_allowed'; end if;
  if cardinality(v_src.allowed_regions) > 0 and coalesce(v_item.area_key, '') <> all (v_src.allowed_regions) then
    return 'region_not_allowed';
  end if;
  if lower(coalesce(n->>'needs_review', '')) = 'true' then return 'needs_review:' || coalesce(n->>'review_reason', 'flagged'); end if;
  if v_item.expires_at is null or v_item.expires_at < now() + interval '1 hour' then return 'expiry_unknown_or_imminent'; end if;
  if v_item.source_url is null or v_item.source_url !~* '^https://' then return 'no_source_url'; end if;
  if coalesce(btrim(n->>'title'), '') = '' then return 'no_title'; end if;
  if n->>'tag' = 'event' and nullif(n->>'event_start', '') is null then return 'event_date_unknown'; end if;
  v_geo := jsonb_typeof(n->'lat') = 'number' and jsonb_typeof(n->'lng') = 'number';
  if v_geo then
    if coalesce(v_item.location_precision, '') not in ('exact', 'venue') then return 'location_not_verified'; end if;
  elsif not (v_cfg.allow_unlocated_posts and v_item.region_scope in ('state', 'national')) then
    return 'no_coordinates';
  end if;
  return null;
end $$;
revoke all on function public._ingest_auto_reason(uuid) from public, anon, authenticated;

create or replace function public.auto_publish_ingested_item(p_item_id uuid, p_run_id uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_item public.ingested_items; v_src public.ingest_sources; v_reason text; v_tag uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_item from public.ingested_items where id = p_item_id;
  if not found or v_item.review_status <> 'pending' then return null; end if;
  v_reason := public._ingest_auto_reason(p_item_id);
  if v_reason is not null then
    update public.ingested_items set review_note = 'auto_skipped: ' || v_reason where id = p_item_id;
    return null;
  end if;
  select * into v_src from public.ingest_sources where key = v_item.source;
  begin
    v_tag := public._publish_ingested_item(p_item_id, 'auto', null, p_run_id,
      format('auto policy v%s source %s', v_src.policy_version, v_src.key));
  exception when others then
    -- Publication failed: sub-transaction rolled back, item stays pending, nothing is logged as published.
    update public.ingested_items set review_note = left('auto_failed: ' || sqlerrm, 500) where id = p_item_id;
    return null;
  end;
  if v_tag is not null then
    update public.ingested_items set review_note = 'auto_published' where id = p_item_id;
  end if;
  return v_tag;
end $$;
revoke all on function public.auto_publish_ingested_item(uuid, uuid) from public, anon, authenticated;
grant execute on function public.auto_publish_ingested_item(uuid, uuid) to service_role;

-- Admin controls (File 04 renders them). Global toggle + per-source Auto/Manual/Paused.
create or replace function public.set_ingest_auto_approve(p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.ingest_config set auto_approve_enabled = coalesce(p_enabled, false) where id;
end $$;
revoke all on function public.set_ingest_auto_approve(boolean) from public, anon;
grant execute on function public.set_ingest_auto_approve(boolean) to authenticated;

create or replace function public.set_ingest_source_mode(p_key text, p_mode text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  if p_mode not in ('auto', 'manual', 'paused') then raise exception 'mode must be auto, manual or paused' using errcode = '22023'; end if;
  if p_mode = 'paused' then
    update public.ingest_sources set rights_state = 'paused' where key = p_key and rights_state = 'enabled';
  elsif p_mode = 'manual' then
    update public.ingest_sources set approval_mode = 'manual', rights_state = case when rights_state = 'paused' then 'enabled' else rights_state end where key = p_key;
  else
    update public.ingest_sources set rights_state = case when rights_state = 'paused' then 'enabled' else rights_state end, approval_mode = 'auto' where key = p_key;
  end if;
  if not found then raise exception 'source not found or not eligible for that mode' using errcode = '22023'; end if;
end $$;
revoke all on function public.set_ingest_source_mode(text, text) from public, anon;
grant execute on function public.set_ingest_source_mode(text, text) to authenticated;

create or replace function public.ingest_automation_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'auto_approve_enabled', coalesce((select auto_approve_enabled from public.ingest_config where id), false),
    'allow_unlocated_posts', coalesce((select allow_unlocated_posts from public.ingest_config where id), false),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'name', name, 'kind', kind, 'enabled', enabled,
        'licensed', licensed, 'rights_state', rights_state, 'approval_mode', approval_mode,
        'mode', case when rights_state = 'paused' then 'paused' when approval_mode = 'auto' then 'auto' else 'manual' end,
        'allowed_tags', allowed_tags, 'policy_version', policy_version, 'health', health) order by key)
      from public.ingest_sources), '[]'::jsonb));
end $$;
revoke all on function public.ingest_automation_status() from public, anon;
grant execute on function public.ingest_automation_status() to authenticated;

commit;
