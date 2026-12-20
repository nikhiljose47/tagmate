-- Content ingestion staging table. Backward-compatible: public.tags and the
-- Angular client are unchanged. External/manual items land here for review; on approval an
-- admin-only RPC atomically creates the public.tags row and links it.
-- NOT applied to production until the owner approves.

begin;

-- Admin allowlist (no admin concept existed before). Populate manually:
--   insert into public.admin_users (user_id, username) values ('<uid>', 'todbook');
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  created_at timestamptz not null default now()
);
alter table public.admin_users enable row level security;
-- No policies + revoked grants: ordinary users cannot read or self-grant admin.
revoke all on public.admin_users from anon, authenticated;

-- Singleton config naming the Todbook system account that owns ingested posts.
--   insert into public.ingest_config (system_user_id, system_username) values ('<uid>', 'todbook');
create table if not exists public.ingest_config (
  id boolean primary key default true check (id),
  system_user_id uuid not null references auth.users(id),
  system_username text not null
);
alter table public.ingest_config enable row level security;
revoke all on public.ingest_config from anon, authenticated;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.admin_users where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

create table if not exists public.ingested_items (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source ~ '^[a-z0-9_-]{2,40}$'),
  external_id text not null check (length(external_id) between 1 and 512),
  source_url text check (source_url is null or source_url ~* '^https://'),
  collected_at timestamptz not null default now(),
  expires_at timestamptz,
  normalized jsonb not null default '{}'::jsonb,
  attribution text,
  license text,
  review_status text not null default 'pending'
    check (review_status in ('pending', 'approved', 'rejected', 'expired')),
  rejection_reason text,
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  tag_id uuid references public.tags(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source, external_id)
);

create index if not exists ingested_items_review_idx
  on public.ingested_items (review_status, collected_at desc);

alter table public.ingested_items enable row level security;

revoke all on public.ingested_items from anon, authenticated;
-- Admins may read, submit and edit content; review state/tag link change
-- only through the approve/reject functions below. No hard deletes.
grant select, insert on public.ingested_items to authenticated;
grant update (source_url, expires_at, normalized, attribution, license, updated_at)
  on public.ingested_items to authenticated;

drop policy if exists ingested_items_admin_all on public.ingested_items;
drop policy if exists ingested_items_admin_select on public.ingested_items;
drop policy if exists ingested_items_admin_insert on public.ingested_items;
drop policy if exists ingested_items_admin_update on public.ingested_items;
create policy ingested_items_admin_select on public.ingested_items
  for select to authenticated using (public.is_admin());
create policy ingested_items_admin_insert on public.ingested_items
  for insert to authenticated
  with check (public.is_admin() and review_status = 'pending' and tag_id is null
              and reviewed_by is null);
create policy ingested_items_admin_update on public.ingested_items
  for update to authenticated
  using (public.is_admin() and review_status = 'pending')
  with check (public.is_admin());

-- Atomic approve: validate, insert into tags, link, mark approved.
-- Runs in one transaction (function body); row lock prevents double approval.
create or replace function public.approve_ingested_item(p_item_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.ingested_items;
  v_cfg public.ingest_config;
  n jsonb;
  v_tag_id uuid;
  v_title text;
  v_highlight text;
  v_tag text;
  v_link text;
  v_expires_in int;
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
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
    update public.ingested_items
      set review_status = 'expired', updated_at = now()
      where id = p_item_id;
    return null;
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
  if jsonb_typeof(n->'lat') <> 'number' or jsonb_typeof(n->'lng') <> 'number'
     or (n->>'lat')::float8 not between -90 and 90
     or (n->>'lng')::float8 not between -180 and 180 then
    raise exception 'invalid location' using errcode = '22023';
  end if;
  -- expires_in is minutes from tags.created_at (client: created_at +
  -- expires_in * 60_000 ms). created_at = approval time, so it is computed
  -- as validity remaining at PUBLICATION: minutes until expires_at, capped by
  -- an optional normalized expires_in duration. One of the two is required.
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

  insert into public.tags (
    user_id, username, highlight, title, tag, lat, lng, expires_in, created_at,
    images, event_start, event_end, product_link, post_type,
    template_data, publish_status, published_at
  ) values (
    v_cfg.system_user_id, v_cfg.system_username, v_highlight, v_title, v_tag,
    (n->>'lat')::float8, (n->>'lng')::float8, v_expires_in, now(),
    '{}'::text[],
    nullif(n->>'event_start', '')::timestamptz,
    nullif(n->>'event_end', '')::timestamptz,
    v_link, 'personal',
    jsonb_build_object(
      'ingest', jsonb_build_object(
        'item_id', v_item.id, 'source', v_item.source,
        'external_id', v_item.external_id, 'source_url', v_item.source_url,
        'attribution', v_item.attribution, 'license', v_item.license,
        'collected_at', v_item.collected_at,
        'approved_by', auth.uid())),
    'published', now()
  )
  returning id into v_tag_id;

  update public.ingested_items
    set review_status = 'approved', tag_id = v_tag_id,
        reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now()
    where id = p_item_id;

  return v_tag_id;
end;
$$;

create or replace function public.reject_ingested_item(p_item_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.ingested_items
    set review_status = 'rejected',
        rejection_reason = left(coalesce(p_reason, ''), 1000),
        reviewed_by = auth.uid(), reviewed_at = now(), updated_at = now()
    where id = p_item_id and review_status = 'pending';
  if not found then
    raise exception 'item not pending or not found' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.approve_ingested_item(uuid) from public, anon;
revoke all on function public.reject_ingested_item(uuid, text) from public, anon;
grant execute on function public.approve_ingested_item(uuid) to authenticated;
grant execute on function public.reject_ingested_item(uuid, text) to authenticated;

commit;
