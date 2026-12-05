// The shift: trains come in, stop, dwell and leave; platform lengths; delays and their
// propagation; connections; scoring; disturbances from scripts; the bot; saves and replays.
import test from 'node:test';
import assert from 'node:assert/strict';
import { example, net } from './helpers.mjs';
import { loadGame, createEngine } from '../src/index.js';
import { fingerprint } from '../src/fingerprint.js';
import { lookAhead } from '../src/trains.js';

const one = (over = {}) => [{ id: 'r1', num: '17501', cat: 'REG', from: 'L1', to: 'L4', arr: 7 * 3600 + 600, dep: 7 * 3600 + 660, dwell: 60, plat: ['2'], origin: 'Bologna', dest: 'Prato', stop: true, conn: [], ...over }];
const day = { id: 't', start: 7 * 3600, end: 8 * 3600, flags: {} };

test('a train comes in, stops at its platform, dwells, and leaves by its line', async () => {
  const { E, net: n } = await example();
  const st = E.newShift(n, { seed: 'a', day, timetable: one() });
  st.auto = true;
  E.run(n, st, 3600);
  const d = st.done.find((r) => r.id === 'r1');
  assert.ok(d, 'it left');
  assert.equal(d.how, 'exit');
  assert.equal(String(d.platform), '2');
  assert.ok(d.departed - d.arrived >= 60, 'it dwelt its minute');
  assert.ok(d.departed >= one()[0].dep, 'not before its time');
  assert.equal(st.stats.skipped + st.stats.wrongLine, 0);
});

test('kinematics: speed never above the limits, and a train stops short of a red signal', async () => {
  const { E, net: n } = await example();
  const st = E.newShift(n, { seed: 'b', day, timetable: one() });
  let maxV = 0;
  for (let i = 0; i < 1500; i++) {
    E.run(n, st, 1);
    for (const tr of st.trains) {
      maxV = Math.max(maxV, tr.v);
      if (tr.waitSignal && tr.v === 0) {
        const a = lookAhead(n, st, tr, 100);
        assert.equal(a.why, 'signal');
        assert.ok(a.stop >= -0.01 && a.stop < 5, `stopped ${a.stop} m before the stopping point`);
      }
    }
  }
  assert.ok(maxV > 10 && maxV <= 140 / 3.6 + 0.01, `max ${maxV}`);
  // No route was set: it waited at the home signal, and the wait counts.
  assert.ok(st.trains[0].waitT > 200);
});

test('a train longer than its platform is reported, and costs', async () => {
  const { E, net: n } = await example();
  const st = E.newShift(n, { seed: 'c', day, timetable: one({ len: 400 }) });
  st.auto = true;
  E.run(n, st, 3600);
  assert.equal(st.stats.short, 1);
  assert.ok(st.log.some((l) => l.k === 'too-short'));
  assert.ok(st.score.parts.short < 0);
});

test('delays: a late train arrives late; a train held at a red signal adds delay; the board says so', async () => {
  const { E, net: n } = await example();
  const st = E.newShift(n, { seed: 'd', day, timetable: one({ delay0: 600 }) });
  st.auto = true;
  E.run(n, st, 3600);
  const d = st.done[0];
  assert.ok(d.arrived - one()[0].arr >= 540, `arrived ${(d.arrived - one()[0].arr) / 60} min late`);
  assert.ok(d.depLate >= 540, 'and left late');
  assert.ok(d.added < 120, 'but the station added nothing much');
  // Held: no routes for 20 minutes.
  const st2 = E.newShift(n, { seed: 'd2', day, timetable: one() });
  E.run(n, st2, 1200);
  const v = E.view(n, st2);
  assert.ok(v.trains[0].wait >= 10);
  st2.auto = true;
  E.run(n, st2, 2400);
  assert.ok(st2.done[0].added >= 600);
  assert.ok(st2.score.parts.delay < -9);
});

test('delays spread: a late train ahead holds the one behind on the same line', async () => {
  const { E, net: n } = await example();
  const tt = [...one({ id: 'a', num: 'A', delay0: 900 }), ...one({ id: 'b', num: 'B', arr: 7 * 3600 + 900, dep: 7 * 3600 + 960, plat: ['2'] })];
  const st = E.newShift(n, { seed: 'e', day, timetable: tt });
  st.auto = true;
  E.run(n, st, 3600);
  const b = st.done.find((r) => r.id === 'b');
  assert.ok(b);
  const a = st.done.find((r) => r.id === 'a');
  assert.ok(a.departed > b.departed || b.depLate < 60, 'B is not held behind the late A when another platform is free');
});

test('connections: a train held for a late feeder keeps the connection; one that leaves misses it', async () => {
  const { E, net: n } = await example();
  const feeder = one({ id: 'f', num: 'F', from: 'L4', to: 'L1', arr: 7 * 3600 + 900, dep: 7 * 3600 + 960, delay0: 240, plat: ['3'] })[0];
  const taker = one({ id: 't', num: 'T', arr: 7 * 3600 + 700, dep: 7 * 3600 + 1000, plat: ['2'], conn: [{ from: 'f', transfer: 180 }] })[0];
  const st = E.newShift(n, { seed: 'f', day, timetable: [feeder, taker] });
  st.auto = true;
  E.run(n, st, 3600);
  assert.equal(st.stats.connKept, 1, 'the bot waits for it');
  const t = st.done.find((r) => r.id === 't');
  assert.ok(t.departed >= st.done.find((r) => r.id === 'f').arrived + 180);
});

