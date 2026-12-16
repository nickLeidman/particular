#version 300 es

precision highp float;

#include ../shaderFragments/transform.frag
#include ../shaderFragments/physics.frag
#include ../shaderFragments/envelope.glsl
#include ../shaderFragments/perlin1d.glsl

in vec3 aPosition;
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

uniform float uBillboard;
uniform float uUseLighting;
uniform float uPixelRatio;

out vec3 vFragmentPosition;
out vec3 vNormal;
flat out float vOpacityFactor;
out vec2 vTexCoords;

const float PI = 3.14159265359;
// Noise offsets: rotation 10,13-17; velocity 30,40,50; spawn 60-62; angular 100; size 110; age 120; rate gate 130
const float NOISE_SPIN_START_ANGLE = 10.0;
const float NOISE_INITIAL_AXIS = 13.0;
const float NOISE_INITIAL_ANGLE = 15.0;
const float NOISE_SPIN_AXIS = 16.0;
const float NOISE_SPAWN_RATE_GATE = 130.0;

float sampleNoise(float index, float offset) {
    uint seed = uint(index) * 1664525u ^ uint(offset) * 1013904223u;
    return float(perlin1dHash(seed) & 0xffffu) * (1.0 / 65535.0);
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

vec2 sweep(vec2 offset, float age, vec3 sweepOptions) {
    float ageInSteps = age / sweepOptions.y;
    float currentStep = floor(mod(ageInSteps, sweepOptions.z));
    if (sweepOptions.x == 0.0) {
        return vec2(offset.x + currentStep, offset.y);
    }
    return vec2(offset.x, offset.y + currentStep);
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
        return;
    }

    float opacityF = 1.0;
    if (attackMode > 1.5) opacityF *= attackF;
    if (decayMode > 1.5) opacityF *= decayF;

    if (opacityF <= 0.001) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }

    vOpacityFactor = opacityF;
    float sizeVariance = sampleNoise(instanceIndex, effectiveHash + 110.0) * 0.8 + 0.5;
    vec3 sizeScale = vec3(size * particleScaleVec.x, size * particleScaleVec.y, size * particleScaleVec.z) * sizeF * sizeVariance;

    /* Rotation */
    float spinAngle = randomStartRotation > 0.5
        ? sampleNoiseNormalized(instanceIndex, effectiveHash + NOISE_SPIN_START_ANGLE) * 2.0 * PI
        : 0.0;

    if (omega0 != 0.0) {
        float angularVelocitySpawnDistribution = sampleNoise(instanceIndex, effectiveHash + 100.0) * 2.0 - 1.0;
        float angularVelocityDirection = sign(angularVelocitySpawnDistribution);
        float angularVelocityVarianceAmount = (abs(angularVelocitySpawnDistribution) * 2.0 - 1.0) * 0.5;
        float angularVelocity = angularVelocityDirection * (omega0 + omega0 * angularVelocityVarianceAmount);
        spinAngle = rotateInFluid(spinAngle, angularVelocity, 0.0, age, angularDrag);
    }

    mat3 rotMat3;
    if (uBillboard > 0.5) {
        mat3 billboardRot = transpose(mat3(view));
        if (spinAngle != 0.0) {
            float c = cos(spinAngle);
            float s = sin(spinAngle);
            mat3 spinZ = mat3(
                c,  s, 0.0,
               -s,  c, 0.0,
                0.0, 0.0, 1.0
            );
            rotMat3 = billboardRot * spinZ;
        } else {
            rotMat3 = billboardRot;
        }
    } else {
        vec3 initialAxis = randomUnitAxis(instanceIndex, effectiveHash + NOISE_INITIAL_AXIS);
        float initialAngle = sampleNoise(instanceIndex, effectiveHash + NOISE_INITIAL_ANGLE) * 2.0 * PI;
        mat3 rotInit = rotate3(initialAngle, initialAxis);
        if (spinAngle != 0.0) {
            vec3 spinAxis = randomUnitAxis(instanceIndex, effectiveHash + NOISE_SPIN_AXIS);
            rotMat3 = rotate3(spinAngle, spinAxis) * rotInit;
        } else {
            rotMat3 = rotInit;
        }
    }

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

    vec3 baseDisplacement;
    vec3 sway = vec3(0.0);
    if (swayStrength > 0.0) {
        vec3 currentVel;
        displaceAndVelocityInFluid(velocity, gravity, age, drag, baseDisplacement, currentVel);
        float vLen = length(currentVel);
        if (vLen > 1e-6) {
            vec3 Z = currentVel / vLen;
            vec3 worldUp = vec3(0.0, 1.0, 0.0);  // Y is up in world space
            vec3 X = cross(worldUp, Z);
            float xLen = length(X);
            if (xLen < 1e-5) X = normalize(cross(vec3(1.0, 0.0, 0.0), Z));  // Z parallel to Y
            else X /= xLen;
            vec3 Y = cross(Z, X);
            uint swaySeed = uint(instanceIndex) * 1664525u ^ uint(effectiveHash) * 1013904223u;
            float swayPhase = age * swayTimeScale * 2.56;
            float phaseOffsetX = float(perlin1dHash(swaySeed ^ 0x517cc1b7u) & 0xffffu) * (1.0 / 65535.0);
            float phaseOffsetY = float(perlin1dHash(swaySeed ^ 0x27d4eb2du) & 0xffffu) * (1.0 / 65535.0);
            float nX = perlin1dSigned(swayPhase + phaseOffsetX, swaySeed);
            float nY = perlin1dSigned(swayPhase + phaseOffsetY, swaySeed ^ 0x9e3779b9u);
            sway = swayStrength * (nX * X + nY * Y);
        }
    } else {
        baseDisplacement = displaceInFluid(velocity, gravity, age, drag);
    }
    vec3 totalDisplacement = baseDisplacement + sway;

    // Scale in particle local space, rotate, translate, then scale logical (CSS) -> physical pixels.
    vec3 particleOrigin = world[3].xyz + totalDisplacement + spawnDisplacement;
    vec3 worldPos = (rotMat3 * (aPosition * sizeScale) + particleOrigin) * uPixelRatio;
    gl_Position = projection * view * vec4(worldPos, 1.0);

    if (uUseLighting > 0.5) {
        vFragmentPosition = worldPos;
        // rotMat3 is orthonormal and sizeScale is positive; normal matrix of (R * S) is R * inv(S).
        // Normalize in VS so mediump FS never sees FP16 underflow/overflow from extreme sizeScale.
        vNormal = normalize(rotMat3 * (aNormal / max(sizeScale, vec3(1e-6))));
    }

    vec2 atlasOff = (atlasSweepOptions.z != 0.0 && atlasSweepOptions.y > 0.0)
        ? sweep(atlasOffset, age, atlasSweepOptions)
        : atlasOffset;
    vec2 atlasStep = 1.0 / atlasSize;
    vTexCoords = aTexcoord * atlasStep + atlasOff * atlasStep;
}