// Sample posts written by Todbook. They fill gaps: every state in Regions gets `per_category` live posts in
// each category, counting real posts first, so samples fade out as real content arrives.
// Every sample says so in its title and text, has no map pin, phone or business name, and ends within a week.
// Never made up here: alert, health and help (the database also refuses to publish those by itself).
// Settings (ingest_sources.adapter_config): {"per_category": 4, "tags": ["event", ...], "states": ["Kerala", ...]}
import { randomUUID } from 'node:crypto';

export const SOURCE = 'samples';
export const ENV_FLAG = 'INGEST_SAMPLES_ENABLED';
export const MARK = 'Sample: ';
export const NOTE = 'This is a sample post by Todbook to show what this category looks like. It is not real: please do not travel, apply, pay or call.';
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const PREVIEW = 1; // per category in total, until the owner lets samples publish by themselves

// [title, text]. The title is completed with a city. At least 8 per category, so 4 at a time never repeat.
export const IDEAS = {
  event: [['Open-air music evening', 'Local bands, food stalls and a small craft market.'], ['Neighbourhood book fair', 'Second-hand books and a corner for children.'], ['Handmade crafts market', 'Pottery, textiles and paper crafts by local makers.'], ['Short film screening', 'Four short films, then a chat with the makers.'], ['Photography walk', 'A slow morning walk for people who like street photos.'], ['Weekend food festival', 'Regional dishes from many small kitchens.'], ['Open mic night', 'Poetry, comedy and songs by first-time performers.'], ['Plant swap morning', 'Bring a plant and take another one home.']],
  game: [['Friendly badminton doubles', 'Two more players wanted for an evening game.'], ['Five-a-side football match', 'A casual match for mixed skill levels.'], ['Sunday cricket game', 'Tennis-ball cricket, eight overs a side.'], ['Chess meet for beginners', 'Boards are ready, all ages can join.'], ['Table tennis evening', 'Short games, winner stays on.'], ['Carrom tournament', 'Singles and doubles, knock-out rounds.'], ['Board games night', 'Easy games for small groups.'], ['Volleyball in the evening', 'Four more players wanted.']],
  fitness: [['Beginner running group', 'An easy 3 km run for people starting out.'], ['Morning yoga session', 'A gentle one-hour session for all levels.'], ['Weekend cycling ride', 'A relaxed 15 km ride with one stop.'], ['Outdoor strength class', 'Body-weight exercises, no equipment needed.'], ['Evening walking group', 'A 40-minute walk at an easy pace.'], ['Zumba trial class', 'One free trial for new members.'], ['Stretching for office workers', 'Thirty minutes for back and shoulders.'], ['Swimming for beginners', 'Small group with a coach.']],
  job: [['Front desk assistant', 'Day shift. Basic computer skills needed.'], ['Junior web developer', 'Six-month contract. HTML, CSS and JavaScript.'], ['Delivery partner, part time', 'Evening hours, own two-wheeler.'], ['Shop sales assistant', 'Full time, six days a week.'], ['Primary school tutor', 'Weekday evenings, maths and English.'], ['Graphic designer', 'Social media posts and small print work.'], ['Kitchen helper', 'Morning shift with meals.'], ['Office accountant', 'Billing and monthly reports.']],
  biz: [['Accounting help for small shops', 'Monthly bookkeeping support.'], ['Logo and brand design', 'Logo, cards and shop sign design.'], ['Packing material supply', 'Boxes and tape in small quantities.'], ['Website for a small business', 'Five pages with a contact form.'], ['Bulk printing service', 'Leaflets, menus and visiting cards.'], ['Product photography', 'Clean pictures for an online shop.'], ['Office cleaning contract', 'Weekly or daily cleaning.'], ['Translation service', 'English and regional languages.']],
  notice: [['Library opening hours changed', 'How new reading room hours would be announced.'], ['Residents meeting', 'Road, water and street light issues on the list.'], ['Park closed for maintenance', 'How a short closure would be announced.'], ['Lost and found desk moved', 'How a change of counter would be announced.'], ['New bus stop location', 'How a moved bus stop would be announced.'], ['Waste collection timing', 'How a new collection time would be announced.'], ['Community hall booking opens', 'How booking dates would be announced.'], ['Tree planting drive', 'How a volunteer drive would be announced.']],
  around: [['Good spot for an evening walk', 'Quiet, with benches and shade.'], ['New walking track', 'A short track open morning and evening.'], ['Street art worth seeing', 'A long wall painted by local artists.'], ['Quiet place to read', 'A calm corner with plenty of light.'], ['Best time to see the sunset', 'Arrive half an hour early.'], ['Weekend market is busy', 'Mornings are easier than evenings.'], ['Small garden in bloom', 'Seasonal flowers for a few weeks.'], ['New cycle parking', 'Space for about twenty cycles.']],
  shop: [['20% off cotton wear', 'How a one-week shop offer looks.'], ['Second-hand furniture sale', 'Tables, chairs and shelves at reduced prices.'], ['Stationery combo offer', 'Notebooks, pens and a pouch.'], ['Buy one get one on bags', 'On selected everyday bags.'], ['Home decor clearance', 'Lamps, frames and cushions.'], ['Children’s books at half price', 'Picture books and early readers.'], ['Festival gift boxes', 'Three sizes, packed and ready.'], ['Kitchenware offer', 'Steel and cast iron cookware.']],
  food: [['Home-style lunch meals', 'Rice, curries and a dessert.'], ['Weekend biryani combo', 'Biryani, starter and dessert for two.'], ['Fresh breakfast menu', 'Served from 7 to 10:30 in the morning.'], ['Evening snacks offer', 'Tea and two snacks at one price.'], ['Homemade cakes to order', 'One day of notice needed.'], ['Millet meals', 'A light lunch with millets and vegetables.'], ['Tiffin subscription', 'Weekday lunch delivered.'], ['Juice of the week', 'Seasonal fruit, no added sugar.']],
  service: [['Home electrician visits', 'Fan, switch and wiring repairs.'], ['Phone repair', 'Screen and battery replacement.'], ['Plumbing help', 'Leaks, taps and blocked drains.'], ['Laptop cleaning', 'Dust removal and a quick check.'], ['Sofa cleaning at home', 'Fabric and leather.'], ['Furniture assembly', 'Beds, tables and wardrobes.'], ['Packing and moving help', 'For small flats.'], ['Tailoring and alterations', 'Ready in two days.']],
  learn: [['Spoken English evening class', 'Four weeks, three evenings a week.'], ['Python basics for students', 'Eight lessons with small projects.'], ['Drawing class for children', 'Weekend mornings.'], ['Guitar for beginners', 'Small group, basic chords first.'], ['Spreadsheet skills workshop', 'Formulas, tables and charts.'], ['Cooking basics course', 'Six everyday dishes.'], ['Handwriting practice', 'Twenty minutes a day.'], ['Photography with a phone', 'Light, angles and simple editing.']],
  travel: [['Two-night homestay offer', 'A quiet room with breakfast.'], ['Weekend trip to the hills', 'Shared cab and one-night stay.'], ['City heritage walk', 'Two hours with a guide.'], ['Family room offer', 'Weekday price with breakfast.'], ['Day trip for small groups', 'Leaves early, back by evening.'], ['Camping night', 'Tents, dinner and a campfire.'], ['Airport cab, fixed price', 'How a cab offer looks.'], ['Farm stay weekend', 'Farm walk and home-cooked meals.']],
  space: [['1 BHK flat for rent', 'Second floor with covered parking.'], ['Shared desk in an office', 'Desk, internet and a meeting room.'], ['Room for a working person', 'Furnished, with kitchen use.'], ['Small shop space', 'Ground floor on a busy street.'], ['2 BHK family flat', 'Near a school and a market.'], ['Hall for small events', 'Up to 60 guests.'], ['Storage room', 'Dry and locked, by the month.'], ['Studio for classes', 'Mirrors and a wooden floor.']],
  beauty: [['Haircut and styling offer', 'Weekday price with wash.'], ['Bridal makeup trial', 'One hour, two looks.'], ['Facial and clean-up offer', 'For first-time visitors.'], ['Mehendi for functions', 'Simple and full designs.'], ['Beard trim and shave', 'Walk-in, about 20 minutes.'], ['Nail care session', 'Clean, shape and polish.'], ['Hair spa offer', 'With a head massage.'], ['Makeup class', 'Everyday makeup in two hours.']],
  auto: [['Two-wheeler service package', 'Oil change, brake check and wash.'], ['Used hatchback for sale', 'Petrol, single owner.'], ['Car wash at home', 'Outside and inside.'], ['Tyre check and rotation', 'About 30 minutes.'], ['Scooter for sale', 'Three years old, well kept.'], ['Battery replacement', 'Fitted at home.'], ['Car interior cleaning', 'Seats, mats and dashboard.'], ['Driving lessons', 'Ten sessions for beginners.']],
};
export const TAGS = Object.keys(IDEAS);
export const DEFAULT_STATES = [{ state: 'Karnataka', cities: 'Bengaluru, Mysuru, Mangaluru' }, { state: 'Kerala', cities: 'Kochi, Kozhikode, Thrissur' }];
const TIMED = new Set(['event', 'game', 'fitness']);

