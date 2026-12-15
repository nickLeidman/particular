vec3 displaceInFluid(vec3 velocity, vec3 acceleration, float time, float drag) {
    float k = drag; // Assume drag is already scaled as k = (Cd * rho * A) / (2 * mass)
    vec3 accelDisp = 0.5 * acceleration * time * time;
    if (k < 1e-9) {
        // No drag: linear motion + constant acceleration
        return velocity * time + accelDisp;
    }
    float vMag = length(velocity);
    if (vMag <= 1e-9) {
        return accelDisp;
    }
    vec3 vDir = velocity / vMag;
    // Compute displacement with logarithmic slowdown
    return (1.0 / k) * log(1.0 + k * vMag * time) * vDir + accelDisp;
}

/** Current velocity at time t (derivative of displaceInFluid). Used e.g. for sway reference frame. */
vec3 velocityInFluid(vec3 velocity, vec3 acceleration, float time, float drag) {
    float k = drag;
    if (k < 1e-9) {
        return velocity + acceleration * time;
    }
    float vMag = length(velocity);
    if (vMag <= 1e-9) {
        return acceleration * time;
    }
    return velocity / (1.0 + k * vMag * time) + acceleration * time;
}

/** Combined displacement and velocity at time t, sharing vMag and (1 + k * vMag * time). */
void displaceAndVelocityInFluid(
    vec3 velocity,
    vec3 acceleration,
    float time,
    float drag,
    out vec3 displacement,
    out vec3 currentVelocity
) {
    float k = drag;
    vec3 accelVel = acceleration * time;
    vec3 accelDisp = 0.5 * accelVel * time;
    if (k < 1e-9) {
        displacement = velocity * time + accelDisp;
        currentVelocity = velocity + accelVel;
        return;
    }
    float vMag = length(velocity);
    if (vMag <= 1e-9) {
        displacement = accelDisp;
        currentVelocity = accelVel;
        return;
    }
    float denom = 1.0 + k * vMag * time;
    vec3 vDir = velocity / vMag;
    displacement = (1.0 / k) * log(denom) * vDir + accelDisp;
    currentVelocity = velocity / denom + accelVel;
}

float rotateInFluid(float startingAngle, float angularVelocity, float angularAcceleration, float age, float angularDrag) {
    float k = angularDrag; // Assuming k = (Cr * rho * Ar) / (2 * I)

    float theta;
    if (k < 1e-9) {
        // No angular drag: constant angular velocity + acceleration
        theta = angularVelocity * age + 0.5 * angularAcceleration * age * age;
    } else {
        // Compute angular displacement with logarithmic slowdown
        theta = sign(angularVelocity) * (1.0 / k) * log(1.0 + k * abs(angularVelocity) * age);
        theta += 0.5 * angularAcceleration * age * age;
    }
    return theta + startingAngle;
}