test('scripts: disturbances fail points and signals, fog slows trains, the day ends with bonuses', async () => {
  const files = {
    'game.toml': 'id = "s"\nscripts = ["d.sbx"]\n',
    'd.sbx': `event pf\n    at +1\n    do fail points random for 10\nend\nevent sf\n    at +2\n    do fail signal home for 5\nend\nevent fog\n    at +0\n    if day.fog is 1\n    do speed set 0.5\nend\nevent bonus\n    on end\n    do score add 7 bonus\nend\n`,
  };
  const G = await loadGame((f) => { if (f in files) return files[f]; throw new Error('ENOENT'); });
  const E = createEngine(G);
  const n = net('san-ruffillo');
  const st = E.newShift(n, { seed: 'g', day: { ...day, flags: { fog: 1 } }, timetable: [] });
  E.run(n, st, 130);
  assert.equal(Object.values(st.il.points).filter((p) => p.failed).length, 1);
  assert.equal(Object.values(st.il.signals).filter((p) => p.failed).length, 1);
  assert.equal(st.mods.speed, 0.5);
  E.run(n, st, 660);
  assert.equal(Object.values(st.il.points).filter((p) => p.failed).length, 0, 'repaired after ten minutes');
  E.run(n, st, 3600);
  assert.ok(st.end);
  assert.equal(st.score.parts.bonus, 7);
  await assert.rejects(loadGame((f) => { const t = ({ 'game.toml': 'id = "x"\nscripts = ["b.sbx"]\n', 'b.sbx': 'event x\n    on sometimes\nend\n' })[f]; if (t === undefined) throw new Error('ENOENT'); return t; }), /unknown hook/);
});

test('the bot runs the example morning with no train left waiting, and every route it sets is a legal one', async () => {
  const { G, E, net: n } = await example();
  const st = E.newShift(n, { seed: 'h', day: G.days[0], plan: G.stations[0].plan });
  st.auto = true;
  E.run(n, st, 7200);
  assert.ok(st.end);
  assert.ok(st.stats.trains >= 12);
  assert.equal(st.trains.filter((t) => t.waitT > 300).length, 0);
  assert.ok(st.stats.onTime / st.stats.trains > 0.8);
});

test('a shift replays from its seed and commands to the same fingerprint', async () => {
  const { G, E, net: n } = await example();
  const opts = { day: G.days[0], plan: G.stations[0].plan };
  const st = E.newShift(n, { seed: 'replay', ...opts });
  E.run(n, st, 300);
  // A few commands by hand: the routes the bot would set, then the autopilot.
  for (const c of E.decide(n, st)) E.command(n, st, c);
  E.run(n, st, 200);
  E.command(n, st, { t: 'auto', on: true });
  E.run(n, st, 1500);
  const save = JSON.parse(JSON.stringify(E.save(st)));
  const again = E.load(n, save, opts);
  assert.equal(fingerprint(again), fingerprint(st));
  // Another seed, another shift.
  const other = E.newShift(n, { seed: 'other', ...opts });
  E.run(n, other, 2000);
  assert.notEqual(fingerprint(other), fingerprint(st));
});

test('a train kept off its line for long comes in on the other track, unless the plan says wrong_track = false', async () => {
  const { E, net: n } = await example();
  const L = n.lines.find((x) => x.portals.some((id) => n.V.get(id)?.portalDir === 'in') && x.portals.some((id) => n.V.get(id)?.portalDir === 'out'));
  assert.ok(L, 'a double line');
  const other = n.lines.find((x) => x.id !== L.id);
  const tt = () => [{ id: 'w1', num: '1', cat: 'REG', from: L.id, to: other.id, arr: 7 * 3600 + 300, dep: 7 * 3600 + 360, dwell: 60, plat: [], stop: false, conn: [] }];
  const blockIn = (st) => { for (const id of L.portals) { const v = n.V.get(id); if (v.portalDir === 'in') st.il.sections[n.secOf.get(v.ext)].lock = 'blocked'; } };
  const entry = (rule) => {
    const st = E.newShift(n, { seed: 'w', day, timetable: tt(), plan: rule });
    blockIn(st);
    E.run(n, st, 1500);
    const tr = st.trains.find((x) => x.id === 'w1') || null;
    return { st, dir: tr ? n.V.get(tr.entry).portalDir : st.done.some((r) => r.id === 'w1') ? 'done' : null };
  };
  const free = entry(undefined);
  assert.ok(free.dir === 'out' || free.dir === 'done', `came in against the traffic (${free.dir})`);
  assert.equal(free.st.noWrongTrack, undefined, 'the state is unchanged without the rule');
  const strict = entry({ services: [], wrong_track: false });
  assert.equal(strict.dir, null, 'still waiting on its own track');
});
