# Configuring a game

A game is a folder, in the conventions of the author's other engines
([Lilienstern](https://github.com/sirmmo/lilienstern), OpenColumns, OpenCurator,
[OpenRogue](https://ingmmo.com/openrogue/)): every error names its file.

| File | What it holds |
|---|---|
| `game.toml` | the game: `[sim]`, `[score]`, `[speeds]`, `[[category]]`, `[[station]]` (bundle, plan, GTFS feeds), `[[day]]`, `[[level]]`, `[[map]]`; `include` adds files of the same kind |
| `params.toml` | its numbers, used as `$name` in the TOML and the scripts; the simulator's `--set name=value` overrides them |
| `*.gbx` | GlassBox rules: `unitRule platform` and `unitRule concourse` run on the platforms (places side by side) and the concourse |
| `*.sbx` | event scripts |
| `plans/*.toml` | a station's service plan: `[[service]]` and `[[connection]]` |
| `i18n/<lang>.toml` | every text |

## The simulation and the score

<!-- sim -->

<!-- score -->

<!-- speeds -->

## Train categories

`[[category]]` tables override or add to these:

<!-- categories -->

`weight` multiplies a category's minutes of delay in the score; `on_time` and `mean` shape the
delays it brings from the line (on time that often, otherwise exponential with that mean).

## Stations and timetables

```toml
[[station]]
id = "bologna-centrale"
bundle = "../stations/bologna-centrale.json"
plan = "plans/bologna-centrale.toml"

[[station]]
id = "ny-penn"
bundle = "../stations/ny-penn.json"
date = "20261209"
[[station.feed]]
dir = "../data/gtfs/lirr-penn/"
stops = ["237"]
line = "L4"          # every train of this feed comes and goes by this line
cat = "COM"
operator = "LIRR"
```

A service plan:

```toml
# wrong_track = false  # (optional, before the services) trains waiting long on a double line never
                       # come in on its other track, against the traffic: for a station whose two
                       # main tracks are not joined, where they could only meet another train head on
[[service]]
id = "av-sud"
cat = "AV"
brand = "Saetta Rossa"
from = "L9"            # a line id from the bundle (or none: it starts here)
to = "L10"             # (or none: it ends here; `turn` names the service it turns into)
every = 20             # minutes
offset = 2             # minutes past the hour
dwell = 3
platforms = ["18", "19"]
origin = "Milano Centrale"
dest = "Roma Termini"
numbers = [9501, 9599, 2]
reverse = true         # also the other way (offset_back, platforms_back)

[[connection]]
from = "av-sud"
to = "reg-porretta-out"
transfer = 6
within = 20
```

Without a plan, `autoPlan` pairs the lines that face each other and that platforms connect, and
turns trains back at a terminus.

## Days and the career

```toml
[[day]]
id = "bologna-ferragosto"
station = "bologna-centrale"
start = "10:00"
hours = 1
flags = { peak = 1 }       # read by the scripts as day.peak
delay_factor = 1.6
stars = [-342, -224, -131]
feeds = ["LIRR"]           # (GTFS stations) only these operators' trains

[[level]]
id = "bologna"
station = "bologna-centrale"
days = ["bologna-mattina", "bologna-ferragosto", "bologna-segnale"]
unlock = 3                 # stars at the level before
```

## Event scripts

```
event broken-switch
    at +20                 # minutes into the shift (or a time: at 08:30; or every 30 jitter 10; or on <hook>)
    if day.points_at is 1
    chance 0.5
    do fail points random for 30
    do message points-failed
end
```

<!-- hooks -->

Quantities: `time`, `elapsed`, `train.cat`, `train.delay`, `train.platform`, `train.num`,
`train.from`, `train.to`, `trains.running`, `trains.waiting`, `trains.queued`, `score`,
`failed.points`, `failed.signals`, `crowd`, `station`, `var.<name>`, `day.<flag>`, `ctx.<name>`,
`stats.<name>`.
