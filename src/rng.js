// Copied from OpenColumns (https://github.com/sirmmo/opencolumns, GPL-3.0-or-later) by way of OpenCurator and OpenRogue; only the engine's name below changed.
// A small seeded random number generator (mulberry32) whose whole state is one number, so it
// lives in the game state and is saved with it. Every random draw in OpenSignalbox comes from here.

/** A 32-bit seed from any string or number. */
export function seedFrom(x) {
  const s = String(x);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** The next number in [0, 1) from the generator held in `st.rng` (which it advances). */
export function rand(st) {
  st.rng = (st.rng + 0x6d2b79f5) >>> 0;
  let t = st.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export const randInt = (st, n) => Math.floor(rand(st) * n);
export const pick = (st, list) => list[randInt(st, list.length)];
/** A number in [-a, a]. */
export const jitter = (st, a) => (rand(st) * 2 - 1) * a;

/** An index from a list of weights (each >= 0, not all 0). */
export function weighted(st, weights) {
  let total = 0;
  for (const w of weights) total += w;
  let r = rand(st) * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i];
    if (r < 0) return i;
  }
  return weights.length - 1;
}
