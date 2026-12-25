-- Chhattisgarh, Haryana, Himachal Pradesh and Uttarakhand sources. Needs 20270106000000 (sachet and gdelt adapters; Haryana warnings).
-- Every source is off, with no rights recorded. Nothing starts fetching or publishing because of this file. Safe to re-run.
begin;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://sachet.ndma.gov.in/CapFeed', 'https://sachet.ndma.gov.in/cap_public_website/rss/' || v.feed || '.xml',
  '{sachet.ndma.gov.in}', 'sachet', 'html_adapter', 'manual', 360, 50, 'pending_permission', 'not_required', v.state,
  'Source: NDMA SACHET (https://sachet.ndma.gov.in)', 'Official warnings, word for word. Press Run to collect; every warning is reviewed. Not an emergency service'
from (values
  ('sachet_chhattisgarh', 'SACHET warnings: Chhattisgarh', 'rss_chhattisgarh', 'Chhattisgarh'),
  ('sachet_himachal', 'SACHET warnings: Himachal Pradesh', 'rss_himachal', 'Himachal Pradesh'),
  ('sachet_uttarakhand', 'SACHET warnings: Uttarakhand', 'rss_uttarakhand', 'Uttarakhand')
) v(key, name, feed, state)
on conflict (key) do nothing;

insert into public.ingest_sources (key, name, kind, homepage, feed_url, allowed_hosts, adapter, source_type, recommended_mode,
  interval_minutes, preferred_time, max_items, rights_state, credential_status, state, attribution_text, notes)
select v.key, v.name, 'automatic', 'https://www.gdeltproject.org/', 'https://api.gdeltproject.org/api/v2/doc/doc?query=' || v.query || '%20sourcecountry%3Aindia&mode=artlist&format=json&timespan=1d&maxrecords=25&sort=datedesc',
  '{api.gdeltproject.org}', 'gdelt', 'json_api', 'auto_collect', 1440, '06:00'::time, 25, 'pending_permission', 'not_required', v.state,
  'Found with the GDELT Project (https://www.gdeltproject.org/)', 'Leads for the editor only: the database refuses to publish them. Find an official page and write your own item'
from (values
  ('gdelt_chhattisgarh', 'News leads: Chhattisgarh', '%28Chhattisgarh%20OR%20Raipur%20OR%20Bhilai%20OR%20Durg%20OR%20Bilaspur%20OR%20Korba%20OR%20Raigarh%20OR%20Jagdalpur%20OR%20Ambikapur%29', 'Chhattisgarh'),
  ('gdelt_haryana', 'News leads: Haryana', '%28Haryana%20OR%20Gurugram%20OR%20Gurgaon%20OR%20Faridabad%20OR%20Panipat%20OR%20Karnal%20OR%20Hisar%20OR%20Rohtak%20OR%20Panchkula%20OR%20Sonipat%29', 'Haryana'),
  ('gdelt_himachal', 'News leads: Himachal Pradesh', '%28%22Himachal%20Pradesh%22%20OR%20Shimla%20OR%20Solan%20OR%20Kullu%20OR%20Manali%20OR%20Dharamshala%20OR%20Kangra%20OR%20Kinnaur%20OR%20%22Lahaul%20Spiti%22%29', 'Himachal Pradesh'),
  ('gdelt_uttarakhand', 'News leads: Uttarakhand', '%28Uttarakhand%20OR%20Dehradun%20OR%20Haridwar%20OR%20Rishikesh%20OR%20Haldwani%20OR%20Nainital%20OR%20Almora%20OR%20Rudrapur%20OR%20Uttarkashi%29', 'Uttarakhand')
) v(key, name, query, state)
on conflict (key) do nothing;