const shuffle = (list, rnd) => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const cell = (state, tag) => `${state}|${tag}`;
const lower = (s) => String(s ?? '').trim().toLowerCase();

/** Several areas can share a state (Bengaluru and Mysuru): one entry per state, with all their cities. */
export function statesOf(regions, only = []) {
  const out = new Map();
  for (const r of regions) {
    if (only.length && !only.some((s) => lower(s) === lower(r.state))) continue;
    const cities = String(r.cities ?? '').split(',').map((c) => c.trim()).filter(Boolean);
    out.set(r.state, [...new Set([...(out.get(r.state) ?? []), ...(cities.length ? cities : [r.state])])]);
  }
  return out;
}

/** When a post stops being shown; same rule as post-lifetime.util.ts. Null = no known end. */
export function endsAt(t) {
  if (t.event_end) return Date.parse(t.event_end);
  const from = Date.parse(t.published_at ?? t.created_at);
  if (Number.isNaN(from) || !(t.expires_in > 0)) return null;
  const limit = from + t.expires_in * 60000;
  return t.event_start ? Math.max(limit, Date.parse(t.event_start)) : limit;
}

/** The posts still missing. `have`: [{ state, tag, title }] shown now or waiting in Review, state by full name. */
export function build({ states, tags = TAGS, per = 4, have = [], preview = false, now = Date.now(), rnd = Math.random, id = randomUUID }) {
  const count = new Map(); const titles = new Set();
  for (const h of have) { const k = cell(h.state, h.tag); count.set(k, (count.get(k) ?? 0) + 1); titles.add(`${h.state}|${lower(h.title)}`); }
  const make = (state, cities, tag) => {
    const city = cities[Math.floor(rnd() * cities.length)];
    // All ideas in all cities of the state, in random order: the first title not in use there.
    const idea = shuffle(IDEAS[tag].flatMap((i) => [city, ...cities].map((c) => [i, c])), rnd).find(([i, c]) => !titles.has(`${state}|${lower(`${MARK}${i[0]}, ${c}`)}`));
    if (!idea) return null;
    const [[name, text], where] = idea;
    const title = `${MARK}${name}, ${where}`;
    titles.add(`${state}|${lower(title)}`);
    const start = new Date(now + DAY * (2 + Math.floor(rnd() * 5))); start.setUTCHours(1 + Math.floor(rnd() * 12), 30, 0, 0); // 7:00 to 18:00 IST
    const timed = TIMED.has(tag);
    const end = timed ? start.getTime() + 2 * HOUR : now + DAY * (3 + rnd() * 4);
    const key = id();
    return {
      source: SOURCE, externalId: key, sourceUrl: `https://todbook.com/?sample=${key}`, expiresAt: new Date(end).toISOString(),
      attribution: 'Todbook sample post', license: 'Written by Todbook (sample content)', permissionState: 'first_party_consent', regionScope: 'district', locationPrecision: 'none',
      normalized: {
        title, highlight: `${text}\n\n${NOTE}`, tag, lat: null, lng: null, state, country: 'India', hood_id: where, product_link: null,
        event_start: timed ? start.toISOString() : null, event_end: timed ? new Date(end).toISOString() : null,
        online_only: true, // nobody has to go anywhere, so there is no pin to invent
        sample: true,
      },
    };
  };
  const out = [];
  if (preview) {
    // Until samples may publish by themselves: a few to look at in Review, not hundreds.
    const all = [...states];
    for (const tag of tags) {
      if (have.filter((h) => h.tag === tag && h.waiting).length >= PREVIEW || !all.length) continue;
      const [state, cities] = all[Math.floor(rnd() * all.length)];
      out.push(make(state, cities, tag));
    }
  } else {
    for (const [state, cities] of states) for (const tag of tags) for (let n = count.get(cell(state, tag)) ?? 0; n < per; n++) out.push(make(state, cities, tag));
  }
  return shuffle(out.filter(Boolean), rnd); // mixed, so the feed does not show one state after another
}

