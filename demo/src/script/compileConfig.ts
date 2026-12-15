import type { ParticleBatchOptions, SpawnArea } from '@nleidman/particular';
import type { Params } from './persistParams';

const DEG_TO_RAD = Math.PI / 180;

function compileSpawnArea(sa: Params['particle']['spawnArea']): SpawnArea {
  const rotation = sa.rotation * DEG_TO_RAD;
  if (sa.shape === 'rectangle') {
    return {
      shape: 'rectangle',
      width: sa.width,
      height: sa.height,
      depth: sa.depth,
      rotation,
      distribution: sa.distribution,
    };
  }
  if (sa.shape === 'line') {
    return {
      shape: 'line',
      length: sa.length,
      rotation,
      distribution: sa.distribution,
    };
  }
  return {
    shape: 'ellipse',
    rx: sa.rx,
    ry: sa.ry,
    rz: sa.rz,
    rotation,
    distribution: sa.distribution,
  };
}

/**
 * Maps current params and click position to a ParticleBatchOptions object for emitting a batch.
 */
export function compileConfig(params: Params, originX: number, originY: number): ParticleBatchOptions {
  const p = params.particle;
  const ph = p.physics;
  const a = p.atlas;
  return {
    lifeTime: p.lifeTime,
    count: p.count,
    size: p.size,
    scale: { ...p.scale },
    origin: { x: originX, y: originY },
    v0: { ...p.v0 },
    velocityBias: { ...p.velocityBias },
    velocitySpread: { ...p.velocitySpread },
    omega0: p.omega0,
    randomStartRotation: p.randomStartRotation,
    gravity: { ...p.gravity },
    spawnDuration: p.spawnDuration,
    Cd: ph.Cd,
    Cr: ph.Cr,
    density: ph.ro / 1000 ** 3,
    area: ph.area,
    mass: ph.mass,
    momentOfInertia: ph.momentOfInertia,
    atlas: {
      offset: { column: a.column, row: a.row },
      sweep: { by: a.sweepBy, stepTime: a.sweepStepTime, stepCount: a.sweepStepCount },
    },
    spawnArea: compileSpawnArea(p.spawnArea),
    attack: {
      mode: p.attack.mode,
      duration: p.attack.duration,
      bezier: { ...p.attack.bezier },
    },
    decay: {
      mode: p.decay.mode,
      duration: p.decay.duration,
      bezier: { ...p.decay.bezier },
    },
    swayStrength: p.swayStrength,
    swayTimeScale: p.swayTimeScale,
    persistent: p.persistent.enabled
      ? {
          incrementGeneration: p.persistent.incrementGeneration,
          prewarm: p.persistent.prewarm,
        }
      : false,
    spawnRateNoise: { ...p.spawnRateNoise },
    Ka: p.useDiffuseAsAmbient ? { r: p.Kd.r, g: p.Kd.g, b: p.Kd.b } : { r: p.Ka.r, g: p.Ka.g, b: p.Ka.b },
    Kd: { r: p.Kd.r, g: p.Kd.g, b: p.Kd.b },
    Ks: { r: p.Ks.r, g: p.Ks.g, b: p.Ks.b },
    Ns: p.Ns,
  };
}
