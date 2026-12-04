# OpenSignalbox

An engine for browser games set in a signal box, on real stations: the station's tracks from
OpenStreetMap, signals where OSM has them and inferred where it does not, an interlocking that
keeps trains apart, trains on a timetable (GTFS where it is open, generated otherwise), delays,
disturbances, scoring, a dispatcher bot, and every shift reproducible from its seed and its
commands. Everything in it is configured, and everything is measured.

Documentation: https://ingmmo.com/opensignalbox/ · The first game: [Dirigente Movimento](https://ingmmo.com/dirigente-movimento/)
([sirmmo/dirigente-movimento](https://github.com/sirmmo/dirigente-movimento)), the station master
of Pianoro, Bologna Centrale, Milano Centrale, Roma Tiburtina and New York's Penn Station.

## What it is

- **Stations from OpenStreetMap.** One polite Overpass query per station (a generic User-Agent,
  cached, backing off when busy); the tags OpenRailwayMap draws (`railway=rail` with `service`,
  `usage`, `maxspeed`, `railway:track_ref`; `railway=switch`; `railway=signal` and
  `railway:signal:*`; `railway=platform` and `platform_edge` with `ref`; `railway=buffer_stop`;
  `railway=station`, `public_transport=stop_area`; `route=railway` for line names) become a graph:
  vertices and edges in metres, switches with their legs, crossings and slips, platforms on their
  tracks, the station area cut out along the tracks, portals where the lines leave it.
- **Signals inferred** where OSM lacks them: exits at platform ends, homes where lines come in,
  protection before switches after long plain track.
- **An interlocking:** routes between signals; sections, points and overlaps; conflicting routes
  refused; locking, sequential release, approach locking; failed and occupied points; written
  orders. Simplified, and sound.
- **Trains:** braking curves, limits under the whole train, the diverging limit, dwell that grows
  with the crowd on the platform (GlassBox), train length against platform length, turnbacks.
- **Timetables:** GTFS, a station's service plan, or an automatic plan for any station; delays
  drawn per category, spreading through blocked lines, held trains, turnbacks, connections.
- **Configured:** a game folder in the GlassBox conventions (`game.toml`, `params.toml` with
  `$param`, `.gbx` rules, `.sbx` event scripts with `on` / `every` / `at` / `if` / `chance` / `do`,
  translations). Every error names its file.
- **Measured:** a dispatcher bot (the simulator, the tests, the player's autopilot) and a
  simulator that reports delays, punctuality, connections and stuck trains per day.
- **Pure and seeded:** the state is JSON, the generator lives in it, a save (seed, day, commands
  with their seconds) replays to the same FNV fingerprint.
- **Drawn:** a canvas renderer for the panel (lit like an Italian ACEI) and the map of the real
  geometry, with hit testing.

## Layout

| | |
|---|---|
| `src/` | `osm.js` (queries, Overpass, parsing), `graph.js` (the graph, platforms, the area, lines), `signals.js` (inference), `schematic.js` (the panel's diagram), `bundle.js` (a station as JSON), `network.js` (a bundle at run time: approaches, sections, reach), `interlocking.js`, `trains.js`, `sim.js` (the shift), `bot.js`, `timetable.js`, `gtfs.js`, `script.js` (`.sbx`), `game.js` (loading a game folder), `render.js`, `index.js` (`createEngine`, `view`), `geo.js`; copied from OpenRogue: `glassbox.js`, `toml.js`, `params.js`, `rng.js`, `fingerprint.js`, `i18n.js` |
| `tools/` | `simulate.mjs`, `check.mjs`, `import.mjs`, `glassbox-conformance/` |
| `examples/junction/` | Bologna San Ruffillo, a two-hour morning |
| `tests/` | node:test suites; `fixtures/` holds saved OSM extracts (© OpenStreetMap contributors, ODbL) |
| `docs/` | the documentation site (`node build.mjs`), published by `.github/workflows/pages.yml` |

## Develop

Node 22, no build step, no dependencies outside the docs.

```sh
npm test                                                   # importer, signals, interlocking, shifts, timetables, GlassBox
node tools/check.mjs examples/junction                     # load a game folder
node tools/simulate.mjs examples/junction --runs 5         # the bot plays its days
node tools/simulate.mjs --station some-bundle.json         # any station, an automatic plan
node tools/import.mjs --name "Milano Rogoredo" --out rogoredo.json   # a bundle from OSM (network)
cd docs && npm ci && node build.mjs                        # the site, into _site/
```

## Data and licence

Code: GPL-3.0-or-later (`LICENSE`), like GlassBox, Lilienstern, OpenRogue and OpenCurator. Station
data: © OpenStreetMap contributors, ODbL 1.0; bundles built from it are derived databases under the
ODbL. See the documentation's [data and licences](https://ingmmo.com/opensignalbox/data.html).
