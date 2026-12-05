# The station view and the panel

A station can be shown two ways, both drawn on a canvas in the engine's own style (no
third-party tiles): the **panel**, the track diagram of a signal box (`src/render.js`), where
routes are set; and the **station view**, a living bird's-eye picture of the real station
(`src/station.js`), where the same routes, signals and trains are seen as they are. A game may show
either, or both side by side; both take the same taps (a signal, then a destination; a train).

## The station view

`createStationView(canvas, net, opts)` draws a network whose bundle has a `scene`
([Stations from OpenStreetMap](osm.html#the-tags-it-reads)):

- **The ground:** the roads and the square in front, faintly; the buildings around with a soft
  shadow by their height; the station buildings warmer, named; the railway's land under the tracks.
- **The tracks:** ballast, sleepers and rails at close range, a single line far out; tunnels
  dashed; buffer stops; at points, the leg they lie on, and a ring when they move or fail.
- **The platforms:** their areas (or a strip along the ones OSM maps as a line), the yellow line,
  the stop boards at both ends, their numbers on signs.
- **The roofs:** canopies, train sheds and shelters above the trains, glassy, ribbed across the
  axis.
- **Below ground:** each level below the main one (an underground high-speed station, a terminal's
  lower level) in a dark cutaway band beside the station, its real place dashed on the surface; a
  station entirely underground is drawn in its cut through the city.
- **The trains:** their real types and lengths (below), in their liveries (`opts.liveries(train,
  row)`), moving along the real geometry and gliding between the simulation's seconds (the view
  draws each train as far back as it ran in the last second less the share of the next one gone,
  `ui.frac`); doors lit and open at the platforms; head and tail lights, and a beam at night.
- **Signals** at their real places, on the running side, with their aspect (red; green; yellow
  when the next signal is red); the origin and the destinations ringed as on the panel.
- **Routes** set glowing along their tracks (yellow while set, green when clear).
- **People** (below); **day and night** (`ui.light`, 0 to 1: the picture darkens, the platform
  lamps, the street lamps and the windows come on); **fog** (`ui.fog`, 0 to 1).
- **Interaction:** `fit()`, `zoomAt()`, `pan()`, `centreOn()`, and `hit(x, y)` returning a signal,
  a line's end, a buffer stop, points or a train.

It turns the station so its axis runs across the screen (down it, on a tall phone screen).

### Fast on a phone

The still picture (ground, buildings, tracks, platforms), the roofs and the lamps are drawn once into
offscreen canvases a third larger than the screen and reused while the player pans; zooming scales
them until the gesture settles, then they are drawn again at the new scale. Trains are drawn car by
car only on screen, people in a few batched paths by colour, signals and labels in screen space. The
level of detail follows the zoom: sleepers and rails above about 3 pixels a metre, windows and heads
above 5, people above 0.6. On Milano Centrale a frame takes about 5 ms on a desktop and 6 ms on a
phone-class CPU (Chromium, 4× throttled); redrawing the still layers about 50 ms, once per zoom.

### Train types

`src/consist.js` makes a train of the cars of a real type for its category, brand and route; the
number of middle cars is the one nearest the simulation's length, and the cars are stretched or
shrunk by the few per cent left, so the drawn train is exactly as long as the one the
interlocking knows:

<!-- types -->

### People

`src/crowd.js` puts passengers on the platforms from the timetable: they gather in the eighteen
minutes before a departure at the platform their train is expected at (where it stands, where the
route set ahead of it leads, or the planned one), more on a busy platform (the game's GlassBox crowd)
and more as a train runs late; those waiting walk to the nearest door once it is in, and later
ones straight from the stairs to a door; an arriving train's passengers pour off its doors to the
stairs (all of them at a terminus); when a train is given another platform, its passengers walk back
to the stairs, across (through the subway, or the concourse of a terminus) and up to the new one;
the guard with the signalling disc stands by a train ready to leave. Passengers per train:

<!-- pax -->

Everything is a function of the shift's state, the clock and a small memory of what the view has
seen (a train's expected platform, an arrived train's doors); places, paces and moments come from a
hash of the train and the passenger's number. The crowd never changes the state and never draws on
its random numbers: a shift watched by the crowd ends with the same fingerprint as one that is not
(`tests/view.test.mjs`).

## The panel's layout

`src/schematic.js` turns the real geometry into an ACEI-style diagram:

1. The station is turned so its platforms run left to right and straightened along a smooth
   centre line.
2. Levels below ground (platforms on another `layer`, and the tracks of that layer joined to them)
   are laid out on their own, below the main one.
3. **Runs** of plain track between points are cut where they fold back along the axis (round a
   loop, or two copies of one track joined at their ends). Short runs between two points, and
   steep ones, are **links** (crossovers): one diagonal from point to point.
4. **Tracks:** runs joined through points the straight way (a switch's toe and its flatter leg, a
   crossing's flattest pair). A track is one horizontal line on the panel.
5. **Order:** every two tracks that run side by side along the axis are ordered by how far apart
   they really lie where they overlap; the platform between two tracks (from its area in OSM) keeps
   a free lane between them. Cycles (tracks that cross) are broken at the weakest evidence.
6. **Lanes:** each track gets the lowest lane above everything below it; then every track moves,
   within what the order allows, towards the tracks it is joined to, so the diagonals stay short;
   empty bands are closed up; a track left on another's lane moves half a lane. Two tracks are
   never drawn over each other.
7. **Scale:** metres along the axis to panel units, longer for a tall station (a panel is wider
   than it is tall), and points as short diagonals between the lanes.

Platforms are drawn beside their track on the side they really lie (`schematic.pside`).
