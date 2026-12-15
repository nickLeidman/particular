#version 300 es

precision mediump float;

in highp vec2 vTexCoords;
in highp vec3 vFragmentPosition;
in vec3 vNormal;
flat in float vOpacityFactor;

// Shared with emitterVertexShader.glsl (precision highp float): member precisions must match per GLSL ES 3.00.
layout(std140) uniform Camera {
    highp mat4 projection;
    highp mat4 view;
    highp vec3 viewPosition;
};

layout(std140) uniform Lighting {
    highp vec3 lightPosition;
    vec3 lightColor;
};

// Layout and member precisions must match Emitter block in emitterVertexShader.glsl (std140).
layout(std140) uniform Emitter {
    highp mat4 world;

    highp float batchAge;
    highp float batchHash;
    highp float lifetime;
    // padding byte

    highp vec3 gravity;
    // padding byte

    highp vec3 v0;
    // padding

    highp vec3 velocitySpread;
    // padding

    highp vec3 velocityBias;
    highp float size;

    highp float drag;
    highp float angularDrag;
    highp float spawnDuration;
    highp float spawnShape;

    highp float decayMode;
    highp float decayDuration;
    highp float omega0;
    highp float spawnDistribution;

    highp vec4 decayBezier;

    highp vec2 atlasSize;

    highp vec2 atlasOffset;
    highp float randomStartRotation;
    // padding float (align vec2)
    highp vec2 spawnRotation;

    highp vec3 atlasSweepOptions;
    // padding byte

    highp vec3 particleScaleVec;
    // padding byte

    highp vec3 Ka;
    // padding byte

    highp vec3 Kd;
    // padding byte

    highp vec3 Ks;
    highp float Ns;

    highp float swayStrength;
    highp float swayTimeScale;
    highp float attackMode;
    highp float attackDuration;

    highp vec4 attackBezier;

    highp vec3 spawnExtents;
    // padding byte (vec4 below aligns to 16 bytes)

    highp vec4 persistentParams;
    highp vec4 runtimeParams;
    highp vec4 spawnRateNoiseParams;
};

uniform sampler2D uParticleTexture;
// Shared with emitterVertexShader.glsl: precision must match.
uniform highp float uUseLighting;
uniform float uUseTexture;

out vec4 outColor;

void main() {
    vec3 Ka_eff = Ka;
    vec3 Kd_eff = Kd;
    float outAlpha = 1.0;
    if (uUseTexture > 0.5) {
        vec4 texColor = texture(uParticleTexture, vTexCoords);
        Ka_eff = texColor.rgb;
        Kd_eff = texColor.rgb;
        outAlpha = texColor.a;
    }

    vec3 result;
    if (uUseLighting > 0.5) {
        vec3 normal = normalize(vNormal);
        vec3 lightDirection = normalize(lightPosition - vFragmentPosition);
        float diff = abs(dot(normal, lightDirection));
        vec3 ambientTerm = lightColor * Ka_eff;
        vec3 diffuseTerm = diff * lightColor * Kd_eff;

        vec3 specularTerm = vec3(0.0);
        vec3 ks = Ks;
        if (dot(ks, ks) > 0.0) {
            vec3 viewDirection = normalize(viewPosition - vFragmentPosition);
            vec3 reflectDirection = reflect(-lightDirection, normal);
            float shininess = Ns;
            float spec = pow(max(dot(viewDirection, reflectDirection), 0.0), shininess);
            specularTerm = spec * lightColor * ks;
        }

        result = ambientTerm + diffuseTerm + specularTerm;
    } else {
        result = Kd_eff;
    }

    outAlpha *= vOpacityFactor;

    outColor = vec4(result, outAlpha);
}