# Release consolidation and content supply (2026-12-23)

Later the same day: [candidates and sources for Karnataka and Kerala](SUPPLY-2026-12-23.md), which replaces the source table below.

Poster results: [R2.1](../poster-review/r2.1/RESULTS.md). Daily routine: [RUNBOOK](RUNBOOK.md).

## Git
- R2 and R2.1 were committed by another session as `84df808a` before this work began. Nothing was missing.
- During this work `main` was updated and pushed by someone else (`358cc0bb` home at `/`, `88ff04b1` state codes). `main` is no longer a half-R2 state. This branch is based on that commit.
- Done in separate worktrees, so no one's files were touched.

## Inventory, 23 Dec 2026, 15:38 IST (public read-only)
| | Karnataka | Kerala | Elsewhere |
|---|---|---|---|
| Published, all time | 36 | 2 | 75 |
| **Current, test posts excluded** | **6** | **0** | **1** |
| Shown by default / ads and services | 6 / 0 | 0 / 0 | 1 / 0 |
| Ending within 72 hours | 3 | 0 | 0 |
| Expired | 29 | 2 | 74 |
| Test posts, sure / likely | 8 / 4 | 0 / 0 | 17 / 3 |
| Short of the goal of 50 | 44 | 50 | 49 |

All 7 current posts are imported events. Posts have no city field, so Karnataka stands in for Bengaluru. Pending, licence-blocked and run figures need an admin session and were not read.

## Sources
| Source | Checked today | Candidates (dry run) | State |
|---|---|---|---|
| Kerala PSC | robots allows the page | 40 read, **2 valid**, 38 past their last date. Both are gazette batches, not single jobs | Usable after owner confirms the licence |
| Kerala I&PRD | no robots restriction | 20 read, **20 valid**, all need review. Many are tenders and staff notices of little local use | Usable after owner confirms the licence |
| Techsnap | **`robots.txt` disallows `/events/feed.json`**, although the widget page offers that feed under CC BY 4.0 | not fetched | **Blocked** until Techsnap confirms in writing. 2 of its events are already live |
| BLR Today | ODbL, share-alike | not fetched | Owner decision. The old notes say it was never accepted, but 9 of its events are already published |
| Cuelinks | no key | none | Blocked: no publisher access |
| AI research | off | none | Off: paid |

Dry-run total: 22 candidates, all Kerala, none published or queued. Neither Kerala source has map positions, and publishing those needs `allow_unlocated_posts`. Last successful production run: unknown.

## Behaviour
| Area | Result |
|---|---|
| Expiry | One rule for feed, Hood map (markers, clusters, heatmap, counts), neighbourhood page and My Posts, for server, cached, preloaded and realtime posts |
| Ending on screen | Map marker removed within a minute. In the feed, only posts below the one being read are removed |
| Detail page | Shows Ended, Expired or time left by the same rule. Direct links still open |
| Empty feed | Separate messages for loading, connection error, nothing current, search stopped early, and posts hidden by the ads switch |
| Small screens | 48px buttons and no sideways scroll at 320px and 200% zoom. Search box and switch label now readable at 320px |

## Checks
| Command | Result |
|---|---|
| `npm run test:ci` | 442 of 442 |
| `npm run test:functions` / `test:ingest` / `test:db` | 79 / 29 / 28, all pass |
| `npm run lint` | clean |
| `npm run build` | passes, two stylesheet size warnings |
| Browser, mock data | map, feed, empty states, detail page, 30 layouts at 390px and 320px, 200% zoom |
| Performance, throttled, 6 runs | first post about 10.9 s, 134 KB artwork over 20 slides, 1 slow frame at most. R2 was 10.5 s and 134 KB. The 2.5 s target is still missed |

All 7 unapproved artworks are absent from the build.

## Release gates
| Gate | State |
|---|---|
| Complete branch, tests and build pass from the commit | Pass |
| Map and feed expiry agree | Pass |
| Test posts moderated | **Open**: needs approval. The 25 sure ones are already hidden by expiry; 1 likely one still shows |
| Source licences approved | **Open** |
| 50 current posts in the launch area | **Fail**: 6 |
| Collection shown to be sustainable | **Fail**: no evidence of a regular run |
| Deployment and rollback approved | **Open** |

**Recommendation: do not release publicly yet.** The software is ready for review; the content is not.

Rollback: redeploy the last good Cloudflare Pages deployment. Its commit could not be read from here, so note it before deploying. This branch adds no database change. `20261230000000_state_codes.sql` belongs to `88ff04b1` and the live rows already use codes, so do not roll back to a build older than that commit.

## Known gaps
- `environment.staging.ts` points at the production project: there is no separate staging database. This is also how `[E2E Seed]` posts became public.
- Opening the area picker does not move keyboard focus into it.
- Top-bar search can still list expired posts.
- Not tested: real phones, screen readers, comments, votes, RSVP, hide/report, real map tiles.
