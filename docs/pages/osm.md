# Stations from OpenStreetMap

A station starts as one Overpass query and ends as a **bundle**: plain JSON with the track graph,
the platforms, the signals, the lines, the panel's diagram, the map's geometry and a report on the
data's quality. Games ship bundles for their curated stations (built once, offline) and may build
others live in the browser.

## The query

One query per station, around its node: every rail track, platform and platform edge, the
switches, signals, buffer stops and crossings, the stop areas, the station buildings, and the
`route=railway` relations the tracks belong to (for the lines' names). The answer is cached by the
caller; requests carry a generic User-Agent (no personal address) and back off exponentially when
the server is busy.

<!-- query -->

## The tags it reads

They are the ones [OpenRailwayMap](https://www.openrailwaymap.org/) draws:

| Tag | Used for |
|---|---|
| `railway=rail` | the tracks; `service=siding|yard|crossover|spur` (yards and spurs are pruned where they only lead to dead ends), `usage`, `maxspeed` (km/h or mph), `railway:track_ref` (a track's number: it names the platform track), `railway:preferred_direction`, `name`, `ref`, `layer` and `tunnel` (levels below ground get bands of their own on the panel) |
| `railway=switch` | switches (`railway:switch=default|double_slip|single_slip`); any vertex where three tracks meet is a switch, tagged or not |
| `railway=railway_crossing` | diamond crossings |
| `railway=signal` | real signals, when they have `railway:signal:main` or `railway:signal:combined`, facing `railway:signal:direction` |
| `railway=buffer_stop`, `railway=derail` | track ends (any dead end inside the area is a buffer stop) |
| `railway=platform`, `public_transport=platform` + `train=yes`, `railway=platform_edge` | platforms, their `ref` ("2;3", "16/17", "1-2") |
| `railway=station|halt`, `public_transport=stop_area` | which platforms are the station's (and which another station's) |
| `route=railway` relations | the lines' names at the edges of the area |

## From tags to a graph

1. **Edges.** Each rail way is cut at every vertex: way ends, nodes shared by several ways, tagged
   nodes. Plain vertices where nothing changes are merged away.
2. **Platforms.** For every platform feature near the station, the tracks running alongside it
   (within a few metres along most of its length). A track's own number (`railway:track_ref`)
   names it; otherwise the platform's refs, matched side by side; otherwise the importer numbers
   the platform and says so. The track is cut at the platform's two ends.
3. **The area.** Only what lies within `reach` metres along the tracks from the platforms is kept;
   where a track leaves it, a **portal**. Portals of the same OSM line, near each other and heading
   the same way, are a **line**; on a double line the track for each direction follows the
   running side (left in Italy, right in New York) unless OSM tags it.
4. **Points.** At a vertex of three legs, the toe is the leg facing away from the other two and the
   normal leg is the straighter; four legs make a crossing (or a slip, when tagged); a transition
   between two legs must run more or less straight.
5. **Signals** (below), **sections** (chains of edges between signals, points, platform ends and
   portals: the track circuits), **routes** ([The interlocking](interlocking.html)).
6. **The diagram.** The station is turned so its platforms run left to right, straightened along a
   smooth centre line, levels below ground get a band each, every run of plain track between points
   takes a lane where it really lies (moved apart where two would overlap), and points become short
   diagonals.

## Signals where OSM has none

Real main signals are rare in OSM outside a few countries. The importer keeps those it finds and
infers the rest, never within a few metres of one facing the same way:

- **exit signals** at both ends of every platform track, facing out (a few metres inside the
  platform when it ends right at a switch); none at a buffer stop;
- **home signals** on every track where a line enters the area, a little inside it, facing in;
- **protection signals** before switches reached after more than about 280 m of plain track with
  no signal facing them, 40 m ahead of the switch.

Every inferred signal records why it is there; the bundle counts real and inferred ones.

## Data quality

A bundle's `quality` reports the platforms found and how many were numbered by the importer, the
points (and how many were tagged), the signals (and how many from OSM), the lines, notes on what
was odd, and a rough grade from A (good) to D (thin). OSM's railway data is very good around big
stations in Italy and New York; small halts may lack platforms or refs, and the game says so.

## Building bundles

```sh
node tools/import.mjs --name "Bologna Centrale" --reach 650 --out bologna.json   # needs the network
```

or `buildStation(overpassJson, { id, name, lat, lon, reach, platformRadius, running, lines })` in
code. `lines` names the lines: `{ match: { name, bearing, compass, near }, dest }`; lines given the
same `dest`, near each other and heading the same way, merge.
