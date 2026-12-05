// Drawing a station on a canvas, two ways:
//   - the panel: the schematic diagram lit like a classic relay interlocking panel (ACEI): tracks
//     white when free, yellow when a route is locked on them, green when its signal shows clear,
//     red when occupied; points showing the leg they lie on; signals with their lamp and a round
//     route button; platforms as bars with their numbers; the lines' approaches at the edges with
//     the trains coming in; train numbers on the tracks. Original art, drawn in code.
//   - the map: the station's real geometry from OpenStreetMap in the engine's own style (no
//     third-party tiles), with the trains on it, credited to OpenStreetMap's contributors.
// Both share a camera (pan and zoom, fit to the station) and hit testing for taps and clicks.
import { aspect } from './interlocking.js';

const PANEL = {
  bg: '#1c2622', tile: '#212d28', tileLine: 'rgba(0,0,0,0.28)', free: '#ece6d2', freeDim: '#8f8b7c', route: '#f2c84b', clear: '#5fe08a',
  occ: '#ff4d3d', overlap: 'rgba(242,200,75,0.45)', platform: '#56635c', platformText: '#d8d2bd', joint: '#0f1512', label: '#c9c2a8',
  sigRed: '#ff3b2f', sigGreen: '#47e07a', sigOff: '#3a3a36', button: '#d9d4c2', buttonRing: '#ffffff', failed: '#ff9a2a', line: '#0e1411',
};
const MAP = { bg: '#efe9dc', track: '#3b3a36', siding: '#8d877a', platform: '#c9c0ad', building: '#ddd3c1', buildingEdge: '#b9ad97', text: '#4a463e' };
export const CAT_COLORS = { AV: '#e0362c', IC: '#2f7bd6', REG: '#2aa36b', SUB: '#8a5bd0', MERCI: '#9a7a4a' };

/**
 * A renderer for a network on a canvas. opts: { mode: 'panel' | 'map', colors, catColors,
 * label(train) }. Methods: draw(st, ui), fit(), zoomAt(f, x, y), pan(dx, dy), hit(x, y).
 * ui: { origin (signal id), dests (Set of keys), blink (bool), selected (train id), names (line id -> text) }.
 */
