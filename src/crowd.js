// People on the platforms, for the station view: passengers gathering before a departure and
// boarding, pouring off an arriving train to the stairs, streaming to another platform when their
// train is given one, and the guard with the signalling disc beside a train about to leave.
//
// Purely visual: everything is a function of the shift's state (the timetable, the trains, the
// routes set), of the time on the clock and of a small memory of what the view has seen (which
// platform a train was expected at, where an arrived train's doors were). It never changes the
// state and never draws on the shift's random numbers: every person's place, pace and moment
// come from a hash of their train and their number, so the same state shows the same crowd.
//
//   const crowd = createCrowd(net, { geo, doors, size, level })
//   const { n, buf, staff } = crowd.at(st, t)    // buf: [x, y, kind, alpha] * n, in map metres
//   crowd.expected(st)                             // timetable id -> the platform a train is expected at
// kind: 0 waiting, 1 walking in, 2 boarding, 3 alighting, 4 changing platform (alpha < 1 below ground).
import { lookAhead } from './trains.js';
import { hash } from './consist.js';

/** Passengers boarding a train of each category, and getting off one, on an ordinary day. */
export const PAX = { AV: 160, IC: 120, REG: 100, SUB: 70, COM: 110 };
const WALK = 1.3;            // m/s
const GATHER = 18 * 60;      // passengers start arriving this long before a departure
const u = (h, k) => ((Math.imul(h ^ (k * 0x9e3779b1), 0x85ebca6b) >>> 0) % 10007) / 10007;

/**
 * The platforms as places to stand: each platform's track as a polyline from ends[0] to ends[1],
 * the side its platform lies on (+1: to the left going that way), where the stairs or the
 * concourse are (`acc`, metres along), and how wide a strip people use. shift(edgeId) -> [dx, dy]
 * moves a level drawn as a band; sides: { ref -> +1 | -1 } where known (from the scene's areas).
 */
export function platformGeometry(net, opts = {}) {
  const shift = opts.shift || (() => null);
  const out = new Map();
  for (const p of net.platforms) {
    const pts = []; let at = p.ends[0];
    for (const eid of orderEdges(net, p)) {
      const e = net.E.get(eid);
      const seq = e.a === at ? e.pts : [...e.pts].reverse();
      const sh = shift(eid) || [0, 0];
      for (let i = pts.length ? 1 : 0; i < seq.length; i++) pts.push([seq[i][0] + sh[0], seq[i][1] + sh[1]]);
      at = e.a === at ? e.b : e.a;
    }
    if (pts.length < 2) continue;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const L = cum[cum.length - 1];
    // A terminal platform: its stairs are the concourse at the buffer-stop end.
    const endBuffer = (vid) => { const v = net.V.get(vid); if (!v) return false; if (v.buffer) return true; return v.legs.some((eid) => { const e = net.E.get(eid); if (!e || p.edges.includes(eid) || e.len > 45) return false; const w = net.V.get(e.a === vid ? e.b : e.a); return w?.buffer; }); };
    const b0 = endBuffer(p.ends[0]); const b1 = endBuffer(p.ends[1]);
    const acc = b0 && !b1 ? 6 : b1 && !b0 ? L - 6 : L * 0.45;
    out.set(String(p.ref), { ref: String(p.ref), pts, cum, len: L, side: opts.sides?.[p.ref] ?? 1, acc, terminal: b0 || b1, w0: 2.2, w1: 4.6, edges: new Set(p.edges) });
  }
  return out;
}

function orderEdges(net, p) {
  // The platform's edges from ends[0] to ends[1].
  const left = new Set(p.edges); const out = []; let at = p.ends[0];
  for (let guard = 0; guard < 200 && left.size; guard++) {
    const eid = [...left].find((id) => { const e = net.E.get(id); return e.a === at || e.b === at; });
    if (eid === undefined) break;
    left.delete(eid); out.push(eid);
    const e = net.E.get(eid); at = e.a === at ? e.b : e.a;
  }
  return out.concat([...left]);
}

/** A point `s` metres along a platform, `w` metres off its track on the platform's side. */
export function onPlatform(P, s, w) {
  const { pts, cum } = P;
  s = Math.max(0, Math.min(P.len, s));
  let i = 1;
  while (i < cum.length - 1 && cum[i] < s) i++;
  const a = pts[i - 1]; const b = pts[i]; const l = (cum[i] - cum[i - 1]) || 1;
  const t = (s - cum[i - 1]) / l;
  const dx = (b[0] - a[0]) / l; const dy = (b[1] - a[1]) / l;
  return [a[0] + (b[0] - a[0]) * t - dy * w * P.side, a[1] + (b[1] - a[1]) * t + dx * w * P.side];
}

