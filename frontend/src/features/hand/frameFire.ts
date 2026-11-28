/**
 * Fire round the edges of the screen, for a limit hand: the title's fire
 * (`fire.ts`) with the screen's own edges as the heat source instead of a
 * word's letters. Hottest at the edge, cooling inwards -- furthest from the
 * bottom, where flames rise, least from the top -- in the tier's colours and
 * at its strength (--heat for how far in, --fire for how fierce).
 *
 * Kept cheap for a full screen on a phone: no heat texture (the heat is a
 * sum, worked out per pixel), drawn at under one canvas pixel per CSS pixel
 * -- fire has no edges that need more -- and every pixel out of the flames'
 * reach leaves at once, which is nearly all the middle of the screen.
 */
import { compile, noiseBytes, parseColour } from './fire';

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
uniform vec3 uReach;    // how far the heat reaches in: bottom, top, sides (CSS px)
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
// 1 at an edge, cooling to nothing over that edge's reach.
float heatAt(vec2 p) {
  float b = 1.0 - p.y / uReach.x;
  float t = 1.0 - (uSize.y - p.y) / uReach.y;
  float s = 1.0 - min(p.x, uSize.x - p.x) / uReach.z;
  return clamp(max(max(b, t), s), 0.0, 1.0);
}

void main() {
  vec2 p = vUv * uSize;   // CSS pixels, y up
  // Out of every flame's reach, bend included: nothing to draw.
  float slack = 40.0;
  if (p.y > uReach.x + slack && uSize.y - p.y > uReach.y + slack
      && min(p.x, uSize.x - p.x) > uReach.z + slack) {
    gl_FragColor = vec4(0.0);
    return;
  }
  vec2 q = p / 36.0;
  vec2 rise = vec2(sin(uTime * 0.7 + p.y * 0.017) * 0.4, -uTime * 1.4);
  vec2 warp = fbm2(q + rise) - 0.5;
  float near = heatAt(p);
  float heat = heatAt(p + warp * mix(40.0, 5.0, near));
  float n = fbm(q * 2.3 + warp * 2.0 + vec2(0.0, -uTime * 2.8));
  float t = heat * (0.12 + 1.45 * n) * mix(0.72, 1.0, uFire);

  float edge = smoothstep(0.29, 0.31, t);
  vec3 col = mix(uDeep * 0.4, uDeep, smoothstep(0.31, 0.42, t));
  col = mix(col, uMid, smoothstep(0.42, 0.6, t));
  col = mix(col, uHot, smoothstep(0.6, 0.85, t) * mix(0.35, 1.0, uFire));
  col = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, mix(0.3, 1.0, uFire));
  float haze = 0.25 * smoothstep(0.1, 0.29, t) * (1.0 - edge);
  float strength = mix(0.6, 1.0, uFire);
  gl_FragColor = vec4(col * edge + uDeep * 0.5 * haze, edge + haze * 0.5) * strength;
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
  const fire = Math.min(1, Math.max(0, parseFloat(cs.getPropertyValue('--fire')) || 1));
  const heat = parseFloat(cs.getPropertyValue('--heat')) || 1;
  gl.uniform1f(u('uFire'), fire);
  // In from the bottom furthest, as flames rise; from the top least, so the
  // hand's tiles stay clear.
  gl.uniform3f(u('uReach'), 64 * heat, 18 * heat, 22 * heat);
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
