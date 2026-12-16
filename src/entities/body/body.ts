import type { Engine } from '../../engine/engine';
import type { Geometry } from '../../loaders/objectLoader/types';
import { M4 } from '../../m4';
import { Entity } from '../entity/entity';
import { createGeometryVAOs, disposeGeometryVAOs, type GeometryVAO } from '../geometryVao';
import bodyFragmentShader from './bodyFragmentShader.glsl';
import bodyVertexShader from './bodyVertexShader.glsl';

export type { GeometryVAO } from '../geometryVao';

export class Body extends Entity {
  objects: GeometryVAO[];
  uniformWorldLocation: WebGLUniformLocation;
  private readonly uniformReverseLightDirectionLocation: WebGLUniformLocation | null;

  constructor(engine: Engine, geometries: Geometry[]) {
    const gl = engine.gl;
    const program = engine.createProgramFromShaders(bodyVertexShader, bodyFragmentShader);

    super(engine, program);

    const uniformWorldLocation = gl.getUniformLocation(program, 'uWorld');
    if (!uniformWorldLocation) {
      throw new Error('Failed to get uniform location');
    }

    this.objects = createGeometryVAOs(engine, program, geometries);
    this.uniformWorldLocation = uniformWorldLocation;
    this.uniformReverseLightDirectionLocation = gl.getUniformLocation(program, 'uReverseLightDirection');
  }

  draw(time: number): void {
    const gl = this.gl;

    gl.enable(gl.CULL_FACE);

    gl.useProgram(this.program);
    gl.uniformMatrix4fv(
      this.uniformWorldLocation,
      false,
      M4.multiply(
        M4.multiply(M4.translation(this.engine.resolution.x / 2, this.engine.resolution.y / 2 + -600, 0), M4.rotationY(time / 600)),
        M4.scaling(200, 200, 200),
      ).toData(),
    );

    if (this.uniformReverseLightDirectionLocation !== null) {
      gl.uniform3f(this.uniformReverseLightDirectionLocation, 0, 0, 1);
    }

    for (let i = 0; i < this.objects.length; i++) {
      const obj = this.objects[i];
      gl.bindVertexArray(obj.vao);
      if (obj.indexCount > 0) {
        gl.drawElements(gl.TRIANGLES, obj.indexCount, obj.indexType, 0);
      } else {
        gl.drawArrays(gl.TRIANGLES, 0, obj.vertexCount);
      }
    }

    gl.bindVertexArray(null);
  }

  /** Release VAOs, vertex/index buffers, and shader program owned by this Body. Idempotent. */
  override dispose(): void {
    if (this.disposed) return;
    disposeGeometryVAOs(this.gl, this.objects);
    super.dispose();
  }

  /** Delete all VAOs and associated vertex/index buffers created by Body.createVAOs(). */
  static disposeVAOs(gl: WebGL2RenderingContext, objects: GeometryVAO[]): void {
    disposeGeometryVAOs(gl, objects);
  }

  static createVAOs(
    engine: Engine,
    program: WebGLProgram,
    geometries: Geometry[],
  ): {
    objects: GeometryVAO[];
  } {
    return {
      objects: createGeometryVAOs(engine, program, geometries),
    };
  }
}
