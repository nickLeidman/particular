import {
  type BatchHandle,
  BloomEffect,
  Camera,
  Emitter,
  EmitterDebugOverlay,
  type EmitterOrientation,
  Engine,
  type Geometry,
  GpuTimer,
  Light,
  ObjectLoader,
  type ParticleBatchOptions,
  QuadRenderer,
  Scene,
  SimplexNoise,
  TextureLoader,
  Vec3,
} from '@nleidman/particular';
import particleImage from '../img/particle_atlas.png';
import type { FrameTimeGraphCallbacks } from './frameTimeGraph';
import type { Params } from './persistParams';

export type DemoApp = {
  engine: Engine;
  scene: Scene;
  emit: (config: ParticleBatchOptions) => BatchHandle;
  stopAllBatches: () => void;
  clearBatches: () => void;
  updateBatches: (config: ParticleBatchOptions) => void;
  recreateEmitter: () => void;
  applyTextureChoice: () => void;
  setUseLighting: () => void;
  setLightColor: () => void;
  setUseAlphaBlending: () => void;
  setBloom: () => void;
  applyCamera: () => void;
  /** Load a custom texture from a blob (e.g. user upload). Resolves when texture is ready. */
  setCustomTextureFromBlob: (blob: Blob) => Promise<void>;
  /** Clear the stored custom texture and stop using it. */
  clearCustomTexture: () => void;
  /** Load a custom OBJ from a blob and recreate emitter geometry. */
  setCustomObjectFromBlob: (blob: Blob) => Promise<void>;
  /** Clear uploaded custom OBJ and return to default plane geometry. */
  clearCustomObject: () => void;
  /** Toggle debug overlay that draws the simplex noise texture full-screen. */
  setNoisePreviewVisible: (visible: boolean) => void;
  /** Toggle debug overlay that renders emitter centers and spawn area outlines. */
  setDebugGeometryVisible: (visible: boolean) => void;
};

