-- Source registry (10 arenas) and one database-driven scheduler.
--   1. ingest_sources gains feed, adapter, schedule, lease and health columns; ingest_source_arenas
--      maps a source to many arenas; ingest_adapters lists what the runner can really read.
--   2. Edits that change host, terms or adapter withdraw the rights decision until it is made again.
--   3. Modes: disabled, manual, auto_collect, auto_publish, paused. A global emergency pause.
--   4. The runner claims due sources with a lease, and reports success or failure (backoff, auto pause).
--   5. Rights, pause and mode are checked again, under lock, inside the publish transaction.
--   6. Seeds the approved 50 arena entries. Every new source is off, with no rights recorded.
-- Nothing starts fetching or publishing because of this file. Safe to re-run.
-- Rollback: select public.set_ingest_pause(true);

begin;

-- ── 1. Columns and tables ──────────────────────────────────────────────────
alter table public.ingest_sources
  add column if not exists source_type text not null default 'directory'
    check (source_type in ('rss', 'json_api', 'html_adapter', 'webhook', 'manual', 'directory', 'internal')),
  add column if not exists feed_url text check (feed_url is null or feed_url ~* '^https://'),
  add column if not exists adapter text,
  add column if not exists adapter_config jsonb not null default '{}'::jsonb check (jsonb_typeof(adapter_config) = 'object'),
  add column if not exists allowed_hosts text[] not null default '{}',
  add column if not exists state text check (length(state) <= 100),
  add column if not exists district text check (length(district) <= 100),
  add column if not exists recommended_mode text not null default 'manual'
    check (recommended_mode in ('disabled', 'manual', 'auto_collect', 'auto_publish')),
  add column if not exists schedule_enabled boolean not null default false,
  add column if not exists interval_minutes integer not null default 360 check (interval_minutes between 120 and 10080),
  add column if not exists preferred_time time,
  add column if not exists max_items integer not null default 200 check (max_items between 1 and 1000),
  add column if not exists max_requests integer not null default 40 check (max_requests between 1 and 200),
  add column if not exists max_run_minutes integer not null default 5 check (max_run_minutes between 1 and 10),
  add column if not exists next_due_at timestamptz,
  add column if not exists last_started_at timestamptz,
  add column if not exists last_success_at timestamptz,
  add column if not exists consecutive_failures integer not null default 0,
  add column if not exists last_error text check (length(last_error) <= 500),
  add column if not exists lease_token uuid,
  add column if not exists lease_until timestamptz,
  add column if not exists etag text check (length(etag) <= 500),
  add column if not exists last_modified text check (length(last_modified) <= 100),
  add column if not exists consent_per_item boolean not null default false,
  add column if not exists contact text check (length(contact) <= 500),
  add column if not exists contact_notes text check (length(contact_notes) <= 2000),
  add column if not exists follow_up_on date;

-- "Refused" and "not decided yet" were the same value.
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.ingest_sources'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%rights_state%' loop
    execute format('alter table public.ingest_sources drop constraint %I', c);
  end loop;
end $$;
alter table public.ingest_sources add constraint ingest_sources_rights_state_check
  check (rights_state in ('pending_credentials', 'pending_permission', 'enabled', 'paused', 'error', 'blocked'));

alter table public.ingest_config
  add column if not exists automation_paused boolean not null default false,
  add column if not exists last_tick_at timestamptz,
  add column if not exists tick_cron text;

create table if not exists public.ingest_adapters (
  key text primary key,
  name text not null,
  generic boolean not null default false,   -- works for any suitable feed_url
  schedulable boolean not null default true -- the shared scheduler can run it
);
insert into public.ingest_adapters (key, name, generic, schedulable) values
  ('rss', 'RSS / Atom feed', true, true), ('json_feed', 'JSON feed', true, true),
  ('blr_today', 'BLR Today', false, true), ('techsnap', 'Techsnap', false, true),
  ('kerala_psc', 'Kerala PSC', false, true), ('kerala_iprd', 'Kerala I&PRD', false, true),
  ('kerala_districts', 'Kerala districts', false, true), ('technopark', 'Technopark', false, true),
  ('asap_kerala', 'ASAP Kerala', false, true), ('bic_bengaluru', 'Bangalore International Centre', false, true),
  ('cuelinks', 'Cuelinks offers', false, true), ('ai_research', 'AI research', false, false)
on conflict (key) do nothing;

create table if not exists public.ingest_source_arenas (
  source_key text not null references public.ingest_sources(key) on delete cascade,
  arena text not null check (arena in ('news', 'sports', 'events', 'alerts', 'jobs', 'trade', 'offers', 'polls', 'social', 'partners')),
  label text check (length(label) <= 100),
  url text check (url is null or url ~* '^https://'),
  approach text check (length(approach) <= 300),
  primary key (source_key, arena)
);
alter table public.ingest_adapters enable row level security;
alter table public.ingest_source_arenas enable row level security;
revoke all on public.ingest_adapters, public.ingest_source_arenas from anon, authenticated;
grant select on public.ingest_adapters to authenticated;
grant select, insert, update, delete on public.ingest_source_arenas to authenticated;
drop policy if exists ingest_adapters_admin_select on public.ingest_adapters;
create policy ingest_adapters_admin_select on public.ingest_adapters for select to authenticated using (public.is_admin());
drop policy if exists ingest_source_arenas_admin on public.ingest_source_arenas;
create policy ingest_source_arenas_admin on public.ingest_source_arenas
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Existing sources keep their settings; only what the runner already does is written down.
update public.ingest_sources s set adapter = a.key, source_type = 'html_adapter'
  from public.ingest_adapters a where a.key = s.key and not a.generic and s.adapter is null;
