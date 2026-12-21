-- Follow-up: approved ingested posts now carry state / country / hood_id
-- (feed scopes filter on them; the client fills them from Nominatim).
-- Values come from ingested_items.normalized; NULL when unknown.
-- Same signature, so grants from 20261220000000 are kept.

begin;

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
    state, country, hood_id,
    images, event_start, event_end, product_link, post_type,
    template_data, publish_status, published_at
  ) values (
    v_cfg.system_user_id, v_cfg.system_username, v_highlight, v_title, v_tag,
    (n->>'lat')::float8, (n->>'lng')::float8, v_expires_in, now(),
    nullif(left(btrim(n->>'state'), 100), ''),
    nullif(left(btrim(n->>'country'), 100), ''),
    nullif(left(btrim(n->>'hood_id'), 300), ''),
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

commit;
