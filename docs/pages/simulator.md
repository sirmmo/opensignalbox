# The simulator

The dispatcher bot plays a game's days and the numbers come out:

```sh
node tools/simulate.mjs <game folder> [--days a,b] [--runs 5] [--set name=value] [--json]
node tools/simulate.mjs --station <bundle.json> [--hours 1] [--start 08:00]   # an automatic plan
```

For each day: trains handled (of those planned), the mean score, the minutes of delay the station
added (trains held at red signals or kept at platforms past their time), the share of trains that
lost no time here, connections kept and missed, trains still stuck at the end, and the
milliseconds of computer time per simulated hour.

## The bot

Every few seconds, most important train first, it looks at the next red signal ahead of each train
(within 2.6 km) and, if no route is set from it, chooses a chain of settable routes: into the
timetable's platform (another one only after a quarter of an hour), one the train can leave by
towards its line; or out to the train's line once it is ready. It holds a departure for a late
connection up to six minutes. It sets only what the interlocking accepts.

## Dirigente Movimento's career

Four runs per day (seeds `sim-<day>-<n>`), the game's own plans and GTFS days:

<!-- file:sim-dirigente -->

The career's star thresholds come from these numbers: three stars for a little better than the
bot, two for a little worse, one for a shift that went wrong but ended. The small stations are
easy for the bot; the big ones are hard (Bologna Centrale's surface station has bay platforms and
odd corners in its OSM layout; Grand Central has forty trains an hour on two tracks of the Park
Avenue tunnel), which is where a good player beats it.

## Any station, an automatic plan

One hour from 08:00, two runs, the plan `autoPlan` makes:

<!-- file:sim-auto -->