update public.ingest_sources set source_type = 'manual' where kind = 'manual' and source_type = 'directory' and key like 'manual\_%';
-- Owner decision of 24 December 2026.
update public.ingest_sources set rights_state = 'blocked'
  where key in ('techsnap', 'blr_today') and not licensed and rights_state = 'pending_permission';

-- ── 2. Guard and audit ─────────────────────────────────────────────────────
create or replace function public._ingest_host(p_url text)
returns text language sql immutable set search_path = public as $$
  select lower(substring(p_url from '^https://([^/?#:@]+)(?::443)?(?:[/?#]|$)'))
$$;

create or replace function public._ingest_public_host(p_host text)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(p_host ~ '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$'
    and p_host !~ '\.(local|localhost|internal|lan|home|arpa|test|invalid)$', false)
$$;

create or replace function public._ingest_next_due(p_interval integer, p_time time, p_from timestamptz)
returns timestamptz language sql stable set search_path = public as $$
  -- A daily time is when the source becomes eligible; the next scheduler tick after it does the work.
  -- 15 minutes of slack: a tick that starts a little early must not skip a whole turn.
  select case when p_time is not null and p_interval >= 1440
    then (((p_from at time zone 'Asia/Kolkata')::date + p_time) at time zone 'Asia/Kolkata')
      + make_interval(days => p_interval / 1440
          - case when (((p_from at time zone 'Asia/Kolkata')::date + p_time) at time zone 'Asia/Kolkata') > p_from then 1 else 0 end)
    else p_from + make_interval(mins => p_interval - 15) end
$$;

create or replace function public._ingest_adapter(p_key text)
returns setof public.ingest_adapters language sql stable security definer set search_path = public as $$
  select * from public.ingest_adapters where key = p_key
$$;
revoke all on function public._ingest_adapter(text) from public, anon;
grant execute on function public._ingest_adapter(text) to authenticated, service_role;

create or replace function public.ingest_sources_policy_guard()
returns trigger language plpgsql set search_path = public as $$
declare v_host text; v_direct boolean := current_user = 'authenticated';
begin
  -- Direct edits from the admin app. Decisions go through the audited functions, which run as the owner.
  if v_direct and tg_op = 'INSERT' then
    new.licensed := false; new.approval_mode := 'manual'; new.schedule_enabled := false;
    new.enabled := new.enabled and new.kind = 'manual';
    if new.rights_state <> 'pending_credentials' then new.rights_state := 'pending_permission'; end if;
  elsif v_direct then
    if new.licensed is distinct from old.licensed or new.rights_state is distinct from old.rights_state
       or new.approval_mode is distinct from old.approval_mode or new.schedule_enabled is distinct from old.schedule_enabled
       or new.rights_evidence is distinct from old.rights_evidence or new.verified_at is distinct from old.verified_at then
      raise exception 'rights and mode are changed with their own controls' using errcode = '42501';
    end if;
  end if;

  if v_direct and new.feed_url is not null then
    v_host := public._ingest_host(new.feed_url);
    if not public._ingest_public_host(v_host) then
      raise exception 'the feed must be on a public https host' using errcode = '22023';
    end if;
    if cardinality(new.allowed_hosts) = 0 then new.allowed_hosts := array[v_host]; end if;
    if tg_op = 'UPDATE' then
      if new.allowed_hosts = old.allowed_hosts and v_host is distinct from public._ingest_host(old.feed_url) then
        new.allowed_hosts := array[v_host];
      end if;
    end if;
    if not v_host = any (new.allowed_hosts) then
      raise exception 'the feed host is not in the allowed hosts' using errcode = '22023';
    end if;
  end if;
  if v_direct and exists (select 1 from unnest(new.allowed_hosts) h where not public._ingest_public_host(h)) then
    raise exception 'allowed hosts must be public host names' using errcode = '22023';
  end if;
  if new.adapter is not null and not exists (select 1 from public._ingest_adapter(new.adapter)) then
    raise exception 'unknown adapter' using errcode = '22023';
  end if;

  if tg_op = 'UPDATE' then
    -- The rights decision was about another site, other terms or another way of reading it.
    if v_direct and (public._ingest_host(new.homepage) is distinct from public._ingest_host(old.homepage)
        or (new.feed_url is distinct from old.feed_url and new.feed_url is not null
            and public._ingest_host(new.feed_url) is distinct from coalesce(public._ingest_host(old.feed_url), public._ingest_host(old.homepage)))
        or not new.allowed_hosts <@ array_append(old.allowed_hosts, coalesce(public._ingest_host(old.homepage), ''))
        or new.terms_url is distinct from old.terms_url
        or new.adapter is distinct from old.adapter) then
      new.licensed := false; new.approval_mode := 'manual'; new.schedule_enabled := false;
      new.enabled := new.enabled and new.kind = 'manual';
      if old.rights_state in ('enabled', 'paused', 'error') then new.rights_state := 'pending_permission'; end if;
      new.last_success_at := null;
    end if;
    if new.feed_url is distinct from old.feed_url or new.adapter is distinct from old.adapter
       or new.adapter_config is distinct from old.adapter_config or new.permitted_fields is distinct from old.permitted_fields then
      new.etag := null; new.last_modified := null; -- read it all again, not "304 not modified"
    end if;
    if not new.schedule_enabled then
      new.next_due_at := null;
    elsif not old.schedule_enabled then
      new.next_due_at := now(); new.consecutive_failures := 0; new.last_error := null;
    elsif new.interval_minutes is distinct from old.interval_minutes or new.preferred_time is distinct from old.preferred_time then
      new.next_due_at := public._ingest_next_due(new.interval_minutes, new.preferred_time, coalesce(new.last_started_at, now()));
    end if;
  end if;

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