/** Where along a platform (metres) a point lies: its projection on the platform's track. */
export function alongPlatform(P, p) {
  let best = 0; let bd = Infinity;
  for (let i = 1; i < P.pts.length; i++) {
    const a = P.pts[i - 1]; const b = P.pts[i];
    const dx = b[0] - a[0]; const dy = b[1] - a[1]; const l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
    const qx = a[0] + dx * t; const qy = a[1] + dy * t; const d = (qx - p[0]) ** 2 + (qy - p[1]) ** 2;
    if (d < bd) { bd = d; best = P.cum[i - 1] + Math.sqrt(l2) * t; }
  }
  return best;
}

/**
 * The crowd of a station. opts: { geo (platformGeometry), doors(train) -> [[x, y], ...] the doors
 * of a train standing at a platform, size(row) -> passengers (default PAX), level(ref, st) -> a
 * factor for how busy a platform is (the game's GlassBox crowd) }.
 */
export function createCrowd(net, opts = {}) {
  const geo = opts.geo || platformGeometry(net);
  const memo = { plat: new Map(), doors: new Map() };
  let cache = { t: null, exp: new Map() };
  let buf = new Float32Array(4 * 4096);

  const expected = (st) => {
    // The platform each train is expected at: where it stands, where the route set ahead of it
    // leads, or the planned one. Worked out once per second of the shift.
    if (cache.t === st.t) return cache.exp;
    const exp = new Map();
    for (const tr of st.trains) {
      if (tr.plat !== null && tr.plat !== undefined) { exp.set(tr.tt, String(tr.plat)); continue; }
      if (!tr.wantStop || tr.state !== 'running') continue;
      try {
        const a = lookAhead(net, st, tr, 3500);
        if (a.why === 'platform' && a.platform !== undefined) exp.set(tr.tt, String(a.platform));
      } catch { /* a train off the network: nothing to say */ }
    }
    cache = { t: st.t, exp };
    return exp;
  };

  function at(st, t = st.t) {
    const exp = expected(st);
    const trainOf = new Map(st.trains.map((tr) => [tr.tt, tr]));
    let n = 0;
    const put = (p, kind, alpha = 1) => {
      if (n * 4 + 4 > buf.length) { const nb = new Float32Array(buf.length * 2); nb.set(buf); buf = nb; }
      buf[n * 4] = p[0]; buf[n * 4 + 1] = p[1]; buf[n * 4 + 2] = kind; buf[n * 4 + 3] = alpha; n++;
    };
    const staff = [];
    for (const x of st.tt) {
      if (x.stop === false || x.cat === 'MERCI' || x.state === 'cancelled') continue;
      const due = x.dep ?? x.arr;
      if (due === null || due === undefined || due > t + GATHER + 60 || (x.departed !== undefined && x.departed < t - 5 && (x.arrived === undefined || x.arrived < t - 200))) continue;
      const planned = x.plat?.[0] !== undefined ? String(x.plat[0]) : null;
      const ref = x.platform !== undefined ? String(x.platform) : exp.get(x.id) ?? planned;
      const P = ref !== null ? geo.get(ref) : null;
      if (!P) continue;
      const h = hash(String(x.id));
      const tr = trainOf.get(x.id);
      const base = opts.size ? opts.size(x) : PAX[x.cat] ?? 60;
      const busy = opts.level ? opts.level(ref, st) : 1;
      // A platform change: remember where they were waiting, and since when they know.
      let m = memo.plat.get(x.id);
      if (!m) { m = { cur: ref, prev: null, at: null }; memo.plat.set(x.id, m); }
      else if (m.cur !== ref) { m.prev = m.cur; m.cur = ref; m.at = t; }
      const standing = tr && String(tr.plat) === ref && (tr.state === 'dwell' || tr.state === 'ready');
      let doors = null;
      if (standing && opts.doors) { doors = opts.doors(tr).map((d) => alongPlatform(P, d)); memo.doors.set(x.id, doors); }
      else doors = memo.doors.get(x.id) || null;

      // Getting off: an arriving train's passengers, from its doors to the stairs.
      if (x.arr !== null && x.from && x.arrived !== undefined && t < x.arrived + 160 && doors?.length) {
        const off = Math.round(base * (x.dep === null ? 1 : 0.45) * Math.min(1.6, busy));
        for (let i = 0; i < off; i++) {
          const t0 = x.arrived + 5 + u(h, i * 3 + 1) * 40;
          if (t < t0) continue;
          const s0 = doors[i % doors.length] + (u(h, i * 3 + 2) - 0.5) * 1.2;
          const w = P.w0 + 0.3 + u(h, i * 3 + 3) * (P.w1 - P.w0 - 0.6);
          const pace = WALK * (0.85 + u(h, i * 7) * 0.4);
          const d = Math.abs(P.acc - s0); const k = Math.min(1, (t - t0) * pace / Math.max(1, d));
          if (k >= 1) continue;
          const lat = w * Math.min(1, (t - t0) / 2.5) + 0.2;
          put(onPlatform(P, s0 + (P.acc - s0) * k, Math.max(P.w0 - 0.4, lat)), 3);
        }
      }
      // Waiting and boarding.
      if (x.dep === null) continue;
      if (x.departed !== undefined && x.departed < t) continue;
      const late = Math.max(0, (x.departed ?? Math.max(t, (tr?.readyT ?? x.dep))) - x.dep);
      const count = Math.round(base * Math.min(1.8, busy) * (1 + Math.min(1, late / 1200) * 0.5));
      // The guard, with the disc, beside a train ready to leave.
      if (standing && tr.state === 'ready' && doors?.length) staff.push({ p: onPlatform(P, doors[Math.floor(doors.length / 2)] + 2, P.w0 + 0.6), paddle: true });
      for (let i = 0; i < count; i++) {
        const ta = x.dep - GATHER + u(h, i * 5 + 11) * (GATHER - 60) + (i >= base ? u(h, i) * late : 0);
        if (t < ta) continue;
        const s = 8 + u(h, i * 5 + 12) * Math.max(1, P.len - 16);
        const w = P.w0 + 0.2 + u(h, i * 5 + 13) * (P.w1 - P.w0 - 0.4);
        const pace = WALK * (0.8 + u(h, i * 5 + 14) * 0.5);
        // Boarding: those waiting go to the nearest door soon after the train is in; those who come
        // later walk from the stairs straight to a door.
        if (standing && doors?.length) {
          let dd = doors[0]; for (const q of doors) if (Math.abs(q - s) < Math.abs(dd - s)) dd = q;
          if (ta > tr.arrT) {
            const k = (t - ta) * pace / Math.max(1, Math.abs(dd - P.acc) + 2);
            if (k >= 1) continue;
            put(onPlatform(P, P.acc + (dd - P.acc) * k, 2.6 * (1 - k) + 0.3 * k), 2);
            continue;
          }
          const tb = tr.arrT + 8 + u(h, i * 5 + 15) * Math.min(60, Math.max(15, ((tr.readyT ?? tr.arrT + 60) - tr.arrT) * 0.5));
          if (t >= tb) {
            const k = (t - tb) * pace / Math.max(1, Math.abs(dd - s) + w);
            if (k >= 1) continue;
            put(onPlatform(P, s + (dd - s) * k, w * (1 - k) + 0.3 * k), 2);
            continue;
          }
        }
        // A platform change after they arrived: back to the stairs, across, and up to the new one.
        if (m.at !== null && ta < m.at && m.prev !== null && geo.get(m.prev)) {
          const Q = geo.get(m.prev);
          const sQ = 8 + u(h, i * 5 + 12) * Math.max(1, Q.len - 16);
          const d1 = Math.abs(sQ - Q.acc) / pace; const cross = 25 + u(h, i * 5 + 16) * 45;
          const d2 = Math.abs(P.acc - s) / pace;
          const dt = t - m.at;
          if (dt < d1) { put(onPlatform(Q, sQ + (Q.acc - sQ) * (dt / d1), w), 4); continue; }
          if (dt < d1 + cross) {
            const a = onPlatform(Q, Q.acc, 2.8); const b = onPlatform(P, P.acc, 2.8); const k = (dt - d1) / cross;
            put([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], 4, P.terminal && Q.terminal ? 1 : 0.6);
            continue;
          }
          if (dt < d1 + cross + d2) { put(onPlatform(P, P.acc + (s - P.acc) * ((dt - d1 - cross) / d2), w), 4); continue; }
          put(onPlatform(P, s, w), 0);
          continue;
        }
        // Walking in from the stairs, then waiting.
        const walk = Math.abs(s - P.acc) / pace;
        if (t < ta + walk) { put(onPlatform(P, P.acc + (s - P.acc) * ((t - ta) / walk), 2.6 + (w - 2.6) * ((t - ta) / walk)), 1); continue; }
        put(onPlatform(P, s, w), 0);
      }
    }
    // The streams of people changing platform, for the view to draw their way across.
    const streams = [];
    for (const m of memo.plat.values()) if (m.prev && m.at !== null && t - m.at < 240 && geo.get(m.prev) && geo.get(m.cur)) {
      const Q = geo.get(m.prev); const P = geo.get(m.cur);
      streams.push({ from: onPlatform(Q, Q.acc, 2.8), to: onPlatform(P, P.acc, 2.8), age: t - m.at, under: !(P.terminal && Q.terminal) });
    }
    // Forget the trains long gone.
    if (memo.plat.size > 400) for (const id of [...memo.plat.keys()].slice(0, 200)) { memo.plat.delete(id); memo.doors.delete(id); }
    return { n, buf, staff, streams };
  }
  return { at, geo, memo, expected };
}
