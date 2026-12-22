# Content ingestion (Todbook)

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
npm run ingest:dry-run                                # download + validate, no writes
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
