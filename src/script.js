// OpenSignalbox's event scripts (`.sbx`), in the family of Lilienstern's .lil, OpenRogue's .rog
// and OpenCurator's .cur: blocks from `event <name>` to `end`, one statement per line. GlassBox's
// own blocks (unitRule, mapRule, agentRule) may sit in the same files.
//
//   event fog-lifts
//       at 08:30                  # once, at that time of day (or `at +20`: 20 minutes into the shift)
//       every 15 jitter 5         # ...or every so many minutes
//       on arrive                 # ...or on a hook (below)
//       after fog                 # only once that event has fired
//       once                      # at most once a shift
//       if train.cat is AV        # conditions (all must hold)
//       chance 0.3                # a draw, only when the conditions before it hold
//       do speed set 1            # effects, in order
//   end
//
// Hooks: start, minute, spawn (a train reaches the area), arrive (stops at its platform), depart,
// exit (leaves the area), route (a route was set), refused (a route was refused), connection
// (kept or missed: ctx.kept), failure, end.
//
// Quantities: time (seconds after midnight; write 08:30), elapsed (minutes into the shift),
// train.cat / train.delay (minutes) / train.platform / train.num / train.from / train.to,
// ctx.<name>, var.<name>, day.<flag>, trains.running, trains.waiting (at red signals),
// trains.queued (held on the line), score, failed.points, failed.signals, crowd (the most
// crowded platform), station. Comparisons: is, isNot, atLeast, atMost, greater, less.
//
// Effects: delay add N [cat C] (minutes, on trains still to come), train delay add N,
// fail points random|<id> for N (minutes), fail signal random|home|exit for N, repair all,
// speed set F, dwell set F, cancel random [cat C], cancel share F [cat C], message <key>,
// score add N <reason>, var <name> set|add N, crowd add N, end.
import { tokenize, splitBlocks, parseNumber } from './glassbox.js';

export class ScriptError extends Error {}
export const HOOKS = ['start', 'minute', 'spawn', 'arrive', 'depart', 'exit', 'route', 'refused', 'connection', 'failure', 'end'];
export const CMPS = ['is', 'isNot', 'atLeast', 'atMost', 'greater', 'less'];

const timeOf = (w) => {
  const m = /^(\d{1,2}):(\d\d)$/.exec(w);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 : null;
};
const val = (w) => {
  if (w === undefined) return undefined;
  const t = timeOf(w);
  if (t !== null) return t;
  const n = parseNumber(w);
  return n !== null && Number.isFinite(n) ? n : w;
};

/** Compiles the events of a script file. */
export function compileScript(file, text) {
  const out = [];
  for (const b of splitBlocks(file, tokenize(text), ['event', 'rule', 'unitRule', 'mapRule', 'agentRule', 'zoneRule'])) {
    if (b.kind !== 'event') continue;
    const ev = { name: b.name, file, line: b.no, on: null, every: 0, jitter: 0, at: null, atRel: false, after: null, once: false, steps: [] };
    for (const l of b.lines) {
      const w = l.words;
      const err = (m) => new ScriptError(`${file}:${l.no}: event ${b.name}: ${m}`);
      switch (w[0]) {
        case 'on':
          if (!HOOKS.includes(w[1])) throw err(`unknown hook ${JSON.stringify(w[1])} (hooks: ${HOOKS.join(', ')})`);
          ev.on = w[1]; break;
        case 'every': {
          const n = parseNumber(w[1]);
          if (!(n > 0)) throw err('every needs minutes above 0');
          ev.every = n * 60; ev.on = ev.on || 'clock';
          if (w[2] === 'jitter') ev.jitter = (parseNumber(w[3]) || 0) * 60;
          break;
        }
        case 'at': {
          if (!w[1]) throw err('at needs a time');
          if (w[1].startsWith('+')) { ev.at = (parseNumber(w[1].slice(1)) || 0) * 60; ev.atRel = true; } else {
            const t = timeOf(w[1]);
            if (t === null) throw err(`at needs a time like 08:30 or +20, found ${JSON.stringify(w[1])}`);
            ev.at = t;
          }
          ev.on = ev.on || 'clock'; ev.once = true; break;
        }
        case 'after': ev.after = w[1]; break;
        case 'once': ev.once = true; break;
        case 'if': ev.steps.push({ t: 'if', c: conds(w.slice(1), err) }); break;
        case 'chance': { const p = parseNumber(w[1]); if (p === null) throw err('chance needs a number'); ev.steps.push({ t: 'chance', p }); break; }
        case 'do': ev.steps.push({ t: 'do', e: effect(w.slice(1), err) }); break;
        default: throw err(`unknown statement ${JSON.stringify(w.join(' '))}`);
      }
    }
    ev.on = ev.on || 'minute';
    out.push(ev);
  }
  return out;
}

