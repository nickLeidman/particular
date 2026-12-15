import quadVertexShader from '../../commonShaders/quadVertexShader.glsl';
import type { Engine } from '../../engine/engine';
import downsampleBlurFragmentShader from './downsampleBlurFragmentShader.glsl';

export class DownsampleBlur {
  private readonly program: WebGLProgram;
  private readonly uTexelSizeLocation: WebGLUniformLocation | null;
  private readonly intermediateFrameTexture: WebGLTexture;
  private readonly intermediateFrameBuffer: WebGLFramebuffer;
  private allocatedWidth = 0;
  private allocatedHeight = 0;
  private disposed = false;

  constructor(private readonly engine: Engine) {
    const gl = this.engine.gl;
    this.program = this.engine.createProgramFromShaders(quadVertexShader, downsampleBlurFragmentShader);
    gl.useProgram(this.program);
    const uTextureLocation = gl.getUniformLocation(this.program, 'uTexture');
    if (uTextureLocation !== null) {
      gl.uniform1i(uTextureLocation, 0);
    }
    this.uTexelSizeLocation = gl.getUniformLocation(this.program, 'uTexelSize');

    const texture = gl.createTexture();
    if (!texture) {
      throw new Error('Failed to create texture buffer');
    }
    this.intermediateFrameTexture = texture;

    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) {
      gl.deleteTexture(texture);
      throw new Error('Failed to create downsample framebuffer');
    }
    this.intermediateFrameBuffer = framebuffer;
  }

  setTextureSize(size: { x: number; y: number }) {
    if (this.disposed) return;
    const width = Math.max(1, Math.floor(size.x));
    const height = Math.max(1, Math.floor(size.y));
    if (width === this.allocatedWidth && height === this.allocatedHeight) {
      return;
    }

    const gl = this.engine.gl;
    const { internalFormat, format, type } = this.engine.sceneTextureFormat;

    gl.bindTexture(gl.TEXTURE_2D, this.intermediateFrameTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);

    this.allocatedWidth = width;
    this.allocatedHeight = height;
  }

  draw(inputTexture: WebGLTexture, outputTexture: WebGLTexture, outputFrameBuffer: WebGLFramebuffer) {
    if (this.disposed) return;
    const gl = this.engine.gl;
    const fullWidth = Math.max(1, this.engine.resolution.x);
    const fullHeight = Math.max(1, this.engine.resolution.y);
    const downWidth = Math.max(1, Math.floor(fullWidth / 10));
    const downHeight = Math.max(1, Math.floor(fullHeight / 10));

    this.setTextureSize({ x: downWidth, y: downHeight });

    gl.useProgram(this.program);

    this.engine.attachRenderTarget(this.intermediateFrameTexture, this.intermediateFrameBuffer);
    this.engine.setViewport(0, 0, downWidth, downHeight);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, inputTexture);
    if (this.uTexelSizeLocation !== null) {
      gl.uniform2f(this.uTexelSizeLocation, 1 / fullWidth, 1 / fullHeight);
    }

    this.engine.drawQuad();

    this.engine.resetViewport();
    this.engine.attachRenderTarget(outputTexture, outputFrameBuffer);

    gl.bindTexture(gl.TEXTURE_2D, this.intermediateFrameTexture);
    if (this.uTexelSizeLocation !== null) {
      gl.uniform2f(this.uTexelSizeLocation, 1 / downWidth, 1 / downHeight);
    }

    this.engine.drawQuad();
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Release GPU resources owned by DownsampleBlur. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.engine.gl;
    gl.deleteTexture(this.intermediateFrameTexture);
    gl.deleteFramebuffer(this.intermediateFrameBuffer);
    gl.deleteProgram(this.program);
    this.allocatedWidth = 0;
    this.allocatedHeight = 0;
  }
}
