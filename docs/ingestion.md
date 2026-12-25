# Content ingestion (Todbook)

> **Current status and commands: [content-operations](content-operations/RUNBOOK.md) (2026-12-23).** The status notes below are historical. Since they were written, imported posts have been published to production, and Techsnap's `robots.txt` disallows the feed its adapter reads, so that source is blocked.

Pipeline: **source adapter → normalize → validate/dedupe → `public.ingested_items` (pending) → admin review → `approve_ingested_item()` → `public.tags` (published) → existing Angular feed.**

`public.tags` and the Angular client are unchanged. Nothing is auto-published.

## Files

| Path | Purpose |
|---|---|
| `supabase/migrations/20261220000000_ingested_items.sql` | `ingest_config`, `ingested_items`, `approve_ingested_item()`, `reject_ingested_item()` |
| `supabase/migrations/20261220010000_ingested_items_location_scope.sql` | Approval copies `state`/`country`/`hood_id` (feed scope filters) |
| `supabase/migrations/20261220020000_ingest_admin_app_metadata.sql` | `is_admin()` = trusted `app_metadata.role = 'admin'`; drops interim `admin_users` |
| `supabase/tests/ingested_items.test.mjs` | Migration regression test (PGlite) — `npm run test:db` |
| `scripts/ingest/contract.mjs` | Shared contract: `cleanText`, `safeHttpsUrl`, `validateItem`, `fetchWithRetry`, `ingest()` writer |
| `scripts/ingest/sources/blr-today.mjs` | BLR Today adapter |
| `scripts/ingest/run.mjs` | CLI runner (dry-run default, `--write` to insert) |
| `scripts/ingest/ingest.test.mjs` | Contract/adapter tests — `npm run test:ingest` |
| `.github/workflows/ingest.yml` | Scheduler (manual trigger only; cron commented out) |
| `../todbook-admin/` | Sibling admin app (static HTML + supabase-js) |

## Database (migration — NOT applied to production)

- `ingested_items`: `UNIQUE(source, external_id)`, `source_url` (https only), `collected_at`, `expires_at`, `normalized` jsonb, `attribution`, `license`, `review_status` (`pending|approved|rejected|expired`), `rejection_reason`, `reviewed_by`, `reviewed_at`, nullable `tag_id → tags(id)`.
- RLS: admins only (`is_admin()`). Admins may select, insert (pending only) and update content columns of pending items. `review_status`/`tag_id`/`reviewed_by` change **only** through the functions. No deletes.
- Admins: `is_admin()` checks the JWT's `app_metadata.role = 'admin'` — the same trusted mechanism as the Angular `/admin` guard. Users cannot edit `app_metadata` (only service role/SQL can); `user_metadata.role` is ignored.
- `ingest_config`: RLS on, no policies, grants revoked from `anon`/`authenticated`.
- `approve_ingested_item(id)`: one transaction, row-locked. Validates title/highlight (no raw HTML), tag, lat/lng, https link, expiry; inserts into `tags` owned by the **Todbook system account**; records approving admin in `ingested_items.reviewed_by` and `tags.template_data.ingest.approved_by`, plus source/attribution/license.
- `normalized` keys: `title`, `highlight`, `tag`, `lat`, `lng`, `state`, `country`, `hood_id`, `event_start`, `event_end`, `product_link`, optional `expires_in`.
- **`expires_in` (minutes from `tags.created_at`)** is computed at approval = minutes remaining until `expires_at`, capped by `normalized.expires_in` if present. Items already past `expires_at` become `expired` and are not published.

### Apply (staging first)

```sh
# staging project only, after owner approval
supabase db push          # or run the SQL file in the SQL editor
```

Before production: confirm real `tags` has no other NOT NULL columns without defaults or triggers that conflict (the test stubs only the written columns).

## Admin and system account setup (SQL editor, as owner)

```sql
-- 1. Todbook system account: create a user in Auth (e.g. todbook@<your-domain>), then:
insert into public.ingest_config (system_user_id, system_username)
values ('<todbook-user-uuid>', 'todbook');

-- 2. Each admin (then sign out/in so the JWT carries the claim):
update auth.users
  set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'
  where id = '<admin-user-uuid>';
```

If the app keeps a `users`/profile row per account, create one for the system account too so its posts render with a profile.

## Admin app (`C:\nikhil\web\todbook-admin`)

`cp config.example.js config.js`, fill the **public** Supabase URL and anon key (same as the Angular client), serve statically (`npx serve .`). Sign in with an admin account. Views: Pending (edit, approve & publish, reject with reason), Approved, Rejected, Expired, New submission (manual business/job/scheme/government entries). No service-role key in browser code; all checks are in Postgres.

## Admin operations (20261221 migration)