create or replace function public._ingest_source_rights(s public.ingest_sources)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('enabled', s.enabled, 'licensed', s.licensed, 'rights_state', s.rights_state,
    'approval_mode', s.approval_mode, 'license', s.license, 'rights_evidence', s.rights_evidence,
    'terms_url', s.terms_url, 'verified_at', s.verified_at, 'schedule_enabled', s.schedule_enabled,
    'name', s.name, 'homepage', s.homepage, 'feed_url', s.feed_url, 'adapter', s.adapter, 'adapter_config', s.adapter_config,
    'allowed_hosts', s.allowed_hosts, 'allowed_tags', s.allowed_tags, 'permitted_fields', s.permitted_fields,
    'interval_minutes', s.interval_minutes, 'preferred_time', s.preferred_time,
    'max_items', s.max_items, 'max_requests', s.max_requests)
$$;

-- ── 3. Rights, modes and the emergency pause ───────────────────────────────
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
    update public.ingest_sources set licensed = false, enabled = false, approval_mode = 'manual', schedule_enabled = false,
      rights_state = 'blocked',
      license = coalesce(v_license, license), rights_evidence = btrim(p_evidence),
      terms_url = coalesce(nullif(btrim(p_terms_url), ''), terms_url),
      verified_at = (now() at time zone 'Asia/Kolkata')::date, updated_at = now()
      where key = p_key;
  end if;
  if not found then
    raise exception 'source not found, or no licence or permission given' using errcode = '22023';
  end if;
end $$;

-- 'auto' is the old name of auto_publish, still sent by an older admin page.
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
    if exists (select 1 from public.ingest_source_arenas where source_key = p_key and arena = 'alerts') then
      raise exception 'emergency alerts need a dedicated monitored service, not this scheduler' using errcode = '22023';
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

