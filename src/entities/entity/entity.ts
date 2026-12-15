import { Engine } from '../../engine/engine';
import type { Camera } from '../../scene/camera';
import type { Light } from '../../scene/light';

export abstract class Entity {
  protected readonly gl: WebGL2RenderingContext;
  protected readonly engine: Engine;
  protected readonly program: WebGLProgram;
  protected disposed = false;

  protected constructor(engine: Engine, program: WebGLProgram) {
    this.gl = engine.gl;
    this.engine = engine;
    this.program = program;

    const cameraBlockIndex = this.gl.getUniformBlockIndex(program, 'Camera');
    if (cameraBlockIndex !== this.gl.INVALID_INDEX) {
      this.gl.uniformBlockBinding(program, cameraBlockIndex, Engine.BindingPoints.Camera);
    }

    const lightBlockIndex = this.gl.getUniformBlockIndex(program, 'Lighting');
    if (lightBlockIndex !== this.gl.INVALID_INDEX) {
      this.gl.uniformBlockBinding(program, lightBlockIndex, Engine.BindingPoints.Lighting);
    }
  }

  abstract draw(time: number): void;

  /** Whether this entity will produce visible draw calls this frame. Used to skip full-screen clear when idle. Default true (clear when in doubt). */
  hasActiveContent(): boolean {
    return true;
  }

  /** Optional lifecycle hook invoked when added to a scene or refreshed. Camera/Lighting UBOs are managed by Scene. */
  setup(_camera: Camera, _light: Light): void {
    // No-op by default; subclasses may override if they need camera/light references.
  }

  /** Release WebGL resources owned by this entity. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.gl.deleteProgram(this.program);
  }
}
