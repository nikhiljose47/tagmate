import { POSTER_ASSET_INDEX } from './poster-asset-index.generated';

/**
 * Category-aware artwork pools. Only allowlisted local files from the generated
 * index (built from asset-manifest.json) can ever be returned — never post data.
 * Decorative stock imagery is never presented as the advertised item/venue.
 */
export type PoolName = 'obj' | 'person' | 'photo' | 'paper' | 'geo' | 'tex';
export interface PickedAsset { path: string; kind: 'svg' | 'object' | 'person' | 'photo'; }

type CategoryPools = Partial<Record<'obj' | 'person' | 'photo', string[]>>;

/** Slugs (file basenames) per category. Missing files are filtered out at load. */
const BY_CATEGORY: Record<string, CategoryPools> = {
  food: { obj: ['hot-beverage', 'teacup-without-handle', 'steaming-bowl', 'bowl-with-spoon', 'pizza', 'banana', 'cooking', 'birthday-cake'], person: ['cook', 'farmer'], photo: ['coffee-cup', 'teapot', 'bowl-of-rice', 'fresh-vegetables', 'bread-loaf', 'fruit-basket', 'tea-kettle', 'spices'] },
  learn: { obj: ['books', 'graduation-cap', 'pencil', 'light-bulb'], person: ['teacher', 'student', 'scientist'], photo: ['typewriter', 'paint-brushes'] },
  game: { obj: ['soccer-ball', 'cricket-game', 'trophy', 'basketball'], person: ['person-running'] },
  fitness: { obj: ['running-shoe', 'bicycle', 'lotus', 'trophy'], person: ['person-running', 'person-biking', 'person-in-lotus-position'], photo: ['dumbbell'] },
  job: { obj: ['briefcase', 'laptop', 'calendar', 'hammer-and-wrench'], person: ['office-worker', 'technologist', 'construction-worker', 'factory-worker', 'mechanic'], photo: ['typewriter', 'telephone'] },
  event: { obj: ['party-popper', 'balloon', 'microphone', 'musical-notes', 'guitar', 'ticket', 'megaphone', 'artist-palette', 'headphone'], person: ['singer', 'artist', 'woman-dancing', 'man-dancing', 'clapping-hands'], photo: ['guitar', 'lantern', 'pottery', 'paint-brushes'] },
  shop: { obj: ['shopping-bags', 'wrapped-gift', 'lipstick', 'teddy-bear', 'camera'], photo: ['suitcase', 'pottery', 'teapot', 'sewing-machine'] },
  service: { obj: ['wrench', 'hammer-and-wrench', 'laptop', 'light-bulb'], person: ['mechanic', 'technologist', 'health-worker'], photo: ['wrench', 'scissors', 'sewing-machine'] },
  beauty: { obj: ['lipstick', 'lotus', 'sunflower'], person: ['person-getting-haircut', 'person-getting-massage'], photo: ['scissors'] },
  auto: { obj: ['automobile', 'wrench'], person: ['mechanic'], photo: ['vintage-car', 'wrench'] },
  space: { obj: ['house-with-garden', 'potted-plant'], photo: ['wooden-chair', 'telephone'] },
  travel: { obj: ['airplane', 'camera'], person: ['pilot'], photo: ['suitcase', 'seashell'] },
  help: { obj: ['potted-plant', 'light-bulb'], person: ['handshake', 'people-hugging', 'waving-hand', 'person-raising-hand'] },
  around: { obj: ['house-with-garden', 'sunflower', 'potted-plant', 'camera', 'bicycle'], person: ['person-walking', 'waving-hand', 'people-hugging'], photo: ['lantern', 'pottery', 'seashell', 'wooden-chair'] },
  biz: { obj: ['briefcase', 'megaphone', 'shopping-bags'], person: ['office-worker'], photo: ['telephone', 'typewriter'] },
  poll: { obj: ['light-bulb', 'megaphone'], person: ['person-raising-hand'] },
  'hot-now': { obj: ['party-popper', 'megaphone', 'balloon'], person: ['clapping-hands'] },
  available: { obj: ['calendar', 'briefcase'] },
  dating: { obj: ['sunflower', 'teacup-without-handle'] },
};
const DEFAULT_POOLS: CategoryPools = {
  obj: ['sunflower', 'potted-plant', 'light-bulb', 'books', 'hot-beverage', 'balloon'],
  person: ['waving-hand', 'person-walking'],
};

const KIND_OF: Record<PoolName, PickedAsset['kind']> = { obj: 'object', person: 'person', photo: 'photo', paper: 'svg', geo: 'svg', tex: 'svg' };
const bySlug = (paths: readonly string[]) => new Map(paths.map((p) => [p.replace(/^.*\//, '').replace(/\.\w+$/, ''), p]));
const INDEX = {
  obj: bySlug(POSTER_ASSET_INDEX.obj),
  person: bySlug(POSTER_ASSET_INDEX.person),
  photo: bySlug(POSTER_ASSET_INDEX.photo),
};

function candidates(pool: PoolName, category: string): string[] {
  if (pool === 'paper' || pool === 'geo' || pool === 'tex') return [...POSTER_ASSET_INDEX[pool]];
  const map = INDEX[pool];
  const own = (BY_CATEGORY[category]?.[pool] ?? []).map((s) => map.get(s)).filter((p): p is string => !!p);
  if (own.length || pool === 'photo') return own; // never borrow an unrelated photo
  return (DEFAULT_POOLS[pool] ?? []).map((s) => map.get(s)).filter((p): p is string => !!p);
}

/** Stable pick; skips paths already used on the same poster. */
export function pickAsset(pool: PoolName, category: string, seed: number, used: ReadonlySet<string>): PickedAsset | undefined {
  const list = candidates(pool, category);
  for (let i = 0; i < list.length; i++) {
    const p = list[(seed + i) % list.length]!;
    if (!used.has(p)) return { path: p, kind: KIND_OF[pool] };
  }
  return undefined;
}
