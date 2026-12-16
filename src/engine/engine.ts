import type { Scene } from '../scene/scene';
import { Vec2 } from '../vec2';

/**
 * Post-processing effect registered on an `Engine` via `engine.addEffect(effect)`.
 *
 * Rendering contract for `draw(sourceTexture, outputFramebuffer, outputTexture)`:
 * - When `outputFramebuffer` and `outputTexture` are both `null`, this is the final pass and
 *   should render directly to the default framebuffer (`engine.resetRenderTarget()` + `engine.resetViewport()`).
 * - When non-null, `outputTexture` is NOT pre-attached to `outputFramebuffer` and NOT pre-cleared;
 *   implementations must attach it (e.g. `engine.attachRenderTarget(outputTexture, outputFramebuffer)`).
 * - `DEPTH_TEST` is disabled before `draw()` is called. Effects that enable `BLEND` must restore it
 *   via `engine.resetBlend()` before returning.
 * - `dispose?()` is called automatically by `engine.dispose()` unless `{ disposeEffects: false }` is passed.
 */
export interface PostProcessEffect {
  isEnabled(): boolean;
  draw(sourceTexture: WebGLTexture, outputFramebuffer: WebGLFramebuffer | null, outputTexture: WebGLTexture | null): void;
  onResize?(): void;
  dispose?(): void;
}

export interface FrameTextureFormat {
  readonly internalFormat: number;
  readonly format: number;
  readonly type: number;
}

export interface EngineOptions {
  pixelRatio: number;
  size: { x: number; y: number };
  /** Enable WebGL default framebuffer antialiasing (MSAA). Defaults to false for low-end/mobile performance. */
  antialias?: boolean;
  /** Request a depth buffer on the default framebuffer and offscreen FBO. Defaults to true. */
  depth?: boolean;
  /** Optional cap on effective pixelRatio to limit fill-rate on high-DPI mobile screens. */
  maxPixelRatio?: number;
  beforeSetup?: (gl: WebGLRenderingContext) => void;
  onBeforeDraw?: () => void;
  onAfterDraw?: () => void;
}

export interface AnisotropyInfo {
  readonly ext: EXT_texture_filter_anisotropic | null;
  readonly maxAnisotropy: number;
}

/**
 * Particular is a class that represents an object to handle and draw particle effects on the screen.
 */
export class Engine {
  static BindingPoints = {
    Camera: 0,
    Emitter: 1, // particle batch UBO (Emitter block)
    Lighting: 2,
  };

  readonly gl: WebGL2RenderingContext;
  readonly sceneTextureFormat: FrameTextureFormat;
  readonly bloomTextureFormat: FrameTextureFormat;
  readonly uniformBufferOffsetAlignment: number;

  private scenes: Scene[] = [];
  public resolution: Vec2 = new Vec2(0, 0);
  public pixelRatio: number;
  public size: Vec2;

  private readonly depthEnabled: boolean;
  private time = 0;
  private paused = true;
  private rafId: number | null = null;
  private disposed = false;

  // Lazy post-processing resources (only allocated when Bloom or custom post-processors are active)
  private textureA: WebGLTexture | null = null;
  private textureB: WebGLTexture | null = null;
  private buffer: WebGLFramebuffer | null = null;
  private depthRenderbuffer: WebGLRenderbuffer | null = null;

  private currentRenderTarget: 'A' | 'B' = 'A';
  private activeFramebuffer: WebGLFramebuffer | null = null;
  private postProcessingPipeline: ((sourceTexture: WebGLTexture) => void)[] = [];
  private effects: PostProcessEffect[] = [];
  private overlayCallbacks: (() => void)[] = [];
  private wasActiveLastFrame = false;

  private anisotropyChecked = false;
  private anisotropyInfo: AnisotropyInfo = { ext: null, maxAnisotropy: 1 };

  private onBeforeDraw: (() => void) | undefined;
  private onAfterDraw: (() => void) | undefined;

