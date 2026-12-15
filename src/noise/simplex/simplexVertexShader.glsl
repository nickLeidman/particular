#version 300 es

precision highp float;

out vec2 vPosition;

void main() {
    vec2 pos = vec2(
        (gl_VertexID == 1) ? 3.0 : -1.0,
        (gl_VertexID == 2) ? 3.0 : -1.0
    );
    gl_Position = vec4(pos, 0.0, 1.0);
    // 0..1 UV for fragment
    vPosition = pos * 0.5 + 0.5;
}
