/** Lattice period shared with `src/shaderFragments/perlin1d.glsl` for seamless wrapping across 1–3 octaves. */
export const PERLIN1D_PERIOD = 65536;
const PERLIN1D_PERIOD_MASK = PERLIN1D_PERIOD - 1;

export type Perlin1DOctaves = 1 | 2 | 3;

/** Reusable 1D Perlin modulation parameters (usable for spawn rate, opacity, size, wind, etc.). */
export interface Perlin1DOptions {
  /** Modulation depth in [0, 1]. 0 = disabled (constant 1.0). @default 0 */
  strength: number;
  /** Noise evolution speed in Hz (cycles per second). @default 0.5 */
  frequency?: number;
  /** Number of fBm octaves (1–3). 1 = smooth swells, 2–3 = organic flicker. @default 1 */
  octaves?: Perlin1DOctaves;
  /** Contrast around 0.5 (> 1 pushes values toward 0 and 1 for sharper gusts/pauses). @default 1 */
  contrast?: number;
  /** Additive bias in [-1, 1] applied after contrast (< 0 sparser with gaps, > 0 denser). @default 0 */
  bias?: number;
}

/** Normalized 1D Perlin modulation parameters ready for GPU UBO or CPU evaluation. */
export interface Perlin1DProcessed {
  strength: number;
  frequency: number;
  octaves: Perlin1DOctaves;
  contrast: number;
  bias: number;
}

export const DEFAULT_PERLIN_1D: Perlin1DProcessed = {
  strength: 0,
  frequency: 0.5,
  octaves: 1,
  contrast: 1,
  bias: 0,
};

function clampFinite(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function normalizePerlin1D(options: Perlin1DOptions | undefined): Perlin1DProcessed {
  if (!options) return { ...DEFAULT_PERLIN_1D };
  const rawOctaves = typeof options.octaves === 'number' && Number.isFinite(options.octaves) ? Math.round(options.octaves) : 1;
  const octaves: Perlin1DOctaves = rawOctaves <= 1 ? 1 : rawOctaves === 2 ? 2 : 3;
  return {
    strength: clampFinite(options.strength, 0, 1, DEFAULT_PERLIN_1D.strength),
    frequency: clampFinite(options.frequency, 0, 1000, DEFAULT_PERLIN_1D.frequency),
    octaves,
    contrast: clampFinite(options.contrast, 0, 100, DEFAULT_PERLIN_1D.contrast),
    bias: clampFinite(options.bias, -1, 1, DEFAULT_PERLIN_1D.bias),
  };
}

/** Fast 32-bit unsigned integer hash matching `perlin1dHash` in `perlin1d.glsl`. */
export function perlin1dHash(x: number): number {
  let v = x >>> 0;
  v ^= v >>> 16;
  v = Math.imul(v, 0x7feb352d) >>> 0;
  v ^= v >>> 15;
  v = Math.imul(v, 0x846ca68b) >>> 0;
  v ^= v >>> 16;
  return v >>> 0;
}

function perlin1dGrad(i: number, dx: number, seed: number): number {
  const mixed = ((i & PERLIN1D_PERIOD_MASK) ^ (Math.imul(seed >>> 0, 0x9e3779b9) >>> 0)) >>> 0;
  const h = perlin1dHash(mixed);
  const g = (h & 0xffff) * (2 / 65535) - 1;
  return g * dx;
}

/** 1-octave 1D gradient Perlin noise in [-1, 1] (bit-exact twin of `perlin1dSigned` in GLSL). */
export function perlin1dSigned(x: number, seed = 0): number {
  const i0 = Math.floor(x);
  const f = x - i0;
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  const n0 = perlin1dGrad(i0, f, seed);
  const n1 = perlin1dGrad(i0 + 1, f - 1, seed);
  const mixed = (n0 + (n1 - n0) * u) * 2;
  return Math.max(-1, Math.min(1, mixed));
}

/** 1-octave 1D gradient Perlin noise in [0, 1] (bit-exact twin of `perlin1d` in GLSL). */
export function perlin1d(x: number, seed = 0): number {
  return perlin1dSigned(x, seed) * 0.5 + 0.5;
}

/** 1–3 octave 1D Perlin fBm in [0, 1] (bit-exact twin of `fbmPerlin1d` in GLSL). */
export function fbmPerlin1d(x: number, octaves: Perlin1DOctaves = 1, seed = 0): number {
  let sum = 0;
  let amp = 1;
  let freq = 1;
  let norm = 0;
  const maxOct = octaves <= 1 ? 1 : octaves === 2 ? 2 : 3;
  const baseSeed = seed >>> 0;
  for (let o = 0; o < maxOct; o++) {
    sum += perlin1d(x * freq, (baseSeed + Math.imul(o, 1013)) >>> 0) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

/** Shaped [0, 1] modulation multiplier driven by 1D Perlin fBm (matches `samplePerlin1dModulation` in GLSL). */
export function samplePerlin1dModulation(x: number, seed: number, options: Perlin1DOptions): number {
  const p = normalizePerlin1D(options);
  if (p.strength <= 0) return 1;
  const n = fbmPerlin1d(x, p.octaves, seed);
  const shaped = Math.max(0, Math.min(1, (n - 0.5) * p.contrast + 0.5 + p.bias));
  return 1 + (shaped - 1) * p.strength;
}
