/*
 * Shared art for the 3D stage replay: small canvas helpers and textures (nearest-filtered, seeded, so the set looks
 * the same on every load), the post-processing chain and the screen-space sprite material. The yard set itself is in
 * stage-yard.ts / yard-art.ts.
 */
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { Pass, FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { DIGITS } from "@/lib/pixel";

/* ---------- small helpers ---------- */

export function mulberry(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type R = () => number;
export type Ctx = CanvasRenderingContext2D;

export function canvas(w: number, h: number): [HTMLCanvasElement, Ctx] {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true })!;
  x.imageSmoothingEnabled = false;
  return [c, x];
}

/** Pixel texture: nearest when magnified (crisp texels), mipmapped when minified (no shimmer at distance). */
export function tex(c: HTMLCanvasElement, rx = 1, ry = 1, mips = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
  t.generateMipmaps = mips;
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = 4;
  return t;
}

const cl = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
/** CSS colour from a hex number scaled by k. */
export function col(c: number, k = 1): string {
  return `rgb(${cl(((c >> 16) & 255) * k)},${cl(((c >> 8) & 255) * k)},${cl((c & 255) * k)})`;
}
export function rect(x: Ctx, c: number | string, px: number, py: number, w: number, h: number, k = 1) {
  x.fillStyle = typeof c === "string" ? c : col(c, k);
  x.fillRect(px, py, w, h);
}
/** Per-pixel brightness noise (keeps alpha). */
export function grain(x: Ctx, amp: number, r: R, x0 = 0, y0 = 0, w = x.canvas.width, h = x.canvas.height) {
  const d = x.getImageData(x0, y0, w, h);
  for (let i = 0; i < d.data.length; i += 4) {
    if (d.data[i + 3] === 0) continue;
    const n = (r() - 0.5) * 2 * amp;
    d.data[i] = cl(d.data[i] + n); d.data[i + 1] = cl(d.data[i + 1] + n); d.data[i + 2] = cl(d.data[i + 2] + n);
  }
  x.putImageData(d, x0, y0);
}

/* ---------- 3x5 pixel font ---------- */

const F3: Record<string, string> = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", D: "110101101101110", E: "111100110100111",
  F: "111100110100100", G: "011100101101011", H: "101101111101101", I: "111010010010111", J: "001001001101010",
  K: "101101110101101", L: "100100100100111", M: "101111111101101", N: "110101101101101", O: "010101101101010",
  P: "110101110100100", Q: "010101101110011", R: "110101110101101", S: "011100010001110", T: "111010010010010",
  U: "101101101101111", V: "101101101101010", W: "101101111111101", X: "101101010101101", Y: "101101010010010",
  Z: "111001010100111", "-": "000000111000000", "!": "010010010000010", ".": "000000000000010", "/": "001001010100100",
  ":": "000010000010000", "#": "101111101111101", " ": "000000000000000", "'": "010010000000000",
};
for (const [k, rows] of Object.entries(DIGITS)) F3[k] = rows.join("");

export const textW = (s: string, sc = 1) => (s.length * 4 - 1) * sc;
/** Draw text in the 3x5 font; `dot` < sc leaves gaps between dots (LED look). */
export function drawText(x: Ctx, s: string, x0: number, y0: number, sc: number, color: string, shadow?: string, dot = sc) {
  const draw = (ox: number, oy: number, c: string) => {
    x.fillStyle = c;
    [...s.toUpperCase()].forEach((ch, i) => {
      const g = F3[ch];
      if (!g) return;
      for (let k = 0; k < 15; k++) if (g[k] === "1") x.fillRect(x0 + ox + (i * 4 + (k % 3)) * sc, y0 + oy + Math.floor(k / 3) * sc, dot, dot);
    });
  };
  if (shadow) draw(1, 1, shadow);
  draw(0, 0, color);
}

/* ---------- palette ---------- */

export const P = {
  plum: 0x4a2a55, plumD: 0x2c1934, plumL: 0x6b3f78, walnut: 0x6b4029, walnutD: 0x3e2418, honey: 0xb27a45,
  gold: 0xd4a245, goldD: 0x8f6526, teal: 0x2f7b72, tealD: 0x1d4d4a, coral: 0xd65a4a, cream: 0xf1e3c6, creamD: 0xcdb898,
  iron: 0x34313d, ironL: 0x5c5868, mahogany: 0x6e3528, brick: 0x9a4936, void: 0x120c18,
};

