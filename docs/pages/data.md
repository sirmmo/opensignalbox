# Data and licences

- **OpenStreetMap.** Stations are built from OpenStreetMap, **© OpenStreetMap contributors**,
  under the [Open Database Licence 1.0](https://opendatacommons.org/licenses/odbl/1-0/). A station
  bundle is a derived database and stays under the ODbL (share-alike): credit "© OpenStreetMap
  contributors" wherever it is shown (the renderer's map view does), and publish the bundles
  under the ODbL. The test extracts in `tests/fixtures/` and the example's bundle are OSM data too.
- **Overpass.** Use the public Overpass API politely: one query per station, a generic
  User-Agent, answers cached, backing off when it is busy (the engine's `overpass()` does).
- **GTFS.** Check each feed's terms. The MTA's (Long Island Rail Road, Metro-North) and NJ
  TRANSIT's allow hosting a subset of the data, unmodified, without implying endorsement; Dirigente
  Movimento ships such subsets, rows unchanged. Amtrak publishes no terms for its feed. In Italy,
  Trenord's regional timetable is open (CC BY 4.0) but covers only Trenord's trains; national
  Trenitalia and Italo data carries no licence; so Dirigente Movimento generates its Italian
  timetables.
- **GlassBox.** `src/glassbox.js` is the JavaScript port of the [glassbox](https://crates.io/crates/glassbox)
  crate, with its conformance tests, as in OpenRogue.
- **Code.** GPL-3.0-or-later.
