// The station view's moving parts, away from any canvas: trains of their real types, exactly as
// long as the simulation's; the crowds, a pure function of the shift (deterministic, and never
// touching the state).
import test from 'node:test';
import assert from 'node:assert/strict';
import { consist, typeOf, TYPES } from '../src/consist.js';
import { createCrowd, platformGeometry, onPlatform, alongPlatform } from '../src/crowd.js';
import { fingerprint } from '../src/fingerprint.js';
import { example } from './helpers.mjs';

test('train types: chosen by category, brand and route, as long as the simulation says', () => {
  assert.equal(typeOf('AV', 'Saetta Rossa'), 'hs8');
  assert.equal(typeOf('AV', 'Saetta Argento'), 'tilt7');
  assert.equal(typeOf('IC', 'Lampo Blu'), 'ic');
  assert.equal(typeOf('MERCI'), 'freight');
  assert.ok(['dd5', 'ddpp'].includes(typeOf('REG', 'Regionale', '', '17501')));
  assert.equal(typeOf('COM', 'Metro-North', 'New Haven'), 'm8');
  assert.equal(typeOf('COM', 'Metro-North', 'Harlem'), 'm7');
  assert.equal(typeOf('COM', 'Metro-North', 'Hudson', '869', 'Poughkeepsie'), 'diesel');
  assert.equal(typeOf('COM', 'LIRR', 'Montauk Branch'), 'diesel');
  assert.ok(['m7', 'm9'].includes(typeOf('COM', 'LIRR', 'Babylon Branch', '1920')));
  for (const [type, len] of [['hs8', 200], ['tilt7', 200], ['ic', 300], ['dd5', 150], ['ddpp', 150], ['emu4', 120], ['freight', 550], ['m7', 250], ['m8', 250], ['m9', 250], ['diesel', 250]]) {
    const c = consist(type, len);
    const sum = c.cars.reduce((a, x) => a + x.len, 0);
    assert.ok(Math.abs(sum - len) < 1e-6, `${type}: ${sum} m`);
    // Real cars, stretched or shrunk by a few per cent at most.
    assert.ok(Math.abs(c.scale - 1) <= 0.12, `${type} ${len} m: scale ${c.scale}`);
    assert.ok(c.cars.every((x, i) => i === 0 || Math.abs(x.from - (c.cars[i - 1].from + c.cars[i - 1].len)) < 1e-6));
    assert.ok(TYPES[type].name);
  }
  // A high-speed set at 200 m is eight cars of about 25 m; New York's are 85-foot cars.
  assert.equal(consist('hs8', 200).cars.length, 8);
  assert.ok(Math.abs(consist('m7', 250).cars[0].len - 25.9) < 1.2);
});

test('platforms as places to stand: along the track, on the platform side', async () => {
  const { net } = await example();
  const geo = platformGeometry(net, { sides: { [net.platforms[0].ref]: -1 } });
  assert.equal(geo.size, net.platforms.length);
  for (const P of geo.values()) {
    assert.ok(P.len > 30 && P.acc >= 0 && P.acc <= P.len);
    const a = onPlatform(P, P.len / 2, 0); const b = onPlatform(P, P.len / 2, 3);
    assert.ok(Math.abs(Math.hypot(b[0] - a[0], b[1] - a[1]) - 3) < 0.01);
    assert.ok(Math.abs(alongPlatform(P, a) - P.len / 2) < 0.5);
  }
});

test('crowds are a pure function of the shift: the same at the same moment, and the state untouched', async () => {
  const { E, net, G } = await example();
  const day = G.days[0] || { id: 'd', start: 7 * 3600, end: 9 * 3600, flags: {} };
  const st = E.newShift(net, { seed: 'crowd', day });
  st.auto = true;
  const a = createCrowd(net); const b = createCrowd(net);
  let seen = 0; let max = 0;
  for (let i = 0; i < 90; i++) {
    E.run(net, st, 40);
    const before = JSON.stringify(st); const fp = fingerprint(st);
    const x = a.at(st, st.t + 0.5); const y = b.at(st, st.t + 0.5);
    assert.equal(JSON.stringify(st), before, 'the state is not changed');
    assert.equal(fingerprint(st), fp);
    assert.equal(x.n, y.n);
    assert.deepEqual([...x.buf.slice(0, x.n * 4)], [...y.buf.slice(0, y.n * 4)]);
    seen += x.n; max = Math.max(max, x.n);
    for (let k = 0; k < x.n; k++) assert.ok(Number.isFinite(x.buf[k * 4]) && Number.isFinite(x.buf[k * 4 + 1]));
  }
  assert.ok(seen > 0 && max > 10, `people on the platforms (at most ${max})`);
  // And a shift played with the crowd watching it ends exactly as one played without.
  const s1 = E.newShift(net, { seed: 'twin', day }); const s2 = E.newShift(net, { seed: 'twin', day });
  s1.auto = s2.auto = true;
  const c = createCrowd(net);
  for (let i = 0; i < 60; i++) { E.run(net, s1, 30); E.run(net, s2, 30); c.at(s1); c.expected(s1); }
  assert.equal(fingerprint(s1), fingerprint(s2));
});
