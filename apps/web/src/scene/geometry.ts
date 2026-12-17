/**
 * Two parametric meshes cover the whole scene. Vertices do not store positions; they store which
 * corner they belong to and which way they face, and the shader applies size and bevel per
 * instance. One small buffer therefore draws plates, planks, discs, spheres and blocks.
 */

export interface Mesh {
  vertices: Float32Array;
  indices: Uint16Array;
  /** Floats per vertex attribute, in location order. */
  layout: number[];
}

const DEG = Math.PI / 180;

/** Stitches consecutive rings of `size` vertices; `closed` joins the last vertex to the first. */
function stitch(out: number[], rings: number, size: number): void {
  for (let j = 0; j + 1 < rings; j++) {
    for (let i = 0; i < size; i++) {
      const a = j * size + i;
      const b = j * size + ((i + 1) % size);
      out.push(a, b + size, b, a, a + size, b + size);
    }
  }
}

/**
 * Rounded prism with `sides` corners. Attributes: corner.xz + outward direction.xz, then
 * [outward amount, normal y, which cap].
 */
export function prism(sides: number, perCorner: number, perBevel = 4): Mesh {
  const v: number[] = [];
  const size = sides * (perCorner + 1);
  const rings: [number, number, number][] = [];
  for (let j = 0; j <= perBevel; j++) {
    const a = (j / perBevel - 1) * 90 * DEG;
    rings.push([Math.cos(a), Math.sin(a), -1]);
  }
  for (let j = 0; j <= perBevel; j++) {
    const a = (j / perBevel) * 90 * DEG;
    rings.push([Math.cos(a), Math.sin(a), 1]);
  }
  // Square outlines put their corners at (±1, ±1) so that half extents mean what they say.
  const spread = sides === 4 ? Math.SQRT2 : 1;
  const start = sides === 4 ? 45 * DEG : 90 * DEG;
  for (const ring of rings) {
    for (let c = 0; c < sides; c++) {
      const mid = start + (c / sides) * 360 * DEG;
      for (let k = 0; k <= perCorner; k++) {
        const a = mid + ((k / perCorner - 0.5) * 360 * DEG) / sides;
        v.push(spread * Math.cos(mid), spread * Math.sin(mid), Math.cos(a), Math.sin(a), ...ring);
      }
    }
  }
  const bottom = rings.length * size;
  v.push(0, 0, 0, 0, 0, -1, -1, 0, 0, 0, 0, 0, 1, 1);

  const index: number[] = [];
  stitch(index, rings.length, size);
  const top = (rings.length - 1) * size;
  for (let i = 0; i < size; i++) {
    const n = (i + 1) % size;
    index.push(bottom, i, n, bottom + 1, top + n, top + i);
  }
  return { vertices: new Float32Array(v), indices: new Uint16Array(index), layout: [4, 3] };
}

/** Unit tube: position along the curve plus a direction round it; the shader bends it. */
export function tube(segments: number, around: number): Mesh {
  const v: number[] = [];
  for (let j = 0; j <= segments; j++) {
    for (let i = 0; i < around; i++) {
      const a = (i / around) * 360 * DEG;
      v.push(j / segments, Math.cos(a), Math.sin(a));
    }
  }
  const index: number[] = [];
  stitch(index, segments + 1, around);
  return { vertices: new Float32Array(v), indices: new Uint16Array(index), layout: [3] };
}

/** Unit quad for ground and decals. */
export const quad = (): Mesh => ({
  vertices: new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]),
  indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
  layout: [2],
});
