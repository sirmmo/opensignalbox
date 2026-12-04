// The interlocking: no two conflicting routes at once; routes lock their sections and points and
// release them behind the train; overlaps; approach locking; failed and occupied points.
import test from 'node:test';
import assert from 'node:assert/strict';
import { newInterlocking, check, set, cancel, update, aspect } from '../src/interlocking.js';
import { net } from './helpers.mjs';

const fresh = (n) => ({ il: newInterlocking(n), occ: {}, foul: {}, t: 0 });

test('routes exist from every signal, end at a signal, a buffer or a line', () => {
  const n = net('san-ruffillo');
  assert.ok(n.routes.length > 20);
  for (const r of n.routes) {
    assert.ok(['signal', 'buffer', 'line'].includes(r.to.kind));
    assert.ok(r.sections.length >= 1);
    // A route runs edge to edge: each step starts where the last ended.
    for (let i = 1; i < r.steps.length; i++) {
      const a = n.E.get(r.steps[i - 1].e); const b = n.E.get(r.steps[i].e);
      const end = r.steps[i - 1].d === 1 ? a.b : a.a; const start = r.steps[i].d === 1 ? b.a : b.b;
      assert.equal(end, start);
    }
  }
});

test('two routes that share a section can never be set at once', () => {
  const n = net('san-ruffillo');
  let pairs = 0;
  for (const a of n.routes) {
    const b = n.routes.find((r) => r.from !== a.from && r.sections.some((s) => a.sections.includes(s)));
    if (!b) continue;
    const st = fresh(n);
    assert.ok(set(n, st, a.id).ok, a.id);
    const c = check(n, st, b.id);
    assert.equal(c.ok, false, `${a.id} and ${b.id}`);
    pairs++;
  }
  assert.ok(pairs > 10);
  // And everything settable at once is pairwise disjoint in its path sections.
  const st = fresh(n);
  for (const r of n.routes) set(n, st, r.id);
  const held = Object.keys(st.il.routes).map((id) => n.routeById.get(id));
  for (let i = 0; i < held.length; i++) for (let j = i + 1; j < held.length; j++) {
    assert.ok(!held[i].sections.some((s) => held[j].sections.includes(s)), `${held[i].id} / ${held[j].id}`);
  }
});

test('one route per signal; points move, then lock; the signal clears only when they lie right', () => {
  const n = net('san-ruffillo');
  const r = n.routes.find((x) => x.points.some((p) => p.k === 1));
  const st = fresh(n);
  assert.ok(set(n, st, r.id, { pointTime: 6 }).ok);
  assert.equal(aspect(n, st, r.from).a, 'red', 'points still moving');
  const other = n.routes.find((x) => x.from === r.from && x.id !== r.id);
  if (other) assert.equal(check(n, st, other.id).why, 'origin-busy');
  st.t = 7; update(n, st);
  assert.equal(aspect(n, st, r.from).a, 'green');
  for (const p of r.points) assert.equal(st.il.points[p.v].lock, r.id);
  // Occupied path: back to red.
  st.occ[r.sections[r.sections.length - 1]] = 'X';
  assert.equal(aspect(n, st, r.from).a, 'red');
});

test('sections are released one by one behind the train, points with them', () => {
  const n = net('san-ruffillo');
  const r = n.routes.filter((x) => x.sections.length >= 3).sort((a, b) => b.sections.length - a.sections.length)[0];
  const st = fresh(n);
  assert.ok(set(n, st, r.id, { pointTime: 0 }).ok);
  update(n, st);
  // The train runs through, two sections at a time.
  for (let k = 0; k < r.sections.length; k++) {
    st.occ = { [r.sections[k]]: 'T' };
    if (k + 1 < r.sections.length) st.occ[r.sections[k + 1]] = 'T';
    st.t++; update(n, st, { T: { v: 10 } });
    assert.equal(st.il.routes[r.id]?.state ?? 'gone', k === 0 ? 'passed' : st.il.routes[r.id] ? 'passed' : 'gone');
    for (let j = 0; j < k; j++) assert.equal(st.il.sections[r.sections[j]].lock, null, `section ${j} released at step ${k}`);
    assert.equal(st.il.sections[r.sections[k]].lock, r.id, `section ${k} still held under the train`);
  }
  st.occ = {}; st.t++; update(n, st, {});
  assert.equal(st.il.routes[r.id], undefined, 'the route is gone once the train has left it');
  for (const s of r.sections) assert.equal(st.il.sections[s].lock, null);
});

