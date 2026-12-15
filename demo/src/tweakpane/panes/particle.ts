import type { ParticleBatchOptions } from '@nleidman/particular';
import type { BindingApi } from '@tweakpane/core';
import * as EssentialsPlugin from '@tweakpane/plugin-essentials';
import { CubicBezier, type CubicBezierApi } from '@tweakpane/plugin-essentials';
import { Pane } from 'tweakpane';
import type { Params } from '../../script/persistParams';
import { Ns_POW2 } from '../../script/persistParams';
import type { TweakpaneUiContext } from '..';
import { addPerlin1DFolder } from '../perlin1dControls';

type ChangeableBindingApi = BindingApi & {
  on: (ev: string, fn: () => void) => void;
  dispose?: () => void;
};

export type ParticlePaneResult = {
  pane: Pane;
  bindings: BindingApi[];
  setKaDisabled: (disabled: boolean) => void;
  refreshEnvelopeUi: () => void;
  refreshSpawnUi: () => void;
};

export const createParticlePane = (
  params: Params,
  context: TweakpaneUiContext,
  options: { compileConfig: (p: Params, x: number, y: number) => ParticleBatchOptions },
): ParticlePaneResult => {
  const particlePane = new Pane({ title: 'Particle' });
  particlePane.registerPlugin(EssentialsPlugin);
  const bindings: BindingApi[] = [];

  const applyBezierToEnvelope = (envelope: Params['particle']['decay'], value: CubicBezier) => {
    const [x1, y1, x2, y2] = value.toObject();
    envelope.bezier.x1 = x1;
    envelope.bezier.y1 = y1;
    envelope.bezier.x2 = x2;
    envelope.bezier.y2 = y2;
  };

  const bezierFromEnvelope = (envelope: Params['particle']['decay']) => {
    const b = envelope.bezier;
    return new CubicBezier(b.x1, b.y1, b.x2, b.y2);
  };

  bindings.push(
    particlePane.addBinding(params.particle, 'lifeTime', {
      min: 100,
      step: 100,
      label: 'lifetime (ms)',
    }),
  );

  bindings.push(
    particlePane.addBinding(params.particle, 'count', {
      min: 1,
      step: 1,
      label: 'count',
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'size', {
      min: 1,
      max: 500,
      step: 1,
      label: 'size (px)',
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'scale', {
      label: 'scale',
      x: { min: 0.1, max: 10, step: 0.1 },
      y: { min: 0.1, max: 10, step: 0.1 },
      z: { min: 0.1, max: 10, step: 0.1 },
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'v0', {
      label: 'velocity (px/s)',
      x: { min: 0, step: 100 },
      y: { min: 0, step: 100 },
      z: { min: 0, step: 100 },
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'velocityBias', {
      label: 'velocity bias',
      x: { min: -2, max: 2, step: 0.1 },
      y: { min: -2, max: 2, step: 0.1 },
      z: { min: -2, max: 2, step: 0.1 },
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'velocitySpread', {
      label: 'velocity spread',
      x: { min: 0, max: 2, step: 0.05 },
      y: { min: 0, max: 2, step: 0.05 },
      z: { min: 0, max: 2, step: 0.05 },
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'omega0', {
      min: 0,
      step: 0.5,
      label: 'angular velocity (rad/s)',
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'randomStartRotation', {
      label: 'random start rotation',
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'gravity', {
      label: 'gravity',
      x: { step: 100 },
      y: { step: 100 },
      z: { step: 100 },
    }),
  );
  const spawnFolder = particlePane.addFolder({ title: 'Spawn', expanded: true });
  bindings.push(
    spawnFolder.addBinding(params.particle, 'spawnDuration', {
      min: 0,
      step: 10,
      label: 'duration (ms)',
    }),
  );
  const persistentEnabledBinding = spawnFolder.addBinding(params.particle.persistent, 'enabled', {
    label: 'persistent',
  }) as ChangeableBindingApi;
  const persistentIncrementGenBinding = spawnFolder.addBinding(params.particle.persistent, 'incrementGeneration', {
    label: 'increment generation',
  });
  const persistentPrewarmBinding = spawnFolder.addBinding(params.particle.persistent, 'prewarm', {
    label: 'prewarm',
  });
  const stopPersistentButton = spawnFolder.addButton({ title: 'Stop gracefully' });
  stopPersistentButton.on('click', () => {
    context.stopAllBatches?.();
  });
  bindings.push(persistentEnabledBinding, persistentIncrementGenBinding, persistentPrewarmBinding);

  const { bindings: rateNoiseBindings } = addPerlin1DFolder(spawnFolder, params.particle.spawnRateNoise, {
    title: 'Rate Noise',
    expanded: params.particle.spawnRateNoise.strength > 0,
  });
  for (const b of rateNoiseBindings) {
    bindings.push(b);
  }
  const spawnShapeBinding = spawnFolder.addBinding(params.particle.spawnArea, 'shape', {
    options: { ellipse: 'ellipse', rectangle: 'rectangle', line: 'line' },
    label: 'shape',
  }) as ChangeableBindingApi;
  bindings.push(spawnShapeBinding);
  bindings.push(
    spawnFolder.addBinding(params.particle.spawnArea, 'distribution', {
      options: { 'velocity-biased': 'velocity-biased', edge: 'edge', random: 'random' },
      label: 'distribution',
    }),
  );

  const ellipseRxBinding = spawnFolder.addBinding(params.particle.spawnArea, 'rx', {
    min: 0,
    step: 1,
    label: 'radius X (px)',
  });
  const ellipseRyBinding = spawnFolder.addBinding(params.particle.spawnArea, 'ry', {
    min: 0,
    step: 1,
    label: 'radius Y (px)',
  });
  const ellipseRzBinding = spawnFolder.addBinding(params.particle.spawnArea, 'rz', {
    min: 0,
    step: 1,
    label: 'radius Z (px)',
  });
  const rectWidthBinding = spawnFolder.addBinding(params.particle.spawnArea, 'width', {
    min: 0,
    step: 1,
    label: 'width (px)',
  });
  const rectHeightBinding = spawnFolder.addBinding(params.particle.spawnArea, 'height', {
    min: 0,
    step: 1,
    label: 'height (px)',
  });
  const rectDepthBinding = spawnFolder.addBinding(params.particle.spawnArea, 'depth', {
    min: 0,
    step: 1,
    label: 'depth (px)',
  });
  const lineLengthBinding = spawnFolder.addBinding(params.particle.spawnArea, 'length', {
    min: 0,
    step: 1,
    label: 'length (px)',
  });
  const spawnRotationBinding = spawnFolder.addBinding(params.particle.spawnArea, 'rotation', {
    min: -180,
    max: 180,
    step: 1,
    label: 'rotation (°)',
  });
  bindings.push(
    ellipseRxBinding,
    ellipseRyBinding,
    ellipseRzBinding,
    rectWidthBinding,
    rectHeightBinding,
    rectDepthBinding,
    lineLengthBinding,
    spawnRotationBinding,
  );

  const refreshSpawnUi = () => {
    const shape = params.particle.spawnArea.shape;
    const isEllipse = shape === 'ellipse';
    const isRect = shape === 'rectangle';
    const isLine = shape === 'line';
    ellipseRxBinding.hidden = !isEllipse;
    ellipseRyBinding.hidden = !isEllipse;
    ellipseRzBinding.hidden = !isEllipse;
    rectWidthBinding.hidden = !isRect;
    rectHeightBinding.hidden = !isRect;
    rectDepthBinding.hidden = !isRect;
    lineLengthBinding.hidden = !isLine;
    const isPersistent = params.particle.persistent.enabled;
    persistentIncrementGenBinding.hidden = !isPersistent;
    persistentPrewarmBinding.hidden = !isPersistent;
    stopPersistentButton.hidden = !isPersistent;
  };
  refreshSpawnUi();
  spawnShapeBinding.on('change', refreshSpawnUi);
  persistentEnabledBinding.on('change', refreshSpawnUi);
  const attackFolder = particlePane.addFolder({ title: 'Attack', expanded: true });
  bindings.push(
    attackFolder.addBinding(params.particle.attack, 'mode', {
      options: { none: 'none', size: 'size', opacity: 'opacity' },
      label: 'mode',
    }),
  );
  bindings.push(
    attackFolder.addBinding(params.particle.attack, 'duration', {
      min: 0,
      max: 1,
      step: 0.01,
      label: 'duration',
    }),
  );
  const attackBezierBlade = attackFolder.addBlade({
    view: 'cubicbezier',
    value: bezierFromEnvelope(params.particle.attack).toObject(),
    label: 'easing',
    expanded: true,
    picker: 'inline',
  }) as CubicBezierApi;
  attackBezierBlade.on('change', (ev) => {
    applyBezierToEnvelope(params.particle.attack, ev.value);
  });
  bindings.push(attackBezierBlade as unknown as BindingApi);

  const decayFolder = particlePane.addFolder({ title: 'Decay', expanded: true });
  bindings.push(
    decayFolder.addBinding(params.particle.decay, 'mode', {
      options: { none: 'none', size: 'size', opacity: 'opacity' },
      label: 'mode',
    }),
  );
  bindings.push(
    decayFolder.addBinding(params.particle.decay, 'duration', {
      min: 0,
      max: 1,
      step: 0.01,
      label: 'duration',
    }),
  );
  const decayBezierBlade = decayFolder.addBlade({
    view: 'cubicbezier',
    value: bezierFromEnvelope(params.particle.decay).toObject(),
    label: 'easing',
    expanded: true,
    picker: 'inline',
  }) as CubicBezierApi;
  decayBezierBlade.on('change', (ev) => {
    applyBezierToEnvelope(params.particle.decay, ev.value);
  });
  bindings.push(decayBezierBlade as unknown as BindingApi);

  const refreshEnvelopeUi = () => {
    attackBezierBlade.value = bezierFromEnvelope(params.particle.attack);
    decayBezierBlade.value = bezierFromEnvelope(params.particle.decay);
  };
  bindings.push(
    particlePane.addBinding(params.particle, 'swayStrength', {
      min: 0,
      step: 1,
      label: 'sway strength (px)',
    }),
  );
  bindings.push(
    particlePane.addBinding(params.particle, 'swayTimeScale', {
      step: 0.01,
      label: 'sway time scale',
    }),
  );

  /* ================= MATERIAL ================= */

  const materialFolder = particlePane.addFolder({
    title: 'Material',
    expanded: true,
  });
  const useDiffuseAsAmbientBinding = materialFolder.addBinding(params.particle, 'useDiffuseAsAmbient', {
    label: 'Use diffuse as ambient',
  }) as ChangeableBindingApi;
  bindings.push(useDiffuseAsAmbientBinding);
  const kaBinding = materialFolder.addBinding(params.particle, 'Ka', {
    color: { type: 'float' },
    label: 'Ambient (Ka)',
  });
  bindings.push(kaBinding);
  const setKaDisabled = (v: boolean) => {
    (kaBinding as unknown as { disabled: boolean }).disabled = v;
  };
  setKaDisabled(params.particle.useDiffuseAsAmbient);
  useDiffuseAsAmbientBinding.on('change', () => setKaDisabled(params.particle.useDiffuseAsAmbient));
  bindings.push(
    materialFolder.addBinding(params.particle, 'Kd', {
      color: { type: 'float' },
      label: 'Diffuse (Kd)',
    }),
  );
  bindings.push(
    materialFolder.addBinding(params.particle, 'Ks', {
      color: { type: 'float' },
      label: 'Specular (Ks)',
    }),
  );
  const NsOptions: Record<string, number> = {};
  for (const n of Ns_POW2) NsOptions[String(n)] = n;
  bindings.push(
    materialFolder.addBinding(params.particle, 'Ns', {
      options: NsOptions,
      label: 'Shininess (Ns)',
    }),
  );

  /* ================= PHYSICS ================= */

  const physicsFolder = particlePane.addFolder({
    title: 'Physics',
    expanded: true,
  });
  bindings.push(
    physicsFolder.addBinding(params.particle.physics, 'Cd', {
      min: 0,
      max: 5,
      step: 0.1,
      label: 'drag coeff',
    }),
  );
  bindings.push(
    physicsFolder.addBinding(params.particle.physics, 'Cr', {
      min: 0,
      max: 5,
      step: 0.1,
      label: 'angular drag',
    }),
  );
  bindings.push(
    physicsFolder.addBinding(params.particle.physics, 'ro', {
      min: 0,
      max: 2,
      step: 0.01,
      label: 'fluid density',
    }),
  );
  bindings.push(
    physicsFolder.addBinding(params.particle.physics, 'area', {
      min: 0,
      max: 2000,
      step: 50,
      label: 'area (px²)',
    }),
  );
  bindings.push(
    physicsFolder.addBinding(params.particle.physics, 'mass', {
      min: 1e-7,
      max: 0.01,
      step: 1e-6,
      label: 'mass (kg)',
    }),
  );
  bindings.push(
    physicsFolder.addBinding(params.particle.physics, 'momentOfInertia', {
      min: 1e-7,
      max: 0.01,
      step: 1e-6,
      label: 'moment of inertia',
    }),
  );

  /* ================= ATLAS (per-batch frame / sweep) ================= */

  const atlasFolder = particlePane.addFolder({
    title: 'Atlas',
    expanded: false,
  });
  bindings.push(
    atlasFolder.addBinding(params.particle.atlas, 'column', {
      step: 1,
      label: 'offset column',
    }),
  );
  bindings.push(
    atlasFolder.addBinding(params.particle.atlas, 'row', {
      step: 1,
      label: 'offset row',
    }),
  );
  bindings.push(
    atlasFolder.addBinding(params.particle.atlas, 'sweepBy', {
      options: { row: 'row', column: 'column' },
      label: 'sweep by',
    }),
  );
  bindings.push(
    atlasFolder.addBinding(params.particle.atlas, 'sweepStepTime', {
      min: 0,
      max: 200,
      step: 1,
      label: 'sweep step (ms)',
    }),
  );
  bindings.push(
    atlasFolder.addBinding(params.particle.atlas, 'sweepStepCount', {
      min: 1,
      max: 32,
      step: 1,
      label: 'sweep steps',
    }),
  );

  /* ================= COPY CONFIG ================= */

  particlePane.addBlade({ view: 'separator' });

  particlePane.addButton({ title: 'Copy Particle Config JSON' }).on('click', () => {
    const config = options.compileConfig(params, 0, 0);
    navigator.clipboard.writeText(JSON.stringify(config, null, 2));
  });

  return {
    pane: particlePane,
    bindings,
    setKaDisabled,
    refreshEnvelopeUi,
    refreshSpawnUi,
  };
};