  constructor(
    private canvas: HTMLCanvasElement | OffscreenCanvas,
    options: EngineOptions,
  ) {
    this.pixelRatio =
      options.maxPixelRatio !== undefined && options.maxPixelRatio > 0
        ? Math.min(options.pixelRatio, options.maxPixelRatio)
        : options.pixelRatio;
    this.size = new Vec2(options.size.x, options.size.y);
    this.depthEnabled = options.depth ?? true;
    this.onBeforeDraw = options.onBeforeDraw;
    this.onAfterDraw = options.onAfterDraw;

    const gl = canvas.getContext('webgl2', {
      powerPreference: 'high-performance',
      premultipliedAlpha: true,
      antialias: options.antialias ?? false,
      depth: this.depthEnabled,
      stencil: false,
    }) as WebGL2RenderingContext | null;
    if (!gl) {
      throw new Error('WebGL is not supported');
    }
    this.gl = gl;

    // Detect color-renderable floating-point FBO support once (avoids mobile FRAMEBUFFER_INCOMPLETE_ATTACHMENT).
    const hasColorBufferFloat = Boolean(gl.getExtension('EXT_color_buffer_float'));
    const hasColorBufferHalfFloat = !hasColorBufferFloat && Boolean(gl.getExtension('EXT_color_buffer_half_float'));
    if (hasColorBufferFloat) {
      this.sceneTextureFormat = { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
      this.bloomTextureFormat = {
        internalFormat: gl.R11F_G11F_B10F,
        format: gl.RGB,
        type: gl.UNSIGNED_INT_10F_11F_11F_REV,
      };
    } else if (hasColorBufferHalfFloat) {
      const halfFloatFormat: FrameTextureFormat = { internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT };
      this.sceneTextureFormat = halfFloatFormat;
      this.bloomTextureFormat = halfFloatFormat;
    } else {
      const sdrFormat: FrameTextureFormat = { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };
      this.sceneTextureFormat = sdrFormat;
      this.bloomTextureFormat = sdrFormat;
    }

    const uboAlignment = gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT) as number;
    this.uniformBufferOffsetAlignment = Math.max(4, uboAlignment || 256);

    if (this.depthEnabled) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
    }
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    options?.beforeSetup?.(this.gl);

    this.updateResolution();

