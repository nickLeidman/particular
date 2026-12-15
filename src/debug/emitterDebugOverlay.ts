import { Emitter, type EmitterBatch } from '../emitter/emitter';
import { Engine } from '../engine/engine';
import { Scene } from '../scene/scene';
import debugLineFragmentShader from './debugLineFragmentShader.glsl';
import debugLineVertexShader from './debugLineVertexShader.glsl';

/** RGBA color tuple with channels in [0, 1]. */
export type DebugColor = readonly [number, number, number, number];

export type EmitterDebugOverlayTarget = Scene | Emitter | readonly Emitter[];

export interface EmitterDebugOverlayOptions {
  /** Draw a crosshair at each active batch origin. @default true */
  showCenter?: boolean;
  /** Draw the outline of each active batch's spawn area (ellipse/ellipsoid, rectangle/box, or line). @default true */
  showSpawnArea?: boolean;
  /** Half-size of the center crosshair in logical CSS pixels. @default 6 */
  centerSize?: number;
  /** RGBA color for emitter center markers. @default [1, 0.92, 0.25, 1] */
  centerColor?: DebugColor;
  /** RGBA color for active spawn area outlines. @default [0, 0.9, 1, 0.9] */
  spawnAreaColor?: DebugColor;
  /** RGBA color for gracefully stopping (draining) batches. @default [1, 0.6, 0.15, 0.8] */
  stoppingColor?: DebugColor;
  /** Number of line segments used to approximate ellipses/ellipsoids. @default 48 */
  ellipseSegments?: number;
}

interface MeshRange {
  offset: number;
  count: number;
}

interface DebugGpuResources {
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  uOrigin: WebGLUniformLocation | null;
  uExtents: WebGLUniformLocation | null;
  uRotation: WebGLUniformLocation | null;
  uPixelRatio: WebGLUniformLocation | null;
  uColor: WebGLUniformLocation | null;
  crosshair: MeshRange;
  line: MeshRange;
  rect2d: MeshRange;
  box3d: MeshRange;
  ellipse2d: MeshRange;
  ellipsoid3d: MeshRange;
}

const DEFAULT_CENTER_COLOR: DebugColor = [1.0, 0.92, 0.25, 1.0];
const DEFAULT_SPAWN_AREA_COLOR: DebugColor = [0.0, 0.9, 1.0, 0.9];
const DEFAULT_STOPPING_COLOR: DebugColor = [1.0, 0.6, 0.15, 0.8];

function pushSegment(out: number[], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
  out.push(x0, y0, z0, x1, y1, z1);
}

function buildUnitGeometry(ellipseSegments: number): {
  vertices: Float32Array;
  crosshair: MeshRange;
  line: MeshRange;
  rect2d: MeshRange;
  box3d: MeshRange;
  ellipse2d: MeshRange;
  ellipsoid3d: MeshRange;
} {
  const data: number[] = [];
  const vertexCount = () => data.length / 3;

  // Crosshair (axis-aligned XY plus sign)
  const crosshairOffset = vertexCount();
  pushSegment(data, -1, 0, 0, 1, 0, 0);
  pushSegment(data, 0, -1, 0, 0, 1, 0);
  const crosshair: MeshRange = { offset: crosshairOffset, count: vertexCount() - crosshairOffset };

  // Unit line along X
  const lineOffset = vertexCount();
  pushSegment(data, -1, 0, 0, 1, 0, 0);
  const line: MeshRange = { offset: lineOffset, count: vertexCount() - lineOffset };

  // Unit 2D rectangle on XY plane
  const rect2dOffset = vertexCount();
  pushSegment(data, -1, -1, 0, 1, -1, 0);
  pushSegment(data, 1, -1, 0, 1, 1, 0);
  pushSegment(data, 1, 1, 0, -1, 1, 0);
  pushSegment(data, -1, 1, 0, -1, -1, 0);
  const rect2d: MeshRange = { offset: rect2dOffset, count: vertexCount() - rect2dOffset };

  // Unit 3D wireframe box
  const box3dOffset = vertexCount();
  // Back face (z = -1)
  pushSegment(data, -1, -1, -1, 1, -1, -1);
  pushSegment(data, 1, -1, -1, 1, 1, -1);
  pushSegment(data, 1, 1, -1, -1, 1, -1);
  pushSegment(data, -1, 1, -1, -1, -1, -1);
  // Front face (z = +1)
  pushSegment(data, -1, -1, 1, 1, -1, 1);
  pushSegment(data, 1, -1, 1, 1, 1, 1);
  pushSegment(data, 1, 1, 1, -1, 1, 1);
  pushSegment(data, -1, 1, 1, -1, -1, 1);
  // Depth edges
  pushSegment(data, -1, -1, -1, -1, -1, 1);
  pushSegment(data, 1, -1, -1, 1, -1, 1);
  pushSegment(data, 1, 1, -1, 1, 1, 1);
  pushSegment(data, -1, 1, -1, -1, 1, 1);
  const box3d: MeshRange = { offset: box3dOffset, count: vertexCount() - box3dOffset };

  // Unit ellipse (XY ring) + orthogonal XZ & YZ rings for 3D ellipsoid
  const ellipseOffset = vertexCount();
  const step = (Math.PI * 2) / ellipseSegments;
  // XY ring
  for (let i = 0; i < ellipseSegments; i++) {
    const a0 = i * step;
    const a1 = (i + 1) * step;
    pushSegment(data, Math.cos(a0), Math.sin(a0), 0, Math.cos(a1), Math.sin(a1), 0);
  }
  const ellipse2d: MeshRange = { offset: ellipseOffset, count: vertexCount() - ellipseOffset };

  // XZ ring
  for (let i = 0; i < ellipseSegments; i++) {
    const a0 = i * step;
    const a1 = (i + 1) * step;
    pushSegment(data, Math.cos(a0), 0, Math.sin(a0), Math.cos(a1), 0, Math.sin(a1));
  }
  // YZ ring
  for (let i = 0; i < ellipseSegments; i++) {
    const a0 = i * step;
    const a1 = (i + 1) * step;
    pushSegment(data, 0, Math.cos(a0), Math.sin(a0), 0, Math.cos(a1), Math.sin(a1));
  }
  const ellipsoid3d: MeshRange = { offset: ellipseOffset, count: vertexCount() - ellipseOffset };

  return {
    vertices: new Float32Array(data),
    crosshair,
    line,
    rect2d,
    box3d,
    ellipse2d,
    ellipsoid3d,
  };
}