test('overlaps: kept clear past the destination, shared only with other overlaps, freed when the train stops', () => {
  const n = net('san-ruffillo');
  const r = n.routes.find((x) => x.to.kind === 'signal' && x.overlaps[0].sections.some((s) => !x.sections.includes(s)));
  assert.ok(r);
  const st = fresh(n);
  assert.ok(set(n, st, r.id, { pointTime: 0 }).ok);
  const ov = r.overlaps[st.il.routes[r.id].ov].sections.filter((s) => !r.sections.includes(s));
  for (const s of ov) assert.ok(st.il.sections[s].ov.includes(r.id));
  // A route whose path runs over that overlap is refused (unless it starts at r's destination).
  const clash = n.routes.find((x) => x.from !== r.to.id && x.from !== r.from && x.sections.some((s) => ov.includes(s)));
  if (clash) assert.equal(check(n, st, clash.id).ok, false);
  // The train arrives in the last section and stops: after 20 s the overlap goes.
  update(n, st);
  st.occ = { [r.sections[0]]: 'T' }; st.t++; update(n, st, { T: { v: 5 } });
  st.occ = { [r.sections[r.sections.length - 1]]: 'T' };
  for (let i = 0; i < 25; i++) { st.t++; update(n, st, { T: { v: 0 } }); }
  for (const s of ov) assert.ok(!st.il.sections[s].ov.includes(r.id));
});

test('approach locking: a route a train is coming to is cancelled only after the delay', () => {
  const n = net('san-ruffillo');
  const r = n.routes[0];
  const st = fresh(n);
  set(n, st, r.id, { pointTime: 0 }); update(n, st);
  const c = cancel(n, st, r.id, true, 60);
  assert.deepEqual([c.ok, c.delayed], [true, true]);
  assert.equal(aspect(n, st, r.from).a, 'red', 'at once to danger');
  st.t = 59; update(n, st);
  assert.ok(st.il.routes[r.id], 'still locked');
  st.t = 60; update(n, st);
  assert.equal(st.il.routes[r.id], undefined);
  // No train approaching: at once.
  set(n, st, r.id, { pointTime: 0 });
  assert.deepEqual(cancel(n, st, r.id, false), { ok: true, delayed: false });
  // Taken by a train: not at all.
  set(n, st, r.id, { pointTime: 0 }); update(n, st);
  st.occ[r.sections[0]] = 'T'; update(n, st, { T: { v: 5 } });
  assert.equal(cancel(n, st, r.id, false).why, 'taken');
});

test('failed points refuse routes that need them moved, not those that find them lying right', () => {
  const n = net('san-ruffillo');
  const r = n.routes.find((x) => x.points.some((p) => p.k === 1));
  const p = r.points.find((q) => q.k === 1);
  const st = fresh(n);
  st.il.points[p.v].failed = true;
  assert.equal(check(n, st, r.id).why, 'points-failed');
  st.il.points[p.v].k = 1;
  const c = check(n, st, r.id);
  assert.ok(c.ok || c.why !== 'points-failed', 'lying right: no move needed');
  // A train near the points: they cannot move under it.
  const st2 = fresh(n);
  st2.foul[p.v] = 'T';
  assert.equal(check(n, st2, r.id).why, 'points-occupied');
});
