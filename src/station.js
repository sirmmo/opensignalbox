// The station view: a living, bird's-eye picture of the station the player runs, drawn from its
// real geometry (OpenStreetMap, the bundle's scene: see scene.js) in the engine's own style, with
// no third-party tiles: the tracks on their ballast with sleepers and rails at close range, the
// points, the platforms with their numbers, the canopies and train sheds, the station buildings
// and the city around them, the roads and the square in front, faintly; the levels below ground as
// cutaway bands beside the station. On it: the trains, of their real types and lengths (consist.js)
// and in their liveries, gliding along the real track between the simulation's seconds; their
// doors open at the platforms, head and tail lights; the signals at their real places with their
// aspects; the routes set, glowing along the track; the crowds (crowd.js) filling the platforms
// before a departure, pouring off an arrival, streaming to a new platform; the guard with the
// disc; day and night from the shift's clock; fog.
//
//   const view = createStationView(canvas, net, { liveries, text, credit, consist })
//   view.draw(st, ui)       ui: { origin, dests, blink, selected, frac (0..1 of the next second),
//                                 light (1 day .. 0 night), fog (0..1), crowd (bool), names }
//   view.fit(), zoomAt(f, x, y), pan(dx, dy), hit(x, y, ui, st), centreOn(vertex), resize()
//
// Rendering never touches the shift's state. The static picture (ground, buildings, tracks,
// platforms; the roofs; the lamps) is drawn once into offscreen canvases for the view and reused
// while the player pans; trains and people are drawn in batches; the detail follows the zoom.
import { aspect } from './interlocking.js';
import { consist as makeConsist, typeOf, LIVERIES, hash } from './consist.js';
import { createCrowd, platformGeometry, onPlatform } from './crowd.js';

const C = {
  ground: '#d9d3c0', ground2: '#d2cbb5', railLand: '#c9c0a6', square: '#e6e0d0', squareEdge: '#cfc6b1', road: '#ece7da', roadCase: '#c4bba4',
  building: '#cfc3ac', buildingEdge: '#ad9f86', buildingTop: '#d8ccb5', shadow: 'rgba(60,50,35,0.18)', station: '#e3cfa6', stationEdge: '#a8885a', stationRidge: '#c9ad7c',
  part: '#d6c4a2', ballast: '#9c9486', ballastEdge: '#8a8274', sleeper: '#5f554a', rail: '#4a4c50', railHi: '#8d9196', railFar: '#4b4943',
  platform: '#e4e0d6', platformEdge: '#b3ab99', yellow: '#f2c230', sign: '#1d3f78', signText: '#ffffff', roof: 'rgba(196,214,226,0.34)', roofEdge: 'rgba(90,110,125,0.55)', roofRib: 'rgba(90,110,125,0.30)',
  shelter: 'rgba(120,130,140,0.55)', under: '#2a2420', underEdge: '#5a4c40', underText: '#e9dcc4', cut: '#3a332c', tunnel: 'rgba(60,55,50,0.55)',
  route: 'rgba(242,200,75,0.55)', clear: 'rgba(95,224,138,0.55)', occ: 'rgba(255,77,61,0.25)', label: '#3a362e',
};
const GLASS = 0.34;
const SKY = [[1, [255, 255, 255]], [0.62, [250, 222, 190]], [0.3, [168, 150, 178]], [0, [78, 90, 140]]];
/** The multiply colour of the light level (1 day .. 0 night). */
export function sky(light) {
  for (let i = 1; i < SKY.length; i++) {
    const [l0, c0] = SKY[i - 1]; const [l1, c1] = SKY[i];
    if (light >= l1) { const t = (light - l1) / (l0 - l1); return c0.map((v, k) => Math.round(c1[k] + (v - c1[k]) * t)); }
  }
  return SKY[SKY.length - 1][1];
}

