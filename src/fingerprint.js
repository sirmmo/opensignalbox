// Copied from OpenRogue (OpenColumns, OpenCurator), unchanged but for this line.
// A short fingerprint of a whole state (16 hex digits), as OpenColumns and OpenCurator make it:
// two FNV-style hashes of its JSON, so two browsers (or a replay and the original) can check that
// they agree.

export function fingerprint(st) {
  const s = JSON.stringify(st);
  let h1 = 0x811c9dc5; let h2 = 0x9747b28c;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    h2 ^= h2 >>> 13;
  }
  return h1.toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
