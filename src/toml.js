// Copied from OpenColumns (https://github.com/sirmmo/opencolumns, GPL-3.0-or-later) by way of OpenCurator and OpenRogue, unchanged but for this line.
// A small TOML reader for game folders: tables, arrays of tables, inline tables, arrays, basic,
// literal and multi-line strings, numbers, booleans and comments. It also says on which line
// each key was set, so the loader's errors can name it ("game.toml:42: ...").

export class TomlError extends Error {
  constructor(file, line, message) {
    super(`${file}:${line}: ${message}`);
    this.file = file;
    this.line = line;
  }
}

/**
 * Parses `text`. Returns { value, lines }, where `lines` maps a key's path ("circulation.rate",
 * "group.2.home") to the line it was set on.
 */
export function parseToml(text, file = 'game.toml') {
  const root = {};
  const lines = new Map();
  let table = root;
  let tablePath = '';
  let i = 0;
  let line = 1;
  const err = (m) => new TomlError(file, line, m);
  const peek = () => text[i];
  const skipWs = () => { while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++; };
  const skipComment = () => { if (text[i] === '#') while (i < text.length && text[i] !== '\n') i++; };
  const skipAll = () => {
    for (;;) {
      skipWs();
      skipComment();
      if (text[i] === '\n' || text[i] === '\r') { if (text[i] === '\n') line++; i++; continue; }
      break;
    }
  };
  const endOfLine = () => {
    skipWs();
    skipComment();
    if (i < text.length && text[i] !== '\n' && text[i] !== '\r') throw err(`unexpected ${JSON.stringify(text.slice(i, i + 12))}`);
  };
  const key = () => {
    skipWs();
    if (text[i] === '"' || text[i] === "'") return str();
    const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i));
    if (!m) throw err(`expected a key, found ${JSON.stringify(text.slice(i, i + 12))}`);
    i += m[0].length;
    return m[0];
  };
  const dotted = () => {
    const parts = [key()];
    skipWs();
    while (text[i] === '.') { i++; parts.push(key()); skipWs(); }
    return parts;
  };
  function str() {
    const q = text[i];
    const triple = text.startsWith(q.repeat(3), i);
    if (triple) {
      i += 3;
      if (text[i] === '\n') { i++; line++; } else if (text.startsWith('\r\n', i)) { i += 2; line++; }
      let out = '';
      while (i < text.length && !text.startsWith(q.repeat(3), i)) {
        if (q === '"' && text[i] === '\\') {
          if (text[i + 1] === '\n' || text[i + 1] === '\r') { // a line-ending backslash: joins lines
            i++;
            while (i < text.length && /\s/.test(text[i])) { if (text[i] === '\n') line++; i++; }
            continue;
          }
          out += escape();
          continue;
        }
        if (text[i] === '\n') line++;
        out += text[i++];
      }
      if (i >= text.length) throw err('a multi-line string is not closed');
      i += 3;
      return out;
    }
    i++;
    let out = '';
    while (i < text.length && text[i] !== q) {
      if (text[i] === '\n') throw err('a string is not closed on its line');
      if (q === '"' && text[i] === '\\') { out += escape(); continue; }
      out += text[i++];
    }
    if (i >= text.length) throw err('a string is not closed');
    i++;
    return out;
  }
  function escape() {
    const c = text[i + 1];
    i += 2;
    const map = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' };
    if (c in map) return map[c];
    if (c === 'u' || c === 'U') {
      const n = c === 'u' ? 4 : 8;
      const hex = text.slice(i, i + n);
      if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== n) throw err('bad \\u escape');
      i += n;
      return String.fromCodePoint(parseInt(hex, 16));
    }
    throw err(`bad escape \\${c}`);
  }
  function value() {
    skipWs();
    const c = peek();
    if (c === '"' || c === "'") return str();
    if (c === '[') {
      i++;
      const out = [];
      for (;;) {
        skipAll();
        if (text[i] === ']') { i++; return out; }
        out.push(value());
        skipAll();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; return out; }
        throw err('expected , or ] in a list');
      }
    }
    if (c === '{') {
      i++;
      const out = {};
      skipWs();
      if (text[i] === '}') { i++; return out; }
      for (;;) {
        const parts = dotted();
        skipWs();
        if (text[i] !== '=') throw err('expected = in an inline table');
        i++;
        setPath(out, parts, value(), parts.join('.'));
        skipWs();
        if (text[i] === ',') { i++; skipWs(); continue; }
        if (text[i] === '}') { i++; return out; }
        throw err('expected , or } in an inline table');
      }
    }
    const m = /^[^\s,\]}#]+/.exec(text.slice(i));
    if (!m) throw err('expected a value');
    const w = m[0];
    i += w.length;
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'inf' || w === '+inf') return Infinity;
    if (w === '-inf') return -Infinity;
    if (/^[+-]?(\d[\d_]*)(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(w)) return Number(w.replace(/_/g, ''));
    if (/^0x[0-9a-fA-F_]+$/.test(w)) return parseInt(w.slice(2).replace(/_/g, ''), 16);
    throw err(`${JSON.stringify(w)} is not a value (strings need quotes)`);
  }
  function setPath(obj, parts, v, label) {
    let o = obj;
    for (const p of parts.slice(0, -1)) {
      if (!(p in o)) o[p] = {};
      o = o[p];
      if (typeof o !== 'object' || Array.isArray(o)) throw err(`${label}: ${p} is not a table`);
    }
    const k = parts[parts.length - 1];
    if (k in o) throw err(`${label} is set twice`);
    o[k] = v;
  }

  while (i < text.length) {
    skipAll();
    if (i >= text.length) break;
    if (text[i] === '[') {
      const arr = text[i + 1] === '[';
      i += arr ? 2 : 1;
      const parts = dotted();
      if (text[i] !== ']' || (arr && text[i + 1] !== ']')) throw err('expected ] after a table name');
      i += arr ? 2 : 1;
      endOfLine();
      let o = root;
      for (const p of parts.slice(0, -1)) {
        if (!(p in o)) o[p] = {};
        o = Array.isArray(o[p]) ? o[p][o[p].length - 1] : o[p];
      }
      const k = parts[parts.length - 1];
      if (arr) {
        if (!(k in o)) o[k] = [];
        if (!Array.isArray(o[k])) throw err(`[[${parts.join('.')}]]: ${k} is already a table`);
        o[k].push({});
        table = o[k][o[k].length - 1];
        tablePath = `${parts.join('.')}.${o[k].length - 1}`;
      } else {
        if (k in o && (Array.isArray(o[k]) || typeof o[k] !== 'object')) throw err(`[${parts.join('.')}] is already set`);
        if (!(k in o)) o[k] = {};
        table = o[k];
        tablePath = parts.join('.');
      }
      lines.set(tablePath, line);
      continue;
    }
    const at = line;
    const parts = dotted();
    skipWs();
    if (text[i] !== '=') throw err(`expected = after ${parts.join('.')}`);
    i++;
    const v = value();
    setPath(table, parts, v, parts.join('.'));
    lines.set(tablePath ? `${tablePath}.${parts.join('.')}` : parts.join('.'), at);
    endOfLine();
  }
  return { value: root, lines };
}
