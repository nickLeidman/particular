#version 300 es

precision highp float;

uniform vec4 uColor;

out vec4 fragColor;

void main() {
    fragColor = vec4(uColor.rgb * uColor.a, uColor.a);
}