export function createRenderer(canvas, net, opts = {}) {
  const r = { canvas, net, mode: opts.mode || 'panel', cam: { x: 0, y: 0, z: 1 }, dpr: 1, opts };
  const sch = net.bundle.schematic;
  // Panel geometry: schematic points per edge; line approaches drawn as stubs out of the portals.
  const sp = new Map();
  for (const [id, pts] of Object.entries(sch.e)) sp.set(Number(id), pts);
  const stubLen = 70;
  for (const e of net.E.values()) {
    if (!e.virtual) continue;
    const p = sch.v[e.portal] || sch.v[String(e.portal)];
    if (!p) continue;
    // Outwards: away from the station's middle along x.
    const cx = (sch.bbox[0] + sch.bbox[2]) / 2;
    const dir = p[0] >= cx ? 1 : -1;
    const pts = e.a === e.portal ? [p, [p[0] + dir * stubLen, p[1]]] : [[p[0] + dir * stubLen, p[1]], p];
    sp.set(e.id, pts);
  }
  r.sp = sp;
  const mapPts = new Map();
  for (const e of net.E.values()) mapPts.set(e.id, e.pts.map(([x, y]) => [x, -y]));
  r.mp = mapPts;
  const vpos = (id) => (r.mode === 'panel' ? sch.v[id] : (() => { const v = net.V.get(id); return v ? [v.x, -v.y] : null; })());
  r.vpos = vpos;
  const pts = (eid) => (r.mode === 'panel' ? sp.get(eid) : mapPts.get(eid));
  r.pts = pts;

  // Where along an edge's drawn polyline a fraction lies.
  const at = (eid, f) => {
    const p = pts(eid);
    if (!p) return null;
    let L = 0; const seg = [];
    for (let i = 1; i < p.length; i++) { const l = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); seg.push(l); L += l; }
    let d = Math.max(0, Math.min(1, f)) * L;
    for (let i = 0; i < seg.length; i++) {
      if (d <= seg[i] || i === seg.length - 1) { const t = seg[i] ? d / seg[i] : 0; return [p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t, Math.atan2(p[i + 1][1] - p[i][1], p[i + 1][0] - p[i][0])]; }
      d -= seg[i];
    }
    return [p[0][0], p[0][1], 0];
  };
  r.at = at;

  r.bounds = () => {
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    // The map frames the platforms and a little around them; the panel, everything.
    const platEdges = new Set(net.platforms.flatMap((p) => p.edges));
    for (const e of net.E.values()) {
      if (r.mode === 'map' && (e.virtual || !platEdges.has(e.id))) continue;
      for (const [x, y] of pts(e.id) || []) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    }
    if (r.mode === 'map') { const m = Math.max(120, (x1 - x0) * 0.15); return [x0 - m, y0 - m, x1 + m, y1 + m]; }
    return [x0, y0, x1, y1];
  };
  r.resize = () => {
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(canvas.clientWidth * dpr); const H = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    r.dpr = dpr;
  };
  r.fit = (pad = 40) => {
    r.resize();
    const [x0, y0, x1, y1] = r.bounds();
    const W = canvas.width; const H = canvas.height;
    // Room for the lines' names at the sides of the panel.
    const padX = r.mode === 'panel' ? pad + Math.min(110, W / r.dpr / 5) : pad;
    const z = Math.min((W - padX * 2 * r.dpr) / Math.max(1, x1 - x0), (H - pad * 2 * r.dpr) / Math.max(1, y1 - y0));
    r.cam = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: Math.max(0.02, z) };
    r.minZ = r.cam.z * 0.6;
  };
  r.toScreen = (x, y) => [(x - r.cam.x) * r.cam.z + canvas.width / 2, (y - r.cam.y) * r.cam.z + canvas.height / 2];
  r.toWorld = (sx, sy) => [(sx - canvas.width / 2) / r.cam.z + r.cam.x, (sy - canvas.height / 2) / r.cam.z + r.cam.y];
  r.zoomAt = (f, sx, sy) => {
    const [wx, wy] = r.toWorld(sx * r.dpr, sy * r.dpr);
    r.cam.z = Math.max(r.minZ || 0.01, Math.min(r.mode === 'panel' ? 12 : 8, r.cam.z * f));
    const [nx, ny] = r.toWorld(sx * r.dpr, sy * r.dpr);
    r.cam.x += wx - nx; r.cam.y += wy - ny;
  };
  r.pan = (dx, dy) => { r.cam.x -= (dx * r.dpr) / r.cam.z; r.cam.y -= (dy * r.dpr) / r.cam.z; };
  r.setMode = (m) => { r.mode = m; r.fit(); };

  // Signals: the position of each one's lamp and button on the panel (or map).
  r.signalPos = (s) => {
    const p = vpos(s.v);
    const e = pts(s.toward);
    if (!p || !e) return null;
    const v = net.V.get(s.v); void v;
    const from = net.E.get(s.toward);
    const seq = from.a === s.v ? e : [...e].reverse();
    let dx = seq[1][0] - seq[0][0]; let dy = seq[1][1] - seq[0][1];
    const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    return { x: p[0], y: p[1], dx, dy };
  };

  r.draw = (st, ui = {}) => {
    r.resize();
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (r.mode === 'panel') drawPanel(r, ctx, st, ui); else drawMap(r, ctx, st, ui);
  };

  /** What is under a screen point (CSS pixels): { kind, id } or null. */
  r.hit = (cssX, cssY, ui = {}, st = null) => {
    const sx = cssX * r.dpr; const sy = cssY * r.dpr;
    const scale = r.scale();
    const R = Math.max(16 * r.dpr, 9 * scale);
    let best = null; let bd = R;
    const consider = (kind, id, wx, wy, w = 1) => {
      const [x, y] = r.toScreen(wx, wy);
      const d = Math.hypot(x - sx, y - sy) / w;
      if (d < bd) { bd = d; best = { kind, id }; }
    };
    for (const s of net.signals) {
      const p = r.signalPos(s);
      if (!p) continue;
      const b = buttonAt(r, p);
      consider('signal', s.id, b[0], b[1], ui.dests?.has(`signal:${s.id}`) ? 0.7 : 1);
    }
    for (const L of net.lines) for (const pid of L.portals) {
      const v = net.V.get(pid);
      if (v?.far === undefined) continue;
      const q = endOf(r, v);
      if (q) consider('line', v.far, q[0], q[1], ui.dests?.has(`line:${v.far}`) ? 0.6 : 1.2);
    }
    for (const v of net.V.values()) {
      if (v.kind === 'end' && v.buffer) { const p = vpos(v.id); if (p) consider('buffer', v.id, p[0], p[1], ui.dests?.has(`buffer:${v.id}`) ? 0.6 : 1.3); }
      if (v.legs.length >= 3 && v.kind !== 'crossing') { const p = vpos(v.id); if (p) consider('points', v.id, p[0], p[1], 1.4); }
    }
    if (st) for (const tr of st.trains) {
      const h = headOf(r, tr);
      if (h) consider('train', tr.id, h[0], h[1], 0.9);
    }
    return best;
  };
  r.scale = () => r.cam.z * (r.mode === 'panel' ? 1 : 3);
  return r;
}

