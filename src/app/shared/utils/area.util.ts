import type { Feature, Polygon } from 'geojson';

/** Limits of a post's area; the database enforces the same ones (tags_radius_m_check). */
export const MIN_RADIUS_M = 50;
export const MAX_RADIUS_M = 2500;
export const DEFAULT_RADIUS_M = 250;
export const AREA_COLOR = '#6366f1';

const EARTH_RADIUS_M = 6_371_008.8;
const CIRCLE_POINTS = 128;
const rad = (deg: number): number => (deg * Math.PI) / 180;
const deg = (radians: number): number => (radians * 180) / Math.PI;

export interface AreaCircle {
  lat: number;
  lng: number;
  radiusM: number;
}

/** Whole 5 m steps (so the diameter moves in 10 m steps), kept within the limits. */
export function clampRadius(radiusM: number): number {
  return Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, Math.round(radiusM / 5) * 5));
}

/** The post's area, or null for a pin, a post without a position or an invalid radius. */
export function postArea(
  post: { lat: number | null; lng: number | null; radiusM?: number | null } | null | undefined,
): AreaCircle | null {
  if (!post || post.lat === null || post.lng === null) return null;
  const { lat, lng, radiusM } = post;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !radiusM) return null;
  return radiusM >= MIN_RADIUS_M && radiusM <= MAX_RADIUS_M ? { lat, lng, radiusM } : null;
}

export function formatDiameter(radiusM: number): string {
  const metres = Math.round(radiusM * 2);
  return metres < 1000 ? `${metres} m` : `${Number((metres / 1000).toFixed(2))} km`;
}

export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const h =
    Math.sin(rad(bLat - aLat) / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compass direction in degrees; accurate enough over the few km an area can span. */
export function bearingTo(aLat: number, aLng: number, bLat: number, bLng: number): number {
  return deg(Math.atan2((bLng - aLng) * Math.cos(rad(aLat)), bLat - aLat));
}

/** The [lng, lat] point on the circle's edge in the given compass direction. */
export function edgePoint(area: AreaCircle, bearing: number): [number, number] {
  const angle = area.radiusM / EARTH_RADIUS_M;
  const lat = rad(area.lat);
  const b = rad(bearing);
  const edgeLat = Math.asin(
    Math.sin(lat) * Math.cos(angle) + Math.cos(lat) * Math.sin(angle) * Math.cos(b),
  );
  const edgeLng =
    rad(area.lng) +
    Math.atan2(
      Math.sin(b) * Math.sin(angle) * Math.cos(lat),
      Math.cos(angle) - Math.sin(lat) * Math.sin(edgeLat),
    );
  return [deg(edgeLng), deg(edgeLat)];
}

export function areaFeature(area: AreaCircle): Feature<Polygon> {
  const ring = Array.from({ length: CIRCLE_POINTS }, (_, i) =>
    edgePoint(area, (i * 360) / CIRCLE_POINTS),
  );
  ring.push(ring[0]!);
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
}

/** [[west, south], [east, north]] */
export function areaBounds(area: AreaCircle): [[number, number], [number, number]] {
  return [
    [edgePoint(area, 270)[0], edgePoint(area, 180)[1]],
    [edgePoint(area, 90)[0], edgePoint(area, 0)[1]],
  ];
}