/** `rest` reads the database; without it (dry run) nothing is known to be live. */
export async function read({ row = null, rest = null, now = Date.now(), rnd = Math.random } = {}) {
  const cfg = row?.adapter_config ?? {};
  const allowed = (cfg.tags ?? TAGS).filter((t) => IDEAS[t]);
  const tags = row?.approval_mode === 'auto' ? allowed.filter((t) => row.allowed_tags.includes(t)) : allowed;
  const per = Math.min(6, Math.max(1, Number(cfg.per_category) || 4));
  if (!rest) return build({ states: statesOf(DEFAULT_STATES), tags, per, now, rnd });

  const states = statesOf(await rest('ingest_regions?enabled=is.true&select=state,cities&order=key'), cfg.states ?? []);
  const nameOf = new Map((await rest('india_states?select=code,name')).map((s) => [s.code, s.name]));
  const pages = async (path) => { const all = []; for (let from = 0; ; from += 1000) { const got = await rest(`${path}&order=id&limit=1000&offset=${from}`); all.push(...got); if (got.length < 1000) return all; } };
  const live = (await pages('tags?publish_status=eq.published&select=id,state,tag,title,created_at,published_at,expires_in,event_start,event_end')).filter((t) => (endsAt(t) ?? Infinity) > now + 12 * HOUR); // ending tonight: replace it now
  const waiting = (await pages(`ingested_items?source=eq.${SOURCE}&review_status=eq.pending&select=id,normalized,expires_at`)).filter((i) => Date.parse(i.expires_at) > now);
  const have = [...live.map((t) => ({ state: nameOf.get(t.state) ?? t.state, tag: t.tag, title: t.title })),
    ...waiting.map((i) => ({ state: i.normalized.state, tag: i.normalized.tag, title: i.normalized.title, waiting: true }))];
  return build({ states, tags, per, have, preview: row?.approval_mode !== 'auto', now, rnd });
}