- **Sources** tab: `public.ingest_sources` registry (admin-only RLS). Add new sources; tick *Licensed* then *Enabled*. Automatic sources cannot be enabled until licensed (DB check). Cuelinks is listed but has no adapter.
- **Fetch latest content** (Pending tab): the admin app POSTs to `/api/admin/ingest` (Tagmate Pages function) with the user's session. The function checks `is_admin()` and `ingest_sources.enabled/licensed`, inserts a queued `public.ingest_runs` row and dispatches `ingest.yml` (`mode=write`, `run_id`). The runner updates that row with counts (new = `inserted`, duplicates, expired, invalid = `rejected`, errors). The admin app polls and shows the last 5 runs.
  Pages env: `GITHUB_TOKEN` (fine-grained, Actions read/write on this repo only), `GITHUB_REPO` (`owner/repo`), optional `GITHUB_REF` (default `main`), `ADMIN_ORIGIN` (admin app origin, CORS). Admin `config.js`: `apiBase` = Tagmate site origin.
- **Add content**: manual events/jobs/business offers/schemes/notices/civic items, with location lookup (OSM Nominatim, on click), source URL (required), expiry, license and up to 4 permitted https image URLs. Validated client-side and duplicate-checked (same source URL or title) before insert.
- **Review**: per-item *Preview & edit* shows the post as it will look in Todbook. Bulk *Approve selected* only allows items opened in this session that pass validation; each is still approved through `approve_ingested_item()`.
- `approve_ingested_item()` now also copies `normalized.images` (https only, max 4, requires `license`) and refuses a duplicate of a live published post (same source URL, or same title within ~100 m).

## Regions and daily AI research (20261222 migration)

- `public.ingest_regions` (admin-only RLS): one row per target region (`name`, `state`, `cities`, `items_per_day`, `enabled`). Seeded: Bengaluru, Delhi NCR, Haryana, Kerala. **Adding a state = adding a row in the admin Regions tab**; no code change.
- `scripts/ingest/sources/ai-research.mjs` + `scripts/ingest/research.mjs`: for each enabled region, Claude (`claude-opus-5-5`, effort `medium`, server-side fallbacks `default`) uses `web_search_20260209` (max 8 searches, `user_location` = region state) and returns a JSON array. `pause_turn` is resumed (max 4). Rows are sanitized/validated with the shared contract, geocoded with OSM Nominatim (1 req/s), deduped by stable id (sha256 of source URL + title) and against the region's recent URLs, then inserted as `source = ai_research` **pending** items. Nothing is published without admin approval.
- Cost guard: run stops starting new regions once the estimate reaches `MAX_RUN_USD` (repo variable `RESEARCH_MAX_RUN_USD`, default 3). Each run's counts include `usd` and are shown in the admin run table.
- Workflow `.github/workflows/research.yml`: manual dispatch (admin "Fetch latest content" with source *AI research*) or daily 06:30 IST when `RESEARCH_SCHEDULE_ENABLED=true`. The SDK (`@anthropic-ai/sdk`) is installed inside the job only; package.json is unchanged.
- Enable: GitHub secret `ANTHROPIC_API_KEY`, variable `INGEST_AI_RESEARCH_ENABLED=true`; admin Sources → *AI research (daily)* → Licensed + Enabled. Try `mode=dry-run` first from the Actions tab.
- Manual fallback: admin Regions tab → *Manual research prompt* (generated from enabled regions) → any AI assistant → paste JSON into *+ Add content → Import many*.

## Ingestion runner

```sh
npm run ingest:dry-run -- kerala_psc                  # download + validate, no writes
node scripts/ingest/run.mjs blr_today --db events.db  # dry-run from local file
node scripts/ingest/run.mjs blr_today --write         # inserts pending items
```

Env (write mode): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `INGEST_BLR_TODAY_ENABLED=true`.
GitHub: secrets `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`; repo variable `INGEST_BLR_TODAY_ENABLED`.
Output counts: `fetched, valid, rejected, duplicate, inserted, expired, errors`.
Safety: 50 MB download cap, 30–120 s timeouts, 3 bounded retries, workflow `concurrency` group, `ON CONFLICT DO NOTHING` insert, 7-day horizon, max 60 items/run.

## Source readiness

| # | Source | Status | Notes / blockers |
|---|---|---|---|
| 1 | BLR Today | **Implemented, disabled** | Verified 2026-12-20: `events(url, event_json, id)`, schema.org JSON-LD, 1396 rows, 1338 with geo. License ODbL + DbCL: attribution stored per post; **owner must accept share-alike** before enabling. Images not imported (no media permission). |
| 2 | Cuelinks | Not started | Needs publisher credentials, campaign access, affiliate disclosure field. |
| 3 | Local businesses | Manual (admin "New submission") | Requires owner permission for copy/media. |
| 4 | NCS | Manual | Automated access/reuse rights unconfirmed. |
| 5 | data.gov.in / Karnataka / Bengaluru district | Manual | Review each dataset license (GODL-India). |
| 6 | myScheme | Manual | Factual summaries only. |
| 7 | OpenStreetMap | Not started | ODbL; directory data, not daily news. |

