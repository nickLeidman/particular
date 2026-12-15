# WebGL2 Performance Review & Implementation Plan

Comprehensive performance audit of `@nleidman/particular` targeting **low-end and mobile GPUs** (Mali, Adreno, older Apple GPUs, Intel UHD/integrated graphics) as well as constrained CPUs.

This document is structured as **self-contained implementation batches** with exact file paths, code details, invariants, and verification checklists so an agent can execute each batch independently.

> **Relationship to existing backlog docs:** Supersedes and expands on `backlog/ENGINE-SCENE-EMITTER-PERFORMANCE-REVIEW.md` and `backlog/LIGHTING.md` (which remain useful background for idle demo profiling and lighting aesthetics).

---

## Executive Summary

The core design (stateless analytical physics in the vertex shader + instanced draws + std140 UBOs) is well suited for low-end devices. However, several hot-path bottlenecks currently leave **2×–5× GPU performance** on the table and introduce **GPU memory leaks and mobile compatibility failures**:

| Batch | Status | Focus | Expected Impact on Low-End Devices | Effort |
| :--- | :--- | :--- | :--- | :--- |
| **Batch 1** | **Completed** (`release/0.7.0`) | Emitter hot path & shaders (state readbacks, vertex ALU/VTFs, varyings, Early-Z, indexed geometry) | **Huge** — 2×–4× faster vertex & fragment throughput, zero per-frame GL readbacks | ~1–2 hrs |
| **Batch 2** | **Completed** (`release/0.7.0`) | GPU memory leaks, lazy FBO/Bloom init, idle short-circuit, mobile float-FBO fallbacks | **High** — eliminates VRAM leaks on resize/camera/light updates, ~0% idle GPU, prevents mobile FBO crashes | ~1–1.5 hrs |
| **Batch 3** | **Completed** (`release/0.7.0`) | Bloom & post-processing bandwidth, `mediump` fragment shaders, UBO uploads, fullscreen triangle | **High** (when bloom/PP active) — 40%–60% faster bloom, half fragment ALU/registers on mobile | ~1–1.5 hrs |
| **Batch 4** | Pending | Future scaling (shader variant specialization, Transform Feedback for high-poly 3D meshes) | **High** for 50k+ particles or complex OBJ meshes | Larger |

---

## Batch 1 — Emitter Hot Path, Shaders & Geometry (Highest Impact) — ✅ Completed

> **Status:** Completed in `release/0.7.0` (tasks 1.1–1.4 implemented and verified via library/demo builds, Biome checks, OBJ deduplication verification, and live WebGL2 rendering checks).

### 1.1 Remove per-frame WebGL state readbacks and redundant uniform calls

**Files:**
- `src/emitter/emitter.ts`
- `src/engine/engine.ts`
- `src/textureRenderer/quadRenderer.ts`
- `src/entities/body/body.ts`
- `src/effects/downsampleBlur/downsampleBlur.ts`

**Problem:**
- `src/emitter/emitter.ts` (`L555–L558`) calls `gl.isEnabled(gl.BLEND)`, `gl.getParameter(gl.BLEND_SRC_RGB)`, `gl.getParameter(gl.BLEND_DST_RGB)`, and `gl.isEnabled(gl.DEPTH_TEST)` every frame. On Chromium/ANGLE and Firefox, state queries can trigger client/GPU-process sync overhead.
- `src/emitter/emitter.ts` (`L538, L543, L548`) re-uploads constant sampler unit uniforms (`0, 1, 2`) every frame.
- `src/emitter/emitter.ts` (`L615`) sets `uUseTexture` **inside** the per-batch `for` loop even though `this.particleTexture` is per-emitter.
- `src/textureRenderer/quadRenderer.ts` (`L29, L56, L71`), `src/entities/body/body.ts` (`L46`), and `src/effects/downsampleBlur/downsampleBlur.ts` (`L45, L57`) call `gl.getUniformLocation(...)` on every draw call.

**Implementation:**
1. In `Emitter` constructor (after linking `this.program`):
   - Call `gl.useProgram(this.program)` once and set constant sampler units (`uSimplexTexture` → `0`, `uParticleTexture` → `1` once `uNoiseTexture` is removed in Task 1.4; or `0, 1, 2` if keeping it temporarily). Never call `gl.uniform1i` for those samplers inside `draw()`.
