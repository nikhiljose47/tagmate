-- Maharashtra, Tamil Nadu, Telangana and West Bengal sources. Needs 20270106000000.
-- Every source is off, with no rights recorded. Nothing starts fetching or publishing because of this file. Safe to re-run.
begin;

insert into public.ingest_adapters (key, name, generic, schedulable) values ('wb_events', 'West Bengal culture events', false, true)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, allowed_hosts, adapter, source_type, recommended_mode, interval_minutes, preferred_time, max_items,
  rights_state, credential_status, state, license, terms_url, attribution_text, notes) values
  ('wb_events', 'West Bengal culture events', 'automatic', 'https://icad.wb.gov.in/events/upcoming-events.php', '{icad.wb.gov.in}', 'wb_events', 'html_adapter', 'auto_collect', 1440, '06:00', 50,
    'pending_permission', 'not_required', 'West Bengal', null, 'https://icad.wb.gov.in/copyright.php', 'Source: Information & Cultural Affairs Department, Government of West Bengal (https://icad.wb.gov.in)',
    'About 2 to 4 programmes a month, in Bengali. A person sets the place on the map. Notices are by hand: https://icad.wb.gov.in/notice.php. Never use the News & Media page: newspaper clippings')
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://sachet.ndma.gov.in/CapFeed', 'https://sachet.ndma.gov.in/cap_public_website/rss/' || v.feed || '.xml',
  '{sachet.ndma.gov.in}', 'sachet', 'html_adapter', 'manual', 360, 50, 'pending_permission', 'not_required', v.state,
  'Source: NDMA SACHET (https://sachet.ndma.gov.in)', 'Official warnings, word for word. Press Run to collect; every warning is reviewed. Not an emergency service'
from (values
  ('sachet_maharashtra', 'SACHET warnings: Maharashtra', 'rss_maharashtra', 'Maharashtra'),
  ('sachet_tamilnadu', 'SACHET warnings: Tamil Nadu', 'rss_tamil', 'Tamil Nadu'),
  ('sachet_telangana', 'SACHET warnings: Telangana', 'rss_telangana', 'Telangana'),
  ('sachet_westbengal', 'SACHET warnings: West Bengal', 'rss_west', 'West Bengal')
) v(key, name, feed, state)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, preferred_time, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://www.gdeltproject.org/', 'https://api.gdeltproject.org/api/v2/doc/doc?query=' || v.query || '%20sourcecountry%3Aindia&mode=artlist&format=json&timespan=1d&maxrecords=25&sort=datedesc',
  '{api.gdeltproject.org}', 'gdelt', 'json_api', 'auto_collect', 1440, '06:00'::time, 25, 'pending_permission', 'not_required', v.state,
  'Found with the GDELT Project (https://www.gdeltproject.org/)', 'Leads for the editor only: the database refuses to publish them. Find an official page and write your own item'
from (values
  ('gdelt_maharashtra', 'News leads: Maharashtra', '%28Maharashtra%20OR%20Mumbai%20OR%20Pune%20OR%20Nagpur%20OR%20Nashik%20OR%20Thane%20OR%20Kolhapur%29', 'Maharashtra'),
  ('gdelt_tamilnadu', 'News leads: Tamil Nadu', '%28%22Tamil%20Nadu%22%20OR%20Chennai%20OR%20Coimbatore%20OR%20Madurai%20OR%20Tiruchirappalli%20OR%20Tiruppur%20OR%20Tirunelveli%29', 'Tamil Nadu'),
  ('gdelt_telangana', 'News leads: Telangana', '%28Telangana%20OR%20Hyderabad%20OR%20Secunderabad%20OR%20Warangal%20OR%20Karimnagar%20OR%20Nizamabad%20OR%20Khammam%29', 'Telangana'),
  ('gdelt_westbengal', 'News leads: West Bengal', '%28%22West%20Bengal%22%20OR%20Kolkata%20OR%20Howrah%20OR%20Siliguri%20OR%20Durgapur%20OR%20Asansol%20OR%20Darjeeling%29', 'West Bengal')
) v(key, name, query, state)
on conflict (key) do nothing;