## Handoff: adding a source (medium-model agent)

1. Create `scripts/ingest/sources/<name>.mjs` exporting `SOURCE` and a reader returning NormalizedItem objects (see `contract.mjs` header). Use `cleanText`, `safeHttpsUrl`, `isoOrNull`; unknown values stay `null`.
2. Stable `externalId` from the source's own id; else canonical URL; else a sha256 of `source+title+start`.
3. Register it in `run.mjs` with its own `INGEST_<NAME>_ENABLED` kill-switch; add a job to `ingest.yml`.
4. Add fixture tests beside `ingest.test.mjs`; run `npm run test:ingest` and `npm run test:db`.
5. Do not touch `public.tags`, RLS or the approve function without owner approval. Never fetch arbitrary user-supplied URLs server-side.

## Deployment checklist (owner)

- [ ] Accept BLR Today ODbL share-alike (or keep disabled).
- [ ] Apply the `20261220*`, `20261221*` and `20261222*` migrations to staging; run admin flow end-to-end; then production.
- [ ] Create a dedicated Todbook system account + `ingest_config` row (deferred to staging); set `app_metadata.role = 'admin'` for admins.
- [ ] Set GitHub secrets/variable; run workflow in `dry-run`, then `write`.
- [ ] Uncomment the cron schedule.
- [ ] Host `todbook-admin` (e.g. Cloudflare Pages, access-restricted).

## Scheduling (disabled by default)
Cron `30 0 * * *` is declared but the job is skipped unless repo variable `INGEST_SCHEDULE_ENABLED=true`. Scheduled runs are dry-run unless `INGEST_SCHEDULE_MODE=write` (also needs `INGEST_BLR_TODAY_ENABLED=true` and the secrets). Manual dispatch always works. To change cadence, edit the cron line.

## Manual source types
`manual_business`, `manual_job`, `manual_scheme`, `manual_gov`, `manual_event`, `manual_civic`. No migration needed: `source` only has a regex check (`^[a-z0-9_-]{2,40}$`).

## Cuelinks (DISABLED — no adapter until publisher access)
Needed once approved: publisher account + API key from cuelinks.com/publishers, campaign/rights confirmation, a real redacted offers response to map. Env names (server-side/GitHub secrets only): `CUELINKS_API_KEY`, `INGEST_CUELINKS_ENABLED`. Planned cadence 12h; map offer id, merchant, title, discount, coupon, validity, affiliate link, disclosure text.

## Government / OSM (disabled; licensing unverified)
No adapter built. Known general terms (to be confirmed per dataset by owner): data.gov.in datasets are typically under GODL-India with attribution, but each dataset states its own licence; OSM data is ODbL 1.0 (attribution + share-alike, Overpass usage limits). Required before building: the specific dataset/resource URLs and their licence text.

## Cleanup of expired content
See [data-retention.md](data-retention.md): imported posts are deleted 1 day after expiry, user posts 90 days after expiry (profile shows them as expired meanwhile), rejected/expired review items after 30 days. Daily pg_cron job `cleanup-expired-content`, no extra Supabase cost.

## Production foundation (revision file 01) — handoff for files 02–04

Migration `supabase/migrations/20261226000000_ingest_production_foundation.sql` (additive; NOT yet applied to production — owner runs it in the SQL editor after 20261225). Tested on PGlite: `npm run test:db` (15 pass).

**Repo map.** Admin = `C:\nikhil\web\todbook-admin` (`app.js`, single page, tabs; existing collection calendar is the Daily tab `drawCalendar`, ~line 592 — file 04 extends it in place, no new calendar). Backend/DB/runner = this repo: `scripts/ingest/{contract.mjs,run.mjs,research.mjs,sources/*}`, `.github/workflows/{ingest,research}.yml` (cron `30 0 * * *`, gated by `vars.INGEST_SCHEDULE_ENABLED`). Client = Angular in `src/`; published posts are rows in `public.tags` (author = `ingest_config.system_user_id`).

**Mapping of canonical fields** → `ingested_items`: `source`=source_id, `external_id`, `source_url`, `collected_at`=fetched_at, `last_seen_at`, `source_published_at`, `source_updated_at`, `expires_at`, `normalized` (title, highlight, tag=content_type/category, lat, lng, state, country, hood_id, event_start/end, product_link, images, expires_in = category_payload), `attribution`, `license`, `permission_state` (unknown|source_licence|first_party_consent|official_public|blocked), `area_key` → `ingest_areas` (13 canonical areas + aliases), `region_scope`, `location_precision`, `content_hash` (generated md5 of normalized), `revision` (auto +1 when normalized changes), `run_id`, `review_status` (pending|rights_blocked|approved=published|rejected|expired|withdrawn), `first_published_at`, `first_publish_method` (manual|auto|unknown), `withdrawn_at`.

