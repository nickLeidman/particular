#version 300 es

precision highp float;

in vec2 vTexCoords;
in vec3 vFragmentPosition;
in vec3 vNormal;
flat in float vOpacityFactor;

layout(std140) uniform Camera {
    mat4 projection;
    mat4 view;
    vec3 viewPosition;
};

layout(std140) uniform Lighting {
    vec3 lightPosition;
    vec3 lightColor;
};

// Layout must match Emitter block in emitterVertexShader.glsl (std140).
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

    vec3 particleScaleVec;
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

    vec4 persistentParams;
    vec4 runtimeParams;
    vec4 spawnRateNoiseParams;
};

uniform sampler2D uParticleTexture;
uniform float uUseLighting;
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
        if (dot(Ks, Ks) > 0.0) {
            vec3 viewDirection = normalize(viewPosition - vFragmentPosition);
            vec3 reflectDirection = reflect(-lightDirection, normal);
            float spec = pow(max(dot(viewDirection, reflectDirection), 0.0), Ns);
            specularTerm = spec * lightColor * Ks;
        }

        result = ambientTerm + diffuseTerm + specularTerm;
    } else {
        result = Kd_eff;
    }

    outAlpha *= vOpacityFactor;

    outColor = vec4(result, outAlpha);
}