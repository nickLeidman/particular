# Particular

> Words of caution: **this is a work in progress**.
>
> Please be aware that some APIs may change, and some functionality may not be implemented yet.

Particular is a small library for rendering particle effects.
It targets **WebGL2**, is published as an **ES module**, and can run on a main-thread canvas or an **OffscreenCanvas** in a worker.

## Installing

```bash
npm install @nleidman/particular
```

## Usage

`Engine` takes **CSS layout size** and **device pixel ratio**; internal resolution is `size * pixelRatio`. The scene expects a `Camera` (orthographic or perspective). `Emitter` accepts `EmitterOptions` such as `orientation: 'billboard' | 'free'`, optional `texture`, `atlasLayout`, `modelGeometries`, `useLighting`, and `useAlphaBlending`.

```ts
import {
  Camera,
  Engine,
  Emitter,
  Scene,
  TextureLoader,
  type ParticleBatchOptions,
} from '@nleidman/particular';

const canvas = document.querySelector('canvas') as HTMLCanvasElement;

const engine = new Engine(canvas, {
  size: { x: window.innerWidth, y: window.innerHeight },
  pixelRatio: window.devicePixelRatio || 1,
});

const camera = new Camera(engine, 'orthographic', 1000);
const scene = new Scene({ camera });

const texture = await new TextureLoader(engine).load('/textures/particle_atlas.png');

const emitter = new Emitter(engine, {
  texture,
  orientation: 'billboard',
  atlasLayout: { columns: 4, rows: 4 },
});

scene.add(emitter);
engine.addScene(scene);
engine.start();

const batch: ParticleBatchOptions = {
  lifeTime: 5000,
  count: 200,
  size: 24,
  origin: { x: 400, y: 300 },
  v0: { x: 0, y: -200, z: 0 },
  omega0: 2,
  gravity: { x: 0, y: 400, z: 0 },
  Cd: 0.5,
  Cr: 0.5,
  density: 1.225,
  area: 100,
  mass: 0.01,
  momentOfInertia: 10,
  atlas: { offset: { column: 0, row: 0 } },
  attack: {
    mode: 'none',
    duration: 1,
    bezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
  },
  decay: {
    mode: 'none',
    duration: 1,
    bezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
  },
  spawnSize: 0,
};

const handle = emitter.emit(batch);
// For persistent batches:
// handle.stop();      // graceful stop (lets live particles finish)
// handle.remove();    // immediate removal
// handle.setOrigin(x, y);
```

On resize, call `engine.resize(cssWidth, cssHeight)`; the engine refreshes each scene’s camera projection for the new resolution.

### Optional modules (tree-shakeable)

Optional subsystems are decoupled from `Engine` so unused features (and their shaders) are dropped by bundlers:

```ts
import { BloomEffect, GpuTimer } from '@nleidman/particular';

// Post-processing bloom (enabled by default; register with engine.addEffect / engine.removeEffect)
const bloom = new BloomEffect(engine, {
  threshold: 0.8,
  knee: 0.5,
  intensity: 1.0,
  radius: 1.0,
  quality: 'medium',
});
engine.addEffect(bloom);
bloom.setOptions({ intensity: 1.4 });

// Opt-in WebGL2 GPU frame timing (call timer.dispose() on teardown)
const timer = new GpuTimer(engine);
let handle: { q: WebGLQuery; label: string } | null = null;
// Inside EngineOptions onBeforeDraw / onAfterDraw:
// onBeforeDraw: () => { if (timer.supported && timer.pendingCount < 4) handle = timer.begin('frame'); }
// onAfterDraw: () => { timer.end(handle); handle = null; timer.poll((label, ns) => console.log(label, ns / 1e6)); }
```

## Particle batch options

Shape of `ParticleBatchOptions` (see `src/emitter/types.ts` in the repo):

