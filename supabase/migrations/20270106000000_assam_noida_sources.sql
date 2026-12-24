-- Assam and Noida / Greater Noida sources.
--   1. Adapters 'sachet' (official warnings of one state) and 'gdelt' (leads that can never be published).
--   2. ingest_cancel_items: a warning its issuer cancelled is withdrawn at once.
--   3. Source candidates, all off, with no rights recorded; the two regions for the daily research prompt.
-- Nothing starts fetching or publishing because of this file. Safe to re-run.
-- Apply before releasing the matching runner and admin page.

begin;

insert into public.ingest_adapters (key, name, generic, schedulable) values
  ('sachet', 'SACHET state warnings', true, true), ('gdelt', 'GDELT news leads (never published)', true, true)
on conflict (key) do nothing;

create or replace function public.ingest_cancel_items(p_source text, p_ids text[], p_run_id uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare r record; v_n integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'not authorized' using errcode = '42501'; end if;
  for r in select id, tag_id, revision from public.ingested_items
      where source = p_source and external_id = any (p_ids) and review_status in ('pending', 'approved') for update loop
    update public.tags set publish_status = 'draft' where id = r.tag_id;
    update public.ingested_items set review_status = 'withdrawn', withdrawn_at = now(), updated_at = now(),
      rejection_reason = 'cancelled by its issuer' where id = r.id;
    insert into public.ingest_publication_events (item_id, tag_id, action, method, revision, run_id, reason)
      values (r.id, r.tag_id, 'withdrawn', 'system', r.revision, p_run_id, 'cancelled by its issuer') on conflict do nothing;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.ingest_cancel_items(text, text[], uuid) from public, anon, authenticated;
grant execute on function public.ingest_cancel_items(text, text[], uuid) to service_role;

-- An address is a lead, not permission: every source is off until the owner decides its rights.
-- Working connectors.
insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, adapter_config, source_type, recommended_mode,
  interval_minutes, preferred_time, max_items, rights_state, credential_status, state, district, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://sachet.ndma.gov.in/CapFeed', 'https://sachet.ndma.gov.in/cap_public_website/rss/' || v.feed || '.xml',
  '{sachet.ndma.gov.in}', 'sachet', v.config::jsonb, 'html_adapter', 'manual', 360, null::time, 50, 'pending_permission', 'not_required', v.state, v.district,
  'Source: NDMA SACHET (https://sachet.ndma.gov.in)', 'Official warnings, word for word. Press Run to collect; every warning is reviewed. Not an emergency service'
from (values
  ('sachet_assam', 'SACHET warnings: Assam', 'rss_assam', '{}', 'Assam', null),
  ('sachet_noida', 'SACHET warnings: Noida', 'rss_uttar', '{"districts": ["144"]}', 'Uttar Pradesh', 'Gautam Buddha Nagar'),
  ('sachet_kerala', 'SACHET warnings: Kerala', 'rss_kerala', '{}', 'Kerala', null),
  ('sachet_karnataka', 'SACHET warnings: Karnataka', 'rss_karnataka', '{}', 'Karnataka', null),
  ('sachet_delhi', 'SACHET warnings: Delhi', 'rss_delhi', '{}', 'Delhi', null),
  ('sachet_haryana', 'SACHET warnings: Haryana', 'rss_haryana', '{}', 'Haryana', null)
) v(key, name, feed, config, state, district)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, preferred_time, max_items, rights_state, credential_status, state, district, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://www.gdeltproject.org/', 'https://api.gdeltproject.org/api/v2/doc/doc?query=' || v.query || '&mode=artlist&format=json&timespan=1d&maxrecords=25&sort=datedesc',
  '{api.gdeltproject.org}', 'gdelt', 'json_api', 'auto_collect', 1440, '06:00'::time, 25, 'pending_permission', 'not_required', v.state, v.district,
  'Found with the GDELT Project (https://www.gdeltproject.org/)', 'Leads for the editor only: the database refuses to publish them. Find an official page and write your own item'
from (values
  ('gdelt_assam', 'News leads: Assam', '%28Assam%20OR%20Guwahati%20OR%20Dibrugarh%20OR%20Silchar%20OR%20Jorhat%20OR%20Tezpur%29', 'Assam', null),
  ('gdelt_noida', 'News leads: Noida', '%28Noida%20OR%20%22Greater%20Noida%22%20OR%20%22Gautam%20Buddha%20Nagar%22%20OR%20Jewar%29', 'Uttar Pradesh', 'Gautam Buddha Nagar')
) v(key, name, query, state, district)
on conflict (key) do nothing;

-- Publisher feeds: the connector is ready, the permission is not.
insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode, interval_minutes,
  rights_state, credential_status, state, district, ttl_hours, terms_url, contact, notes) values
  ('tog_assam', 'Times of Guwahati', 'automatic', 'https://timesofguwahati.com/rss-feeds', 'https://timesofguwahati.com/rss/category/assam-news', '{timesofguwahati.com}', 'rss', 'rss', 'disabled', 360,
    'pending_permission', 'not_required', 'Assam', null, 48, null, null, 'Private publisher. Keep off until written permission to collect and republish'),
  ('amarujala_assam', 'Amar Ujala: Assam', 'automatic', 'https://www.amarujala.com/rss', 'https://www.amarujala.com/rss/assam.xml', '{www.amarujala.com}', 'rss', 'rss', 'disabled', 360,
    'pending_permission', 'not_required', 'Assam', null, 48, 'https://www.amarujala.com/terms-and-conditions', 'https://www.amarujala.com/contact-us', 'Terms restrict automatic collection and commercial reuse. Keep off until written permission'),
  ('amarujala_noida', 'Amar Ujala: Noida', 'automatic', 'https://www.amarujala.com/rss', 'https://www.amarujala.com/rss/noida.xml', '{www.amarujala.com}', 'rss', 'rss', 'disabled', 360,
    'pending_permission', 'not_required', 'Uttar Pradesh', 'Gautam Buddha Nagar', 48, 'https://www.amarujala.com/terms-and-conditions', 'https://www.amarujala.com/contact-us', 'Terms restrict automatic collection and commercial reuse. Keep off until written permission')
