#version 300 es

precision mediump float;

in highp vec2 vPosition;

uniform sampler2D uLowTexture;
uniform highp vec2 uFilterOffset;

out vec4 outColor;

void main() {
    vec3 low =
      texture(uLowTexture, vPosition).rgb * 0.5 +
      texture(uLowTexture, vPosition + vec2(uFilterOffset.x, 0.0)).rgb * 0.125 +
      texture(uLowTexture, vPosition - vec2(uFilterOffset.x, 0.0)).rgb * 0.125 +
      texture(uLowTexture, vPosition + vec2(0.0, uFilterOffset.y)).rgb * 0.125 +
      texture(uLowTexture, vPosition - vec2(0.0, uFilterOffset.y)).rgb * 0.125;

    outColor = vec4(low, 1.0);
}
