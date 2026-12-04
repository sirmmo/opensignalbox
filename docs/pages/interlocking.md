# The interlocking

Simplified, but sound: a route can be set only when nothing it needs is occupied or promised to
another route, so two trains are never given the same track.

![A route from the home signal into platform 18, set: its sections yellow, the overlap beyond the destination dim](img/route.png)

## Sections, points, routes

- **Sections** are the track circuits: chains of edges between signals, points, platform ends and
  portals. A section is occupied when any part of a train is on it; points are *fouled* when a
  train stands within 20 m of them on any leg.
- **Routes** run from a signal to the next signal facing the same way, a buffer stop, or out to a
  line, through particular legs of particular points. Every route of a station is found once,
  when the station loads.
- An **overlap** is the stretch just beyond a destination signal (50 m by default) that must be
  clear too, in case a train runs past it.

## Setting a route

A route needs:

- its sections free, and not locked by another route nor in another route's overlap (a route that
  continues from a route's destination may use that route's overlap);
- its points free to move to the legs it needs (not locked by another route, not failed, not
  fouled by a train), or already lying that way;
- an overlap that can be had: free, and not locked by another route's path (overlaps may share).

Setting it locks all of these and moves the points (a few seconds); the signal clears once the
points lie right and are locked and the path and overlap are clear. A chain of routes (signal to
signal to signal) is set all or nothing. When it cannot be, the reason is one of:

<!-- reasons -->

![A route refused: it would run over another route's overlap](img/refused.png)

## Release

- The **train passing** the signal puts it back to red.
- **Sequential release:** each section is freed when the train has been in it and has left it, the
  points with the section before them.
- The **overlap** goes when the train has stood in the route's last section for 20 seconds, or
  when the next route from the destination is set.
- **Cancelling** a route not yet taken: at once if no train is approaching its signal (within
  600 m, or standing at it); otherwise after the release delay (60 s by default), with the signal
  at red meanwhile (approach locking). A route a train has taken cannot be cancelled.

## Failures and orders

- **Failed points** cannot move: a route that needs them moved is refused; one that finds them
  lying right is fine. A technician can crank them by hand (300 s by default).
- **A failed signal** stays at red. A train standing at it may be given a **written order** (120 s
  to dictate it) to pass it at sight, at 30 km/h, if its route is set.

## Lines

Each portal has a virtual approach edge out to the line, as long as a block section (1.5 km in
Dirigente Movimento): a train may enter the station only when the block is free and no route
leaving by it is set; a route out to a line needs the block free. A train ready to leave by a
line's only usable track keeps it from arrivals, which wait on the line.
