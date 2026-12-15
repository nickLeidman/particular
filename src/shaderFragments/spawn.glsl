// Spawn origin displacement for ellipse (0), rectangle (1), and line (2),
// with velocity-biased (0), edge (1), and random (2) distribution modes.
// Included in emitterVertexShader.glsl after PI, sampleNoise, sampleNoiseNormalized, and randomUnitAxis.

const float NOISE_SPAWN_0 = 60.0;
const float NOISE_SPAWN_1 = 61.0;
const float NOISE_SPAWN_2 = 62.0;

vec2 spawnRotate2D(vec2 p, vec2 cs) {
    return vec2(p.x * cs.x - p.y * cs.y, p.x * cs.y + p.y * cs.x);
}

vec2 spawnInvRotate2D(vec2 p, vec2 cs) {
    return vec2(p.x * cs.x + p.y * cs.y, -p.x * cs.y + p.y * cs.x);
}

vec3 computeSpawnDisplacement(
    float shape,
    float distribution,
    vec3 ext,
    vec2 rot,
    vec3 velocity,
    float instanceIndex,
    float batchHash
) {
    if (ext.x <= 0.0 && ext.y <= 0.0 && ext.z <= 0.0) {
        return vec3(0.0);
    }

    vec3 local = vec3(0.0);

    if (shape < 0.5) {
        // Ellipse / Ellipsoid
        if (distribution < 0.5) {
            // velocity-biased: surface projection along local velocity direction
            vec3 lv = vec3(spawnInvRotate2D(velocity.xy, rot), velocity.z);
            if (ext.z > 1e-6) {
                float len = length(lv);
                local = len > 1e-9 ? (lv / len) * ext : vec3(0.0);
            } else {
                float len2 = length(lv.xy);
                local = len2 > 1e-9 ? vec3((lv.xy / len2) * ext.xy, 0.0) : vec3(0.0);
            }
        } else if (distribution < 1.5) {
            // edge: perimeter (2D) or ellipsoid surface (3D)
            if (ext.z > 1e-6) {
                local = randomUnitAxis(instanceIndex, batchHash + NOISE_SPAWN_0) * ext;
            } else {
                float theta = sampleNoise(instanceIndex, batchHash + NOISE_SPAWN_0) * 2.0 * PI;
                local = vec3(cos(theta) * ext.x, sin(theta) * ext.y, 0.0);
            }
        } else {
            // random: uniform area (2D) or uniform volume (3D)
            if (ext.z > 1e-6) {
                vec3 dir = randomUnitAxis(instanceIndex, batchHash + NOISE_SPAWN_0);
                float r = pow(sampleNoise(instanceIndex, batchHash + NOISE_SPAWN_2), 1.0 / 3.0);
                local = dir * (r * ext);
            } else {
                float theta = sampleNoise(instanceIndex, batchHash + NOISE_SPAWN_0) * 2.0 * PI;
                float r = sqrt(sampleNoise(instanceIndex, batchHash + NOISE_SPAWN_1));
                local = vec3(cos(theta) * r * ext.x, sin(theta) * r * ext.y, 0.0);
            }
        }
    } else if (shape < 1.5) {
        // Rectangle / Box
        if (distribution < 0.5) {
            // velocity-biased: ray-AABB exit from origin along local velocity
            vec3 lv = vec3(spawnInvRotate2D(velocity.xy, rot), velocity.z);
            float t = 1e20;
            if (ext.x > 1e-6 && abs(lv.x) > 1e-9) t = min(t, ext.x / abs(lv.x));
            if (ext.y > 1e-6 && abs(lv.y) > 1e-9) t = min(t, ext.y / abs(lv.y));
            if (ext.z > 1e-6 && abs(lv.z) > 1e-9) t = min(t, ext.z / abs(lv.z));
            if (t < 1e19) {
                local = vec3(
                    ext.x > 1e-6 ? clamp(lv.x * t, -ext.x, ext.x) : 0.0,
                    ext.y > 1e-6 ? clamp(lv.y * t, -ext.y, ext.y) : 0.0,
                    ext.z > 1e-6 ? clamp(lv.z * t, -ext.z, ext.z) : 0.0
                );
            }
        } else if (distribution < 1.5) {
            // edge: perimeter (2D) or 6 box faces weighted by area (3D)
            if (ext.z > 1e-6) {
                float aXY = ext.x * ext.y;
                float aXZ = ext.x * ext.z;
                float aYZ = ext.y * ext.z;
                float totalA = aXY + aXZ + aYZ;
                if (totalA > 1e-6) {
                    float u = sampleNoise(instanceIndex, batchHash + NOISE_SPAWN_0) * 2.0 * totalA;
                    float s = sampleNoiseNormalized(instanceIndex, batchHash + NOISE_SPAWN_1);
                    float t = sampleNoiseNormalized(instanceIndex, batchHash + NOISE_SPAWN_2);
                    if (u < aXY) {
                        local = vec3(s * ext.x, t * ext.y, ext.z);
                    } else if (u < 2.0 * aXY) {
                        local = vec3(s * ext.x, t * ext.y, -ext.z);
                    } else if (u < 2.0 * aXY + aXZ) {
                        local = vec3(s * ext.x, ext.y, t * ext.z);
                    } else if (u < 2.0 * (aXY + aXZ)) {
                        local = vec3(s * ext.x, -ext.y, t * ext.z);
                    } else if (u < 2.0 * (aXY + aXZ) + aYZ) {
                        local = vec3(ext.x, s * ext.y, t * ext.z);
                    } else {
                        local = vec3(-ext.x, s * ext.y, t * ext.z);
                    }
                } else {
                    float side = sampleNoise(instanceIndex, batchHash + NOISE_SPAWN_0) < 0.5 ? -1.0 : 1.0;
                    local = vec3(0.0, 0.0, side * ext.z);
                }
            } else {
                float p = ext.x + ext.y;
                if (p > 1e-6) {
                    float u = sampleNoise(instanceIndex, batchHash + NOISE_SPAWN_0) * 2.0 * p;
                    float t = sampleNoiseNormalized(instanceIndex, batchHash + NOISE_SPAWN_1);
                    if (u < ext.x) {
                        local = vec3(t * ext.x, ext.y, 0.0);
                    } else if (u < 2.0 * ext.x) {
                        local = vec3(t * ext.x, -ext.y, 0.0);
                    } else if (u < 2.0 * ext.x + ext.y) {
                        local = vec3(ext.x, t * ext.y, 0.0);
                    } else {
                        local = vec3(-ext.x, t * ext.y, 0.0);
                    }
                }
            }
        } else {
            // random: uniform interior (2D) or volume (3D)
            local = vec3(
                ext.x > 1e-6 ? sampleNoiseNormalized(instanceIndex, batchHash + NOISE_SPAWN_0) * ext.x : 0.0,
                ext.y > 1e-6 ? sampleNoiseNormalized(instanceIndex, batchHash + NOISE_SPAWN_1) * ext.y : 0.0,
                ext.z > 1e-6 ? sampleNoiseNormalized(instanceIndex, batchHash + NOISE_SPAWN_2) * ext.z : 0.0
            );
        }
    } else {
        // Line segment along local X
        if (distribution < 0.5) {
            // velocity-biased: project normalized XY velocity onto line direction
            vec2 lv = spawnInvRotate2D(velocity.xy, rot);
            float len = length(lv);
            local = len > 1e-9 ? vec3((lv.x / len) * ext.x, 0.0, 0.0) : vec3(0.0);
        } else if (distribution < 1.5) {
            // edge: two endpoints
            float side = sampleNoise(instanceIndex, batchHash + NOISE_SPAWN_0) < 0.5 ? -1.0 : 1.0;
            local = vec3(side * ext.x, 0.0, 0.0);
        } else {
            // random: uniform along segment
            local = vec3(sampleNoiseNormalized(instanceIndex, batchHash + NOISE_SPAWN_0) * ext.x, 0.0, 0.0);
        }
    }

    local.xy = spawnRotate2D(local.xy, rot);
    return local;
}