/* ---------- textures ---------- */

export function metalTexture(base = P.iron) {
  const [c, x] = canvas(8, 8);
  rect(x, base, 0, 0, 8, 8);
  rect(x, base, 0, 0, 8, 1, 1.45); rect(x, base, 0, 7, 8, 1, 0.7);
  rect(x, base, 1, 3, 1, 1, 1.7); rect(x, base, 6, 3, 1, 1, 1.7);
  grain(x, 4, mulberry(base));
  return c;
}

export function stoneTexture(seed: number) {
  const [c, x] = canvas(16, 16);
  const r = mulberry(seed);
  rect(x, 0x8f7d72, 0, 0, 16, 16);
  for (let row = 0; row < 2; row++) for (let b = -1; b < 2; b++) {
    const ox = b * 8 + (row ? 4 : 0) + 1;
    const k = 0.92 + r() * 0.16;
    rect(x, P.creamD, ox, row * 8 + 1, 7, 7, k);
    rect(x, P.creamD, ox, row * 8 + 1, 7, 1, k * 1.1);
  }
  grain(x, 6, r);
  return c;
}

/** Pixel-stepped contact shadow in the given colour (warm grey-brown on the yard's sand). */
export function blobTexture(rgb: readonly [number, number, number] = [30, 14, 34]) {
  const [c, x] = canvas(16, 16);
  const d = x.createImageData(16, 16);
  for (let j = 0; j < 16; j++) for (let i = 0; i < 16; i++) {
    const r = Math.hypot(i - 7.5, j - 7.5) / 8;
    const a = r < 0.55 ? 0.6 : r < 0.8 ? 0.42 : r < 1 ? 0.2 : 0;
    const o = (j * 16 + i) * 4;
    d.data[o] = rgb[0]; d.data[o + 1] = rgb[1]; d.data[o + 2] = rgb[2]; d.data[o + 3] = a * 255;
  }
  x.putImageData(d, 0, 0);
  return tex(c, 1, 1, false);
}

/* ---------- post-processing ---------- */

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    res: { value: new THREE.Vector2(1, 1) },
    sat: { value: 1.08 },
    alarm: { value: 0 },
    vig: { value: 0.5 },
    time: { value: 0 },
    flash: { value: 0 },
    /** split tone: added to the shadows and to the highlights (per set and mood) */
    toneLo: { value: new THREE.Vector3(0.035, 0.0, 0.05) },
    toneHi: { value: new THREE.Vector3(0.03, 0.012, -0.025) },
  },
  vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform vec2 res; uniform float sat, alarm, vig, time, flash; uniform vec3 toneLo, toneHi;
    varying vec2 vUv;
    float bayer2(vec2 a){ a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }
    float bayer4(vec2 a){ return bayer2(0.5 * a) * 0.25 + bayer2(a); }
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, sat);
      // split tone (hall: plum shadows, warm highlights)
      c += toneLo * (1.0 - l) * (1.0 - l) + toneHi * l * l;
      vec2 d = vUv - 0.5; d.x *= res.x / res.y;
      float r = length(d);
      c *= 1.0 - vig * smoothstep(0.35, 1.05, r);
      float pulse = 0.65 + 0.35 * sin(time * 0.006);
      c += alarm * vec3(0.32, 0.0, 0.03) * smoothstep(0.45, 1.0, r) * pulse;
      c = mix(c, vec3(1.0, 0.97, 0.9), flash);
      // gentle 5-bit posterize with ordered dither keeps it cohesive with the sprites
      float b = bayer4(gl_FragCoord.xy) - 0.5;
      c = floor(c * 40.0 + 0.5 + b * 0.9) / 40.0;
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};

