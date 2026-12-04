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
 * net (for the lines), centre [lat, lon], category (route -> category id), operatorNames }.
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
  const lineFor = (stop) => {
    if (!stop) return null;
    const lat = Number(stop.stop_lat); const lon = Number(stop.stop_lon);
    if (haversine(clat, clon, lat, lon) < 300) return null;
    const b = bearing([0, 0], [(lon - clon) * Math.cos(clat * Math.PI / 180), lat - clat]);
    let best = null; let bd = 999;
    for (const L of lines) { const d = angleDiff(L.bearing, b); if (d < bd) { bd = d; best = L; } }
    return best?.id ?? null;
  };
  const out = [];
  for (const [tid, sts] of byTrip) {
    sts.sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
    const k = sts.findIndex((s) => stopIds.has(s.stop_id));
    if (k < 0) continue;
    const trip = trips.get(tid); const route = routes.get(trip.route_id) || {};
    const here = sts[k];
    const prev = k > 0 ? stops.get(sts[k - 1].stop_id) : null;
    const next = k < sts.length - 1 ? stops.get(sts[k + 1].stop_id) : null;
    const first = stops.get(sts[0].stop_id); const last = stops.get(sts[sts.length - 1].stop_id);
    const arr = k > 0 ? tsec(here.arrival_time || here.departure_time) : null;
    const dep = k < sts.length - 1 ? tsec(here.departure_time || here.arrival_time) : null;
    out.push({
      id: `g${tid}`, num: trip.trip_short_name || tid, cat: opts.category ? opts.category(route, trip) : 'REG', src: 'gtfs',
      from: k > 0 ? lineFor(prev) : null, to: k < sts.length - 1 ? lineFor(next) : null,
      arr, dep, dwell: arr !== null && dep !== null ? Math.max(30, dep - arr) : undefined, plat: here.platform_code ? [here.platform_code] : [],
      origin: first?.stop_name || '', dest: trip.trip_headsign || last?.stop_name || '', route: route.route_short_name || route.route_long_name || '',
      agency: route.agency_id || '', stop: true, conn: [], next: null, block: trip.block_id || null, turnMin: 8,
    });
  }
  // A trip that ends here and one that starts here with the same block are one train turning back.
  const ends = out.filter((t) => t.to === null && t.arr !== null).sort((a, b) => a.arr - b.arr);
  const starts = out.filter((t) => t.from === null && t.dep !== null).sort((a, b) => a.dep - b.dep);
  const taken = new Set();
  for (const e of ends) {
    const s = starts.find((x) => !taken.has(x.id) && x.dep >= e.arr + 6 * 60 && x.dep <= e.arr + 90 * 60 && (e.block ? x.block === e.block : x.route === e.route));
    if (s) { e.next = s.id; s.prev = e.id; taken.add(s.id); }
  }
  // Trains whose line could not be told (both ends at the station): left out.
  return out.filter((t) => !(t.from === null && t.to === null)).sort((a, b) => (a.arr ?? a.dep) - (b.arr ?? b.dep));
}