/** A station view on a canvas, for a network (network.js) whose bundle has a scene. */
export function createStationView(canvas, net, opts = {}) {
  const b = net.bundle;
  const sc = b.scene || fallbackScene(b);
  const ang = sc.angle ?? b.schematic?.angle ?? 0;
  const ca = Math.cos(ang); const sa = Math.sin(ang);
  const r = { canvas, net, opts, cam: { u: 0, v: 0, z: 1 }, orient: 0, dpr: 1, mode: 'station' };
  const shiftOf = new Map();
  for (const L of sc.levels || []) for (const id of L.edges) shiftOf.set(id, L.shift);
  const lvShift = new Map((sc.levels || []).map((L) => [L.layer, L.shift]));
  // World polylines of the edges (the lower levels moved to their bands).
  const wp = new Map();
  for (const e of net.E.values()) {
    const sh = shiftOf.get(e.id);
    wp.set(e.id, sh ? e.pts.map(([x, y]) => [x + sh[0], y + sh[1]]) : e.pts);
  }
  r.wp = wp;
  const underground = (() => {
    const pe = net.platforms.flatMap((p) => p.edges).filter((id) => !shiftOf.has(id)).map((id) => net.E.get(id));
    return pe.length > 0 && pe.every((e) => e.tunnel || (e.layer || 0) < 0);
  })();
  const covered = new Set(sc.covered || []);
  // Platforms as places to stand (and to draw their edges and signs on).
  const geo = platformGeometry(net, { shift: (id) => shiftOf.get(id) });
  for (const P of geo.values()) {
    const k = platformSide(P, sc, lvShift);
    P.side = k.side;
    // The strip people stand on: from a little in from the edge to the far side of the area.
    if (k.far && k.far < 16) { P.w0 = Math.max(1.9, Math.min(3, k.near + 0.5)); P.w1 = Math.max(P.w0 + 1, Math.min(11, k.far - 0.7)); }
  }
  r.geo = geo;
  const crowd = createCrowd(net, {
    geo,
    doors: (tr) => trainDoors(r, tr),
    level: opts.crowdLevel,
  });
  r.crowd = crowd;

  // ---- Camera --------------------------------------------------------------------------------
  const toAxis = (x, y) => [x * ca + y * sa, -x * sa + y * ca];
  const fromAxis = (u, v) => [u * ca - v * sa, u * sa + v * ca];
  // The world -> device pixels transform (an affine matrix), for a camera.
  const matrix = (cam, W, H, orient) => {
    const z = cam.z;
    if (orient === 0) return [z * ca, z * sa, z * sa, -z * ca, -z * cam.u + W / 2, z * cam.v + H / 2];
    return [-z * sa, z * ca, z * ca, z * sa, -z * cam.v + W / 2, -z * cam.u + H / 2];
  };
  r.matrix = () => matrix(r.cam, canvas.width, canvas.height, r.orient);
  r.toScreen = (x, y) => { const m = r.matrix(); return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; };
  r.toWorld = (X, Y) => {
    const [a, bb, c, d, e, f] = r.matrix(); const det = a * d - bb * c;
    const x = X - e; const y = Y - f;
    return [(d * x - c * y) / det, (-bb * x + a * y) / det];
  };
  r.resize = () => {
    const dpr = window.devicePixelRatio || 1;
    const W = Math.round(canvas.clientWidth * dpr); const H = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; r.dirty = true; }
    r.dpr = dpr;
    const o = H > W * 1.15 ? 1 : 0;
    if (o !== r.orient) { r.orient = o; r.dirty = true; }
  };
  r.bounds = () => {
    // The platforms and a margin around them (and the bands of the lower levels).
    // (The platforms of the lower levels are in their bands already: the bands' long approach
    // tunnels are left to panning.)
    let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
    for (const P of geo.values()) for (const [x, y] of P.pts) { const [u, v] = toAxis(x, y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    for (const L of sc.levels || []) { v0 = Math.min(v0, L.band[1] + 20); v1 = Math.max(v1, L.band[3] - 20); }
    if (!Number.isFinite(u0)) { u0 = -300; u1 = 300; v0 = -100; v1 = 100; }
    const mu = Math.max(60, (u1 - u0) * 0.08); const mv = 30;
    return [u0 - mu, v0 - mv, u1 + mu, v1 + mv];
  };
  r.fit = (pad = 20) => {
    r.resize();
    const [u0, v0, u1, v1] = r.bounds();
    const W = canvas.width; const H = canvas.height; const p = pad * r.dpr;
    const [w, h] = r.orient === 0 ? [u1 - u0, v1 - v0] : [v1 - v0, u1 - u0];
    const z = Math.min((W - 2 * p) / Math.max(1, w), (H - 2 * p) / Math.max(1, h));
    r.cam = { u: (u0 + u1) / 2, v: (v0 + v1) / 2, z: Math.max(0.05, z) };
    r.minZ = r.cam.z * 0.5;
    r.touched = performance.now();
  };
  r.zoomAt = (f, cssX, cssY) => {
    const X = cssX * r.dpr; const Y = cssY * r.dpr;
    const [wx, wy] = r.toWorld(X, Y);
    r.cam.z = Math.max(r.minZ || 0.05, Math.min(40 * r.dpr, r.cam.z * f));
    const [nx, ny] = r.toWorld(X, Y);
    const [du, dv] = toAxis(wx - nx, wy - ny);
    r.cam.u += du; r.cam.v += dv;
    r.touched = performance.now();
  };
  r.pan = (dx, dy) => {
    const X = dx * r.dpr; const Y = dy * r.dpr;
    if (r.orient === 0) { r.cam.u -= X / r.cam.z; r.cam.v += Y / r.cam.z; } else { r.cam.v -= X / r.cam.z; r.cam.u -= Y / r.cam.z; }
    r.touched = performance.now();
  };
  r.centreOn = (x, y, z) => { const [u, v] = toAxis(x, y); r.cam.u = u; r.cam.v = v; if (z) r.cam.z = Math.max(r.cam.z, z * r.dpr); r.touched = performance.now(); };
  r.vpos = (vid) => { const v = net.V.get(vid); if (!v) return null; const sh = v.legs.map((id) => shiftOf.get(id)).find(Boolean); return sh ? [v.x + sh[0], v.y + sh[1]] : [v.x, v.y]; };
  r.setMode = () => r.fit();
  r.scale = () => r.cam.z / r.dpr;

  // ---- Static layers ---------------------------------------------------------------------------
  const layers = { ground: null, roofs: null, lamps: null, cam: null };
  const off = () => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas'));
  function renderLayers() {
    const W = canvas.width; const H = canvas.height;
    const M = Math.round(Math.max(W, H) * 0.3);
    const cw = W + 2 * M; const ch = H + 2 * M;
    for (const k of ['ground', 'roofs', 'lamps']) {
      if (!layers[k]) layers[k] = off();
      if (layers[k].width !== cw || layers[k].height !== ch) { layers[k].width = cw; layers[k].height = ch; }
    }
    const cam = { ...r.cam };
    const m = matrix(cam, cw, ch, r.orient);
    layers.cam = { cam, orient: r.orient, cw, ch, m, W, H };
    const zc = cam.z / r.dpr;   // CSS pixels per metre
    drawGround(layers.ground.getContext('2d'), m, zc, cw, ch);
    drawRoofs(layers.roofs.getContext('2d'), m, zc, cw, ch);
    drawLamps(layers.lamps.getContext('2d'), m, zc, cw, ch);
    r.dirty = false;
    r.layerTime = performance.now();
  }
  r.renderLayers = renderLayers;
  // Where the cached layers go on screen now: their top-left corner and their scale.
  function placeLayers() {
    const L = layers.cam;
    if (!L || L.orient !== r.orient) return null;
    const k = r.cam.z / L.cam.z;
    // The world point at the layer's (0, 0).
    const [a, bb, c, d, e, f] = L.m; const det = a * d - bb * c;
    const wx = (d * (0 - e) - c * (0 - f)) / det; const wy = (-bb * (0 - e) + a * (0 - f)) / det;
    const [X, Y] = r.toScreen(wx, wy);
    return { X, Y, k, w: L.cw * k, h: L.ch * k };
  }
  const needLayers = () => {
    const p = placeLayers();
    if (!p || r.dirty) return true;
    const W = canvas.width; const H = canvas.height;
    const covers = p.X <= 0 && p.Y <= 0 && p.X + p.w >= W && p.Y + p.h >= H;
    if (!covers) return true;
    // Zoomed: redraw at the new scale once the gesture has settled.
    if (Math.abs(p.k - 1) > 0.04 && performance.now() - (r.touched || 0) > 140) return true;
    return false;
  };

  const path = (ctx, pts, close) => {
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (close) ctx.closePath();
  };
  const flatPath = (ctx, f, close, sh) => {
    const dx = sh ? sh[0] : 0; const dy = sh ? sh[1] : 0;
    ctx.moveTo(f[0] + dx, f[1] + dy);
    for (let i = 2; i + 1 < f.length; i += 2) ctx.lineTo(f[i] + dx, f[i + 1] + dy);
    if (close) ctx.closePath();
  };
  const axisRect = (ctx, u0, v0, u1, v1) => {
    const ps = [fromAxis(u0, v0), fromAxis(u1, v0), fromAxis(u1, v1), fromAxis(u0, v1)];
    path(ctx, ps, true);
  };
  // Visible area in world coordinates (axis frame), for culling.
  const viewBox = (m, w, h) => {
    const [a, bb, c, d, e, f] = m; const det = a * d - bb * c;
    const inv = (X, Y) => { const x = X - e; const y = Y - f; return [(d * x - c * y) / det, (-bb * x + a * y) / det]; };
    const cs = [inv(0, 0), inv(w, 0), inv(0, h), inv(w, h)].map(([x, y]) => toAxis(x, y));
    return [Math.min(...cs.map((p) => p[0])), Math.min(...cs.map((p) => p[1])), Math.max(...cs.map((p) => p[0])), Math.max(...cs.map((p) => p[1]))];
  };
  // Precomputed axis-frame bounding boxes, for culling the scene's shapes.
  const bboxOf = (f, sh) => { let u0 = Infinity; let v0 = Infinity; let u1 = -Infinity; let v1 = -Infinity; for (let i = 0; i + 1 < f.length; i += 2) { const [u, v] = toAxis(f[i] + (sh?.[0] || 0), f[i + 1] + (sh?.[1] || 0)); if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; } return [u0, v0, u1, v1]; };
  const items = (list, key = 'p') => (list || []).map((o) => ({ ...o, f: o[key] || o.w, bb: bboxOf(o[key] || o.w, o.lv ? lvShift.get(o.lv) : null), sh: o.lv ? lvShift.get(o.lv) : null }));
  const S = { buildings: items(sc.buildings), roofs: items(sc.roofs), roads: items(sc.roads, 'w'), squares: items(sc.squares), platforms: items(sc.platforms) };
  const edgeBB = new Map();
  for (const [id, pts] of wp) { let u0 = Infinity; let v0 = Infinity; let u1 = -Infinity; let v1 = -Infinity; for (const [x, y] of pts) { const [u, v] = toAxis(x, y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); } edgeBB.set(id, [u0, v0, u1, v1]); }
  const hits = (bb, vb, m = 0) => bb[2] >= vb[0] - m && bb[0] <= vb[2] + m && bb[3] >= vb[1] - m && bb[1] <= vb[3] + m;
  // The track drawn on the ground: the real tracks, and the lines' approaches for a short way.
  const APPROACH = 260;
  const drawnPts = (e) => {
    const p = wp.get(e.id);
    if (!e.virtual) return p;
    const a = e.a === e.portal ? p[0] : p[p.length - 1]; const z = e.a === e.portal ? p[p.length - 1] : p[0];
    const l = Math.hypot(z[0] - a[0], z[1] - a[1]) || 1; const k = Math.min(1, APPROACH / l);
    return [a, [a[0] + (z[0] - a[0]) * k, a[1] + (z[1] - a[1]) * k]];
  };

  function drawGround(ctx, m, zc, w, h) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = underground ? '#cfc8b4' : C.ground; ctx.fillRect(0, 0, w, h);
    ctx.setTransform(...m);
    const vb = viewBox(m, w, h);
    const px = 1 / (zc * r.dpr);   // a device pixel, in metres
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    // Squares and roads, faint.
    ctx.fillStyle = C.square; ctx.strokeStyle = C.squareEdge; ctx.lineWidth = Math.max(px, 0.4);
    for (const o of S.squares) if (hits(o.bb, vb)) { ctx.beginPath(); flatPath(ctx, o.f, true); ctx.fill(); ctx.stroke(); }
    for (const pass of [0, 1]) {
      for (const o of S.roads) {
        if (!hits(o.bb, vb, 20)) continue;
        const wdt = [14, 11, 8, 5][o.c] ?? 5;
        ctx.strokeStyle = pass ? C.road : C.roadCase; ctx.lineWidth = Math.max(pass ? 1.2 * px : 2 * px, wdt + (pass ? 0 : 1.2));
        ctx.beginPath(); flatPath(ctx, o.f, false); ctx.stroke();
      }
    }
    // The railway's land: a broad band under every track.
    ctx.strokeStyle = C.railLand; ctx.lineWidth = 9;
    ctx.beginPath();
    for (const e of net.E.values()) { if (e.tunnel || shiftOf.has(e.id) || (underground && (e.layer || 0) < 0) || !hits(edgeBB.get(e.id), vb, 10)) continue; path(ctx, drawnPts(e), false); }
    ctx.stroke();
    // Buildings: a soft shadow by their height, the footprint, the station buildings warmer.
    const faint = underground ? 0.55 : 1;
    ctx.globalAlpha = faint;
    for (const o of S.buildings) {
      if (!hits(o.bb, vb, 30) || o.lv) continue;
      const hgt = Math.min(24, (o.h || 3) * 1.1);
      ctx.fillStyle = C.shadow; ctx.beginPath(); flatPath(ctx, o.f, true, [hgt * 0.45, -hgt * 0.6]); ctx.fill();
    }
    for (const o of S.buildings) {
      if (!hits(o.bb, vb) || o.lv) continue;
      const st = o.k === 's';
      ctx.fillStyle = st ? C.station : o.k === 'p' ? C.part : C.building; ctx.strokeStyle = st ? C.stationEdge : C.buildingEdge;
      ctx.lineWidth = Math.max(px, st ? 0.6 : 0.35);
      ctx.beginPath(); flatPath(ctx, o.f, true); ctx.fill(); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // A station below ground: the cut through the city, where its tracks and platforms lie.
    if (underground) {
      ctx.strokeStyle = C.cut; ctx.lineWidth = 14; ctx.beginPath();
      for (const e of net.E.values()) { if (shiftOf.has(e.id) || e.virtual || !hits(edgeBB.get(e.id), vb, 10)) continue; path(ctx, wp.get(e.id), false); }
      ctx.stroke();
      ctx.fillStyle = C.cut;
      for (const o of S.platforms) if (!o.lv && o.p && hits(o.bb, vb)) { ctx.beginPath(); flatPath(ctx, o.f, true); ctx.fill(); }
    }
    // The levels below: dark cutaway bands, with where they really lie dashed on the surface.
    for (const L of sc.levels || []) {
      const [u0, v0, u1, v1] = L.band;
      ctx.fillStyle = C.under; ctx.strokeStyle = C.underEdge; ctx.lineWidth = Math.max(px * 2, 1.2);
      ctx.beginPath(); axisRect(ctx, u0, v0, u1, v1); ctx.fill(); ctx.stroke();
      // The ground's section above the band: a band of earth, hatched.
      ctx.fillStyle = '#6b5a48'; ctx.beginPath(); axisRect(ctx, u0, v1 - 6, u1, v1); ctx.fill();
      const [sx, sy] = L.shift; const [su, sv] = toAxis(sx, sy);
      ctx.setLineDash([6, 5]); ctx.strokeStyle = 'rgba(70,55,40,0.28)'; ctx.lineWidth = Math.max(px * 1.2, 0.5);
      ctx.beginPath(); axisRect(ctx, u0 + 40 - su, v0 + 30 - sv, u1 - 40 - su, v1 - 30 - sv); ctx.stroke();
      ctx.setLineDash([]);
    }
    // Tracks: the ballast, the sleepers and the rails (close up), or a line (far out).
    const tracks = [...net.E.values()].filter((e) => hits(edgeBB.get(e.id), vb, 6));
    const tun = tracks.filter((e) => e.tunnel && !shiftOf.has(e.id) && !underground && !e.virtual);
    const open = tracks.filter((e) => !tun.includes(e));
    if (tun.length) {
      ctx.setLineDash([3, 2]); ctx.strokeStyle = C.tunnel; ctx.lineWidth = Math.max(px * 1.5, 1.6);
      ctx.beginPath(); for (const e of tun) path(ctx, wp.get(e.id), false); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.lineCap = 'butt';
    ctx.strokeStyle = C.ballastEdge; ctx.lineWidth = 3.9; ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
    ctx.strokeStyle = C.ballast; ctx.lineWidth = 3.4; ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
    if (zc >= 3.2) {
      ctx.strokeStyle = C.sleeper; ctx.lineWidth = 2.6; ctx.setLineDash([0.26, 0.4]);
      ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = C.rail; ctx.lineWidth = 1.62; ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
      ctx.strokeStyle = C.ballast; ctx.lineWidth = 1.36; ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
      ctx.strokeStyle = C.sleeper; ctx.lineWidth = 1.36; ctx.setLineDash([0.26, 0.4]);
      ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
      ctx.setLineDash([]);
      if (zc >= 7) {
        ctx.strokeStyle = 'rgba(200,205,210,0.35)'; ctx.lineWidth = 1.5; ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
        ctx.strokeStyle = C.ballast; ctx.lineWidth = 1.44; ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
        ctx.strokeStyle = C.sleeper; ctx.lineWidth = 1.44; ctx.setLineDash([0.26, 0.4]); ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke(); ctx.setLineDash([]);
      }
    } else {
      ctx.strokeStyle = C.railFar; ctx.lineWidth = Math.max(px * 1.2, Math.min(1.6, 1.2 * px * 2)); ctx.beginPath(); for (const e of open) path(ctx, drawnPts(e), false); ctx.stroke();
    }
    // Buffer stops.
    ctx.fillStyle = '#b8462e';
    for (const v of net.V.values()) {
      if (!v.buffer) continue;
      const p = r.vpos(v.id); const e = net.E.get(v.legs[0]); if (!p || !e) continue;
      const q = (e.a === v.id ? wp.get(e.id)[1] : wp.get(e.id)[wp.get(e.id).length - 2]) || p;
      const dx = q[0] - p[0]; const dy = q[1] - p[1]; const l = Math.hypot(dx, dy) || 1;
      const nx = -dy / l; const ny = dx / l;
      ctx.beginPath(); ctx.moveTo(p[0] + nx * 1.9, p[1] + ny * 1.9); ctx.lineTo(p[0] - nx * 1.9, p[1] - ny * 1.9);
      ctx.lineTo(p[0] - nx * 1.9 + dx / l * 0.9, p[1] - ny * 1.9 + dy / l * 0.9); ctx.lineTo(p[0] + nx * 1.9 + dx / l * 0.9, p[1] + ny * 1.9 + dy / l * 0.9); ctx.fill();
    }
    // Platforms: their areas (or a strip along the ones mapped as a line), the yellow line.
    ctx.lineCap = 'round';
    for (const o of S.platforms) {
      if (!hits(o.bb, vb, 4)) continue;
      ctx.fillStyle = C.platform; ctx.strokeStyle = C.platformEdge;
      if (o.p) { ctx.beginPath(); flatPath(ctx, o.f, true, o.sh); ctx.fill(); ctx.lineWidth = Math.max(px, 0.3); ctx.stroke(); } else {
        ctx.strokeStyle = C.platformEdge; ctx.lineWidth = 5.4; ctx.beginPath(); flatPath(ctx, o.f, false, o.sh); ctx.stroke();
        ctx.strokeStyle = C.platform; ctx.lineWidth = 5; ctx.beginPath(); flatPath(ctx, o.f, false, o.sh); ctx.stroke();
      }
    }
    // Platforms the scene has no area for: a strip along the track, on the platform's side.
    for (const P of geo.values()) {
      if (S.platforms.some((o) => String(o.ref || '').split(';').includes(P.ref))) continue;
      const pts = P.cum.map((s) => onPlatform(P, s, 4.1));
      ctx.strokeStyle = C.platform; ctx.lineWidth = 5; ctx.beginPath(); path(ctx, pts, false); ctx.stroke();
    }
    if (zc >= 1.4) {
      ctx.strokeStyle = C.yellow; ctx.lineWidth = Math.max(px, 0.18); ctx.lineCap = 'butt';
      ctx.beginPath(); for (const P of geo.values()) path(ctx, P.cum.map((s) => onPlatform(P, s, 2.35)), false); ctx.stroke();
      // Stop boards where trains halt, at both ends.
      ctx.fillStyle = '#20242a';
      for (const P of geo.values()) for (const s of [8, P.len - 8]) { const p = onPlatform(P, s, 2.05); ctx.beginPath(); ctx.arc(p[0], p[1], 0.32, 0, Math.PI * 2); ctx.fill(); }
    }
    // Station names on their buildings, platform numbers on their signs: screen space.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const toS = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const fs = Math.max(10, Math.min(15, 2.2 * zc)) * r.dpr;
    if (zc > 0.35) {
      ctx.font = `700 ${fs}px ${opts.font || 'ui-sans-serif, system-ui, sans-serif'}`;
      for (const P of geo.values()) {
        const marks = P.len > 160 && zc > 0.9 ? [0.18, 0.5, 0.82] : [0.5];
        for (const f of marks) {
          const [x, y] = toS(...onPlatform(P, P.len * f, 3.6));
          if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;
          const tw = Math.max(fs * 1.25, ctx.measureText(P.ref).width + fs * 0.6); const th = fs * 1.3;
          ctx.fillStyle = C.sign; ctx.fillRect(x - tw / 2, y - th / 2, tw, th);
          ctx.fillStyle = C.signText; ctx.fillText(P.ref, x, y + 0.5 * r.dpr);
        }
      }
    }
    for (const o of S.buildings) {
      if (o.k !== 's' || !o.n || !hits(o.bb, vb) || zc < 0.5) continue;
      const cx = (o.bb[0] + o.bb[2]) / 2; const cy = (o.bb[1] + o.bb[3]) / 2;
      const [x, y] = toS(...fromAxis(cx, cy));
      ctx.font = `600 ${fs * 0.95}px ${opts.font || 'ui-sans-serif, system-ui, sans-serif'}`;
      ctx.fillStyle = 'rgba(80,60,35,0.75)'; ctx.fillText(o.n.toUpperCase(), x, y);
    }
    for (const L of sc.levels || []) {
      const [u0, , , v1] = L.band;
      const [x, y] = toS(...fromAxis(u0 + 6, v1 - 12));
      ctx.font = `700 ${fs}px ${opts.font || 'ui-sans-serif, system-ui, sans-serif'}`;
      ctx.textAlign = r.orient === 0 ? 'left' : 'center';
      ctx.fillStyle = C.underText;
      const label = opts.levelLabel ? opts.levelLabel(L) : `${L.layer}`;
      ctx.fillText(label, x + 8 * r.dpr, y + fs);
      ctx.textAlign = 'center';
    }
  }

  function drawRoofs(ctx, m, zc, w, h) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h);
    ctx.setTransform(...m);
    const vb = viewBox(m, w, h);
    const px = 1 / (zc * r.dpr);
    for (const o of S.roofs) {
      if (!hits(o.bb, vb, 4) || (o.lv && !o.sh)) continue;
      const small = o.k === 'h';
      ctx.fillStyle = small ? C.shelter : C.roof; ctx.strokeStyle = C.roofEdge; ctx.lineWidth = Math.max(px, 0.25);
      ctx.beginPath(); flatPath(ctx, o.f, true, o.sh); ctx.fill(); ctx.stroke();
      if (small || zc < 1.2) continue;
      // The ribs of a train shed or a canopy, across the station's axis.
      ctx.save(); ctx.beginPath(); flatPath(ctx, o.f, true, o.sh); ctx.clip();
      ctx.strokeStyle = C.roofRib; ctx.lineWidth = Math.max(px, 0.18); ctx.beginPath();
      const [u0, v0, u1, v1] = o.bb; const step = o.rs === 'flat' ? 9 : 6;
      for (let u = Math.ceil(u0 / step) * step; u <= u1; u += step) { const a = fromAxis(u, v0); const bq = fromAxis(u, v1); ctx.moveTo(a[0], a[1]); ctx.lineTo(bq[0], bq[1]); }
      ctx.stroke(); ctx.restore();
    }
  }

  const glow = (() => {
    const g = off(); g.width = g.height = 64;
    const x = g.getContext('2d');
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,240,200,1)'); gr.addColorStop(0.12, 'rgba(255,224,170,0.7)'); gr.addColorStop(0.4, 'rgba(255,205,140,0.18)'); gr.addColorStop(1, 'rgba(255,200,120,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    return g;
  })();
  r.glow = glow;
  function drawLamps(ctx, m, zc, w, h) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, w, h);
    const toS = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const k = zc * r.dpr;
    // The platforms lit: a warm pool over each, and a row of lamps; the station buildings'
    // windows; the street lamps.
    ctx.setTransform(...m);
    ctx.fillStyle = 'rgba(255,214,150,0.30)'; ctx.strokeStyle = 'rgba(255,214,150,0.30)';
    for (const o of S.platforms) {
      if (o.p) { ctx.beginPath(); flatPath(ctx, o.f, true, o.sh); ctx.fill(); } else { ctx.lineWidth = 5; ctx.beginPath(); flatPath(ctx, o.f, false, o.sh); ctx.stroke(); }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 0.55;
    for (const P of geo.values()) {
      for (let s = 8; s < P.len; s += 20) {
        const [x, y] = toS(...onPlatform(P, s, (P.w0 + P.w1) / 2));
        if (x < -50 || y < -50 || x > w + 50 || y > h + 50) continue;
        const R = Math.max(2.5, 4.5 * k);
        ctx.drawImage(glow, x - R, y - R, 2 * R, 2 * R);
      }
    }
    ctx.globalAlpha = 0.22;
    for (const o of S.roads) {
      if (o.c > 2) continue;
      let acc = 0;
      for (let i = 2; i + 1 < o.f.length; i += 2) {
        const l = Math.hypot(o.f[i] - o.f[i - 2], o.f[i + 1] - o.f[i - 1]);
        for (let s = (30 - acc % 30); s < l; s += 30) {
          const t = s / l; const [x, y] = toS(o.f[i - 2] + (o.f[i] - o.f[i - 2]) * t, o.f[i - 1] + (o.f[i + 1] - o.f[i - 1]) * t);
          if (x < -40 || y < -40 || x > w + 40 || y > h + 40) continue;
          const R = Math.max(3, 6 * k); ctx.drawImage(glow, x - R, y - R, 2 * R, 2 * R);
        }
        acc += l;
      }
    }
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = 'rgba(255,214,140,0.9)';
    if (zc > 0.6) for (const o of S.buildings) {
      if (o.lv) continue;
      const n = Math.min(8, Math.round((o.bb[2] - o.bb[0]) * (o.bb[3] - o.bb[1]) / 600));
      const hh = hash(String(o.f[0]) + String(o.f[1]));
      for (let i = 0; i < n; i++) {
        if (((hh >>> (i % 24)) & 3) === 0) continue;
        const u = o.bb[0] + ((hh * (i + 3)) % 997) / 997 * (o.bb[2] - o.bb[0]);
        const v = o.bb[1] + ((hh * (i + 7)) % 991) / 991 * (o.bb[3] - o.bb[1]);
        const [x, y] = toS(...fromAxis(u, v));
        if (x < 0 || y < 0 || x > w || y > h) continue;
        ctx.fillRect(x - 1.2 * k, y - 0.8 * k, 2.4 * k, 1.6 * k);
      }
    }
    ctx.globalAlpha = 1;
  }

  // ---- Trains ------------------------------------------------------------------------------------
  const smooth = new Map();   // train id -> { step, ho, t, lag0 }
  const consists = new Map();
  const consistOf = (tr, row) => {
    const key = `${tr.id}|${tr.len}`;
    if (!consists.has(key)) {
      const type = opts.typeOf ? opts.typeOf(tr, row) : typeOf(tr.cat, row?.brand, row?.route, tr.num, row?.dest);
      consists.set(key, makeConsist(type, tr.len));
    }
    return consists.get(key);
  };
  r.consistOf = consistOf;
  // How far behind its true head a train is drawn: the distance it ran in the last second, less
  // the share of the next second already gone (frac), so it glides between the simulation's steps.
  function lagOf(tr, st, frac) {
    let m = smooth.get(tr.id);
    const step = tr.path[tr.hi];
    if (!m || m.t > st.t) { m = { step, ho: tr.ho, t: st.t, moved: 0, dt: 1 }; smooth.set(tr.id, m); return 0; }
    if (m.t !== st.t) {
      const k = tr.path.indexOf(m.step);
      let moved = 0;
      if (k >= 0 && k <= tr.hi) { for (let i = k; i < tr.hi; i++) moved += net.E.get(tr.path[i].e).len; moved += tr.ho - m.ho; }
      m.moved = Math.max(0, Math.min(120, moved)); m.dt = st.t - m.t; m.step = step; m.ho = tr.ho; m.t = st.t;
    }
    return m.moved * Math.max(0, 1 - frac) / Math.max(1, m.dt);
  }
  // A train's line: points along its path from the drawn head back past its tail.
  function trainLine(tr, lag) {
    const pts = []; const ds = [];
    // From the head backwards, step by step, in simulation metres.
    let k = tr.hi; let hi = tr.ho; let acc = 0; const need = lag + tr.len + 2;
    while (k >= 0 && acc < need) {
      const s = tr.path[k]; const e = net.E.get(s.e); const p = wp.get(s.e);
      // Points of the edge in the direction of travel, with their simulation distance along it.
      const seq = s.d === 1 ? p : [...p].reverse();
      const cum = [0]; for (let i = 1; i < seq.length; i++) cum.push(cum[i - 1] + Math.hypot(seq[i][0] - seq[i - 1][0], seq[i][1] - seq[i - 1][1]));
      const G = cum[cum.length - 1] || 1; const L = e.len || 1;
      const at = (d) => { const g = d / L * G; let i = 1; while (i < cum.length - 1 && cum[i] < g) i++; const t = (g - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [seq[i - 1][0] + (seq[i][0] - seq[i - 1][0]) * t, seq[i - 1][1] + (seq[i][1] - seq[i - 1][1]) * t]; };
      pts.push(at(hi)); ds.push(acc);
      for (let i = cum.length - 2; i >= 1; i--) { const d = cum[i] / G * L; if (d < hi) { pts.push(seq[i]); ds.push(acc + hi - d); } }
      acc += hi; k--;
      if (k >= 0) hi = net.E.get(tr.path[k].e).len;
      else { pts.push(at(0)); ds.push(acc); }
    }
    return { pts, ds };
  }
  const pointAt = (line, d) => {
    const { pts, ds } = line;
    if (d <= 0) return pts[0];
    for (let i = 1; i < ds.length; i++) if (ds[i] >= d) { const t = (d - ds[i - 1]) / ((ds[i] - ds[i - 1]) || 1); return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]; }
    return pts[pts.length - 1];
  };
  // Each car: its centre, its heading, from points under its two bogies.
  function carsOf(tr, row, lag) {
    const cs = consistOf(tr, row);
    const line = trainLine(tr, lag);
    return cs.cars.map((c) => {
      const f = pointAt(line, lag + c.from + c.len * 0.15); const bk = pointAt(line, lag + c.from + c.len * 0.85);
      const dx = f[0] - bk[0]; const dy = f[1] - bk[1]; const l = Math.hypot(dx, dy) || 1;
      return { ...c, x: (f[0] + bk[0]) / 2, y: (f[1] + bk[1]) / 2, ux: dx / l, uy: dy / l };
    });
  }
  r.carsOf = carsOf;
  function trainDoors(view, tr) {
    const row = view.st?.tt.find((x) => x.id === tr.tt);
    const out = [];
    for (const c of carsOf(tr, row, 0)) {
      if (c.kind === 'loco' || c.kind === 'wagon') continue;
      for (const f of c.len > 22 ? [0.22, 0.78] : [0.5]) { const d = (0.5 - f) * c.len; out.push([c.x + c.ux * d, c.y + c.uy * d]); }
    }
    return out;
  }

  function drawTrain(ctx, m, tr, row, lag, zc, st, ui) {
    const cs = consistOf(tr, row);
    const cars = carsOf(tr, row, lag);
    const lv = { ...(LIVERIES[tr.cat] || LIVERIES.REG), ...(opts.liveries ? opts.liveries(tr, row) || {} : {}) };
    const width = cs.flat ? 3.05 : 2.9;
    const P = tr.plat !== null && tr.plat !== undefined ? geo.get(String(tr.plat)) : null;
    const doorsOpen = P && tr.state === 'dwell';
    const detail = zc >= 2.4;
    cars.forEach((c, i) => {
      const L = c.len - 0.7; const hw = (c.decks === 2 ? width + 0.1 : width) / 2;
      ctx.setTransform(m[0] * c.ux + m[2] * c.uy, m[1] * c.ux + m[3] * c.uy, m[0] * -c.uy + m[2] * c.ux, m[1] * -c.uy + m[3] * c.ux, m[0] * c.x + m[2] * c.y + m[4], m[1] * c.x + m[3] * c.y + m[5]);
      // Local frame: +x forwards (towards the head), +y to the left.
      const front = i === 0; const back = i === cars.length - 1;
      const isLoco = c.kind === 'loco'; const isWagon = c.kind === 'wagon';
      ctx.fillStyle = isLoco ? (lv.loco || lv.stripe) : isWagon ? (i % 3 === 1 ? (lv.wagon2 || lv.body) : lv.body) : lv.body;
      ctx.beginPath();
      const nose = (front || back) && c.kind === 'power' && cs.nose ? cs.nose * L : 0.25;
      const nf = front ? nose : 0.25; const nb = back ? nose : 0.25;
      ctx.moveTo(-L / 2 + nb, -hw); ctx.lineTo(L / 2 - nf, -hw);
      ctx.quadraticCurveTo(L / 2, -hw, L / 2, 0); ctx.quadraticCurveTo(L / 2, hw, L / 2 - nf, hw);
      ctx.lineTo(-L / 2 + nb, hw); ctx.quadraticCurveTo(-L / 2, hw, -L / 2, 0); ctx.quadraticCurveTo(-L / 2, -hw, -L / 2 + nb, -hw);
      ctx.fill();
      if (!detail) return;
      if (isWagon) {
        ctx.fillStyle = lv.roof || 'rgba(0,0,0,0.2)'; ctx.fillRect(-L / 2 + 0.6, -hw + 0.35, L - 1.2, 2 * hw - 0.7);
        ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 0.12; ctx.beginPath();
        for (let x = -L / 2 + 2; x < L / 2 - 1; x += 2.2) { ctx.moveTo(x, -hw + 0.4); ctx.lineTo(x, hw - 0.4); }
        ctx.stroke();
        return;
      }
      // Roof, stripe, windows; the nose's colour; a pantograph.
      ctx.fillStyle = lv.roof || '#999'; ctx.fillRect(-L / 2 + nb + 0.4, -hw * 0.42, L - nb - nf - 0.8, hw * 0.84);
      if (lv.stripe && !isLoco) { ctx.fillStyle = lv.stripe; ctx.fillRect(-L / 2 + nb, hw - 0.42, L - nb - nf, 0.3); ctx.fillRect(-L / 2 + nb, -hw + 0.12, L - nb - nf, 0.3); }
      if (lv.band) { ctx.fillStyle = lv.band; ctx.fillRect(-L / 2 + 0.3, -0.35, L - 0.6, 0.7); }
      if (zc >= 5 && !isLoco) {
        ctx.fillStyle = lv.window || 'rgba(30,40,50,0.75)';
        for (let x = -L / 2 + nb + 1.2; x < L / 2 - nf - 1.6; x += 1.9) { ctx.fillRect(x, hw - 0.58, 1.3, 0.16); ctx.fillRect(x, -hw + 0.42, 1.3, 0.16); }
      }
      if ((front || back) && lv.nose && c.kind !== 'car') { ctx.fillStyle = lv.nose; if (front) ctx.fillRect(L / 2 - nf - 0.2, -hw + 0.3, nf * 0.8 + 0.2, 2 * hw - 0.6); if (back) ctx.fillRect(-L / 2 + nb * 0.2, -hw + 0.3, nb * 0.8 + 0.2, 2 * hw - 0.6); }
      if ((front && c.kind !== 'car') || (back && c.kind === 'cab')) {
        ctx.fillStyle = 'rgba(20,28,36,0.85)';
        const x = front ? L / 2 - Math.max(0.9, nf * 0.85) : -L / 2 + Math.max(0.5, nb * 0.3);
        ctx.fillRect(x, -hw + 0.45, 0.55, 2 * hw - 0.9);
      }
      if (cs.pan && (c.kind === 'power' || c.kind === 'loco') && (c.decks === 1 || isLoco)) {
        ctx.strokeStyle = '#2b2d30'; ctx.lineWidth = 0.12; ctx.beginPath();
        const x = front ? -L / 4 : L / 4; ctx.moveTo(x - 1.2, 0); ctx.lineTo(x, -0.8); ctx.lineTo(x + 1.2, 0); ctx.lineTo(x, 0.8); ctx.closePath(); ctx.stroke();
      }
      // Doors open at the platform, lit, on the platform's side.
      if (doorsOpen && c.kind !== 'loco') {
        const side = platformSideOfCar(P, c);
        ctx.fillStyle = '#ffe6a6';
        for (const f of c.len > 22 ? [0.22, 0.78] : [0.5]) { const x = (0.5 - f) * c.len; ctx.fillRect(x - 0.65, side > 0 ? hw - 0.05 : -hw - 0.3, 1.3, 0.35); }
      }
    });
    // Lights: white at the head, red at the tail (the head is the first car's front).
    const h = cars[0]; const t = cars[cars.length - 1];
    if (h && zc >= 1.2) {
      ctx.setTransform(...m);
      const hl = [h.x + h.ux * (h.len / 2 - 0.4), h.y + h.uy * (h.len / 2 - 0.4)];
      const tl = [t.x - t.ux * (t.len / 2 - 0.4), t.y - t.uy * (t.len / 2 - 0.4)];
      const nx = -h.uy; const ny = h.ux; const tx = -t.uy; const ty = t.ux;
      ctx.fillStyle = '#fffbe6';
      for (const s of [-0.9, 0.9]) { ctx.beginPath(); ctx.arc(hl[0] + nx * s, hl[1] + ny * s, 0.26, 0, Math.PI * 2); ctx.fill(); }
      ctx.fillStyle = '#ff3a2a';
      for (const s of [-0.9, 0.9]) { ctx.beginPath(); ctx.arc(tl[0] + tx * s, tl[1] + ty * s, 0.24, 0, Math.PI * 2); ctx.fill(); }
    }
    // Selected: a ring around it.
    if (ui.selected === tr.id) {
      ctx.setTransform(...m);
      ctx.strokeStyle = '#ffd34a'; ctx.lineWidth = Math.max(0.7, 2.5 / zc); ctx.setLineDash([2, 1.2]);
      ctx.beginPath();
      const line = trainLine(tr, lag);
      for (let d = lag; d <= lag + tr.len; d += 4) { const p = pointAt(line, d); if (d === lag) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); }
      ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(255,211,74,0.35)'; ctx.stroke(); ctx.setLineDash([]);
    }
    return cars;
  }
  const platformSideOfCar = (P, c) => {
    // Which side of the car (+1 left of its heading) the platform is.
    const s = P.cum.length ? P.len / 2 : 0;
    const a = onPlatform(P, s, 0); const bq = onPlatform(P, s, 4);
    const vx = bq[0] - a[0]; const vy = bq[1] - a[1];
    return vx * -c.uy + vy * c.ux > 0 ? 1 : -1;
  };

  // ---- Signals ---------------------------------------------------------------------------------
  const sigPos = new Map();
  const runSide = b.running === 'right' ? -1 : 1;   // signals on the left of left-hand running lines
  for (const s of net.signals) {
    const p = r.vpos(s.v); const e = net.E.get(s.toward);
    if (!p || !e) continue;
    const pts = wp.get(e.id); const seq = e.a === s.v ? pts : [...pts].reverse();
    const q = seq[1] || seq[0];
    let dx = q[0] - seq[0][0]; let dy = q[1] - seq[0][1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    // Facing trains coming from `from`: they run towards `toward`.
    sigPos.set(s.id, { x: p[0] - dy * 2.6 * runSide, y: p[1] + dx * 2.6 * runSide, dx, dy, tx: p[0], ty: p[1] });
  }
  r.signalPos = (s) => sigPos.get(s.id);
  const aspectOf = (st, sid) => {
    const a = aspect(net, st, sid);
    if (a.a !== 'green') return 'red';
    const rt = net.routeById.get(a.route);
    if (rt?.to?.kind === 'signal' && aspect(net, st, rt.to.id).a !== 'green') return 'yellow';
    return 'green';
  };
  const LAMP = { red: '#ff3b2f', green: '#47e07a', yellow: '#ffc42e' };

  // ---- Draw ------------------------------------------------------------------------------------
  r.draw = (st, ui = {}) => {
    r.resize();
    r.st = st;
    const t0 = performance.now();
    if (needLayers()) renderLayers();
    const ctx = canvas.getContext('2d');
    const W = canvas.width; const H = canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = underground ? '#cfc8b4' : C.ground; ctx.fillRect(0, 0, W, H);
    const pl = placeLayers();
    if (pl) ctx.drawImage(layers.ground, pl.X, pl.Y, pl.w, pl.h);
    const m = r.matrix(); const zc = r.cam.z / r.dpr;
    const vb = viewBox(m, W, H);
    ctx.setTransform(...m);
    // Routes set: a glow along their tracks.
    if (st) {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const id of Object.keys(st.il.routes)) {
        const R = st.il.routes[id]; const rt = net.routeById.get(id);
        const green = aspect(net, st, rt.from).a === 'green';
        ctx.strokeStyle = green ? C.clear : C.route; ctx.lineWidth = Math.max(2.2, 5 / zc);
        ctx.beginPath();
        rt.sections.forEach((sid, i) => {
          if (R.state === 'passed' && i < R.released) return;
          for (const eid of net.secById.get(sid).edges) { const e = net.E.get(eid); if (!hits(edgeBB.get(eid), vb, 5)) continue; path(ctx, drawnPts(e), false); }
        });
        ctx.stroke();
      }
    }
    // Points: the leg they lie on, at close range; moving or failed ones ringed.
    if (st && zc >= 1.5) {
      for (const vid of net.points) {
        const v = net.V.get(vid); if (v.kind === 'crossing') continue;
        const p = r.vpos(vid); if (!p) continue;
        const ps = st.il.points[vid]; if (!ps) continue;
        const [sx, sy] = r.toScreen(p[0], p[1]); if (sx < -20 || sy < -20 || sx > W + 20 || sy > H + 20) continue;
        const legs = (v.trans[ps.k ?? 0] || []).map((i) => v.legs[i]);
        if (zc >= 3) {
          ctx.strokeStyle = 'rgba(235,240,245,0.85)'; ctx.lineWidth = 0.3; ctx.beginPath();
          for (const eid of legs) { const e = net.E.get(eid); const pts = wp.get(eid); if (!pts || e.virtual) continue; const seq = e.a === vid ? pts : [...pts].reverse(); const q = seq[1]; const l = Math.hypot(q[0] - seq[0][0], q[1] - seq[0][1]) || 1; const k = Math.min(1, 7 / l); ctx.moveTo(seq[0][0], seq[0][1]); ctx.lineTo(seq[0][0] + (q[0] - seq[0][0]) * k, seq[0][1] + (q[1] - seq[0][1]) * k); }
          ctx.stroke();
        }
        if (ps.failed || ps.crank || ps.until > st.t) {
          ctx.strokeStyle = ps.failed ? (ui.blink ? '#ff9a2a' : 'rgba(255,154,42,0.35)') : '#f2c84b'; ctx.lineWidth = Math.max(0.5, 2 / zc);
          ctx.beginPath(); ctx.arc(p[0], p[1], Math.max(3, 9 / zc), 0, Math.PI * 2); ctx.stroke();
        }
      }
    }
    // Trains.
    const frac = ui.frac ?? 1;
    const drawn = [];
    if (st) {
      const rows = new Map(st.tt.map((x) => [x.id, x]));
      for (const tr of st.trains) {
        if (tr.state === 'queued' || !tr.path.length) continue;
        const lag = lagOf(tr, st, frac);
        const e = net.E.get(tr.path[tr.hi].e);
        if (!hits(edgeBB.get(e.id), vb, tr.len + 40)) { drawn.push({ tr, lag }); continue; }
        drawTrain(ctx, m, tr, rows.get(tr.tt), lag, zc, st, ui);
        ctx.setTransform(...m);
        drawn.push({ tr, lag });
      }
      for (const id of [...smooth.keys()]) if (!st.trains.some((tr) => tr.id === id)) smooth.delete(id);
    }
    r.drawn = drawn;
    // People.
    if (st && ui.crowd !== false && zc >= 0.6) {
      const { n, buf, staff, streams } = crowd.at(st, st.t + frac);
      r.people = n;
      const sz = Math.max(0.72, 1.5 / zc);
      // A platform change: the way the passengers take, through the subway (dashed) or the concourse.
      for (const w of streams) {
        ctx.strokeStyle = `rgba(242,180,40,${Math.max(0, 0.7 - w.age / 400)})`; ctx.lineWidth = Math.max(0.8, 3 / zc);
        ctx.setLineDash(w.under ? [3, 2] : []); ctx.beginPath(); ctx.moveTo(w.from[0], w.from[1]); ctx.lineTo(w.to[0], w.to[1]); ctx.stroke(); ctx.setLineDash([]);
      }
      const pal = ['#2f3e5c', '#7a2f2f', '#3d5a3a', '#5b4a7a', '#2b2b2b', '#8a6a3a', '#a0473a', '#35606e'];
      ctx.globalAlpha = 1;
      // Seen from above: shoulders in the colour of their coat, and at close range a head.
      const round = zc >= 7;
      for (let c = 0; c < pal.length; c++) {
        ctx.fillStyle = pal[c]; ctx.beginPath();
        for (let i = c; i < n; i += pal.length) {
          if (buf[i * 4 + 3] < 1) continue;
          const x = buf[i * 4]; const y = buf[i * 4 + 1];
          if (round) { ctx.moveTo(x + sz * 0.5, y); ctx.arc(x, y, sz * 0.5, 0, Math.PI * 2); } else ctx.rect(x - sz / 2, y - sz / 2, sz, sz);
        }
        ctx.fill();
      }
      if (zc >= 9) {
        for (const [col, k0] of [['#3b2a20', 0], ['#c9a27a', 1], ['#e0c8a0', 2]]) {
          ctx.fillStyle = col; ctx.beginPath();
          for (let i = k0; i < n; i += 3) { if (buf[i * 4 + 3] < 1) continue; const x = buf[i * 4]; const y = buf[i * 4 + 1]; ctx.moveTo(x + sz * 0.24, y); ctx.arc(x, y, sz * 0.24, 0, Math.PI * 2); }
          ctx.fill();
        }
      }
      ctx.globalAlpha = 0.75; ctx.fillStyle = '#5a3a10'; ctx.beginPath();
      for (let i = 0; i < n; i++) { if (buf[i * 4 + 3] >= 1) continue; ctx.rect(buf[i * 4] - sz / 2, buf[i * 4 + 1] - sz / 2, sz, sz); }
      ctx.fill(); ctx.globalAlpha = 1;
      for (const s of staff) {
        ctx.fillStyle = '#1b2a44'; ctx.beginPath(); ctx.arc(s.p[0], s.p[1], Math.max(0.4, sz * 0.62), 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = ui.blink ? '#2fd06a' : '#ffffff'; ctx.strokeStyle = '#c0322a'; ctx.lineWidth = Math.max(0.08, 0.6 / zc);
        ctx.beginPath(); ctx.arc(s.p[0] + 0.7, s.p[1] + 0.7, Math.max(0.3, sz * 0.45), 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    } else r.people = 0;
    // Roofs over it all.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (pl) { ctx.globalAlpha = zc < 1 ? 1 : 0.9; ctx.drawImage(layers.roofs, pl.X, pl.Y, pl.w, pl.h); ctx.globalAlpha = 1; }
    // Night: the picture darkened, then the lights.
    const light = ui.light ?? 1;
    if (light < 0.98) {
      // The sky's colour over the station: golden in the last hour of the sun, violet at dusk,
      // deep blue at night.
      ctx.globalCompositeOperation = 'multiply';
      const [R, G, B] = sky(light);
      ctx.fillStyle = `rgb(${R},${G},${B})`; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      const lampA = Math.max(0, Math.min(1, (0.55 - light) * 2.5));
      if (pl && lampA > 0) { ctx.globalAlpha = lampA * 0.7; ctx.drawImage(layers.lamps, pl.X, pl.Y, pl.w, pl.h); }
      // Headlights: a beam ahead of each train.
      ctx.globalAlpha = lampA;
      ctx.setTransform(...m);
      if (st) for (const { tr, lag } of drawn) {
        const line = trainLine(tr, lag); const p0 = pointAt(line, lag); const p1 = pointAt(line, lag + 6);
        const dx = p0[0] - p1[0]; const dy = p0[1] - p1[1]; const l = Math.hypot(dx, dy) || 1;
        const R2 = 16; ctx.drawImage(glow, p0[0] + dx / l * 9 - R2, p0[1] + dy / l * 9 - R2, 2 * R2, 2 * R2);
      }
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    }
    // Fog: the far things fade.
    const fog = ui.fog || 0;
    if (fog > 0) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = `rgba(214,219,222,${0.38 * fog})`; ctx.fillRect(0, 0, W, H);
      const tt = (st?.t || 0) / 40;
      for (let i = 0; i < 7; i++) {
        const x = ((i * 0.37 + tt * 0.013 * (1 + i % 3)) % 1.4 - 0.2) * W; const y = ((i * 0.61) % 1) * H; const R = Math.max(W, H) * (0.25 + (i % 3) * 0.1);
        const g = ctx.createRadialGradient(x, y, 0, x, y, R); g.addColorStop(0, `rgba(225,229,232,${0.28 * fog})`); g.addColorStop(1, 'rgba(225,229,232,0)');
        ctx.fillStyle = g; ctx.fillRect(x - R, y - R, 2 * R, 2 * R);
      }
    }
    // Signals, always readable: a head with its lamp; the origin and the destinations ringed.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const sr = Math.max(3.2 * r.dpr, Math.min(8 * r.dpr, 0.9 * r.cam.z));
    for (const s of net.signals) {
      const p = sigPos.get(s.id); if (!p) continue;
      const [x, y] = r.toScreen(p.x, p.y);
      if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
      const a = st ? aspectOf(st, s.id) : 'red';
      const failed = st?.il.signals[s.id]?.failed;
      const [tx, ty] = r.toScreen(p.tx, p.ty);
      ctx.strokeStyle = 'rgba(40,40,40,0.7)'; ctx.lineWidth = Math.max(1, r.dpr);
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(x, y); ctx.stroke();
      ctx.fillStyle = '#1d1f22'; ctx.beginPath(); ctx.arc(x, y, sr * 1.35, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = failed ? (ui.blink ? '#ff9a2a' : '#553') : LAMP[a];
      ctx.beginPath(); ctx.arc(x, y, sr, 0, Math.PI * 2); ctx.fill();
      if (light < 0.7 || fog > 0.3) { ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.6; const R2 = sr * 3.5; ctx.drawImage(glow, x - R2, y - R2, 2 * R2, 2 * R2); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; }
      if (ui.origin === s.id) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.5 * r.dpr; ctx.beginPath(); ctx.arc(x, y, sr * 1.35 + 4 * r.dpr, 0, Math.PI * 2); ctx.stroke(); }
      if (ui.dests?.has(`signal:${s.id}`)) { ctx.strokeStyle = ui.blink ? '#ffffff' : '#f2c84b'; ctx.lineWidth = 2.5 * r.dpr; ctx.beginPath(); ctx.arc(x, y, sr * 1.35 + 4 * r.dpr, 0, Math.PI * 2); ctx.stroke(); }
      if (zc > 2.2 && opts.signalNames !== false) {
        ctx.font = `600 ${Math.max(9, Math.min(13, zc * 1.6)) * r.dpr}px ${opts.font || 'ui-monospace, monospace'}`;
        ctx.fillStyle = 'rgba(30,30,30,0.85)'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
        ctx.fillText(s.name, x, y + sr * 1.5 + 2 * r.dpr);
      }
    }
    // Destinations on buffer stops and the lines' ends; the lines' names.
    ctx.textBaseline = 'middle';
    for (const v of net.V.values()) {
      if (v.buffer && ui.dests?.has(`buffer:${v.id}`)) { const p = r.vpos(v.id); const [x, y] = r.toScreen(p[0], p[1]); ctx.strokeStyle = ui.blink ? '#fff' : '#f2c84b'; ctx.lineWidth = 2.5 * r.dpr; ctx.beginPath(); ctx.arc(x, y, 9 * r.dpr, 0, Math.PI * 2); ctx.stroke(); }
    }
    ctx.font = `700 ${12 * r.dpr}px ${opts.font || 'ui-sans-serif, system-ui, sans-serif'}`;
    for (const L of net.lines) {
      let first = true;
      for (const pid of L.portals) {
        const v = net.V.get(pid); if (v?.ext === undefined) continue;
        const e = net.E.get(v.ext); const pts = drawnPts(e); const q = pts[1];
        const [x, y] = r.toScreen(q[0], q[1]);
        const dest = ui.dests?.has(`line:${v.far}`);
        ctx.fillStyle = dest ? (ui.blink ? '#fff' : '#f2c84b') : 'rgba(60,56,48,0.75)';
        ctx.beginPath(); ctx.arc(x, y, (dest ? 7 : 4) * r.dpr, 0, Math.PI * 2); ctx.fill();
        if (first && x > -20 && y > -20 && x < W + 20 && y < H + 20) {
          first = false;
          const name = ui.names?.[L.id] || L.dest || L.name;
          const tw = ctx.measureText(name).width + 12 * r.dpr;
          const cx = Math.max(tw / 2 + 4, Math.min(W - tw / 2 - 4, x)); const cy = Math.max(12 * r.dpr, Math.min(H - 12 * r.dpr, y - 16 * r.dpr));
          ctx.fillStyle = 'rgba(26,36,32,0.82)'; ctx.fillRect(cx - tw / 2, cy - 10 * r.dpr, tw, 20 * r.dpr);
          ctx.fillStyle = '#ece6d2'; ctx.textAlign = 'center'; ctx.fillText(name, cx, cy);
        }
      }
    }
    // Train numbers, when the trains are small on screen (and always for the selected one).
    if (st) {
      const fs = 11 * r.dpr;
      ctx.font = `700 ${fs}px ${opts.font || 'ui-monospace, monospace'}`; ctx.textAlign = 'center';
      for (const { tr, lag } of drawn) {
        if (zc > 4 && ui.selected !== tr.id) continue;
        const line = trainLine(tr, lag); const p = pointAt(line, lag + Math.min(20, tr.len / 4));
        const [x, y] = r.toScreen(p[0], p[1]);
        if (x < -30 || y < -30 || x > W + 30 || y > H + 30) continue;
        const label = opts.label ? opts.label(tr) : tr.num;
        const w = ctx.measureText(label).width + 8 * r.dpr; const hh = fs + 5 * r.dpr;
        ctx.fillStyle = opts.tagColor ? opts.tagColor(tr) : '#555';
        ctx.fillRect(x - w / 2, y - hh - 6 * r.dpr, w, hh);
        if (ui.selected === tr.id) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * r.dpr; ctx.strokeRect(x - w / 2 - 2, y - hh - 6 * r.dpr - 2, w + 4, hh + 4); }
        ctx.fillStyle = '#fff'; ctx.fillText(label, x, y - hh / 2 - 6 * r.dpr + 1);
      }
    }
    // Credit, always.
    const credit = opts.credit || '© OpenStreetMap contributors';
    ctx.font = `${11 * r.dpr}px ui-sans-serif, system-ui, sans-serif`;
    const tw = ctx.measureText(credit).width;
    ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.fillRect(W - tw - 12 * r.dpr, H - 18 * r.dpr, tw + 12 * r.dpr, 18 * r.dpr);
    ctx.fillStyle = '#333'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(credit, W - 6 * r.dpr, H - 9 * r.dpr);
    r.frameMs = performance.now() - t0;
  };

  /** What is under a screen point (CSS pixels): { kind, id } or null. */
  r.hit = (cssX, cssY, ui = {}, st = null) => {
    const X = cssX * r.dpr; const Y = cssY * r.dpr;
    const R = 22 * r.dpr;
    let best = null; let bd = R;
    const consider = (kind, id, wx, wy, w = 1) => { const [x, y] = r.toScreen(wx, wy); const d = Math.hypot(x - X, y - Y) / w; if (d < bd) { bd = d; best = { kind, id }; } };
    for (const s of net.signals) { const p = sigPos.get(s.id); if (p) consider('signal', s.id, p.x, p.y, ui.dests?.has(`signal:${s.id}`) ? 0.7 : 1); }
    for (const L of net.lines) for (const pid of L.portals) {
      const v = net.V.get(pid); if (v?.ext === undefined) continue;
      const q = drawnPts(net.E.get(v.ext))[1]; consider('line', v.far, q[0], q[1], ui.dests?.has(`line:${v.far}`) ? 0.6 : 1.2);
    }
    for (const v of net.V.values()) {
      if (v.kind === 'end' && v.buffer) { const p = r.vpos(v.id); if (p) consider('buffer', v.id, p[0], p[1], ui.dests?.has(`buffer:${v.id}`) ? 0.6 : 1.3); }
      if (v.legs.length >= 3 && v.kind !== 'crossing' && r.cam.z / r.dpr > 1.2) { const p = r.vpos(v.id); if (p) consider('points', v.id, p[0], p[1], 1.6); }
    }
    if (st) {
      const [wx, wy] = r.toWorld(X, Y);
      const rows = new Map(st.tt.map((x) => [x.id, x]));
      for (const { tr, lag } of r.drawn || []) {
        for (const c of carsOf(tr, rows.get(tr.tt), lag)) {
          const dx = wx - c.x; const dy = wy - c.y;
          const along = Math.abs(dx * c.ux + dy * c.uy); const across = Math.abs(-dx * c.uy + dy * c.ux);
          // A tap on a train is the train's, unless a signal's lamp is right under the finger.
          if (along <= c.len / 2 + 2 && across <= 1.5 + 10 / (r.cam.z / r.dpr)) { const d = Math.min(across * r.cam.z * 0.25, 6 * r.dpr); if (d < bd || best?.kind === 'points' || best?.kind === 'buffer') { bd = d; best = { kind: 'train', id: tr.id }; } }
        }
      }
    }
    return best;
  };
  return r;
}