function headOf(r, tr) {
  const s = tr.path[tr.hi];
  if (!s) return null;
  const e = r.net.E.get(s.e);
  const f = s.d === 1 ? tr.ho / e.len : 1 - tr.ho / e.len;
  return r.at(s.e, f);
}

function endOf(r, portalV) {
  const e = r.net.E.get(portalV.ext);
  const p = r.pts(e.id);
  if (!p) return null;
  return e.a === portalV.id ? p[p.length - 1] : p[0];
}

function buttonAt(r, p) {
  const off = r.mode === 'panel' ? 9 : 6;
  // Beside the track, on the right of the way trains run (screen coordinates, y down).
  return [p.x + -p.dy * off + p.dx * 4, p.y + p.dx * off + p.dy * 4];
}

// ---------------------------------------------------------------------------------------------

function sectionStates(r, st) {
  const net = r.net;
  const out = new Map();     // section -> 'occ' | 'clear' | 'route' | 'overlap'
  if (!st) return out;
  for (const id of Object.keys(st.il.routes)) {
    const R = st.il.routes[id];
    const rt = net.routeById.get(id);
    const asp = aspect(net, st, rt.from).a;
    const k = R.state === 'passed' ? 'route' : asp === 'green' ? 'clear' : 'route';
    rt.sections.forEach((sid, i) => { if (R.state !== 'passed' || i >= R.released) out.set(sid, k); });
    if (!R.ovFree) for (const sid of rt.overlaps[R.ov].sections) if (!out.has(sid)) out.set(sid, 'overlap');
  }
  for (const [sid, tid] of Object.entries(st.occ)) if (tid !== null && tid !== undefined) out.set(sid, 'occ');
  return out;
}

