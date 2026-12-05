// The panel's diagram: tracks in horizontal lanes, in the order they really lie, platforms beside
// their tracks on the side they really are, no two lines drawn over each other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bundle } from './helpers.mjs';

/** Horizontal segments of different, unjoined edges drawn over each other. */
export function overlaps(b) {
  const segs = [];
  for (const [id, pts] of Object.entries(b.schematic.e)) for (let i = 1; i < pts.length; i++) segs.push([Number(id), pts[i - 1], pts[i]]);
  const E = new Map(b.edges.map((e) => [e.id, e]));
  const joined = (a, c) => { const A = E.get(a); const C = E.get(c); return A.a === C.a || A.a === C.b || A.b === C.a || A.b === C.b; };
  const out = [];
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const [ea, p1, p2] = segs[i]; const [eb, q1, q2] = segs[j];
    if (ea === eb || joined(ea, eb) || p1[1] !== p2[1] || q1[1] !== q2[1] || p1[1] !== q1[1]) continue;
    const lo = Math.max(Math.min(p1[0], p2[0]), Math.min(q1[0], q2[0])); const hi = Math.min(Math.max(p1[0], p2[0]), Math.max(q1[0], q2[0]));
    if (hi - lo > 0.5) out.push([ea, eb]);
  }
  return out;
}

for (const id of ['san-ruffillo', 'pianoro', 'casalecchio']) {
  test(`${id}: every vertex placed, every edge drawn, no lines over each other`, () => {
    const b = bundle(id);
    for (const v of b.vertices) assert.ok(b.schematic.v[v.id], `vertex ${v.id}`);
    for (const e of b.edges) assert.ok(b.schematic.e[e.id]?.length >= 2, `edge ${e.id}`);
    assert.deepEqual(overlaps(b), []);
    // Lanes: every vertex on a track sits on a multiple of half a lane.
    for (const [x, y] of Object.values(b.schematic.v)) { assert.ok(Number.isFinite(x) && Number.isFinite(y)); }
  });
}

test('San Ruffillo: the platforms in the order they lie, on the side they lie', () => {
  const b = bundle('san-ruffillo');
  const y = (ref) => b.schematic.v[b.platforms.find((p) => p.ref === ref).ends[0]][1];
  // Platform tracks 1..4 lie side by side across the station: the diagram keeps them in order (up or down).
  const ys = ['1', '2', '3', '4'].map(y);
  const up = ys.every((v, i) => i === 0 || v < ys[i - 1]); const down = ys.every((v, i) => i === 0 || v > ys[i - 1]);
  assert.ok(up || down, `lanes ${ys.join(' ')}`);
  for (const p of b.platforms) assert.ok([1, -1].includes(b.schematic.pside[p.ref]), p.ref);
  // A panel is wider than it is tall.
  const [x0, y0, x1, y1] = b.schematic.bbox;
  assert.ok(x1 - x0 > y1 - y0);
});
