# OpenSignalbox

An engine for browser games set in a **signal box**: the player is the station master of a real
station, taken from OpenStreetMap, and sets routes between signals for trains that come in from
the lines on a timetable. It is the engine of
[Dirigente Movimento](https://ingmmo.com/dirigente-movimento/), and it is meant to play any
station: Milano Centrale, Rogoredo, Roma Tiburtina, and New York's Penn Station alike.

![Bologna Centrale's panel in Dirigente Movimento: the surface station and, below, the underground high-speed platforms 16-19](img/bologna-panel.png)

## What it does

- **Stations from OpenStreetMap.** One polite Overpass query per station; the tracks within reach
  of its platforms become a graph of vertices and edges in metres, switches with their toe,
  normal and reverse legs, crossings and slips, platforms on their tracks, and portals where the
  lines leave the station area, named after OSM's railway lines. See [Stations from OpenStreetMap](osm.html).
- **Signals, real and inferred.** Main signals OSM has are kept; the many it lacks are placed as an
  interlocking designer would: exit signals at platform ends, home signals where the lines come in,
  protection signals before switches reached over long plain track.
- **An interlocking.** Routes from signal to signal, with their sections, points and overlaps;
  conflicting routes refused; locking, sequential release behind the train, approach locking;
  failed or occupied points. Simplified, and sound: two trains are never given the same track.
  See [The interlocking](interlocking.html).
- **Trains.** Simple kinematics (acceleration, braking curves to every stop and limit ahead, the
  lowest limit under the whole train, the diverging limit through turnouts), dwell times that grow
  with the crowd, train length against platform length, turning back at a terminus.
- **Timetables.** From GTFS where operators publish it openly, or generated from a station's
  service plan (or an automatic plan for any station), with delays drawn per category; delays
  propagate through blocked lines, held trains, turnbacks and connections.
- **A game folder in the GlassBox conventions**: `game.toml`, `params.toml` with `$param`,
  GlassBox rules (`.gbx`) on the platforms, event scripts (`.sbx`) with `on` / `every` / `at` /
  `if` / `chance` / `do` for disturbances, career days and scoring. See [Configuring a game](configuring.html).
- **A dispatcher bot** for the simulator, the tests and the player's autopilot; **the simulator**
  plays a game's days and reports delays, punctuality, connections, stuck trains. See [The simulator](simulator.html).
- **Pure and seeded.** The state is JSON, every random draw comes from a generator kept in it, the
  player's commands are a list with the second they were given, and a save replays to the same
  FNV fingerprint, as in the author's other engines.
- **Drawn.** A canvas renderer for the panel (lit like an Italian ACEI: white free, yellow locked,
  green clear, red occupied; route buttons at the signals) and for the map of the real geometry,
  with hit testing for taps and clicks.

## Use

```js
import { loadGame, createEngine, buildStation } from './vendor/opensignalbox/src/index.js';
const game = await loadGame((name) => fetch(`game/${name}`).then((r) => r.text()));
const engine = createEngine(game);
const net = engine.station(bundle);                  // a station bundle, from buildStation(overpassJson, spec)
const st = engine.newShift(net, { seed: 'turno-1', day: game.days[0], plan: game.stations[0].plan });
engine.command(net, st, { t: 'route', ids: ['S9>S7'] });   // and cancel, hold, order, crank, auto
engine.run(net, st, 60);                             // a minute of the shift
engine.view(net, st);                                // trains, the board, the score
const again = engine.load(net, engine.save(st), { day: game.days[0], plan: game.stations[0].plan });
engine.fingerprint(again) === engine.fingerprint(st);
```

A game copies the engine in: Dirigente Movimento keeps it in `vendor/opensignalbox/`, with
`tools/vendor-opensignalbox.sh`, which notes the version and commit.

## The example

`examples/junction/` is Bologna San Ruffillo (the junction of the high-speed line to Florence with
the Direttissima) with a two-hour morning: regional trains both ways, intercity and freight
passing, a switch that fails now and then. [Download it](examples/junction/game.toml), or run
`node tools/simulate.mjs examples/junction`.

<!-- file:sim-junction -->