/**
 * Opt-in WebGL debug overlay that renders emitter batch centers and spawn area outlines
 * on top of the scene after post-processing. GPU resources are lazily allocated on first draw.
 */
export class EmitterDebugOverlay {
  private readonly engine: Engine;
  private target: EmitterDebugOverlayTarget;
  private showCenter: boolean;
  private showSpawnArea: boolean;
  private centerSize: number;
  private centerColor: DebugColor;
  private spawnAreaColor: DebugColor;
  private stoppingColor: DebugColor;
  private readonly ellipseSegments: number;

  private enabled = false;
  private gpu: DebugGpuResources | null = null;
  private readonly overlayCallback: () => void;

  constructor(engine: Engine, target: EmitterDebugOverlayTarget, options?: EmitterDebugOverlayOptions) {
    this.engine = engine;
    this.target = target;
    this.showCenter = options?.showCenter ?? true;
    this.showSpawnArea = options?.showSpawnArea ?? true;
    this.centerSize = options?.centerSize ?? 6;
    this.centerColor = options?.centerColor ?? DEFAULT_CENTER_COLOR;
    this.spawnAreaColor = options?.spawnAreaColor ?? DEFAULT_SPAWN_AREA_COLOR;
    this.stoppingColor = options?.stoppingColor ?? DEFAULT_STOPPING_COLOR;
    this.ellipseSegments = Math.max(8, Math.round(options?.ellipseSegments ?? 48));

    this.overlayCallback = () => this.draw();
  }

  /** Replace the observed Scene or Emitter(s). */
  setTarget(target: EmitterDebugOverlayTarget): void {
    this.target = target;
  }

