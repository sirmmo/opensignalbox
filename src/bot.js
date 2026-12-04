// The dispatcher bot: a simple but decent automatic signalman, for the simulator, the tests and
// the player's autopilot. Every few seconds it looks at each train, most important first:
//   - a train that will need a route at the next signal ahead of it (coming in, or ready to
//     leave) gets one: a chain of routes from that signal to its platform (the timetable's first,
//     then any free platform long enough, the timetable's own platforms first) or out to its line;
//     trains that do not stop go straight through, by a platform track if nothing better;
//   - a departing train waits for the passengers of a late connection, up to `maxHold` minutes
//     after its time, if the feeder is due within that;
//   - routes are set only when the train is near (within `lookahead` metres), so the station is
//     not locked up for trains still far away.
// It never sets what the interlocking refuses: it only chooses among routes that can be set.
import { lookAhead } from './trains.js';
import { check } from './interlocking.js';

/** The bot's commands for this second. */
export function decide(G, net, st, opts = {}) {
  const o = { lookahead: 2600, maxDepth: 10, maxHold: G.botMaxHold ?? 6, ...opts };
  const out = [];
  const cats = G.categories;
  const order = [...st.trains].sort((a, b) => ((cats[b.cat]?.weight ?? 1) - (cats[a.cat]?.weight ?? 1)) || (a.spawnT ?? 0) - (b.spawnT ?? 0));
  const claimed = new Set();
  for (const tr of order) {
    if (tr.state === 'dwell' || tr.hold) continue;
    const x = st.tt.find((y) => y.id === tr.tt);
    if (!x) continue;
    const ahead = lookAhead(net, st, tr, o.lookahead);
    if (ahead.why !== 'signal') continue;
    const sig = ahead.signal;
    if (Object.keys(st.il.routes).some((id) => net.routeById.get(id).from === sig)) continue;
    // Departing: wait for a late connection, within reason.
    if (tr.state === 'ready' && waitFor(st, x, o.maxHold)) continue;
    const wantPlatform = tr.wantStop && !tr.stopped;
    const goal = wantPlatform ? platformGoal(net, st, tr, x, claimed) : lineGoal(x);
    const chain = findChain(net, st, sig, goal, o.maxDepth, wantPlatform);
    if (!chain) continue;
    const into = chain.map((id) => net.routeById.get(id)).find((r) => r.into !== undefined)?.into;
    if (into !== undefined && wantPlatform) claimed.add(String(into));
    out.push({ t: 'route', ids: chain, train: tr.id });
    // One train at a time per call keeps conflicts between its own choices out.
    if (out.length >= 3) break;
  }
  return out;
}

function waitFor(st, x, maxHold) {
  if (!x.conn?.length || x.dep === null) return false;
  if (st.t > x.dep + maxHold * 60) return false;
  for (const c of x.conn) {
    const f = st.tt.find((y) => y.id === c.from);
    if (!f || f.state === 'cancelled' || f.state === 'done') continue;
    if (f.arrived !== undefined) { if (f.arrived + c.transfer > st.t) return true; continue; }
    // Not yet arrived: due within the wait?
    const eta = (f.arr ?? 0) + (f.delay0 || 0);
    if (eta + c.transfer <= x.dep + maxHold * 60) return true;
  }
  return false;
}

function platformGoal(net, st, tr, x, claimed) {
  const pref = (x.plat || []).map(String);
  const busy = new Set(st.trains.filter((t) => t !== tr && t.plat !== null && (t.state === 'dwell' || t.state === 'ready')).map((t) => String(t.plat)));
  return (r) => {
    if (r.into === undefined || r.to.kind === 'line') return null;
    const ref = String(r.into);
    if (busy.has(ref) || claimed.has(ref)) return null;
    const p = net.platformByRef.get(ref);
    if (!p) return null;
    // It must be able to leave from there the way it is going (or the way its next service goes).
    const out = x.to ?? (x.next ? st.tt.find((y) => y.id === x.next)?.to : null);
    if (out && !net.reach.fromPlatform.get(ref)?.has(out)) return null;
    // The timetable's platforms first; another only for a train kept waiting a quarter of an hour.
    if (pref.length && !pref.includes(ref) && tr.waitT < 900) return null;
    let cost = 0;
    const k = pref.indexOf(ref);
    cost += k >= 0 ? k * 20 : pref.length ? 400 : 0;
    if (tr.len > p.len + 10) cost += 2000;
    return cost;
  };
}

function lineGoal(x) {
  return (r) => (r.to.kind === 'line' ? (r.line === x.to ? 0 : null) : null);
}

/** A chain of settable routes from signal `sig` to a route the goal accepts (lowest cost). */
function findChain(net, st, sig, goal, maxDepth, stopping) {
  let best = null;
  const seen = new Set();
  const dfs = (from, chain, cost, depth) => {
    if (depth > maxDepth) return;
    for (const r of net.routesFrom.get(from) || []) {
      const c = check(net, st, r.id);
      if (!c.ok) continue;
      const g = goal(r);
      const step = r.len / 100 + (r.diverging ? 3 : 0) + r.alt * 2;
      if (g !== null && g !== undefined) {
        const total = cost + step + g;
        if (!best || total < best.cost) best = { ids: [...chain, r.id], cost: total };
        continue;
      }
      if (r.to.kind !== 'signal') continue;
      // A train that stops would stop at any platform it runs along: not through another one.
      if (stopping && r.into !== undefined) continue;
      const key = `${r.to.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      dfs(r.to.id, [...chain, r.id], cost + step, depth + 1);
    }
  };
  dfs(sig, [], 0, 1);
  return best ? best.ids : null;
}
