// Geometry on a small patch of the Earth: a station and its throat, a few kilometres across, so a
// local equirectangular projection (metres east and north of a centre) is exact enough, and every
// later step works in metres. Plus the few helpers on polylines the importer and the renderer
// share: lengths, a point at a distance, the nearest point, bearings, the main axis (PCA).

const R = 6371008.8;
const RAD = Math.PI / 180;

/** A projection centred on (lat0, lon0): { fwd([lat, lon]) -> [x, y] metres, inv([x, y]) -> [lat, lon] }. */
export function projection(lat0, lon0) {
  const kx = R * RAD * Math.cos(lat0 * RAD);
  const ky = R * RAD;
  return {
    lat0, lon0,
    fwd: (lat, lon) => [round2((lon - lon0) * kx), round2((lat - lat0) * ky)],
    inv: (x, y) => [lat0 + y / ky, lon0 + x / kx],
  };
}

/** Rounds to centimetres: coordinates in bundles stay short and the same on every machine. */
export const round2 = (v) => Math.round(v * 100) / 100;

/** Distance between two lat/lon points, in metres (haversine). */
export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * RAD; const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Length of a polyline [[x, y], ...]. */
export function length(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}

/** The point `d` metres along a polyline (clamped), and the index of its segment. */
export function along(pts, d) {
  if (d <= 0) return { p: pts[0].slice(), i: 0 };
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = dist(pts[i - 1], pts[i]);
    if (s + l >= d) {
      const t = l > 0 ? (d - s) / l : 0;
      return { p: [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t], i: i - 1 };
    }
    s += l;
  }
  return { p: pts[pts.length - 1].slice(), i: Math.max(0, pts.length - 2) };
}

/** Splits a polyline at `d` metres: [first part, second part]. */
export function splitAt(pts, d) {
  const { p, i } = along(pts, d);
  return [[...pts.slice(0, i + 1), p], [p, ...pts.slice(i + 1)]];
}

/** The part of a polyline between d0 and d1 metres. */
export function slice(pts, d0, d1) {
  const [, rest] = splitAt(pts, d0);
  return splitAt(rest, d1 - d0)[0];
}

/** Nearest point on segment ab to p: { p, t (0..1), d }. */
export function nearestOnSegment(p, a, b) {
  const dx = b[0] - a[0]; const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const q = [a[0] + dx * t, a[1] + dy * t];
  return { p: q, t, d: dist(p, q) };
}

/** Nearest point on a polyline: { p, d (distance from it), at (metres along the line) }. */
export function nearestOnLine(p, pts) {
  let best = { p: pts[0], d: Infinity, at: 0 };
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const n = nearestOnSegment(p, pts[i - 1], pts[i]);
    const l = dist(pts[i - 1], pts[i]);
    if (n.d < best.d) best = { p: n.p, d: n.d, at: s + l * n.t };
    s += l;
  }
  return best;
}

/** Bearing of the vector a->b, degrees clockwise from north (0..360). */
export function bearing(a, b) {
  const deg = Math.atan2(b[0] - a[0], b[1] - a[1]) / RAD;
  return (deg + 360) % 360;
}

/** Smallest difference between two bearings (0..180). */
export function angleDiff(a, b) {
  const d = Math.abs(((a - b) % 360 + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Unit direction of a polyline leaving its first point, measured over its first `span` metres. */
export function headingFrom(pts, span = 25) {
  const { p } = along(pts, Math.min(span, length(pts)));
  const dx = p[0] - pts[0][0]; const dy = p[1] - pts[0][1];
  const l = Math.hypot(dx, dy) || 1;
  return [dx / l, dy / l];
}

/** The principal axis of a cloud of points: { cx, cy, angle (radians, of the main direction) }. */
export function principalAxis(points) {
  let cx = 0; let cy = 0;
  for (const p of points) { cx += p[0]; cy += p[1]; }
  cx /= points.length || 1; cy /= points.length || 1;
  let sxx = 0; let syy = 0; let sxy = 0;
  for (const p of points) {
    const dx = p[0] - cx; const dy = p[1] - cy;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  return { cx, cy, angle: 0.5 * Math.atan2(2 * sxy, sxx - syy) };
}

/** Is point p inside polygon poly ([[x, y], ...], closed or not)? */
export function inPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]; const [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Douglas-Peucker simplification of a polyline, keeping its ends. */
export function simplify(pts, tol = 1) {
  if (pts.length < 3) return pts.map((p) => p.slice());
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = 0; let mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = nearestOnSegment(pts[i], pts[a], pts[b]).d;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]).map((p) => p.slice());
}
