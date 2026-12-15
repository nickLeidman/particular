#version 300 es

precision mediump float;

in highp vec2 vPosition;

uniform sampler2D uTexture;
uniform highp vec2 uTexelSize;

out vec4 outColor;

void main() {
    // sample texture with simple 2 pixel blur
    vec4 color = texture(uTexture, vPosition);
    vec4 color2 = texture(uTexture, vPosition + vec2(uTexelSize.x, 0.0));
    vec4 color3 = texture(uTexture, vPosition + vec2(0.0, uTexelSize.y));
    vec4 color4 = texture(uTexture, vPosition + vec2(uTexelSize.x, uTexelSize.y));
    outColor = (color + color2 + color3 + color4) * 0.25;
}