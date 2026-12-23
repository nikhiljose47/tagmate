# R2.1 release stabilization (2026-12-23)

Not committed, not deployed.

## Repository integrity
- Commit `fcc821fd` (on main and pushed) holds the R2 `feed-beta` files together with unrelated map-button, card-header and composer changes. Nothing in it conflicts with R2.
- The rest of R2 (poster engine, subject rules, asset index, asset exclusions, state prompt) was never committed. **main on its own is a half-R2 state: do not deploy it.**
- Nothing is missing. The working tree is main plus the uncommitted R2 and R2.1 files, and everything below was run on that whole tree. No other work was reverted.

## Classification
Labels were written before the classifier was run. The "first run" is the honest result; the "final" run follows three fixes prompted by it (and the headline change below), so it is not independent.

| | Posts | Correct subject | Wrong subject | Wrong picture shown | Neutral, correctly | Neutral, subject missed | Picture shown |
|---|---|---|---|---|---|---|---|
| **First run, all** | 224 | 101 | 4 | **2** | 89 | 30 | 66 |
| - live public posts | 114 | 40 | 2 | 1 | 58 | 14 | 25 |
| - written, English | 60 | 27 | 2 | 1 | 18 | 13 | 19 |
| - written, Malayalam or mixed | 50 | 34 | 0 | 0 | 13 | 3 | 22 |
| Final, all | 224 | 93 | 1 | 0 | 93 | 37 | 62 |

Neutral rate: 119 of 224 (53%) on the first run, 130 of 224 (58%) at the end. This is deliberate: doubt gives neutral artwork.

Limits: one agent wrote both the rules and all the labels, and the 110 written posts. The live posts are independent text but include about 25 test entries and no Malayalam. Malayalam labels need a fluent reader.

## Functional fixes
| Issue | Now |
|---|---|
| Expiry | One shared rule (`post-lifetime.util.ts`) used by both feeds and My Posts. Ordinary posts use their time limit from publication. Events follow their end time, and stay visible until they start. Posts ended by their owner leave the feed. Missing or broken dates never hide a post |
| Paging | The feed reads past pages holding only expired posts (up to 6 more pages) instead of stopping on an empty screen |
| Guest Save | "Log in to save posts." No false "removed" message, also when offline |
| Notifications | Moved below the header and map buttons and let taps through. No control was covered at 320, 390, 1024 or 1280px |
| Long headlines (found with live data) | Most live posts have no title, so whole paragraphs became headlines. The opening phrase is now the headline and the rest continues in the body, word for word |

## Verification
- Unit tests: 434 of 434. Functions 79 of 79, ingest 20 of 20. Lint clean on changed areas.
- Production build passes. Two size warnings (feed-beta.scss 22.5 kB, post.scss 22.8 kB; limit 24 kB).
- All 30 layouts at 390px and 320x640, and 200% zoom: no clipped text or undersized buttons.
- Ad switch, map, save and unsave, business and photo posts work with mock data.
- Live data: 114 public posts were read once with the app's public key (read only), then replayed locally. 84 real texts went through the posters at 390 and 320px with nothing clipped. This used no login, so private and signed-in data were not checked.
- 7 unapproved assets: absent from the index and the build.

## Release blockers
1. **The live feed becomes nearly empty.** By the documented expiry rule only 8 of the 114 public posts are still current, 1 of them not an event. Needs a product decision or fresh content before release.
2. R2 and R2.1 must be committed together.
3. Live content includes test posts ("Test", "check image", "[E2E Seed]").

Other gaps: the Hood map does not apply expiry; not tested on real phones, with screen readers, or for comments, poll votes, RSVP, hide/report and live updates. Performance was not measured again after R2.
