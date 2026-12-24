-- Gujarat, Madhya Pradesh, Odisha and Rajasthan sources. Needs 20270106000000 (sachet and gdelt adapters).
-- Every source is off, with no rights recorded. Nothing starts fetching or publishing because of this file. Safe to re-run.
begin;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://sachet.ndma.gov.in/CapFeed', 'https://sachet.ndma.gov.in/cap_public_website/rss/' || v.feed || '.xml',
  '{sachet.ndma.gov.in}', 'sachet', 'html_adapter', 'manual', 360, 50, 'pending_permission', 'not_required', v.state,
  'Source: NDMA SACHET (https://sachet.ndma.gov.in)', 'Official warnings, word for word. Press Run to collect; every warning is reviewed. Not an emergency service'
from (values
  ('sachet_gujarat', 'SACHET warnings: Gujarat', 'rss_gujarat', 'Gujarat'),
  ('sachet_madhyapradesh', 'SACHET warnings: Madhya Pradesh', 'rss_madhya', 'Madhya Pradesh'),
  ('sachet_odisha', 'SACHET warnings: Odisha', 'rss_odisha', 'Odisha'),
  ('sachet_rajasthan', 'SACHET warnings: Rajasthan', 'rss_rajasthan', 'Rajasthan')
) v(key, name, feed, state)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, preferred_time, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://www.gdeltproject.org/', 'https://api.gdeltproject.org/api/v2/doc/doc?query=' || v.query || '%20sourcecountry%3Aindia&mode=artlist&format=json&timespan=1d&maxrecords=25&sort=datedesc',
  '{api.gdeltproject.org}', 'gdelt', 'json_api', 'auto_collect', 1440, '06:00'::time, 25, 'pending_permission', 'not_required', v.state,
  'Found with the GDELT Project (https://www.gdeltproject.org/)', 'Leads for the editor only: the database refuses to publish them. Find an official page and write your own item'
from (values
  ('gdelt_gujarat', 'News leads: Gujarat', '%28Gujarat%20OR%20Ahmedabad%20OR%20Surat%20OR%20Vadodara%20OR%20Rajkot%20OR%20Gandhinagar%20OR%20Kutch%29', 'Gujarat'),
  ('gdelt_madhyapradesh', 'News leads: Madhya Pradesh', '%28%22Madhya%20Pradesh%22%20OR%20Bhopal%20OR%20Indore%20OR%20Jabalpur%20OR%20Gwalior%20OR%20Ujjain%20OR%20Rewa%29', 'Madhya Pradesh'),
  ('gdelt_odisha', 'News leads: Odisha', '%28Odisha%20OR%20Bhubaneswar%20OR%20Cuttack%20OR%20Rourkela%20OR%20Sambalpur%20OR%20Puri%20OR%20Berhampur%29', 'Odisha'),
  ('gdelt_rajasthan', 'News leads: Rajasthan', '%28Rajasthan%20OR%20Jaipur%20OR%20Jodhpur%20OR%20Udaipur%20OR%20Kota%20OR%20Ajmer%20OR%20Bikaner%20OR%20Alwar%29', 'Rajasthan')
) v(key, name, query, state)
on conflict (key) do nothing;