2. In `Emitter.draw()`:
   - Remove the 4 `gl.isEnabled` / `gl.getParameter` calls.
   - `Engine.draw()` guarantees `DEPTH_TEST` is enabled before `scene.draw()` and default blend function is `(ONE, ONE_MINUS_SRC_ALPHA)` with `BLEND` disabled.
   - Inside `Emitter.draw()`:
     - If `useAlphaBlending`: `gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST);`
     - Else: `gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST);`
     - After the batch loop: restore `this.engine.resetBlend(); gl.enable(gl.DEPTH_TEST);` (or track `blendEnabled`/`depthTestEnabled` flags on `Engine` so redundant GL calls are skipped when multiple emitters share state).
   - Move `gl.uniform1f(this.uUseTexture, this.particleTexture ? 1.0 : 0.0)` **before** the batch loop.
   - Replace `this.objects.forEach(...)` inside the batch loop with a plain `for` loop. If `this.objects.length === 1`, bind the single VAO **once before** the batch loop instead of on every batch.
3. Cache all `WebGLUniformLocation` values in the constructors of `QuadRenderer`, `HighPassShader`, `GaussianBlurShader`, `Body`, and `DownsampleBlur`.

---

### 1.2 Indexed geometry / 4-vertex default quad (`33%`–`5×` fewer vertex shader invocations)

**Files:**
- `src/emitter/emitter.ts`
- `src/entities/body/body.ts`
- `src/loaders/objectLoader/objectLoader.ts`
- `src/loaders/objectLoader/types.ts`

**Problem:**
- `src/emitter/plane.obj` parses into **6 unindexed vertices** drawn with `gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count)`.
- Because the **entire particle physics simulation** runs in the vertex shader, every quad particle executes the vertex shader **6 times instead of 4** (50% wasted vertex work).
- Custom 3D OBJ models parsed by `ObjectLoader` are also unindexed, causing **3×–5× redundant vertex shader invocations** because shared vertices cannot hit the GPU post-transform vertex cache.

**Implementation:**
1. Extend `Geometry['data']` (in `src/loaders/objectLoader/types.ts`) with an optional `indices?: number[]` (keep backwards compatible if a consumer supplies unindexed `Geometry`).
2. In `ObjectLoader.parseOBJ()` (`src/loaders/objectLoader/objectLoader.ts`):
   - Deduplicate vertex tuples (`posIdx/uvIdx/normIdx` string key → `Map<string, number>`) per geometry so each unique vertex is pushed once into `position`/`texcoord`/`normal`, and push its index into `indices`.
   - Use `Uint16Array` when `vertexCount <= 65535` (half the index bandwidth) and `Uint32Array` otherwise.
3. In `Body.createVAOs()` (`src/entities/body/body.ts`):
   - **Bonus win:** Interleave `position` (3), `normal` (3), `texcoord` (2) into a **single `ARRAY_BUFFER`** (`stride = 32` bytes) instead of 3 separate VBOs — better vertex cache locality on mobile GPUs and fewer buffer handles to track/dispose.
   - If `geometry.data.indices` is present, create and bind an `ELEMENT_ARRAY_BUFFER` inside the VAO (the VAO captures the EBO binding!) and return `{ vao, vertexCount, indexCount, indexType, buffers }`.
   - Also keep `plane.obj` (or create a built-in 4-vertex indexed quad directly in `Emitter` without running `ObjectLoader.parseOBJ` at startup!). A hardcoded 4-vertex quad `[-1,-1,0], [1,-1,0], [1,1,0], [-1,1,0]` with indices `[0,1,2, 0,2,3]` avoids parsing OBJ text on every `new Emitter()` and uses 4 vertices.
4. In `Emitter.draw()` and `Body.draw()`:
   - When `indexCount > 0`: call `gl.drawElementsInstanced(gl.TRIANGLES, indexCount, indexType, 0, particleBatch.count)` (or `gl.drawElements` in `Body`).
   - Otherwise fall back to `gl.drawArraysInstanced` / `gl.drawArrays`.

**Invariant to verify:**
- Winding order (CCW front face), normal `(0, 0, 1)`, and V-flipped UVs (`(0,1), (1,1), (1,0), (0,0)` matching `plane.obj` + `vt` flip in `ObjectLoader`) must match current rendering so textures are not upside down and `CULL_FACE` in `Body` still culls back faces.

---

### 1.3 Optimize `emitterVertexShader.glsl` & `emitterFragmentShader.glsl`

**Files:**
- `src/emitter/emitterVertexShader.glsl`
- `src/emitter/emitterFragmentShader.glsl`
- `src/shaderFragments/physics.frag`
- `src/shaderFragments/envelope.glsl`

**Problems & exact fixes:**

1. **Remove per-vertex `inverse(model)` (`emitterVertexShader.glsl:321`):**
   - Replace `vNormal = mat3(transpose(inverse(model))) * aNormal;` with:
     ```glsl
     // rotationMatrix is orthonormal; sizeScale is strictly positive (sizeF > 0, sizeVariance >= 0.5).
     // Normal matrix of (R * S) is R * inv(S), up to positive scale which fragment normalize() removes.
     vNormal = rotMat3 * (aNormal / max(sizeScale, vec3(1e-6)));
     ```
   - Note: If `uUseLighting < 0.5`, skip computing `vNormal` and `vFragmentPosition` altogether (pass `uUseLighting` or check if `Emitter` shares it; even better with Task 4.1 variants later).

