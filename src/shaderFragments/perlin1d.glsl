// Reusable 1D quintic-fade gradient Perlin noise with 65,536-cell periodic lattice wrapping.
// Pure, uncoupled functions — safe to #include from any vertex, fragment, or post-processing shader.

const int PERLIN1D_PERIOD_MASK = 65535;

/** Fast 32-bit integer bit-hash (Wang/Murmur finalizer). */
uint perlin1dHash(uint x) {
    x ^= x >> 16u;
    x *= 0x7feb352du;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
    x ^= x >> 16u;
    return x;
}

float perlin1dGrad(int i, float dx, uint seed) {
    uint h = perlin1dHash(uint(i & PERLIN1D_PERIOD_MASK) ^ (seed * 0x9e3779b9u));
    float g = float(h & 0xffffu) * (2.0 / 65535.0) - 1.0;
    return g * dx;
}

/** 1-octave 1D gradient Perlin noise in [-1, 1]. */
float perlin1dSigned(float x, uint seed) {
    float xi = floor(x);
    int i0 = int(xi);
    float f = x - xi;
    float u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float n0 = perlin1dGrad(i0, f, seed);
    float n1 = perlin1dGrad(i0 + 1, f - 1.0, seed);
    // Max magnitude for gradients in [-1, 1] is 0.5 at f = 0.5; scale by 2.0 to fill [-1, 1].
    return clamp(mix(n0, n1, u) * 2.0, -1.0, 1.0);
}

/** 1-octave 1D gradient Perlin noise in [0, 1]. */
float perlin1d(float x, uint seed) {
    return perlin1dSigned(x, seed) * 0.5 + 0.5;
}

/** 1–3 octave 1D Perlin fBm in [0, 1] (persistence 0.5, lacunarity 2.0). */
float fbmPerlin1d(float x, float octaves, uint seed) {
    float sum = 0.0;
    float amp = 1.0;
    float freq = 1.0;
    float norm = 0.0;
    int maxOct = int(clamp(octaves, 1.0, 3.0) + 0.5);
    for (int o = 0; o < 3; o++) {
        if (o >= maxOct) {
            break;
        }
        sum += perlin1d(x * freq, seed + uint(o) * 1013u) * amp;
        norm += amp;
        amp *= 0.5;
        freq *= 2.0;
    }
    return sum / norm;
}

/**
 * Shaped [0, 1] modulation multiplier driven by 1D Perlin fBm.
 * Returns 1.0 when strength == 0.0.
 */
float samplePerlin1dModulation(
    float x,
    uint seed,
    float strength,
    float octaves,
    float contrast,
    float bias
) {
    if (strength <= 0.0) {
        return 1.0;
    }
    float n = fbmPerlin1d(x, octaves, seed);
    float shaped = clamp((n - 0.5) * contrast + 0.5 + bias, 0.0, 1.0);
    return mix(1.0, shaped, strength);
}
