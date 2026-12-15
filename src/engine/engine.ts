import { BloomEffect, type BloomOptions } from '../effects/bloom/bloom';
import { GpuTimer } from '../gpuTimer/gpuTimer';
import { SimplexNoise } from '../noise/simplex/simplexNoise';
import type { Scene } from '../scene/scene';
import { Vec2 } from '../vec2';

export type { BloomOptions, BloomQuality } from '../effects/bloom/bloom';

/**
 * Particular is a class that represents an object to handle ad draw particle effects on the screen.
 *  */
export class Engine {
  static BindingPoints = {
    Camera: 0,
    Emitter: 1, // particle batch UBO (Emitter block)
    Lighting: 2,
  };

  readonly gl: WebGL2RenderingContext;
  private scenes: Scene[] = [];
  public resolution: Vec2 = new Vec2(0, 0);
  public pixelRatio: number;
  public size: Vec2;

  private time = 0;
  private paused = true;

  // Rendering
  private textureA: WebGLTexture;
  private textureB: WebGLTexture;
  private buffer: WebGLFramebuffer;

  private currentRenderTarget: 'A' | 'B' = 'A';
  private postProcessingPipeline: ((sourceTexture: WebGLTexture) => void)[] = [];
  private overlayCallbacks: (() => void)[] = [];
  private canvasDirty = false;
  private bloomEffect: BloomEffect;
  private sharedSimplexTexture: WebGLTexture | null = null;
  timer: GpuTimer;

  private onBeforeDraw: (() => void) | undefined;
  private onAfterDraw: (() => void) | undefined;

  constructor(
    private canvas: HTMLCanvasElement | OffscreenCanvas,
    options: {
      pixelRatio: number;
      size: { x: number; y: number };
      beforeSetup?: (gl: WebGLRenderingContext) => void;
      onBeforeDraw?: () => void;
      onAfterDraw?: () => void;
    },
  ) {
    this.pixelRatio = options.pixelRatio;
    this.size = new Vec2(options.size.x, options.size.y);
    this.onBeforeDraw = options.onBeforeDraw;
    this.onAfterDraw = options.onAfterDraw;

    const gl = canvas.getContext('webgl2', {
      powerPreference: 'high-performance',
      premultipliedAlpha: true,
    });
    if (!gl) {
      throw new Error('WebGL is not supported');
    }
    this.gl = gl;
    gl.getExtension('EXT_color_buffer_float');

    this.timer = new GpuTimer(this);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    options?.beforeSetup?.(this.gl);

    this.updateResolution();

    this.canvas.width = this.resolution.x;
    this.canvas.height = this.resolution.y;

    this.textureA = this.createFrameTexture();
    this.textureB = this.createFrameTexture();
    this.buffer = this.createFrameBuffer();
    this.bloomEffect = new BloomEffect(this);
  }

  addScene(scene: Scene) {
    this.scenes.push(scene);
  }

