/**
 * Orbit camera. It frames the whole bridge for any aspect ratio, then layers three small,
 * independent offsets on top: the opening move, the visitor's drag, and pointer parallax.
 */
import {
  add,
  approach,
  clamp,
  dot,
  easeOut,
  lerp,
  orbitBasis,
  viewProjection,
  type Mat4,
  type Vec3,
} from './math';

/** Long lens (20 degree field of view): calm perspective, and the far end stays legible. */
const TAN = Math.tan((10 * Math.PI) / 180);

export interface View {
  yaw: number;
  pitch: number;
  center: Vec3;
  distance: number;
}
export interface Framing extends View {
  /** Distance that keeps everything in the picture after turning to another angle. */
  fit(yaw: number, pitch: number): number;
}

/**
 * Wide canvases see the bridge from the side; tall ones look along it, so that it fills the
 * height of a phone instead of shrinking to a strip.
 */
export function framing(
  points: readonly Vec3[],
  aspect: number,
  fill: { x: number; y: number },
): Framing {
  const tall = clamp((1.8 - aspect) / 1);
  const yaw = lerp(-0.36, -1.12, tall);
  const pitch = lerp(0.42, 0.66, tall);
  let center: Vec3 = [0, 0, 0];
  /** All points as the camera sees them from this angle, and the distance that fits them in. */
  const look = (yaw: number, pitch: number) => {
    const { r, u, b } = orbitBasis(yaw, pitch);
    const local = points.map((p) => {
      const d = add(p, center, -1);
      return [dot(d, r), dot(d, u), dot(d, b)] as const;
    });
    const distance = Math.max(
      2,
      ...local.map(
        ([x, y, z]) =>
          Math.max(Math.abs(x) / (TAN * aspect * fill.x), Math.abs(y) / (TAN * fill.y)) + z,
      ),
    );
    return { r, u, local, distance };
  };
  let distance = 1;
  // Closed form for distance, a few rounds to balance the picture left/right and top/bottom.
  for (let round = 0; round < 10; round++) {
    const { r, u, local, distance: next } = look(yaw, pitch);
    distance = next;
    const middle = (axis: 0 | 1) => {
      const seen = local.map((p) => p[axis] / (distance - p[2]));
      return ((Math.max(...seen) + Math.min(...seen)) / 2) * distance;
    };
    center = add(add(center, r, middle(0)), u, middle(1));
  }
  return { yaw, pitch, center, distance, fit: (yaw, pitch) => look(yaw, pitch).distance };
}

const YAW_LIMIT = 0.75;
const PITCH_DOWN = 0.26;
const PITCH_UP = 0.5;

export interface Pose {
  vp: Mat4;
  eye: Vec3;
  distance: number;
  /** Pixels per world unit at the orbit centre. */
  scale: number;
  pixel: number;
}

/** Finished camera for one framing. Also used by the static drawing. */
export function poseOf(
  { yaw, pitch, center, distance }: View,
  width: number,
  height: number,
): Pose {
  const basis = orbitBasis(yaw, pitch);
  const eye = add(center, basis.b, distance);
  return {
    eye,
    distance,
    scale: height / (2 * TAN * distance),
    pixel: (TAN / height) * 1.1,
    vp: viewProjection(
      eye,
      basis,
      TAN,
      width / height,
      Math.max(0.5, distance - 14),
      distance + 22,
    ),
  };
}

export class OrbitCamera {
  private home: Framing | null = null;
  private goal: Framing | null = null;
  private yaw = 0;
  private pitch = 0;
  private spin = 0;
  private lean: [number, number] = [0, 0];
  private leanGoal: [number, number] = [0, 0];
  dragging = false;

  /** `still` jumps straight to the new framing (first layout, reduced motion). */
  frame(goal: Framing, still: boolean) {
    this.goal = goal;
    if (still || !this.home) this.home = goal;
  }

  point(x: number, y: number) {
    this.leanGoal = [x, y];
  }

  drag(dx: number, dy: number, dt: number) {
    const turn = -dx * 0.0055;
    // Resistance past the limit instead of a hard stop.
    const over = Math.abs(this.yaw) > YAW_LIMIT && Math.sign(turn) === Math.sign(this.yaw);
    this.yaw += turn * (over ? 0.25 : 1);
    this.pitch = clamp(this.pitch + dy * 0.004, -PITCH_DOWN, PITCH_UP);
    this.spin = lerp(this.spin, clamp(turn / Math.max(dt, 0.008), -4, 4), 0.5);
  }

  /** Advances one step; returns whether the camera is still moving. */
  update(dt: number, still: boolean): boolean {
    if (!this.home || !this.goal) return false;
    if (still) {
      this.home = this.goal;
      this.spin = 0;
      this.lean = [0, 0];
      this.yaw = clamp(this.yaw, -YAW_LIMIT, YAW_LIMIT);
      return false;
    }
    const k = approach(5, dt);
    const { home, goal } = this;
    this.home = {
      yaw: lerp(home.yaw, goal.yaw, k),
      pitch: lerp(home.pitch, goal.pitch, k),
      distance: lerp(home.distance, goal.distance, k),
      center: add(home.center, add(goal.center, home.center, -1), k),
      fit: goal.fit,
    };
    if (!this.dragging) {
      this.yaw += this.spin * dt;
      this.spin *= Math.exp(-4.5 * dt);
      const limited = clamp(this.yaw, -YAW_LIMIT, YAW_LIMIT);
      this.yaw = lerp(this.yaw, limited, approach(9, dt));
    }
    const l = approach(4, dt);
    this.lean = [lerp(this.lean[0], this.leanGoal[0], l), lerp(this.lean[1], this.leanGoal[1], l)];
    return (
      this.dragging ||
      Math.abs(this.spin) > 0.002 ||
      Math.abs(this.yaw) > YAW_LIMIT + 0.001 ||
      Math.abs(this.lean[0] - this.leanGoal[0]) + Math.abs(this.lean[1] - this.leanGoal[1]) >
        0.002 ||
      Math.abs(home.distance - goal.distance) + Math.abs(home.yaw - goal.yaw) > 0.002
    );
  }

  /** `opening` runs 0..1 over the intro; `reach` is the weight of that move. */
  pose(width: number, height: number, opening: number, reach: number): Pose {
    const { center, distance, fit, ...home } = this.home!;
    const away = (1 - easeOut(opening)) * reach;
    const yaw = home.yaw + this.yaw;
    const pitch = home.pitch + this.pitch;
    return poseOf(
      {
        yaw: yaw + this.lean[0] * 0.09 - away * 0.42,
        pitch: clamp(pitch + this.lean[1] * 0.045 + away * 0.2, 0.08, 1.2),
        center,
        // On a phone the bridge is seen end on. Turned sideways it is far longer than the screen
        // is wide, so the camera steps back as far as the angle needs.
        distance: Math.max(distance, fit(yaw, pitch)) * (1 + away * 0.28),
      },
      width,
      height,
    );
  }
}
