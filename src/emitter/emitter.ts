import { Engine } from '../engine/engine';
import { Body, type GeometryVAO } from '../entities';
import { Entity } from '../entities/entity/entity';
import type { Geometry } from '../loaders/objectLoader/types';
import { M4 } from '../m4';
import { normalizePerlin1D, PERLIN1D_PERIOD } from '../noise/perlin1d';
import emitterFragmentShader from './emitterFragmentShader.glsl';
import emitterVertexShader from './emitterVertexShader.glsl';
import type {
  BatchHandle,
  EmitOptions,
  EmitterOptions,
  EnvelopeMode,
  ParticleBatchOptions,
  ParticleBatchProcessed,
  ParticleEnvelope,
  PersistentOptions,
  PersistentProcessed,
  SpawnAreaProcessed,
  SpawnDistribution,
  SpawnShape,
} from './types';

/** std140 Emitter block size in floats (includes padding, spawnExtents, persistence, and 1D Perlin spawn-rate noise). */
const EMITTER_UBO_FLOAT_COUNT = 100;
const EMITTER_UBO_BYTE_SIZE = EMITTER_UBO_FLOAT_COUNT * Float32Array.BYTES_PER_ELEMENT;
const INITIAL_UBO_BATCH_CAPACITY = 4;
const BATCH_ID_SPACE = 256 * 256;
const UBO_INDEX_BATCH_AGE = 16;
const UBO_INDEX_BASE_GENERATION = 91;
const UBO_INDEX_TIME_SINCE_STOP = 92;
const UBO_INDEX_NOISE_BASE_PHASE = 93;