create or replace function public.set_ingest_pause(p_paused boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_old boolean;
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  select automation_paused into v_old from public.ingest_config where id for update;
  if not found then raise exception 'ingest_config system account not set' using errcode = '55000'; end if;
  update public.ingest_config set automation_paused = coalesce(p_paused, true) where id;
  insert into public.ingest_source_events (source_key, actor, before, after) values ('*', auth.uid(),
    jsonb_build_object('automation_paused', v_old), jsonb_build_object('automation_paused', coalesce(p_paused, true)));
end $$;
revoke all on function public.set_ingest_pause(boolean) from public, anon;
grant execute on function public.set_ingest_pause(boolean) to authenticated;

create or replace function public.set_ingest_auto_approve(p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_old boolean;
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  select auto_approve_enabled into v_old from public.ingest_config where id for update;
  update public.ingest_config set auto_approve_enabled = coalesce(p_enabled, false) where id;
  insert into public.ingest_source_events (source_key, actor, before, after) values ('*', auth.uid(),
    jsonb_build_object('auto_approve_enabled', v_old), jsonb_build_object('auto_approve_enabled', coalesce(p_enabled, false)));
end $$;

-- ── 4. Scheduler (service role only) ───────────────────────────────────────
create or replace function public.ingest_record_tick(p_cron text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.ingest_config set last_tick_at = now(), tick_cron = coalesce(nullif(left(p_cron, 50), ''), tick_cron) where id;
end $$;

-- Takes one source: the named one (Run now), or the longest overdue one. No row = nothing to do.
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
    order by s.next_due_at nulls last limit 1 for update of s skip locked;
  if v_key is null then return; end if;
  return query update public.ingest_sources set lease_token = gen_random_uuid(), last_started_at = now(),
    lease_until = now() + make_interval(mins => max_run_minutes + 10) where key = v_key returning *;
end $$;

-- Asked after fetching and before writing: pausing, blocking or editing takes effect at once.
create or replace function public.ingest_lease_ok(p_key text, p_token uuid, p_scheduled boolean default false)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  return exists (select 1 from public.ingest_sources where key = p_key and lease_token = p_token
      and lease_until > now() and enabled and licensed and rights_state = 'enabled' and (schedule_enabled or not p_scheduled))
    and not (p_scheduled and coalesce((select automation_paused from public.ingest_config where id), true));
end $$;

create or replace function public.ingest_release_source(p_key text, p_token uuid, p_ok boolean, p_error text default null,
  p_retry_seconds integer default null, p_etag text default null, p_last_modified text default null)
returns void language plpgsql security definer set search_path = public as $$
declare s public.ingest_sources; v_fail integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  select * into s from public.ingest_sources where key = p_key and lease_token = p_token for update;
  if not found then return; end if;
  if p_ok then
    update public.ingest_sources set lease_token = null, lease_until = null, last_success_at = now(), consecutive_failures = 0,
      last_error = null, etag = left(p_etag, 500), last_modified = left(p_last_modified, 100),
      next_due_at = case when schedule_enabled then public._ingest_next_due(interval_minutes, preferred_time, last_started_at) end
      where key = p_key;
    return;
  end if;
  v_fail := s.consecutive_failures + 1;
  update public.ingest_sources set lease_token = null, lease_until = null, consecutive_failures = v_fail,
    last_error = left(left(coalesce(p_error, 'failed'), 450) || case when v_fail >= 5 then ' (paused after 5 failures)' else '' end, 500),
    rights_state = case when v_fail >= 5 and rights_state = 'enabled' then 'paused' else rights_state end,
    next_due_at = case when schedule_enabled then now() + greatest(make_interval(secs => least(coalesce(p_retry_seconds, 0), 604800)),
      make_interval(mins => (least(interval_minutes * power(2, least(v_fail, 10) - 1), 10080) * (0.9 + random() * 0.2))::integer)) end
    where key = p_key;
end $$;

-- The source changed an item. Waiting items nobody edited here are updated. Published ones only when they
-- were published automatically and still pass every rule; anything else stays as it is and is flagged.
alter table public.ingested_items add column if not exists source_revision integer;
create or replace function public.ingest_apply_source_change(
  p_source text, p_external_id text, p_normalized jsonb, p_expires_at timestamptz, p_run_id uuid default null)
returns text language plpgsql security definer set search_path = public as $$
declare i public.ingested_items; n jsonb; v_reason text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  select * into i from public.ingested_items where source = p_source and external_id = p_external_id for update;
  if not found or i.review_status not in ('pending', 'approved') then return 'ignored'; end if;
  if i.revision <> coalesce(i.source_revision, 1)
     or (i.review_status = 'approved' and i.first_publish_method is distinct from 'auto') then
    update public.ingested_items set review_note = 'changed_at_source: check by hand' where id = i.id;
    return 'flagged';
  end if;
  n := i.normalized || jsonb_strip_nulls(p_normalized);
  if n->>'title' ~ '<[a-zA-Z/!]' or coalesce(n->>'highlight', '') ~ '<[a-zA-Z/!]' then return 'ignored'; end if;
  begin
    update public.ingested_items set normalized = n, expires_at = coalesce(p_expires_at, expires_at), updated_at = now(),
      source_revision = revision + case when n is distinct from normalized then 1 else 0 end, review_note = 'updated_from_source'
      where id = i.id returning * into i;
    if i.review_status = 'approved' then
      perform 1 from public.ingest_sources where key = p_source for share;
      v_reason := public._ingest_auto_reason(i.id);
      if v_reason is not null then raise exception '%', v_reason; end if;
      update public.tags set title = n->>'title', highlight = coalesce(nullif(btrim(n->>'highlight'), ''), n->>'title'),
        event_start = nullif(n->>'event_start', '')::timestamptz, event_end = nullif(n->>'event_end', '')::timestamptz,
        lat = (n->>'lat')::float8, lng = (n->>'lng')::float8,
        expires_in = greatest(1, ceil(extract(epoch from (i.expires_at - created_at)) / 60)::integer) where id = i.tag_id;
      insert into public.ingest_publication_events (item_id, tag_id, action, method, revision, run_id, reason)
        values (i.id, i.tag_id, 'updated', 'auto', i.revision, p_run_id, 'changed at the source') on conflict do nothing;
    end if;
  exception when others then
    update public.ingested_items set review_note = left('changed_at_source: ' || sqlerrm, 500)
      where source = p_source and external_id = p_external_id;
    return 'flagged';
  end;
  return 'updated';
end $$;

revoke all on function public.ingest_record_tick(text), public.ingest_claim_source(text), public.ingest_lease_ok(text, uuid, boolean),
  public.ingest_release_source(text, uuid, boolean, text, integer, text, text),
  public.ingest_apply_source_change(text, text, jsonb, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.ingest_record_tick(text), public.ingest_claim_source(text), public.ingest_lease_ok(text, uuid, boolean),
  public.ingest_release_source(text, uuid, boolean, text, integer, text, text),
  public.ingest_apply_source_change(text, text, jsonb, timestamptz, uuid) to service_role;

-- ── 5. Publishing: as in 20261228000000, plus the lines marked NEW ─────────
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
  -- NEW: the lock makes a pause or block that is being saved right now win.
  select * into v_src from public.ingest_sources where key = v_item.source for share;
  if not found or v_item.permission_state = 'blocked'
     or (v_src.kind = 'automatic' and (not v_src.licensed or v_src.rights_state not in ('enabled', 'paused')))
     -- NEW: direct submissions may carry their own recorded permission, item by item.
     or (v_src.kind = 'manual' and v_src.rights_state not in ('enabled', 'paused')
         and not (v_src.consent_per_item and v_src.rights_state <> 'blocked'
           and v_item.permission_state = 'first_party_consent' and length(btrim(coalesce(v_item.license, ''))) >= 10)) then
    raise exception 'source rights not confirmed' using errcode = '42501';
  end if;
  if p_method = 'auto' and (v_cfg.automation_paused or not v_cfg.auto_approve_enabled or not v_src.enabled
      or v_src.rights_state <> 'enabled' or v_src.approval_mode <> 'auto') then -- NEW
    raise exception 'automatic publishing is paused' using errcode = '42501';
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
  if v_cfg.automation_paused then return 'global_pause'; end if; -- NEW
  select * into v_src from public.ingest_sources where key = v_item.source;
  if not found then return 'source_unregistered'; end if;
  if v_src.kind <> 'automatic' then return 'manual_source'; end if;
  if v_src.approval_mode <> 'auto' then return 'source_manual_mode'; end if;
  if not v_src.enabled or v_src.rights_state <> 'enabled' then return 'source_paused_or_not_enabled'; end if;
  if not v_src.licensed then return 'source_unlicensed'; end if;
  if v_src.auto_since is null or greatest(v_item.collected_at, v_item.updated_at) < v_src.auto_since then return 'legacy_item'; end if;
  if v_item.permission_state in ('unknown', 'blocked') then return 'permission_' || v_item.permission_state; end if;
  n := v_item.normalized;
  if n->>'tag' in ('alert', 'health', 'help') then return 'needs_a_person'; end if; -- NEW: emergency, health, personal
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

-- ── 6. What the admin page shows ──────────────────────────────────────────
create or replace function public.ingest_automation_status()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_today timestamptz := date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
begin
  if not public.is_admin() then raise exception 'not authorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'auto_approve_enabled', coalesce((select auto_approve_enabled from public.ingest_config where id), false),
    'allow_unlocated_posts', coalesce((select allow_unlocated_posts from public.ingest_config where id), false),
    'automation_paused', coalesce((select automation_paused from public.ingest_config where id), false),
    'last_tick_at', (select last_tick_at from public.ingest_config where id),
    'tick_cron', (select tick_cron from public.ingest_config where id),
    'published_today', (select count(distinct item_id) from public.ingest_publication_events where action = 'published' and created_at >= v_today),
    'stats', coalesce((select jsonb_object_agg(s.k, jsonb_strip_nulls(jsonb_build_object(
        'published_24h', p.n, 'live', l.n, 'pending', w.n, 'today', r.today, 'last_run', r.last_run))) from
          (select key k from public.ingest_sources) s
        left join (select i.source, count(distinct e.item_id) n from public.ingest_publication_events e join public.ingested_items i on i.id = e.item_id
          where e.action = 'published' and e.created_at > now() - interval '24 hours' group by 1) p on p.source = s.k
        left join (select i.source, count(*) n from public.ingested_items i join public.tags t on t.id = i.tag_id
          where i.review_status = 'approved' and t.publish_status = 'published'
            and coalesce(t.event_end, t.created_at + make_interval(mins => t.expires_in)) > now() group by 1) l on l.source = s.k
        left join (select source, count(*) n from public.ingested_items where review_status = 'pending' group by 1) w on w.source = s.k
        left join (select source,
            jsonb_build_object('runs', count(*) filter (where created_at >= v_today),
              'new', sum((counts->>'inserted')::int) filter (where created_at >= v_today),
              'duplicate', sum((counts->>'duplicate')::int) filter (where created_at >= v_today),
              'rejected', sum((counts->>'rejected')::int) filter (where created_at >= v_today)) today,
            (array_agg(jsonb_build_object('id', id, 'status', status, 'error', error, 'created_at', created_at) order by created_at desc))[1] last_run
          from public.ingest_runs where mode = 'write' and created_at > now() - interval '30 days' group by 1) r on r.source = s.k), '{}'::jsonb),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'name', name, 'kind', kind, 'enabled', enabled,
        'licensed', licensed, 'rights_state', rights_state, 'approval_mode', approval_mode,
        'mode', case when rights_state = 'paused' then 'paused' when approval_mode = 'auto' then 'auto' else 'manual' end,
        'allowed_tags', allowed_tags, 'policy_version', policy_version, 'health', health) order by key)
      from public.ingest_sources), '[]'::jsonb));
