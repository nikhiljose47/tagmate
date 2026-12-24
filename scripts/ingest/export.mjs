// Turns validated rows into the JSON the admin app's "Import" box reads, so a dry run can be
// reviewed by an editor without any service key or production write.
const TYPE_BY_TAG = { event: 'event', job: 'job', notice: 'gov', learn: 'gov', alert: 'civic', shop: 'business', food: 'business', service: 'business' };

// Fixed offices, looked up once on OpenStreetMap (2026-12-23). Everything else is placed by a person.
const PLACES = {
  'Technopark, Kazhakkoottam, Thiruvananthapuram, Kerala': [8.55783, 76.88074],
  'Kerala Public Service Commission, Pattom, Thiruvananthapuram, Kerala': [8.51861, 76.94238],
  'Bangalore International Centre, 4th Main Road, Domlur 2nd Stage, Bengaluru, Karnataka 560071': [12.96677, 77.63529],
  'ASAP Kerala, Thiruvananthapuram, Kerala': [8.59191, 76.88299], // registered office area; the course page names the centre
};

export function toImport(row) {
  const n = row.normalized;
  const [lat, lng] = n.lat == null || n.lng == null ? PLACES[n.hood_id] ?? [null, null] : [n.lat, n.lng];
  return {
    id: `${row.source}:${row.external_id}`, // stable, unlike some page links
    type: TYPE_BY_TAG[n.tag] ?? 'gov',
    category: n.tag,
    title: n.title,
    description: n.highlight,
    ...(lat == null && ['district', 'state', 'national', 'international'].includes(row.region_scope) ? { scope: row.region_scope } : {}),
    location: n.hood_id ?? null,
    state: n.state ?? null,
    lat,
    lng,
    starts_at: n.event_start ?? null,
    ends_at: n.event_end ?? null,
    expires_at: row.expires_at ?? null,
    source_url: row.source_url,
    link: n.product_link ?? null,
    // No pin yet: a person places it, because an automatic lookup of an office name often lands in the wrong town.
    ...(lat == null ? { find_location: false } : {}),
    image_urls: [],
    attribution: row.attribution,
    license: row.license,
  };
}
