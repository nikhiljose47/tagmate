# R2 verification results (2026-12-23)

All runs use mock posts against production builds. R1 is commit 9d40b604, R2 is the working tree built at 14:24. At 14:27 commit fcc821fd (not made by this verification) committed the R2 `feed-beta` files; the rest of R2 is still uncommitted, so that commit alone is a half-R2 state that was not tested. It also changed the composer page, which this report does not cover. No live data was read or written.

## Evidence
- `r2-layouts-sheet.png`, `layouts/`: all 30 layouts after the two overlap fixes, 390px
- `r1-vs-r2.png`: 12 posts with the same ids and text in both versions
- `r2-feed-mixed.png` (stitched slides), `r2-feed-viewport.png` (one real screen)
- `r2-w320-short.png`, `r2-zoom200.png`, `r2-subject-cases.png`, `r2-offer-cases.png`
- `r2-subjects.json`, `r2-functional.json`, `r2-perf.json`: raw data

The guest login gate is hidden in the captures so the posters are visible.

## Subject recognition
| Group | Correct |
|---|---|
| clear | 23/23 |
| malayalam | 10/10 |
| ambiguous | 14/14 |
| neutral | 7/7 |
| holdout | 10/14 |

The first four groups scored 50/54 on the first run. Four alias defects were then corrected ("missing", "dress", "house", and a Malayalam stem for "house"), so their 54/54 is a regression result, not an accuracy estimate. **The holdout group was written afterwards and not tuned: 10/14 is the better guide to new posts, on a very small sample.** Labels were written by the same agent that wrote the resolver; Malayalam labels need a fluent reviewer.