**Source register** `ingest_sources` new columns: `rights_state` (pending_credentials|pending_permission|enabled|paused|error), `approval_mode` (manual|auto), `auto_since`, `policy_version` (auto-bumped by trigger on policy changes), `allowed_tags[]`, `allowed_regions[]` (area keys), `permitted_fields[]`, `terms_url`, `rights_evidence`, `verified_at`, `attribution_text/url`, `ttl_hours`, `cost_note`, `credential_status` (never key values), `health` jsonb. Trigger refuses `approval_mode='auto'` unless kind=automatic, licensed, rights_state=enabled, allowed_tags non-empty.

**Publication (one atomic core `_publish_ingested_item`, no client grant):**
- `approve_ingested_item(uuid)` — admin, unchanged signature; now also blocks when source rights are not confirmed (unregistered source, unlicensed automatic source, or `permission_state='blocked'`).
- `auto_publish_ingested_item(p_item_id uuid, p_run_id uuid)` — **service_role only**; returns tag id or null (not eligible → stays pending). Eligibility enforced inside: source auto + enabled + licensed, item collected/updated after `auto_since` (legacy rows never auto-published), permission_state not unknown/blocked, tag in allowed_tags, area in allowed_regions (if set). Runner (file 03) must set `permission_state` and `run_id` on insert, then call this via `POST /rest/v1/rpc/auto_publish_ingested_item` with the service key.
- `reject_ingested_item(uuid,text)`, `withdraw_ingested_item(uuid,text)` (admin; ends the tag's visibility via expires_in; withdrawn never resurrects).
- Ledger `ingest_publication_events` (immutable, admin select only): item_id, tag_id, action (published|updated|withdrawn|restored|rejected|expired|rights_blocked), method (manual|auto|system|unknown), actor (null for auto — system never impersonates an admin), policy_version, revision, run_id, reason; unique (item_id, action, revision) so retries don't duplicate. Historic approvals backfilled as manual (reviewed_by evidence) or unknown.

**Runs** `ingest_runs` + `trigger` (scheduled|manual), `started_at`, `source_results` jsonb; `counts` jsonb keys for file 03: fetched,new,duplicate,blocked,pending,auto_published,manual_published,failed.

**Calendar (file 04 renders, admin only, IST):** `rpc('admin_calendar_month', {p_month:'YYYY-MM-01', p_source?, p_method?})` → per day: first_published, auto_published, manual_published, unknown_published, ingested, pending, blocked, updated, runs, run_failures, by_tag. `rpc('admin_calendar_day', {p_day, p_limit, p_offset})` → `{items:[…], runs:[…]}`.

**Blockers (external):** migration not applied to prod (owner); no automatic source is licensed yet (BLR Today needs ODbL acceptance; Cuelinks needs publisher access); `ANTHROPIC_API_KEY` absent so `ai_research` stays off; budget INR 0.

## File 02 — content sources (implemented 2026-12-22)

All adapters share `contract.mjs` (`ingest()` now also writes the foundation columns `permission_state`, `area_key`, `region_scope`, `location_precision`, `source_published_at/updated_at`, `run_id` when the adapter supplies them) and are dispatched by `run.mjs <source>`. Each has its own kill-switch (`INGEST_<NAME>_ENABLED`), and write mode also requires the `ingest_sources` row to be enabled + licensed + `rights_state='enabled'`. One blocked source never affects another. Migration `20261227000000_ingest_source_register_file02.sql` registers them all **disabled/unlicensed, approval_mode manual** (not yet applied). Cost: INR 0; nothing purchased.

| Source (`key`) | Category | Verified 2026-12-22 | Rights evidence | State |
|---|---|---|---|---|
| `techsnap` | Events | `https://techsnap.in/events/feed.json` 200, no key, 454 items; dry-run: 52 fetched/47 valid in next 14 days (cities: Bengaluru, Delhi NCR, Kochi; online-only skipped) | Feed says CC BY 4.0, link to techsnap.in required (stored + appended to post text) | Adapter done, disabled until owner ticks Licensed |
| `kerala_psc` | Jobs (Kerala statewide) | `https://www.keralapsc.gov.in/notifications` table parsed, 2 pages; currently 2 live (last date in future) | Copyright page: free reuse if accurate + acknowledged | Adapter done, disabled |
| `kerala_iprd` | Notices / benefits / civic | `https://pressrelease.kerala.gov.in/statewide` 20 cards parsed (Malayalam, verbatim, no translation, category NOT inferred → tag `notice`, 7-day TTL) | Copyright policy: free reuse if accurate + acknowledged | Adapter done, disabled |
| `cuelinks` | Offers | `https://developers.cuelinks.com/pub_api/v3/offers` → 401 "API key required" (endpoint real) | Publisher terms; needs account | Adapter written from official reference, **not verified against a real response**; fails closed without `CUELINKS_API_KEY` |
| `blr_today` | Events | unchanged | ODbL share-alike | Disabled (owner decision) |

**Findings / blockers**
- PIB RSS (`RssMain.aspx?ModId=6&Lang=1&Regid=1`) returns an empty channel → no PIB adapter; Kerala I&PRD is the working official release source.
- Kerala press-release detail URLs carry an encrypted token that may change, so identity = sha256(date|title|summary).
- No automatic source has coordinates: Techsnap, PSC, IPRD items have `lat/lng = null`; approval requires coordinates, so admins locate each item in review (Preview & edit). Kerala/Haryana event coverage is thin (Techsnap Kochi: 1; no Haryana city in feed).
- Cuelinks offers are online-only (no pin). Needs an owner decision (File 03/04) on how online offers publish without lat/lng; `online_only`/`affiliate` flags are stored in `normalized`.
- TinkerHub public JSON (13 Kerala events) reachable but **no republishing licence**; KSUM `api/public/events/latest` returns `[]`; Dilli.today is ODbL (share-alike) — all left unregistered/disabled, no adapter.
- Jooble, Adzuna, myScheme, data.gov.in: registered as disabled candidates, **no adapter** (need keys/authorized access or concrete dataset URLs + licences). NCS/HSSC/DSSSB not scraped (no authorization). NDMA SACHET CAP left disabled (emergency scope).
- Haryana and Delhi have no free official-feed adapter yet (only Techsnap Delhi NCR events).
- Admin `ingest.js` accepts the four new keys; `ingest.yml` gained a `source` input (dispatch runs that source; schedule loops all free sources independently).

**Owner actions:** apply `20261227*`; per source review `rights_evidence` then tick Licensed → Enabled in Sources and set repo var `INGEST_<NAME>_ENABLED=true`; Cuelinks: publisher approval + secret `CUELINKS_API_KEY`.

**Handover to File 03 (runtime/auto-approval)**
- Adapters emit `permissionState` (`source_licence` for Techsnap/Cuelinks, `official_public` for Kerala PSC/IPRD), `areaKey`, `regionScope`, `locationPrecision`; rows insert as `pending`. Runner (`run.mjs`) already passes `run_id`; it does **not** call `auto_publish_ingested_item` — File 03 adds that, plus `counts` keys (`new`, `blocked`, `pending`, `auto_published`, …) which today are the legacy `fetched/valid/rejected/duplicate/inserted/expired/errors`.
- Nothing here is auto-eligible in practice: coordinates are null, Kerala IPRD category is unknown, Cuelinks is unverified. Suggested first auto candidate once geocoding exists: Techsnap events (`allowed_tags={event}`).
- Updates/withdrawals: Techsnap/PSC/IPRD ids are stable but the runner is insert-only (`ON CONFLICT DO NOTHING`); revision updates and cancellation detection are File 03.
- Not built: tests for the new adapters (skipped per instruction); scheduler left as is (still gated by `INGEST_SCHEDULE_ENABLED`).

## File 03 — automation and auto approval (implemented 2026-12-22, NOT applied/enabled in production)

**Migrations to apply in order after 20261226:** `20261227000000_ingest_source_register_file02.sql`, `20261228000000_ingest_automation.sql` (back up first; additive; rollback = `select set_ingest_auto_approve(false)` + pause sources; nothing destructive). Verified on PGlite: `npm run test:db` (23 pass incl. both migrations) and `npm run test:ingest` (20 pass).

**Pipeline (one system, no second scheduler):** `ingest.yml` cron `30 0 * * *` (06:00 IST, unchanged) → `run.mjs all --scheduled` → per source: flag + register check (`enabled`, `licensed`, `rights_state='enabled'`; paused/unlicensed/credential-less/flag-off = **skipped**, never fatal) → read → `enrich` (free Nominatim venue geocode for NEW items only) → `ingest()` (validate, expiry, in-run dedupe, `ON CONFLICT DO NOTHING`) → for sources in `approval_mode='auto'` call `auto_publish_ingested_item` per newly inserted id. A failing source is recorded on its own `ingest_runs` row and the others continue; the job exits 1 so the failure is visible. Manual "Run now" (existing admin function) dispatches `ingest.yml` with `source` + `run_id` and runs that one source (explicit: a blocked source is a visible failed run).

**Policy (all server-side, SQL `_ingest_auto_reason`; NULL = eligible, else a reason code stored in `ingested_items.review_note` as `auto_skipped: <code>` / `auto_failed: <error>` / `auto_published`):** global `ingest_config.auto_approve_enabled` (default **false**) → source kind automatic + `approval_mode='auto'` + enabled + licensed + `rights_state='enabled'` + `auto_since` (no legacy backfill) → `permission_state` not unknown/blocked → tag in `allowed_tags` and area in `allowed_regions` → adapter `needs_review` flag absent → expiry known and ≥1h away → https source URL, title, event start → coordinates with `location_precision` exact/venue, **or** state/national scope when `allow_unlocated_posts`. Then `_publish_ingested_item` (same atomic core as manual approve: duplicate-of-published check, HTML/link/expiry checks, ledger row in the same transaction). Publication failure rolls back, item stays pending, nothing is logged as published. Auto never uses an admin identity (`actor` null); only `service_role` may call it; admins cannot self-invoke it.

**Controls for File 04 (all admin-only RPCs):** `ingest_automation_status()` → `{auto_approve_enabled, allow_unlocated_posts, sources:[{key,mode: auto|manual|paused, enabled, licensed, rights_state, allowed_tags, policy_version, health}]}`; `set_ingest_auto_approve(bool)`; `set_ingest_source_mode(key, 'auto'|'manual'|'paused')` (auto requires licensed + allowed_tags; pause keeps the mode, stops retrieval and publication). Allowed tags/regions are edited on `ingest_sources` as before. Authorization, cost and auto mode stay separate controls.

**Location decisions:** coordinates come only from a venue-level Nominatim hit in the expected state (`geocode.mjs`, 1 req/s, new items only, no paid geocoder); city centroids are never used. Unresolved events/jobs stay unlocated → manual review (admin "Preview & edit" lookup). Statewide items (Kerala PSC, I&PRD) are `region_scope='state'` with no coordinates.
**OWNER DECISION NEEDED (KAI):** the live `public.tags.lat/lng` are NOT NULL and the Angular client types them as `number`. Publishing online offers / remote jobs / statewide notices without coordinates requires `alter table public.tags alter column lat drop not null, alter column lng drop not null;`, a client check that tolerates null (map markers/distance) and then `update ingest_config set allow_unlocated_posts = true`. Until then unlocated items can only be published after an admin supplies coordinates; the flag is off and the publish core refuses (tested, including the failing-NOT-NULL path).

**I&PRD:** deterministic Malayalam/English keyword routing in `kerala-iprd.mjs` (`classify`): benefit → tag `notice`, civic → `alert`, emergency/other → `notice`; stored as `normalized.category`. All I&PRD items carry `needs_review` (eligibility/deadline/area cannot be verified deterministically), so none auto-publishes; emergency wording is flagged `emergency_or_high_consequence`.

**Permissions validated 2026-12-22 (text read from the sites):** Techsnap feed header "CC BY 4.0: free to use with a link to techsnap.in"; Kerala PSC + Kerala I&PRD copyright pages allow free reproduction if accurate/acknowledged, excluding third-party material. The register still has `licensed=false`: the owner confirms the evidence and ticks Licensed.

**Calendar contract (unchanged from 01, now fed by real data):** `admin_calendar_month(p_month, p_source, p_method)` / `admin_calendar_day(p_day, ...)`. Per-day numbers come from immutable timestamps (`first_published_at`, `collected_at`, ledger), grouped by IST; duplicates are never inserted so never counted; runs show per-source rows with `counts` = legacy keys + `new, blocked, pending, auto_published, manual_published, failed`. Manual approvals appear via the ledger/`first_publish_method='manual'`. `ingested_items.review_note` explains each auto skip. Test: IST boundary (18:45 UTC → next IST day) and drill-down.

**Deployment status (honest):** migrations 20261226-20261228 not applied; no source is licensed/enabled; `INGEST_SCHEDULE_ENABLED`/`INGEST_SCHEDULE_MODE` not set (no GitHub CLI/permission here) and the cron only fires from the default branch, which does not yet contain this work. **No real publication or scheduled run has occurred**; behaviour is proven on PGlite fixtures only.

**Owner activation, in order:** 1) merge branch to default; 2) back up DB, apply the three migrations; 3) create the system account + admin (see setup above); 4) Sources: for `techsnap` tick Licensed + Enabled, set allowed_tags `{event}`, mode Auto (optional) and set repo var `INGEST_TECHSNAP_ENABLED=true`; same pattern for `kerala_psc` (manual mode recommended); 5) `select set_ingest_auto_approve(true)` only when ready; 6) Actions: run `ingest` manually with `mode=dry-run`, then `write`, check the Runs table and calendar; 7) set repo vars `INGEST_SCHEDULE_ENABLED=true`, `INGEST_SCHEDULE_MODE=write`; confirm the first 06:00 IST run in Actions history before trusting it.

