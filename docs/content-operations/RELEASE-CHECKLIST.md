# Release checklist

Branches: `release/todbook-r2.1` (client) and `release/content-supply` (admin). Both are ahead of the remote main branch with nothing missing from it, as of 23 Dec 2026. No step below has been done.

| # | Step | Who | Blocks release? |
|---|---|---|---|
| 1 | Accept "facts plus a link" for Technopark, ASAP Kerala, Bangalore International Centre and the hand-collected sites | owner | yes, for those items |
| 2 | Decide on BLR Today (ODbL). Some of its events are already public | owner | yes |
| 3 | Merge and deploy the admin branch first: the older admin does not know the course category or the stable ids | owner | yes |
| 4 | Import `karnataka.json` and `kerala.json`, review, publish | operator, after approval | yes: 6 and 1 current posts, goal 50 each |
| 5 | Hide the approved list of test posts, using the reversible script kept outside Git | owner | recommended |
| 6 | Note the live Cloudflare deployment for rollback, then merge and deploy the client | owner | yes |
| 7 | Add the four new sources in admin **Sources** and set their variables. Not needed while files are used | owner | no |
| 8 | Seven days of daily collection before turning on the schedule | operator | no |

Known limits: first post takes about 11 seconds on a slow phone connection against a goal of 2.5; staging uses the production database; no test on real phones or with a screen reader.

Rollback: redeploy the noted Cloudflare deployment. These branches add no database change.