/** Renders the scene into its own target (kept for its depth texture) and copies the colour into the chain. */
class ScenePass extends Pass {
  rt: THREE.WebGLRenderTarget;
  private quad: FullScreenQuad;
  private copy: THREE.ShaderMaterial;
  constructor(private scene: THREE.Scene, private camera: THREE.Camera) {
    super();
    this.needsSwap = false;
    this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.rt.depthTexture = new THREE.DepthTexture(1, 1);
    this.rt.depthTexture.type = THREE.UnsignedIntType;
    this.copy = new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: this.rt.texture } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ gl_FragColor = texture2D(tDiffuse, vUv); }`,
      depthTest: false, depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.copy);
  }
  setSize(w: number, h: number) { this.rt.setSize(w, h); }
  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(read);
    this.quad.render(renderer);
  }
  dispose() { this.rt.depthTexture?.dispose(); this.rt.dispose(); this.copy.dispose(); this.quad.dispose(); }
}

export interface Post {
  composer: EffectComposer;
  grade: ShaderPass;
  bloom: UnrealBloomPass;
  /** the env colour after the whole chain (tone mapped, sRGB, graded), at the internal resolution */
  output(): THREE.Texture;
  /** the env depth (nearest), at the internal resolution */
  depth: THREE.DepthTexture;
  setSize(w: number, h: number): void;
  dispose(): void;
}

/**
 * Render -> bloom -> tone map + sRGB -> grade/vignette/dither, all at the low internal resolution, into an offscreen
 * target. The caller upscales it (nearest) to the canvas and draws the sprites on top at the full resolution.
 */
export function makePost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): Post {
  const composer = new EffectComposer(renderer);
  composer.renderToScreen = false;
  for (const rt of [composer.renderTarget1, composer.renderTarget2]) { rt.texture.minFilter = THREE.NearestFilter; rt.texture.magFilter = THREE.NearestFilter; }
  const sp = new ScenePass(scene, camera);
  composer.addPass(sp);
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 144), 0.6, 0.5, 1.0);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);
  return {
    composer, grade, bloom,
    output: () => composer.readBuffer.texture,
    depth: sp.rt.depthTexture as THREE.DepthTexture,
    setSize(w, h) {
      composer.setSize(w, h);
      sp.setSize(w, h);
      bloom.setSize(w, h);
      (grade.uniforms.res.value as THREE.Vector2).set(w, h);
    },
    dispose() { sp.dispose(); composer.dispose(); },
  };
}

/* ---------- full-resolution sprite pass ---------- */

/** Draws the low-res env target over the whole canvas, nearest-upscaled; its pixels are already graded sRGB. */
export function envQuadMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: null } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `uniform sampler2D map; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(map, vUv).rgb, 1.0); }`,
    depthTest: false, depthWrite: false, toneMapped: false,
  });
}

/** Uniforms every screen sprite shares (by reference): the grade, the env depth and the camera range. */
export interface SpriteShared {
  tDepth: { value: THREE.Texture | null };
  res: { value: THREE.Vector2 };
  /** internal upscale factor (env pixel size in screen px) */
  f: { value: number };
  near: { value: number };
  far: { value: number };
  fogColor: { value: THREE.Color };
  sat: { value: number }; alarm: { value: number }; vig: { value: number }; time: { value: number }; flash: { value: number };
  toneLo: { value: THREE.Vector3 }; toneHi: { value: THREE.Vector3 };
}

export function spriteShared(grade: ShaderPass, depth: THREE.Texture): SpriteShared {
  const u = grade.uniforms;
  return {
    tDepth: { value: depth }, res: { value: new THREE.Vector2(1, 1) }, f: { value: 1 }, near: { value: 0.1 }, far: { value: 200 },
    fogColor: { value: new THREE.Color() },
    sat: u.sat as { value: number }, alarm: u.alarm as { value: number }, vig: u.vig as { value: number }, time: u.time as { value: number }, flash: u.flash as { value: number },
    toneLo: u.toneLo as { value: THREE.Vector3 }, toneHi: u.toneHi as { value: THREE.Vector3 },
  };
}

const SCREEN_SPRITE_VS = /* glsl */ `
  varying vec2 vUv;
  void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const SCREEN_SPRITE_FS = /* glsl */ `
  #include <packing>
  uniform sampler2D map; uniform vec2 size; uniform float scale;
  uniform vec3 tint; uniform vec3 rimColor; uniform float rimAmt; uniform float opacity; uniform vec3 hurt;
  uniform float fogAmt; uniform vec3 fogColor;
  uniform sampler2D tDepth; uniform vec2 res; uniform float f, near, far, zBot, zTop, zEps;
  uniform float sat, alarm, vig, time, flash; uniform vec3 toneLo, toneHi;
  varying vec2 vUv;
  float aAt(vec2 p){ if (p.x < 0.0 || p.y < 0.0 || p.x >= size.x || p.y >= size.y) return 0.0; return step(0.4, texture2DLodEXT(map, (p + 0.5) / size, 0.0).a); }
  void main(){
    // sampling at the sprite's true scale (scale = screen px per texel, any real value)
    vec2 tp = vUv * size;
    vec2 p = floor(tp); // the sprite texel under this screen pixel (rim and texel grid)
    vec4 c;
    if (scale >= 1.0) {
      // sharp bilinear: nearest inside each texel, a ~1 screen px linear blend across texel borders (LINEAR filter)
      vec2 cd = fract(tp) - 0.5;
      float region = 0.5 - 0.5 / scale;
      vec2 g = (cd - clamp(cd, -region, region)) * scale + 0.5;
      c = texture2DLodEXT(map, (p + g) / size, 0.0);
    } else {
      // minified: trilinear over the mip chain, no shimmer
      c = texture2DLodEXT(map, vUv, log2(1.0 / scale));
    }
    if (c.a < 0.02) discard;
    c.rgb /= c.a; // the texture is premultiplied, so edge blends don't pick up the transparent black
    // occlusion by the set: the env depth under this pixel (nearest) against the sprite's own (a vertical card)
    vec2 suv = gl_FragCoord.xy / res;
    float envD = -perspectiveDepthToViewZ(texture2D(tDepth, suv).x, near, far);
    float myD = mix(zBot, zTop, vUv.y);
    if (envD < myD - zEps) discard;
    // rim: the texel just inside the sprite's own outline, lit from above and the sides (texel space, y up). Only on
    // features at least 3 texels thick across the rim (the opposite neighbour is solid too), so 1-2 texel details such
    // as spread fingers don't light up every other texel (a checkerboard at red light).
    float u1 = aAt(p + vec2(0.0, 1.0)), u2 = aAt(p + vec2(0.0, 2.0)), d1 = aAt(p - vec2(0.0, 1.0));
    float r1 = aAt(p + vec2(1.0, 0.0)), r2 = aAt(p + vec2(2.0, 0.0));
    float l1 = aAt(p - vec2(1.0, 0.0)), l2 = aAt(p - vec2(2.0, 0.0));
    float rim = max(u1 * (1.0 - u2) * d1, 0.45 * max(r1 * (1.0 - r2) * l1, l1 * (1.0 - l2) * r1));
    vec3 col = c.rgb * tint + hurt + rimColor * rim * rimAmt;
    col = mix(col, fogColor, fogAmt);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    // the env grade (stage-art GradeShader), on the env's pixel grid
    vec3 g = gl_FragColor.rgb;
    float l = dot(g, vec3(0.299, 0.587, 0.114));
    g = mix(vec3(l), g, sat);
    g += toneLo * (1.0 - l) * (1.0 - l) + toneHi * l * l;
    vec2 cell = floor(gl_FragCoord.xy / f);
    vec2 d = (cell + 0.5) / (res / f) - 0.5; d.x *= res.x / res.y;
    float r = length(d);
    g *= 1.0 - vig * smoothstep(0.35, 1.05, r);
    float pulse = 0.65 + 0.35 * sin(time * 0.006);
    g += alarm * vec3(0.32, 0.0, 0.03) * smoothstep(0.45, 1.0, r) * pulse;
    g = mix(g, vec3(1.0, 0.97, 0.9), flash);
    // no posterise/dither on sprites: their edges and sharp-bilinear blend zones stay clean
    gl_FragColor = vec4(clamp(g, 0.0, 1.0), opacity * c.a);
  }`;

/**
 * Material for a sprite drawn in screen space at its true perspective scale. `map` is the sprite's canvas (cw x ch
 * texels, premultiplied, linear + mipmapped); the quad is cw*scale x ch*scale screen px, `scale` any real value. zBot/zTop are the view depths of the card's bottom and top edges.
 */
export function screenSpriteMaterial(map: THREE.Texture, cw: number, ch: number, shared: SpriteShared) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
      map: { value: map }, size: { value: new THREE.Vector2(cw, ch) }, scale: { value: 1 },
      tint: { value: new THREE.Color(1, 1, 1) }, rimColor: { value: new THREE.Color(1, 0.9, 0.7) }, rimAmt: { value: 0.3 },
      opacity: { value: 1 }, hurt: { value: new THREE.Color(0, 0, 0) }, fogAmt: { value: 0 },
      zBot: { value: 1 }, zTop: { value: 1 }, zEps: { value: 0.3 },
    },
    vertexShader: SCREEN_SPRITE_VS,
    fragmentShader: SCREEN_SPRITE_FS,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}
