#version 300 es

precision highp float;

layout(location = 0) in vec3 aPosition;

layout(std140) uniform Camera {
    mat4 projection;
    mat4 view;
    vec3 viewPosition;
};

uniform vec2 uOrigin;
uniform vec3 uExtents;
uniform vec2 uRotation;
uniform float uPixelRatio;

void main() {
    vec3 scaled = aPosition * uExtents;
    vec2 rotatedXY = vec2(
        scaled.x * uRotation.x - scaled.y * uRotation.y,
        scaled.x * uRotation.y + scaled.y * uRotation.x
    );
    vec3 logicalPos = vec3(uOrigin + rotatedXY, scaled.z);
    gl_Position = projection * view * vec4(logicalPos * uPixelRatio, 1.0);
}
