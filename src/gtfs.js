// GTFS in: a station's trains for one service day, from a feed's stops, routes, trips,
// stop_times, calendar and calendar_dates (https://gtfs.org/schedule/reference/). Trains are
// matched to the station's lines by where they come from and where they go: the bearing from the
// station to the previous stop (and to the next one) against the bearing of each line.
//
//   const feed = parseGtfs({ 'stops.txt': text, ... })
//   gtfsTrains(feed, { stops: ['237'] | name: 'Penn Station', date: '20261209', net, centre: [lat, lon] })
import { bearing, angleDiff, haversine } from './geo.js';

/** CSV with quotes (RFC 4180), the header as keys. */
export function parseCsv(text) {
  const rows = [];
  let row = []; let f = ''; let q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(f); f = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

/** A feed from its files' texts (only the files given). */
export function parseGtfs(files) {
  const get = (n) => (files[n] ? parseCsv(files[n]) : []);
  return { agency: get('agency.txt'), stops: get('stops.txt'), routes: get('routes.txt'), trips: get('trips.txt'), stopTimes: get('stop_times.txt'), calendar: get('calendar.txt'), calendarDates: get('calendar_dates.txt') };
}

const tsec = (t) => { const [h, m, s] = String(t).split(':').map(Number); return h * 3600 + m * 60 + (s || 0); };
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** The service ids running on a date (YYYYMMDD). */
export function servicesOn(feed, date) {
  const y = Number(date.slice(0, 4)); const m = Number(date.slice(4, 6)); const d = Number(date.slice(6, 8));
  const dow = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const on = new Set();
  for (const c of feed.calendar) if (c[dow] === '1' && c.start_date <= date && c.end_date >= date) on.add(c.service_id);
  for (const c of feed.calendarDates) if (c.date === date) { if (c.exception_type === '1') on.add(c.service_id); else on.delete(c.service_id); }
  return on;
}

/**
 * The trains calling at the station on `date`. opts: { stops (ids) | name (regex text), date,
 * net (for the lines), centre [lat, lon], category (route -> category id), operatorNames,
 * kinds, platforms, via, headsign }:
 *   kinds: [{ match (regex), cat, brand, skip, platforms }] tried in order against
 *     "agency name|route short name|route long name|route type|stop id here|trip short name":
 *     the first that matches gives the train's category and brand (skip: not a train for the
 *     station, a coach or a line left out), the platforms it may use when the feed has none, and
 *     the lines it may come and go by (`lines`: ids or dests; an S-Bahn keeps to its own tracks);
 *   platforms: true reads the station's platform from stops.txt (platform_code), when it is one
 *     of the network's platforms;
 *   via: [{ stop (regex on the previous or next stop's name), end (regex on the trip's first or
 *     last stop), line (an id, or a line's dest or name) }]: the line a train comes in or leaves
 *     by, when its neighbour stop (and where it starts or ends) says it better than its bearing
 *     (several lines leaving a terminus side by side); every key given must match;
 *   headsign: false never takes trip_headsign for the destination (some feeds put a mission code
 *     or the train's number there);
 *   number: 'route' names a train by its route and its time here ("RE3 0812") when the feed
 *     gives no train numbers.
 * Lines are chosen by bearing, among the lines that reach the train's platform when it has one.
 */
export function gtfsTrains(feed, opts) {
  const stopIds = new Set(opts.stops || feed.stops.filter((s) => new RegExp(opts.name, 'i').test(s.stop_name)).map((s) => s.stop_id));
  // A station's platforms are often children of it.
  for (const s of feed.stops) if (stopIds.has(s.parent_station)) stopIds.add(s.stop_id);
  const stops = new Map(feed.stops.map((s) => [s.stop_id, s]));
  const routes = new Map(feed.routes.map((r) => [r.route_id, r]));
  const on = servicesOn(feed, opts.date);
  const trips = new Map(feed.trips.filter((t) => on.has(t.service_id)).map((t) => [t.trip_id, t]));
  const byTrip = new Map();
  for (const st of feed.stopTimes) {
    if (!trips.has(st.trip_id)) continue;
    const l = byTrip.get(st.trip_id) || []; l.push(st); byTrip.set(st.trip_id, l);
  }
  const [clat, clon] = opts.centre;
  const lines = opts.net.lines;
  const R = opts.net.reach;
  const agencies = new Map(feed.agency.map((a) => [a.agency_id, a]));
  const kinds = (opts.kinds || []).map((k) => ({ ...k, re: new RegExp(k.match, 'i') }));
  const via = (opts.via || []).map((v) => ({ ...v, re: v.stop ? new RegExp(v.stop, 'i') : null, endRe: v.end ? new RegExp(v.end, 'i') : null }));
  const refs = new Set((opts.net.platforms || []).map((p) => String(p.ref)));
  // plat: the train's platform, when it has one; dir: 'in' (its line reaches the platform) or 'out'.
  const named = (x) => lines.find((L) => L.id === x || L.dest === x || L.name === x);
  // A stop's place: with platforms read from the feed, its name without the platform ("Nauen Gl. 6").
  const placeName = (stop) => { const n = stop?.stop_name || ''; return opts.platforms ? n.replace(/\s+Gl\.\s*\S+$/, '') : n; };
  // allow: the lines a kind of train may use (kinds[].lines), and the one it must be able to reach.
  const lineFor = (stop, plat, dir, allow = null, end = null) => {
    if (!stop) return null;
    for (const v of via) {
      if (v.re && !v.re.test(stop.stop_name || '')) continue;
      if (v.endRe && !v.endRe.test(end?.stop_name || '')) continue;
      return (named(v.line) || { id: v.line }).id;
    }
    const lat = Number(stop.stop_lat); const lon = Number(stop.stop_lon);
    if (haversine(clat, clon, lat, lon) < 300) return null;
    const b = bearing([0, 0], [(lon - clon) * Math.cos(clat * Math.PI / 180), lat - clat]);
    const fits = (L) => (!allow || allow(L)) && (!plat || !R || (dir === 'in' ? R.toPlatforms.get(L.id)?.has(plat) : R.fromPlatform.get(plat)?.has(L.id)));
    const cand = opts.kinds || opts.platforms ? (lines.some(fits) ? lines.filter(fits) : allow && lines.some(allow) ? lines.filter(allow) : lines) : lines;
    let best = null; let bd = 999;
    for (const L of cand) { const d = angleDiff(L.bearing, b); if (d < bd) { bd = d; best = L; } }
    return best?.id ?? null;
  };
  const out = [];
  for (const [tid, sts] of byTrip) {
    sts.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
    const k = sts.findIndex((s) => stopIds.has(s.stop_id));
    if (k < 0) continue;
    const trip = trips.get(tid); const route = routes.get(trip.route_id) || {};
    const here = sts[k];
    let kind = null;
    if (kinds.length) {
      const key = [agencies.get(route.agency_id)?.agency_name || '', route.route_short_name || '', route.route_long_name || '', route.route_type || '', here.stop_id, trip.trip_short_name || ''].join('|');
      kind = kinds.find((x) => x.re.test(key)) || null;
      if (!kind || kind.skip) continue;
    }
    const prev = k > 0 ? stops.get(sts[k - 1].stop_id) : null;
    const next = k < sts.length - 1 ? stops.get(sts[k + 1].stop_id) : null;
    const first = stops.get(sts[0].stop_id); const last = stops.get(sts[sts.length - 1].stop_id);
    const arr = k > 0 ? tsec(here.arrival_time || here.departure_time) : null;
    const dep = k < sts.length - 1 ? tsec(here.departure_time || here.arrival_time) : null;
    let plat = here.platform_code ? [here.platform_code] : [];
    if (opts.platforms) { const pc = stops.get(here.stop_id)?.platform_code; plat = pc && refs.has(String(pc)) ? [String(pc)] : []; }
    if (!plat.length && kind?.platforms) plat = kind.platforms.map(String);
    const headsign = opts.headsign === false || /^\d+$/.test(trip.trip_headsign || '') ? '' : trip.trip_headsign;
    let num = trip.trip_short_name || (/^\d+$/.test(trip.trip_headsign || '') ? trip.trip_headsign : '') || tid;
    // A feed without train numbers (opts.number = 'route'): the route's name and the time here.
    if (opts.number === 'route' && !trip.trip_short_name) { const at = dep ?? arr; num = `${(route.route_short_name || '').replace(/\s+/g, '')} ${String(Math.floor(at / 3600) % 24).padStart(2, '0')}${String(Math.floor(at / 60) % 60).padStart(2, '0')}`.trim(); }
    // A kind may keep its trains to some lines (an S-Bahn's own tracks); and a train that comes in
    // by one line leaves by one a platform joins to it.
    const kl = kind?.lines ? new Set(kind.lines.map((x) => named(x)?.id).filter(Boolean)) : null;
    const allow = kl ? (L) => kl.has(L.id) : null;
    // A platform none of its lines reaches is not the train's (a feed's slip): it has none then.
    if (kl && R && plat.length && ![...kl].some((l) => R.toPlatforms.get(l)?.has(plat[0]) || R.fromPlatform.get(plat[0])?.has(l))) plat = (kind.platforms || []).map(String);
    const from = k > 0 ? lineFor(prev, plat[0], 'in', allow, stops.get(sts[0].stop_id)) : null;
    const joins = (a, b2) => !R || [...(R.toPlatforms.get(a) || [])].some((p) => R.fromPlatform.get(p)?.has(b2));
    const to = k < sts.length - 1 ? lineFor(next, plat[0], 'out', from && (kinds.length || opts.platforms) ? (L) => (!allow || allow(L)) && joins(from, L.id) : allow, stops.get(sts[sts.length - 1].stop_id)) : null;
    out.push({
      id: `g${tid}`, num, cat: kind?.cat || (opts.category ? opts.category(route, trip) : 'REG'), src: 'gtfs',
      from, to,
      arr, dep, dwell: arr !== null && dep !== null ? Math.max(30, dep - arr) : undefined, plat,
      origin: placeName(first), dest: headsign || placeName(last), route: route.route_short_name || route.route_long_name || '',
      agency: route.agency_id || '', stop: true, conn: [], next: null, block: trip.block_id || null, turnMin: 8,
    });
    if (kind?.brand) out[out.length - 1].brand = kind.brand;
  }
  const platsIn = (lid) => {
    const L = lines.find((x) => x.id === lid);
    const sets = (L?.portals || []).map((pid) => ({ v: opts.net.V?.get(pid), pr: R?.portal?.get(pid) })).filter((o) => o.pr && (!o.v || o.v.portalDir !== 'out')).map((o) => [...o.pr.plats].map(String));
    if (!sets.length) return [...(R?.toPlatforms.get(lid) || [])];
    return sets.reduce((a, b) => a.filter((p) => b.includes(p)));
  };
  // A trip that ends here and one that starts here with the same block are one train turning back.
  const ends = out.filter((t) => t.to === null && t.arr !== null).sort((a, b) => a.arr - b.arr);
  const starts = out.filter((t) => t.from === null && t.dep !== null).sort((a, b) => a.dep - b.dep);
  const taken = new Set();
  for (const e of ends) {
    // (With kinds or platforms, only a departure the arrival's line can reach by a platform.)
    // (Platforms every inbound track of its line reaches: a train may come in on any of them.)
    const can = (x) => !(kinds.length || opts.platforms) || !R || !e.from || !x.to || platsIn(e.from).some((p) => R.fromPlatform.get(p)?.has(x.to));
    const s = starts.find((x) => !taken.has(x.id) && x.dep >= e.arr + 6 * 60 && x.dep <= e.arr + 90 * 60 && (e.block ? x.block === e.block : x.route === e.route) && can(x));
    if (s) { e.next = s.id; s.prev = e.id; taken.add(s.id); }
  }
  // Trains whose line could not be told (both ends at the station): left out.
  return out.filter((t) => !(t.from === null && t.to === null)).sort((a, b) => (a.arr ?? a.dep) - (b.arr ?? b.dep));
}