/**
 * Which side of its track a platform lies on (+1: left, walking from ends[0] to ends[1]), and how
 * far from the track its near and far edges are: { side, near, far } (metres). Found by looking
 * across the track every few metres for the scene's platform areas (OSM's refs on an island are
 * often one track's only), and walking out over the area to its far edge.
 */
function platformSide(P, sc, lvShift) {
  const polys = (sc.platforms || []).filter((o) => o.p).map((o) => {
    const sh = o.lv ? lvShift.get(o.lv) || [0, 0] : [0, 0]; const f = o.p; const pts = [];
    for (let i = 0; i + 1 < f.length; i += 2) pts.push([f[i] + sh[0], f[i + 1] + sh[1]]);
    const xs = pts.map((q) => q[0]); const ys = pts.map((q) => q[1]);
    return { pts, bb: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
  });
  const lines = (sc.platforms || []).filter((o) => o.w);
  const inside = (x, y) => {
    for (const q of polys) {
      if (x < q.bb[0] || x > q.bb[2] || y < q.bb[1] || y > q.bb[3]) continue;
      let c = false; const ps = q.pts;
      for (let i = 0, j = ps.length - 1; i < ps.length; j = i++) if ((ps[i][1] > y) !== (ps[j][1] > y) && x < ((ps[j][0] - ps[i][0]) * (y - ps[i][1])) / (ps[j][1] - ps[i][1]) + ps[i][0]) c = !c;
      if (c) return true;
    }
    for (const o of lines) {
      const f = o.w; const sh = o.lv ? lvShift.get(o.lv) || [0, 0] : [0, 0];
      for (let i = 2; i + 1 < f.length; i += 2) {
        const ax = f[i - 2] + sh[0]; const ay = f[i - 1] + sh[1]; const dx = f[i] + sh[0] - ax; const dy = f[i + 1] + sh[1] - ay; const l2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
        if ((ax + dx * t - x) ** 2 + (ay + dy * t - y) ** 2 < 6.25) return true;
      }
    }
    return false;
  };
  const score = { 1: 0, '-1': 0 }; const far = { 1: [], '-1': [] }; const near = { 1: [], '-1': [] };
  for (let s = 6; s < P.len - 4; s += 8) {
    for (const side of [1, -1]) {
      const at = (w) => onPlatform({ ...P, side }, s, w);
      let first = null; let last = null;
      for (let w = 1.4; w <= 14; w += 0.5) {
        const [x, y] = at(w);
        if (inside(x, y)) { if (first === null) first = w; last = w; } else if (first !== null) break;
      }
      if (first !== null && first < 4.5) { score[side]++; near[side].push(first); far[side].push(last); }
    }
  }
  const side = score[-1] > score[1] ? -1 : 1;
  const med = (a) => (a.length ? a.sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
  if (!score[side]) return { side };
  return { side, near: med(near[side]), far: med(far[side]) };
}

/** A scene for an old bundle with none: its map's platforms and buildings. */
export function fallbackScene(b) {
  const flat = (pts) => pts.flatMap((p) => p);
  return {
    v: 0, angle: b.schematic?.angle ?? 0,
    platforms: (b.map?.platforms || []).map((pts) => (pts.length > 2 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1] ? { p: flat(pts) } : { w: flat(pts) })),
    buildings: (b.map?.buildings || []).map((pts) => ({ p: flat(pts), k: 's' })),
    roofs: [], roads: [], squares: [], levels: [], covered: [],
  };
}
