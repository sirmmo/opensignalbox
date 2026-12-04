// Timetables: generated from a service plan (both ways, turnbacks, connections), from an automatic
// plan for any station, and from GTFS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generate, autoPlan, secs, drawDelay, DEFAULT_CATEGORIES } from '../src/timetable.js';
import { parseCsv, parseGtfs, gtfsTrains, servicesOn } from '../src/gtfs.js';
import { net, bundle } from './helpers.mjs';

const st = () => ({ rng: 12345 });

test('a plan generates trains each way, turnbacks and connections, for the shift\'s hours', () => {
  const plan = { services: [
    { id: 'reg', cat: 'REG', from: 'L1', to: 'L4', every: 30, offset: 5, dwell: 1, numbers: [100, 199, 2], reverse: true, offset_back: 20 },
    { id: 'in', cat: 'REG', from: 'L1', every: 60, offset: 10, dwell: 3, turn: 'out', turn_min: 10, numbers: [300, 399, 2] },
    { id: 'out', cat: 'REG', to: 'L1', every: 60, offset: 40, numbers: [301, 399, 2] },
  ], connections: [{ from: 'in', to: 'reg-r', transfer: 4, within: 30 }] };
  const tt = generate(st(), plan, secs('07:00'), secs('09:00'), { lead: 0 });
  const reg = tt.filter((t) => t.svc === 'reg'); const back = tt.filter((t) => t.svc === 'reg-r');
  assert.equal(reg.length, 4); assert.equal(back.length, 4);
  assert.deepEqual(reg.map((t) => t.num), ['100', '102', '104', '106']);
  assert.ok(back.every((t) => t.from === 'L4' && t.to === 'L1'));
  const ins = tt.filter((t) => t.svc === 'in');
  assert.ok(ins.every((t) => t.next && tt.find((x) => x.id === t.next).svc === 'out'), 'each arrival turns into a departure');
  assert.ok(tt.some((t) => t.conn.length), 'a connection');
  assert.ok(tt.every((t) => t.src === 'plan'));
});

test('entry delays: on time often, late sometimes, freight early or late', () => {
  const s = st();
  const reg = Array.from({ length: 2000 }, () => drawDelay(s, DEFAULT_CATEGORIES.REG));
  const onTime = reg.filter((d) => d < 60).length / reg.length;
  assert.ok(onTime > 0.5 && onTime < 0.75, `${onTime}`);
  assert.ok(reg.every((d) => d >= 0 && d <= 90 * 60));
  const fr = Array.from({ length: 500 }, () => drawDelay(s, DEFAULT_CATEGORIES.MERCI));
  assert.ok(fr.some((d) => d < 0) && fr.some((d) => d > 600));
});

test('the automatic plan only pairs lines a train can run between, by platforms that connect them', () => {
  const n = net('san-ruffillo');
  const plan = autoPlan(n);
  assert.ok(plan.services.length >= 3);
  for (const sv of plan.services) {
    if (!sv.from || !sv.to || sv.stop === false) continue;
    for (const ref of sv.platforms) {
      assert.ok(n.reach.toPlatforms.get(sv.from).has(ref), `${sv.id}: ${sv.from} reaches ${ref}`);
      assert.ok(n.reach.fromPlatform.get(ref).has(sv.to), `${sv.id}: ${ref} leads to ${sv.to}`);
    }
  }
});

const FEED = {
  'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon,parent_station\nN,North,44.50,11.39,\nS,South,44.42,11.35,\nX,"San Ruffillo, Bologna",44.4627,11.3731,\nX1,Platform 1,44.4627,11.3731,X\n',
  'routes.txt': 'route_id,agency_id,route_short_name,route_long_name,route_type\nR,A,R1,"Bologna - Prato",2\n',
  'trips.txt': 'route_id,service_id,trip_id,trip_headsign,trip_short_name,block_id\nR,WK,t1,Prato,1701,b1\nR,WK,t2,Bologna,1702,\nR,WE,t3,Prato,1703,\n',
  'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt1,07:00:00,07:00:00,N,1\nt1,07:10:00,07:11:00,X1,2\nt1,07:30:00,07:30:00,S,3\nt2,07:20:00,07:20:00,S,1\nt2,07:40:00,07:41:00,X,2\nt2,08:00:00,08:00:00,N,3\nt3,07:00:00,07:00:00,N,1\nt3,07:10:00,07:11:00,X,2\n',
  'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20260101,20261231\nWE,0,0,0,0,0,1,1,20260101,20261231\n',
  'calendar_dates.txt': 'service_id,date,exception_type\nWE,20261209,2\n',
};

test('CSV with quotes and GTFS calendars', () => {
  const rows = parseCsv('a,b\n"x, y","he said ""hi"""\n');
  assert.deepEqual(rows, [{ a: 'x, y', b: 'he said "hi"' }]);
  const feed = parseGtfs(FEED);
  assert.deepEqual([...servicesOn(feed, '20261209')], ['WK'], 'a Wednesday');
  assert.deepEqual([...servicesOn(feed, '20261212')], ['WE'], 'a Saturday');
});

test('GTFS trains at a station: times, platforms as children, lines by bearing', () => {
  const n = net('san-ruffillo');
  const tt = gtfsTrains(parseGtfs(FEED), { name: 'San Ruffillo', date: '20261209', net: n, centre: bundle('san-ruffillo').centre });
  assert.equal(tt.length, 2, 'the weekend trip is not on Wednesday');
  const a = tt.find((t) => t.num === '1701');
  assert.equal(a.arr, secs('07:10')); assert.equal(a.dep, secs('07:11'));
  assert.equal(a.dest, 'Prato'); assert.equal(a.src, 'gtfs');
  const L = (id) => n.lineById.get(id).bearing;
  // From the north, to the south.
  assert.ok(L(a.from) < 90 || L(a.from) > 300, `from ${L(a.from)}`);
  assert.ok(L(a.to) > 150 && L(a.to) < 260, `to ${L(a.to)}`);
});