| Group | Post | Expected | Result | Confidence | Artwork | OK |
|---|---|---|---|---|---|---|
| clear | Weekend Book Swap | books.exchange | books.exchange | high | books.webp | yes |
| clear | Sunday reading club at the library | books.reading | books.reading | high | books-stack.svg | yes |
| clear | Community Pottery Morning | craft.pottery | craft.pottery | medium | pottery-vessel.svg | yes |
| clear | Tailoring course for beginners | craft.sewing | craft.sewing | medium | none (neutral) | yes |
| clear | Old town photo walk | craft.photo | craft.photo | high | camera.webp | yes |
| clear | Free Yoga in the Park | movement.yoga | movement.yoga | medium | yoga-mat-pose.svg | yes |
| clear | Morning workout group | movement.fitness | movement.fitness | medium | running-shoe.webp | yes |
| clear | Five-a-side football on Saturday | sport.football | sport.football | medium | soccer-ball.webp | yes |
| clear | Colony cricket tournament | sport.cricket | sport.cricket | high | cricket-game.webp | yes |
| clear | Sunday cycling loop | sport.cycling | sport.cycling | medium | bicycle.webp | yes |
| clear | Neighbourhood Music Night | music.live | music.live | high | music-guitar-silhouette.svg | yes |
| clear | Bharatanatyam performance | music.dance | music.dance | medium | musical-notes.webp | yes |
| clear | Fresh filter coffee every morning | food.coffee | food.coffee | high | hot-beverage.webp | yes |
| clear | Home style lunch, monthly plan | food.meal | food.meal | medium | steaming-bowl.webp | yes |
| clear | Flutter developer wanted | work.software | work.software | high | laptop.webp | yes |
| clear | Cashier needed | work.retail | work.retail | medium | none (neutral) | yes |
| clear | Electrician available today | work.trade | work.trade | medium | wrench.webp | yes |
| clear | Spoken English for adults | learning.language | learning.language | high | none (neutral) | yes |
| clear | 2BHK flat for rent | space.property | space.property | high | house-with-garden.webp | yes |
| clear | Used car for sale | auto.vehicle | auto.vehicle | high | automobile.webp | yes |
| clear | Lost wallet near the bus stop | community.lost | community.lost | high | none (neutral) | yes |
| clear | Volunteers for beach cleanup | community.volunteer | community.volunteer | high | none (neutral) | yes |
| clear | Free eye camp | health.general | health.general | high | none (neutral) | yes |
| malayalam | കുട്ടികൾക്കുള്ള ചിത്രരചനാ ക്ലാസ് | craft.art | craft.art | medium | artist-palette.webp | yes |
| malayalam | പുസ്തക കൈമാറ്റം ഞായറാഴ്ച | books.exchange | books.exchange | high | books.webp | yes |
| malayalam | സൗജന്യ യോഗ ക്ലാസ് | movement.yoga | movement.yoga | medium | yoga-mat-pose.svg | yes |
| malayalam | ഗാനമേള ഇന്ന് വൈകുന്നേരം | music.live | music.live | medium | guitar.webp | yes |
| malayalam | തയ്യൽ പരിശീലനം | craft.sewing | craft.sewing | medium | none (neutral) | yes |
| malayalam | വീട്ടിലുണ്ടാക്കിയ ബിരിയാണി | food.meal | food.meal | medium | steaming-bowl.webp | yes |
| malayalam | വീട് വാടകയ്ക്ക് | space.property | space.property | medium | house-with-garden.webp | yes |
| malayalam | റസിഡന്റ്സ് യോഗം നാളെ | community.meet | community.meet | medium | none (neutral) | yes |
| malayalam | ഇലക്ട്രീഷ്യനെ ആവശ്യമുണ്ട് | work.trade | work.trade | medium | hammer-and-wrench.webp | yes |
| malayalam | ക്രിക്കറ്റ് match ഞായറാഴ്ച | sport.cricket | sport.cricket | medium | cricket-game.webp | yes |
| ambiguous | Book a yoga class | movement.yoga | movement.yoga | high | yoga-mat-pose.svg | yes |
| ambiguous | Evening get together | community.meet | community.meet | high | none (neutral) | yes |
| ambiguous | Quiet dinner, no live music | food.meal | food.meal | medium | steaming-bowl.webp | yes |
| ambiguous | Kids drawing class | craft.art | craft.art | high | artist-palette.webp | yes |
| ambiguous | Home-baked bread every Saturday | food.bakery | food.bakery | high | none (neutral) | yes |
| ambiguous | Yoga teacher job vacancy | movement.yoga | movement.yoga | medium | yoga-mat-pose.svg | yes |
| ambiguous | Laptop repair at home | service.repair | service.repair | medium | hammer-and-wrench.webp | yes |
| ambiguous | Car wash at your doorstep | auto.vehicle | auto.vehicle | high | automobile.webp | yes |
| ambiguous | The party was cancelled | unknown | unknown | low | none (neutral) | yes |
| ambiguous | Music and pottery evening | unknown | unknown | low | none (neutral) | yes |
| ambiguous | Missing the old days | unknown | unknown | low | none (neutral) | yes |
| ambiguous | Dress code for the residents evening | unknown | unknown | low | none (neutral) | yes |
| ambiguous | House full at the theatre | unknown | unknown | low | none (neutral) | yes |
| ambiguous | Library closed on Monday | books.reading | books.reading | medium | none (neutral) | yes |
| neutral | Annual Residents Evening | unknown | unknown | low | none (neutral) | yes |
| neutral | Something nice happened today | unknown | unknown | low | none (neutral) | yes |
| neutral | Big crowd near the junction | unknown | unknown | low | none (neutral) | yes |
| neutral | Which evening suits everyone? | unknown | unknown | low | none (neutral) | yes |
| neutral | നാളെ വൈകുന്നേരം കാണാം | unknown | unknown | low | none (neutral) | yes |
| neutral | 🎉🎉🎉 | unknown | unknown | low | none (neutral) | yes |
| neutral | Available this weekend | unknown | unknown | low | none (neutral) | yes |
| holdout | Watercolour basics on Saturday | craft.art | craft.art | medium | artist-palette.webp | yes |
| holdout | Half marathon training group | sport.running | sport.running | high | running-shoe.webp | yes |
| holdout | Handloom sarees direct from the weaver | shop.clothing | shop.clothing | medium | none (neutral) | yes |
| holdout | Need a plumber today | work.trade | work.trade | medium | hammer-and-wrench.webp | yes |
| holdout | Custom birthday cakes | food.cake | food.cake | high | birthday-cake.webp | yes |
| holdout | Guitar lessons at home | music.live | music.live | medium | microphone.webp | yes |
| holdout | Startup founders breakfast | business.network | unknown | low | none (neutral) | **no** |
| holdout | Munnar tour this weekend | travel.trip | travel.trip | medium | suitcase.webp | yes |
| holdout | നൃത്ത ക്ലാസ് ആരംഭിക്കുന്നു | music.dance | music.dance | medium | musical-notes.webp | yes |
| holdout | രക്തദാന ക്യാമ്പ് | community.volunteer | community.volunteer | medium | none (neutral) | yes |
| holdout | He won the car race in the video game | unknown | auto.vehicle | medium | automobile.webp | **no** |
| holdout | Tour of duty ends today | unknown | travel.trip | medium | suitcase.webp | **no** |
| holdout | Film screening on the terrace | unknown | unknown | low | none (neutral) | yes |
| holdout | Lift under maintenance | unknown | service.repair | medium | none (neutral) | **no** |

