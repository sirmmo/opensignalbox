// OpenStreetMap in, by way of the Overpass API: the queries OpenSignalbox makes (one to find a
// station, one for its tracks), how it makes them politely, and the parse of the answer into
// plain maps of nodes, ways and relations.
//
// The tags read are the ones OpenRailwayMap draws (https://wiki.openstreetmap.org/wiki/OpenRailwayMap/Tagging):
//   railway=rail (+ service=siding|yard|crossover|spur, usage=main|branch|industrial, maxspeed,
//     railway:track_ref, railway:preferred_direction, name, ref, layer, tunnel)
//   railway=switch (+ railway:switch=default|double_slip|single_slip|..., railway:switch:configuration)
//   railway=railway_crossing (two tracks crossing, a diamond)
//   railway=signal (+ railway:signal:main / combined / main_repeated / distant / shunting / minor,
//     railway:signal:direction=forward|backward|both, railway:signal:main:function=entry|exit|block|intermediate)
//   railway=buffer_stop, railway=derail
//   railway=platform and public_transport=platform (+ ref "1;2", train=yes), railway=platform_edge (+ ref)
//   railway=station|halt, public_transport=stop_area (relations), route=railway|train (relations, for line names)
//
// And, for the station view (src/scene.js), the station's surroundings: what a bird's eye sees
// around the tracks, asked by surroundingsQuery() (or with stationQuery's `around` option):
//   building=* and building:part=* (+ roof:shape, layer, level, location, building:levels, covered,
//     name), building=train_station|roof|canopy, man_made=canopy, amenity=shelter
//   railway=platform areas (+ covered, layer, level), the tracks' tunnel, covered, layer and level
//   highway=* roads and squares (+ area=yes), area:highway=*, place=square
//
// Politeness: one query per station, a generic User-Agent (no personal address), answers cached
// by the caller (the game's builder keeps them on disk; the browser in localStorage), retries
// with an exponential backoff when the server is busy, and never two queries at once.
//
// OSM data is (c) OpenStreetMap contributors, available under the Open Database Licence (ODbL 1.0).

export const ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';
export const ENDPOINTS = ['https://overpass-api.de/api/interpreter'];
export const USER_AGENT = 'OpenSignalbox/0.1 (station importer)';

