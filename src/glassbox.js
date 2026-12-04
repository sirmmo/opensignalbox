// Copied unchanged from OpenColumns (https://github.com/sirmmo/opencolumns, src/glassbox.js) by way of OpenCurator and OpenRogue, with its
// conformance tests (tests/glassbox/) and the crate runner (tools/glassbox-conformance/).
//
// GlassBox on a graph, in JavaScript: a line-for-line port of the `glassbox` crate (0.1.0, by
// Marco Montanari, GPL-3.0-or-later; https://crates.io/crates/glassbox, part of Lilienstern).
//
// The rule language Maxis presented for SimCity's GlassBox engine (Andrew Willmott, "Inside
// GlassBox", GDC 2012), with the metrics and agent rules of the Extended GlassBox model, run on a
// graph of places: units sit in places and run unit rules (resources in and out); maps are values
// per place that rules read, emit into and take from, and that decay and diffuse to neighbouring
// places; map rules run on every place, agent rules wherever an agent passes; `log` counts metrics.
//
// GlassBox uses no randomness and no transcendental functions, only + − × ÷, min and max on
// doubles, so this port gives the crate's results bit for bit: tests/glassbox.test.mjs checks it
// against the crate itself (tools/glassbox-conformance). The state is plain JSON.

export class GlassBoxError extends Error {
  constructor(file, line, message) {
    super(line > 0 ? `${file}:${line}: ${message}` : `${file}: ${message}`);
    this.file = file;
    this.line = line;
    this.reason = message;
  }
}

const SCOPES = ['local', 'global', 'agent'];
const CMPS = {
  atLeast: (a, b) => a >= b,
  atMost: (a, b) => a <= b,
  greater: (a, b) => a > b,
  less: (a, b) => a < b,
  is: (a, b) => Math.abs(a - b) < 1e-9,
};
export const cmpTest = (cmp, a, b) => CMPS[cmp](a, b);
export const isCmp = (w) => Object.prototype.hasOwnProperty.call(CMPS, w);

/** Block kinds compiled by GlassBox. `zoneRule` is recognised and ignored: a graph has no zones. */
export const KINDS = ['rule', 'unitRule', 'mapRule', 'agentRule', 'zoneRule'];

/** Declarations and compiled rules. */
export class Rules {
  constructor() {
    this.resources = [];   // { id, scope, reach, private }
    this.maps = [];        // { id, decay, diffuse, min, max }
    this.units = [];       // { id, name }
    this.unitRules = [];   // { name, units, every, body }
    this.mapRules = [];    // { name, every, body }
    this.agentRules = [];  // { name, resource, every, areas }
    this.metrics = [];
  }

  resource(id) { const i = this.resources.findIndex((r) => r.id === id); return i < 0 ? null : i; }
  map(id) { const i = this.maps.findIndex((m) => m.id === id); return i < 0 ? null : i; }
  unit(id) { const i = this.units.findIndex((u) => u.id === id); return i < 0 ? null : i; }

  /** The metric's index, declaring it on first use. */
  metric(id) {
    const i = this.metrics.indexOf(id);
    if (i >= 0) return i;
    this.metrics.push(id);
    return this.metrics.length - 1;
  }

  /** The map's index, declaring it (no decay, no diffusion) on first use. */
  declareMap(id, def = {}) {
    const i = this.map(id);
    if (i !== null) return i;
    this.maps.push({ id, decay: 0, diffuse: 0, min: 0, max: Infinity, ...def });
    return this.maps.length - 1;
  }

  /** The resource's index, declaring it on first use; another scope than its own is an error. */
  declareResource(id, scope, def = {}) {
    const i = this.resource(id);
    if (i !== null) {
      if (this.resources[i].scope === scope) return i;
      throw new Error(`${id} is a ${this.resources[i].scope} resource, used here as ${scope}`);
    }
    this.resources.push({ id, scope, reach: 6, private: false, ...def });
    return this.resources.length - 1;
  }

  declareUnit(id, name) {
    const i = this.unit(id);
    if (i !== null) return i;
    this.units.push({ id, name });
    return this.units.length - 1;
  }