function drawPanel(r, ctx, st, ui) {
  const net = r.net; const C = { ...PANEL, ...(r.opts.colors || {}) };
  const W = r.canvas.width; const H = r.canvas.height; const z = r.cam.z;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  // The mosaic of the panel: square tiles.
  const tile = 12 * z;
  if (tile > 5) {
    const [ox, oy] = r.toScreen(0, 0);
    ctx.strokeStyle = C.tileLine; ctx.lineWidth = Math.max(1, r.dpr * 0.6);
    ctx.beginPath();
    for (let x = ((ox % tile) + tile) % tile; x < W; x += tile) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = ((oy % tile) + tile) % tile; y < H; y += tile) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
  }
  const lw = Math.max(2 * r.dpr, Math.min(7 * r.dpr, 3.2 * z));
  const states = sectionStates(r, st);
  // Platforms: bars beside their tracks.
  ctx.font = `600 ${Math.max(10 * r.dpr, Math.min(22 * r.dpr, 8 * z))}px ui-monospace, "DejaVu Sans Mono", Menlo, Consolas, monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const p of net.platforms) {
    const a = r.vpos(p.ends[0]); const b = r.vpos(p.ends[1]);
    if (!a || !b) continue;
    const [x0, y0] = r.toScreen(Math.min(a[0], b[0]), a[1]);
    const [x1] = r.toScreen(Math.max(a[0], b[0]), a[1]);
    // Beside the track, on the side the platform really lies (the diagram knows it), else below.
    const yy = y0 + (net.bundle.schematic.pside?.[p.ref] === 1 ? -7 : 7) * z;
    ctx.fillStyle = C.platform;
    ctx.fillRect(x0, yy - 1.6 * z, x1 - x0, 3.2 * z);
    if (z > 0.35) {
      ctx.fillStyle = C.platformText;
      const label = String(p.ref);
      const tw = ctx.measureText(label).width + 8 * r.dpr;
      const cx = (x0 + x1) / 2;
      ctx.fillStyle = C.bg; ctx.fillRect(cx - tw / 2, yy - 6 * z, tw, 12 * z);
      ctx.fillStyle = C.platformText; ctx.fillText(label, cx, yy);
    }
  }
  // Tracks, section by section.
  ctx.lineCap = 'butt'; ctx.lineJoin = 'round';
  const blink = ui.blink;
  for (const e of net.E.values()) {
    const p = r.pts(e.id);
    if (!p) continue;
    const sid = net.secOf.get(e.id);
    const s = states.get(sid);
    let col = C.free;
    if (s === 'occ') col = C.occ; else if (s === 'clear') col = C.clear; else if (s === 'route') col = C.route; else if (s === 'overlap') col = C.overlap;
    if (e.virtual && !s) col = C.freeDim;
    ctx.strokeStyle = col; ctx.lineWidth = lw;
    ctx.beginPath();
    p.forEach(([x, y], i) => { const [sx, sy] = r.toScreen(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
    ctx.stroke();
  }
  // Insulated joints: a dark notch where sections meet.
  ctx.fillStyle = C.joint;
  for (const v of net.V.values()) {
    if (v.kind !== 'plain' && v.kind !== 'end') continue;
    if (v.legs.length !== 2) continue;
    const [e1, e2] = v.legs;
    if (net.secOf.get(e1) === net.secOf.get(e2)) continue;
    const q = r.vpos(v.id); if (!q) continue;
    const [sx, sy] = r.toScreen(q[0], q[1]);
    ctx.fillRect(sx - lw * 0.35, sy - lw * 0.9, lw * 0.7, lw * 1.8);
  }
  // Points: the leg they do not lie on is cut back, so the set leg reads through.
  for (const vid of net.points) {
    const v = net.V.get(vid);
    if (v.kind === 'crossing') continue;
    const q = r.vpos(vid); if (!q) continue;
    const ps = st?.il.points[vid];
    const k = ps?.k ?? 0;
    const t = v.trans[k] || [];
    const [sx, sy] = r.toScreen(q[0], q[1]);
    v.legs.forEach((eid, i) => {
      if (t.includes(i)) return;
      const e = net.E.get(eid);
      const p = r.pts(eid); if (!p) return;
      const seq = e.a === vid ? p : [...p].reverse();
      const [ax, ay] = r.toScreen(seq[1][0], seq[1][1]);
      const L = Math.hypot(ax - sx, ay - sy) || 1;
      const cut = Math.min(L * 0.6, Math.max(6 * r.dpr, 7 * z));
      ctx.strokeStyle = C.bg; ctx.lineWidth = lw + 2 * r.dpr;
      ctx.beginPath(); ctx.moveTo(sx + (ax - sx) / L * 1.5 * r.dpr, sy + (ay - sy) / L * 1.5 * r.dpr); ctx.lineTo(sx + (ax - sx) / L * cut, sy + (ay - sy) / L * cut); ctx.stroke();
    });
    const moving = ps && ps.until > st.t;
    if (ps?.failed || moving || ps?.crank) {
      ctx.strokeStyle = ps?.failed ? (blink ? C.failed : 'rgba(255,154,42,0.35)') : C.route;
      ctx.lineWidth = 2 * r.dpr;
      ctx.beginPath(); ctx.arc(sx, sy, Math.max(6 * r.dpr, 5 * z), 0, Math.PI * 2); ctx.stroke();
    }
  }
  // Buffer stops.
  for (const v of net.V.values()) {
    if (!v.buffer) continue;
    const q = r.vpos(v.id); if (!q) continue;
    const [sx, sy] = r.toScreen(q[0], q[1]);
    ctx.fillStyle = ui.dests?.has(`buffer:${v.id}`) ? (blink ? '#fff' : C.route) : '#c8643c';
    ctx.fillRect(sx - 2 * r.dpr, sy - lw * 1.4, 4 * r.dpr, lw * 2.8);
  }
  // Signals: lamp and button.
  for (const s of net.signals) {
    const p = r.signalPos(s);
    if (!p) continue;
    const [sx, sy] = r.toScreen(p.x, p.y);
    const asp = st ? aspect(net, st, s.id) : { a: 'red' };
    const failed = st?.il.signals[s.id]?.failed;
    const bscr = r.toScreen(...buttonAt(r, p));
    const rad = Math.max(3.2 * r.dpr, Math.min(9 * r.dpr, 3.4 * z));
    // The mast: a short line from the track to the lamp, the lamp facing the way trains run.
    ctx.strokeStyle = '#9a9583'; ctx.lineWidth = Math.max(1, r.dpr);
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(bscr[0], bscr[1]); ctx.stroke();
    ctx.fillStyle = failed ? (ui.blink ? C.failed : C.sigOff) : asp.a === 'green' ? C.sigGreen : C.sigRed;
    ctx.beginPath(); ctx.arc(bscr[0], bscr[1], rad, 0, Math.PI * 2); ctx.fill();
    // A small arrow head: which way the signal faces.
    ctx.fillStyle = '#e9e3cf';
    const ax = bscr[0] + p.dx * rad * 1.9; const ay = bscr[1] + p.dy * rad * 1.9;
    ctx.beginPath();
    ctx.moveTo(ax + p.dx * rad * 0.9, ay + p.dy * rad * 0.9);
    ctx.lineTo(ax - p.dy * rad * 0.6, ay + p.dx * rad * 0.6);
    ctx.lineTo(ax + p.dy * rad * 0.6, ay - p.dx * rad * 0.6);
    ctx.fill();
    if (ui.origin === s.id) { ctx.strokeStyle = C.buttonRing; ctx.lineWidth = 2.5 * r.dpr; ctx.beginPath(); ctx.arc(bscr[0], bscr[1], rad + 4 * r.dpr, 0, Math.PI * 2); ctx.stroke(); }
    if (ui.dests?.has(`signal:${s.id}`)) { ctx.strokeStyle = ui.blink ? '#ffffff' : C.route; ctx.lineWidth = 2 * r.dpr; ctx.beginPath(); ctx.arc(bscr[0], bscr[1], rad + 3.5 * r.dpr, 0, Math.PI * 2); ctx.stroke(); }
    if (z > 0.9 && r.opts.signalNames !== false) {
      ctx.fillStyle = C.label; ctx.font = `${Math.max(9 * r.dpr, Math.min(14 * r.dpr, 4.6 * z))}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.textAlign = 'center'; ctx.fillText(s.name, bscr[0] - p.dy * rad * 2.6, bscr[1] + p.dx * rad * 2.6);
    }
  }
  // Lines: their names at the ends of the approaches, and the trains coming in.
  ctx.font = `600 ${Math.max(10 * r.dpr, Math.min(16 * r.dpr, 6 * z))}px ui-sans-serif, system-ui, "DejaVu Sans", sans-serif`;
  const done = new Set();
  const labels = [];
  for (const L of net.lines) {
    const name = ui.names?.[L.id] || L.dest || L.name;
    let first = true;
    for (const pid of L.portals) {
      const v = net.V.get(pid);
      if (v?.ext === undefined) continue;
      const q = endOf(r, v);
      const [sx, sy] = r.toScreen(q[0], q[1]);
      const dest = ui.dests?.has(`line:${v.far}`);
      ctx.fillStyle = dest ? (ui.blink ? '#fff' : C.route) : '#d9d2bb';
      ctx.beginPath(); ctx.arc(sx, sy, Math.max(4 * r.dpr, 3 * z), 0, Math.PI * 2); ctx.fill();
      if (first && !done.has(L.id)) {
        done.add(L.id);
        const right = sx > r.toScreen(...[(r.net.bundle.schematic.bbox[0] + r.net.bundle.schematic.bbox[2]) / 2, 0])[0];
        ctx.textAlign = right ? 'left' : 'right';
        ctx.fillStyle = '#e8dfc2';
        // Two lines leaving side by side: their names one under the other, not over each other.
        const text = `${right ? '' : '◂ '}${name}${right ? ' ▸' : ''}`;
        const tw = ctx.measureText(text).width; const lh = Math.max(10 * r.dpr, Math.min(16 * r.dpr, 6 * z)) + 3 * r.dpr;
        const lx = sx + (right ? 9 : -9) * r.dpr; const x0 = right ? lx : lx - tw;
        let ly = sy - 9 * r.dpr;
        for (let k = 0; k < 6 && labels.some((q) => q.x0 < x0 + tw && x0 < q.x1 && Math.abs(q.y - ly) < lh); k++) ly += lh;
        labels.push({ x0, x1: x0 + tw, y: ly });
        ctx.fillText(text, lx, ly);
      }
      first = false;
    }
  }
  // Trains: their numbers on the track at the head, coloured by kind.
  if (st) drawTrainTags(r, ctx, st, ui, C);
}

