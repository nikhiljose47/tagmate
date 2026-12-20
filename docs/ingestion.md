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
- [ ] Apply the three `20261220*` migrations to staging; run admin flow end-to-end; then production.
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
