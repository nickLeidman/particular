#version 300 es

#include ../shaderFragments/transform.frag
#include ../shaderFragments/physics.frag
#include ../shaderFragments/envelope.glsl
#include ../shaderFragments/perlin1d.glsl

precision highp float;

in vec4 aPosition;
in vec3 aNormal;
in vec2 aTexcoord;

layout(std140) uniform Camera {
    mat4 projection;
    mat4 view;
    vec3 viewPosition;
};

layout(std140) uniform Emitter {
    mat4 world;

    float batchAge;
    float batchHash;
    float lifetime;
    // padding byte

    vec3 gravity;
    // padding byte

    vec3 v0;
    // padding

    vec3 velocitySpread;
    // padding

    vec3 velocityBias;
    float size;

    float drag;
    float angularDrag;
    float spawnDuration;
    float spawnShape;

    float decayMode;
    float decayDuration;
    float omega0;
    float spawnDistribution;

    vec4 decayBezier;

    vec2 atlasSize;

    vec2 atlasOffset;
    float randomStartRotation;
    // padding float (align vec2)
    vec2 spawnRotation;

    vec3 atlasSweepOptions;
    // padding byte

    vec3 particleScaleVec;  // per-axis scale (name avoids conflict with scale() built-in)
    // padding byte

    vec3 Ka;
    // padding byte

    vec3 Kd;
    // padding byte

    vec3 Ks;
    float Ns;

    float swayStrength;
    float swayTimeScale;
    float attackMode;
    float attackDuration;

    vec4 attackBezier;

    vec3 spawnExtents;
    // padding byte (vec4 below aligns to 16 bytes)

    // x: persistentEnabled, y: incrementGeneration, z: cycleDuration, w: baseGeneration
    vec4 persistentParams;
    // x: timeSinceStop, y: noiseBasePhase, z: spawnRateNoiseStrength, w: spawnRateNoiseFrequency
    vec4 runtimeParams;
    // x: spawnRateNoiseOctaves, y: spawnRateNoiseContrast, z: spawnRateNoiseBias, w: effectiveSpawnWindow
    vec4 spawnRateNoiseParams;
};

uniform sampler2D uNoiseTexture;
uniform sampler2D uSimplexTexture;
uniform float uBillboard;
uniform float uPixelRatio;

out vec4 vPosition;
out vec3 vFragmentPosition;
out vec3 vNormal;
out vec3 vViewPosition;
flat out float vBorn;
flat out float vOpacityFactor;
out float vColorSeed;
out float vRipeness;
out vec2 vTexCoords;
out float vAge;

const float PI = 3.14159265359;
// Noise offsets: rotation 10,13-17; velocity 30,40,50; spawn 60-62; angular 100; size 110; age 120; rate gate 130; color 200
const float NOISE_SPIN_START_ANGLE = 10.0;
const float NOISE_INITIAL_AXIS = 13.0;
const float NOISE_INITIAL_ANGLE = 15.0;
const float NOISE_SPIN_AXIS = 16.0;
const float NOISE_SPAWN_RATE_GATE = 130.0;

float noise2d(vec2 co, sampler2D sampler){
    // Sample exact texels to avoid linear filtering bias.
    vec2 wrapped = mod(co, 256.0);
    ivec2 texel = ivec2(int(floor(wrapped.x)), int(floor(wrapped.y)));
    return texelFetch(sampler, texel, 0).x;
}

float sampleNoise(float index, float offset) {
    index += offset;
    return noise2d(vec2(mod(index, 256.0), floor(index / 256.0)), uNoiseTexture);
}

float sampleNoiseNormalized(float index, float offset) {
    return sampleNoise(index, offset) * 2.0 - 1.0;
}

// Uniform unit vector on sphere (2 samples at offset and offset+1). For random rotation axes.
vec3 randomUnitAxis(float index, float offset) {
    float theta = sampleNoise(index, offset) * 2.0 * PI;
    float z = sampleNoise(index, offset + 1.0) * 2.0 - 1.0;
    float rxy = sqrt(max(0.0, 1.0 - z * z));
    return vec3(rxy * cos(theta), rxy * sin(theta), z);
}

#include ../shaderFragments/spawn.glsl

