// Turns validated rows into the JSON the admin app's "Import" box reads, so a dry run can be
// reviewed by an editor without any service key or production write.
const TYPE_BY_TAG = { event: 'event', job: 'job', notice: 'gov', learn: 'gov', alert: 'civic', shop: 'business', food: 'business', service: 'business' };

export function toImport(row) {
  const n = row.normalized;
  return {
    type: TYPE_BY_TAG[n.tag] ?? 'gov',
    category: n.tag,
    title: n.title,
    description: n.highlight,
    location: n.hood_id ?? null,
    state: n.state ?? null,
    lat: n.lat ?? null,
    lng: n.lng ?? null,
    starts_at: n.event_start ?? null,
    ends_at: n.event_end ?? null,
    expires_at: row.expires_at ?? null,
    source_url: row.source_url,
    link: n.product_link ?? null,
    // No pin yet: a person places it, because an automatic lookup of an office name often lands in the wrong town.
    ...(n.lat == null || n.lng == null ? { find_location: false } : {}),
    image_urls: [],
    attribution: row.attribution,
    license: row.license,
  };
}
