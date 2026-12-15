import type { Engine } from '../../engine/engine';
import type { Geometry } from '../../loaders/objectLoader/types';
import { M4 } from '../../m4';
import { Vec3 } from '../../vec3';
import { Entity } from '../entity/entity';
import bodyFragmentShader from './bodyFragmentShader.glsl';
import bodyVertexShader from './bodyVertexShader.glsl';

export interface GeometryVAO {
  vao: WebGLVertexArrayObject;
  vertexCount: number;
  indexCount: number;
  indexType: number;
  buffers: WebGLBuffer[];
}

const FLOATS_PER_VERTEX = 8; // position (3) + normal (3) + texcoord (2)
const VERTEX_STRIDE_BYTES = FLOATS_PER_VERTEX * Float32Array.BYTES_PER_ELEMENT;
const NORMAL_OFFSET_BYTES = 3 * Float32Array.BYTES_PER_ELEMENT;
const TEXCOORD_OFFSET_BYTES = 6 * Float32Array.BYTES_PER_ELEMENT;
const REVERSE_LIGHT_DIRECTION = new Vec3(0, 0, 1).normalize().value;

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

    this.objects = Body.createVAOs(engine, program, geometries).objects;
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
      gl.uniform3fv(this.uniformReverseLightDirectionLocation, REVERSE_LIGHT_DIRECTION);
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
    Body.disposeVAOs(this.gl, this.objects);
    super.dispose();
  }

  /** Delete all VAOs and associated vertex/index buffers created by Body.createVAOs(). */
  static disposeVAOs(gl: WebGL2RenderingContext, objects: GeometryVAO[]): void {
    for (let i = 0; i < objects.length; i++) {
      const obj = objects[i];
      gl.deleteVertexArray(obj.vao);
      for (let j = 0; j < obj.buffers.length; j++) {
        gl.deleteBuffer(obj.buffers[j]);
      }
      obj.buffers.length = 0;
    }
    objects.length = 0;
  }

  static createVAOs(
    engine: Engine,
    program: WebGLProgram,
    geometries: Geometry[],
  ): {
    objects: GeometryVAO[];
  } {
    const objects: GeometryVAO[] = [];

    const gl = engine.gl;
    const positionLocation = gl.getAttribLocation(program, 'aPosition');
    const normalLocation = gl.getAttribLocation(program, 'aNormal');
    const texcoordLocation = gl.getAttribLocation(program, 'aTexcoord');

    for (let g = 0; g < geometries.length; g++) {
      const { position, normal, texcoord, indices } = geometries[g].data;
      const vertexCount = Math.floor(position.length / 3);
      const interleaved = new Float32Array(vertexCount * FLOATS_PER_VERTEX);

      for (let i = 0; i < vertexCount; i++) {
        const base = i * FLOATS_PER_VERTEX;
        const p = i * 3;
        const t = i * 2;
        interleaved[base] = position[p] ?? 0;
        interleaved[base + 1] = position[p + 1] ?? 0;
        interleaved[base + 2] = position[p + 2] ?? 0;
        interleaved[base + 3] = normal[p] ?? 0;
        interleaved[base + 4] = normal[p + 1] ?? 0;
        interleaved[base + 5] = normal[p + 2] ?? 0;
        interleaved[base + 6] = texcoord[t] ?? 0;
        interleaved[base + 7] = texcoord[t + 1] ?? 0;
      }

      const vertexBuffer = gl.createBuffer();
      if (!vertexBuffer) {
        throw new Error('Failed to create vertex buffer');
      }
      const buffers: WebGLBuffer[] = [vertexBuffer];

      const vao = gl.createVertexArray();
      if (!vao) {
        throw new Error('Failed to create vertex array object');
      }
      gl.bindVertexArray(vao);

      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, interleaved, gl.STATIC_DRAW);

      if (positionLocation !== -1) {
        gl.enableVertexAttribArray(positionLocation);
        gl.vertexAttribPointer(positionLocation, 3, gl.FLOAT, false, VERTEX_STRIDE_BYTES, 0);
      }

      if (normalLocation !== -1) {
        gl.enableVertexAttribArray(normalLocation);
        gl.vertexAttribPointer(normalLocation, 3, gl.FLOAT, false, VERTEX_STRIDE_BYTES, NORMAL_OFFSET_BYTES);
      }

      if (texcoordLocation !== -1) {
        gl.enableVertexAttribArray(texcoordLocation);
        gl.vertexAttribPointer(texcoordLocation, 2, gl.FLOAT, false, VERTEX_STRIDE_BYTES, TEXCOORD_OFFSET_BYTES);
      }

      let indexCount = 0;
      let indexType: number = gl.UNSIGNED_SHORT;
      if (indices && indices.length > 0) {
        const indexBuffer = gl.createBuffer();
        if (!indexBuffer) {
          throw new Error('Failed to create index buffer');
        }
        buffers.push(indexBuffer);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
        if (vertexCount <= 65535) {
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
          indexType = gl.UNSIGNED_SHORT;
        } else {
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);
          indexType = gl.UNSIGNED_INT;
        }
        indexCount = indices.length;
      }

      // Unbind VAO before unbinding buffers so the VAO retains its ELEMENT_ARRAY_BUFFER binding.
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      if (indexCount > 0) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      }

      objects.push({ vao, vertexCount, indexCount, indexType, buffers });
    }

    return {
      objects,
    };
  }
}