  /* Rendering */
  draw() {
    // render the scene
    const [targetTexture] = this.getCurrentRenderTarget();
    const hasBloom = this.bloomEffect.isEnabled();
    const hasPostProcessing = this.postProcessingPipeline.length > 0 || hasBloom;
    if (hasPostProcessing) {
      this.attachRenderTarget(targetTexture, this.buffer);
    } else {
      this.resetRenderTarget();
    }

    // Clear when there is active content/overlays, or once on the transition to idle so stale frames don't linger.
    const hasSceneContent = this.scenes.some((s) => s.hasActiveContent());
    const hasOverlays = this.overlayCallbacks.length > 0;
    if (hasSceneContent || hasOverlays || this.canvasDirty) {
      this.clear();
      this.canvasDirty = hasSceneContent || hasOverlays;
    }

    this.gl.enable(this.gl.DEPTH_TEST);
    for (const scene of this.scenes) {
      scene.draw(this.time);
    }
    this.flipRenderTarget();
    this.gl.disable(this.gl.DEPTH_TEST);

    // render the post-processing
    if (hasPostProcessing) {
      if (hasBloom) {
        const sourceTexture = this.getCurrentRenderSource();
        const isLastPass = this.postProcessingPipeline.length === 0;
        if (!isLastPass) {
          const [bloomTargetTexture] = this.getCurrentRenderTarget();
          this.attachRenderTarget(bloomTargetTexture, this.buffer);
        } else {
          this.resetRenderTarget();
        }
        this.clear();
        this.bloomEffect.draw(sourceTexture);
        this.resetRenderTarget();
        this.flipRenderTarget();
      }
      this.postProcessing();
    }

    // reset the render target
    this.currentRenderTarget = 'A';

    // overlay: draw to current framebuffer (e.g. debug views)
    if (this.overlayCallbacks.length > 0) {
      this.resetViewport();
      for (const cb of this.overlayCallbacks) {
        cb();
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
    return [this.currentRenderTarget === 'A' ? this.textureA : this.textureB];
  }

  getCurrentRenderSource() {
    return this.currentRenderTarget === 'A' ? this.textureB : this.textureA;
  }

  flipRenderTarget() {
    this.currentRenderTarget = this.currentRenderTarget === 'A' ? 'B' : 'A';
  }

  start() {
    let previousTime = performance.now();
    this.paused = false;

    const renderLoop = (timestamp: number) => {
      const delta = timestamp - previousTime;
      previousTime = timestamp;
      if (this.paused) return;
      this.time += delta;
      this.onBeforeDraw?.();
      this.draw();
      this.onAfterDraw?.();
      requestAnimationFrame(renderLoop);
    };
    requestAnimationFrame(renderLoop);
  }

  drawQuad() {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 6);
  }

  clear() {
    const mask = this.gl.COLOR_BUFFER_BIT | this.gl.DEPTH_BUFFER_BIT;
    this.gl.clear(mask);
  }

  /* Resize */
  resize(x: number, y: number) {
    this.size = new Vec2(x, y);
    this.updateResolution();

    this.canvas.width = this.resolution.x;
    this.canvas.height = this.resolution.y;
    this.resetViewport();

    this.textureA = this.createFrameTexture();
    this.textureB = this.createFrameTexture();
    this.buffer = this.createFrameBuffer();
    this.bloomEffect.onResize();

    for (const scene of this.scenes) {
      scene.update();
    }

    this.draw();
  }

  private updateResolution() {
    const width = this.size.x;
    const height = this.size.y;
    const pixelWidth = width * this.pixelRatio;
    const pixelHeight = height * this.pixelRatio;

    this.resolution = new Vec2(pixelWidth, pixelHeight);
  }

  setViewport(x: number, y: number, width: number, height: number) {
    this.gl.viewport(x, y, width, height);
  }

  resetViewport() {
    this.gl.viewport(0, 0, this.resolution.x, this.resolution.y);
  }

  /* Post Processing */
  setBloom(options: Partial<BloomOptions>): BloomOptions {
    return this.bloomEffect.setOptions(options);
  }

  getBloom(): BloomOptions {
    return this.bloomEffect.getOptions();
  }

  attachPostProcessor(processor: (sourceTexture: WebGLTexture) => void) {
    this.postProcessingPipeline.push(processor);
  }

  postProcessing() {
    this.postProcessingPipeline.forEach((processor, index) => {
      const [targetTexture] = this.getCurrentRenderTarget();
      const sourceTexture = this.getCurrentRenderSource();
      if (index !== this.postProcessingPipeline.length - 1) {
        this.attachRenderTarget(targetTexture, this.buffer);
      } else {
        this.resetRenderTarget();
      }
      this.clear();
      processor(sourceTexture);
      this.resetRenderTarget();
      this.flipRenderTarget();
    });
  }

  /* Context */
  attachRenderTarget(texture: WebGLTexture, framebuffer: WebGLFramebuffer | null) {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, framebuffer);
    this.gl.framebufferTexture2D(this.gl.FRAMEBUFFER, this.gl.COLOR_ATTACHMENT0, this.gl.TEXTURE_2D, texture, 0);
  }

  resetRenderTarget() {
    this.gl.bindTexture(this.gl.TEXTURE_2D, null);
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
  }

  resetBlend() {
    this.gl.disable(this.gl.BLEND);
    this.gl.blendFunc(this.gl.ONE, this.gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Returns a shared 256x256 tileable R8 Simplex noise texture, created lazily once per Engine. */
  getSharedSimplexTexture(): WebGLTexture {
    if (!this.sharedSimplexTexture) {
      const simplex = new SimplexNoise(this, { width: 256, height: 256, scale: 0.04, period: 2 });
      this.sharedSimplexTexture = simplex.render();
      simplex.dispose({ keepTexture: true });
    }
    return this.sharedSimplexTexture;
  }

  /* Time */
  now(): number {
    return this.time;
  }

  pause() {
    this.paused = true;
  }

  resume() {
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

    const texture = this.gl.createTexture();
    if (!texture) {
      throw new Error('Failed to create sceneFrameTexture');
    }

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, resolution.x, resolution.y, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindTexture(gl.TEXTURE_2D, null);

    return texture;
  }

  createFrameBuffer(): WebGLFramebuffer {
    const gl = this.gl;
    const framebuffer = gl.createFramebuffer();
    if (!framebuffer) {
      throw new Error('Failed to create framebuffer');
    }
    const renderbuffer = gl.createRenderbuffer();
    if (!renderbuffer) {
      throw new Error('Failed to create renderbuffer');
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, this.resolution.x, this.resolution.y);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, renderbuffer);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    return framebuffer;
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
      throw new Error(gl.getShaderInfoLog(shader) || 'Failed to compile shader');
    }
    return shader;
  }

  createProgramFromShaders(vertexShaderSource: string, fragmentShaderSource: string): WebGLProgram {
    const vertexShader = this.createShader(this.gl.VERTEX_SHADER, vertexShaderSource);
    const fragmentShader = this.createShader(this.gl.FRAGMENT_SHADER, fragmentShaderSource);
    const program = this.gl.createProgram();

    if (!program) {
      throw new Error('Failed to create program');
    }

    this.gl.attachShader(program, vertexShader);
    this.gl.attachShader(program, fragmentShader);
    this.gl.linkProgram(program);

    const success = this.gl.getProgramParameter(program, this.gl.LINK_STATUS);
    if (!success) {
      console.log(this.gl.getProgramInfoLog(program));
      this.gl.deleteProgram(program);
      throw new Error('Failed to link program');
    }
    return program;
  }
}