**Not done / blockers:** source-side cancellation/stale withdrawal (insert-only runner; admin Withdraw exists; needs per-source complete-listing semantics so an outage is never treated as deletion); material-update revision re-evaluation; Cuelinks (needs key + real response check); Jooble/Adzuna/myScheme/data.gov.in/TinkerHub (keys, rights or datasets missing); Haryana/Delhi official feeds; usage/quota display; a non-admin/secret-exposure test for the Pages function beyond the existing function tests.

## File 04 — admin workspace, null coordinates, lifecycle (implemented 2026-12-23; not deployed)

**Migration `20261229000000_ingest_lifecycle_analytics.sql`** (apply after 20261228): `tags.lat/lng` → nullable; `ingested_items.missed_runs`; `ingest_mark_missing()` (service_role); `admin_calendar_analytics(from,to)` and `admin_calendar_location_items(...)` (admin only). Tested on PGlite (`npm run test:db`).

**Null coordinates.** Angular `Tag.lat/lng` are now `number | null` (`hasGeo()` helper in `tag.model.ts`); feed distance sort puts unlocated posts last, map/viewport/directions/"open on map" code and buttons skip them, post detail shows a **Source** line from `templateData.ingest.attribution` + https `source_url` (the CC BY link). `tsc` (app + spec) clean and `ng build` succeeds; the Angular unit tests (`ng test`, needs Chrome) were **not run**. Order to release: deploy the Angular build first, then apply the migration, and only then `update ingest_config set allow_unlocated_posts = true`. Local map posts still need genuine coordinates (policy `no_coordinates` / `location_not_verified`).

