mat3 rotate3(float angle, vec3 axis) {
    float c = cos(angle);
    float s = sin(angle);
    float oc = 1.0 - c;
    float xy = axis.x * axis.y * oc;
    float yz = axis.y * axis.z * oc;
    float xz = axis.x * axis.z * oc;
    float xs = axis.x * s;
    float ys = axis.y * s;
    float zs = axis.z * s;
    return mat3(
        c + oc * axis.x * axis.x, xy + zs,                  xz - ys,
        xy - zs,                  c + oc * axis.y * axis.y, yz + xs,
        xz + ys,                  yz - xs,                  c + oc * axis.z * axis.z
    );
}