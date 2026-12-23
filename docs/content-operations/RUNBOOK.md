# Content operations

## Every day
Admin app, **Collect** tab, **Content supply**: pick the state and follow the four steps under **Today**.
1. **Open a file**: choose the candidate file. Items already in the queue are skipped, so opening it twice is safe.
2. **Fix them**: add the missing place, date or text. A place is left empty when it could not be found exactly; never guess it.
3. **Check and publish**: open the source link of each item. Is the date the same? Is the place right? Is it still open? Tick the good ones and press **Publish ready**. Reject the rest.
4. **Count again**. If a source says *failed* or *blocked*, read the reason and tell the owner. "0 new" is not a failure.

Check first the items that end soonest. Short in a category: **Add one item** with facts the organiser has confirmed.

Pending items are not visible to users and never count towards the goal of 50.

## Commands
| Purpose | Command | Writes? |
|---|---|---|
| What visitors can see now | `npm run ingest:inventory` | no |
| Same, as JSON | `npm run ingest:inventory -- --json` | no |
| Save a test-post review list (private, never commit) | `npm run ingest:inventory -- --candidates <path outside the repo>` | no |
| Try one source | `npm run ingest:dry-run -- kerala_psc` (or `kerala_iprd`, `kerala_districts`, `technopark`, `asap_kerala`, `bic_bengaluru`, `techsnap`, `cuelinks`, `blr_today`) | no |
| Save one source as a file for the admin app | `npm run ingest:dry-run -- technopark --export <path outside the repo>.json` | no |
| Fill the review queue, **after owner approval** | `node scripts/ingest/run.mjs <source> --write` | pending rows only |

Write mode also needs the service key, `INGEST_<SOURCE>_ENABLED=true`, and the source marked licensed and enabled in the admin app. In GitHub Actions it only runs from the default branch.

## Built-in guards
- `robots.txt` is read before every page or feed. A disallowed address is refused and there is no override flag.
- A provider's "too many requests" (429) stops the run at once.
- Unreadable or contradictory dates are rejected. An event needs a start.
- Re-running never changes, republishes or re-dates a stored item. If the source changed it, the run lists it for a person to re-check.
- E2E seeding refuses the production project and needs `E2E_ALLOWED_PROJECT=<project ref>`.

## Turning on a source (owner)
1. Read its terms and `robots.txt`; record the evidence in the admin **Sources** panel.
2. Merge and deploy. Schedules run from the default branch only.
3. Tick Licensed, then Enabled. Set the repository variable `INGEST_<SOURCE>_ENABLED=true`.
4. Run the `ingest` workflow with `dry-run`, then `write`; review what arrives.
5. Only when that is routine: `INGEST_SCHEDULE_ENABLED=true` and `INGEST_SCHEDULE_MODE=write`. The schedule `30 0 * * *` UTC is 06:00 IST.
6. Leave automatic approval off. Re-check terms every few months and pause the source if they change.

## Hiding test posts (owner approval needed)
Set `publish_status = 'draft'` for an approved list of ids and keep a backup table; this can be undone and deletes nothing. Imported posts can be withdrawn in the admin app instead. Never select posts by searching for "test": it also matches exam and eye-test posts.
