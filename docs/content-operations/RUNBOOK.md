# Content operations

## Every day

### 1. Collect (about 2 minutes, one command)
In a terminal, in the `tagmate` folder:

```
npm run ingest:daily
```

It reads the six permitted sources and saves one file, `todbook-private/daily/<today's date>.json`, next to the `tagmate` folder. It publishes nothing. A line that starts with `ingest failed` names the source with a problem; the others are still saved.

Karnataka has only one automatic source, so also open the pages under **Collect by hand** and use **Add one item** for anything new.

### 2. Import
Admin app, **Collect** tab, **Content supply**, pick the state, **Open a file**, choose today's file. Items already known are skipped, including ones you rejected, so opening a file twice is safe.

### 3. Correct
Press **Fix them**. Open the item and add what is missing, usually the place:
- type a place name and press **Find**, or paste a Google Maps link into the location box and press **Find**, then write the place name;
- press **Check this place on the map** and make sure the pin is right. Never guess. If the organiser has not named a venue, leave the item for later.

Press **Save changes**.

### 4. Review and publish
Press **Check and publish**. Within each category, the items that end soonest come first. For each one open **source** and ask:
1. Is the date the same, and still ahead?
2. Is the place right?
3. Is it still open, and useful to people here?

Tick the good ones and press **Publish ready**. This makes them public at once. Press the cross to reject the rest, with a reason.

### 5. Finish
Press **Count again**. Look at the feed and the map. Tell the owner if a source failed two days running or if a test post is showing.

Pending items are not visible to users and never count towards the goal of 50.

## Working sources
Collected by `npm run ingest:daily`:

```
https://www.keralapsc.gov.in/notifications
https://pressrelease.kerala.gov.in/statewide
https://pressrelease.kerala.gov.in/
https://technopark.in/job-search
https://asapkerala.gov.in/courses/
https://bangaloreinternationalcentre.org/events/
```

Collect by hand, Karnataka. Every day:

```
https://www.iisc.ac.in/careers/contract-project-staff/
https://www.nitk.ac.in/announcements
https://www.instem.res.in/jobportal/
https://www.iitdh.ac.in/other-recruitments
```

Collect by hand, Karnataka. Once a week:

```
https://map-india.org/
https://www.jagrititheatre.com/
https://karnatakatourism.org/en/event-calendar/
https://www.icts.res.in/
https://taralaya.karnataka.gov.in/en
https://azimpremjiuniversity.edu.in/events
https://ssp.karnataka.gov.in/
https://www.drdo.gov.in/drdo/en/offerings/vacancies
```

Collect by hand, Kerala. Once a week:

```
https://www.keralatourism.org/
https://www.incredibleindia.gov.in/en/festivals-and-events/kerala
https://www.kma.org.in/events
https://iimk.ac.in/
```

Write facts in your own words and link to the page. Do not copy descriptions, photos or logos.

## Assam and Noida (needs migration `20270106000000`)
| Source | How it works |
|---|---|
| SACHET warnings (Assam, Noida, Kerala, Karnataka, Delhi, Haryana) | Connector. Allow it once, then press **Run**; the database does not let warnings run on the schedule. Each one is reviewed. Cancelled warnings are withdrawn at the next run |
| News leads (GDELT) for Assam and Noida | Connector, daily. Leads only: they can never be published. Open the page, find an official source, write your own item, then reject the lead |
| Times of Guwahati, Amar Ujala | Feed is connected but stays off until the publisher gives written permission |
| Prasar Bharati SHABD | By hand: register, download, import |
| Assam DIPR, ASDMA, Guwahati Municipal Corporation, Gautam Buddha Nagar district, Noida Metro | Their policy asks for permission by email first. Then by hand |
| Akashvani, Noida Authority, Noida police | By hand, to find stories |

## Maharashtra, Tamil Nadu, Telangana, West Bengal (needs migration `20270107000000`)
| Source | How it works |
|---|---|
| West Bengal culture events | Connector, daily, also in `npm run ingest:daily`. Free reuse with credit. Set the place on the map, check the time |
| SACHET warnings and news leads | As for Assam and Noida |
| MahaSamvad, Hyderabad Metro | Feed is connected and works; ask for permission first |
| Pune Metro, Chennai Metro, Chennai, GHMC and Kolkata corporations, TN DIPR, Invest Telangana, the Pune, Mumbai, Chennai and Hyderabad districts | By hand, after permission |