export function createDemoApp(container: HTMLDivElement, params: Params, frameTimeCallbacks: FrameTimeGraphCallbacks | null): DemoApp {
  const canvas = document.createElement('canvas');
  canvas.style.transform = `scale(${1 / window.devicePixelRatio})`;
  container.appendChild(canvas);

  let gpuTimer: GpuTimer | null = null;
  const engine = new Engine(canvas, {
    size: { x: container.clientWidth, y: container.clientHeight },
    pixelRatio: window.devicePixelRatio,
    ...(frameTimeCallbacks && {
      onBeforeDraw: () => {
        if (gpuTimer) frameTimeCallbacks.onBeforeDraw(gpuTimer);
      },
      onAfterDraw: () => {
        if (gpuTimer) frameTimeCallbacks.onAfterDraw(gpuTimer);
      },
    }),
  });
  if (frameTimeCallbacks) {
    gpuTimer = new GpuTimer(engine);
  }

  const loader = new ObjectLoader();

  const camera = new Camera(engine, params.camera.type, params.camera.distance);
  const light = new Light({
    position: camera.viewPosition,
    color: new Vec3(params.lighting.color.r, params.lighting.color.g, params.lighting.color.b),
  });
  const scene = new Scene({
    camera,
    light,
  });
  engine.addScene(scene);

  let bloomEffect: BloomEffect | null = null;
  function setBloom(): void {
    const bloomConfig = {
      enabled: params.emitter.bloom.enabled,
      threshold: params.emitter.bloom.threshold,
      knee: params.emitter.bloom.knee,
      intensity: params.emitter.bloom.intensity,
      radius: params.emitter.bloom.radius,
      quality: params.emitter.bloom.quality,
    };
    if (bloomConfig.enabled && !bloomEffect) {
      bloomEffect = new BloomEffect(engine, bloomConfig);
      engine.addEffect(bloomEffect);
    } else if (bloomEffect) {
      bloomEffect.setOptions(bloomConfig);
    }
  }
  setBloom();

  let particleTexture: WebGLTexture | null = null;
  let customTexture: WebGLTexture | null = null;
  let customObjectGeometries: Geometry[] | null = null;

  function createEmitter(orientation: EmitterOrientation): Emitter {
    return new Emitter(engine, {
      orientation,
      atlasLayout: { columns: params.emitter.atlasLayout.columns, rows: params.emitter.atlasLayout.rows },
      useLighting: params.emitter.useLighting,
      useAlphaBlending: params.emitter.useAlphaBlending,
      modelGeometries: customObjectGeometries ?? undefined,
    });
  }

  let currentEmitter = createEmitter(params.emitter.orientation);
  scene.add(currentEmitter);

  function applyTextureChoice() {
    if (params.emitter.texture === 'atlas' && particleTexture) {
      currentEmitter.setTexture(particleTexture);
    } else if (params.emitter.texture === 'custom' && customTexture) {
      currentEmitter.setTexture(customTexture);
    } else {
      currentEmitter.setTexture(null);
    }
  }

  function recreateEmitter() {
    const batches = currentEmitter.takeBatches();
    scene.remove(currentEmitter);
    currentEmitter.dispose();
    currentEmitter = createEmitter(params.emitter.orientation);
    currentEmitter.receiveBatches(batches);
    scene.add(currentEmitter);
    applyTextureChoice();
  }

  const textureLoader = new TextureLoader(engine);
  textureLoader.load(particleImage).then((texture: WebGLTexture) => {
    particleTexture = texture;
    applyTextureChoice();
  });

  function setCustomTextureFromBlob(blob: Blob): Promise<void> {
    const url = URL.createObjectURL(blob);
    return textureLoader.load(url, { generateMipmaps: true, anisotropy: 8 }).then((texture: WebGLTexture) => {
      URL.revokeObjectURL(url);
      if (customTexture) engine.gl.deleteTexture(customTexture);
      customTexture = texture;
      applyTextureChoice();
    });
  }

  function clearCustomTexture(): void {
    if (customTexture) {
      engine.gl.deleteTexture(customTexture);
      customTexture = null;
    }
    applyTextureChoice();
  }

  function setCustomObjectFromBlob(blob: Blob): Promise<void> {
    return blob.text().then((objText) => {
      const parsed = loader.parseOBJ(objText);
      if (parsed.geometries.length === 0) {
        throw new Error('Uploaded OBJ has no geometry.');
      }
      customObjectGeometries = parsed.geometries;
      recreateEmitter();
    });
  }

  function clearCustomObject(): void {
    customObjectGeometries = null;
    recreateEmitter();
  }

  applyTextureChoice();

  let simplexNoise: SimplexNoise | null = null;
  let noiseQuadRenderer: QuadRenderer | null = null;
  const noiseOverlayCallback = () => {
    if (!simplexNoise) {
      simplexNoise = new SimplexNoise(engine, {
        width: 256,
        height: 256,
        scale: 0.04,
        period: 2,
      });
      simplexNoise.render();
    }
    if (!noiseQuadRenderer) {
      noiseQuadRenderer = new QuadRenderer(engine);
    }
    noiseQuadRenderer.draw(simplexNoise.getTexture());
  };
  function setNoisePreviewVisible(visible: boolean) {
    if (visible) {
      engine.attachOverlay(noiseOverlayCallback);
      engine.draw();
    } else {
      engine.removeOverlay(noiseOverlayCallback);
      engine.draw();
    }
  }

  const debugOverlay = new EmitterDebugOverlay(engine, scene);
  function setDebugGeometryVisible(visible: boolean) {
    debugOverlay.setEnabled(visible);
    engine.draw();
  }

  function applyCamera() {
    scene.camera.setDistance(params.camera.distance);
    scene.camera.setType(params.camera.type);
  }

  return {
    engine,
    scene,
    emit: (config) => currentEmitter.emit(config),
    stopAllBatches: () => currentEmitter.stopAll(),
    clearBatches: () => currentEmitter.clear(),
    updateBatches: (config) => currentEmitter.updateBatches(config),
    recreateEmitter,
    applyTextureChoice,
    setUseLighting: () => currentEmitter.setUseLighting(params.emitter.useLighting),
    setLightColor: () => scene.light.setColor(params.lighting.color.r, params.lighting.color.g, params.lighting.color.b),
    setUseAlphaBlending: () => currentEmitter.setUseAlphaBlending(params.emitter.useAlphaBlending),
    setBloom,
    applyCamera,
    setCustomTextureFromBlob,
    clearCustomTexture,
    setCustomObjectFromBlob,
    clearCustomObject,
    setNoisePreviewVisible,
    setDebugGeometryVisible,
  };
}
