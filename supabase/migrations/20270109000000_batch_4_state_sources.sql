-- Andhra Pradesh, Bihar, Jharkhand and Punjab sources. Needs 20270106000000 (sachet and gdelt adapters).
-- Every source is off, with no rights recorded. Nothing starts fetching or publishing because of this file. Safe to re-run.
begin;

insert into public.ingest_adapters (key, name, generic, schedulable) values ('bihar_press', 'Bihar press releases', false, true)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, allowed_hosts, adapter, source_type, recommended_mode, interval_minutes, preferred_time, max_items,
  rights_state, credential_status, state, license, terms_url, contact, attribution_text, notes) values
  ('bihar_press', 'Bihar Chief Minister press releases', 'automatic', 'https://betastate.bihar.gov.in/iprdwebsite/DyPageView?PageTitleID=1571', '{betastate.bihar.gov.in}', 'bihar_press', 'html_adapter', 'auto_collect', 1440, '18:00', 50,
    'pending_permission', 'not_required', 'Bihar', null, 'https://betastate.bihar.gov.in/iprdwebsite/website-policy', 'dpr@prdbihar.gov.in',
    'Source: Information & Public Relations Department, Government of Bihar (https://betastate.bihar.gov.in/iprdwebsite/)',
    'Hindi headlines, about 2 a day, each with a PDF. Many are political: every one is reviewed. Never set to publish by itself')
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://sachet.ndma.gov.in/CapFeed', 'https://sachet.ndma.gov.in/cap_public_website/rss/' || v.feed || '.xml',
  '{sachet.ndma.gov.in}', 'sachet', 'html_adapter', 'manual', 360, 50, 'pending_permission', 'not_required', v.state,
  'Source: NDMA SACHET (https://sachet.ndma.gov.in)', 'Official warnings, word for word. Press Run to collect; every warning is reviewed. Not an emergency service'
from (values
  ('sachet_andhrapradesh', 'SACHET warnings: Andhra Pradesh', 'rss_andhra', 'Andhra Pradesh'),
  ('sachet_bihar', 'SACHET warnings: Bihar', 'rss_bihar', 'Bihar'),
  ('sachet_jharkhand', 'SACHET warnings: Jharkhand', 'rss_jharkhand', 'Jharkhand'),
  ('sachet_punjab', 'SACHET warnings: Punjab', 'rss_punjab', 'Punjab')
) v(key, name, feed, state)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, preferred_time, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://www.gdeltproject.org/', 'https://api.gdeltproject.org/api/v2/doc/doc?query=' || v.query || '%20sourcecountry%3Aindia&mode=artlist&format=json&timespan=1d&maxrecords=25&sort=datedesc',
  '{api.gdeltproject.org}', 'gdelt', 'json_api', 'auto_collect', 1440, '06:00'::time, 25, 'pending_permission', 'not_required', v.state,
  'Found with the GDELT Project (https://www.gdeltproject.org/)', 'Leads for the editor only: the database refuses to publish them. Find an official page and write your own item'
from (values
  ('gdelt_andhrapradesh', 'News leads: Andhra Pradesh', '%28%22Andhra%20Pradesh%22%20OR%20Visakhapatnam%20OR%20Vizag%20OR%20Vijayawada%20OR%20Tirupati%20OR%20Kakinada%20OR%20Guntur%29', 'Andhra Pradesh'),
  ('gdelt_bihar', 'News leads: Bihar', '%28Bihar%20OR%20Patna%20OR%20Muzaffarpur%20OR%20Bhagalpur%20OR%20Darbhanga%20OR%20%22Bodh%20Gaya%22%29', 'Bihar'),
  ('gdelt_jharkhand', 'News leads: Jharkhand', '%28Jharkhand%20OR%20Ranchi%20OR%20Jamshedpur%20OR%20Dhanbad%20OR%20Bokaro%20OR%20Deoghar%29', 'Jharkhand'),
  ('gdelt_punjab', 'News leads: Punjab', '%28Punjab%20OR%20Ludhiana%20OR%20Amritsar%20OR%20Jalandhar%20OR%20Patiala%20OR%20Mohali%20OR%20Bathinda%29', 'Punjab')
) v(key, name, query, state)
on conflict (key) do nothing;