function drawTrainTags(r, ctx, st, ui) {
  const fs = Math.max(10 * r.dpr, Math.min(15 * r.dpr, 5.5 * r.cam.z));
  ctx.font = `700 ${fs}px ui-monospace, Menlo, Consolas, monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const cat = { ...CAT_COLORS, ...(r.opts.catColors || {}) };
  for (const tr of st.trains) {
    const h = headOf(r, tr);
    if (!h) continue;
    const [sx, sy] = r.toScreen(h[0], h[1]);
    const label = r.opts.label ? r.opts.label(tr) : tr.num;
    const w = ctx.measureText(label).width + 10 * r.dpr; const hh = fs + 6 * r.dpr;
    const y = sy - hh - 4 * r.dpr;
    ctx.fillStyle = cat[tr.cat] || '#777';
    ctx.fillRect(sx - w / 2, y, w, hh);
    if (ui.selected === tr.id) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * r.dpr; ctx.strokeRect(sx - w / 2 - 2, y - 2, w + 4, hh + 4); }
    ctx.fillStyle = '#fff'; ctx.fillText(label, sx, y + hh / 2 + 0.5);
    // The way it runs.
    const dir = Math.cos(h[2]) >= 0 ? 1 : -1;
    const s = tr.path[tr.hi]; const forward = s.d === 1;
    const d = (forward ? 1 : -1) * dir;
    ctx.beginPath(); ctx.moveTo(sx + d * (w / 2 + 6 * r.dpr), y + hh / 2); ctx.lineTo(sx + d * (w / 2 + 1), y + 2); ctx.lineTo(sx + d * (w / 2 + 1), y + hh - 2); ctx.fill();
    if (tr.hold) { ctx.fillStyle = '#ffd34a'; ctx.fillRect(sx - w / 2, y + hh, w, 2.5 * r.dpr); }
  }
}

function drawMap(r, ctx, st, ui) {
  const net = r.net; const C = { ...MAP, ...(r.opts.mapColors || {}) };
  const W = r.canvas.width; const H = r.canvas.height; const z = r.cam.z;
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  const poly = (pts, fill, stroke) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => { const [sx, sy] = r.toScreen(x, -y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = r.dpr; ctx.stroke(); }
  };
  for (const b of net.bundle.map?.buildings || []) poly(b, C.building, C.buildingEdge);
  for (const p of net.bundle.map?.platforms || []) poly(p, C.platform, null);
  const states = sectionStates(r, st);
  ctx.lineCap = 'round';
  for (const e of net.E.values()) {
    if (e.virtual) continue;
    const s = states.get(net.secOf.get(e.id));
    ctx.strokeStyle = s === 'occ' ? '#d9452f' : s === 'clear' ? '#2f9e5a' : s === 'route' ? '#d8a21b' : e.service ? C.siding : C.track;
    ctx.lineWidth = Math.max(1.2 * r.dpr, Math.min(4 * r.dpr, 1.2 * z));
    ctx.beginPath();
    r.mp.get(e.id).forEach(([x, y], i) => { const [sx, sy] = r.toScreen(x, y); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
    ctx.stroke();
  }
  // Trains: their bodies along the track.
  if (st) {
    const cat = { ...CAT_COLORS, ...(r.opts.catColors || {}) };
    for (const tr of st.trains) {
      ctx.strokeStyle = cat[tr.cat] || '#555';
      ctx.lineWidth = Math.max(3 * r.dpr, Math.min(9 * r.dpr, 3.2 * z));
      ctx.lineCap = 'butt';
      let rem = tr.len; let k = tr.hi; let hi = tr.ho;
      while (rem > 0 && k >= 0) {
        const s = tr.path[k]; const e = net.E.get(s.e);
        if (!e.virtual) {
          const lo = Math.max(0, hi - rem);
          const f0 = s.d === 1 ? lo / e.len : 1 - lo / e.len; const f1 = s.d === 1 ? hi / e.len : 1 - hi / e.len;
          const N = 6; ctx.beginPath();
          for (let i = 0; i <= N; i++) { const p = r.at(s.e, f0 + (f1 - f0) * i / N); const [sx, sy] = r.toScreen(p[0], p[1]); if (i) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); }
          ctx.stroke();
        }
        rem -= hi; k--;
        if (k >= 0) hi = net.E.get(tr.path[k].e).len;
      }
    }
    drawTrainTags(r, ctx, st, ui);
  }
  // Platform numbers.
  ctx.fillStyle = C.text; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `600 ${Math.max(9 * r.dpr, Math.min(16 * r.dpr, 3 * z))}px ui-sans-serif, system-ui, sans-serif`;
  if (z > 0.3) for (const p of net.platforms) {
    const mid = p.edges[Math.floor(p.edges.length / 2)];
    const q = r.at(mid, 0.5); if (!q) continue;
    const [sx, sy] = r.toScreen(q[0], q[1]);
    ctx.fillText(String(p.ref), sx, sy - 6 * r.dpr);
  }
  // Credit, always.
  const credit = r.opts.credit || '© OpenStreetMap contributors';
  ctx.font = `${11 * r.dpr}px ui-sans-serif, system-ui, sans-serif`;
  const tw = ctx.measureText(credit).width;
  ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.fillRect(W - tw - 12 * r.dpr, H - 18 * r.dpr, tw + 12 * r.dpr, 18 * r.dpr);
  ctx.fillStyle = '#333'; ctx.textAlign = 'right'; ctx.fillText(credit, W - 6 * r.dpr, H - 9 * r.dpr);
  void ui;
}
