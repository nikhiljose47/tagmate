/**
 * The single definition of Indian states and UTs. `code` is the value stored and compared
 * everywhere (posts, home hoods, feed areas); names are only for display and matching input.
 * Codes are the vehicle-registration ones people recognise, not raw ISO 3166-2:IN.
 * Mirrored by `public.india_states` in the database: change both together.
 */
export const INDIAN_STATES: readonly {
  readonly code: string;
  readonly name: string;
  readonly aliases?: readonly string[];
}[] = [
  { code: 'AN', name: 'Andaman and Nicobar Islands', aliases: ['Andaman and Nicobar'] },
  { code: 'AP', name: 'Andhra Pradesh' },
  { code: 'AR', name: 'Arunachal Pradesh' },
  { code: 'AS', name: 'Assam' },
  { code: 'BR', name: 'Bihar' },
  { code: 'CH', name: 'Chandigarh' },
  { code: 'CG', name: 'Chhattisgarh', aliases: ['CT', 'Chattisgarh'] },
  {
    code: 'DH',
    name: 'Dadra and Nagar Haveli and Daman and Diu',
    aliases: ['Dadra and Nagar Haveli', 'Daman and Diu'],
  },
  {
    code: 'DL',
    name: 'Delhi',
    aliases: ['New Delhi', 'NCT of Delhi', 'National Capital Territory of Delhi'],
  },
  { code: 'GA', name: 'Goa' },
  { code: 'GJ', name: 'Gujarat' },
  { code: 'HR', name: 'Haryana' },
  { code: 'HP', name: 'Himachal Pradesh' },
  { code: 'JK', name: 'Jammu and Kashmir' },
  { code: 'JH', name: 'Jharkhand' },
  { code: 'KA', name: 'Karnataka' },
  { code: 'KL', name: 'Kerala' },
  { code: 'LA', name: 'Ladakh' },
  { code: 'LD', name: 'Lakshadweep' },
  { code: 'MP', name: 'Madhya Pradesh' },
  { code: 'MH', name: 'Maharashtra' },
  { code: 'MN', name: 'Manipur' },
  { code: 'ML', name: 'Meghalaya' },
  { code: 'MZ', name: 'Mizoram' },
  { code: 'NL', name: 'Nagaland' },
  { code: 'OD', name: 'Odisha', aliases: ['OR', 'Orissa'] },
  { code: 'PY', name: 'Puducherry', aliases: ['Pondicherry'] },
  { code: 'PB', name: 'Punjab' },
  { code: 'RJ', name: 'Rajasthan' },
  { code: 'SK', name: 'Sikkim' },
  { code: 'TN', name: 'Tamil Nadu' },
  { code: 'TS', name: 'Telangana', aliases: ['TG', 'Telengana'] },
  { code: 'TR', name: 'Tripura' },
  { code: 'UP', name: 'Uttar Pradesh' },
  { code: 'UK', name: 'Uttarakhand', aliases: ['UT', 'Uttaranchal'] },
  { code: 'WB', name: 'West Bengal' },
];

/** Badge codes for places other than Indian states; display only, never stored. */
const FOREIGN_BADGES: Record<string, string> = {
  // Listed so that visitors in India never load the browser's country names.
  india: 'IN',
  ontario: 'ON',
  'british columbia': 'BC',
  california: 'CA',
  'new york': 'NY',
  texas: 'TX',
  tokyo: 'TY',
};

/** "Jammu & Kashmir", "Karnātaka" and " karnataka " all compare equal to the plain name. */
const fold = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const BY_SPELLING = new Map(
  INDIAN_STATES.flatMap((state) =>
    [state.code, state.name, ...(state.aliases ?? [])].map((s) => [fold(s), state] as const),
  ),
);

/** Punjab exists in Pakistan too: only an Indian (or unstated) country may use the table. */
const isIndia = (country: string | null | undefined): boolean =>
  ['', 'in', 'india', 'bharat'].includes(fold(country ?? ''));

const lookup = (state: string | null | undefined, country?: string | null) =>
  isIndia(country) ? BY_SPELLING.get(fold(state ?? '')) : undefined;

/** Canonical value of a state: "Karnataka" → "KA". Regions outside the table keep their name. */
export function stateCode(state: string | null | undefined, country?: string | null): string {
  return lookup(state, country)?.code ?? (state ?? '').trim();
}

/** Full name for a stored state: "KA" → "Karnataka". */
export function stateName(state: string | null | undefined, country?: string | null): string {
  return lookup(state, country)?.name ?? (state ?? '').trim();
}

/** Every way a state may still be spelled in rows written before codes were enforced. */
export function stateSpellings(state: string, country?: string | null): string[] {
  const known = lookup(state, country);
  return known ? [known.code, known.name, ...(known.aliases ?? [])] : [state.trim()];
}

/** The one id for a feed area. Falls back to the country when there is no state. */
export function areaIdOf(
  state: string | null | undefined,
  country: string | null | undefined,
): string {
  const region = stateCode(state, country);
  const land = isIndia(country) && country?.trim() ? 'india' : (country ?? '').trim();
  if (!land) return '';
  return `${region} ${land}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

let countryCodes: Map<string, string> | undefined;

/** ISO code of a country by its English name, from the browser's own list: "Germany" → "DE". */
function countryCode(name: string): string | undefined {
  if (!countryCodes) {
    countryCodes = new Map();
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
    for (const code of letters.flatMap((a) => letters.map((b) => a + b))) {
      // Retired codes share a name with their successor ("DD" is also Germany): skip those.
      if (Intl.getCanonicalLocales(`und-${code}`)[0] !== `und-${code}`) continue;
      const country = names.of(code);
      if (country) countryCodes.set(fold(country), code);
    }
  }
  return countryCodes.get(fold(name));
}

/**
 * Short badge for any place name. Unknown places get a derived code (first letters of the
 * first two words) so they still fit the compact chip.
 */
export function placeCode(name: string | undefined | null): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return '';

  const known =
    lookup(trimmed)?.code ?? FOREIGN_BADGES[trimmed.toLowerCase()] ?? countryCode(trimmed);
  if (known) return known;

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  return trimmed.slice(0, 2).toUpperCase();
}