**Lifecycle.** Cancellation: only items missing from TWO consecutive complete, healthy reads (Techsnap feed ≥ 50 items) whose event is still >1 h in the future are withdrawn (`method='system'`, ledger `withdrawn`); a failed/short/malformed read throws before this step, so outages never withdraw anything. Pause stops retrieval only; expiry (tag `expires_in`) is unaffected.

**Nominatim policy** (read 2026-12-22, operations.osmfoundation.org/policies/nominatim): scheduled scripts are limited to **4 requests/minute**, results must be cached, no repeated queries. `geocode.mjs`: ≥15.5 s between requests, ≤12 requests per run, only NEW items (stored items — including ones that failed to resolve — are never queried again; the DB row is the cache). `research.mjs` throttled to the same gap. Unresolved events remain unlocated for admin review.

**Techsnap licence.** Feed + widget docs: CC BY 4.0 with a link to techsnap.in. Attribution is stored (`attribution`, `license`), appended to the post text and shown with a link on the post-detail page. Register `licensed` stays an owner tick.

**Admin (existing app, Daily tab calendar — no new page).** Day cells now show the backend count of posts FIRST published that IST day (auto/manual split, pending, `!` for a failed run, `–` no run recorded, `0` run with nothing published); clicking a day (or "Month analytics") opens expandable sections: Summary (published/auto/manual, new, updated, duplicates*, expired, withdrawn, rejected; local/regional/national/online), Locations (all 13 configured areas incl. zeros, state totals, category/source per location, click → posts with title, venue, source link, status, coordinates), Zero-publication & unlocated, Categories & Sources, Runs/API/schedule, Errors & warnings. Also a collapsible "Sources & automation" with the global auto toggle and per-source Auto/Manual/Paused. *Duplicates come from run records only; shown `n/a` when no run was recorded. API requests/quota are `n/a` because adapters do not report them yet; only `usd` (ai_research) is recorded; the schedule shown is the configured cron — whether `INGEST_SCHEDULE_ENABLED` is set cannot be read from the DB. The admin UI was syntax-checked only (no browser/live Supabase here).

