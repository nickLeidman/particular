import type { Geometry } from '../loaders/objectLoader/types';
import type { Perlin1DOptions, Perlin1DProcessed } from '../noise/perlin1d';

export type EmitterOrientation = 'billboard' | 'free';

export type EnvelopeMode = 'none' | 'size' | 'opacity';

export type SpawnShape = 'ellipse' | 'rectangle' | 'line';
export type SpawnDistribution = 'velocity-biased' | 'edge' | 'random';

export interface SpawnAreaEllipse {
  shape: 'ellipse';
  /** Semi-axis along X in **pixels** (radius). */
  rx: number;
  /** Semi-axis along Y in **pixels** (radius). */
  ry: number;
  /** Optional semi-axis along Z in **pixels** (3D ellipsoid radius). @default 0 */
  rz?: number;
  /** Rotation in **radians** around the Z axis (counter-clockwise). @default 0 */
  rotation?: number;
  /** Placement mode on/in the ellipse. @default 'velocity-biased' */
  distribution?: SpawnDistribution;
}

export interface SpawnAreaRectangle {
  shape: 'rectangle';
  /** Full width along X in **pixels**. */
  width: number;
  /** Full height along Y in **pixels**. */
  height: number;
  /** Optional full depth along Z in **pixels** (3D box). @default 0 */
  depth?: number;
  /** Rotation in **radians** around the Z axis (counter-clockwise). @default 0 */
  rotation?: number;
  /** Placement mode on/in the rectangle/box. @default 'velocity-biased' */
  distribution?: SpawnDistribution;
}

export interface SpawnAreaLine {
  shape: 'line';
  /** Total length of the line segment in **pixels** (centered on `origin`). */
  length: number;
  /** Rotation angle in **radians** around the Z axis (`0` = horizontal, counter-clockwise). @default 0 */
  rotation?: number;
  /** Placement mode along the line. @default 'velocity-biased' */
  distribution?: SpawnDistribution;
}

export type SpawnArea = SpawnAreaEllipse | SpawnAreaRectangle | SpawnAreaLine;

/** Normalized spawn representation with half-extents ready for the GPU UBO. */
export interface SpawnAreaProcessed {
  shape: SpawnShape;
  distribution: SpawnDistribution;
  extents: { x: number; y: number; z: number };
  rotation: number;
}

/** Shared shape for attack (fade-in) and decay (fade-out) envelopes. */
export interface ParticleEnvelope {
  mode: EnvelopeMode;
  /**
   * Envelope window length as a fraction of lifetime [0, 1].
   * Attack: runs from `0` to `duration`. Decay: runs from `(1 − duration)` to end of life.
   * @default 1
   */
  duration: number;
  /** CSS cubic-bezier control points; endpoints fixed at (0,0) and (1,1). */
  bezier: { x1: number; y1: number; x2: number; y2: number };
}

/** Options for persistent (continuously recycling) particle batches. */
export interface PersistentOptions {
  /**
   * When true, each generation receives a fresh random seed instead of replaying the same loop.
   * @default true
   */
  incrementGeneration?: boolean;
  /**
   * When true, the batch starts at steady state on frame 0 instead of ramping up over the first cycle.
   * @default false
   */
  prewarm?: boolean;
}

/** Normalized persistence configuration ready for the GPU UBO and draw loop. */
export interface PersistentProcessed {
  enabled: boolean;
  incrementGeneration: boolean;
  prewarm: boolean;
}

/** Optional overrides for batch identity and start time when calling `Emitter.emit()`. */
export interface EmitOptions {
  /**
   * Deterministic batch seed/hash used for particle randomization (wrapped to integer `[0, 65535]`).
   * Omit to generate a random, time-detached id.
   */
  id?: number;
  /**
   * Explicit batch start time in **ms** on the engine clock (`engine.now()`).
   * Useful for synchronizing multiple emitters or scheduling a batch in the future/past.
   * @default engine.now()
   */
  startTime?: number;
}

