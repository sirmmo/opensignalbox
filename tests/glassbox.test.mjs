// Copied from OpenColumns with the port itself (see src/glassbox.js).
// The GlassBox port against the crate itself: every scenario in tests/glassbox/ runs here and in
// the real `glassbox` 0.1.0 (tools/glassbox-conformance, whose output is expected.json), and every
// number of every tick must be the same double. Regenerate expected.json with:
//   (cd tools/glassbox-conformance && cargo run --release -- ../../tests/glassbox/*.scn) > tests/glassbox/expected.json
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Rules, compile, newState, addUnit, step, around, tokenize, splitBlocks, GlassBoxError } from '../src/glassbox.js';

const dir = new URL('./glassbox/', import.meta.url);
const expected = JSON.parse(readFileSync(new URL('expected.json', dir), 'utf8'));
const inf = (v) => (Array.isArray(v) ? v.map(inf) : v === 'inf' ? Infinity : v === '-inf' ? -Infinity : v);

function run(name) {
  const text = readFileSync(new URL(name, dir), 'utf8');
  const [head, script] = text.split('\n---\n');
  const rules = new Rules();
  let places = 0; let accounts = 1; let steps = 1;
  const edges = []; const later = [];
  for (const line of head.split('\n')) {
    const w = line.split('#')[0].split(/\s+/).filter(Boolean);
    if (!w.length) continue;
    if (w[0] === 'places') places = Number(w[1]);
    else if (w[0] === 'accounts') accounts = Number(w[1]);
    else if (w[0] === 'edge') edges.push([Number(w[1]), Number(w[2])]);
    else if (w[0] === 'steps') steps = Number(w[1]);
    else if (w[0] === 'unitdef') rules.declareUnit(w[1], w[2]);
    else if (w[0] === 'mapdef') {
      const d = {};
      for (let i = 2; i < w.length; i += 2) d[w[i]] = Number(w[i + 1]);
      rules.maps.push({ id: w[1], decay: 0, diffuse: 0, min: 0, max: Infinity, ...d });
    } else if (w[0] === 'resource') {
      const r = { id: w[1], scope: w[2], reach: 6, private: false };
      for (let i = 3; i < w.length; i++) { if (w[i] === 'reach') r.reach = Number(w[++i]); else if (w[i] === 'private') r.private = true; }
      rules.resources.push(r);
    } else later.push(w);
  }
  let warnings;
  try { ({ warnings } = compile(rules, name, script)); } catch (e) {
    if (!(e instanceof GlassBoxError)) throw e;
    return { error: e.reason, line: e.line };
  }
  const graph = Array.from({ length: places }, () => []);
  for (const [a, b] of edges) { graph[a].push(b); graph[b].push(a); }
  const s = newState(rules, places, accounts);
  for (const w of later) {
    if (w[0] === 'unit') addUnit(rules, s, rules.unit(w[1]), Number(w[2]), Number(w[3]));
    else if (w[0] === 'map') s.maps[rules.map(w[1])][Number(w[2])] = Number(w[3]);
    else if (w[0] === 'account') s.accounts[Number(w[1])][rules.resource(w[2])] = Number(w[3]);
    else if (w[0] === 'stock') s.units[Number(w[1])].stock[rules.resource(w[2])] = Number(w[3]);
    else if (w[0] === 'factor') s.factor[Number(w[1])] = Number(w[2]);
  }
  const ticks = [];
  for (let i = 0; i < steps; i++) {
    step(rules, graph, s);
    ticks.push(JSON.parse(JSON.stringify({
      maps: s.maps, accounts: s.accounts, units: s.units.map((u) => ({ stock: u.stock, satisfaction: u.satisfaction })),
      metrics: s.metrics, delivered: s.delivered, undelivered: s.undelivered,
    }, (k, v) => (v === Infinity ? 'inf' : v === -Infinity ? '-inf' : v))));
  }
  return { maps: rules.maps.map((m) => m.id), resources: rules.resources.map((r) => r.id), metrics: rules.metrics, warnings: warnings.length, ticks };
}

test('the port gives the crate\'s results, bit for bit, on every scenario', () => {
  const names = readdirSync(dir).filter((f) => f.endsWith('.scn')).sort();
  assert.deepEqual(names, Object.keys(expected.scenarios).sort(), 'expected.json covers every scenario');
  for (const name of names) {
    const got = run(name);
    const want = expected.scenarios[name];
    assert.deepEqual(inf(got), inf(want), name);
    // deepEqual on numbers is Object.is: the same double, not merely close.
  }
});

test('blocks, comments and errors as the crate has them', () => {
  assert.deepEqual(tokenize('unitRule a # note\n  map X out 1 // more\n\nend').map((l) => [l.no, l.words.length]), [[1, 2], [2, 4], [4, 1]]);
  assert.throws(() => splitBlocks('t.gbx', tokenize('unitRule a\n map X out 1\n'), ['unitRule']), /missing `end`/);
  assert.throws(() => splitBlocks('t.gbx', tokenize('mapRule a\nmapRule b\nend'), ['mapRule']), /missing `end` before this mapRule/);
  const r = new Rules();
  const { rest } = compile(r, 't.col', 'event riot\n if map Heat greater 3\nend\nmapRule m\n map A out 1\nend\n', ['event']);
  assert.equal(rest.length, 1);
  assert.equal(rest[0].kind, 'event');
  assert.equal(r.mapRules.length, 1);
  assert.deepEqual(around([[1], [0, 2], [1, 3], [2, 4], [3]], 2, 1), [[2, 0], [1, 1], [3, 1]]);
});