/** The query for stations by name (a few results, for a search box). */
export function stationSearchQuery(name, limit = 25) {
  const esc = String(name).replace(/[\\"]/g, '').replace(/[.*+?^${}()|[\]]/g, '\\$&').trim();
  return `[out:json][timeout:40];
(
  node["railway"~"^(station|halt)$"]["name"~"${esc}",i];
  node["public_transport"="station"]["train"="yes"]["name"~"${esc}",i];
);
out ${limit};`;
}

/** The query for stations around a point (a click on the map). */
export function stationsAroundQuery(lat, lon, radius = 4000, limit = 40) {
  return `[out:json][timeout:40];
(
  node["railway"~"^(station|halt)$"](around:${Math.round(radius)},${lat},${lon});
  node["public_transport"="station"]["train"="yes"](around:${Math.round(radius)},${lat},${lon});
);
out ${limit};`;
}

/**
 * The query for a station's tracks: everything railway within `radius` metres of (lat, lon), the
 * ways with all their nodes, platforms, stop areas, and the railway lines (route=railway) the
 * tracks belong to, with their members (for the lines' names at the station's edges); with
 * opts.lightRail, the railway=light_rail tracks too. With
 * opts.around (metres), the surroundings too, in the same query (see surroundingsStatements).
 */
export function stationQuery(lat, lon, radius = 1500, opts = {}) {
  const a = `(around:${Math.round(radius)},${lat},${lon})`;
  const around = opts.around ? `\n${surroundingsStatements(lat, lon, opts.around)}` : '';
  // opts.lightRail: railway=light_rail tracks too (Berlin's S-Bahn is mapped so).
  const kinds = opts.lightRail ? 'rail|light_rail|platform|platform_edge' : 'rail|platform|platform_edge';
  return `[out:json][timeout:180];
(
  way["railway"~"^(${kinds})$"]${a};
  way["public_transport"="platform"]["train"="yes"]${a};
  way["building"="train_station"]${a};
  node["railway"~"^(switch|signal|buffer_stop|derail|railway_crossing|station|halt)$"]${a};
  relation["railway"="platform"]${a};
  relation["public_transport"="platform"]["train"="yes"]${a};
  relation["public_transport"="stop_area"]${a};${around}
);
out body;
>;
out skel qt;
way["railway"${opts.lightRail ? '~"^(rail|light_rail)$"' : '="rail"'}]${a}->.t;
rel(bw.t)["route"="railway"];
out body;`;
}

/** The roads drawn faintly around a station (highway=*), from the main roads to the pedestrian ones. */
export const ROAD_KINDS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'pedestrian', 'service'];

/**
 * The statements for a station's surroundings within `radius` metres: buildings and their parts
 * (canopies and roofs among them), shelters, roads and squares. Used alone (surroundingsQuery) or
 * inside stationQuery (opts.around).
 */
export function surroundingsStatements(lat, lon, radius = 650) {
  const a = `(around:${Math.round(radius)},${lat},${lon})`;
  return `  way["building"]${a};
  relation["building"]["type"="multipolygon"]${a};
  way["building:part"]${a};
  way["man_made"="canopy"]${a};
  way["amenity"="shelter"]${a};
  way["highway"~"^(${ROAD_KINDS.join('|')})$"]${a};
  way["area:highway"]${a};
  way["place"="square"]${a};
  relation["place"="square"]${a};`;
}

/** The query for a station's surroundings alone (see surroundingsStatements). */
export function surroundingsQuery(lat, lon, radius = 650) {
  return `[out:json][timeout:180];
(
${surroundingsStatements(lat, lon, radius)}
);
out body;
>;
out skel qt;`;
}

/**
 * Runs a query: `opts.fetch` (the global fetch by default), `opts.endpoint`, `opts.retries`,
 * `opts.wait` (ms, doubled each retry), `opts.sleep`. Returns the parsed JSON. In Node the
 * User-Agent is set; a browser sends its own (it may not be changed there).
 */
export async function overpass(query, opts = {}) {
  const f = opts.fetch || globalThis.fetch;
  const endpoint = opts.endpoint || ENDPOINTS[0];
  const retries = opts.retries ?? 5;
  let wait = opts.wait ?? 4000;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (typeof window === 'undefined') headers['User-Agent'] = USER_AGENT;
  let last = null;
  for (let i = 0; i <= retries; i++) {
    let res;
    try {
      res = await f(endpoint, { method: 'POST', headers, body: `data=${encodeURIComponent(query)}` });
    } catch (e) { last = e; res = null; }
    if (res && res.ok) {
      const text = await res.text();
      try { return JSON.parse(text); } catch { last = new Error(`Overpass answered with something that is not JSON: ${text.slice(0, 200)}`); }
    } else if (res) {
      last = new Error(`Overpass: HTTP ${res.status}`);
      if (res.status === 400) throw new Error(`Overpass refused the query (400): ${(await res.text()).slice(0, 300)}`);
    }
    if (i < retries) { opts.onRetry?.(i + 1, wait, last); await sleep(wait); wait *= 2; }
  }
  throw last || new Error('Overpass: no answer');
}

/** An Overpass answer as maps: { nodes: Map(id -> {lat, lon, tags}), ways: Map(id -> {nodes, tags}), relations: Map, timestamp }. */
export function parseOsm(json) {
  const nodes = new Map(); const ways = new Map(); const relations = new Map();
  for (const e of json.elements || []) {
    if (e.type === 'node') {
      const prev = nodes.get(e.id);
      nodes.set(e.id, { id: e.id, lat: e.lat, lon: e.lon, tags: { ...(prev?.tags || {}), ...(e.tags || {}) } });
    } else if (e.type === 'way') {
      const prev = ways.get(e.id);
      ways.set(e.id, { id: e.id, nodes: e.nodes || prev?.nodes || [], tags: { ...(prev?.tags || {}), ...(e.tags || {}) } });
    } else if (e.type === 'relation') {
      const prev = relations.get(e.id);
      relations.set(e.id, { id: e.id, members: e.members || prev?.members || [], tags: { ...(prev?.tags || {}), ...(e.tags || {}) } });
    }
  }
  return { nodes, ways, relations, timestamp: json.osm3s?.timestamp_osm_base || null };
}

/** Stations from a search answer: [{ id, name, lat, lon, tags }], stations before halts, by name. */
export function stationsFrom(json) {
  const seen = new Set();
  const out = [];
  for (const e of json.elements || []) {
    if (e.type !== 'node' || !e.tags?.name) continue;
    const key = `${e.tags.name}|${Math.round(e.lat * 200)}|${Math.round(e.lon * 200)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: e.id, name: e.tags.name, lat: e.lat, lon: e.lon, kind: e.tags.railway || 'station', tags: e.tags });
  }
  return out.sort((a, b) => (a.kind === 'halt') - (b.kind === 'halt') || a.name.localeCompare(b.name));
}

/** A maxspeed tag in km/h (numbers, "60 mph", "IT:urban"...); null when unknown. */
export function maxspeed(v) {
  if (!v) return null;
  const s = String(v).split(';')[0].trim();
  const m = /^(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh)?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === 'mph' ? Math.round(n * 1.609) : n;
}

/** The refs of a platform ("1;2", "1/2", "1-2" when it is two numbers, "16, 17"). */
export function refs(v) {
  if (v === undefined || v === null || v === '') return [];
  const s = String(v).trim();
  let parts = s.split(/\s*[;,/]\s*|\s+e\s+|\s+and\s+/i);
  if (parts.length === 1) {
    const m = /^(\d+)\s*-\s*(\d+)$/.exec(s);
    if (m && Number(m[2]) - Number(m[1]) === 1) parts = [m[1], m[2]];
  }
  return parts.map((x) => x.trim()).filter(Boolean);
}