on conflict (key) do nothing;

-- By hand. Pages checked 24 December 2026.
insert into public.ingest_sources (key, name, kind, homepage, source_type, recommended_mode, interval_minutes, rights_state, credential_status, state, district, terms_url, contact, notes) values
  ('pb_shabd', 'Prasar Bharati SHABD', 'manual', 'https://shabd.prasarbharati.org/register', 'manual', 'manual', 1440, 'pending_permission', 'not_required', null, null,
    'https://shabd.prasarbharati.org/public/assets/shabd_legal_tandc.pdf', 'pb-shabd@prasarbharati.gov.in', 'Main source of licensed regional news. Owner registers as a publisher; an editor downloads and imports. Keep original dates and context. No public API is documented'),
  ('assam_dipr', 'Assam DIPR press releases', 'automatic', 'https://dipr.assam.gov.in/document/press-release', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Assam', null,
    'https://dipr.assam.gov.in/policy/copyright-policy', 'janasanyogassam1@gmail.com', 'Policy: reuse only after permission by email. Indexed releases were old: check each date'),
  ('assam_asdma', 'Assam disaster authority', 'automatic', 'https://asdma.assam.gov.in/information-and-services/press-release', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Assam', null,
    'https://asdma.assam.gov.in/policy/copyright-policy', 'sdma-assam@gov.in', 'Policy: reuse only after permission by email. Newest release seen: 3 June 2026. Use SACHET for current warnings'),
  ('guwahati_gmc', 'Guwahati Municipal Corporation', 'automatic', 'https://gmc.assam.gov.in/information-and-services/tenders-and-notifications', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Assam', 'Kamrup Metropolitan',
    'https://gmc.assam.gov.in/policy/copyright-policy', null, 'Policy: reuse only after permission by email. Skip tenders'),
  ('air_guwahati', 'Akashvani Guwahati', 'automatic', 'https://newsonair.gov.in/regional-units/guwahati/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Assam', null,
    null, null, 'To find stories only. No transcripts or audio; licensed text comes from SHABD'),
  ('gbn_district', 'Gautam Buddha Nagar district', 'automatic', 'https://gbnagar.nic.in/notice/public-notice/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttar Pradesh', 'Gautam Buddha Nagar',
    'https://gbnagar.nic.in/website-policies/', 'upgbn@nic.in', 'Policy: reuse only after permission by email. One notice listed, from February 2026. Press releases: https://gbnagar.nic.in/notice/press-release/'),
  ('noida_authority', 'Noida Authority', 'automatic', 'https://www.noidaauthority.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttar Pradesh', 'Gautam Buddha Nagar',
    null, null, 'News section. Reuse terms not found yet: ask'),
  ('nmrc', 'Noida Metro', 'automatic', 'https://www.nmrcnoida.com/Media/Press-Release', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttar Pradesh', 'Gautam Buddha Nagar',
    'https://www.nmrcnoida.com/terms-conditions', 'nmrc@nmrcnoida.com', 'Policy: no reproduction without permission. Timings, fares and service changes'),
  ('air_lucknow', 'Akashvani Lucknow', 'automatic', 'https://newsonair.gov.in/regional-units/lucknow/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttar Pradesh', null,
    null, null, 'To find stories only. No transcripts or audio; licensed text comes from SHABD'),
  ('noida_police', 'Noida police advisories', 'automatic', 'https://x.com/noidapolice', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttar Pradesh', 'Gautam Buddha Nagar',
    null, null, 'Read by hand only: no scraping of X, no reposted pictures. Traffic diversions and safety advice')
on conflict (key) do nothing;

insert into public.ingest_source_arenas (source_key, arena)
select k, a from (values ('alerts', '{sachet_assam,sachet_noida,sachet_kerala,sachet_karnataka,sachet_delhi,sachet_haryana,assam_asdma,noida_police}'::text[]),
  ('news', '{gdelt_assam,gdelt_noida,tog_assam,amarujala_assam,amarujala_noida,pb_shabd,assam_dipr,guwahati_gmc,air_guwahati,gbn_district,noida_authority,nmrc,air_lucknow}')) v(a, ks), unnest(ks) k
on conflict (source_key, arena) do nothing;

insert into public.ingest_regions (key, name, state, cities, items_per_day) values
  ('assam', 'Assam', 'Assam', 'Guwahati, Dibrugarh, Silchar, Jorhat, Tezpur, Tinsukia, Nagaon, Sivasagar, Bongaigaon', 10),
  ('noida', 'Noida / Greater Noida', 'Uttar Pradesh', 'Noida, Greater Noida, Dadri, Jewar', 10)
on conflict (key) do nothing;
-- Noida now has its own region; an edited list is left alone.
update public.ingest_regions set cities = 'New Delhi, Delhi' where key = 'delhi' and cities = 'New Delhi, Delhi, Noida';

commit;

notify pgrst, 'reload schema';