-- Feeds that work (read on 25 December 2026) and wait for permission.
insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode, interval_minutes,
  rights_state, credential_status, state, district, ttl_hours, attribution_text, notes) values
  ('mahasamvad', 'MahaSamvad (Maharashtra DGIPR)', 'automatic', 'https://mahasamvad.in/', 'https://mahasamvad.in/feed/', '{mahasamvad.in}', 'rss', 'rss', 'auto_collect', 360,
    'pending_permission', 'not_required', 'Maharashtra', null, 48, 'Source: MahaSamvad, DGIPR, Government of Maharashtra (https://mahasamvad.in)',
    'Best new feed: several posts a day, in Marathi. No reuse terms found: ask first. Skip ceremonies and politics. Daily digest to read by hand: https://t.me/s/MahaDGIPR (no scraping)'),
  ('hyderabad_metro', 'Hyderabad Metro', 'automatic', 'https://hmrl.co.in/media-releases/', 'https://hmrl.co.in/feed/', '{hmrl.co.in}', 'rss', 'rss', 'auto_collect', 1440,
    'pending_permission', 'not_required', 'Telangana', 'Hyderabad', 72, 'Source: Hyderabad Metro Rail Ltd (https://hmrl.co.in)', 'All rights reserved: ask first. A few posts a month, many about officials')
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, source_type, recommended_mode, interval_minutes, rights_state, credential_status, state, district, terms_url, contact, notes) values
  ('pune_metro', 'Pune Metro', 'automatic', 'https://punemetrorail.org/PressRelease.aspx', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Maharashtra', 'Pune', null, null, 'All rights reserved: ask first. Many entries are old: check each date'),
  ('pune_district', 'Pune district', 'automatic', 'https://pune.gov.in/en/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Maharashtra', 'Pune', 'https://pune.gov.in/en/website-policies/', null, 'Policy: reuse only after permission by email'),
  ('mumbai_district', 'Mumbai City district', 'automatic', 'https://mumbaicity.gov.in/en/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Maharashtra', 'Mumbai City', 'https://mumbaicity.gov.in/en/website-policies/', null, 'Policy: reuse only after permission by email'),
  ('tn_dipr', 'Tamil Nadu DIPR press releases', 'automatic', 'https://dipr.tn.gov.in/press-release1.html', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Tamil Nadu', null, null, null, 'Pick a date on the page. No reuse terms found: ask for a feed'),
  ('chennai_gcc', 'Greater Chennai Corporation', 'automatic', 'https://www.chennaicorporation.gov.in/gcc/latest-news/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Tamil Nadu', 'Chennai', null, null, 'Current civic news, in Tamil. No reuse terms found: ask first'),
  ('chennai_district', 'Chennai district', 'automatic', 'https://chennai.nic.in/category/press-release/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Tamil Nadu', 'Chennai', 'https://chennai.nic.in/website-policies/', null, 'Policy: reuse only after permission by email. Useful and current: scholarships, jobs, sports'),
  ('chennai_metro', 'Chennai Metro', 'automatic', 'https://chennaimetrorail.org/press-release/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Tamil Nadu', 'Chennai', 'https://chennaimetrorail.org/terms-conditions/', null, 'All rights reserved: ask first. Its feed holds site pages, not news'),
  ('hyderabad_district', 'Hyderabad district', 'automatic', 'https://hyderabad.telangana.gov.in/category/press-release/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Telangana', 'Hyderabad', 'https://hyderabad.telangana.gov.in/website-policies/', null, 'Policy: reuse only after permission by email'),
  ('invest_telangana', 'Invest Telangana', 'automatic', 'https://invest.telangana.gov.in/press-releases/', 'directory', 'manual', 10080, 'pending_permission', 'not_required', 'Telangana', null, 'https://invest.telangana.gov.in/terms-conditions/', null, 'All rights reserved. Only real openings, never projected jobs'),
  ('hyderabad_ghmc', 'Greater Hyderabad Municipal Corporation', 'automatic', 'https://www.ghmc.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Telangana', 'Hyderabad', 'https://www.ghmc.gov.in/terms_conditions.aspx', null, 'All rights reserved: ask first'),
  ('kolkata_kmc', 'Kolkata Municipal Corporation', 'automatic', 'https://www.kmcgov.in/KMCPortal/jsp/KMCPortalHome1.jsp', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'West Bengal', 'Kolkata', null, null, 'Health and civic notices. No reuse terms found: ask first')
on conflict (key) do nothing;
-- Their entries carry no category of ours: without one every item is refused. Not in allowed_tags, so nothing publishes by itself.
update public.ingest_sources set adapter_config = adapter_config || '{"tag": "notice"}'
  where key in ('mahasamvad', 'hyderabad_metro', 'tog_assam', 'amarujala_assam', 'amarujala_noida') and not adapter_config ? 'tag';
-- Known since 20270105; the address to ask is new.
update public.ingest_sources set contact = 'stateportal@telangana.gov.in' where key = 'telangana_gov' and contact is null;

insert into public.ingest_source_arenas (source_key, arena)
select k, a from (values ('alerts', '{sachet_maharashtra,sachet_tamilnadu,sachet_telangana,sachet_westbengal}'::text[]), ('events', '{wb_events}'), ('jobs', '{invest_telangana}'),
  ('news', '{gdelt_maharashtra,gdelt_tamilnadu,gdelt_telangana,gdelt_westbengal,mahasamvad,hyderabad_metro,pune_metro,pune_district,mumbai_district,tn_dipr,chennai_gcc,chennai_district,chennai_metro,hyderabad_district,hyderabad_ghmc,kolkata_kmc}')) v(a, ks), unnest(ks) k
on conflict (source_key, arena) do nothing;

insert into public.ingest_regions (key, name, state, cities, items_per_day) values
  ('maharashtra', 'Maharashtra', 'Maharashtra', 'Mumbai, Navi Mumbai, Thane, Pune, Pimpri-Chinchwad, Nagpur, Nashik, Chhatrapati Sambhajinagar, Kolhapur', 10),
  ('tamil_nadu', 'Tamil Nadu', 'Tamil Nadu', 'Chennai, Coimbatore, Madurai, Tiruchirappalli, Salem, Tiruppur, Erode, Tirunelveli, Thoothukudi, Chengalpattu', 10),
  ('telangana', 'Telangana', 'Telangana', 'Hyderabad, Secunderabad, Rangareddy, Warangal, Hanamkonda, Karimnagar, Nizamabad, Khammam, Nalgonda', 10),
  ('west_bengal', 'West Bengal', 'West Bengal', 'Kolkata, Howrah, Bidhannagar, New Town, Hooghly, Durgapur, Asansol, Siliguri, Darjeeling, Malda, Kharagpur', 10)
on conflict (key) do nothing;

commit;

notify pgrst, 'reload schema';
