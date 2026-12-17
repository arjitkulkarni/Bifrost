/**
 * The small amount of linear algebra the scene needs. Vectors are plain tuples: a few hundred
 * per frame, so readability wins over typed-array tricks. Matrices are column-major for WebGL.
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export type Mat4 = Float32Array;

export const clamp = (x: number, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];
export const easeOut = (x: number) => 1 - (1 - clamp(x)) ** 4;
export const easeInOut = (x: number) => {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
};
/** Overshoots by about 10% before settling: reads as a solid being set down. */
export const easeOutBack = (x: number) => {
  const t = clamp(x) - 1;
  return 1 + 2.4 * t ** 3 + 1.4 * t ** 2;
};
/** Frame-rate independent approach factor. */
export const approach = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);

export const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [
  a[0] + b[0] * s,
  a[1] + b[1] * s,
  a[2] + b[2] * s,
];
export const sub = (a: Vec3, b: Vec3): Vec3 => add(a, b, -1);
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const length = (a: Vec3) => Math.sqrt(dot(a, a));
export const normalize = (a: Vec3): Vec3 => {
  const l = length(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Rotation about +y. The local x axis maps to (cos a, 0, -sin a). */
export const yawQuat = (a: number): Quat => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
/** Rotation about z: tilts the local x axis upwards for positive angles. */
export const pitchQuat = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
/** Rotation about x: stands a flat disc up so that it faces +z. */
export const tipQuat = (a: number): Quat => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];

/** a then b in a's local frame. */
export const quatMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const rotate = (q: Quat, v: Vec3): Vec3 => {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + y * tz - z * ty,
    v[1] + w * ty + z * tx - x * tz,
    v[2] + w * tz + x * ty - y * tx,
  ];
};
/** Local offset on a plate (x along the bridge, z towards the viewer) to world space. */
export const onYaw = (o: Vec3, yaw: number, x: number, y: number, z: number): Vec3 => [
  o[0] + x * Math.cos(yaw) + z * Math.sin(yaw),
  o[1] + y,
  o[2] - x * Math.sin(yaw) + z * Math.cos(yaw),
];

/** Camera axes for an orbit at `yaw` / `pitch`: right, up, and back (target to eye). */
export function orbitBasis(yaw: number, pitch: number): { r: Vec3; u: Vec3; b: Vec3 } {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  return { r: [cy, 0, -sy], u: [-sy * sp, cp, -cy * sp], b: [sy * cp, sp, cy * cp] };
}

/** View-projection matrix for an orbit camera; `tanY` is tan(fov / 2). */
export function viewProjection(
  eye: Vec3,
  { r, u, b }: { r: Vec3; u: Vec3; b: Vec3 },
  tanY: number,
  aspect: number,
  near: number,
  far: number,
): Mat4 {
  const fx = 1 / (tanY * aspect);
  const fy = 1 / tanY;
  const a = (far + near) / (near - far);
  const c = (2 * far * near) / (near - far);
  const m = new Float32Array(16);
  for (let i = 0; i < 3; i++) {
    m[i * 4] = fx * r[i]!;
    m[i * 4 + 1] = fy * u[i]!;
    m[i * 4 + 2] = a * b[i]!;
    m[i * 4 + 3] = -b[i]!;
  }
  m[12] = -fx * dot(r, eye);
  m[13] = -fy * dot(u, eye);
  m[14] = -a * dot(b, eye) + c;
  m[15] = dot(b, eye);
  return m;
}

/** World point to CSS pixels. The third value is the view depth (negative = behind the camera). */
export function project(m: Mat4, p: Vec3, width: number, height: number): Vec3 {
  const row = (i: number) => m[i]! * p[0] + m[i + 4]! * p[1] + m[i + 8]! * p[2] + m[i + 12]!;
  const w = row(3);
  return [((row(0) / w) * 0.5 + 0.5) * width, (0.5 - (row(1) / w) * 0.5) * height, w];
}

/**
 * CSS `matrix3d` that lays a DOM element flat in the scene: its top-left corner sits at `origin`,
 * its x axis follows `ax`, its downward y axis follows `ay` (world units per CSS pixel).
 * Lets plate captions stay real, crisp, themeable text while sharing the WebGL perspective.
 */
export function cssPlane(
  m: Mat4,
  origin: Vec3,
  ax: Vec3,
  ay: Vec3,
  width: number,
  height: number,
): string {
  const column = (v: Vec3, w: 0 | 1) => {
    const row = (i: number) => m[i]! * v[0] + m[i + 4]! * v[1] + m[i + 8]! * v[2] + m[i + 12]! * w;
    const q = row(3);
    return [(row(0) + q) * 0.5 * width, (q - row(1)) * 0.5 * height, 0, q];
  };
  const c = [column(ax, 0), column(ay, 0), [0, 0, 1, 0], column(origin, 1)].flat();
  return `matrix3d(${c.map((v) => +v.toFixed(7)).join(',')})`;
}

/** Height and sideways offset of a parabolic span at `t`; the vertex shader uses the same curve. */
export function spanPoint(a: Vec3, b: Vec3, lift: number, t: number, bend = 0): Vec3 {
  const k = 4 * t * (1 - t);
  const dx = b[0] - a[0];
  const dz = b[2] - a[2];
  const l = Math.hypot(dx, dz) || 1;
  return [
    lerp(a[0], b[0], t) - (dz / l) * bend * k,
    lerp(a[1], b[1], t) + lift * k,
    lerp(a[2], b[2], t) + (dx / l) * bend * k,
  ];
}
