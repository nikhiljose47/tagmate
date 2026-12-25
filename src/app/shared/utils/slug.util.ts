/** Lowercase, dash-separated form of a name: "HSR Layout, Sector 2" → "hsr-layout-sector-2". */
export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** URL slug of a neighbourhood; places without a usable name share "nearby". */
export function hoodSlug(hood: string | null | undefined): string {
  return slugify(hood ?? '') || 'nearby';
}
