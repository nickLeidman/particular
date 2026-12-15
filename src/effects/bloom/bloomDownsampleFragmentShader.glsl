#version 300 es

precision mediump float;

in highp vec2 vPosition;

uniform sampler2D uTexture;
uniform highp vec2 uTexelSize;

out vec4 outColor;

void main() {
    vec3 c0 = texture(uTexture, vPosition + vec2(-uTexelSize.x, -uTexelSize.y)).rgb;
    vec3 c1 = texture(uTexture, vPosition + vec2(uTexelSize.x, -uTexelSize.y)).rgb;
    vec3 c2 = texture(uTexture, vPosition + vec2(-uTexelSize.x, uTexelSize.y)).rgb;
    vec3 c3 = texture(uTexture, vPosition + vec2(uTexelSize.x, uTexelSize.y)).rgb;
    vec3 c4 = texture(uTexture, vPosition).rgb;

    vec3 color = (c0 + c1 + c2 + c3 + c4 * 4.0) / 8.0;
    outColor = vec4(color, 1.0);
}
