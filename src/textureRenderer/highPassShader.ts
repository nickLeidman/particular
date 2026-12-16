import type { Engine } from '../engine/engine';
import highPassFragmentShader from './highPassFragmentShader.glsl';
import { QuadRenderer } from './quadRenderer';

export class HighPassShader extends QuadRenderer {
  private readonly highPassThreshold: number;
  private readonly uHighPassThresholdLocation: WebGLUniformLocation | null;

  constructor(engine: Engine, { highPassThreshold }: { highPassThreshold: number }) {
    super(engine, highPassFragmentShader);
    this.highPassThreshold = highPassThreshold;
    this.uHighPassThresholdLocation = this.gl.getUniformLocation(this.program, 'uHighPassThreshold');
  }

  override preDraw() {
    if (this.uHighPassThresholdLocation !== null) {
      /* attach float uniform with high pass threshold */
      this.gl.uniform1f(this.uHighPassThresholdLocation, this.highPassThreshold);
    }
  }
}