/** Handle returned by `Emitter.emit()` to manage an emitted batch's lifecycle. */
export interface BatchHandle {
  readonly id: number;
  /** Graceful stop: halt new particle spawns and let currently alive particles finish their lifetime, then auto-remove. */
  stop(): void;
  /** Immediately remove this batch from the emitter. */
  remove(): void;
  /** Update the batch origin in logical CSS pixels without resetting age or generation. */
  setOrigin(x: number, y: number): void;
  /** Update batch options in place, preserving id, start time, and stop state. */
  update(options: Partial<ParticleBatchOptions>): void;
  /** Returns true while this batch is still present in the emitter (including during graceful stop drain). */
  isActive(): boolean;
}

export interface EmitterOptions {
  /** Particle orientation: billboard = always face camera, free = use mesh rotation */
  orientation: EmitterOrientation;
  /** Particle texture (atlas supported via atlasLayout) */
  texture?: WebGLTexture;
  /** Atlas dimensions for texture */
  atlasLayout?: {
    columns: number;
    rows: number;
  };
  /** Geometries from ObjectLoader.parseOBJ(...).geometries. If omitted, emitter uses a default plane for both orientations. */
  modelGeometries?: Geometry[];
  /** Use scene lighting (ambient, diffuse, specular). If false, use texture/color directly. Default true. */
  useLighting?: boolean;
  /** Enable alpha blending (e.g. for transparent sprites). Default true. */
  useAlphaBlending?: boolean;
}