**Verify migration history before applying (SQL editor):** `select version from supabase_migrations.schema_migrations order by version desc limit 12;` — expect up to 20261225; apply 20261226 → 20261229 in order. Back up first.

## Source registry and scheduler (24 December 2026; replaces the schedule and `INGEST_<NAME>_ENABLED=true` steps above)

- **Registry:** `ingest_sources` (one row per real source) and `ingest_source_arenas` (10 arenas, many to many). Seeded sources are off with no rights recorded.
- **Scheduler:** one tick, `17 */2 * * *` UTC, runs `run.mjs due --write --scheduled`. It claims due sources with a lease, one at a time. On by default since 24 December 2026: it reads only sources the owner allowed and scheduled in the admin app. "Pause all" there stops it; the repository variable `INGEST_SCHEDULE_ENABLED=false` is the emergency stop.
- **New feeds:** adapters `rss` and `json_feed` read any allowed public https feed without code changes. Limits: listed hosts only, public addresses only, 3 redirects, 5 MB, robots.txt.
- **Failures:** retry later each time; paused after 5 in a row. `set_ingest_pause(true)` stops scheduled reading and automatic publishing.
- **Never automatic:** the alerts arena, tags `alert`, `health` and `help`, and sources only in polls, social or partners.
- **Release order:** back up, apply `20270103000000`, merge this repo, then use the new admin page. The new runner needs the migration.