function conds(words, err) {
  const out = [];
  let cur = [];
  for (const w of [...words, 'and']) {
    if (w === 'and') {
      if (cur.length !== 3) throw err(`a condition is <quantity> <comparison> <value>, found ${JSON.stringify(cur.join(' '))}`);
      if (!CMPS.includes(cur[1])) throw err(`unknown comparison ${JSON.stringify(cur[1])} (${CMPS.join(', ')})`);
      out.push({ q: cur[0], cmp: cur[1], v: val(cur[2]) });
      cur = [];
    } else cur.push(w);
  }
  return out;
}

export const EFFECTS = ['delay', 'train', 'fail', 'repair', 'speed', 'dwell', 'cancel', 'message', 'score', 'var', 'crowd', 'end'];
function effect(w, err) {
  if (!EFFECTS.includes(w[0])) throw err(`unknown effect ${JSON.stringify(w[0])} (${EFFECTS.join(', ')})`);
  const opt = (k) => { const i = w.indexOf(k); return i >= 0 ? w[i + 1] : undefined; };
  switch (w[0]) {
    case 'delay': if (w[1] !== 'add' || parseNumber(w[2]) === null) throw err('delay add <minutes> [cat C]'); return { t: 'delay', n: parseNumber(w[2]), cat: opt('cat') };
    case 'train': if (w[1] !== 'delay' || w[2] !== 'add') throw err('train delay add <minutes>'); return { t: 'trainDelay', n: parseNumber(w[3]) };
    case 'fail': {
      if (!['points', 'signal'].includes(w[1])) throw err('fail points|signal <which> for <minutes>');
      return { t: 'fail', what: w[1], which: w[2] || 'random', mins: parseNumber(opt('for')) ?? 20 };
    }
    case 'repair': return { t: 'repair' };
    case 'speed': case 'dwell': if (w[1] !== 'set' || parseNumber(w[2]) === null) throw err(`${w[0]} set <factor>`); return { t: w[0], f: parseNumber(w[2]) };
    case 'cancel': return w[1] === 'share' ? { t: 'cancel', share: parseNumber(w[2]), cat: opt('cat') } : { t: 'cancel', n: 1, cat: opt('cat') };
    case 'message': if (!w[1]) throw err('message <key>'); return { t: 'message', key: w[1], arg: w[2] };
    case 'score': if (w[1] !== 'add' || parseNumber(w[2]) === null) throw err('score add <points> <reason>'); return { t: 'score', n: parseNumber(w[2]), why: w[3] || 'script' };
    case 'var': if (!w[1] || !['set', 'add'].includes(w[2]) || parseNumber(w[3]) === null) throw err('var <name> set|add <number>'); return { t: 'var', name: w[1], op: w[2], n: parseNumber(w[3]) };
    case 'crowd': return { t: 'crowd', n: parseNumber(w[2]) ?? 0 };
    case 'end': return { t: 'end' };
    default: throw err('?');
  }
}