export interface ParticleBatchOptions {
  /** Lifetime of a particle batch in **ms**, batch will be disposed of after `lifeTime` + `spawnDuration` */
  lifeTime: number;
  /** Number of particles in the batch */
  count: number;
  /** Size of a particle in **pixels** */
  size: number;
  /**
   * Per-axis scale of the particle (applied with size).
   * @default { x: 1, y: 1, z: 1 }
   */
  scale?: { x: number; y: number; z: number };
  /** Origin of the particle in **pixels**, relative to the top left corner*/
  origin: { x: number; y: number };
  /** Initial velocity of the particle in **pixels/s**. Each particle in a batch will receive a random velocity between `-v0` and `v0` */
  v0: { x: number; y: number; z: number };
  /**
   * Velocity bias of a particle in fractions of `v0` for each axis.
   * Used to skew velocity distribution.
   * For example, if v0 is 10 px/s and velocity bias is 0, particle velocity will be between -10 and 10 px/s.
   * If velocity bias is 0.5, particle velocity will be between -5 and 15 px/s.
   *
   * @default { x: 0, y: 0, z: 0 }
   */
  velocityBias?: { x: number; y: number; z: number };
  /**
   * Per-axis fraction of the full velocity range used for random spread. 1 = full range; 0.5 = half spread; 0 = no spread.
   * @default { x: 1, y: 1, z: 1 }
   */
  velocitySpread?: { x: number; y: number; z: number };
  /**
   * Initial angular velocity of the particle in **radians/s**.
   * Each particle in a batch will receive a random velocity between `-omega0` and `omega0`.
   */
  omega0: number;
  /**
   * When true, each particle gets a random initial rotation; when false, all start at 0.
   * @default false
   */
  randomStartRotation?: boolean;
  /** Gravity of the particle batch in **pixels/s^2** */
  gravity: { x: number; y: number; z: number };
  /**
   * Period of time during which particles will spawn. In **ms**
   * @default 0
   */
  spawnDuration?: number;
  /** Drag coefficient of a particle. Used for fluid simulation */
  Cd: number;
  /** Angular drag coefficient of a particle. Used for fluid simulation */
  Cr: number;
  /** Density of a fluid the particle is moving through. In **kg/kpx^3**. Used for fluid simulation */
  density: number;
  /** Cross-sectional area of a particle. In **px^2**. Used for fluid simulation */
  area: number;
  /** Mass of a particle. In **kg**. Used for fluid simulation */
  mass: number;
  /** Moment of inertia of a particle. In **kg*px^2**. Used for fluid simulation */
  momentOfInertia: number;
  /**
   * Offset of the texture in the atlas
   * @default { offset: { column: 0, row: 0 } }
   */
  atlas: {
    offset: { column: number; row: number };
    sweep?: { by: 'column' | 'row'; stepTime: number; stepCount: number };
  };
  /**
   * Age-based size or opacity attack (fade-in from life start).
   * @default { mode: 'none', duration: 1, bezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 } }
   */
  attack?: ParticleEnvelope;
  /**
   * Age-based size or opacity decay (fade-out toward end of life).
   * @default { mode: 'none', duration: 1, bezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 } }
   */
  decay?: ParticleEnvelope;
  /**
   * Radius of a spherical/circular velocity-biased spawn area in **pixels** (backwards-compatible shorthand for `spawnArea`).
   * Ignored when `spawnArea` is provided.
   * @default 0
   */
  spawnSize?: number;
  /**
   * Configurable spawn origin shape (`ellipse`, `rectangle`, or `line`) with optional 3D depth, rotation, and distribution mode.
   * Takes precedence over `spawnSize` when provided.
   */
  spawnArea?: SpawnArea;
  /**
   * Phong-style material. When emitter has a texture, Ka and Kd are taken from the texture; Ks and Ns are always from the batch.
   * Values in [0, 1] per channel; Ns (shininess) typically 1–500.
   */
  /** Ambient color. @default { r: 1, g: 1, b: 1 } */
  Ka?: { r: number; g: number; b: number };
  /** Diffuse color. @default { r: 1, g: 1, b: 1 } */
  Kd?: { r: number; g: number; b: number };
  /** Specular color (use 0,0,0 for no specular). @default { r: 1, g: 1, b: 1 } */
  Ks?: { r: number; g: number; b: number };
  /** Specular exponent (shininess). @default 64 */
  Ns?: number;
  /**
   * Sway: displacement in the plane perpendicular to velocity, driven by smooth 1D gradient Perlin noise.
   * Amplitude in pixels. 0 = no sway.
   * @default 0
   */
  swayStrength?: number;
  /**
   * Sway: time scale for sway noise sampling (`age * swayTimeScale`). Higher values oscillate faster.
   * @default 0.04
   */
  swayTimeScale?: number;
  /**
   * Persistent mode: keep recycling particles indefinitely instead of expiring after `lifeTime + spawnDuration`.
   * Pass `true` for defaults (`{ incrementGeneration: true, prewarm: false }`) or an options object.
   * When `spawnDuration` is 0 or omitted, phases automatically spread across `lifeTime` for a steady stream.
   * @default false
   */
  persistent?: boolean | PersistentOptions;
  /**
   * Smooth 1D Perlin noise modulation applied to spawn rate at each particle's birth time.
   * Works for both persistent batches and one-shot batches with `spawnDuration > 0`.
   */
  spawnRateNoise?: Perlin1DOptions;
}

export interface ParticleBatchProcessed extends Omit<ParticleBatchOptions, 'spawnArea' | 'persistent' | 'spawnRateNoise'> {
  scale: { x: number; y: number; z: number };
  velocityBias: { x: number; y: number; z: number };
  velocitySpread: { x: number; y: number; z: number };
  spawnDuration: number;
  atlas: {
    offset: { column: number; row: number };
    sweep?: { by: 'column' | 'row'; stepTime: number; stepCount: number };
  };
  attack: ParticleEnvelope;
  decay: ParticleEnvelope;
  spawnSize: number;
  spawnArea: SpawnAreaProcessed;
  randomStartRotation: boolean;
  drag: number;
  angularDrag: number;
  Ka: { r: number; g: number; b: number };
  Kd: { r: number; g: number; b: number };
  Ks: { r: number; g: number; b: number };
  Ns: number;
  swayStrength: number;
  swayTimeScale: number;
  persistent: PersistentProcessed;
  spawnRateNoise: Perlin1DProcessed;
}