const DEFAULT_ENVELOPE: ParticleEnvelope = {
  mode: 'none',
  duration: 1,
  bezier: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function normalizeBatchId(id: number): number {
  return ((Math.floor(id) % BATCH_ID_SPACE) + BATCH_ID_SPACE) % BATCH_ID_SPACE;
}

function envelopeModeToShader(mode: EnvelopeMode): number {
  if (mode === 'size') return 1;
  if (mode === 'opacity') return 2;
  return 0;
}

function clampNonNegative(value: number | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : fallback;
}

function normalizeRotation(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function normalizeDistribution(value: SpawnDistribution | undefined): SpawnDistribution {
  if (value === 'edge' || value === 'random') return value;
  return 'velocity-biased';
}

function spawnShapeToShader(shape: SpawnShape): number {
  if (shape === 'rectangle') return 1;
  if (shape === 'line') return 2;
  return 0;
}

function spawnDistributionToShader(distribution: SpawnDistribution): number {
  if (distribution === 'edge') return 1;
  if (distribution === 'random') return 2;
  return 0;
}

function normalizeSpawnArea(options: ParticleBatchOptions): SpawnAreaProcessed {
  const area = options.spawnArea;
  if (area) {
    const distribution = normalizeDistribution(area.distribution);
    const rotation = normalizeRotation(area.rotation);
    if (area.shape === 'rectangle') {
      return {
        shape: 'rectangle',
        distribution,
        extents: {
          x: clampNonNegative(area.width) * 0.5,
          y: clampNonNegative(area.height) * 0.5,
          z: clampNonNegative(area.depth) * 0.5,
        },
        rotation,
      };
    }
    if (area.shape === 'line') {
      return {
        shape: 'line',
        distribution,
        extents: {
          x: clampNonNegative(area.length) * 0.5,
          y: 0,
          z: 0,
        },
        rotation,
      };
    }
    return {
      shape: 'ellipse',
      distribution,
      extents: {
        x: clampNonNegative(area.rx),
        y: clampNonNegative(area.ry),
        z: clampNonNegative(area.rz),
      },
      rotation,
    };
  }

  const legacyRadius = clampNonNegative(options.spawnSize);
  return {
    shape: 'ellipse',
    distribution: 'velocity-biased',
    extents: { x: legacyRadius, y: legacyRadius, z: legacyRadius },
    rotation: 0,
  };
}

function normalizeEnvelope(envelope: ParticleEnvelope | undefined): ParticleEnvelope {
  const d = envelope ?? DEFAULT_ENVELOPE;
  const mode = d.mode === 'size' || d.mode === 'opacity' ? d.mode : 'none';
  const bezier = d.bezier ?? DEFAULT_ENVELOPE.bezier;
  return {
    mode,
    duration: clamp01(d.duration ?? DEFAULT_ENVELOPE.duration),
    bezier: {
      x1: clamp01(bezier.x1),
      y1: Math.max(-0.5, Math.min(1.5, bezier.y1)),
      x2: clamp01(bezier.x2),
      y2: Math.max(-0.5, Math.min(1.5, bezier.y2)),
    },
  };
}

function normalizePersistent(value: boolean | PersistentOptions | undefined): PersistentProcessed {
  if (!value) {
    return { enabled: false, incrementGeneration: true, prewarm: false };
  }
  if (value === true) {
    return { enabled: true, incrementGeneration: true, prewarm: false };
  }
  return {
    enabled: true,
    incrementGeneration: value.incrementGeneration ?? true,
    prewarm: value.prewarm ?? false,
  };
}

export interface EmitterBatch {
  handleId: number;
  sourceOptions: ParticleBatchOptions;
  particleBatch: ParticleBatchProcessed;
  id: number;
  data: Float32Array;
  startTime: number;
  stopTime: number | null;
}

/** Built-in 4-vertex indexed quad matching plane.obj winding (CCW, +Z normal) and V-flipped UVs. */
const DEFAULT_QUAD_GEOMETRIES: Geometry[] = [
  {
    material: 'default',
    object: 'Plane',
    groups: ['default'],
    data: {
      position: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
      normal: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
      texcoord: [0, 1, 1, 1, 1, 0, 0, 0],
      indices: [0, 1, 2, 0, 2, 3],
    },
  },
];

export class Emitter extends Entity {
  private readonly particleBuffer: WebGLBuffer;
  private readonly uboBatchStrideBytes: number;
  private readonly uboBatchStrideFloats: number;
  private uboCapacityBatches = 0;
  private uboStaging = new Float32Array(0);
  private readonly activeDrawBatches: EmitterBatch[] = [];
  private readonly simplexNoise: WebGLTexture;
  /** 1x1 white texture used when no particle texture is set (keeps sampler valid). */
  private readonly whiteTexture: WebGLTexture;
  private particleTexture?: WebGLTexture;
  private atlasLayout: { rows: number; columns: number };
  private objects: GeometryVAO[];

  private readonly uBillboard: WebGLUniformLocation | null;
  private readonly uUseLighting: WebGLUniformLocation | null;
  private readonly uUseTexture: WebGLUniformLocation | null;
  private readonly uPixelRatio: WebGLUniformLocation | null;

  private batches: EmitterBatch[] = [];
  private nextHandleId = 1;

  constructor(
    engine: Engine,
    private options: EmitterOptions,
  ) {
    super(engine, engine.createProgramFromShaders(emitterVertexShader, emitterFragmentShader));
    const gl = this.gl;

    this.atlasLayout = this.options.atlasLayout ?? { rows: 1, columns: 1 };
    this.simplexNoise = engine.getSharedSimplexTexture();

    const whiteTex = gl.createTexture();
    if (!whiteTex) throw new Error('Failed to create whiteTexture');
    this.whiteTexture = whiteTex;
    gl.bindTexture(gl.TEXTURE_2D, whiteTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    const particleBuffer = this.gl.createBuffer();
    if (!particleBuffer) {
      throw new Error('Failed to create particleBuffer');
    }
    this.particleBuffer = particleBuffer;
    const rawAlign = Math.max(4, engine.uniformBufferOffsetAlignment);
    const byteAlign = rawAlign % 4 === 0 ? rawAlign : rawAlign * 4;
    this.uboBatchStrideBytes = Math.ceil(EMITTER_UBO_BYTE_SIZE / byteAlign) * byteAlign;
    this.uboBatchStrideFloats = this.uboBatchStrideBytes / Float32Array.BYTES_PER_ELEMENT;
    gl.uniformBlockBinding(this.program, gl.getUniformBlockIndex(this.program, 'Emitter'), Engine.BindingPoints.Emitter);
    this.ensureUboCapacity(INITIAL_UBO_BATCH_CAPACITY);
    gl.bindBuffer(gl.UNIFORM_BUFFER, null);

    this.particleTexture = options.texture;

    // Bind constant sampler texture units once (uSimplexTexture -> 0, uParticleTexture -> 1).
    gl.useProgram(this.program);
    const uSimplexTexture = gl.getUniformLocation(this.program, 'uSimplexTexture');
    if (uSimplexTexture !== null) gl.uniform1i(uSimplexTexture, 0);
    const uParticleTexture = gl.getUniformLocation(this.program, 'uParticleTexture');
    if (uParticleTexture !== null) gl.uniform1i(uParticleTexture, 1);

    this.uBillboard = gl.getUniformLocation(this.program, 'uBillboard');
    this.uUseLighting = gl.getUniformLocation(this.program, 'uUseLighting');
    this.uUseTexture = gl.getUniformLocation(this.program, 'uUseTexture');
    this.uPixelRatio = gl.getUniformLocation(this.program, 'uPixelRatio');

    const geometries = options.modelGeometries?.length ? options.modelGeometries : DEFAULT_QUAD_GEOMETRIES;
    this.objects = Body.createVAOs(engine, this.program, geometries).objects;
  }

  setTexture(texture: WebGLTexture | null | undefined) {
    this.particleTexture = texture ?? undefined;
  }

  setUseLighting(use: boolean) {
    this.options.useLighting = use;
  }

  setUseAlphaBlending(use: boolean) {
    this.options.useAlphaBlending = use;
  }

  processParticleBatchOptions(options: ParticleBatchOptions): ParticleBatchProcessed {
    return {
      ...options,
      scale: options.scale ?? { x: 1, y: 1, z: 1 },
      velocityBias: options.velocityBias ?? { x: 0, y: 0, z: 0 },
      velocitySpread: options.velocitySpread ?? { x: 1, y: 1, z: 1 },
      spawnDuration: options.spawnDuration ?? 0,
      spawnSize: clampNonNegative(options.spawnSize),
      spawnArea: normalizeSpawnArea(options),
      atlas: options.atlas ?? { offset: { column: 0, row: 0 } },
      attack: normalizeEnvelope(options.attack),
      decay: normalizeEnvelope(options.decay),
      randomStartRotation: options.randomStartRotation ?? false,
      drag: options.Cd === 0 ? 0 : (options.Cd * options.density * options.area) / (2 * options.mass),
      angularDrag: options.Cr === 0 ? 0 : (options.Cr * options.density * options.area) / (2 * options.momentOfInertia),
      Ka: options.Ka ?? { r: 1, g: 1, b: 1 },
      Kd: options.Kd ?? { r: 1, g: 1, b: 1 },
      Ks: options.Ks ?? { r: 1, g: 1, b: 1 },
      Ns: options.Ns ?? 64,
      swayStrength: options.swayStrength ?? 0,
      swayTimeScale: options.swayTimeScale ?? 0.04,
      persistent: normalizePersistent(options.persistent),
      spawnRateNoise: normalizePerlin1D(options.spawnRateNoise),
    };
  }

  createBatch(
    options: ParticleBatchOptions,
    id: number,
    startTime: number,
    handleId = this.nextHandleId++,
    stopTime: number | null = null,
  ): EmitterBatch {
    const particleBatch = this.processParticleBatchOptions(options);
    // World position in logical (CSS) pixels; vertex shader scales by uPixelRatio for physical output
    const logicalHeight = this.engine.resolution.y / this.engine.pixelRatio;
    const world = M4.translation(particleBatch.origin.x, logicalHeight - particleBatch.origin.y, 0);
    const spawnRotCos = Math.cos(particleBatch.spawnArea.rotation);
    const spawnRotSin = Math.sin(particleBatch.spawnArea.rotation);

    const lifeSec = Math.max(1e-4, particleBatch.lifeTime / 1000);
    const spawnSec = Math.max(0, particleBatch.spawnDuration / 1000);
    const effectiveSpawnWindow = particleBatch.persistent.enabled ? (spawnSec > 0 ? spawnSec : lifeSec) : spawnSec;
    const cycleDuration = particleBatch.persistent.enabled ? Math.max(lifeSec, effectiveSpawnWindow) : lifeSec + spawnSec;

    // particle buffer data, structured using std140 layout
    const particleBufferData = new Float32Array([
      ...world.toData(),
      /* Time Block */
      0, // age (or cycleTime in persistent mode) in seconds, filled in draw method
      id, // batch hash, mod 256^2
      lifeSec, // lifetime in seconds
      0, // padding

      // vec3 and a padding byte
      particleBatch.gravity.x, // gravity x
      particleBatch.gravity.y, // gravity y
      particleBatch.gravity.z, // gravity z
      0, // padding

      // vec3 v0, vec3 velocitySpread (std140: each vec3 + padding)
      particleBatch.v0.x,
      particleBatch.v0.y,
      particleBatch.v0.z,
      0, // padding

      particleBatch.velocitySpread.x,
      particleBatch.velocitySpread.y,
      particleBatch.velocitySpread.z,
      0, // padding

      // vec3 velocityBias, float size
      particleBatch.velocityBias.x,
      particleBatch.velocityBias.y,
      particleBatch.velocityBias.z,
      particleBatch.size, // size in pixels

      // 4 floats
      particleBatch.drag,
      particleBatch.angularDrag,
      spawnSec, // spawn duration in seconds
      spawnShapeToShader(particleBatch.spawnArea.shape),

      envelopeModeToShader(particleBatch.decay.mode),
      particleBatch.decay.duration,
      particleBatch.omega0,
      spawnDistributionToShader(particleBatch.spawnArea.distribution),

      particleBatch.decay.bezier.x1,
      particleBatch.decay.bezier.y1,
      particleBatch.decay.bezier.x2,
      particleBatch.decay.bezier.y2,

      this.atlasLayout.columns,
      this.atlasLayout.rows,

      // vec2 atlasOffset, float randomStartRotation, pad (align vec2), vec2 spawnRotation
      particleBatch.atlas.offset.column,
      particleBatch.atlas.offset.row,
      particleBatch.randomStartRotation ? 1 : 0,
      0, // std140: align spawnRotation vec2 to 8-byte boundary
      spawnRotCos,
      spawnRotSin,

      // vec3 and a padding byte
      particleBatch.atlas?.sweep?.by !== 'column' ? 0 : 1,
      (particleBatch.atlas?.sweep?.stepTime ?? 0) / 1000,
      particleBatch.atlas?.sweep?.stepCount ?? 0,
      0, // padding

      // vec3 particleScaleVec (std140: vec3 + padding)
      particleBatch.scale.x,
      particleBatch.scale.y,
      particleBatch.scale.z,
      0, // padding

      // Material (std140: vec3 + float padding each, then float Ns)
      particleBatch.Ka.r,
      particleBatch.Ka.g,
      particleBatch.Ka.b,
      0, // padding

      particleBatch.Kd.r,
      particleBatch.Kd.g,
      particleBatch.Kd.b,
      0, // padding

      particleBatch.Ks.r,
      particleBatch.Ks.g,
      particleBatch.Ks.b,
      particleBatch.Ns,

      particleBatch.swayStrength,
      particleBatch.swayTimeScale,
      envelopeModeToShader(particleBatch.attack.mode),
      particleBatch.attack.duration,

      particleBatch.attack.bezier.x1,
      particleBatch.attack.bezier.y1,
      particleBatch.attack.bezier.x2,
      particleBatch.attack.bezier.y2,

      // vec3 spawnExtents (std140: vec3 + padding)
      particleBatch.spawnArea.extents.x,
      particleBatch.spawnArea.extents.y,
      particleBatch.spawnArea.extents.z,
      0, // padding

      // Persistence & runtime timing (indices 88..91)
      particleBatch.persistent.enabled ? 1 : 0,
      particleBatch.persistent.incrementGeneration ? 1 : 0,
      cycleDuration,
      0, // baseGeneration, filled in draw method

      // Stop & 1D Perlin spawn-rate noise (indices 92..95)
      -1, // timeSinceStop, filled in draw method
      0, // noiseBasePhase, filled in draw method
      particleBatch.spawnRateNoise.strength,
      particleBatch.spawnRateNoise.frequency,

      // 1D Perlin shaping & effective spawn window (indices 96..99)
      particleBatch.spawnRateNoise.octaves,
      particleBatch.spawnRateNoise.contrast,
      particleBatch.spawnRateNoise.bias,
      effectiveSpawnWindow,
    ]);

    return {
      handleId,
      sourceOptions: { ...options, origin: { ...options.origin } },
      particleBatch,
      id,
      data: particleBufferData,
      startTime,
      stopTime,
    };
  }

  private findBatchIndex(handleId: number): number {
    for (let i = 0; i < this.batches.length; i++) {
      if (this.batches[i].handleId === handleId) return i;
    }
    return -1;
  }

  private createBatchHandle(handleId: number): BatchHandle {
    return {
      id: handleId,
      stop: () => {
        const index = this.findBatchIndex(handleId);
        if (index === -1) return;
        const batch = this.batches[index];
        if (batch.stopTime === null) {
          batch.stopTime = this.engine.now();
        }
      },
      remove: () => {
        const index = this.findBatchIndex(handleId);
        if (index !== -1) {
          this.batches.splice(index, 1);
        }
      },
      setOrigin: (x: number, y: number) => {
        const index = this.findBatchIndex(handleId);
        if (index === -1) return;
        const batch = this.batches[index];
        batch.sourceOptions.origin = { x, y };
        batch.particleBatch.origin = { x, y };
        const logicalHeight = this.engine.resolution.y / this.engine.pixelRatio;
        const worldData = M4.translation(x, logicalHeight - y, 0).toData();
        batch.data.set(worldData, 0);
      },
      update: (options: Partial<ParticleBatchOptions>) => {
        const index = this.findBatchIndex(handleId);
        if (index === -1) return;
        const batch = this.batches[index];
        const merged: ParticleBatchOptions = {
          ...batch.sourceOptions,
          ...options,
          origin: options.origin ? { ...options.origin } : { ...batch.particleBatch.origin },
        };
        this.batches[index] = this.createBatch(merged, batch.id, batch.startTime, batch.handleId, batch.stopTime);
      },
      isActive: () => this.findBatchIndex(handleId) !== -1,
    };
  }

  emit(options: ParticleBatchOptions, emitOptions?: EmitOptions): BatchHandle {
    const startTime =
      emitOptions?.startTime !== undefined && Number.isFinite(emitOptions.startTime) ? emitOptions.startTime : this.engine.now();
    const id =
      emitOptions?.id !== undefined && Number.isFinite(emitOptions.id)
        ? normalizeBatchId(emitOptions.id)
        : Math.floor(Math.random() * BATCH_ID_SPACE);
    const handleId = this.nextHandleId++;
    const batch = this.createBatch(options, id, startTime, handleId, null);
    this.batches.push(batch);
    return this.createBatchHandle(handleId);
  }

  /** Gracefully stop all active batches (halts new spawns; live particles finish their lifetime). */
  stopAll(): void {
    const now = this.engine.now();
    for (let i = 0; i < this.batches.length; i++) {
      if (this.batches[i].stopTime === null) {
        this.batches[i].stopTime = now;
      }
    }
  }

  /** Immediately remove all active batches. */
  clear(): void {
    this.batches.length = 0;
  }

  /** Apply new options to all existing batches, preserving each batch's origin, id, startTime, and stop state. */
  updateBatches(options: ParticleBatchOptions) {
    for (let index = 0; index < this.batches.length; index++) {
      const batch = this.batches[index];
      const optionsWithBatchOrigin: ParticleBatchOptions = {
        ...options,
        origin: { ...batch.particleBatch.origin },
      };
      this.batches[index] = this.createBatch(optionsWithBatchOrigin, batch.id, batch.startTime, batch.handleId, batch.stopTime);
    }
  }

  hasActiveContent(): boolean {
    return this.batches.length > 0;
  }

  /** Readonly view of active particle batches (zero-allocation; used e.g. by debug overlays). */
  getBatches(): readonly EmitterBatch[] {
    return this.batches;
  }

  /** Remove and return all batches (e.g. before replacing this emitter). */
  takeBatches(): EmitterBatch[] {
    const b = this.batches;
    this.batches = [];
    return b;
  }

  /** Adopt batches from another emitter (e.g. after orientation switch). */
  receiveBatches(batches: EmitterBatch[]): void {
    this.batches = batches;
    for (let i = 0; i < batches.length; i++) {
      if (batches[i].handleId >= this.nextHandleId) {
        this.nextHandleId = batches[i].handleId + 1;
      }
    }
  }

  private ensureUboCapacity(batchCount: number): void {
    if (batchCount <= this.uboCapacityBatches) return;
    let nextCapacity = Math.max(INITIAL_UBO_BATCH_CAPACITY, this.uboCapacityBatches);
    while (nextCapacity < batchCount) {
      nextCapacity *= 2;
    }
    this.uboStaging = new Float32Array(nextCapacity * this.uboBatchStrideFloats);
    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, this.particleBuffer);
    this.gl.bufferData(this.gl.UNIFORM_BUFFER, this.uboStaging.byteLength, this.gl.DYNAMIC_DRAW);
    this.uboCapacityBatches = nextCapacity;
  }

  draw(time: number) {
    if (this.batches.length === 0) return;

    // Pass 1: Cull expired batches and update live batch timing before touching GL state.
    this.activeDrawBatches.length = 0;
    for (let index = 0; index < this.batches.length; index++) {
      const batch = this.batches[index];
      const { particleBatch, startTime, stopTime, data } = batch;
      const lifeTime = particleBatch.lifeTime;
      const elapsedMs = time - startTime;

      if (particleBatch.persistent.enabled) {
        if (stopTime !== null && time - stopTime > lifeTime) {
          this.batches.splice(index, 1);
          index--;
          continue;
        }
        if (elapsedMs < 0) {
          continue;
        }
        const lifeSec = Math.max(1e-4, lifeTime / 1000);
        const spawnSec = Math.max(0, particleBatch.spawnDuration / 1000);
        const effectiveSpawnWindow = spawnSec > 0 ? spawnSec : lifeSec;
        const cycleDuration = Math.max(lifeSec, effectiveSpawnWindow);
        const effectiveElapsedSec = elapsedMs / 1000 + (particleBatch.persistent.prewarm ? cycleDuration : 0);
        const baseGen = Math.floor(effectiveElapsedSec / cycleDuration);
        const cycleTime = effectiveElapsedSec - baseGen * cycleDuration;
        // Keep exact in float32 while remaining >= 65536 after cycle 65535 and seamless mod 65536 in GLSL
        const wrappedBaseGen = baseGen < 65536 ? baseGen : 65536 + (baseGen % 65536);
        const freq = particleBatch.spawnRateNoise.frequency;
        const noiseBasePhase = freq > 0 ? (((baseGen * cycleDuration * freq) % PERLIN1D_PERIOD) + PERLIN1D_PERIOD) % PERLIN1D_PERIOD : 0;

        data[UBO_INDEX_BATCH_AGE] = cycleTime;
        data[UBO_INDEX_BASE_GENERATION] = wrappedBaseGen;
        data[UBO_INDEX_TIME_SINCE_STOP] = stopTime !== null && time >= stopTime ? (time - stopTime) / 1000 : -1;
        data[UBO_INDEX_NOISE_BASE_PHASE] = noiseBasePhase;
      } else {
        const effectiveStopWindow =
          stopTime !== null ? Math.min(particleBatch.spawnDuration, Math.max(0, stopTime - startTime)) : particleBatch.spawnDuration;
        if (elapsedMs > lifeTime + effectiveStopWindow) {
          this.batches.splice(index, 1);
          index--;
          continue;
        }
        if (elapsedMs < 0) {
          continue;
        }

        data[UBO_INDEX_BATCH_AGE] = elapsedMs / 1000;
        data[UBO_INDEX_BASE_GENERATION] = 0;
        data[UBO_INDEX_TIME_SINCE_STOP] = stopTime !== null && time >= stopTime ? (time - stopTime) / 1000 : -1;
        data[UBO_INDEX_NOISE_BASE_PHASE] = 0;
      }

      this.activeDrawBatches.push(batch);
    }

    const drawCount = this.activeDrawBatches.length;
    if (drawCount === 0) return;

    const gl = this.engine.gl;

    // Pass 2: Pack all active batches into one aligned staging range and upload once (avoids mid-frame UBO stalls).
    this.ensureUboCapacity(drawCount);
    for (let i = 0; i < drawCount; i++) {
      this.uboStaging.set(this.activeDrawBatches[i].data, i * this.uboBatchStrideFloats);
    }
    const uploadFloatCount = (drawCount - 1) * this.uboBatchStrideFloats + EMITTER_UBO_FLOAT_COUNT;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.particleBuffer);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.uboStaging, 0, uploadFloatCount);

    // Pass 3: Bind emitter pipeline state and issue instanced draws per batch via bindBufferRange.
    gl.useProgram(this.program);

    // Bind simplex noise for sway (unit 0) and particle texture (unit 1; 1x1 white fallback keeps sampler valid).
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.simplexNoise);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.particleTexture ?? this.whiteTexture);

    gl.uniform1f(this.uBillboard, this.options.orientation === 'billboard' ? 1.0 : 0.0);
    gl.uniform1f(this.uUseLighting, this.options.useLighting !== false ? 1.0 : 0.0);
    gl.uniform1f(this.uUseTexture, this.particleTexture ? 1.0 : 0.0);
    if (this.uPixelRatio) gl.uniform1f(this.uPixelRatio, this.engine.pixelRatio);

    const useAlphaBlending = this.options.useAlphaBlending !== false;
    if (useAlphaBlending) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.DEPTH_TEST);
    } else {
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
    }

    const singleObject = this.objects.length === 1 ? this.objects[0] : null;
    if (singleObject) {
      gl.bindVertexArray(singleObject.vao);
    }

    for (let i = 0; i < drawCount; i++) {
      const { particleBatch } = this.activeDrawBatches[i];
      gl.bindBufferRange(
        gl.UNIFORM_BUFFER,
        Engine.BindingPoints.Emitter,
        this.particleBuffer,
        i * this.uboBatchStrideBytes,
        EMITTER_UBO_BYTE_SIZE,
      );

      if (singleObject) {
        if (singleObject.indexCount > 0) {
          gl.drawElementsInstanced(gl.TRIANGLES, singleObject.indexCount, singleObject.indexType, 0, particleBatch.count);
        } else {
          gl.drawArraysInstanced(gl.TRIANGLES, 0, singleObject.vertexCount, particleBatch.count);
        }
      } else {
        for (let j = 0; j < this.objects.length; j++) {
          const obj = this.objects[j];
          gl.bindVertexArray(obj.vao);
          if (obj.indexCount > 0) {
            gl.drawElementsInstanced(gl.TRIANGLES, obj.indexCount, obj.indexType, 0, particleBatch.count);
          } else {
            gl.drawArraysInstanced(gl.TRIANGLES, 0, obj.vertexCount, particleBatch.count);
          }
        }
      }
    }

    this.activeDrawBatches.length = 0;
    gl.bindVertexArray(null);
    if (useAlphaBlending) {
      this.engine.resetBlend();
      gl.enable(gl.DEPTH_TEST);
    }

    gl.bindBuffer(gl.UNIFORM_BUFFER, null);
  }

  /**
   * Release WebGL resources owned by this Emitter (UBO, fallback white texture, VAOs/VBOs/EBOs, and program).
   * Does not delete Engine's shared simplex noise texture or user-supplied particleTexture. Idempotent.
   */
  override dispose(): void {
    if (this.disposed) return;
    this.batches.length = 0;
    this.activeDrawBatches.length = 0;
    this.uboStaging = new Float32Array(0);
    this.uboCapacityBatches = 0;
    this.gl.deleteBuffer(this.particleBuffer);
    this.gl.deleteTexture(this.whiteTexture);
    Body.disposeVAOs(this.gl, this.objects);
    super.dispose();
  }
}