  /** Update visual options at runtime. */
  setOptions(options: Omit<EmitterDebugOverlayOptions, 'ellipseSegments'>): void {
    if (options.showCenter !== undefined) this.showCenter = options.showCenter;
    if (options.showSpawnArea !== undefined) this.showSpawnArea = options.showSpawnArea;
    if (options.centerSize !== undefined) this.centerSize = options.centerSize;
    if (options.centerColor !== undefined) this.centerColor = options.centerColor;
    if (options.spawnAreaColor !== undefined) this.spawnAreaColor = options.spawnAreaColor;
    if (options.stoppingColor !== undefined) this.stoppingColor = options.stoppingColor;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  enable(): void {
    if (this.enabled) return;
    this.enabled = true;
    this.engine.attachOverlay(this.overlayCallback);
  }

  disable(): void {
    if (!this.enabled) return;
    this.enabled = false;
    this.engine.removeOverlay(this.overlayCallback);
  }

  setEnabled(enabled: boolean): void {
    if (enabled) {
      this.enable();
    } else {
      this.disable();
    }
  }

  /** Release WebGL resources and detach from Engine. */
  dispose(): void {
    this.disable();
    if (!this.gpu) return;
    const gl = this.engine.gl;
    gl.deleteVertexArray(this.gpu.vao);
    gl.deleteBuffer(this.gpu.vbo);
    gl.deleteProgram(this.gpu.program);
    this.gpu = null;
  }

  private ensureGpuResources(): DebugGpuResources {
    if (this.gpu) return this.gpu;

    const gl = this.engine.gl;
    const program = this.engine.createProgramFromShaders(debugLineVertexShader, debugLineFragmentShader);

    const cameraBlockIndex = gl.getUniformBlockIndex(program, 'Camera');
    if (cameraBlockIndex !== gl.INVALID_INDEX) {
      gl.uniformBlockBinding(program, cameraBlockIndex, Engine.BindingPoints.Camera);
    }

    const geometry = buildUnitGeometry(this.ellipseSegments);
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) {
      throw new Error('EmitterDebugOverlay: failed to create WebGL buffers');
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, geometry.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.gpu = {
      program,
      vao,
      vbo,
      uOrigin: gl.getUniformLocation(program, 'uOrigin'),
      uExtents: gl.getUniformLocation(program, 'uExtents'),
      uRotation: gl.getUniformLocation(program, 'uRotation'),
      uPixelRatio: gl.getUniformLocation(program, 'uPixelRatio'),
      uColor: gl.getUniformLocation(program, 'uColor'),
      crosshair: geometry.crosshair,
      line: geometry.line,
      rect2d: geometry.rect2d,
      box3d: geometry.box3d,
      ellipse2d: geometry.ellipse2d,
      ellipsoid3d: geometry.ellipsoid3d,
    };

    return this.gpu;
  }

  private hasAnyBatches(): boolean {
    if (this.target instanceof Scene) {
      const entities = this.target.getEntities();
      for (let i = 0; i < entities.length; i++) {
        const entity = entities[i];
        if (entity instanceof Emitter && entity.getBatches().length > 0) {
          return true;
        }
      }
      return false;
    }
    if (this.target instanceof Emitter) {
      return this.target.getBatches().length > 0;
    }
    for (let i = 0; i < this.target.length; i++) {
      if (this.target[i].getBatches().length > 0) return true;
    }
    return false;
  }

  private drawBatches(gpu: DebugGpuResources, batches: readonly EmitterBatch[], logicalHeight: number): void {
    const gl = this.engine.gl;

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const { origin, spawnArea } = batch.particleBatch;
      const originX = origin.x;
      const originY = logicalHeight - origin.y;
      const isStopping = batch.stopTime !== null;

      gl.uniform2f(gpu.uOrigin, originX, originY);

      if (this.showSpawnArea) {
        const { shape, extents, rotation } = spawnArea;
        if (extents.x > 1e-6 || extents.y > 1e-6 || extents.z > 1e-6) {
          const outlineColor = isStopping ? this.stoppingColor : this.spawnAreaColor;
          gl.uniform4f(gpu.uColor, outlineColor[0], outlineColor[1], outlineColor[2], outlineColor[3]);
          gl.uniform3f(gpu.uExtents, extents.x, extents.y, extents.z);
          gl.uniform2f(gpu.uRotation, Math.cos(rotation), Math.sin(rotation));

          let range: MeshRange;
          if (shape === 'line') {
            range = gpu.line;
          } else if (shape === 'rectangle') {
            range = extents.z > 1e-6 ? gpu.box3d : gpu.rect2d;
          } else {
            range = extents.z > 1e-6 ? gpu.ellipsoid3d : gpu.ellipse2d;
          }
          gl.drawArrays(gl.LINES, range.offset, range.count);
        }
      }

      if (this.showCenter && this.centerSize > 0) {
        const centerColor = isStopping ? this.stoppingColor : this.centerColor;
        gl.uniform4f(gpu.uColor, centerColor[0], centerColor[1], centerColor[2], centerColor[3]);
        gl.uniform3f(gpu.uExtents, this.centerSize, this.centerSize, 0);
        gl.uniform2f(gpu.uRotation, 1, 0);
        gl.drawArrays(gl.LINES, gpu.crosshair.offset, gpu.crosshair.count);
      }
    }
  }

  /** Render debug geometry immediately into the current WebGL framebuffer. */
  draw(): void {
    if (!this.showCenter && !this.showSpawnArea) return;
    if (!this.hasAnyBatches()) return;

    const gpu = this.ensureGpuResources();
    const gl = this.engine.gl;
    const logicalHeight = this.engine.resolution.y / this.engine.pixelRatio;

    const blendWasEnabled = gl.isEnabled(gl.BLEND);
    const blendSrc = gl.getParameter(gl.BLEND_SRC_RGB);
    const blendDst = gl.getParameter(gl.BLEND_DST_RGB);
    const depthTestWasEnabled = gl.isEnabled(gl.DEPTH_TEST);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);

    gl.useProgram(gpu.program);
    gl.uniform1f(gpu.uPixelRatio, this.engine.pixelRatio);
    gl.bindVertexArray(gpu.vao);

    if (this.target instanceof Scene) {
      this.target.bindUniformBuffers();
      const entities = this.target.getEntities();
      for (let i = 0; i < entities.length; i++) {
        const entity = entities[i];
        if (entity instanceof Emitter) {
          this.drawBatches(gpu, entity.getBatches(), logicalHeight);
        }
      }
    } else if (this.target instanceof Emitter) {
      this.drawBatches(gpu, this.target.getBatches(), logicalHeight);
    } else {
      for (let i = 0; i < this.target.length; i++) {
        this.drawBatches(gpu, this.target[i].getBatches(), logicalHeight);
      }
    }

    gl.bindVertexArray(null);

    if (blendWasEnabled) {
      gl.enable(gl.BLEND);
      gl.blendFunc(blendSrc, blendDst);
    } else {
      gl.disable(gl.BLEND);
    }
    if (depthTestWasEnabled) {
      gl.enable(gl.DEPTH_TEST);
    } else {
      gl.disable(gl.DEPTH_TEST);
    }
  }
}
