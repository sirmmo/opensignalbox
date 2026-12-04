// Copied from OpenColumns (https://github.com/sirmmo/opencolumns, GPL-3.0-or-later) by way of OpenCurator and OpenRogue, unchanged but for this line.
// Parameters, as Lilienstern has them: a game's numbers in params.toml, used as $name anywhere in
// its TOML and its scripts. A run (or the simulator) overrides them; a name the game does not
// declare is an error, to catch typos.
import { parseToml, TomlError } from './toml.js';

/** The value of a parameter as text, the way Lilienstern writes it into the files. */
function valueText(key, v) {
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  throw new Error(`parameter ${key}: only numbers, strings and true/false can be parameters`);
}

/** params.toml -> { name: text }. */
export function readParams(text, file = 'params.toml') {
  const { value } = parseToml(text, file);
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = valueText(k, v);
  return out;
}

/** Overrides values; keys the game does not declare are an error. Values may be numbers. */
export function applyParams(params, overrides = {}) {
  const out = { ...params };
  for (const [k, v] of Object.entries(overrides)) {
    if (!(k in out)) throw new Error(`unknown parameter ${JSON.stringify(k)} (the game has: ${Object.keys(out).join(', ')})`);
    out[k] = valueText(k, v);
  }
  return out;
}

/** Replaces $name with its value ($$ is a dollar sign). An unknown name is an error, except in a # comment. */
export function substitute(params, file, text) {
  const out = [];
  const lines = text.split(/(?<=\n)/);
  lines.forEach((line, no) => {
    let s = '';
    let comment = false;
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') quoted = !quoted;
      if (c === '#' && !quoted) comment = true;
      if (c === '$') {
        if (line[i + 1] === '$') { s += '$'; i++; continue; }
        const m = /^[A-Za-z0-9_]+/.exec(line.slice(i + 1));
        if (m) {
          if (m[0] in params) { s += params[m[0]]; i += m[0].length; continue; }
          if (!comment) throw new TomlError(file, no + 1, `unknown parameter $${m[0]}`);
        }
      }
      s += c;
    }
    out.push(s);
  });
  return out.join('');
}
