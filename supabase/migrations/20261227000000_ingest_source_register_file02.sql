-- File 02: register the free-first content sources (events, jobs, offers, benefits, civic).
-- Additive and idempotent. Every source stays enabled=false / licensed=false: the owner flips
-- them in the admin Sources tab after confirming the evidence below. approval_mode stays 'manual'.
begin;

insert into public.ingest_sources (key, name, kind, enabled, licensed, license, homepage, notes,
  rights_state, terms_url, rights_evidence, verified_at, attribution_text, attribution_url, ttl_hours, cost_note, credential_status)
values
  ('techsnap', 'Techsnap events', 'automatic', false, false, 'CC BY 4.0', 'https://techsnap.in/events',
   'Events. No key. Feed has no coordinates: admin locates in review.',
   'pending_permission', 'https://techsnap.in/events/widget',
   'Feed JSON states "CC BY 4.0: free to use with a link to techsnap.in"; verified 2026-12-22 (454 items, ~136 physical/hybrid in Bengaluru, Delhi NCR, Kochi). Owner to confirm, then tick Licensed.',
   '2026-12-22', 'Tech events in India, by Techsnap', 'https://techsnap.in/events', 336, 'free', 'not_required'),
  ('kerala_psc', 'Kerala PSC notifications', 'automatic', false, false, 'Kerala PSC copyright policy', 'https://www.keralapsc.gov.in/notifications',
   'Jobs (statewide Kerala). Facts + official link only; no documents copied.',
   'pending_permission', 'https://keralapsc.gov.in/copyright',
   'Copyright page: material may be reproduced free of charge without permission if accurate, not misleading, source acknowledged; third-party material excluded. Verified 2026-12-22.',
   '2026-12-22', 'Kerala Public Service Commission', 'https://www.keralapsc.gov.in/notifications', 720, 'free', 'not_required'),
  ('kerala_iprd', 'Kerala I&PRD press releases', 'automatic', false, false, 'Kerala Govt copyright policy', 'https://pressrelease.kerala.gov.in/statewide',
   'Notices/benefits/civic (Malayalam, verbatim). All items tagged notice for manual review; category is never inferred.',
   'pending_permission', 'https://pressrelease.kerala.gov.in/copyright',
   'Copyright policy: free reproduction in any format if accurate, not misleading, source acknowledged; third-party material excluded. PIB RSS returned an empty channel on 2026-12-22, so this is the free official source.',
   '2026-12-22', 'Information & Public Relations Department, Government of Kerala', 'https://pressrelease.kerala.gov.in', 168, 'free', 'not_required'),
  ('jooble', 'Jooble jobs API', 'automatic', false, false, null, 'https://in.jooble.org/api/about',
   'Candidate (no adapter): needs a free API key; storage/republication rights unverified.',
   'pending_credentials', 'https://help.jooble.org/en/support/solutions/articles/60001448238-rest-api-documentation', null, null, null, null, null, 'free key (quota to verify)', 'missing'),
  ('adzuna', 'Adzuna jobs API', 'automatic', false, false, null, 'https://developer.adzuna.com/overview',
   'Candidate (no adapter): India availability + terms unconfirmed.',
   'pending_credentials', 'https://developer.adzuna.com/docs/terms_of_service', null, null, null, null, null, 'free tier (to verify)', 'missing'),
  ('tinkerhub', 'TinkerHub events (Kerala)', 'automatic', false, false, null, 'https://app-api.tinkerhub.org/v1/public/event/all',
   'Candidate (no adapter): public JSON works (13 events) but republishing rights are not stated.',
   'pending_permission', null, 'Public endpoint reachable 2026-12-22; no licence found. Ask TinkerHub for permission.', null, null, null, null, 'free', 'not_required'),
  ('myscheme', 'myScheme', 'automatic', false, false, null, 'https://www.myscheme.gov.in/',
   'Candidate (no adapter): authorized API access via API Setu required.',
   'pending_credentials', 'https://transactions.myscheme.gov.in/terms-of-use', null, null, null, null, null, 'free (authorization needed)', 'missing'),
  ('data_gov_in', 'data.gov.in / Kerala OGD', 'automatic', false, false, 'GODL-India (per dataset)', 'https://data.gov.in/',
   'Candidate (no adapter): needs specific dataset/resource URLs and per-dataset licence.',
   'pending_permission', 'https://data.gov.in/Godl', null, null, null, null, null, 'free', 'missing')
on conflict (key) do update set
  name = excluded.name, license = coalesce(public.ingest_sources.license, excluded.license),
  homepage = excluded.homepage, notes = excluded.notes,
  terms_url = excluded.terms_url, rights_evidence = excluded.rights_evidence, verified_at = excluded.verified_at,
  attribution_text = excluded.attribution_text, attribution_url = excluded.attribution_url,
  ttl_hours = excluded.ttl_hours, cost_note = excluded.cost_note;

-- Cuelinks: adapter exists but stays blocked on publisher credentials; never enabled here.
update public.ingest_sources set
  rights_state = case when licensed then rights_state else 'pending_credentials' end,
  credential_status = 'missing',
  terms_url = 'https://developers.cuelinks.com/docs/reference/offers/',
  rights_evidence = 'Endpoint /pub_api/v3/offers verified 2026-12-22 (401 without Authorization: Token). Needs publisher account + API key; confirm affiliate display terms.',
  verified_at = '2026-12-22', cost_note = 'free for publishers (commission model)',
  notes = 'Adapter built, disabled: needs CUELINKS_API_KEY. Offers are online-only (no map pin).'
where key = 'cuelinks';

commit;
