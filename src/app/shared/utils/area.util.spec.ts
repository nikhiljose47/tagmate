import {
  areaBounds,
  areaFeature,
  bearingTo,
  clampRadius,
  distanceM,
  edgePoint,
  formatDiameter,
  postArea,
} from './area.util';

describe('area.util', () => {
  const area = { lat: 10.01, lng: 76.34, radiusM: 250 };

  it('keeps the radius within 50-2500 m in 5 m steps', () => {
    expect([0, 50, 252, 2500, 9999].map(clampRadius)).toEqual([50, 50, 250, 2500, 2500]);
  });

  it('shows the diameter in m, then km', () => {
    expect([50, 250, 500, 625, 2500].map(formatDiameter)).toEqual([
      '100 m',
      '500 m',
      '1 km',
      '1.25 km',
      '5 km',
    ]);
  });

  it('draws a closed circle whose edge is one radius from the centre', () => {
    const ring = areaFeature(area).geometry.coordinates[0]!;
    expect(ring[0]).toEqual(ring[ring.length - 1]!);
    for (const [lng, lat] of ring) {
      expect(distanceM(area.lat, area.lng, lat!, lng!)).toBeCloseTo(250, 1);
    }
  });

  it('finds the direction of an edge point and bounds that hold the circle', () => {
    const [lng, lat] = edgePoint(area, 60);
    expect(bearingTo(area.lat, area.lng, lat, lng)).toBeCloseTo(60, 0);
    const [[west, south], [east, north]] = areaBounds(area);
    expect(west < area.lng && east > area.lng && south < area.lat && north > area.lat).toBeTrue();
  });

  it('has no area for pins, posts without a position and invalid radii', () => {
    expect(postArea({ lat: 10, lng: 76, radiusM: 250 })).toEqual({
      lat: 10,
      lng: 76,
      radiusM: 250,
    });
    expect(postArea({ lat: 10, lng: 76 })).toBeNull();
    expect(postArea({ lat: 10, lng: 76, radiusM: null })).toBeNull();
    expect(postArea({ lat: null, lng: null, radiusM: 250 })).toBeNull();
    expect(postArea({ lat: 10, lng: 76, radiusM: 49 })).toBeNull();
    expect(postArea({ lat: 10, lng: 76, radiusM: 2501 })).toBeNull();
  });
});
