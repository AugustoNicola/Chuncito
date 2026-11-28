/**
 * Fire round the edges of the screen, for a limit hand: the title's fire
 * (`fire.ts`) with the screen's own edges as the heat source instead of a
 * word's letters, every edge burning in towards the middle as the bottom
 * one does -- the same fire, turned -- in the tier's colours.
 *
 * Kept cheap for a full screen on a phone: no heat texture (the heat is a
 * sum, worked out per pixel), drawn at under one canvas pixel per CSS pixel
 * -- fire has no edges that need more -- and every pixel out of the flames'
 * reach leaves at once, which is nearly all the middle of the screen.
 */
import { compile, noiseBytes, parseColour } from './fire';

/** How fierce: a haneman's title (theme.css's --fire for it). */
const FIRE = 0.35;
/** How far in the heat reaches, CSS px: about two thirds of a haneman title's. */
const REACH = 38;

const VERTEX = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D uNoise;
uniform vec2 uSize;     // the screen, CSS pixels
uniform float uTime;
uniform float uFire;
uniform float uReach;   // how far in from an edge the heat reaches (CSS px)
uniform vec3 uDeep;
uniform vec3 uMid;
uniform vec3 uHot;
varying vec2 vUv;

vec2 noise2(vec2 p) {
  vec2 i = mod(floor(p), 256.0);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return texture2D(uNoise, (i + f + 0.5) / 256.0).rg;
}
vec2 fbm2(vec2 p) {
  vec2 v = 0.5 * noise2(p);
  v += 0.25 * noise2(p * 2.03 + vec2(1.7, 9.2));
  v += 0.125 * noise2(p * 4.1 + vec2(5.3, 2.8));
  return v / 0.875;
}
float fbm(vec2 p) {
  float v = 0.5 * noise2(p).r;
  v += 0.25 * noise2(p * 2.03 + vec2(1.7, 9.2)).r;
  v += 0.125 * noise2(p * 4.1 + vec2(5.3, 2.8)).r;
  v += 0.0625 * noise2(p * 8.3 + vec2(3.1, 7.7)).r;
  return v / 0.9375;
}
// One edge's fire, in that edge's own frame: u along it, v inwards from it
// -- the bottom edge's fire, turned to face the middle from any side. Each
// edge is offset in the noise so no two burn alike. Premultiplied colour.
vec4 edgeFire(float u, float v, float seed) {
  vec2 p = vec2(u + seed, v);
  vec2 q = p / 30.0;
  vec2 rise = vec2(sin(uTime * 0.7 + v * 0.02) * 0.4, -uTime * 1.4);
  vec2 warp = fbm2(q + rise) - 0.5;
  float near = clamp(1.0 - v / uReach, 0.0, 1.0);
  // The heat, bent: hardly at the edge, more the further in.
  float heat = clamp(1.0 - (v + warp.y * mix(28.0, 4.0, near)) / uReach, 0.0, 1.0);
  float n = fbm(q * 2.3 + warp * 2.0 + vec2(0.0, -uTime * 2.8));
  float t = heat * (0.12 + 1.45 * n) * mix(0.72, 1.0, uFire);

  float edge = smoothstep(0.29, 0.31, t);
  vec3 col = mix(uDeep * 0.4, uDeep, smoothstep(0.31, 0.42, t));
  col = mix(col, uMid, smoothstep(0.42, 0.6, t));
  col = mix(col, uHot, smoothstep(0.6, 0.85, t) * mix(0.35, 1.0, uFire));
  col = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, mix(0.3, 1.0, uFire));
  float haze = 0.25 * smoothstep(0.1, 0.29, t) * (1.0 - edge);
  float strength = mix(0.6, 1.0, uFire);
  return vec4(col * edge + uDeep * 0.5 * haze, edge + haze * 0.5) * strength;
}
// One flame over another, premultiplied.
vec4 over(vec4 top, vec4 under) { return top + under * (1.0 - top.a); }

void main() {
  vec2 p = vUv * uSize;   // CSS pixels, y up
  float reach = uReach + 30.0;   // and the bend's slack
  vec4 col = vec4(0.0);
  // Only the edges in reach: one along a side, two in a corner, none in the
  // middle of the screen, which is most of it.
  if (p.y < reach) col = over(col, edgeFire(p.x, p.y, 0.0));
  if (uSize.y - p.y < reach) col = over(col, edgeFire(uSize.x - p.x, uSize.y - p.y, 311.0));
  if (p.x < reach) col = over(col, edgeFire(uSize.y - p.y, p.x, 547.0));
  if (uSize.x - p.x < reach) col = over(col, edgeFire(p.y, uSize.x - p.x, 829.0));
  gl_FragColor = col;
}`;

/** Starts the frame on `canvas` (fixed over the screen), coloured from `palette`. Returns the stop. */
export function startFrameFire(canvas: HTMLCanvasElement, palette: HTMLElement): () => void {
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
  if (!gl) return () => {};
  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  const program = gl.createProgram();
  if (!vs || !fs || !program) return () => {};
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return () => {};
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noiseBytes());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);

  const u = (name: string) => gl.getUniformLocation(program, name);
  const uSize = u('uSize'), uTime = u('uTime');
  const cs = getComputedStyle(palette);
  gl.uniform1i(u('uNoise'), 0);
  gl.uniform3fv(u('uDeep'), parseColour(cs.getPropertyValue('--limit-b')));
  gl.uniform3fv(u('uMid'), parseColour(cs.getPropertyValue('--limit')));
  gl.uniform3fv(u('uHot'), parseColour(cs.getPropertyValue('--limit-a')));
  // Every limit's frame burns alike, as fierce as a haneman's title (its
  // colours are the tier's), and a little shallower: the frame's room is set
  // aside in the score's padding (--score-pad in theme.css).
  const fire = FIRE;
  gl.uniform1f(u('uFire'), fire);
  gl.uniform1f(u('uReach'), REACH);
  const speed = 0.55 + 0.6 * fire;

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame = 0;
  let stopped = false;
  const started = performance.now();
  const draw = (now: number) => {
    gl.uniform1f(uTime, still ? 2.5 : (((now - started) / 1000) * speed) % 600);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const loop = (now: number) => {
    if (stopped) return;
    draw(now);
    frame = requestAnimationFrame(loop);
  };
  const layout = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    // Under a canvas pixel per CSS pixel: soft flames lose nothing by it.
    const density = Math.min(window.devicePixelRatio || 1, 1) * 0.75;
    canvas.width = Math.round(w * density);
    canvas.height = Math.round(h * density);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uSize, w, h);
    if (still) draw(performance.now());
  };
  const resize = new ResizeObserver(layout);
  resize.observe(canvas);
  layout();
  if (!still) frame = requestAnimationFrame(loop);
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    resize.disconnect();
  };
}