-- By hand. Checked on 25 December 2026.
insert into public.ingest_sources (key, name, kind, homepage, source_type, recommended_mode, interval_minutes, rights_state, credential_status, state, district, terms_url, contact, notes) values
  ('chhattisgarh_dpr', 'Chhattisgarh DPR news', 'automatic', 'https://dprcg.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Chhattisgarh', null, null, null, 'The state home page links its weekly news here. The site did not open for our reader. The older site jansampark.cg.gov.in shows months-old stories: all rights reserved'),
  ('chhattisgarh_portal', 'Chhattisgarh state portal', 'automatic', 'https://cgstate.gov.in/en/all-notification', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Chhattisgarh', null, 'https://cgstate.gov.in/en/disclaimers', 'ceochips@nic.in', 'Free reuse with credit, by hand: the notices are nearly all tenders. Its Weekly News box links to the DPR site, which has its own rights'),
  ('raipur_district', 'Raipur district', 'automatic', 'https://raipur.gov.in/en/whats-new/whats-new/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Chhattisgarh', 'Raipur', 'https://raipur.gov.in/en/website-policies/', null, 'Policy: reuse only after permission by email. Skip tenders and selection lists'),
  ('haryana_dipr', 'Haryana DIPR press releases', 'automatic', 'https://prms.prharyana.gov.in/press-release/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Haryana', null, null, null, 'All rights reserved: ask first. Very current, with district releases in Hindi, English and Punjabi: the best source in this group'),
  ('gurugram_district', 'Gurugram district', 'automatic', 'https://gurugram.gov.in/new-updates/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Haryana', 'Gurugram', 'https://gurugram.gov.in/website-policies/', null, 'Policy: reuse only after permission by email. Skip expired orders'),
  ('himachal_ipr', 'Himachal Pradesh IPR', 'automatic', 'https://himachal.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Himachal Pradesh', null, null, 'dprhimachal@gmail.com', 'Its press site himachalpr.gov.in has a wrong security certificate, so our reader refuses it. Ask for a feed or daily email'),
  ('shimla_district', 'Shimla district', 'automatic', 'https://hpshimla.nic.in/whats-new/whats-new/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Himachal Pradesh', 'Shimla', 'https://hpshimla.nic.in/website-policies/', null, 'Policy: reuse only after permission by email. Mostly tenders'),
  ('himachal_sdma', 'Himachal disaster management', 'automatic', 'https://hpsdma.hp.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Himachal Pradesh', null, null, null, 'Use it to check a SACHET warning. Never say a road is open because a warning is missing'),
  ('himachal_skill', 'Himachal skill directorate', 'automatic', 'https://www.rdsdehimachalpradesh.dgt.gov.in/press-release', 'directory', 'manual', 10080, 'pending_permission', 'not_required', 'Himachal Pradesh', null, null, null, 'Apprenticeship and training events. The site has an incomplete security certificate, so our reader refuses it. No reuse terms checked'),
  ('uttarakhand_dipr', 'Uttarakhand DIPR', 'automatic', 'https://uttarainformation.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttarakhand', null, 'https://uttarainformation.gov.in/%E0%A4%B5%E0%A5%87%E0%A4%AC%E0%A4%B8%E0%A4%BE%E0%A4%87%E0%A4%9F-%E0%A4%A8%E0%A5%80%E0%A4%A4%E0%A4%BF%E0%A4%AF%E0%A4%BE%E0%A4%82/', null, 'Policy: reuse only after permission by email. State news in Hindi, with links for all 13 districts. Check the date on each story'),
  ('uttarakhand_usdma', 'Uttarakhand disaster management', 'automatic', 'https://usdma.uk.gov.in/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttarakhand', null, 'https://usdma.uk.gov.in/website-policies/', null, 'Policy: reuse only after permission by email. Use it to check a SACHET warning'),
  ('dehradun_district', 'Dehradun district', 'automatic', 'https://dehradun.gov.in/contact-us/', 'directory', 'manual', 1440, 'pending_permission', 'not_required', 'Uttarakhand', 'Dehradun', null, null, 'The site did not open for our reader on 25 December 2026. Ask for its bulletins')
on conflict (key) do nothing;

insert into public.ingest_source_arenas (source_key, arena)
select k, a from (values ('alerts', '{sachet_chhattisgarh,sachet_himachal,sachet_uttarakhand,himachal_sdma,uttarakhand_usdma}'::text[]), ('jobs', '{himachal_skill}'),
  ('news', '{gdelt_chhattisgarh,gdelt_haryana,gdelt_himachal,gdelt_uttarakhand,chhattisgarh_dpr,chhattisgarh_portal,raipur_district,haryana_dipr,gurugram_district,himachal_ipr,shimla_district,uttarakhand_dipr,dehradun_district}')) v(a, ks), unnest(ks) k
on conflict (source_key, arena) do nothing;

-- Haryana is already a region.
insert into public.ingest_regions (key, name, state, cities, items_per_day) values
  ('chhattisgarh', 'Chhattisgarh', 'Chhattisgarh', 'Raipur, Durg, Bhilai, Bilaspur, Korba, Raigarh, Jagdalpur, Ambikapur, Rajnandgaon', 10),
  ('himachal_pradesh', 'Himachal Pradesh', 'Himachal Pradesh', 'Shimla, Solan, Mandi, Kullu, Manali, Dharamshala, Kangra, Hamirpur, Una, Chamba', 10),
  ('uttarakhand', 'Uttarakhand', 'Uttarakhand', 'Dehradun, Haridwar, Rishikesh, Haldwani, Nainital, Almora, Rudrapur, Pauri Garhwal, Chamoli, Uttarkashi', 10)
on conflict (key) do nothing;

-- The owner's next steps, shown in Calendar and Overview with a Done button. Re-running never brings a finished task back.
insert into public.admin_tasks (title, due_at, all_day, source_key, note)
select v.title, (v.day || 'T00:00:00+05:30')::timestamptz, true, v.source_key, v.note
from (values
  ('Ask Haryana DIPR for permission', '2026-12-30', 'haryana_dipr', 'Sources > ... > Copy permission request. The address is on its website. Very current, with district releases: ask this one first'),
  ('Ask Uttarakhand DIPR for permission', '2026-12-30', 'uttarakhand_dipr', 'Sources > ... > Copy permission request. The address is on its website'),
  ('Ask Himachal Pradesh IPR for a feed or daily email', '2026-12-30', 'himachal_ipr', 'Sources > ... > Copy permission request. Send to dprhimachal@gmail.com, after checking the address in the state directory'),
  ('Ask Chhattisgarh DPR for a feed or daily email', '2026-12-30', 'chhattisgarh_dpr', 'Sources > ... > Copy permission request. The address is on its website')
) v(title, day, source_key, note)
where not exists (select 1 from public.admin_tasks t where t.title = v.title);

commit;

notify pgrst, 'reload schema';
