# Stations from OpenStreetMap

A station starts as one Overpass query (two, for the station view's surroundings) and ends as a
**bundle**: plain JSON with the track graph, the platforms, the signals, the lines, the panel's
diagram, the station view's scene and a report on the data's quality. Games ship bundles for their curated stations (built once, offline) and may build
others live in the browser.

## The query

One query per station, around its node: every rail track, platform and platform edge, the
switches, signals, buffer stops and crossings, the stop areas, the station buildings, and the
`route=railway` relations the tracks belong to (for the lines' names). The answer is cached by the
caller; requests carry a generic User-Agent (no personal address) and back off exponentially when
the server is busy.

<!-- query -->

A second query asks for the **surroundings** the [station view](station-view.html) draws, within a
smaller radius (650 to 700 m): buildings and their parts, roofs and canopies, shelters, roads and
squares (`surroundingsQuery`, or `stationQuery(lat, lon, radius, { around })` for both in one).
Games cache the two answers apart, so rebuilding a bundle for its drawing never changes the
network its shifts run on.

<!-- around -->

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

And for the station view (the bundle's `scene`):

| Tag | Used for |
|---|---|
| `building=*`, multipolygon `building` relations | the buildings around the station, with `building:levels` (their shadows); `location=underground` or a negative `layer` leaves a cellar out |
| `building=train_station` (and closed `railway=station` ways) | the station buildings, warmer, with their `name` |
| `building:part=*` | parts of buildings, with `roof:shape`; a part raised over the tracks (`min_level`, `building:min_level`) is a roof |
| `building=roof`, `building=canopy`, `man_made=canopy`, `amenity=shelter` | canopies, train sheds and shelters, drawn above the trains, glassy, with their ribs across the station's axis |
| `railway=platform` and `public_transport=platform` areas and lines | the platforms' surfaces, with the refs the graph matched to them, `covered`, `layer` |
| `layer`, `level`, `tunnel`, `covered` on tracks and platforms | levels below ground as cutaway bands; tunnels dashed; covered tracks |
| `highway=*` (main roads to `service`; not `parking_aisle`, not in tunnels), `area:highway=*`, `place=square`, `highway=pedestrian` + `area=yes` | the roads and the square in front, faintly |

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
6. **The diagram** ([The station view and the panel](station-view.html#the-panel-s-layout)):
   tracks in horizontal lanes in the order they really lie, crossovers as short diagonals.
7. **The scene** ([The station view](station-view.html)): platforms, buildings, roofs, roads and
   squares, clipped to the station and simplified, and the levels below ground as bands.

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
node tools/import.mjs --name "Bologna Centrale" --reach 650 --around 700 --out bologna.json   # needs the network
```

or `buildStation(overpassJson, { id, name, lat, lon, reach, platformRadius, running, lines }, { around })`
in code (`around`: the answer to `surroundingsQuery`). `lines` names the lines: `{ match: { name, bearing, compass, near, track, light }, dest }`; lines given the
same `dest`, near each other and heading the same way, merge.

## Big stations elsewhere

A great terminus or a station on two levels needs a few more words in its spec. None of them
changes a station that does not use it.

| Spec | What it does |
|---|---|
| `lightRail: true` | `railway=light_rail` tracks and their platforms are the station's too (Berlin's and Hamburg's S-Bahn are mapped so); the query asks for them (`stationQuery(lat, lon, r, { lightRail: true })`), and they are always lines of their own (`match: { light: true }`) |
| `drop: [{ tag: value }, ...]` | tracks and platforms left out by their tags, every key matching (`"~regex"`, or a list of values): another railway's tunnel under a terminus (the RER, the Elizabeth line), a level that is not the mainline station's |
| `dropNear: [[lat, lon, metres], ...]` | the tracks that come that near a point left out: a neighbouring terminus joined to this one's throat (Gare de l'Est beside Gare du Nord) |
| `platformRefs: "regex"` | the station's platform numbers; a track whose own ref names something else (a crossover's "J0004" alongside a platform) is not a platform, and the bundle says so |
| `groundLayers: [-1]` | layers read as the ground's: a terminus's tracks mapped a level down under a deck (Austerlitz, Montparnasse), not a station below ground |
| `aliases: ["Gare Saint-Lazare"]` | other names the station goes by in OSM's stop areas |
| `sameLayer: true` | a platform with a `layer` takes the tracks on its level only, not those under or over it (St Pancras's high-level platforms over the Thameslink box) |
| `trackRefs: false` | the tracks' own refs name lines, not platforms (Britain's "Up Fast", "Down Moorgate"): the platforms' refs number them |
| `lines: [{ match: { track: "regex" }, dest }]` | the portals whose tracks' own refs match gathered into a line of their own, whatever OSM's line names say: the six tracks of a throat as the station counts them |
| `trackDir: { out: "regex", in: "regex" }` | which way a portal's track runs, from its ref (France's `D…`/`R…`, voie `1`/`2`), over the running side and over a `railway:preferred_direction` drawn the wrong way |

Platform tracks cut by signals a few metres apart (too short to be seen along the platform) are
joined back into one track, so a platform is as long as it is.