    this.canvas.width = this.resolution.x;
    this.canvas.height = this.resolution.y;
  }

  addScene(scene: Scene) {
    this.scenes.push(scene);
  }

  private hasActiveEffects(): boolean {
    for (let i = 0; i < this.effects.length; i++) {
      if (this.effects[i].isEnabled()) return true;
    }
    return false;
  }

  private needsPostProcessing(): boolean {
    return this.postProcessingPipeline.length > 0 || this.hasActiveEffects();
  }

  private ensurePostProcessingTargets(): void {
    if (this.textureA && this.textureB && this.buffer) return;
    this.textureA = this.createFrameTexture();
    this.textureB = this.createFrameTexture();
    const { framebuffer, depthRenderbuffer } = this.createPostProcessingFrameBuffer();
    this.buffer = framebuffer;
    this.depthRenderbuffer = depthRenderbuffer;
  }

  private disposePostProcessingTargets(): void {
    if (this.textureA) {
      this.gl.deleteTexture(this.textureA);
      this.textureA = null;
    }
    if (this.textureB) {
      this.gl.deleteTexture(this.textureB);
      this.textureB = null;
    }
    if (this.depthRenderbuffer) {
      this.gl.deleteRenderbuffer(this.depthRenderbuffer);
      this.depthRenderbuffer = null;
    }
    if (this.buffer) {
      this.gl.deleteFramebuffer(this.buffer);
      this.buffer = null;
    }
  }

  /* Rendering */
  draw() {
    if (this.disposed) return;

    const hasSceneContent = this.scenes.some((s) => s.hasActiveContent());
    const hasOverlays = this.overlayCallbacks.length > 0;

    // Idle short-circuit: skip all rendering, clearing, and post-processing when idle.
    if (!hasSceneContent && !hasOverlays) {
      if (this.wasActiveLastFrame) {
        this.resetRenderTarget();
        this.resetViewport();
        this.clear();
        this.wasActiveLastFrame = false;
      }
      return;
    }

    this.wasActiveLastFrame = true;

    // Overlay-only frame (no active scene content): render overlays directly to backbuffer, skipping FBO & Bloom.
    if (!hasSceneContent) {
      this.resetRenderTarget();
      this.resetViewport();
      this.clear();
      for (let i = 0; i < this.overlayCallbacks.length; i++) {
        this.overlayCallbacks[i]();
      }
      return;
    }

    let lastEnabledEffectIndex = -1;
    for (let i = 0; i < this.effects.length; i++) {
      if (this.effects[i].isEnabled()) {
        lastEnabledEffectIndex = i;
      }
    }
    const hasPostProcessing = this.postProcessingPipeline.length > 0 || lastEnabledEffectIndex !== -1;
    if (hasPostProcessing) {
      this.ensurePostProcessingTargets();
      const [targetTexture] = this.getCurrentRenderTarget();
      this.attachRenderTarget(targetTexture, this.buffer);
    } else {
      this.resetRenderTarget();
    }

    this.resetViewport();
    this.clear();

    if (this.depthEnabled) {
      this.gl.enable(this.gl.DEPTH_TEST);
    }
    for (let i = 0; i < this.scenes.length; i++) {
      this.scenes[i].draw(this.time);
    }

    if (hasPostProcessing && this.depthRenderbuffer !== null) {
      // Hint to tile-based mobile GPUs (Mali/Adreno/Apple) not to write transient depth back to RAM.
      this.gl.invalidateFramebuffer(this.gl.FRAMEBUFFER, [this.gl.DEPTH_ATTACHMENT]);
    }

    this.flipRenderTarget();
    this.gl.disable(this.gl.DEPTH_TEST);

    // render the post-processing
    if (hasPostProcessing) {
      if (lastEnabledEffectIndex !== -1) {
        for (let i = 0; i <= lastEnabledEffectIndex; i++) {
          const effect = this.effects[i];
          if (!effect.isEnabled()) continue;
          const sourceTexture = this.getCurrentRenderSource();
          const isLastPass = i === lastEnabledEffectIndex && this.postProcessingPipeline.length === 0;
          if (!isLastPass) {
            const [effectTargetTexture] = this.getCurrentRenderTarget();
            effect.draw(sourceTexture, this.buffer, effectTargetTexture);
          } else {
            effect.draw(sourceTexture, null, null);
          }
          this.resetRenderTarget();
          this.flipRenderTarget();
        }
      }
      this.postProcessing();
    }

    // reset the render target
    this.currentRenderTarget = 'A';

    // overlay: draw to current framebuffer (e.g. debug views)
    if (hasOverlays) {
      this.resetViewport();
      for (let i = 0; i < this.overlayCallbacks.length; i++) {
        this.overlayCallbacks[i]();
      }
    }
  }

  /** Register a callback to draw on top of the scene after post-processing. Use for debug overlays. */
  attachOverlay(callback: () => void): void {
    this.overlayCallbacks.push(callback);
  }

  /** Remove an overlay callback. */
  removeOverlay(callback: () => void): void {
    const i = this.overlayCallbacks.indexOf(callback);
    if (i !== -1) this.overlayCallbacks.splice(i, 1);
  }

  getCurrentRenderTarget(): [WebGLTexture] {
    this.ensurePostProcessingTargets();
    return [this.currentRenderTarget === 'A' ? (this.textureA as WebGLTexture) : (this.textureB as WebGLTexture)];
  }

  getCurrentRenderSource(): WebGLTexture {
    this.ensurePostProcessingTargets();
    return this.currentRenderTarget === 'A' ? (this.textureB as WebGLTexture) : (this.textureA as WebGLTexture);
  }

  flipRenderTarget() {
    this.currentRenderTarget = this.currentRenderTarget === 'A' ? 'B' : 'A';
  }

  start() {
    if (this.disposed) return;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    let previousTime = performance.now();
    this.paused = false;

    const renderLoop = (timestamp: number) => {
      this.rafId = null;
      const delta = timestamp - previousTime;
      previousTime = timestamp;
      if (this.paused || this.disposed) return;
      this.time += delta;
      this.onBeforeDraw?.();
      this.draw();
      this.onAfterDraw?.();
      if (!this.paused && !this.disposed) {
        this.rafId = requestAnimationFrame(renderLoop);
      }
    };
    this.rafId = requestAnimationFrame(renderLoop);
  }

  drawQuad() {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  clear() {
    const mask = this.depthEnabled ? this.gl.COLOR_BUFFER_BIT | this.gl.DEPTH_BUFFER_BIT : this.gl.COLOR_BUFFER_BIT;
    this.gl.clear(mask);
  }

  /* Resize */
  resize(x: number, y: number) {
    if (this.disposed) return;
    this.size = new Vec2(x, y);
    this.updateResolution();

    this.canvas.width = this.resolution.x;
    this.canvas.height = this.resolution.y;
    this.resetViewport();

    if (this.buffer !== null) {
      this.disposePostProcessingTargets();
      if (this.needsPostProcessing()) {
        this.ensurePostProcessingTargets();
      }
    }
    for (let i = 0; i < this.effects.length; i++) {
      this.effects[i].onResize?.();
    }

    for (let i = 0; i < this.scenes.length; i++) {
      this.scenes[i].update();
    }

    this.draw();
  }

  private updateResolution() {
    const pixelWidth = Math.max(1, Math.round(this.size.x * this.pixelRatio));
    const pixelHeight = Math.max(1, Math.round(this.size.y * this.pixelRatio));

    this.resolution = new Vec2(pixelWidth, pixelHeight);
  }

  setViewport(x: number, y: number, width: number, height: number) {
    this.gl.viewport(x, y, width, height);
  }

  resetViewport() {
    this.gl.viewport(0, 0, this.resolution.x, this.resolution.y);
  }

  /* Post Processing */
  /** Register a post-processing effect (e.g. `new BloomEffect(engine, options)`). */
  addEffect(effect: PostProcessEffect): void {
    if (this.disposed) return;
    if (this.effects.indexOf(effect) === -1) {
      this.effects.push(effect);
    }
    if (effect.isEnabled()) {
      this.ensurePostProcessingTargets();
    }
  }

  /** Remove a previously registered post-processing effect (does not dispose it). */
  removeEffect(effect: PostProcessEffect): void {
    const i = this.effects.indexOf(effect);
    if (i !== -1) this.effects.splice(i, 1);
  }

  attachPostProcessor(processor: (sourceTexture: WebGLTexture) => void) {
    if (this.disposed) return;
    this.postProcessingPipeline.push(processor);
    this.ensurePostProcessingTargets();
  }

  postProcessing() {
    const count = this.postProcessingPipeline.length;
    for (let index = 0; index < count; index++) {
      const processor = this.postProcessingPipeline[index];
      const [targetTexture] = this.getCurrentRenderTarget();
      const sourceTexture = this.getCurrentRenderSource();
      if (index !== count - 1) {
        this.attachRenderTarget(targetTexture, this.buffer);
      } else {
        this.resetRenderTarget();
      }
      this.resetViewport();
      this.clear();
      processor(sourceTexture);
      this.resetRenderTarget();
      this.flipRenderTarget();
    }
  }

  /* Context */
  attachRenderTarget(texture: WebGLTexture, framebuffer: WebGLFramebuffer | null) {
    this.activeFramebuffer = framebuffer;
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, framebuffer);
    this.gl.framebufferTexture2D(this.gl.FRAMEBUFFER, this.gl.COLOR_ATTACHMENT0, this.gl.TEXTURE_2D, texture, 0);
  }

  resetRenderTarget() {
    this.activeFramebuffer = null;
    this.gl.bindTexture(this.gl.TEXTURE_2D, null);
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
  }

  getActiveFramebuffer(): WebGLFramebuffer | null {
    return this.activeFramebuffer;
  }

  resetBlend() {
    this.gl.disable(this.gl.BLEND);
    this.gl.blendFunc(this.gl.ONE, this.gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Cached anisotropic filtering extension and maximum supported anisotropy for TextureLoader. */
  getAnisotropyInfo(): AnisotropyInfo {
    if (!this.anisotropyChecked) {
      this.anisotropyChecked = true;
      const gl = this.gl;
      const ext =
        gl.getExtension('EXT_texture_filter_anisotropic') ||
        gl.getExtension('MOZ_EXT_texture_filter_anisotropic') ||
        gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
      if (ext) {
        const maxAnisotropy = (gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) || 1;
        this.anisotropyInfo = { ext, maxAnisotropy };
      }
    }
    return this.anisotropyInfo;
  }

  /* Time */
  now(): number {
    return this.time;
  }

  pause() {
    this.paused = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  resume() {
    if (this.disposed) return;
    this.paused = false;
    this.start();
  }

  skip(time: number) {
    this.time += time;
    this.draw();
  }

  togglePause() {
    if (this.paused) {
      this.resume();
    } else {
      this.pause();
    }
  }

  /* Factories */
  createFrameTexture(): WebGLTexture {
    const gl = this.gl;
    const resolution = this.resolution;
    const { internalFormat, format, type } = this.sceneTextureFormat;

    const texture = gl.createTexture();
    if (!texture) {
      throw new Error('Failed to create sceneFrameTexture');
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, resolution.x, resolution.y, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindTexture(gl.TEXTURE_2D, null);

    return texture;
  }

  private createPostProcessingFrameBuffer(): { framebuffer: WebGLFramebuffer; depthRenderbuffer: WebGLRenderbuffer | null } {
    const gl = this.gl;
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) {
      throw new Error('Failed to create framebuffer');
    }

    let depthRenderbuffer: WebGLRenderbuffer | null = null;
    if (this.depthEnabled) {
      const renderbuffer = gl.createRenderbuffer();
      if (!renderbuffer) {
        gl.deleteFramebuffer(framebuffer);
        throw new Error('Failed to create renderbuffer');
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, this.resolution.x, this.resolution.y);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, renderbuffer);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      depthRenderbuffer = renderbuffer;
    }

    return { framebuffer, depthRenderbuffer };
  }

  createFrameBuffer(): WebGLFramebuffer {
    return this.createPostProcessingFrameBuffer().framebuffer;
  }

  createShader(type: number, source: string) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) {
      throw new Error('Failed to create shader');
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    const success = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
    if (!success) {
      const infoLog = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(infoLog || 'Failed to compile shader');
    }
    return shader;
  }

  createProgramFromShaders(vertexShaderSource: string, fragmentShaderSource: string): WebGLProgram {
    const gl = this.gl;
    const vertexShader = this.createShader(gl.VERTEX_SHADER, vertexShaderSource);
    let fragmentShader: WebGLShader;
    try {
      fragmentShader = this.createShader(gl.FRAGMENT_SHADER, fragmentShaderSource);
    } catch (error) {
      gl.deleteShader(vertexShader);
      throw error;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vertexShader);
      gl.deleteShader(fragmentShader);
      throw new Error('Failed to create program');
    }

    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);

    // Detach & flag shaders for deletion immediately; WebGL keeps them alive until the program is deleted.
    gl.detachShader(program, vertexShader);
    gl.detachShader(program, fragmentShader);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);

    const success = gl.getProgramParameter(program, gl.LINK_STATUS);
    if (!success) {
      const infoLog = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(infoLog || 'Failed to link program');
    }
    return program;
  }

  /**
   * Stop the render loop and release all GPU resources owned by this Engine. Idempotent.
   * Registered post-processing effects are disposed by default (pass `{ disposeEffects: false }` to keep them alive).
   * Pass `{ disposeScenes: true }` to also dispose all registered scenes and their entities.
   */
  dispose(options?: { disposeScenes?: boolean; disposeEffects?: boolean }): void {
    if (this.disposed) return;
    this.pause();
    this.disposed = true;

    this.disposePostProcessingTargets();

    if (options?.disposeEffects !== false) {
      for (let i = 0; i < this.effects.length; i++) {
        this.effects[i].dispose?.();
      }
    }
    this.effects.length = 0;

    if (options?.disposeScenes) {
      for (let i = 0; i < this.scenes.length; i++) {
        this.scenes[i].dispose({ disposeEntities: true });
      }
    }

    this.scenes.length = 0;
    this.postProcessingPipeline.length = 0;
    this.overlayCallbacks.length = 0;
  }
}