end $$;

-- ── 7. Registry: off, with no rights recorded. The address is a lead, not permission. ──
insert into public.ingest_sources (key, name, kind, homepage, source_type, recommended_mode, interval_minutes,
  rights_state, credential_status, consent_per_item, state, notes) values
  ('pib', 'PIB', 'automatic', 'https://www.pib.gov.in/', 'directory', 'auto_collect', 240, 'pending_permission', 'not_required', false, null, 'Official releases, RSS if confirmed'),
  ('igod_districts', 'Indian district directory', 'automatic', 'https://igod.gov.in/districts', 'directory', 'manual', 240, 'pending_permission', 'not_required', false, null, 'Find specific district feeds; rights per site'),
  ('tn_gov', 'Tamil Nadu government', 'automatic', 'https://www.tn.gov.in/', 'directory', 'manual', 240, 'pending_permission', 'not_required', false, 'Tamil Nadu', 'Press releases/notices, verified routes'),
  ('playo', 'Playo', 'automatic', 'https://playo.co/partner-with-us', 'directory', 'manual', 240, 'pending_permission', 'not_required', false, null, 'Request partner feed; existing platform listings not scrape'),
  ('hudle', 'Hudle', 'automatic', 'https://hudle.in/', 'directory', 'manual', 240, 'pending_permission', 'not_required', false, null, 'Request partner schedule/feed'),
  ('humans_of_football', 'Humans of Football', 'automatic', 'https://hudle.in/pages/humans-of-football', 'directory', 'manual', 240, 'pending_permission', 'not_required', false, null, 'Direct organizers, pickup games'),
  ('aiff', 'AIFF', 'automatic', 'https://www.the-aiff.com/calendar', 'directory', 'manual', 240, 'pending_permission', 'not_required', false, null, 'Restricted in earlier agent audit; keep off until written clearance'),
  ('bcci', 'BCCI', 'automatic', 'https://www.bcci.tv/', 'directory', 'manual', 240, 'pending_permission', 'not_required', false, null, 'Request authorized fixtures; no unauthorized data reuse'),
  ('incredible_india', 'Incredible India', 'automatic', 'https://www.incredibleindia.gov.in/en/festivals-and-events', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Official event leads; verify permissions'),
  ('kerala_tourism', 'Kerala Tourism', 'automatic', 'https://www.keralatourism.org/', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, 'Kerala', 'Event-specific publisher permissions'),
  ('karnataka_tourism', 'Karnataka Tourism', 'automatic', 'https://karnatakatourism.org/', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, 'Karnataka', 'Restricted in earlier audit; no blanket approval'),
  ('allevents', 'AllEvents', 'automatic', 'https://allevents.in/', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Organizer partnership / permitted link discovery'),
  ('sachet', 'SACHET', 'automatic', 'https://sachet.ndma.gov.in/CapFeed', 'directory', 'disabled', 360, 'pending_permission', 'not_required', false, null, 'Official CAP RSS, special reliability gate'),
  ('imd', 'IMD', 'automatic', 'https://api.imd.gov.in/public/api_reference.html', 'directory', 'disabled', 360, 'pending_credentials', 'missing', false, null, 'Official API, account/whitelist/terms; special gate'),
  ('ksdma', 'KSDMA', 'automatic', 'https://sdma.kerala.gov.in/', 'directory', 'disabled', 360, 'pending_permission', 'not_required', false, 'Kerala', 'Official state notices, permitted feeds only'),
  ('cwc_flood', 'Central Water Commission', 'automatic', 'https://ffs.india-water.gov.in/', 'directory', 'disabled', 360, 'pending_permission', 'not_required', false, null, 'Official flood forecasting; confirm feed'),
  ('incois', 'INCOIS', 'automatic', 'https://incois.gov.in/', 'directory', 'disabled', 360, 'pending_permission', 'not_required', false, null, 'Official coastal warning feed if authorized'),
  ('ncs', 'NCS', 'automatic', 'https://ncs.gov.in/', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Authorized vacancy supply; screen deceptive listings'),
  ('state_employment', 'State employment portals', 'automatic', 'https://ncs.gov.in/devPortalList', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Directory only; individual state sources'),
  ('apprenticeship_india', 'Apprenticeship India', 'automatic', 'https://www.apprenticeshipindia.gov.in/', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Public authorized openings, no private profile data'),
  ('cppp', 'CPPP', 'automatic', 'https://www.eprocure.gov.in/', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Official tender IDs, deadlines; approved access'),
  ('gem_bids', 'GeM bids', 'automatic', 'https://bidplus.gem.gov.in/all-bids', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Official bid links; verify permission'),
  ('indiamart', 'IndiaMART', 'automatic', 'https://corporate.indiamart.com/buy-leads/', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Commercial lead rights required; no reselling without permission'),
  ('tradeindia', 'TradeIndia', 'automatic', 'https://www.tradeindia.com/', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Direct leads or partnership, no unauthorized redistribution'),
  ('google_maps_local', 'Local businesses (Google Maps)', 'manual', 'https://maps.google.com/', 'manual', 'manual', 360, 'pending_permission', 'not_required', true, null, 'Contact businesses, first-party buyer/seller requirements with consent'),
  ('magicpin', 'Magicpin', 'automatic', 'https://partners.magicpin.in/partners', 'directory', 'manual', 360, 'pending_permission', 'not_required', false, null, 'Merchant partnership; no scraping'),
  ('instagram_business', 'Instagram business pages', 'manual', 'https://www.instagram.com/', 'manual', 'manual', 360, 'pending_permission', 'not_required', true, null, 'Contact public business accounts, permission for reposts'),
  ('facebook_pages', 'Facebook business pages', 'manual', 'https://www.facebook.com/', 'manual', 'manual', 360, 'pending_permission', 'not_required', true, null, 'Direct merchant submissions, not social scraping'),
  ('mygov', 'MyGov', 'automatic', 'https://www.mygov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', false, null, 'Link to public polls if allowed; do not copy votes'),
  ('facebook_groups', 'Resident associations', 'manual', 'https://www.facebook.com/groups/', 'manual', 'manual', 1440, 'pending_permission', 'not_required', true, null, 'Contact admins; voluntary topic submissions'),
  ('meetup', 'Meetup organizers', 'manual', 'https://www.meetup.com/', 'manual', 'manual', 1440, 'pending_permission', 'not_required', true, null, 'Ask organisers, original poll questions'),
  ('todbook_polls', 'Original Todbook polls', 'manual', 'https://todbook.com/', 'internal', 'manual', 1440, 'pending_permission', 'not_required', true, null, 'Internal first-party content, real votes only'),
  ('eventbrite', 'Eventbrite', 'automatic', 'https://www.eventbrite.com/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', false, null, 'Authorized event listings, not attendees'),
  ('todbook_adult', 'Todbook adult submissions', 'manual', 'https://todbook.com/', 'internal', 'manual', 1440, 'pending_permission', 'not_required', true, null, 'Adult-only, separate moderated consent flow; no automatic personal profile publication'),
  ('squadd', 'Squadd', 'automatic', 'https://squadd.in/find-players', 'directory', 'manual', 1440, 'pending_permission', 'not_required', false, null, 'Ask for content partnership; no player records'),
  ('whatsapp_direct', 'Club/WhatsApp direct submissions', 'manual', 'https://www.whatsapp.com/', 'manual', 'manual', 1440, 'pending_permission', 'not_required', true, null, 'Opt-in direct submissions only; no private group scraping')
on conflict (key) do nothing;

insert into public.ingest_source_arenas (source_key, arena, label, url, approach)
select v.* from (values
  ('kerala_iprd', 'news', 'Kerala PRD', 'https://pressrelease.kerala.gov.in/', 'Authorized releases, district selector; existing adapter'),
  ('pib', 'news', 'PIB', 'https://www.pib.gov.in/', 'Official releases, RSS if confirmed'),
  ('igod_districts', 'news', 'Indian district directory', 'https://igod.gov.in/districts', 'Find specific district feeds; rights per site'),
  ('tn_gov', 'news', 'Tamil Nadu government', 'https://www.tn.gov.in/', 'Press releases/notices, verified routes'),
  ('data_gov_in', 'news', 'Open Government Data', 'https://data.gov.in/', 'Dataset-specific API and licence'),
  ('playo', 'sports', 'Playo', 'https://playo.co/partner-with-us', 'Request partner feed; existing platform listings not scrape'),
  ('hudle', 'sports', 'Hudle', 'https://hudle.in/', 'Request partner schedule/feed'),
  ('humans_of_football', 'sports', 'Humans of Football', 'https://hudle.in/pages/humans-of-football', 'Direct organizers, pickup games'),
  ('aiff', 'sports', 'AIFF', 'https://www.the-aiff.com/calendar', 'Restricted in earlier agent audit; keep off until written clearance'),
  ('bcci', 'sports', 'BCCI', 'https://www.bcci.tv/', 'Request authorized fixtures; no unauthorized data reuse'),
  ('incredible_india', 'events', 'Incredible India', 'https://www.incredibleindia.gov.in/en/festivals-and-events', 'Official event leads; verify permissions'),
  ('kerala_tourism', 'events', 'Kerala Tourism', 'https://www.keralatourism.org/', 'Event-specific publisher permissions'),
  ('karnataka_tourism', 'events', 'Karnataka Tourism', 'https://karnatakatourism.org/', 'Restricted in earlier audit; no blanket approval'),
  ('allevents', 'events', 'AllEvents', 'https://allevents.in/', 'Organizer partnership / permitted link discovery'),
  ('bic_bengaluru', 'events', 'Bangalore International Centre', 'https://bangaloreinternationalcentre.org/events/event-calendar/', 'Existing adapter, needs rights approval'),
  ('sachet', 'alerts', 'SACHET', 'https://sachet.ndma.gov.in/CapFeed', 'Official CAP RSS, special reliability gate'),
  ('imd', 'alerts', 'IMD', 'https://api.imd.gov.in/public/api_reference.html', 'Official API, account/whitelist/terms; special gate'),
  ('ksdma', 'alerts', 'KSDMA', 'https://sdma.kerala.gov.in/', 'Official state notices, permitted feeds only'),
  ('cwc_flood', 'alerts', 'Central Water Commission', 'https://ffs.india-water.gov.in/', 'Official flood forecasting; confirm feed'),
  ('incois', 'alerts', 'INCOIS', 'https://incois.gov.in/', 'Official coastal warning feed if authorized'),
  ('ncs', 'jobs', 'NCS', 'https://ncs.gov.in/', 'Authorized vacancy supply; screen deceptive listings'),
  ('state_employment', 'jobs', 'State employment portals', 'https://ncs.gov.in/devPortalList', 'Directory only; individual state sources'),
  ('kerala_psc', 'jobs', 'Kerala PSC', 'https://www.keralapsc.gov.in/', 'Existing adapter; verify notices/rights'),
  ('technopark', 'jobs', 'Technopark', 'https://technopark.in/', 'Existing adapter; source access and rights clearance'),
  ('apprenticeship_india', 'jobs', 'Apprenticeship India', 'https://www.apprenticeshipindia.gov.in/', 'Public authorized openings, no private profile data'),
  ('cppp', 'trade', 'CPPP', 'https://www.eprocure.gov.in/', 'Official tender IDs, deadlines; approved access'),
  ('gem_bids', 'trade', 'GeM bids', 'https://bidplus.gem.gov.in/all-bids', 'Official bid links; verify permission'),
  ('indiamart', 'trade', 'IndiaMART', 'https://corporate.indiamart.com/buy-leads/', 'Commercial lead rights required; no reselling without permission'),
  ('tradeindia', 'trade', 'TradeIndia', 'https://www.tradeindia.com/', 'Direct leads or partnership, no unauthorized redistribution'),
  ('google_maps_local', 'trade', 'Local businesses (discovery)', 'https://maps.google.com/', 'Contact businesses, first-party buyer/seller requirements with consent'),
  ('cuelinks', 'offers', 'Cuelinks', 'https://cuelinks.docs.apiary.io/', 'Existing adapter, credentials and merchant campaign approval'),
  ('magicpin', 'offers', 'Magicpin', 'https://partners.magicpin.in/partners', 'Merchant partnership; no scraping'),
  ('instagram_business', 'offers', 'Instagram business pages', 'https://www.instagram.com/', 'Contact public business accounts, permission for reposts'),
  ('facebook_pages', 'offers', 'Facebook business pages', 'https://www.facebook.com/', 'Direct merchant submissions, not social scraping'),
  ('google_maps_local', 'offers', 'Local restaurants and shops', 'https://maps.google.com/', 'Own offers submitted by merchant, permission for media'),
  ('mygov', 'polls', 'MyGov', 'https://www.mygov.in/', 'Link to public polls if allowed; do not copy votes'),
  ('igod_districts', 'polls', 'District consultations', 'https://igod.gov.in/districts', 'Discover consultation topics; original Todbook polls'),
  ('facebook_groups', 'polls', 'Resident associations', 'https://www.facebook.com/groups/', 'Contact admins; voluntary topic submissions'),
  ('meetup', 'polls', 'Meetup community organizers', 'https://www.meetup.com/', 'Ask organisers, original poll questions'),
  ('todbook_polls', 'polls', 'Original Todbook polls', 'https://todbook.com/', 'Internal first-party content, real votes only'),
  ('meetup', 'social', 'Meetup social groups', 'https://www.meetup.com/', 'Organizer permission for public adult meetups'),
  ('eventbrite', 'social', 'Eventbrite', 'https://www.eventbrite.com/', 'Authorized event listings, not attendees'),
  ('allevents', 'social', 'AllEvents social listings', 'https://allevents.in/', 'Organizer consent; no profiles'),
  ('google_maps_local', 'social', 'Cafés/social clubs', 'https://maps.google.com/', 'First-party social events'),
  ('todbook_adult', 'social', 'Todbook adult submissions', 'https://todbook.com/', 'Adult-only, separate moderated consent flow; no automatic personal profile publication'),
  ('squadd', 'partners', 'Squadd', 'https://squadd.in/find-players', 'Ask for content partnership; no player records'),
  ('playo', 'partners', 'Playo', 'https://playo.co/', 'Canonical source #6 with partner arena mapping'),
  ('hudle', 'partners', 'Hudle', 'https://hudle.in/', 'Canonical source #7 with partner arena mapping'),
  ('meetup', 'partners', 'Meetup activity groups', 'https://www.meetup.com/', 'Contact group admins for approved sessions'),
  ('whatsapp_direct', 'partners', 'Club/WhatsApp direct submissions', 'https://www.whatsapp.com/', 'Opt-in direct submissions only; no private group scraping'),
  ('kerala_districts', 'news', null, null, null), ('ai_research', 'news', null, null, null), ('myscheme', 'news', null, null, null),
  ('techsnap', 'events', null, null, null), ('blr_today', 'events', null, null, null), ('tinkerhub', 'events', null, null, null),
  ('asap_kerala', 'jobs', null, null, null), ('jooble', 'jobs', null, null, null), ('adzuna', 'jobs', null, null, null),
  ('manual_event', 'events', null, null, null), ('manual_job', 'jobs', null, null, null), ('manual_business', 'offers', null, null, null),
  ('manual_scheme', 'news', null, null, null), ('manual_gov', 'news', null, null, null), ('manual_civic', 'news', null, null, null)
) v(source_key, arena, label, url, approach) join public.ingest_sources s on s.key = v.source_key
on conflict (source_key, arena) do nothing;

-- Suggested settings for sources that existed before; their switches and rights are not touched.
update public.ingest_sources set state = 'Kerala', interval_minutes = 240, recommended_mode = 'auto_collect'
  where key in ('kerala_iprd', 'kerala_districts') and state is null;
update public.ingest_sources set state = 'Kerala' where key in ('kerala_psc', 'technopark', 'asap_kerala') and state is null;
update public.ingest_sources set state = 'Karnataka' where key = 'bic_bengaluru' and state is null;

-- PIB: connected, but still off and undecided. On 24 December 2026 both feeds and the policy page answered
-- 403 Access Denied to our reader. Test it first: Actions > ingest > dry-run, source "pib".
update public.ingest_sources set adapter = 'rss', source_type = 'rss',
  feed_url = 'https://pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3', allowed_hosts = '{pib.gov.in,www.pib.gov.in}',
  terms_url = 'https://www.pib.gov.in/ContentPage.aspx?lang=1&menuid=3622&reg=17',
  attribution_text = 'Press Information Bureau, Government of India', attribution_url = 'https://www.pib.gov.in/',
  allowed_tags = '{notice}', ttl_hours = 168, interval_minutes = 240,
  notes = 'Alternative feed: https://www.pib.gov.in/RssMain.aspx?ModId=6&Lang=1&Regid=3&reg=48. Both refused our reader (403) on 2026-12-24.'
  where key = 'pib' and adapter is null and feed_url is null;

commit;

notify pgrst, 'reload schema';
