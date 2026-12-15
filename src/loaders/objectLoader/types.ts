export interface ObjectInfo {
  position: number[];
  texcoord: number[];
  normal: number[];
  indices?: number[];
}

export interface Geometry {
  material: string;
  object: string;
  groups: string[];
  data: ObjectInfo;
}