-- By hand. Checked on 25 December 2026.
insert into public.ingest_sources (key, name, kind, homepage, source_type, recommended_mode, interval_minutes, rights_state, credential_status, state, district, terms_url, contact, notes) values
  ('gujarat_info', 'Gujarat Information Department', 'automatic', 'https://gujaratinformation.gujarat.gov.in/District-Releases', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Gujarat', null, null, null, 'District press releases: pick a department, district and date. No reuse terms found: ask for a feed'),
  ('ahmedabad_district', 'Ahmedabad district', 'automatic', 'https://ahmedabad.nic.in/notice_category/announcements-en/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Gujarat', 'Ahmedabad', 'https://ahmedabad.nic.in/website-policies/', null, 'Policy: reuse only after permission by email. Check the closing date. Its feed returns an error'),
  ('gujarat_metro', 'Gujarat Metro (Ahmedabad)', 'automatic', 'https://www.gujaratmetrorail.com/ahmedabad/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Gujarat', 'Ahmedabad', 'https://www.gujaratmetrorail.com/website-policies/', null, 'Policy: reuse only after permission by email. Timetables and press notes'),
  ('mp_jansampark', 'Madhya Pradesh Jansampark', 'automatic', 'https://www.mpinfo.org/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Madhya Pradesh', null, 'https://jansampark.mp.gov.in/terms-and-conditions', null, 'All rights reserved: ask for a feed. Use mpinfo.org: the list on jansampark.mp.gov.in is old, with the year 2424'),
  ('bhopal_district', 'Bhopal district', 'automatic', 'https://bhopal.nic.in/en/whats-new/whats-new/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Madhya Pradesh', 'Bhopal', 'https://bhopal.nic.in/en/website-policies/', null, 'Policy: reuse only after permission by email. Skip property records and personal details. Its feed returns an error'),
  ('indore_district', 'Indore district', 'automatic', 'https://indore.nic.in/en/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Madhya Pradesh', 'Indore', 'https://indore.nic.in/en/website-policies/', null, 'Policy: reuse only after permission by email'),
  ('odisha_ipr', 'Odisha Information & Public Relations', 'automatic', 'https://inpr.odisha.gov.in/en/news', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Odisha', null, 'https://inpr.odisha.gov.in/en/website-policy', null, 'The footer says CC BY 4.0 but the policy asks for permission by email: get it in writing. The news page is mostly tenders; ask for district handouts'),
  ('bhubaneswar_bmc', 'Bhubaneswar Municipal Corporation', 'automatic', 'https://www.bmc.gov.in/information-citizen', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Odisha', 'Khordha', null, null, 'robots.txt refuses all automated reading: by hand only. Never use household lists. Ask the PR cell for its E-Varta newsletter'),
  ('odisha_crut', 'Ama Bus (CRUT), Odisha', 'automatic', 'https://comprehensiveregiontransport.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Odisha', 'Khordha', null, 'crut.state@odisha.gov.in', 'The footer says CC BY 4.0. Few updates, mostly tenders. Never use capitalregiontransport.in: it now carries betting app spam'),
  ('odisha_src', 'Odisha Special Relief Commissioner', 'automatic', 'https://srcodisha.nic.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Odisha', null, null, null, 'Use it to check a SACHET warning. The site''s security certificate had expired on 25 December 2026'),
  ('rajasthan_dipr', 'Rajasthan DIPR press releases', 'automatic', 'https://dipr.rajasthan.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Rajasthan', null, null, null, 'The site refuses our reader: by hand only. Ask for a feed or a daily email'),
  ('jaipur_metro', 'Jaipur Metro', 'automatic', 'https://transport.rajasthan.gov.in/jmrc/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Rajasthan', 'Jaipur', null, null, 'No reuse terms found: ask first'),
  ('rajasthan_tourism', 'Rajasthan Tourism fairs and festivals', 'automatic', 'https://www.tourism.rajasthan.gov.in/fairs-and-festivals.html', 'directory', 'manual', 10080, 'pending_permission', 'not_required', 'Rajasthan', null, null, null, 'Confirm the year, dates and venue: some 2026 entries carry 2025 text. No copied text or pictures')
on conflict (key) do nothing;

insert into public.ingest_source_arenas (source_key, arena)
select k, a from (values ('alerts', '{sachet_gujarat,sachet_madhyapradesh,sachet_odisha,sachet_rajasthan,odisha_src}'::text[]), ('events', '{rajasthan_tourism}'),
  ('news', '{gdelt_gujarat,gdelt_madhyapradesh,gdelt_odisha,gdelt_rajasthan,gujarat_info,ahmedabad_district,gujarat_metro,mp_jansampark,bhopal_district,indore_district,odisha_ipr,bhubaneswar_bmc,odisha_crut,rajasthan_dipr,jaipur_metro}')) v(a, ks), unnest(ks) k
on conflict (source_key, arena) do nothing;

insert into public.ingest_regions (key, name, state, cities, items_per_day) values
  ('gujarat', 'Gujarat', 'Gujarat', 'Ahmedabad, Surat, Vadodara, Rajkot, Gandhinagar, Bhavnagar, Jamnagar, Junagadh, Bhuj', 10),
  ('madhya_pradesh', 'Madhya Pradesh', 'Madhya Pradesh', 'Bhopal, Indore, Jabalpur, Gwalior, Ujjain, Sagar, Rewa, Satna, Ratlam, Dewas, Chhindwara', 10),
  ('odisha', 'Odisha', 'Odisha', 'Bhubaneswar, Cuttack, Puri, Rourkela, Sambalpur, Berhampur, Balasore, Bhadrak, Kendujhar, Koraput', 10),
  ('rajasthan', 'Rajasthan', 'Rajasthan', 'Jaipur, Jodhpur, Udaipur, Kota, Ajmer, Bikaner, Alwar, Bharatpur, Sikar, Jaisalmer, Bhilwara', 10)
on conflict (key) do nothing;

-- The owner's next steps, shown in Calendar and Overview with a Done button. Re-running never brings a finished task back.
insert into public.admin_tasks (title, due_at, all_day, source_key, note)
select v.title, (v.day || 'T00:00:00+05:30')::timestamptz, true, v.source_key, v.note
from (values
  ('Test news leads with one state', '2026-12-26', 'gdelt_maharashtra', 'Overview: Allow and collect, then Run now. If it says 429, GDELT refuses us: leave the other states off'),
  ('Register at PB-SHABD', '2026-12-26', 'pb_shabd', 'https://shabd.prasarbharati.org/register: licensed regional news, free until March 2027. Needs the publisher PAN'),
  ('Ask MahaSamvad for permission', '2026-12-28', 'mahasamvad', 'Sources > ... > Copy permission request. Its address is on its website. Best new feed: several posts a day'),
  ('Ask Chennai district for permission', '2026-12-28', 'chennai_district', 'Sources > ... > Copy permission request. The address is on its website'),
  ('Ask Assam DIPR for permission', '2026-12-28', 'assam_dipr', 'Sources > ... > Copy permission request. Send to janasanyogassam1@gmail.com'),
  ('Ask Gautam Buddha Nagar district for permission', '2026-12-28', 'gbn_district', 'Sources > ... > Copy permission request. Send to upgbn@nic.in'),
  ('Ask Gujarat Information Department for a feed', '2026-12-29', 'gujarat_info', 'Sources > ... > Copy permission request. The address is on its website'),
  ('Ask Madhya Pradesh Jansampark for a feed', '2026-12-29', 'mp_jansampark', 'Sources > ... > Copy permission request. The address is on its website'),
  ('Ask Odisha I&PR about its CC BY 4.0 licence', '2026-12-29', 'odisha_ipr', 'Does the footer cover press notes, and may we read them automatically? Ask for district handouts'),
  ('Ask Rajasthan DIPR for a feed or daily email', '2026-12-29', 'rajasthan_dipr', 'Sources > ... > Copy permission request. The address is on its website')
) v(title, day, source_key, note)
where not exists (select 1 from public.admin_tasks t where t.title = v.title);

commit;

notify pgrst, 'reload schema';