-- By hand. Checked on 25 December 2026.
insert into public.ingest_sources (key, name, kind, homepage, source_type, recommended_mode, interval_minutes, rights_state, credential_status, state, district, terms_url, contact, notes) values
  ('bihar_iprd', 'Bihar IPRD: all press releases', 'automatic', 'https://betastate.bihar.gov.in/iprdwebsite/DyPageView?PageTitleID=1533', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Bihar', null, 'https://betastate.bihar.gov.in/iprdwebsite/website-policy', 'dpr@prdbihar.gov.in', 'Free reuse with credit, by hand. Mostly repeats the Chief Minister list, which has a connector, and runs some days behind'),
  ('patna_district', 'Patna district notices', 'automatic', 'https://patna.nic.in/notice_category/public-notice/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Bihar', 'Patna', 'https://patna.nic.in/website-policies/', null, 'Policy: reuse only after permission by email. Skip land and tender notices'),
  ('patna_pmc', 'Patna Municipal Corporation', 'automatic', 'https://pmc.bihar.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Bihar', 'Patna', null, 'pmcprda@gmail.com', 'All rights reserved: ask first'),
  ('vijayawada_civic', 'Vijayawada Municipal Corporation', 'automatic', 'https://vijayawada.cdma.ap.gov.in/ulbprofile/vijayawada/press-release', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Andhra Pradesh', 'NTR', null, null, 'All rights reserved: ask first'),
  ('vizag_district', 'Visakhapatnam district', 'automatic', 'https://visakhapatnam.ap.gov.in/documents/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Andhra Pradesh', 'Visakhapatnam', 'https://visakhapatnam.ap.gov.in/website-policies/', null, 'Policy: reuse only after permission by email'),
  ('apsrtc', 'APSRTC buses', 'automatic', 'https://www.apsrtc.ap.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Andhra Pradesh', null, null, null, 'All rights reserved. Use it to check festival buses and fares; no news list found'),
  ('kakinada_ipr', 'Kakinada information office', 'automatic', 'https://kakinada.ap.gov.in/departments/information-public-relations-ipr-gad/', 'directory', 'manual', 10080, 'pending_permission', 'not_required', 'Andhra Pradesh', 'Kakinada', null, null, 'A contact, not a news page: ask for its press bulletins'),
  ('apnrts', 'AP Non-Resident Telugu Society', 'automatic', 'https://apnrts.ap.gov.in/index', 'directory', 'manual', 10080, 'pending_permission', 'not_required', 'Andhra Pradesh', null, null, null, 'All rights reserved. Notices for workers abroad'),
  ('jharkhand_portal', 'Jharkhand state portal', 'automatic', 'https://www.jharkhand.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Jharkhand', null, 'https://www.jharkhand.gov.in/Home/CopyrightPolicy', null, 'Free reuse with credit, by hand: the page is mostly office orders, and its IPRD list is from 2022. Skip lists of names'),
  ('jharkhand_cm', 'Jharkhand Chief Minister press releases', 'automatic', 'https://cm.jharkhand.gov.in/press-release', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Jharkhand', null, null, null, 'The site has an incomplete security certificate, so our reader refuses it. No reuse terms checked: ask first'),
  ('jharkhand_iprd', 'Jharkhand IPRD', 'automatic', 'https://jharkhand.jharkhand.gov.in/iprd', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Jharkhand', null, null, 'iprd123@gmail.com', 'Its news site prdjharkhand.in did not open. Ask for a daily email'),
  ('ranchi_district', 'Ranchi district jobs', 'automatic', 'https://ranchi.nic.in/notice_category/recruitment/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Jharkhand', 'Ranchi', 'https://ranchi.nic.in/website-policies/', null, 'Policy: reuse only after permission by email. Skip lists of candidates'),
  ('ranchi_rmc', 'Ranchi Municipal Corporation', 'automatic', 'https://www.ranchimunicipal.com/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Jharkhand', 'Ranchi', null, null, 'No reuse terms found: ask first'),
  ('punjab_dipr', 'Punjab DIPR press releases', 'automatic', 'https://ipr.punjab.gov.in/en/press-releases/hq-press-releases/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Punjab', null, 'https://ipr.punjab.gov.in/en/copyright-policy/', null, 'Policy: reuse only after permission by email. Current, with pages for each district: the best Punjab source to ask'),
  ('ludhiana_district', 'Ludhiana district', 'automatic', 'https://ludhiana.nic.in/notices/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Punjab', 'Ludhiana', 'https://ludhiana.nic.in/website-policies/', null, 'Policy: reuse only after permission by email'),
  ('punjab_gov', 'Punjab government announcements', 'automatic', 'https://punjab.gov.in/press-release-announcement/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Punjab', null, 'https://punjab.gov.in/copyrights/', null, 'Policy: reuse only after permission by email. The list was empty on 25 December 2026'),
  ('punjab_enigam', 'Punjab municipal portal', 'automatic', 'https://e-nigam.punjab.gov.in/ImportantPublication', 'directory', 'manual', 10080, 'pending_permission', 'not_required', 'Punjab', null, 'https://e-nigam.punjab.gov.in/StateHome/PrivacyPolicy', null, 'Policy: written permission needed')
on conflict (key) do nothing;

insert into public.ingest_source_arenas (source_key, arena)
select k, a from (values ('alerts', '{sachet_andhrapradesh,sachet_bihar,sachet_jharkhand,sachet_punjab}'::text[]), ('jobs', '{ranchi_district}'),
  ('news', '{bihar_press,gdelt_andhrapradesh,gdelt_bihar,gdelt_jharkhand,gdelt_punjab,bihar_iprd,patna_district,patna_pmc,vijayawada_civic,vizag_district,apsrtc,kakinada_ipr,apnrts,jharkhand_portal,jharkhand_cm,jharkhand_iprd,ranchi_rmc,punjab_dipr,ludhiana_district,punjab_gov,punjab_enigam}')) v(a, ks), unnest(ks) k
on conflict (source_key, arena) do nothing;

insert into public.ingest_regions (key, name, state, cities, items_per_day) values
  ('andhra_pradesh', 'Andhra Pradesh', 'Andhra Pradesh', 'Visakhapatnam, Vijayawada, Guntur, Tirupati, Kakinada, Nellore, Kurnool, Kadapa, Rajamahendravaram', 10),
  ('bihar', 'Bihar', 'Bihar', 'Patna, Gaya, Muzaffarpur, Bhagalpur, Darbhanga, Purnea, Bihar Sharif, Begusarai', 10),
  ('jharkhand', 'Jharkhand', 'Jharkhand', 'Ranchi, Jamshedpur, Dhanbad, Bokaro, Hazaribagh, Deoghar, Dumka, Giridih', 10),
  ('punjab', 'Punjab', 'Punjab', 'Ludhiana, Amritsar, Jalandhar, Patiala, Bathinda, Mohali, Pathankot, Hoshiarpur', 10)
on conflict (key) do nothing;

-- The owner's next steps, shown in Calendar and Overview with a Done button. Re-running never brings a finished task back.
insert into public.admin_tasks (title, due_at, all_day, source_key, note)
select v.title, (v.day || 'T00:00:00+05:30')::timestamptz, true, v.source_key, v.note
from (values
  ('Allow Bihar press releases', '2026-12-26', 'bihar_press', 'Overview: Allow and collect. Read each PDF before publishing; skip headlines that only praise the government'),
  ('Ask Punjab DIPR for permission', '2026-12-29', 'punjab_dipr', 'Sources > ... > Copy permission request. The address is on its website. Current, with pages for each district'),
  ('Ask Jharkhand IPRD for a daily email', '2026-12-29', 'jharkhand_iprd', 'Sources > ... > Copy permission request. Send to iprd123@gmail.com'),
  ('Ask an Andhra Pradesh information office for its bulletins', '2026-12-29', 'kakinada_ipr', 'Sources > ... > Copy permission request. Start with Kakinada; no statewide source was found')
) v(title, day, source_key, note)
where not exists (select 1 from public.admin_tasks t where t.title = v.title);

commit;

notify pgrst, 'reload schema';