2. **Eliminate 4 `mat4 * mat4` multiplies (`emitterVertexShader.glsl:238, 252-264, 305-312`):**
   - Work in `mat3` for rotation instead of `mat4`:
     ```glsl
     mat3 rotMat3;
     if (uBillboard > 0.5) {
         // Fast 2D Z-rotation + billboard alignment (no 3D axis-angle mat4!)
         float c = cos(spinAngle);
         float s = sin(spinAngle);
         mat3 spinZ = mat3(
             c, s, 0.0,
            -s, c, 0.0,
             0.0, 0.0, 1.0
         );
         rotMat3 = transpose(mat3(view)) * spinZ;
     } else {
         vec3 initialAxis = randomUnitAxis(instanceIndex, effectiveHash + NOISE_INITIAL_AXIS);
         float initialAngle = sampleNoise(instanceIndex, effectiveHash + NOISE_INITIAL_ANGLE) * 2.0 * PI;
         mat3 rotInit = mat3(rotate(mat4(1.0), initialAngle, initialAxis)); // or add rotate3() helper
         vec3 spinAxis = randomUnitAxis(instanceIndex, effectiveHash + NOISE_SPIN_AXIS);
         mat3 rotSpin = mat3(rotate(mat4(1.0), spinAngle, spinAxis));
         rotMat3 = rotSpin * rotInit;
     }
     ```
   - Add a `mat3 rotate3(float angle, vec3 axis)` helper in `src/shaderFragments/transform.frag` so free-mode never allocates/multiplies `mat4`s either.
   - Skip `angularVelocity` noise + `rotateInFluid` when `omega0 == 0.0 && randomStartRotation < 0.5` (`spinAngle = 0.0`, `spinZ = mat3(1.0)`).
   - Compute world position directly:
     ```glsl
     vec3 particleOrigin = world[3].xyz + totalDisplacement + spawnDisplacement;
     vec3 worldPos = (rotMat3 * (aPosition.xyz * sizeScale) + particleOrigin) * uPixelRatio;
     vFragmentPosition = worldPos;
     gl_Position = projection * view * vec4(worldPos, 1.0);
     ```
   - **Verify:** Check `world` in `Emitter.createBatch()` — it is always `M4.translation(x, logicalHeight - y, 0)`, so `world[3].xyz` is exact. Check sign convention of `spinZ` against `rotate(mat4(1.0), spinAngle, vec3(0,0,1))` in `transform.frag` (`col0 = (c, s, 0)`, `col1 = (-s, c, 0)` — matches!).

3. **Strip dead varyings & move atlas sweep to vertex shader (`emitterVertexShader.glsl:97-106`, `emitterFragmentShader.glsl:5-14, 97-115`):**
   - **Delete completely:** `vPosition`, `vColorSeed` (and its unused `sampleNoiseNormalized` call on `L315`), `vRipeness` (and `L316`), `vBorn`, `vAge`, and `vViewPosition`.
   - **Add `Camera` UBO to `emitterFragmentShader.glsl`** (identical layout to vertex shader; binding point 0 is already bound):
     ```glsl
     layout(std140) uniform Camera {
         mat4 projection;
         mat4 view;
         vec3 viewPosition;
     };
     ```
     Use `viewPosition` directly instead of `vViewPosition`.
   - **Move `sweep()` and atlas UV calculation to `emitterVertexShader.glsl`:**
     ```glsl
     vec2 atlasOff = atlasSweepOptions.z != 0.0 ? sweep(atlasOffset, age, atlasSweepOptions) : atlasOffset;
     vec2 atlasStep = 1.0 / atlasSize;
     vTexCoords = aTexcoord * atlasStep + atlasOff * atlasStep;
     ```
     Because `aTexcoord` interpolates linearly across the triangle and `atlasStep`/`atlasOff` are constant per particle, interpolating `vTexCoords` gives the **exact same UV** per fragment while removing `sweep()`, `1.0 / atlasSize`, `mod`, and `floor` from every pixel!
   - **Varying budget drops from 18 floats → 9 floats** (`vTexCoords` vec2, `vOpacityFactor` flat float, `vFragmentPosition` vec3, `vNormal` vec3).

4. **Early-cull invisible particles in vertex shader (`emitterVertexShader.glsl:235`):**
   - Right after computing `opacityF`, add:
     ```glsl
     if (opacityF <= 0.001) {
         gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
         return;
     }
     ```

