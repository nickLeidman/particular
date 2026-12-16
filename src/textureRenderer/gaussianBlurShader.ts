import type { Engine } from '../engine/engine';
import blurFragmentShader from './blurFragmentShader.glsl';
import { QuadRenderer } from './quadRenderer';

export class GaussianBlurShader extends QuadRenderer {
  private radius: number;
  private readonly uTexelStepLocation: WebGLUniformLocation | null;
  private intermediateTex: WebGLTexture | null = null;
  private intermediateFbo: WebGLFramebuffer | null = null;
  private allocatedWidth = 0;
  private allocatedHeight = 0;

  constructor(engine: Engine, { radius }: { radius: number }) {
    super(engine, blurFragmentShader);
    this.radius = radius;
    this.uTexelStepLocation = this.gl.getUniformLocation(this.program, 'uTexelStep');
  }

  setRadius(radius: number): void {
    this.radius = radius;
  }

  private ensureIntermediateTarget(width: number, height: number): void {
    if (this.intermediateTex && this.intermediateFbo && this.allocatedWidth === width && this.allocatedHeight === height) {
      return;
    }

    const gl = this.gl;
    const { internalFormat, format, type } = this.engine.sceneTextureFormat;

    if (!this.intermediateTex) {
      const tex = gl.createTexture();
      if (!tex) throw new Error('GaussianBlurShader: failed to create intermediate texture');
      this.intermediateTex = tex;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.intermediateTex);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, null);
    gl.bindTexture(gl.TEXTURE_2D, null);

    if (!this.intermediateFbo) {
      const fbo = gl.createFramebuffer();
      if (!fbo) throw new Error('GaussianBlurShader: failed to create intermediate framebuffer');
      this.intermediateFbo = fbo;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.intermediateTex, 0);
    }

    this.allocatedWidth = width;
    this.allocatedHeight = height;
  }

  override draw(texture: WebGLTexture, outputFramebuffer: WebGLFramebuffer | null = this.engine.getActiveFramebuffer()): void {
    if (this.disposed) return;
    const gl = this.gl;
    const width = Math.max(1, this.engine.resolution.x);
    const height = Math.max(1, this.engine.resolution.y);
    const radius = Math.max(0, this.radius);

    this.ensureIntermediateTarget(width, height);

    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.viewport(0, 0, width, height);

    // Pass 1: Horizontal -> intermediate FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.intermediateFbo);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (this.uTexelStepLocation !== null) {
      gl.uniform2f(this.uTexelStepLocation, radius / width, 0);
    }
    this.engine.drawQuad();

    // Pass 2: Vertical -> caller's output framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, outputFramebuffer);
    gl.bindTexture(gl.TEXTURE_2D, this.intermediateTex);
    if (this.uTexelStepLocation !== null) {
      gl.uniform2f(this.uTexelStepLocation, 0, radius / height);
    }
    this.engine.drawQuad();

    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  override dispose(): void {
    if (this.disposed) return;
    if (this.intermediateTex) {
      this.gl.deleteTexture(this.intermediateTex);
      this.intermediateTex = null;
    }
    if (this.intermediateFbo) {
      this.gl.deleteFramebuffer(this.intermediateFbo);
      this.intermediateFbo = null;
    }
    this.allocatedWidth = 0;
    this.allocatedHeight = 0;
    super.dispose();
  }
}