  /** For every unit definition, the unit rules that apply to it. */
  rulesByUnit() {
    const out = this.units.map(() => []);
    this.unitRules.forEach((r, i) => { for (const u of r.units) out[u].push(i); });
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// Scripts: blocks from `<kind> <name>` to `end`, one statement per line.

export function tokenize(text) {
  const out = [];
  text.split('\n').forEach((raw, i) => {
    const l = raw.split('#')[0].split('//')[0];
    const words = l.split(/\s+/).filter(Boolean);
    if (words.length) out.push({ no: i + 1, words });
  });
  return out;
}

export function splitBlocks(file, lines, kinds) {
  const out = [];
  let cur = null;
  for (const line of lines) {
    const head = line.words[0];
    if (!cur && kinds.includes(head)) {
      if (line.words.length < 2) throw new GlassBoxError(file, line.no, `${head} needs a name`);
      cur = { kind: head, name: line.words[1], no: line.no, lines: [] };
    } else if (!cur) {
      throw new GlassBoxError(file, line.no, `expected one of ${kinds.join(', ')}, found ${JSON.stringify(head)}`);
    } else if (head === 'end') {
      out.push(cur);
      cur = null;
    } else if (kinds.includes(head) && line.words.length === 2 && head !== 'rule') {
      throw new GlassBoxError(file, line.no, `${cur.kind} ${cur.name} is missing \`end\` before this ${head}`);
    } else {
      cur.lines.push(line);
    }
  }
  if (cur) throw new GlassBoxError(file, cur.no, `${cur.kind} ${cur.name} is missing \`end\``);
  return out;
}

const FLOAT = /^[+-]?(\d+\.?\d*([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?|inf|infinity|nan)$/i;
/** A word as Rust's f64 parser reads it, or null. */
export const parseNumber = (w) => {
  if (typeof w !== 'string' || !FLOAT.test(w)) return null;
  const v = /inf/i.test(w) ? (w[0] === '-' ? -Infinity : Infinity) : /nan/i.test(w) ? NaN : Number(w);
  return v;
};

/** The number at `words[i]`. */
export function number(file, line, i) {
  const v = parseNumber(line.words[i]);
  if (v === null || !Number.isFinite(v)) {
    const after = line.words.slice(0, Math.min(i, line.words.length)).join(' ');
    throw new GlassBoxError(file, line.no, `expected a number after ${JSON.stringify(after)}`);
  }
  return v;
}

/** `-key=value` or `-key value`. */
export function option(words, key) {
  const flag = `-${key}`;
  const eq = `${flag}=`;
  for (let i = 0; i < words.length; i++) {
    if (words[i].startsWith(eq)) return words[i].slice(eq.length);
    if (words[i] === flag) return words[i + 1] === undefined ? null : words[i + 1];
  }
  return null;
}

const WITH_VALUE = ['-sendTo', '-via', '-using', '-count', '-id', '-map', '-timestamp'];
/** The words that are not `-options` (nor their values). */
export function plain(words) {
  const out = [];
  let skip = false;
  for (const w of words) {
    if (skip) { skip = false; continue; }
    if (w.startsWith('-') && parseNumber(w) === null) {
      skip = !w.includes('=') && WITH_VALUE.includes(w);
      continue;
    }
    out.push(w);
  }
  return out;
}

const body = () => ({ inputs: [], outputs: [], mapIn: [], mapOut: [], mapTests: [], globalTests: [], logs: [] });

/**
 * Compiles the GlassBox blocks of a script into `rules`. Blocks whose kind is in `extra` are
 * returned for the caller to compile. Returns { warnings, rest }.
 */
export function compile(rules, file, text, extra = []) {
  const kinds = [...KINDS, ...extra];
  const warnings = [];
  const rest = [];
  for (const b of splitBlocks(file, tokenize(text), kinds)) {
    if (KINDS.includes(b.kind)) compileBlock(rules, file, b, warnings);
    else rest.push(b);
  }
  return { warnings, rest };
}

function rate(file, b) {
  let every = 1;
  for (const l of b.lines) {
    if (l.words[0] === 'rate' || l.words[0] === 'repeatAfter') {
      const n = number(file, l, 1);
      if (n < 1) throw new GlassBoxError(file, l.no, `${l.words[0]} must be at least 1`);
      every = Math.round(n);
    }
  }
  return every;
}

function compileBlock(rules, file, b, warnings) {
  const every = rate(file, b);
  if (b.kind === 'rule' || b.kind === 'unitRule') {
    const bd = body();
    const applies = [];
    for (const l of b.lines) {
      const w = l.words;
      if (w[0] === 'rate') continue;
      if (w[0] === 'appliesTo') {
        for (const x of w.slice(1)) {
          if (x === 'via' || x === 'using') break;
          applies.push(x);
        }
      } else if (['options', 'successEvent', 'onFail'].includes(w[0])) warnings.push(`${file}:${l.no}: ${w[0]} is not simulated`);
      else if (w[0] === 'test') statement(rules, file, l, 1, bd, true);
      else statement(rules, file, l, 0, bd, true);
    }
    if (!applies.length) applies.push(b.name);
    const units = applies.map((a) => {
      const u = rules.unit(a);
      if (u === null) throw new GlassBoxError(file, b.no, `${b.kind} ${b.name}: there is no unit ${JSON.stringify(a)}`);
      return u;
    });
    rules.unitRules.push({ name: b.name, units, every, body: bd });
  } else if (b.kind === 'mapRule') {
    const bd = body();
    for (const l of b.lines) {
      const w0 = l.words[0];
      if (w0 === 'rate') continue;
      if (w0 === 'successEvent' || w0 === 'onFail') warnings.push(`${file}:${l.no}: ${w0} is not simulated`);
      else if (w0 === 'test') statement(rules, file, l, 1, bd, false);
      else statement(rules, file, l, 0, bd, false);
    }
    rules.mapRules.push({ name: b.name, every, body: bd });
  } else if (b.kind === 'agentRule') {
    let resource = null;
    const areas = [];
    for (const l of b.lines) {
      const w = l.words;
      if (w[0] === 'repeatAfter') continue;
      if (w[0] === 'condition') {
        for (const x of w.slice(1)) {
          if (x.startsWith('resource=')) {
            try { resource = rules.declareResource(x.slice(9), 'agent'); } catch (e) { throw new GlassBoxError(file, l.no, e.message); }
          }
        }
      } else if (w[0] === 'area') {
        const p = plain(w);
        const m = option(w, 'map');
        let map; let rest;
        if (m !== null) { map = `${m}.${p[1] === undefined ? '' : p[1]}`; rest = p.slice(2); } else { map = p[1] === undefined ? '' : p[1]; rest = p.slice(2); }
        if (map === '' || map.endsWith('.')) throw new GlassBoxError(file, l.no, 'area needs a map');
        const amount = rest.length ? parseNumber(rest[0]) : null;
        if (amount === null) throw new GlassBoxError(file, l.no, 'area needs an amount');
        const r = rest.length > 1 ? parseNumber(rest[1]) : null;
        const radius = Math.trunc(Math.max(r === null ? 0 : r, 0));
        areas.push({ map: rules.declareMap(map), amount, radius });
      } else warnings.push(`${file}:${l.no}: ${w[0]} is not simulated`);
    }
    if (resource === null) throw new GlassBoxError(file, b.no, `agentRule ${b.name} needs \`condition resource=<R>\``);
    rules.agentRules.push({ name: b.name, resource, every, areas });
  } else if (b.kind === 'zoneRule') {
    warnings.push(`${file}:${b.no}: zoneRule ${b.name} ignored: places have no zones`);
  }
}

/** One statement of a rule body; `off` skips a leading `test`. */
function statement(rules, file, l, off, bd, resources) {
  const w = l.words.slice(off);
  const e = (m) => new GlassBoxError(file, l.no, m);
  const at = (i) => { if (w[i] === undefined) throw e(`${w.join(' ')} is incomplete`); return w[i]; };
  const num = (i) => number(file, l, off + i);
  const radius = () => { const i = w.indexOf('radius'); return i < 0 ? 0 : Math.trunc(Math.max(number(file, l, off + i + 1), 0)); };
  const head = w[0];
  if (head === 'map') {
    const map = rules.declareMap(at(1));
    const op = at(2);
    if (isCmp(op)) bd.mapTests.push({ map, cmp: op, value: num(3) });
    else if (op === 'in' || op === 'out') {
      if (off > 0) throw e('`test` only takes conditions');
      const f = { map, amount: num(3), radius: radius() };
      (op === 'in' ? bd.mapIn : bd.mapOut).push(f);
    } else throw e(`map ${w[1]}: expected in, out, atLeast, atMost, greater, less or is, found ${JSON.stringify(op)}`);
  } else if (SCOPES.includes(head) && resources) {
    const id = at(1);
    const op = at(2);
    if (isCmp(op)) {
      if (head !== 'global') throw e(`${head} ${id}: only global resources can be tested`);
      let resource;
      try { resource = rules.declareResource(id, head); } catch (x) { throw e(x.message); }
      bd.globalTests.push({ resource, cmp: op, value: num(3) });
    } else {
      const amount = num(3);
      try { flow(rules, head, id, op, amount, bd); } catch (x) { throw e(x.message); }
    }
  } else if (head === 'log') {
    const p = plain(w);
    if (p[1] === undefined) throw e('log needs a metric');
    let n = 1;
    if (p[2] !== undefined) {
      n = parseNumber(p[2]);
      if (n === null) throw e(`log ${p[1]}: ${JSON.stringify(p[2])} is not a number`);
    }
    bd.logs.push([rules.metric(p[1]), n]);
  } else if (resources && w.length >= 3 && (w[1] === 'in' || w[1] === 'out')) {
    const amount = num(2);
    try { flow(rules, 'local', head, w[1], amount, bd); } catch (x) { throw e(x.message); }
  } else {
    throw e(`unknown statement ${JSON.stringify(w.join(' '))}`);
  }
}

function flow(rules, scope, id, op, amount, bd) {
  const resource = rules.declareResource(id, scope);
  const f = { resource, amount };
  if (op === 'in') bd.inputs.push(f);
  else if (op === 'out') bd.outputs.push(f);
  else throw new Error(`${id}: expected in or out, found ${JSON.stringify(op)}`);
}

// ---------------------------------------------------------------------------------------------
// One tick on a graph: unit rules, agents, map rules, then decay and diffusion.

/** A new state: maps (`maps[map][place]`), units, accounts (`accounts[account][resource]`). */
export function newState(rules, places, accounts) {
  const s = {
    tick: 0, maps: [], units: [], accounts: Array.from({ length: Math.max(accounts, 1) }, () => []),
    factor: new Array(places).fill(1), metrics: [], delivered: [], undelivered: [], flows: [], flowUnits: [],
  };
  sync(rules, s, places);
  return s;
}

const resize = (a, n, fill) => { while (a.length < n) a.push(typeof fill === 'function' ? fill() : fill); a.length = n; return a; };

/** Grows the vectors to fit declarations added since the state was made. */
export function sync(rules, s, places) {
  const nr = rules.resources.length;
  while (s.maps.length < rules.maps.length) s.maps.push(new Array(places).fill(0));
  s.maps.length = rules.maps.length;
  for (const m of s.maps) resize(m, places, 0);
  resize(s.factor, places, 1);
  for (const a of s.accounts) resize(a, nr, 0);
  for (const u of s.units) { resize(u.stock, nr, 0); resize(u.outbox, nr, 0); }
  resize(s.metrics, rules.metrics.length, 0);
  resize(s.delivered, nr, 0);
  resize(s.undelivered, nr, 0);
  const na = s.accounts.length;
  resize(s.flows, rules.unitRules.length, () => []);
  for (const f of s.flows) resize(f, na * nr, 0);
  resize(s.flowUnits, rules.unitRules.length, () => []);
  for (const f of s.flowUnits) resize(f, na, 0);
}

export function addUnit(rules, s, def, place, account) {
  const nr = rules.resources.length;
  s.units.push({ def, place, account, stock: new Array(nr).fill(0), outbox: new Array(nr).fill(0), satisfaction: 1, alive: true });
  return s.units.length - 1;
}

/** Places within `radius` steps of `place`, with their distance, nearest first. */
export function around(graph, place, radius) {
  const out = [[place, 0]];
  if (radius === 0) return out;
  const seen = new Array(graph.length).fill(false);
  seen[place] = true;
  let i = 0;
  while (i < out.length) {
    const [p, d] = out[i];
    i++;
    if (d >= radius) continue;
    for (const q of graph[p]) {
      if (!seen[q]) { seen[q] = true; out.push([q, d + 1]); }
    }
  }
  return out;
}

/** Adds `amount / (1 + steps)` to every place within `radius` steps of `place`. */
export function emit(graph, map, place, amount, radius) {
  if (radius === 0) { map[place] += amount; return; }
  for (const [p, d] of around(graph, place, radius)) map[p] += amount / (1 + d);
}

function held(rules, s, r, account, unit) {
  if (rules.resources[r].scope === 'global') return s.accounts[account][r];
  return unit === null ? 0 : s.units[unit].stock[r];
}

function take(rules, s, r, account, unit, amount) {
  if (rules.resources[r].scope === 'global') s.accounts[account][r] = Math.max(s.accounts[account][r] - amount, 0);
  else if (unit !== null) s.units[unit].stock[r] = Math.max(s.units[unit].stock[r] - amount, 0);
}

function give(rules, s, r, account, unit, amount) {
  const scope = rules.resources[r].scope;
  if (scope === 'global') s.accounts[account][r] += amount;
  else if (scope === 'agent' && unit !== null) s.units[unit].outbox[r] += amount;
  else if (scope === 'local' && unit !== null) s.units[unit].stock[r] += amount;
}

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/** Runs a rule body at `place`; returns the share of its needs that was met (0 when a test failed). */
function run(rules, graph, s, b, place, account, unit) {
  if (!b.mapTests.every((t) => cmpTest(t.cmp, s.maps[t.map][place], t.value))) return 0;
  if (!b.globalTests.every((t) => cmpTest(t.cmp, s.accounts[account][t.resource], t.value))) return 0;
  let f = 1;
  for (const i of b.inputs) if (i.amount > 0) f = Math.min(f, held(rules, s, i.resource, account, unit) / i.amount);
  f = clamp(f, 0, 1);
  if (f <= 0) return 0;
  for (const i of b.inputs) take(rules, s, i.resource, account, unit, i.amount * f);
  const out = f * s.factor[place];
  for (const o of b.outputs) give(rules, s, o.resource, account, unit, o.amount * out);
  for (const m of b.mapIn) {
    const floor = rules.maps[m.map].min;
    for (const [p, d] of around(graph, place, m.radius)) {
      const v = s.maps[m.map][p];
      s.maps[m.map][p] = v - Math.max(Math.min(m.amount * f / (1 + d), v - floor), 0);
    }
  }
  for (const m of b.mapOut) emit(graph, s.maps[m.map], place, m.amount * out, m.radius);
  for (const [k, v] of b.logs) s.metrics[k] += v * out;
  return f;
}

/** Advances the state by one tick. `graph[place]` lists the place's neighbours. */
export function step(rules, graph, s) {
  const n = graph.length;
  sync(rules, s, n);
  s.metrics.fill(0);
  s.delivered.fill(0);
  s.undelivered.fill(0);
  for (const f of s.flows) f.fill(0);
  for (const f of s.flowUnits) f.fill(0);
  const byUnit = rules.rulesByUnit();
  const nr = rules.resources.length;

  // Units, in the order they were made.
  for (let i = 0; i < s.units.length; i++) {
    if (!s.units[i].alive) continue;
    const { def, place, account } = s.units[i];
    let fired = 0; let met = 0;
    for (const ri of byUnit[def]) {
      const rule = rules.unitRules[ri];
      if ((s.tick + i) % Math.max(rule.every, 1) !== 0) continue;
      fired += 1;
      const before = s.accounts[account].slice();
      met += run(rules, graph, s, rule.body, place, account, i);
      let moved = false;
      before.forEach((b, r) => {
        const d = s.accounts[account][r] - b;
        if (d !== 0) { s.flows[ri][account * nr + r] += d; moved = true; }
      });
      s.flowUnits[ri][account] += moved ? 1 : 0;
    }
    if (fired > 0) {
      const u = s.units[i];
      u.satisfaction = 0.8 * u.satisfaction + 0.2 * met / fired;
    }
  }

  deliver(rules, graph, s, byUnit);

  rules.mapRules.forEach((rule, ri) => {
    for (let p = 0; p < n; p++) {
      if ((s.tick + (p + ri)) % Math.max(rule.every, 1) === 0) run(rules, graph, s, rule.body, p, 0, null);
    }
  });

  rules.maps.forEach((def, m) => {
    if (def.diffuse > 0) {
      const old = s.maps[m].slice();
      const v = s.maps[m];
      for (let p = 0; p < n; p++) {
        if (!graph[p].length || old[p] === 0) continue;
        const share = old[p] * def.diffuse;
        v[p] -= share;
        const each = share / graph[p].length;
        for (const q of graph[p]) v[q] += each;
      }
    }
    const keep = 1 - def.decay;
    const v = s.maps[m];
    for (let p = 0; p < v.length; p++) v[p] = clamp(v[p] * keep, def.min, def.max);
  });
  s.tick += 1;
}

/** Agents: units send agent resources to the nearest units that need them, breadth first. */
function deliver(rules, graph, s, byUnit) {
  const n = graph.length;
  const stamp = new Array(n).fill(0);
  const parent = new Array(n).fill(-1);
  const depth = new Array(n).fill(0);
  let gen = 0;
  for (let r = 0; r < rules.resources.length; r++) {
    const def = rules.resources[r];
    if (def.scope !== 'agent') continue;
    const demand = s.units.map((u) => {
      if (!u.alive) return 0;
      let need = 0;
      for (const ri of byUnit[u.def]) for (const f of rules.unitRules[ri].body.inputs) if (f.resource === r) need += f.amount;
      return Math.max(need * 2 - u.stock[r], 0);
    });
    const at = Array.from({ length: n }, () => []);
    s.units.forEach((u, i) => { if (demand[i] > 0) at[u.place].push(i); });
    const ars = rules.agentRules.filter((a) => a.resource === r);
    for (let i = 0; i < s.units.length; i++) {
      let left = s.units[i].outbox[r];
      if (left <= 0) continue;
      s.units[i].outbox[r] = 0;
      if (!s.units[i].alive) continue;
      const { place: start, account } = s.units[i];
      gen += 1;
      const queue = [start];
      let qi = 0;
      stamp[start] = gen;
      parent[start] = -1;
      depth[start] = 0;
      search: while (qi < queue.length) {
        const p = queue[qi++];
        for (const c of at[p]) {
          if (c === i || demand[c] <= 0 || (def.private && s.units[c].account !== account)) continue;
          const amount = Math.min(left, demand[c]);
          demand[c] -= amount;
          s.units[c].stock[r] += amount;
          s.delivered[r] += amount;
          left -= amount;
          if (ars.length) {
            const path = [p];
            let q = p;
            while (parent[q] !== -1) { q = parent[q]; path.push(q); }
            path.reverse();
            for (const a of ars) {
              const every = Math.max(a.every, 1);
              path.forEach((pl, h) => {
                if (h % every === 0) for (const area of a.areas) emit(graph, s.maps[area.map], pl, area.amount * amount, area.radius);
              });
            }
          }
          if (left <= 1e-12) break search;
        }
        if (depth[p] < def.reach) {
          for (const q of graph[p]) {
            if (stamp[q] !== gen) { stamp[q] = gen; parent[q] = p; depth[q] = depth[p] + 1; queue.push(q); }
          }
        }
      }
      if (left > 1e-12) s.undelivered[r] += left;
    }
  }
}