## Post scope (24 December 2026)

`tags.geo_scope`: `place` (needs a map pin), `district`, `state`, `national`, `international` (no pin). Only the publishing functions can set a wider scope. National posts appear in every state feed of their country, never on the map. Events, matches, shops and offers need a pin unless `online_only` is true. **Apply `20270104000000` before releasing the app:** the feed query reads the new column.

## Control hub, partner sheets and calendars (24 December 2026)

- **Release order:** back up, apply `20270105000000`, merge this repo, then deploy the admin page (`node deploy.mjs`).
- **Adapter `sheet`:** a Google Sheet shared as "Anyone with the link: Viewer", or any https CSV. No Google account or key. First row = column names (admin: Copy sheet column names). Unknown columns, such as phone numbers, are never stored. Dates must be `2027-01-10 18:30`; `10/01/2027` is refused because it is ambiguous.
- **Adapter `ics`:** public event calendars on the organizer's own site. Handles time zones, all-day, cancelled, daily and weekly events; a repeating event gives its next date only. Google Calendar forbids robots, so its addresses are refused.
- **`adapter_config.place`** `{name, lat, lng}`: the owner-checked position of a partner that is always at one address, used only for rows without a place.
- **Adapter `openfootball`:** Premier League fixtures of the next 4 days (CC0).
- **Kerala government feeds:** district notices apply to the whole district and need no pin. An item that names one clear date can publish by itself once the owner chooses Auto publish; emergencies, closures and items with several dates always wait for a person.
- **`admin_tasks`:** private reminders shown in the admin calendar. The calendar itself stores nothing: it reads posts, review items, runs, sources and tasks.

## Live expansion (25 December 2026)

The app, runner and admin page also work before `20270112000000` is applied (without the new board numbers, sources and limits), so the order does not matter; back up first. The timer needs the migration. Nothing new is on after the release: every source waits for the owner in the admin app.

- **Adapters:** `cricsheet` (results from ball-by-ball data, one or more days after the match, so never "live"; shown for 7 days), `usgs` (earthquakes in and near India) and `html_list` (a public page with a list of links; https and robots.txt rules as for feeds).
- **`adapter_config` of feeds:** `skip` / `only` (words in the title), `announce` (a short post made only of the source's own words, its name and the link), `byline`, `scope`, `review` (a reason; every item then waits for a person).
- **Official warnings:** SACHET and USGS may be collected on a schedule. The database refuses automatic publishing for them. SACHET is claimed first.
- **Sensitive topics:** deaths, accidents, violence and disasters (English and Hindi words) are never published automatically. The word list is `_ingest_sensitive`; it can miss a case.
- **Media:** `normalized.video` (11-character YouTube id) and `normalized.photo_credit` reach the post page. A video loads from youtube-nocookie.com only after a click.
- **Life of a post:** news 48 hours, local announcements 72 hours, everything with a date keeps its own date.

### Technology

- A post belongs to Technology when `normalized.topic` is one of: AI & computing, Engineering & robotics, Space, Research, Useful technology. `normalized.research` is `preprint` or `article`. The database copies both to `tags.template_data.topic`; anything else is dropped. The app shows them in the Technology story and filter, not in the regular feed.
- Sources (all off): `nasa_news`, `nasa_technology`, `isro` (headline and link), `arxiv` (official RSS feeds, once a day) and `openalex` (journal articles with an author at an Indian institution, twice a day, one request each). `nasa_jpl` is by hand: the site refuses our reader.
- Research posts hold metadata only. Medical, weapon, attack and money topics are left out, as are titles with formulas. A DOI is never called a peer review.
- At most 15 technology posts a day go out by themselves (`set_technology_daily_cap`, or the Technology view of the live board). The rest is tried again on the next run.
- OpenAlex works without a key on a budget shared by everyone on the same network, which can be used up on GitHub. A free key goes into the GitHub secret `OPENALEX_API_KEY`. Two requests a day cost about $0.0002 of the free $1 a day.

### Cloudflare timer

GitHub often starts scheduled runs late. The Worker in `workers/ingest-timer` asks the database every 10 minutes and starts a run only when a source is due. The 2-hour GitHub schedule stays as the backup; both share one queue and the database leases each source, so nothing is read twice at once.

1. Create a fine-grained GitHub token: only the repository `nikhiljose47/tagmate`, permission **Actions: Read and write**, with an expiry date. Put the renewal date in the admin calendar. https://github.com/settings/personal-access-tokens/new
2. In `workers/ingest-timer`, each command asks for the value; do not put it on the command line:
   ```
   npx wrangler secret put SUPABASE_URL
   npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler deploy
   ```
3. Within 10 minutes Overview says "Checked every 10 minutes". A failed start is shown there and tried again.

Stop it: "Pause all" in the admin, or `npx wrangler delete` in that folder. The GitHub schedule goes on alone.