5. **Remove `discard;` and guard texture fetch in `emitterFragmentShader.glsl`:**
   - Delete `if (vBorn < 1.0) { discard; }` (`L108–L110`). Dead particles already output degenerate clip-space `vec4(2.0, 2.0, 2.0, 1.0)` for all vertices, so 0 fragments are rasterized. Removing `discard` re-enables hardware Early-Z / HSR / Forward Pixel Kill across the entire draw call.
   - Guard the texture lookup behind the uniform branch:
     ```glsl
     vec3 Ka_eff = Ka;
     vec3 Kd_eff = Kd;
     float outAlpha = 1.0;
     if (uUseTexture > 0.5) {
         vec4 texColor = texture(uParticleTexture, vTexCoords);
         Ka_eff = texColor.rgb;
         Kd_eff = texColor.rgb;
         outAlpha = texColor.a;
     }
     ```
   - Inside `if (uUseLighting > 0.5)`: skip specular `viewDirection`/`reflect`/`pow` when `dot(Ks, Ks) <= 0.0` (common for matte/unlit-specular sprites).

6. **Clean up `src/shaderFragments/physics.frag` and `src/shaderFragments/envelope.glsl`:**
   - In `physics.frag`:
     - Move `vMag`/`vDir` inside the `else` (`k >= 1e-9`) branch in `displaceInFluid` so zero-drag particles skip `length` + division completely.
     - Replace `normalize(velocity)` with `velocity / vMag` (avoiding a second `sqrt`) in both `displaceInFluid` and `velocityInFluid`.
     - Add a combined `displaceAndVelocityInFluid(velocity, acceleration, time, drag, out disp, out vel)` helper used when `swayStrength > 0.0` so `vMag`, `vDir`, and `1.0 + k * vMag * time` are computed once.
   - In `envelope.glsl`:
     - In `solveBezierT` (`L21–L33`), reduce loop bound from `8` to `5` and add `float err = bx - x; if (abs(err) < 1e-4) break;` before computing the derivative/division.

---

### 1.4 Replace vertex texture noise (`uNoiseTexture`) with ALU integer hash & optimize `SimplexNoise`

**Files:**
- `src/emitter/emitterVertexShader.glsl`
- `src/emitter/emitter.ts`
- `src/noise/simplex/simplexNoise.ts`
- `src/engine/engine.ts`

