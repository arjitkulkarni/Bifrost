/**
 * The WebGL2 backend: owns every GPU object and draws one composed frame. It knows nothing about
 * graphs or time. If creation fails for any reason the caller falls back to SVG.
 */
import { prism, quad, tube, type Mesh } from './geometry';
import type { Mat4, Vec3 } from './math';
import * as glsl from './shaders';
import type { Palette } from './theme';

/** Append-only float buffer that is refilled every frame without reallocating. */
export class InstanceList {
  data: Float32Array<ArrayBuffer> = new Float32Array(1024);
  size = 0;
  constructor(readonly stride: number) {}
  get count() {
    return this.size / this.stride;
  }
  push(...values: number[]) {
    if (this.size + values.length > this.data.length) {
      const grown = new Float32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    this.data.set(values, this.size);
    this.size += values.length;
  }
}

/** Instances per mesh, in draw order. Strides match the `layout(location)` lists in shaders.ts. */
export const createDrawList = () => ({
  box: new InstanceList(20),
  hex: new InstanceList(20),
  wedge: new InstanceList(20),
  plates: new InstanceList(20),
  decals: new InstanceList(16),
  tubes: new InstanceList(24),
});
export type DrawList = ReturnType<typeof createDrawList>;

export interface View {
  vp: Mat4;
  eye: Vec3;
  /** World size of one pixel at unit depth: keeps hairline tubes from breaking up. */
  pixel: number;
  fog: [number, number];
  light: Vec3;
  /** Floor area covered by the shadow mask: centre x, centre z, half size. */
  area: Vec3;
}

type Uniform = number | readonly number[] | Float32Array;
interface Program {
  id: WebGLProgram;
  at: Map<string, WebGLUniformLocation>;
}
interface Batch {
  vao: WebGLVertexArrayObject;
  instances: WebGLBuffer;
  indices: number;
}

const MASK = 512;

export interface Renderer {
  resize(width: number, height: number): void;
  draw(list: DrawList, view: View, palette: Palette, castShadows: boolean): void;
  dispose(): void;
}

export function createRenderer(canvas: HTMLCanvasElement): Renderer | null {
  if (typeof WebGL2RenderingContext === 'undefined') return null;
  const gl = canvas.getContext('webgl2', {
    antialias: true,
    alpha: true,
    premultipliedAlpha: true,
    powerPreference: 'low-power',
  });
  if (!gl) return null;

  const trash: (() => void)[] = [];

  const program = (vs: string, fs: string): Program => {
    const id = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(id, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(id);
    trash.push(() => gl.deleteProgram(id));
    if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) {
      const logs = gl.getAttachedShaders(id)?.map((s) => gl.getShaderInfoLog(s));
      throw new Error(
        `Scene shader failed: ${[gl.getProgramInfoLog(id), ...(logs ?? [])].join(' ')}`,
      );
    }
    const at = new Map<string, WebGLUniformLocation>();
    const total = gl.getProgramParameter(id, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < total; i++) {
      const { name } = gl.getActiveUniform(id, i)!;
      at.set(name, gl.getUniformLocation(id, name)!);
    }
    return { id, at };
  };

  const buffer = (target: number, data: BufferSource | null) => {
    const id = gl.createBuffer();
    gl.bindBuffer(target, id);
    if (data) gl.bufferData(target, data, gl.STATIC_DRAW);
    trash.push(() => gl.deleteBuffer(id));
    return id;
  };

  const batch = (mesh: Mesh, stride: number): Batch => {
    const vao = gl.createVertexArray();
    trash.push(() => gl.deleteVertexArray(vao));
    gl.bindVertexArray(vao);
    buffer(gl.ARRAY_BUFFER, mesh.vertices as BufferSource);
    let location = 0;
    const attribute = (size: number, bytes: number, offset: number, divisor: number) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, bytes, offset);
      gl.vertexAttribDivisor(location++, divisor);
    };
    const bytes = mesh.layout.reduce((a, b) => a + b, 0) * 4;
    let offset = 0;
    for (const size of mesh.layout) {
      attribute(size, bytes, offset, 0);
      offset += size * 4;
    }
    const instances = buffer(gl.ARRAY_BUFFER, null);
    for (let i = 0; i < stride; i += 4) attribute(4, stride * 4, i * 4, 1);
    buffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices as BufferSource);
    gl.bindVertexArray(null);
    return { vao, instances, indices: mesh.indices.length };
  };

  const build = () => {
    const box = prism(4, 7);
    const textures = [0, 1].map(() => {
      const texture = gl.createTexture();
      const frame = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, MASK, MASK);
      for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
        gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      trash.push(() => {
        gl.deleteTexture(texture);
        gl.deleteFramebuffer(frame);
      });
      return { texture, frame };
    });
    return {
      prism: program(glsl.PRISM_VS, glsl.PRISM_FS),
      tube: program(glsl.TUBE_VS, glsl.TUBE_FS),
      decal: program(glsl.DECAL_VS, glsl.DECAL_FS),
      floor: program(glsl.FLOOR_VS, glsl.FLOOR_FS),
      blur: program(glsl.BLUR_VS, glsl.BLUR_FS),
      batches: {
        box: batch(box, 20),
        plates: batch(box, 20),
        hex: batch(prism(6, 3), 20),
        wedge: batch(prism(3, 5), 20),
        decals: batch(quad(), 16),
        tubes: batch(tube(36, 7), 24),
        quad: batch(quad(), 0),
      },
      mask: textures as [(typeof textures)[0], (typeof textures)[0]],
    };
  };

  const free = () => {
    for (const release of trash.splice(0)) release();
  };

  let gpu: ReturnType<typeof build>;
  try {
    gpu = build();
  } catch (error) {
    free();
    if (import.meta.env.DEV) console.error(error);
    return null;
  }

  const set = ({ id, at }: Program, values: Record<string, Uniform>) => {
    gl.useProgram(id);
    for (const [name, v] of Object.entries(values)) {
      const loc = at.get(name);
      if (!loc) continue;
      if (typeof v === 'number') name === 'uPx' ? gl.uniform1f(loc, v) : gl.uniform1i(loc, v);
      else if (v.length === 16) gl.uniformMatrix4fv(loc, false, v);
      else if (v.length === 4) gl.uniform4fv(loc, v);
      else if (v.length === 3) gl.uniform3fv(loc, v);
      else gl.uniform2fv(loc, v);
    }
  };

  type Name = keyof DrawList;
  const instanced = (name: Name, count: number) => {
    if (!count) return;
    gl.bindVertexArray(gpu.batches[name].vao);
    gl.drawElementsInstanced(gl.TRIANGLES, gpu.batches[name].indices, gl.UNSIGNED_SHORT, 0, count);
  };
  const fullQuad = () => {
    gl.bindVertexArray(gpu.batches.quad.vao);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  };

  return {
    resize(width, height) {
      canvas.width = width;
      canvas.height = height;
    },

    draw(list, view, palette, castShadows) {
      const { prism: solid, tube: wire, decal, floor, blur, mask, batches } = gpu;
      const names = Object.keys(list) as Name[];
      for (const name of names) {
        if (!list[name].size) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, batches[name].instances);
        gl.bufferData(
          gl.ARRAY_BUFFER,
          list[name].data.subarray(0, list[name].size),
          gl.DYNAMIC_DRAW,
        );
      }
      const d = palette.dark;
      const shared = {
        uVP: view.vp,
        uEye: view.eye,
        uLight: view.light,
        uSky: d ? [0.62, 0.66, 0.74] : [0.74, 0.76, 0.8],
        uGround: d ? [0.14, 0.17, 0.24] : [0.16, 0.21, 0.37],
        uKey: d ? [0.85, 0.87, 0.9] : [0.56, 0.55, 0.52],
        uRim: palette.accent.map((c) => c * (d ? 0.35 : 0.1)),
        uBg: palette.bg,
        uHot: palette.hot,
        uArea: [...view.area, 0],
        uFog: view.fog,
        uPx: view.pixel,
      };
      const solids = (mode: number) => {
        set(solid, { ...shared, uMode: mode });
        instanced('box', list.box.count);
        instanced('hex', list.hex.count);
        instanced('wedge', list.wedge.count);
      };

      gl.enable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);

      // Shadow mask: only when something moved. Orbiting the camera does not change it.
      if (castShadows) {
        gl.viewport(0, 0, MASK, MASK);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mask[0].frame);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        // Max, not add: overlapping casters must not make a darker patch than a single one.
        gl.blendEquation(gl.MAX);
        solids(1);
        instanced('plates', list.plates.count);
        set(wire, { ...shared, uMode: 1 });
        instanced('tubes', list.tubes.count);
        gl.blendEquation(gl.FUNC_ADD);
        gl.disable(gl.BLEND);
        for (const pass of [0, 1] as const) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, mask[pass ? 0 : 1].frame);
          gl.bindTexture(gl.TEXTURE_2D, mask[pass].texture);
          set(blur, { uStep: pass ? [0, 1 / MASK] : [1 / MASK, 0] });
          fullQuad();
        }
        gl.enable(gl.BLEND);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      const encode = (c: Vec3, a: number) => [...c.map((v) => v ** (1 / 2.2)), a];
      gl.bindTexture(gl.TEXTURE_2D, mask[0].texture);
      set(floor, {
        ...shared,
        uLine: encode(palette.grid, d ? 0.34 : 0.3),
        uShade: encode(palette.shadow, d ? 0.75 : 0.24),
        uLift: encode(palette.lift, d ? 1 : 0),
        uView: [canvas.width, canvas.height],
      });
      fullQuad();

      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      solids(0);

      // Plates are see-through: inner faces first, then outer, without hiding what is below.
      gl.depthMask(false);
      set(solid, { ...shared, uMode: 2 });
      gl.cullFace(gl.FRONT);
      instanced('plates', list.plates.count);
      gl.cullFace(gl.BACK);
      instanced('plates', list.plates.count);

      gl.disable(gl.CULL_FACE);
      set(decal, shared);
      instanced('decals', list.decals.count);
      gl.depthMask(true);

      gl.enable(gl.CULL_FACE);
      set(wire, { ...shared, uMode: 0 });
      instanced('tubes', list.tubes.count);
      gl.bindVertexArray(null);
    },

    dispose() {
      free();
      // Browsers allow only a handful of live contexts: release this one now, not at next GC.
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
