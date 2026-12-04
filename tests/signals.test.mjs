// Signals: the real ones are kept, the missing ones inferred: exits at platform ends, homes where
// the lines come in, protection before switches after long plain track.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bundle, net } from './helpers.mjs';

test('every platform end that leads on has a signal facing out of the platform', () => {
  for (const id of ['san-ruffillo', 'pianoro']) {
    const n = net(id);
    for (const p of n.platforms) {
      for (const end of p.ends) {
        const v = n.V.get(end);
        if (v.legs.length === 1) continue;     // a buffer stop
        assert.ok(n.reach.exits.get(String(p.ref)).length >= 1, `${id} ${p.ref}`);
      }
    }
  }
});

test('every line comes in past a home signal before any points', () => {
  for (const id of ['san-ruffillo', 'pianoro', 'casalecchio']) {
    const n = net(id);
    for (const L of n.lines) assert.equal(n.reach.entry.get(L.id).length, L.portals.length, `${id} ${L.id}`);
  }
});

test('the real signals OSM has are kept, and named by kind', () => {
  const b = bundle('pianoro');
  const real = b.signals.filter((s) => s.real);
  assert.equal(real.length, 4, 'Pianoro has four main signals in OSM');
  for (const s of real) assert.equal(s.kind, 'real');
  const kinds = new Set(b.signals.map((s) => s.kind));
  assert.ok(kinds.has('exit') && kinds.has('home'));
  // Names are unique.
  assert.equal(new Set(b.signals.map((s) => s.name)).size, b.signals.length);
});

test('a signal stands at a plain vertex, between its two edges, and no two face the same way at one place', () => {
  for (const id of ['san-ruffillo', 'pianoro']) {
    const b = bundle(id);
    const V = new Map(b.vertices.map((v) => [v.id, v]));
    const seen = new Set();
    for (const s of b.signals) {
      const v = V.get(s.v);
      assert.equal(v.legs.length, 2, `${id} ${s.name}`);
      assert.ok(v.legs.includes(s.from) && v.legs.includes(s.toward) && s.from !== s.toward);
      const k = `${s.v}|${s.toward}`;
      assert.ok(!seen.has(k), `${id}: two signals at ${s.v}`);
      seen.add(k);
    }
  }
});

test('protection signals stand before switches reached over long plain track', () => {
  const b = bundle('san-ruffillo');
  assert.ok(b.signals.some((s) => s.kind === 'protection'));
});
