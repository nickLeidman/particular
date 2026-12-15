import { Engine } from '../engine/engine';
import type { Entity } from '../entities/entity/entity';
import type { Camera } from './camera';
import { Light } from './light';

export { Light } from './light';

/** std140 Camera block: mat4 projection (16) + mat4 view (16) + vec3 viewPosition + pad (4) = 36 floats (144 bytes). */
const CAMERA_UBO_FLOAT_COUNT = 36;
/** std140 Lighting block: vec3 position + pad (4) + vec3 color + pad (4) = 8 floats (32 bytes). */
const LIGHT_UBO_FLOAT_COUNT = 8;

export class Scene {
  readonly light: Light;
  readonly camera: Camera;

  private readonly gl: WebGL2RenderingContext;
  private readonly cameraUbo: WebGLBuffer;
  private readonly lightUbo: WebGLBuffer;
  private readonly cameraData = new Float32Array(CAMERA_UBO_FLOAT_COUNT);
  private readonly lightData = new Float32Array(LIGHT_UBO_FLOAT_COUNT);
  private readonly unsubscribeCamera: () => void;
  private readonly unsubscribeLight: () => void;

  private entities: Entity[] = [];
  private disposed = false;

  constructor(options: {
    /** Light for the scene. If omitted, a default light is created at camera.viewPosition. */
    light?: Light;
    camera: Camera;
  }) {
    this.camera = options.camera;
    this.gl = this.camera.engine.gl;
    this.light = options?.light ?? new Light({ position: this.camera.viewPosition });

    const cameraUbo = this.gl.createBuffer();
    if (!cameraUbo) {
      throw new Error('Scene: failed to create camera UBO');
    }
    this.cameraUbo = cameraUbo;
    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, this.cameraUbo);
    this.gl.bufferData(this.gl.UNIFORM_BUFFER, this.cameraData.byteLength, this.gl.DYNAMIC_DRAW);

    const lightUbo = this.gl.createBuffer();
    if (!lightUbo) {
      this.gl.deleteBuffer(this.cameraUbo);
      throw new Error('Scene: failed to create light UBO');
    }
    this.lightUbo = lightUbo;
    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, this.lightUbo);
    this.gl.bufferData(this.gl.UNIFORM_BUFFER, this.lightData.byteLength, this.gl.DYNAMIC_DRAW);
    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, null);

    this.uploadCameraUbo();
    this.uploadLightUbo();
    this.bindUniformBuffers();

    this.unsubscribeLight = this.light.onUpdate(() => {
      this.uploadLightUbo();
    });
    this.unsubscribeCamera = this.camera.onUpdate(() => {
      this.uploadCameraUbo();
      // Updating light position triggers light.onUpdate -> uploadLightUbo() once (no duplicate refresh).
      this.light.setPosition(this.camera.viewPosition);
    });
  }

  private uploadCameraUbo(): void {
    if (this.disposed) return;
    const data = this.cameraData;
    data.set(this.camera.projection.toData(), 0);
    data.set(this.camera.view.toData(), 16);
    const vp = this.camera.viewPosition.value;
    data[32] = vp[0];
    data[33] = vp[1];
    data[34] = vp[2];
    data[35] = 0;

    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, this.cameraUbo);
    this.gl.bufferSubData(this.gl.UNIFORM_BUFFER, 0, data);
    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, null);
  }

  private uploadLightUbo(): void {
    if (this.disposed) return;
    const data = this.lightData;
    const pos = this.light.position.value;
    const color = this.light.color.value;
    data[0] = pos[0];
    data[1] = pos[1];
    data[2] = pos[2];
    data[3] = 0;
    data[4] = color[0];
    data[5] = color[1];
    data[6] = color[2];
    data[7] = 0;

    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, this.lightUbo);
    this.gl.bufferSubData(this.gl.UNIFORM_BUFFER, 0, data);
    this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, null);
  }

  /** Bind this scene's Camera and Lighting UBOs to the engine binding points. */
  bindUniformBuffers(): void {
    if (this.disposed) return;
    this.gl.bindBufferBase(this.gl.UNIFORM_BUFFER, Engine.BindingPoints.Camera, this.cameraUbo);
    this.gl.bindBufferBase(this.gl.UNIFORM_BUFFER, Engine.BindingPoints.Lighting, this.lightUbo);
  }

  update() {
    this.camera.update();
  }

  /** Re-upload scene UBOs and invoke optional entity setup hooks with current camera and light. */
  refreshEntitySetup() {
    this.uploadCameraUbo();
    this.uploadLightUbo();
    for (let i = 0; i < this.entities.length; i++) {
      this.entities[i].setup(this.camera, this.light);
    }
  }

  add(entity: Entity) {
    this.entities.push(entity);
    entity.setup(this.camera, this.light);
  }

  remove(entity: Entity) {
    const i = this.entities.indexOf(entity);
    if (i !== -1) this.entities.splice(i, 1);
  }

  /** Readonly view of entities currently registered in this scene. */
  getEntities(): readonly Entity[] {
    return this.entities;
  }

  /** True if any entity will draw this frame (e.g. emitter has batches). Used to clear only when needed. */
  hasActiveContent(): boolean {
    return this.entities.some((e) => e.hasActiveContent());
  }

  // Update the scene.
  draw(time: number) {
    if (this.disposed) return;
    this.bindUniformBuffers();
    for (let i = 0; i < this.entities.length; i++) {
      this.entities[i].draw(time);
    }
  }

  /**
   * Release WebGL UBOs owned by this scene and detach camera/light listeners. Idempotent.
   * Pass `{ disposeEntities: true }` to also dispose all entities currently in the scene.
   */
  dispose(options?: { disposeEntities?: boolean }): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeCamera();
    this.unsubscribeLight();
    this.gl.deleteBuffer(this.cameraUbo);
    this.gl.deleteBuffer(this.lightUbo);
    if (options?.disposeEntities) {
      for (let i = 0; i < this.entities.length; i++) {
        this.entities[i].dispose();
      }
    }
    this.entities.length = 0;
  }
}
