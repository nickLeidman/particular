#version 300 es

precision mediump float;

in highp vec2 vPosition;

uniform sampler2D uTexture;
uniform highp vec2 uTexelStep;

out vec4 outColor;

void main() {
    vec3 color = texture(uTexture, vPosition).rgb * 0.227027;
    color += texture(uTexture, vPosition + uTexelStep * 1.38461538).rgb * 0.3162162;
    color += texture(uTexture, vPosition - uTexelStep * 1.38461538).rgb * 0.3162162;
    color += texture(uTexture, vPosition + uTexelStep * 3.23076923).rgb * 0.070270;
    color += texture(uTexture, vPosition - uTexelStep * 3.23076923).rgb * 0.070270;

    outColor = vec4(color, 1.0);
}