**Problem:**
- `emitterVertexShader.glsl` performs **10–17 `texelFetch(uNoiseTexture, ...)` calls per vertex** (high latency on mobile VTF units, thrashes the vertex texture cache).
- Every `new Emitter()` compiles 3 extra shader programs (`Noise`, `SimplexNoise`, `SimplexNoise`'s `QuadRenderer`), creates 2 FBOs + 2 `256×256` RGBA textures, and **never deletes the temporary FBOs/programs**.

**Implementation:**
1. In `emitterVertexShader.glsl`:
   - Replace `noise2d` / `sampleNoise` with a pure integer hash using the already-included `perlin1dHash(uint)` from `src/shaderFragments/perlin1d.glsl`:
     ```glsl
     float sampleNoise(float index, float offset) {
         uint seed = uint(index) * 1664525u ^ uint(offset) * 1013904223u;
         return float(perlin1dHash(seed) & 0xffffu) * (1.0 / 65535.0);
     }
     ```
   - Ensure `effectiveHash` + offset stays well-mixed across generations: because `perlin1dHash` is a full avalanche 32-bit Wang/Murmur finalizer, pass `uint(gl_InstanceID)` and `uint(effectiveHash) + uint(offset)` (or keep the `float` signature to avoid touching `spawn.glsl`!).
   - Delete `uniform sampler2D uNoiseTexture;`, `noise2d()`, and the `Noise` texture creation/binding in `Emitter`.
   - Note: `Noise` (`src/noise/noise.ts`) is **not exported** in `src/index.ts` and only used by `Emitter`, so this has zero public API breakage.
2. In `src/noise/simplex/simplexNoise.ts`:
   - Change texture storage from `gl.RGBA` to **`gl.R8`** (`gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this._width, this._height, 0, gl.RED, gl.UNSIGNED_BYTE, null)`).
   - `R8` is guaranteed color-renderable in WebGL2 core, uses **4× less memory & L1 cache**, and renders identically in `SimplexNoise.draw()` (since `simplexFragmentShader.glsl` already outputs `(r, 0, 0, 1)`).
   - Lazy-create `this.quadRenderer` inside `draw()` instead of `constructor()` so `Emitter` doesn't compile an unused `QuadRenderer` shader program!
   - Add `dispose()` to `SimplexNoise` (deletes `program`, `framebuffer`, `texture`, and `quadRenderer` if created).
3. Share **one** lazy-initialized `SimplexNoise` texture on `Engine` (e.g., `engine.getSharedSimplexTexture()`), allocated only when an emitter actually needs it (or once per `Engine`), instead of per `Emitter`.

---

## Batch 2 — GPU Memory Leaks, Lazy Post-Processing & Mobile Compatibility — ✅ Completed

> **Status:** Completed in `release/0.7.0` (tasks 2.1–2.3 implemented and verified via library/demo builds, Biome checks, live demo rendering, and an 11-check WebGL2 browser verification suite covering leaks, idle short-circuit, Bloom+post-processor chaining, mobile FBO fallbacks, and `.dispose()` teardown).

### 2.1 Fix `Entity.setup()` UBO leak and double refresh in `Scene`

**Files:**
- `src/entities/entity/entity.ts`
- `src/scene/scene.ts`

**Problem:**
- `Entity.setup()` (`src/entities/entity/entity.ts:23-48`) calls `gl.createBuffer()` twice (`cameraBuffer`, `lightBuffer`) and never saves or deletes them. Every camera change, light color change, or window resize leaks 2 GPU buffers per entity.
- `Scene` (`src/scene/scene.ts:23-26`) calls `this.light.setPosition(...)` (which invokes `refreshEntitySetup()`) and then calls `this.refreshEntitySetup()` a **second time** immediately after.

**Implementation:**
1. Move `cameraBuffer` and `lightBuffer` ownership to `Scene` (or `Engine`):
   - Allocate **one** `cameraUbo` (36 floats = 144 bytes) and **one** `lightUbo` (8 floats = 32 bytes) with `gl.bufferData(..., byteLength, gl.DYNAMIC_DRAW)` once in `Scene` constructor, alongside reusable `Float32Array` backing arrays (zero GC allocations on camera/light move!).
   - On `camera.onUpdate` / `light.onUpdate`, update the UBOs via `gl.bufferSubData(gl.UNIFORM_BUFFER, 0, ...)` — and update `light.position` without triggering a duplicate `refreshEntitySetup`.
   - Bind `cameraUbo` and `lightUbo` to `Engine.BindingPoints.Camera` and `Engine.BindingPoints.Lighting` in `Scene.draw()` (supports multiple scenes with different cameras/lights cleanly!).
2. In `Entity` constructor (not `setup()`):
   - Bind uniform block indices (`Camera`, `Lighting`) **once** if `index !== gl.INVALID_INDEX` (guarding against `INVALID_INDEX` avoids WebGL errors on entities that don't declare `Lighting`!).
   - Keep `setup(camera, light)` as an empty/optional hook for subclass backwards compatibility.

---

### 2.2 Fix `Engine.resize()` VRAM leak & lazy-allocate post-processing targets

**Files:**
- `src/engine/engine.ts`
- `src/effects/bloom/bloom.ts`

**Problem:**
- `Engine.resize()` (`src/engine/engine.ts:202-204`) overwrites `this.textureA`, `this.textureB`, and `this.buffer` (plus a leaked `renderbuffer` inside `createFrameBuffer`) without deleting the previous GPU resources.
- `Engine` constructor eagerly allocates two full-res `RGBA16F` textures, a `DEPTH24_STENCIL8` renderbuffer, and compiles all 5 `BloomEffect` shader programs even when post-processing and bloom are never used.
- `Engine.draw()` (`L102-L130`) skips clearing when `!hasActiveContent()`, **but still executes all Bloom/post-processing passes every frame** on the stale offscreen texture!

**Implementation:**
1. Track `private depthRenderbuffer: WebGLRenderbuffer | null = null` alongside nullable `textureA`, `textureB`, `buffer`, and `bloomEffect: BloomEffect | null = null`.
2. Add `ensurePostProcessingTargets()` called lazily only when `hasPostProcessing` becomes true (`setBloom({ enabled: true })` or `attachPostProcessor(...)`), and in `resize()` **only if targets are already allocated**.
3. Before recreating in `resize()` (and in a new `Engine.dispose()`), delete old `textureA`, `textureB`, `depthRenderbuffer`, and `buffer`.
4. Switch `createFrameBuffer()` renderbuffer format from `gl.DEPTH24_STENCIL8` to **`gl.DEPTH_COMPONENT16`** (stencil is never used; half the memory bandwidth on mobile).
5. **Idle short-circuit in `Engine.draw()`:**
   - Track `private wasActiveLastFrame = false`.
   - Check `const hasActive = this.scenes.some((s) => s.hasActiveContent());`.
   - When `!hasActive && !this.wasActiveLastFrame && this.overlayCallbacks.length === 0`: return early (do nothing — zero clears, zero bloom passes, zero post-processing!).
   - When transitioning from active → idle (`!hasActive && this.wasActiveLastFrame`): clear default framebuffer once so the last frame doesn't linger, set `wasActiveLastFrame = false`, and skip bloom/post-processing.
6. **Tile-GPU depth discard:** After rendering scenes to `this.buffer` (before post-processing), call:
   ```ts
   gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
   ```
   On Mali/Adreno/Apple TBDR GPUs, this tells the driver not to write the temporary depth buffer from on-chip tile memory back to main RAM.
7. **Fix `BloomEffect.draw()` target bug:** In `src/effects/bloom/bloom.ts:124`, `draw()` hardcodes `this.engine.resetRenderTarget()` before the composite pass, clobbering the offscreen target that `engine.ts:120` bound when `postProcessingPipeline.length > 0`. Pass the destination framebuffer/texture into `bloomEffect.draw(sceneTexture, outputFramebuffer, outputTexture)` (or `null` for default backbuffer).

---

### 2.3 Mobile Float-FBO Compatibility & Context Defaults

**Files:**
- `src/engine/engine.ts`
- `src/effects/bloom/bloom.ts`
- `src/loaders/textureLoader/textureLoader.ts`

**Problem:**
- `src/engine/engine.ts:64` calls `gl.getExtension('EXT_color_buffer_float')` and ignores its return value. Both `RGBA16F` (`engine.ts:314`) and `R11F_G11F_B10F` (`bloom.ts:285`) require `EXT_color_buffer_float` to be color-renderable in WebGL2! Without it (older iOS/Android GPUs), FBOs fail silently with `FRAMEBUFFER_INCOMPLETE_ATTACHMENT`.
- `engine.ts:314` uploads `gl.RGBA16F` with `type = gl.FLOAT` instead of `gl.HALF_FLOAT`.
- `engine.ts:56` leaves `antialias` at WebGL default (`true`), paying for 4× MSAA on fullscreen canvas even for sprite-only particle apps.
- `engine.ts:358-378` (`createProgramFromShaders`) never calls `gl.deleteShader(...)` after `gl.linkProgram`.
- `textureLoader.ts:15` never calls `bitmap.close()` after `gl.texImage2D`.

**Implementation:**
1. Detect and store render-target format capability once in `Engine` constructor:
   - Check `EXT_color_buffer_float` → if supported: scene target `{ internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT }`, bloom target `{ internalFormat: gl.R11F_G11F_B10F, format: gl.RGB, type: gl.UNSIGNED_INT_10F_11F_11F_REV }`.
   - Else check `EXT_color_buffer_half_float` → both use `{ internalFormat: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT }`.
   - Else fallback → both use `{ internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE }` (SDR fallback, guaranteed renderable everywhere).
2. Add optional `antialias?: boolean` (recommend defaulting to `false`, or document clearly if keeping `true` for backwards compatibility), `depth?: boolean`, and `maxPixelRatio?: number` options to `Engine` constructor.
3. In `Engine.createProgramFromShaders`: call `gl.deleteShader(vertexShader)` and `gl.deleteShader(fragmentShader)` right after `gl.linkProgram(program)` (in both success and error paths).
4. In `TextureLoader.load()`:
   - Call `bitmap.close()` immediately after `gl.texImage2D(..., bitmap)`.
   - Cache `EXT_texture_filter_anisotropic` and `maxAnisotropy` on `Engine` instead of querying `getExtension`/`getParameter` per texture load.
   - Add an optional `mipmapFilter?: 'bilinear' | 'trilinear'` option (default `'bilinear'` → `gl.LINEAR_MIPMAP_NEAREST`, which nearly halves mipmap sampling cost on mobile GPUs).
5. Add `.dispose()` methods to `Engine`, `Emitter`, `Body`, `BloomEffect`, and `QuadRenderer` to release programs, VAOs, VBOs, UBOs, FBOs, and textures cleanly.

---

## Batch 3 — Bloom Bandwidth, `mediump`, UBO Ring & Post-Process Polish — ✅ Completed

> **Status:** Completed in `release/0.7.0` (tasks 3.1–3.4 implemented and verified via library/demo builds, Biome checks, live demo rendering with Bloom `low`/`medium`/`high` + multi-batch emission, and a 9-check WebGL2 browser verification suite covering fullscreen triangle coverage, Bloom FP16 safety/resize/quality switching, 10-batch `bindBufferRange` UBO staging, `mediump` emitter lighting, expiring-batch early exit, separable `GaussianBlurShader` standalone & chained with Bloom, and `DownsampleBlur` zero-reallocation).

### 3.1 Fullscreen triangle (replace 6-vertex quad)

**Files:**
- `src/commonShaders/quadVertexShader.glsl`
- `src/engine/engine.ts`

**Implementation:**
- Replace `quadVertexShader.glsl` with:
  ```glsl
  #version 300 es
  precision highp float;

  out vec2 vPosition;

  void main() {
      vec2 pos = vec2(
          (gl_VertexID == 1) ? 3.0 : -1.0,
          (gl_VertexID == 2) ? 3.0 : -1.0
      );
      gl_Position = vec4(pos, 0.0, 1.0);
      vPosition = pos * 0.5 + 0.5;
  }
  ```
- Change `Engine.drawQuad()` (`src/engine/engine.ts:185`) to `this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);`.
- **Critical:** Both `src/noise/simplex/simplexVertexShader.glsl` and `src/noise/noiseVertexShader.glsl` also rely on `engine.drawQuad()` with a 6-vertex array! Update `simplexVertexShader.glsl` to the exact same 3-vertex fullscreen triangle (or import `quadVertexShader.glsl` directly since `simplexVertexShader.glsl` outputs identical `0..1` UVs) and update `noiseVertexShader.glsl` too if it is kept — otherwise changing `drawQuad()` to 3 vertices will only render the lower-right triangle of those textures.

---

### 3.2 Optimize Bloom passes, taps, and VRAM (`40%–60%` faster bloom)

**Files:**
- `src/effects/bloom/bloom.ts`
- `src/effects/bloom/bloomPrefilterFragmentShader.glsl`
- `src/effects/bloom/bloomDownsampleFragmentShader.glsl`
- `src/effects/bloom/bloomBlurFragmentShader.glsl`
- `src/effects/bloom/bloomUpsampleFragmentShader.glsl`
- `src/effects/bloom/bloomCompositeFragmentShader.glsl`

**Implementation:**
1. **5-tap bilinear Gaussian blur (`bloomBlurFragmentShader.glsl`):**
   - Because bloom textures use `gl.LINEAR`, pack adjacent tap pairs `(1, 2)` and `(3, 4)` into hardware bilinear fetches:
     ```glsl
     vec3 color = texture(uTexture, vPosition).rgb * 0.227027;
     color += texture(uTexture, vPosition + stepDir * 1.38461538).rgb * 0.3162162;
     color += texture(uTexture, vPosition - stepDir * 1.38461538).rgb * 0.3162162;
     color += texture(uTexture, vPosition + stepDir * 3.23076923).rgb * 0.070270;
     color += texture(uTexture, vPosition - stepDir * 3.23076923).rgb * 0.070270;
     ```
   - Cuts texture fetches per blur pass from **9 → 5** (44% bandwidth reduction).
2. **Eliminate redundant `copyTexture` pass and `upsampleTextures` array (`bloom.ts:118, 258-270`):**
   - Do **not** allocate `upsampleTextures` at all (saves 1/3 of all bloom VRAM!).
   - Option A (simplest, fastest): During upsample (`for (let i = lastIndex - 1; i >= 0; i--)`), enable additive blending (`gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);`) and render `levels[i + 1].texture` directly onto `levels[i].texture`! This eliminates:
     - All `upsampleTextures`,
     - The `copyTexture` pass (`L118`),
     - The `uHighTexture` texture fetch in `bloomUpsampleFragmentShader.glsl`!
   - Disable `BLEND` right after the upsample loop (`gl.disable(gl.BLEND)`), then composite `levels[0].texture` with `sceneTexture`.
3. **Pass `uTexelSize` as a `vec2` uniform** (or keep `1.0 / vec2(textureSize(...))` — `uTexelSize` avoids an integer-to-float conversion + division per fragment on low-end GPUs).
4. **Set sampler uniform unit bindings (`0`, `1`) once** in `createProgramWithUniforms` instead of on every pass.
5. **Low-quality fast mode:** For `quality: 'low'`, skip `blurLevel(i)` (downsample + bilinear tent upsample already acts as a Dual-Kawase blur), cutting total passes from **17 → 9**.
6. **Switch all 5 bloom fragment shaders to `precision mediump float;`** (keep `highp` on `vPosition` UV if targeting > 2048px displays to prevent sub-texel jitter: `in highp vec2 vPosition;`).

---

### 3.3 `mediump` in `emitterFragmentShader.glsl` & UBO upload optimization

**Files:**
- `src/emitter/emitterFragmentShader.glsl`
- `src/emitter/emitter.ts`

**Implementation:**
1. In `emitterFragmentShader.glsl`:
   - Set default `precision mediump float;`.
   - Explicitly qualify world-space coordinate values that can exceed FP16 precision (> 2048px) as `highp`: `in highp vec3 vFragmentPosition;`, `highp vec3 lightPosition;` in `Lighting`, `highp vec3 viewPosition;` in `Camera`, and `in highp vec2 vTexCoords;` (for large texture atlases).
   - Keep colors, normals, dot products, diffuse/specular terms, and `outColor` at `mediump` (FP16 — 2× ALU throughput and half the register pressure on mobile GPUs).
2. In `src/emitter/emitter.ts` (`L617-L619`):
   - Remove the duplicate `gl.bindBuffer(gl.UNIFORM_BUFFER, this.particleBuffer);` (`bindBufferBase` already binds it).
   - **Minimum fix:** Replace `gl.bufferData(gl.UNIFORM_BUFFER, data, gl.DYNAMIC_DRAW)` with `gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data)` to stop reallocating the GPU buffer every draw.
   - **Recommended multi-batch fix:** Query `gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT)` once in `Engine` (typically 256 bytes). Compute `batchStride = Math.ceil((EMITTER_UBO_FLOAT_COUNT * 4) / alignment) * alignment` (512 bytes for 400-byte UBO with 256-byte alignment). Maintain a single dynamic `Float32Array` staging buffer + GPU UBO sized for `maxBatches` (growing on demand). Each frame:
     1. Pack all active batches' 100 floats into the staging buffer at `i * strideFloats`,
     2. Upload the active range **once** via a single `gl.bufferSubData` (or `bufferData` orphan + `bufferSubData`),
     3. Inside the draw loop, switch batches with `gl.bindBufferRange(gl.UNIFORM_BUFFER, Engine.BindingPoints.Emitter, this.particleBuffer, i * batchStride, EMITTER_UBO_BYTE_SIZE)`.
     - Eliminates mid-frame UBO write-after-draw pipeline stalls when rendering multiple batches.

---

### 3.4 Fix `DownsampleBlur` and `GaussianBlurShader`

**Files:**
- `src/effects/downsampleBlur/downsampleBlur.ts`
- `src/textureRenderer/blurFragmentShader.glsl`
- `src/textureRenderer/quadRenderer.ts`

**Implementation:**
- In `DownsampleBlur`: cache allocated `{ width, height }`, use `Math.max(1, Math.floor(resolution.x / 10))`, and only call `setTextureSize()` when dimensions change (not every frame!). Use `engine`'s supported frame texture format instead of hardcoded `RGBA16F` + `FLOAT`.
- In `GaussianBlurShader` / `blurFragmentShader.glsl`: replace the **9×9 = 81-tap 2D `exp()` loop** with a 2-pass separable 5-tap bilinear Gaussian blur (same kernel as Batch 3.2 — **8× faster**).

---

## Batch 4 — Future Architectural Wins (Optional / High Scale)

Only pursue after Batches 1–3 are measured and verified:

1. **Compile-time shader specialization (`Emitter` program cache on `Engine`):**
   - Cache compiled emitter programs keyed by `(useLighting, useTexture, billboard)` using `#define` prefixes injected right after `#version 300 es`.
   - Why: Even with zero-divergence uniform branches, unused lighting/rotation code increases **live register count**, reducing max active threads per shader core on Mali/Adreno.
   - Bonus: When `USE_LIGHTING == 0`, omit `vNormal` and `vFragmentPosition` varyings entirely (varying budget drops to just `vTexCoords` + `flat vOpacityFactor` = **3 floats**!).
2. **WebGL2 Transform Feedback for high-poly 3D meshes (`modelGeometries`):**
   - For a 200-vertex OBJ mesh, vertex-shader physics runs 200× per particle.
   - Run a vertex-only Transform Feedback pass (`gl.RASTERIZER_DISCARD`, `count` points = 1 invocation per particle) writing per-instance `{ worldPos, rotQuat, scale, opacity, atlasOffset }` into an instance VBO (`vertexAttribDivisor(..., 1)`), then draw the mesh instanced reading those precomputed attributes.
3. **Async parallel shader compilation (`KHR_parallel_shader_compile`):**
   - When compiling multiple programs (e.g., 5 bloom shaders), kick off all `compileShader` + `linkProgram` calls before checking `LINK_STATUS` so browsers compile them in parallel across CPU threads.

---

## Verification Checklist for Implementing Agents

After each batch:
1. **Build & Lint:**
   - Run `npm run build` from repo root (builds library + `.d.ts` declarations).
   - Run `npx biome check src/` to enforce repo formatting (single quotes, 2 spaces, line width 140).
   - Run `npm -w demo run build` to ensure the demo workspace compiles cleanly against the updated library.
2. **Visual & Functional Parity (in `demo`):**
   - Billboard mode + Free 3D orientation (default plane AND custom `.obj` model like `PP-coin.obj`).
   - Lighting ON vs OFF, Texture ON (atlas + sweep) vs OFF, Alpha Blending ON vs OFF.
   - Attack & Decay envelopes (`size` and `opacity` modes), Sway (`swayStrength > 0`), Spawn Areas (ellipse/rect/line), Persistent mode + Spawn Rate Noise.
   - Bloom ON (`low`/`medium`/`high`) vs OFF, plus resizing the browser window repeatedly while watching GPU memory / WebGL inspector for zero leaked resources and zero GL errors (`gl.getError() === 0`).
   - Idle state (after particles expire, with and without Bloom enabled): verify canvas clears cleanly once and GPU usage drops near zero.
3. **Performance Measurement:**
   - Compare GPU frame time (`GpuTimer` / Chrome DevTools Performance + WebGL frame timing) before and after each batch at high particle counts (e.g., 10k–50k particles, and with a 3D OBJ mesh) ideally with CPU/GPU throttling or on a low-end device.