```ts
export interface ParticleBatchOptions {
  /** Lifetime of a particle batch in **ms**; batch ends after `lifeTime` + `spawnDuration` */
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
  /** Origin in **pixels**, relative to the top-left of the canvas */
  origin: { x: number; y: number };
  /** Initial velocity in **pixels/s**. Each particle gets a random velocity from `-v0` to `v0` per axis before bias/spread. */
  v0: { x: number; y: number; z: number };
  /**
   * Velocity bias in fractions of `v0` per axis (shifts the random range).
   * @default { x: 0, y: 0, z: 0 }
   */
  velocityBias?: { x: number; y: number; z: number };
  /**
   * Per-axis fraction of the full velocity range used for random spread (1 = full range, 0 = no spread).
   * @default { x: 1, y: 1, z: 1 }
   */
  velocitySpread?: { x: number; y: number; z: number };
  /**
   * Initial angular velocity in **rad/s**; each particle uses a random value in [-omega0, omega0].
   */
  omega0: number;
  /**
   * If true, each particle gets a random initial rotation; if false, all start at 0.
   * @default false
   */
  randomStartRotation?: boolean;
  /** Gravity in **pixels/s²** */
  gravity: { x: number; y: number; z: number };
  /**
   * Spawn window in **ms** (particles appear over this duration).
   * @default 0
   */
  spawnDuration?: number;
  /** Drag coefficient (fluid model) */
  Cd: number;
  /** Angular drag coefficient (fluid model) */
  Cr: number;
  /** Fluid density in **kg/kpx³** */
  density: number;
  /** Cross-sectional area in **px²** */
  area: number;
  /** Mass in **kg** */
  mass: number;
  /** Moment of inertia in **kg·px²** */
  momentOfInertia: number;
  /**
   * Atlas frame and optional sweep animation.
   * @default { offset: { column: 0, row: 0 } }
   */
  atlas: {
    offset: { column: number; row: number };
    sweep?: { by: 'column' | 'row'; stepTime: number; stepCount: number };
  };
  /**
   * Age-based size or opacity attack (fade-in from life start).
   * Window: [0, duration]; cubic-bezier easing from 0→1.
   */
  attack?: {
    mode: 'none' | 'size' | 'opacity';
    duration: number;
    bezier: { x1: number; y1: number; x2: number; y2: number };
  };
  /**
   * Age-based size or opacity decay (fade-out toward end of life).
   * Window: [1 − duration, 1]; cubic-bezier easing from 1→0.
   * Independent of attack; size/opacity factors multiply when both apply.
   */
  decay?: {
    mode: 'none' | 'size' | 'opacity';
    duration: number;
    bezier: { x1: number; y1: number; x2: number; y2: number };
  };
  /**
   * Radius of a spherical/circular velocity-biased spawn area in **pixels** (backwards-compatible shorthand for `spawnArea`).
   * Ignored when `spawnArea` is provided.
   * @default 0
   */
  spawnSize?: number;
  /**
   * Configurable spawn origin shape (`ellipse`, `rectangle`, or `line`) with optional 3D depth (`rz` / `depth`),
   * Z-axis `rotation` (radians), and `distribution` (`'velocity-biased' | 'edge' | 'random'`, default `'velocity-biased'`).
   * Takes precedence over `spawnSize` when provided.
   */
  spawnArea?:
    | { shape: 'ellipse'; rx: number; ry: number; rz?: number; rotation?: number; distribution?: 'velocity-biased' | 'edge' | 'random' }
    | { shape: 'rectangle'; width: number; height: number; depth?: number; rotation?: number; distribution?: 'velocity-biased' | 'edge' | 'random' }
    | { shape: 'line'; length: number; rotation?: number; distribution?: 'velocity-biased' | 'edge' | 'random' };
  /**
   * Phong-style material. With a particle texture, Ka and Kd come from the texture; Ks and Ns always come from the batch.
   * RGB in [0, 1]; Ns (shininess) often in ~1–500.
   */
  Ka?: { r: number; g: number; b: number };
  Kd?: { r: number; g: number; b: number };
  Ks?: { r: number; g: number; b: number };
  Ns?: number;
  /**
   * Sway: sideways displacement from smooth 1D gradient Perlin noise (amplitude in **pixels**). 0 = off.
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
  persistent?: boolean | { incrementGeneration?: boolean; prewarm?: boolean };
  /**
   * Smooth 1D Perlin noise modulation applied to spawn rate at each particle's birth time.
   * Reusable `Perlin1DOptions` shape; works for both persistent batches and one-shot batches with `spawnDuration > 0`.
   */
  spawnRateNoise?: {
    strength: number;
    frequency?: number;
    octaves?: 1 | 2 | 3;
    contrast?: number;
    bias?: number;
  };
}
```

`Emitter` merges these with defaults and derives `drag` and `angularDrag` from the physics fields before drawing.

## Demo

From the repository root, run `npm run dev` to open the Vite demo workspace (click to emit, Tweakpane for parameters).