void main() {
    float instanceIndex = float(gl_InstanceID);

    float persistentEnabled = persistentParams.x;
    float incrementGeneration = persistentParams.y;
    float cycleDuration = persistentParams.z;
    float baseGeneration = persistentParams.w;

    float timeSinceStop = runtimeParams.x;
    float noiseBasePhase = runtimeParams.y;
    float spawnRateNoiseStrength = runtimeParams.z;
    float spawnRateNoiseFrequency = runtimeParams.w;

    float spawnRateNoiseOctaves = spawnRateNoiseParams.x;
    float spawnRateNoiseContrast = spawnRateNoiseParams.y;
    float spawnRateNoiseBias = spawnRateNoiseParams.z;
    float effectiveSpawnWindow = spawnRateNoiseParams.w;

    float phase = sampleNoise(instanceIndex, batchHash + 120.0) * effectiveSpawnWindow;

    float age;
    float generation = 0.0;
    float birthOffsetInCycle = phase;

    if (persistentEnabled > 0.5) {
        float rawAge = batchAge - phase;
        float genOffset = rawAge < 0.0 ? -1.0 : 0.0;
        generation = baseGeneration + genOffset;
        age = rawAge < 0.0 ? (rawAge + cycleDuration) : rawAge;
        birthOffsetInCycle = phase + genOffset * cycleDuration;
    } else {
        age = batchAge - phase;
    }

    // Early vertex cull for unborn, expired, or gracefully stopped particles (zero fragment cost).
    if (generation < 0.0 || age < 0.0 || age >= lifetime || (timeSinceStop >= 0.0 && age < timeSinceStop)) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vBorn = 0.0;
        return;
    }

    float genHashOffset = 0.0;
    if (persistentEnabled > 0.5 && incrementGeneration > 0.5) {
        uint genWrapped = uint(int(generation) & 65535);
        uint batchSeed = uint(batchHash);
        genHashOffset = float(perlin1dHash(genWrapped ^ (batchSeed * 2654435761u)) & 65535u);
    }
    float effectiveHash = mod(batchHash + genHashOffset, 65536.0);

    // Non-homogeneous Poisson thinning at particle birth time via reusable 1D Perlin modulation.
    if (spawnRateNoiseStrength > 0.0) {
        float noiseX = noiseBasePhase + birthOffsetInCycle * spawnRateNoiseFrequency;
        float spawnProb = samplePerlin1dModulation(
            noiseX,
            uint(batchHash),
            spawnRateNoiseStrength,
            spawnRateNoiseOctaves,
            spawnRateNoiseContrast,
            spawnRateNoiseBias
        );
        float gate = sampleNoise(instanceIndex, effectiveHash + NOISE_SPAWN_RATE_GATE);
        if (gate > spawnProb) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            vBorn = 0.0;
            return;
        }
    }

    float normalizedAge = age / lifetime;

    /* Scale / opacity envelopes (attack × decay) */
    float attackF = attackMode < 0.5
        ? 1.0
        : attackFactor(normalizedAge, attackDuration, attackBezier);
    float decayF = decayMode < 0.5
        ? 1.0
        : decayFactor(normalizedAge, decayDuration, decayBezier);

    float sizeF = 1.0;
    if (attackMode > 0.5 && attackMode < 1.5) sizeF *= attackF;
    if (decayMode > 0.5 && decayMode < 1.5) sizeF *= decayF;

    if (sizeF <= 0.0) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        vBorn = 0.0;
        return;
    }

    float opacityF = 1.0;
    if (attackMode > 1.5) opacityF *= attackF;
    if (decayMode > 1.5) opacityF *= decayF;

    float ageScale = sizeF;
    vOpacityFactor = opacityF;
    float sizeVariance = sampleNoise(instanceIndex, effectiveHash + 110.0) * 0.8 + 0.5;
    vec3 sizeScale = vec3(size * particleScaleVec.x, size * particleScaleVec.y, size * particleScaleVec.z) * ageScale * sizeVariance;
    mat4 scaleMatrix = scale(mat4(1.0), sizeScale);

    /*Rotation*/
    float startAngle = randomStartRotation > 0.5
        ? sampleNoiseNormalized(instanceIndex, effectiveHash + NOISE_SPIN_START_ANGLE) * 2.0 * PI
        : 0.0;

    float angularVelocitySpawnDistribution = sampleNoise(instanceIndex, effectiveHash + 100.0) * 2.0 - 1.0;
    float angularVelocityDirection = sign(angularVelocitySpawnDistribution);
    float angularVelocityVarianceAmount = (abs(angularVelocitySpawnDistribution) * 2.0 - 1.0) * 0.5;

    float angularVelocity = angularVelocityDirection * (omega0 + omega0 * angularVelocityVarianceAmount);
    float spinAngle = rotateInFluid(startAngle, angularVelocity, 0.0, age, angularDrag);

    mat4 rotationMatrixFree = mat4(1.0);
    if (uBillboard < 0.5) {
        vec3 initialAxis = randomUnitAxis(instanceIndex, effectiveHash + NOISE_INITIAL_AXIS);
        float initialAngle = sampleNoise(instanceIndex, effectiveHash + NOISE_INITIAL_ANGLE) * 2.0 * PI;
        mat4 rotationInitial = rotate(mat4(1.0), initialAngle, initialAxis);
        vec3 spinAxis = randomUnitAxis(instanceIndex, effectiveHash + NOISE_SPIN_AXIS);
        mat4 rotationSpin = rotate(mat4(1.0), spinAngle, spinAxis);
        rotationMatrixFree = rotationSpin * rotationInitial;
    }

    mat3 billboardRotation = transpose(mat3(view));
    mat4 rotationMatrixBillboard = mat4(billboardRotation) * rotate(mat4(1.0), spinAngle, vec3(0.0, 0.0, 1.0));
    mat4 rotationMatrix = uBillboard > 0.5 ? rotationMatrixBillboard : rotationMatrixFree;

    vec3 velocity = vec3(
        (sampleNoiseNormalized(instanceIndex, effectiveHash + 30.0) * velocitySpread.x + velocityBias.x) * v0.x,
        (sampleNoiseNormalized(instanceIndex, effectiveHash + 40.0) * velocitySpread.y + velocityBias.y) * v0.y,
        (sampleNoiseNormalized(instanceIndex, effectiveHash + 50.0) * velocitySpread.z + velocityBias.z) * v0.z
    );

    vec3 spawnDisplacement = computeSpawnDisplacement(
        spawnShape,
        spawnDistribution,
        spawnExtents,
        spawnRotation,
        velocity,
        instanceIndex,
        effectiveHash
    );

    vec3 baseDisplacement = displaceInFluid(velocity, gravity, age, drag);
    vec3 sway = vec3(0.0);
    if (swayStrength > 0.0) {
        vec3 currentVel = velocityInFluid(velocity, gravity, age, drag);
        float vLen = length(currentVel);
        if (vLen > 1e-6) {
            vec3 Z = currentVel / vLen;
            vec3 worldUp = vec3(0.0, 1.0, 0.0);  // Y is up in world space
            vec3 X = cross(worldUp, Z);
            float xLen = length(X);
            if (xLen < 1e-5) X = normalize(cross(vec3(1.0, 0.0, 0.0), Z));  // Z parallel to Y
            else X /= xLen;
            vec3 Y = cross(Z, X);
            float u = mod(age * swayTimeScale, 2.0) * 0.5;  // [0,1) for period 2
            float v = mod(instanceIndex + genHashOffset, 256.0) / 256.0;
            float nX = texture(uSimplexTexture, vec2(u, v)).r * 2.0 - 1.0;
            float nY = texture(uSimplexTexture, vec2(u + 0.5, v)).r * 2.0 - 1.0;
            sway = swayStrength * (nX * X + nY * Y);
        }
    }
    vec3 totalDisplacement = baseDisplacement + sway;

    // Rotation then scale: scale is applied in particle local space (correct for non-uniform scale)
    mat4 model = translate(translate(world, totalDisplacement), spawnDisplacement) * rotationMatrix * scaleMatrix;

    // Scale from logical (CSS) pixels to physical pixels in one place; physics unchanged
    mat4 modelScaled = scale(mat4(1.0), vec3(uPixelRatio, uPixelRatio, uPixelRatio)) * model;

    vFragmentPosition = vec3(modelScaled * aPosition);

    vec4 newPosition = projection * view * modelScaled * aPosition;
    gl_Position = newPosition;

    vColorSeed = sampleNoiseNormalized(instanceIndex, effectiveHash + 200.0);
    vRipeness = clamp(age / (lifetime / 16.0), 0.7, 1.0);
    vBorn = 1.0;
    vTexCoords = aTexcoord;
    vAge = age;
    vPosition = aPosition;
    vNormal = mat3(transpose(inverse(model))) * aNormal;
    vViewPosition = viewPosition;
}