## Unit tests
Full suite: 411 of 411 passed, including the new subject and layout-selection specs.

## Performance (median of 5 alternating runs each)
Edge 159.0.4402.78 headless, 390x844 @2x, CPU 4x, 150ms / 1.6Mbps, 40 text-only mock posts, service worker blocked.

| Metric | R1 | R2 |
|---|---|---|
| First slide (ms) | 10674 | 10470 |
| LCP (ms) | 10628 | 10652 |
| Network idle (ms) | 14442 | 14272 |
| CLS | 0.0011 | 0.0011 |
| Artwork at load (KB) | 44.1 | 12.4 |
| Artwork after 20 slides (KB) | 366.2 | 134 |
| Artwork requests after 20 slides | 58 | 18 |
| Heap after scroll (MB) | 8.8 | 8.9 |
| Frame p95 (ms) | 16.8 | 16.8 |
| Frames over 50ms | 0 | 0 |

The feed chunk grew from 114.2 to 127.3 KB uncompressed. The original R1 script and posts were not saved, so R1 was measured again with the recorded settings. The local server does not compress files, so load times are for comparison only. LCP misses the 2.5s target in both versions.

## Existing behaviour, R1 against R2
Tested as guest and with a mocked signed-in session. Results are identical except that R2 hides the ended event.

| Area | Result |
|---|---|
| Like, save | State and count update, writes sent when signed in; guests are blocked |
| Share, comments, poster action | Correct link |
| Advertisement switch and Food filter, business phone | Same posts and link |
| Header, map open/close, map disabled without location | Same (map tiles mocked) |
| Custom background | Kept, no poster applied |
| Expiry | Ended event hidden. Ongoing, started with no end time, and invalid end date still shown. Expired time limit still shown, as in R1 (that filter was already switched off) |

Not covered: comment posting, polls voting, RSVP, hide/report, realtime, scope change, paging, real map tiles.

## Unapproved assets
All 7 files awaiting approval are absent from both the runtime index and the build.

## Limitations
1. Words with two meanings can still pick the wrong picture (see the failed rows).
2. Photo coverage is thin: the only pottery photo is a museum display with a visible sign. Many subjects use emoji-style objects or neutral designs.
3. Short text leaves empty space in a few layouts (a02-type-feature, a02-cover-split, d04-modular-grid, d06-single-ticket), and posts without artwork share a small set of designs.
4. Existing in R1: the toast covers the advertisement switch for several seconds, and a guest tapping Save sees "Post removed from saved."
5. Business and photo posts keep the old presentation.
6. Tested only in Edge/Chromium; no real devices or screen readers.
