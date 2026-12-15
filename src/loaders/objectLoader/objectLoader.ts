import type { Geometry } from './types';

const OBJ_KEYWORD_REGEX = /(\w*)(?: )*(.*)/;

export class ObjectLoader {
  parseOBJ(obj: string): { geometries: Geometry[]; materialLibs: string[] } {
    const objPositions = [[0, 0, 0]];
    const objTexcoords = [[0, 0]];
    const objNormals = [[0, 0, 0]];

    let webglVertexData: [number[], number[], number[]] = [
      [], // positions
      [], // texcoords
      [], // normals
    ];
    let currentIndices: number[] = [];
    let vertexIndexMap = new Map<string, number>();

    const materialLibs: string[] = [];

    const geometries: Geometry[] = [];
    let geometry: Geometry | undefined;
    let material = 'default';
    let object = 'default';
    let groups = ['default'];

    function newGeometry() {
      // If there is an existing geometry and it's
      // not empty then start a new one.
      if (geometry?.data.position.length) {
        geometry = undefined;
      }
    }

    function setGeometry() {
      if (!geometry) {
        const position: number[] = [];
        const texcoord: number[] = [];
        const normal: number[] = [];
        const indices: number[] = [];
        webglVertexData = [position, texcoord, normal];
        currentIndices = indices;
        vertexIndexMap = new Map<string, number>();
        geometry = {
          material,
          object,
          groups,
          data: {
            position,
            texcoord,
            normal,
            indices,
          },
        };
        geometries.push(geometry);
      }
    }

    function addVertex(vert: string) {
      const ptn = vert.split('/');
      const pRaw = ptn[0] ? Number.parseInt(ptn[0], 10) : 0;
      const tRaw = ptn[1] ? Number.parseInt(ptn[1], 10) : 0;
      const nRaw = ptn[2] ? Number.parseInt(ptn[2], 10) : 0;

      const pIdx = pRaw >= 0 ? pRaw : objPositions.length + pRaw;
      const tIdx = tRaw >= 0 ? tRaw : objTexcoords.length + tRaw;
      const nIdx = nRaw >= 0 ? nRaw : objNormals.length + nRaw;

      const key = `${pIdx}/${tIdx}/${nIdx}`;
      let vertexIndex = vertexIndexMap.get(key);
      if (vertexIndex === undefined) {
        vertexIndex = webglVertexData[0].length / 3;
        vertexIndexMap.set(key, vertexIndex);
        const pos = objPositions[pIdx] ?? objPositions[0];
        const uv = objTexcoords[tIdx] ?? objTexcoords[0];
        const norm = objNormals[nIdx] ?? objNormals[0];
        webglVertexData[0].push(pos[0], pos[1], pos[2]);
        webglVertexData[1].push(uv[0], uv[1]);
        webglVertexData[2].push(norm[0], norm[1], norm[2]);
      }
      currentIndices.push(vertexIndex);
    }

    const keywords: Record<string, (parts: string[], unparsedArgs: string) => void> = {
      v(parts: string[]) {
        objPositions.push([Number.parseFloat(parts[0] ?? '0'), Number.parseFloat(parts[1] ?? '0'), Number.parseFloat(parts[2] ?? '0')]);
      },
      vn(parts: string[]) {
        objNormals.push([Number.parseFloat(parts[0] ?? '0'), Number.parseFloat(parts[1] ?? '0'), Number.parseFloat(parts[2] ?? '0')]);
      },
      vt(parts: string[]) {
        // OBJ may provide 2 or 3 components (u v [w]); WebGL attribute uses vec2.
        // Flip V to match how textures are uploaded in WebGL (top-left image origin).
        const u = Number.parseFloat(parts[0] ?? '0');
        const v = Number.parseFloat(parts[1] ?? '0');
        objTexcoords.push([u, 1 - v]);
      },
      f(parts: string[]) {
        setGeometry();
        const numTriangles = parts.length - 2;
        for (let tri = 0; tri < numTriangles; ++tri) {
          addVertex(parts[0]);
          addVertex(parts[tri + 1]);
          addVertex(parts[tri + 2]);
        }
      },
      usemtl(_parts: string[], unparsedArgs) {
        material = unparsedArgs;
        newGeometry();
      },
      mtllib(_parts, unparsedArgs) {
        materialLibs.push(unparsedArgs);
      },
      o(_parts, unparsedArgs) {
        object = unparsedArgs;
        newGeometry();
      },
      g(parts) {
        groups = parts;
        newGeometry();
      },
    };

    const lines = obj.split('\n');
    for (let line of lines) {
      line = line.trim();

      let parts = line.split(/\s+/);

      const match = OBJ_KEYWORD_REGEX.exec(line);
      if (!match) continue;

      const [, keyword, unparsedArgs] = match;
      parts = parts.slice(1);
      keywords[keyword]?.(parts, unparsedArgs);
    }

    return {
      materialLibs,
      geometries,
    };
  }
}