## Gujarat, Madhya Pradesh, Odisha, Rajasthan (needs migration `20270108000000`)
| Source | How it works |
|---|---|
| SACHET warnings and news leads | As for Assam and Noida |
| All others: state information departments, Ahmedabad, Bhopal and Indore districts, Gujarat and Jaipur Metro, Bhubaneswar corporation, Ama Bus, Odisha relief commissioner, Rajasthan Tourism | By hand, after permission. None offers a working feed |

## Andhra Pradesh, Bihar, Jharkhand, Punjab (needs migration `20270110000000`)
| Source | How it works |
|---|---|
| Bihar Chief Minister press releases | Connector, daily, also in `npm run ingest:daily`. Free reuse with credit. Hindi headline and a PDF: read the PDF, skip politics. The site sometimes sends an empty page; the run then fails and is tried again |
| SACHET warnings and news leads | As for Assam and Noida |
| Bihar IPRD (all releases), Jharkhand state portal | By hand. Free reuse with credit |
| All others | By hand, after permission. Punjab DIPR is the best one to ask |

## Chhattisgarh, Haryana, Himachal Pradesh, Uttarakhand (needs migration `20270111000000`)
| Source | How it works |
|---|---|
| SACHET warnings and news leads | As for Assam and Noida |
| Chhattisgarh state portal | By hand. Free reuse with credit, but nearly all tenders |
| All others | By hand, after permission. Haryana DIPR is the best one to ask |

Any other state's SACHET feed: **+ Source**, adapter "SACHET state warnings", address `https://sachet.ndma.gov.in/cap_public_website/rss/rss_<state>.xml`. To keep only some districts, put `{"districts": ["144"]}` (LGD codes) in the settings.

## Blocked sources: do not collect
| Source | Address | Why | What would unblock it |
|---|---|---|---|
| Techsnap | `https://techsnap.in/events/feed.json` | `robots.txt` disallows it | written permission |
| BLR Today | see `scripts/ingest/sources/blr-today.mjs` | ODbL share-alike | owner accepts the licence |
| Cuelinks | `https://www.cuelinks.com/` | no key | publisher account |
| AI research | admin app | paid | owner decision |
| Kerala Tourism festival calendar | `https://www.keralatourism.org/` (calendar pages) | `robots.txt` | written permission |
| NIC district sites, such as Bengaluru Urban and Kozhikode | district websites | reuse needs permission | email to the district office |
| KEA jobs | `https://cetonline.karnataka.gov.in/kea/` | dates could not be read on the official page | a person reads them there |
| Rajasthan DIPR | `https://dipr.rajasthan.gov.in/` | refuses our reader | a feed or daily email from them |
| Bhubaneswar Municipal Corporation | `https://www.bmc.gov.in/` | `robots.txt` refuses all automated reading | written permission |
| capitalregiontransport.in | the old Ama Bus address | now carries betting app spam | never use it |
| BIEC, IMTEX, Goethe-Institut, KSOU, IIMB, STPI | their event or notice pages | refuse automated reading | permission |

## Commands
| Purpose | Command | Writes? |
|---|---|---|
| Collect today's file from permitted sources | `npm run ingest:daily` | no |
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
3. In **Sources**, open **Change** under Rights, write the license and the evidence, and press **Allow**. Then tick Enabled. Set the repository variable `INGEST_<SOURCE>_ENABLED=true`.
4. Run the `ingest` workflow with `dry-run`, then `write`; review what arrives.
5. Only when that is routine: `INGEST_SCHEDULE_ENABLED=true` and `INGEST_SCHEDULE_MODE=write`. The schedule `30 0 * * *` UTC is 06:00 IST.
6. Leave automatic approval off. Re-check terms every few months and pause the source if they change.

## Taking down a published import
Admin app, **Review**, **Approved**, **Withdraw**, and give a reason. The post leaves the feed and map, its link answers 404, and it drops out of the sitemap within about an hour. Nothing is deleted. Needs migration `20270102000000`; before it, events with an end time stayed visible, and the admin app warns if that happens.

## Hiding test posts (owner approval needed)
Set `publish_status = 'draft'` for an approved list of ids and keep a backup table; this can be undone and deletes nothing. Imported posts can be withdrawn in the admin app instead. Never select posts by searching for "test": it also matches exam and eye-test posts.
