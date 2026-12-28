// Deterministic generator for property/fuzz tests (N4). Fixed seeds keep the gate reproducible.
export interface SeededRandom {
  next(): number;
  int(maxExclusive: number): number;
  pick<T>(values: readonly T[]): T;
  bool(probability?: number): boolean;
}

/** mulberry32: small, fast and adequate for test-case generation (not cryptographic). */
export function seededRandom(seed: number): SeededRandom {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (maxExclusive: number) => Math.floor(next() * maxExclusive);
  return { next, int, pick: values => values[int(values.length)]!, bool: (probability = 0.5) => next() < probability };
}

/** Text-level corruption: truncate, delete, insert, replace or duplicate a slice. */
export function mutateText(random: SeededRandom, text: string, alphabet: readonly string[]): string {
  const at = random.int(text.length + 1);
  switch (random.int(5)) {
    case 0: return text.slice(0, at);
    case 1: return text.slice(0, at) + text.slice(at + 1 + random.int(8));
    case 2: return text.slice(0, at) + random.pick(alphabet) + text.slice(at);
    case 3: return text.slice(0, at) + random.pick(alphabet) + text.slice(at + 1);
    default: { const length = random.int(32); return text.slice(0, at + length) + text.slice(at, at + length) + text.slice(at + length); }
  }
}

/** Byte-level corruption: truncate, flip a byte, or zero/overwrite a short run. */
export function mutateBytes(random: SeededRandom, bytes: Uint8Array): Uint8Array {
  const copy = Uint8Array.from(bytes);
  const at = random.int(copy.length);
  switch (random.int(4)) {
    case 0: return copy.subarray(0, at);
    case 1: copy[at] = copy[at]! ^ (1 << random.int(8)); return copy;
    case 2: copy.fill(0, at, at + 1 + random.int(16)); return copy;
    default: for (let i = at; i < Math.min(copy.length, at + 1 + random.int(8)); i++) copy[i] = random.int(256); return copy;
  }
}
