import type { Engine } from '../engine/engine';
import { QuadRenderer } from './quadRenderer';
import toneMappingFragmentShader from './toneMappingFragmentShader.glsl';

export class ToneMappingShader extends QuadRenderer {
  constructor(engine: Engine) {
    super(engine, toneMappingFragmentShader);
  }
}
