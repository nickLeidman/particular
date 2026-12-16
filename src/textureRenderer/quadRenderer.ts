import quadVertexShader from '../commonShaders/quadVertexShader.glsl';
import type { Engine } from '../engine/engine';
import textureFragmentShader from './textureFragmentShader.glsl';

export class QuadRenderer {
  readonly gl: WebGL2RenderingContext;
  readonly program: WebGLProgram;
  protected disposed = false;

  constructor(
    readonly engine: Engine,
    shader: string = textureFragmentShader,
  ) {
    this.gl = engine.gl;
    this.program = this.engine.createProgramFromShaders(quadVertexShader, shader);

    this.gl.useProgram(this.program);
    const uTextureLocation = this.gl.getUniformLocation(this.program, 'uTexture');
    if (uTextureLocation !== null) {
      this.gl.uniform1i(uTextureLocation, 0);
    }
  }

  draw(texture: WebGLTexture) {
    if (this.disposed) return;
    const gl = this.engine.gl;

    gl.useProgram(this.program);

    /* bind texture to be able to sample it in fragment shader */
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);

    this.preDraw();

    this.engine.drawQuad();

    /* unbind texture */
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  preDraw(): void {
    // to be overridden
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.gl.deleteProgram(this.program);
  }
}
