/**
 * Visualizer scenes — GLSL ES 3.00 fragment programs (plus an optional point-sprite pass) that
 * share one uniform prelude. Every scene reads the same song-aware inputs: per-role hit envelopes
 * (uKick, uSnare, …), six bands, a log spectrum + peak texture, stereo waveforms, the step grid of
 * the loop, per-channel orbs in their channel colours, the key palette, the pointer and ripples.
 * Scenes draw into a float feedback buffer (uPrev = last frame) so trails are per-scene choices.
 */

export interface SceneDef {
  id: string;
  name: string;
  blurb: string;
  /** GLSL ES 3.00 fragment program (PRELUDE + main) */
  frag: string;
  /** optional additive point pass: vertex shader + point count */
  points?: { vert: string; count: number };
  /** energy band this scene suits, used by Auto */
  mood: "calm" | "groove" | "hype";
}

export const PRELUDE = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform vec2 uRes;
uniform float uTime, uBeats, uBeatPhase, uBarPhase, uPlaying, uDt;
uniform float uKick, uSnare, uHat, uCymbal, uBass, uChord, uLead, uRms, uEnergy, uPeak;
uniform vec4 uBandsA; // sub, bass, lowMid, mid
uniform vec2 uBandsB; // highMid, air
uniform vec3 uColA, uColB, uColC;
uniform vec2 uPointer;
uniform float uPointerDown;
uniform vec2 uPointerVel;
uniform vec4 uRipples[4]; // xy, age (s, <0 = unused), strength
uniform vec4 uKickRings[6]; // x = age (s, <0 = unused), y = strength
uniform vec4 uOrbs[8]; // xy, radius, level
uniform vec3 uOrbCol[8];
uniform int uOrbCount;
uniform float uIntensity, uSpeed, uTrails, uTravel, uHueShift;
uniform sampler2D uSpec;  // 128×2: row 0 spectrum, row 1 peaks
uniform sampler2D uWave;  // 1024×2: row 0 left, row 1 right (0.5 = zero)
uniform sampler2D uGrid;  // 64×16 step grid (velocity)
uniform sampler2D uPrev;  // last frame (feedback)
uniform float uGridSteps, uGridRows, uStepPos;
uniform vec3 uRowCol[16];

#define PI 3.14159265359
#define TAU 6.28318530718
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3. - 2. * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0., a = .5; mat2 r = mat2(.8, .6, -.6, .8); for (int i = 0; i < 5; i++) { v += a * noise(p); p = r * p * 2.02 + .13; a *= .5; } return v; }
float fbm3(vec2 p) { float v = 0., a = .5; mat2 r = mat2(.8, .6, -.6, .8); for (int i = 0; i < 3; i++) { v += a * noise(p); p = r * p * 2.02 + .13; a *= .5; } return v; }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float spec(float x) { return texture(uSpec, vec2(clamp(x, 0., 1.), .1667)).r; }
float peakAt(float x) { return texture(uSpec, vec2(clamp(x, 0., 1.), .5)).r; }
float softSpec(float x) { return texture(uSpec, vec2(clamp(x, 0., 1.), .8333)).r; } // blurred over ~10 bins, for shaping surfaces
float wave(float x, float ch) { return texture(uWave, vec2(x, ch < .5 ? .25 : .75)).r * 2. - 1.; }
vec3 pal(float t) {
  t = fract(t + uHueShift);
  return t < .3333 ? mix(uColA, uColB, t * 3.) : t < .6667 ? mix(uColB, uColC, (t - .3333) * 3.) : mix(uColC, uColA, (t - .6667) * 3.);
}
// centred coordinates where the SHORTER side of the screen spans -.5 to .5, so nothing is cropped on a phone held upright
vec2 cuv() { return (vUv - .5) * uRes / min(uRes.x, uRes.y); }
float tri(float x) { return abs(fract(x) * 2. - 1.); } // 0..1..0: reads the spectrum around a circle without a seam
float stars(vec2 p) {
  vec2 g = floor(p), o = vec2(hash12(g + 7.), hash12(g + 13.)) - .5;
  float s = hash12(g);
  return step(.982, s) * smoothstep(.2, 0., length(fract(p) - .5 - o * .6)) * (.35 + .65 * fract(s * 913.));
}
float ripples(vec2 p) {
  float r = 0.;
  for (int i = 0; i < 4; i++) {
    vec4 R = uRipples[i];
    if (R.z < 0.) continue;
    float d = length(p - R.xy);
    r += R.w * exp(-R.z * 2.4) * smoothstep(.05, 0., abs(d - R.z * .85));
  }
  return r;
}
float glowLine(float d, float w) { return w / (abs(d) + w * .6); }
`;

export const VERT_FULLSCREEN = /* glsl */ `#version 300 es
const vec2 P[3] = vec2[3](vec2(-1., -1.), vec2(3., -1.), vec2(-1., 3.));
out vec2 vUv;
void main() { vec2 p = P[gl_VertexID]; vUv = p * .5 + .5; gl_Position = vec4(p, 0., 1.); }
`;

/** Classic Flow — an homage to the iTunes visualizer: luminous ribbons in a zooming, spinning feedback tunnel. */
const FLOW = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv();
  vec2 q = vUv - .5;
  float zoom = 1. - (.003 + .014 * uKick * uIntensity + .004 * uBass) * uSpeed;
  q = rot(.002 * uSpeed + .01 * (uBandsA.y - .3) * sin(uTime * .21)) * q * zoom;
  q += .0012 * vec2(sin(uTime * .63), cos(uTime * .47)) + uPointerVel * .02;
  vec3 prev = texture(uPrev, q + .5).rgb;
  prev *= .78 + .14 * uTrails;
  prev = mix(prev, prev.gbr, .015); // slow hue drift in the trails
  vec3 col = vec3(0.);
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float amp = .06 + .2 * spec(.04 + fi * .11) * uIntensity;
    float x = p.x;
    float y = amp * sin(x * (2.1 + fi * .63) + uTime * (.55 + fi * .13) * uSpeed + fi * 1.9) * cos(x * 1.27 - uTime * .37 + fi);
    y += .04 * wave(fract(x * .35 + .5 + fi * .13), mod(fi, 2.)) * (1. + 2.5 * uRms);
    y += (fi - 2.5) * .04 * sin(uTime * .19 + fi);
    float d = abs(p.y - y);
    float w = .0022 + .003 * uEnergy + .002 * uKick;
    float core = exp(-d / w);
    float halo = exp(-d / (w * 9.)) * .18;
    col += pal(fi * .16 + uTime * .025) * (core + halo) * (.3 + .8 * uRms + .7 * uKick + .2 * uLead);
  }
  col *= .5 * uIntensity;
  col += pal(.62) * .004 / (length(p - uPointer) + .02) * (.2 + uPointerDown);
  col += ripples(p) * pal(.33) * 1.2;
  outColor = vec4(prev + col, 1.);
}`;

/** Nebula — domain-warped gas clouds in the key's colours; the core swells with the kick, stars twinkle on the hats. */
const NEBULA = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv();
  vec2 m = uPointer * .55;
  p *= 1.5 - .1 * uKick * uIntensity;
  float t = uTime * .045 * uSpeed;
  vec2 q = vec2(fbm(p * 1.15 + t), fbm(p * 1.15 - t + 3.1));
  vec2 r = vec2(fbm(p * 1.6 + 2. * q + vec2(1.7, 9.2) + t * 1.4 + m), fbm(p * 1.6 + 2. * q + vec2(8.3, 2.8) - t));
  float f = fbm(p * 1.35 + 2.4 * r);
  float dens = smoothstep(.38, .9, f);
  float wisp = smoothstep(.55, .95, fbm(p * 3.1 + 3. * r - t));
  vec3 col = uColC * .22 * smoothstep(.15, .6, f);
  col = mix(col, uColA, dens);
  col = mix(col, uColB, clamp(length(q) - .45, 0., 1.) * dens);
  col *= .2 + 1.1 * dens + (.3 * uBandsA.y + .28 * uKick + .15 * uChord) * dens;
  col += mix(uColB, vec3(1.), .25) * wisp * (.25 + .5 * uHat + .3 * uBandsB.x);
  float core = exp(-length(p - m * .6) * 2.6) * (.18 + .5 * uKick + .25 * uRms);
  col += core * mix(uColA, vec3(1.), .35);
  vec2 sp = cuv() * 70.;
  float twinkle = .6 + .4 * sin(uTime * 3. + hash12(floor(sp)) * 90.);
  col += stars(sp) * twinkle * (.7 + 1.4 * uHat + .4 * uBandsB.y) * (1. - .6 * dens);
  col += ripples(p) * uColB * 1.5;
  vec3 prev = texture(uPrev, vUv).rgb;
  outColor = vec4(mix(col * uIntensity * .75, prev, .3 * uTrails), 1.);
}`;

/** Skyline — synthwave: a striped sun that pumps with the kick, a mirrored spectrum city and an endless grid driven by the tempo. */
const SKYLINE = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv();
  float horizon = -.04;
  vec3 col = mix(uColC * .1, uColA * .32 + uColB * .1, smoothstep(-.05, .55, p.y));
  col += vec3(.02, .0, .04) * (1. - smoothstep(-.1, .5, p.y));
  vec2 sp = p - vec2(uPointer.x * .12, .13 + uPointer.y * .03);
  float sr = .19 + .025 * uKick * uIntensity;
  float sd = length(sp);
  float band = sp.y < .02 ? step(.42 + .25 * (.02 - sp.y) * 6., fract((sp.y - uTime * .015) * 26.)) : 1.;
  vec3 sunCol = mix(uColB * 1.25 + .1, mix(uColA, vec3(1., .86, .5), .4), smoothstep(-.18, .2, sp.y));
  col = mix(col, sunCol, smoothstep(sr, sr - .004, sd) * band);
  col += uColA * .025 / (abs(sd - sr) + .025) * (.25 + .9 * uKick);
  if (p.y > horizon) {
    float hw = .5 * uRes.x / min(uRes.x, uRes.y);
    float x = abs(p.x) / hw;
    float n = 56.;
    float b = floor(x * n) / n;
    float h = spec(b * .9 + .02) * .34 * uIntensity + .004;
    float pk = peakAt(b * .9 + .02) * .34 * uIntensity + .006;
    float y = p.y - horizon;
    float gap = step(.14, fract(x * n));
    float bar = step(y, h) * gap * smoothstep(.004, .03, h);
    vec3 bc = mix(uColC * 1.1, uColB * 1.3, y / max(h, .01));
    col = mix(col, bc + .15 * uSnare, bar * .92);
    col += gap * smoothstep(.004, .0, abs(y - pk)) * mix(uColA, vec3(1.), .4) * smoothstep(.008, .05, pk); // silent bars rest as a dark skyline
  } else {
    float d = horizon - p.y;
    float z = .22 / d;
    vec2 g = vec2(p.x * z * 1.6 + .5, (z + uTravel) * 1.2); // half a cell over: no line straight down the middle
    vec2 fw = fwidth(g);
    vec2 gd = abs(fract(g - .5) - .5) / max(fw, 1e-4);
    float line = 1. - min(min(gd.x, gd.y), 1.);
    float fade = smoothstep(0., .22, d);
    col = mix(uColC * .04, uColA * .06, fade);
    col += line * mix(uColB, uColA, .4) * (.55 + 1.2 * uKick) * (.25 + fade);
    // the sun and the city reflected in the floor
    col += sunCol * .22 * exp(-abs(p.x - uPointer.x * .12) * 6.) * exp(-d * 9.) * (.5 + uKick);
  }
  col += uColB * exp(-abs(p.y - horizon) * 60.) * (.5 + .8 * uBandsA.y);
  col += ripples(p) * uColA;
  outColor = vec4(col, 1.);
}`;

/** Halo — a radial spectrum crown around a breathing core, waveform ring inside, shockwaves on every kick. */
const HALO = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv() - uPointer * .07;
  float r = length(p);
  float a = atan(p.y, p.x);
  float aa = fract((a + uTime * .08 * uSpeed + uBarPhase * .25) / TAU);
  float sx = abs(aa * 2. - 1.);
  float sv = spec(sx * .88 + .03);
  float R0 = .16 + .03 * uKick * uIntensity + .015 * uBandsA.y;
  float bars = 120.;
  float cell = fract(aa * bars);
  float mask = smoothstep(.5, .32, abs(cell - .5));
  float len = sv * .22 * uIntensity + .003;
  vec3 c = pal(sx * .55 + uTime * .015);
  vec3 col = vec3(0.);
  float inBar = step(R0, r) * step(r, R0 + len) * mask;
  col += inBar * c * (.45 + .5 * smoothstep(R0, R0 + len, r) + .4 * uKick);
  col += c * exp(-abs(r - (R0 + len)) * 160.) * mask * sv * .6;
  float pr = R0 + peakAt(sx * .88 + .03) * .22 * uIntensity + .012;
  col += mask * smoothstep(.003, 0., abs(r - pr)) * mix(c, vec3(1.), .5) * .7;
  float wv = wave(sx * .98 + .01, 0.); // mirrored like the crown, so the ring closes
  float wr = R0 - .035 + wv * .045 * (1. + 2. * uRms);
  col += mix(uColB, vec3(1.), .3) * exp(-abs(r - wr) * 400.) * .8;
  col += uColA * smoothstep(R0 - .01, R0 - .12, r) * (.04 + .25 * uKick + .08 * uBandsA.x);
  col += mix(uColA, vec3(1.), .5) * exp(-r * 45.) * (.25 + .6 * uSnare);
  for (int i = 0; i < 6; i++) {
    vec4 k = uKickRings[i];
    if (k.x < 0.) continue;
    float rr = R0 + k.x * .75;
    col += pal(.12 * float(i) + .3) * k.y * exp(-k.x * 2.4) * exp(-abs(r - rr) * 220.) * .7;
  }
  vec2 q = (vUv - .5) * (.992 - .006 * uKick) + .5;
  vec3 prev = texture(uPrev, q).rgb * (.35 + .35 * uTrails);
  outColor = vec4(prev + col + ripples(p) * uColC, 1.);
}`;

/** Warp — fly down a tunnel woven from the spectrum; speed follows the energy, snares flash the walls. */
const WARP = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv();
  p += uPointer * .18 * (1. - length(p));
  float r = length(p) + 1e-3;
  float a = atan(p.y, p.x);
  float depth = .3 / r + uTravel * 1.6;
  float tw = a / PI * 4. + uTime * .04 * uSpeed + .12 / r * sin(uTime * .17);
  vec2 g = vec2(tw * 3., depth * 2.2);
  vec2 f = abs(fract(g) - .5);
  vec2 fw = max(fwidth(g), 1e-4);
  float dl = min((.5 - f.x) / fw.x, (.5 - f.y) / fw.y);
  float line = 1. - smoothstep(0., 1.6, dl);
  float halo = (1. - smoothstep(0., 9., dl)) * .25;
  float ring = spec(tri(depth * .03));
  float cellId = hash12(floor(g));
  float tile = step(.8, cellId) * (.35 + 1.4 * uHat) * (.5 + .5 * sin(cellId * 40. + uTime * 2.));
  float fade = smoothstep(.02, .3, r);
  vec3 c = pal(depth * .05 + .12 * cos(a));
  vec3 col = c * ((line + halo) * (.85 + .5 * uKick + .4 * uBandsA.y) * (.6 + ring) + tile * .3) * fade;
  col += c * ring * .12 * fade;
  col += mix(uColA, vec3(1.), .5) * exp(-r * 12.) * (.3 + .8 * uSnare + .3 * uRms);
  col *= 1. + .2 * uSnare * smoothstep(.2, .6, r);
  col *= uIntensity;
  vec3 prev = texture(uPrev, (vUv - .5) * 1.01 + .5).rgb;
  outColor = vec4(col + prev * .3 * uTrails + ripples(p) * uColB, 1.);
}`;

/** Phosphor — a glowing analog scope: a stereo / phase portrait of the waveform drawn as a beam with phosphor decay. */
const PHOSPHOR = PRELUDE + /* glsl */ `
void main() {
  vec2 q = (vUv - .5) * (.997 - .004 * uKick) + .5;
  vec3 prev = texture(uPrev, q).rgb;
  prev *= .74 + .18 * uTrails;
  prev = mix(prev, prev.brg, .02);
  vec2 p = cuv();
  vec2 gp = abs(fract(p * 6. + .5) - .5);
  vec3 grid = uColC * .012 * smoothstep(.01, 0., min(gp.x, gp.y));
  grid += uColC * .025 * smoothstep(.003, 0., min(abs(p.x), abs(p.y)));
  outColor = vec4(prev + grid + ripples(p) * uColA, 1.);
}`;
const PHOSPHOR_POINTS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uWave;
uniform vec2 uRes;
uniform float uTime, uKick, uRms, uPeak, uIntensity, uDpr, uBeats;
uniform vec3 uColA, uColB, uColC;
uniform vec2 uPointer;
out vec3 vCol;
void main() {
  float half_ = 4096.;
  float id = float(gl_VertexID);
  float gain = .55 / max(uPeak, .08) * (.75 + .35 * uIntensity);
  vec2 xy;
  if (id < half_) {
    // polar scope: the waveform wrapped around a ring that breathes with the kick
    float u = id / half_;
    float s = .12 + u * .88; // the last stretch fades into what comes just before the start, so the ring closes
    float l = mix(texture(uWave, vec2(s, .25)).r, texture(uWave, vec2(s - .88, .25)).r, smoothstep(.87, 1., u)) * 2. - 1.;
    float ang = u * 6.2831853 + uBeats * .25;
    float rad = .36 + .05 * uKick + l * .2 * gain;
    xy = vec2(cos(ang), sin(ang)) * rad;
    vCol = mix(uColA, uColB, u) * (.22 + .25 * uRms) * (1. + .8 * uKick);
  } else {
    // XY / phase portrait in the middle (stereo where there is any, a delay embedding for mono)
    float u = (id - half_) / half_;
    float l = texture(uWave, vec2(u * .75, .25)).r * 2. - 1.;
    float r = texture(uWave, vec2(u * .75, .75)).r * 2. - 1.;
    float d = texture(uWave, vec2(u * .75 + .2, .25)).r * 2. - 1.;
    float stereo = clamp(abs(l - r) * 6., 0., 1.);
    xy = mix(vec2(l, d), vec2(l, r), stereo) * .3 * gain;
    xy = mat2(.7071, -.7071, .7071, .7071) * xy;
    // a beam that isn't moving would pile thousands of points on one spot: light follows the movement
    float l2 = texture(uWave, vec2(u * .75 + .002, .25)).r * 2. - 1.;
    float d2 = texture(uWave, vec2(u * .75 + .202, .25)).r * 2. - 1.;
    vCol = mix(uColB, uColC, u) * (.2 + .2 * uRms) * min(1., length(vec2(l2 - l, d2 - d)) * gain * 14.) * smoothstep(.01, .08, uPeak);
  }
  xy += uPointer * .25;
  xy *= min(uRes.x, uRes.y) / uRes;
  gl_Position = vec4(xy * 2., 0., 1.);
  gl_PointSize = (2.4 + 1.4 * uKick) * max(uDpr, 1.);
}`;

/** Kaleido — a kaleidoscope folding fractal clouds and spectrum rings; it changes facets every four bars. */
const KALEIDO = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv();
  float seg = 6. + 2. * floor(mod(uBeats / 16., 4.));
  float r = length(p);
  float a = atan(p.y, p.x) + uTime * .04 * uSpeed + uKick * .02;
  float s = TAU / seg;
  a = mod(a, s); a = abs(a - s * .5);
  vec2 q = vec2(cos(a), sin(a)) * r;
  q *= 2.4 - .5 * uKick * uIntensity;
  q += uPointer * .6;
  float t = uTime * .09 * uSpeed;
  float f = fbm(q * 1.4 + vec2(t, -t * .7) + fbm3(q * 2.1 - t) * 1.6);
  float shape = smoothstep(.48, .78, f);
  float edge = smoothstep(.02, 0., abs(f - .6)) * .8;
  float rings = smoothstep(.85, 1., sin(r * 30. - uBeats * PI) * .5 + .5);
  vec3 col = pal(f * 1.3 + r * .35 + uTime * .02) * (shape * (.55 + .5 * uBandsA.y) + edge * (.4 + uHat));
  col += pal(r + .3) * rings * spec(r * 1.4) * .7;
  col += pal(.5) * uKick * exp(-r * 4.) * .45;
  col += pal(.5 + r) * exp(-r * 7.) * .16; // the middle is never a black hole
  col += pal(.8) * uSnare * .25 * smoothstep(.5, .0, abs(fract(r * 4. - uBeats) - .5)) * shape;
  col *= uIntensity * .85;
  vec3 prev = texture(uPrev, (vUv - .5) * .995 + .5).rgb;
  outColor = vec4(mix(col, prev, .35 * uTrails) + ripples(p) * uColA, 1.);
}`;

/** Orbs — your mix as liquid light: each instrument is a glowing metaball in its channel colour, pulsing on its own hits. */
const ORBS = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv();
  float field = 0.;
  vec3 cacc = vec3(0.);
  vec2 grad = vec2(0.);
  float lit = 0.;
  for (int i = 0; i < 8; i++) {
    if (i >= uOrbCount) break;
    vec4 o = uOrbs[i];
    vec2 d = p - o.xy;
    float dd = dot(d, d) + 1e-4;
    float k = o.z * o.z / dd;
    field += k;
    cacc += uOrbCol[i] * k;
    lit += o.w * k;
    grad += -2. * k * d / dd;
  }
  vec3 base = cacc / max(field, 1e-3);
  float glow = lit / max(field, 1e-3);
  float edge = smoothstep(.95, 1.05, field);
  // the field is (radius/distance)^2, so its inverse is exactly the profile of a ball
  float inv = clamp(1. / max(field, 1e-3), 0., 1.);
  vec3 n = vec3(-grad / max(length(grad), 1e-4) * sqrt(inv), sqrt(1. - inv));
  vec3 L = normalize(vec3(uPointer * 1.4 + vec2(-.35, .55), .9));
  float diff = clamp(dot(n, L), 0., 1.);
  float spec_ = pow(clamp(dot(reflect(-L, n), vec3(0., 0., 1.)), 0., 1.), 48.);
  float fres = pow(clamp(1. - n.z, 0., 1.), 2.6);
  vec3 bg = mix(uColC * .03, uColA * .05, vUv.y);
  bg += base * smoothstep(.25, 1., field) * .18 * (1. + glow);
  vec3 liquid = base * (.16 + .85 * diff) * (1. + 1.2 * glow) + mix(base, vec3(1.), .4) * fres * .55 + spec_ * .55;
  vec3 col = mix(bg, liquid, edge);
  col += ripples(p) * uColB;
  vec3 prev = texture(uPrev, vUv).rgb;
  outColor = vec4(mix(col * uIntensity, prev, .25 * uTrails), 1.);
}`;

/** Matrix — your actual beat as a field of lights: every row is an instrument, every column a step, lit as the playhead sweeps. */
const MATRIX = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv();
  vec3 ro = vec3(0., 1.05, -1.1);
  vec3 rd = normalize(vec3(p.x, p.y - .42, 1.));
  rd.xz = rot(uPointer.x * .35) * rd.xz;
  rd.yz = rot(uPointer.y * .12) * rd.yz;
  vec3 col = mix(uColC * .02, uColA * .05, smoothstep(-.2, .5, p.y));
  float steps = max(uGridSteps, 1.);
  float rows = max(uGridRows, 1.);
  if (rd.y < -.001) {
    float t = -ro.y / rd.y;
    vec3 hp = ro + rd * t;
    float W = 3.3, D = 2.9;
    vec2 gc = vec2((hp.x / W + .5) * steps, (hp.z / D) * rows);
    float fog = exp(-t * .22);
    if (gc.x > 0. && gc.x < steps && gc.y > 0. && gc.y < rows) {
      vec2 cid = floor(gc);
      vec2 cf = fract(gc) - .5;
      float v = texture(uGrid, vec2((cid.x + .5) / 64., (cid.y + .5) / 16.)).r;
      float age = mod(uStepPos - cid.x + steps, steps);
      float lit = exp(-age * .6) * uPlaying;
      vec3 rc = uRowCol[int(min(cid.y, 15.))];
      float box = smoothstep(.43, .38, max(abs(cf.x), abs(cf.y)));
      float soft = smoothstep(.75, .2, length(cf));
      vec3 on = rc * (.35 + 3. * lit * v) + vec3(1.) * lit * v * .4;
      col += box * (v > 0. ? on : rc * .11 + .03) * fog;
      col += soft * (v > 0. ? rc * lit * v * .6 : vec3(0.)) * fog;
      float head = exp(-abs(gc.x - mod(uStepPos, steps) - .5) * 1.4) * uPlaying;
      col += head * mix(uColA, vec3(1.), .3) * .18 * fog;
    } else {
      col += uColC * .015 * fog;
    }
  }
  col += uColA * .05 * (uKick + .3 * uBass) * exp(-abs(p.y + .02) * 4.);
  col += ripples(p) * uColA;
  vec3 prev = texture(uPrev, vUv + vec2(0., .0015)).rgb;
  outColor = vec4(col * uIntensity + prev * .45 * uTrails, 1.);
}`;

/** Galaxy — thirty thousand stars in spiral arms that spin with the groove and breathe with the kick. */
const GALAXY = PRELUDE + /* glsl */ `
void main() {
  vec2 p = cuv();
  vec3 prev = texture(uPrev, (vUv - .5) * (.996 - .006 * uKick) + .5).rgb * (.15 + .25 * uTrails);
  float r = length(p - uPointer * .1);
  vec3 col = mix(uColA, vec3(1., .95, .85), .5) * exp(-r * 16.) * (.25 + .8 * uKick + .25 * uRms);
  col += uColB * exp(-r * 3.) * .04 * (1. + uBandsA.y);
  outColor = vec4(prev + col + ripples(p) * uColC, 1.);
}`;
const GALAXY_POINTS = /* glsl */ `#version 300 es
precision highp float;
uniform vec2 uRes, uPointer;
uniform float uTime, uKick, uSnare, uHat, uRms, uIntensity, uSpeed, uDpr, uTravel, uBandsHi;
uniform vec3 uColA, uColB, uColC;
out vec3 vCol;
// integer hash: the usual sin() one repeats at thirty thousand stars and lines them up in thin rings
float h(float n) { uint v = floatBitsToUint(n + 1.) * 747796405u + 2891336453u; v = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u; v = (v >> 22u) ^ v; return float(v >> 8u) / 16777216.; }
void main() {
  float i = float(gl_VertexID);
  float arm = mod(i, 3.);
  float r = pow(h(i * 1.17), .55) * 1.25;
  float spread = (h(i * 3.31) + h(i * 4.73) - 1.) * (1.05 - r * .45);
  float ang = arm * 2.0944 + r * 3.4 + spread + uTravel * .35 / (.35 + r);
  float pump = 1. + .09 * uKick * (1.2 - r) * uIntensity;
  vec3 pos = vec3(cos(ang) * r * pump, (h(i * 7.7) - .5) * .08 * (1.3 - r), sin(ang) * r * pump);
  float tilt = .95 + uPointer.y * .6;
  pos.yz = mat2(cos(tilt), -sin(tilt), sin(tilt), cos(tilt)) * pos.yz;
  float yaw = uPointer.x * .8;
  pos.xz = mat2(cos(yaw), -sin(yaw), sin(yaw), cos(yaw)) * pos.xz;
  float z = pos.z + 2.4;
  vec2 xy = pos.xy / z * 2.2;
  xy *= min(uRes.x, uRes.y) / uRes;
  gl_Position = vec4(xy, 0., 1.);
  float tw = .5 + .5 * sin(uTime * (1. + h(i) * 5.) + i);
  float sparkle = step(.985, h(i * .37)) * uHat * 3.;
  gl_PointSize = (1.4 + 1.6 * h(i * 5.1) + sparkle) * max(uDpr, 1.) * (2.2 / z);
  float t = fract(r * .55 + arm * .12);
  vec3 c = t < .5 ? mix(uColA, uColB, t * 2.) : mix(uColB, uColC, t * 2. - 1.);
  vCol = mix(c, vec3(1.), .2 * (1. - r)) * (.16 + .16 * tw + .12 * uRms + sparkle * .25) * (1. + .4 * uSnare) * (.35 + r);
}`;

export const POINT_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec3 vCol;
out vec4 outColor;
void main() {
  vec2 c = gl_PointCoord - .5;
  float a = smoothstep(.5, 0., length(c));
  outColor = vec4(vCol * a * a * 2.2, 1.);
}`;

/**
 * Every scene ends here. One invalid pixel (pow of a hair below zero, 0/0) would spread through the bloom into a dark or
 * white square and then live on in the feedback, so it is replaced, light is kept in range, and a new scene fades
 * in over the old one. Bit test, because Metal's fast maths may optimise isnan() away.
 */
export const guarded = (frag: string): string => frag.replace(/void main\(\)/, "void sceneMain()") + `
uniform float uFadeIn;
void main() {
  sceneMain();
  vec3 old = texture(uPrev, vUv).rgb;
  bvec3 bad = equal(floatBitsToUint(outColor.rgb) & uvec3(0x7f800000u), uvec3(0x7f800000u));
  vec3 col = clamp(mix(outColor.rgb, old * .9, vec3(bad)), 0., 16.);
  outColor = vec4(mix(old, col, uFadeIn), 1.);
}`;

export const POST = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uScene;
uniform vec2 uRes;
uniform float uTime, uKick, uSnare, uBloom, uGrain, uAberr, uVignette, uExposure, uFlash;
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 aces(vec3 x) { return x * (2.51 * x + .03) / (x * (2.43 * x + .59) + .14); }
float luma(vec3 c) { c = c / (1. + c); return dot(c, vec3(.299, .587, .114)); }
/** FXAA (short form): blends along hard edges only, so 3D outlines and thin lines stop stair-stepping.
 * textureLod: inside a branch plain texture() may pick any blur level, which shows as dark specks. */
vec3 smoothEdges(vec2 uv, vec3 mid) {
  vec2 px = 1. / uRes;
  float nw = luma(textureLod(uScene, uv + vec2(-1., -1.) * px, 0.).rgb), ne = luma(textureLod(uScene, uv + vec2(1., -1.) * px, 0.).rgb);
  float sw = luma(textureLod(uScene, uv + vec2(-1., 1.) * px, 0.).rgb), se = luma(textureLod(uScene, uv + vec2(1., 1.) * px, 0.).rgb), m = luma(mid);
  float lo = min(m, min(min(nw, ne), min(sw, se))), hi = max(m, max(max(nw, ne), max(sw, se)));
  if (hi - lo < max(.03, hi * .12)) return mid;
  vec2 dir = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
  float reduce = max((nw + ne + sw + se) * .03125, .0078);
  dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), -8., 8.) * px;
  vec3 a = .5 * (textureLod(uScene, uv - dir / 6., 0.).rgb + textureLod(uScene, uv + dir / 6., 0.).rgb);
  vec3 b = a * .5 + .25 * (textureLod(uScene, uv - dir * .5, 0.).rgb + textureLod(uScene, uv + dir * .5, 0.).rgb);
  float lb = luma(b);
  return lb < lo || lb > hi ? a : b;
}
void main() {
  vec2 uv = vUv;
  vec2 c = uv - .5;
  float ab = uAberr * (.0015 + .007 * uKick);
  vec3 mid = texture(uScene, uv).rgb;
  vec3 col = smoothEdges(uv, mid);
  col.r += texture(uScene, uv + c * ab).r - mid.r;
  col.b += texture(uScene, uv - c * ab).b - mid.b;
  col = max(col, 0.);
  vec3 bloom = max(textureLod(uScene, uv, 2.).rgb - .35, 0.) * .5 + max(textureLod(uScene, uv, 4.).rgb - .25, 0.) * .45 + max(textureLod(uScene, uv, 6.).rgb - .18, 0.) * .4;
  col += bloom * uBloom;
  // the eye's reflex: when the whole picture gets bright, the exposure closes. No frame can wash out to white
  float scene = dot(textureLod(uScene, vec2(.5), 12.).rgb, vec3(.2126, .7152, .0722));
  col *= uExposure * (1. + uFlash * uSnare * .14) / (1. + max(scene - .22, 0.) * 1.6);
  // tone-map the colour mostly by its brightest channel: strong light stays coloured instead of turning white
  float top = max(max(col.r, col.g), max(col.b, 1e-4));
  col = mix(aces(col), col / top * aces(vec3(top)).r, .6);
  col *= 1. - uVignette * dot(c, c) * 1.5;
  col += (hash12(uv * uRes + fract(uTime * 7.) * 91.) - .5) * uGrain;
  outColor = vec4(clamp(col, 0., 1.), 1.);
}`;

// ───────────── 3.0: raymarched SDF scenes (sphere tracing; step counts tuned for laptops & phones) ─────────────
const RAY = /* glsl */ `
float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.); }
float smin(float a, float b, float k) { float h = clamp(.5 + .5 * (b - a) / k, 0., 1.); return mix(b, a, h) - k * h * (1. - h); }
mat3 camLook(vec3 ro, vec3 ta) { vec3 f = normalize(ta - ro), r = normalize(cross(vec3(0, 1, 0), f)); return mat3(r, cross(f, r), f); }
`;

/** Bass Monolith — a chrome monolith melting into orbiting spheres; kicks swell it, snares twist it. Drag to orbit. */
const MONOLITH = PRELUDE + RAY + /* glsl */ `
float mapM(vec3 p, out float mat) {
  float tw = .35 * sin(uTime * .3) + 1.4 * uSnare;
  p.xz *= rot(p.y * tw * .35);
  float box = sdBox(p - vec3(0., 1.1, 0.), vec3(.42, 1.1 + .25 * uKick, .42) * (1. + .12 * uKick)) - .06;
  float d = box; mat = 0.;
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    float a = uTime * (.35 + fi * .07) * uSpeed + fi * 1.2566;
    float band = i == 0 ? uBandsA.x : i == 1 ? uBandsA.y : i == 2 ? uBandsA.z : i == 3 ? uBandsA.w : uBandsB.x;
    vec3 c = vec3(cos(a) * 1.25, .5 + fi * .42 + .25 * sin(uTime + fi), sin(a) * 1.25);
    float sph = length(p - c) - (.13 + .22 * band);
    if (sph < d) mat = 1. + fi;
    d = smin(d, sph, .35);
  }
  float floorD = p.y + .02;
  if (floorD < d) { mat = -1.; d = floorD; }
  return d;
}
float mapD(vec3 p) { float m; return mapM(p, m); }
vec3 nrm(vec3 p) { vec2 e = vec2(.002, 0.); return normalize(vec3(mapD(p + e.xyy) - mapD(p - e.xyy), mapD(p + e.yxy) - mapD(p - e.yxy), mapD(p + e.yyx) - mapD(p - e.yyx))); }
void main() {
  vec2 uv = cuv();
  float ang = uTime * .12 * uSpeed + uPointer.x * 2.2;
  vec3 ro = vec3(sin(ang) * 5.6, 1.9 + uPointer.y * 1.4, cos(ang) * 5.6);
  vec3 rd = camLook(ro, vec3(0., 1., 0.)) * normalize(vec3(uv, 1.6));
  float t = 0., mat = 0.;
  for (int i = 0; i < 72; i++) {
    float d = mapM(ro + rd * t, mat);
    if (d < .0015 * t || t > 22.) break;
    t += d * .8; // the twist bends space: under-step so rays never tunnel through
  }
  vec3 col = mix(uColA * .05, uColB * .12, uv.y + .5) * (.6 + .8 * uRms);
  if (t < 22.) {
    vec3 p = ro + rd * t, n = nrm(p);
    vec3 l = normalize(vec3(.6, .9, -.4));
    float dif = max(dot(n, l), 0.), fre = pow(1. - clamp(dot(n, -rd), 0., 1.), 3.);
    vec3 ref = reflect(rd, n);
    if (mat < -.5) {
      // dance floor: a tempo grid that flashes with the kick
      vec2 g = abs(fract(p.xz * 1.5 + vec2(0., uBeats * .25)) - .5);
      float line = smoothstep(.47, .5, max(g.x, g.y));
      col = (uColC * line * (.4 + 1.6 * uKick) + uColA * .04) * exp(-.12 * t);
    } else {
      vec3 base = mat < .5 ? vec3(.06) : pal(mat * .18 + uTime * .02) * (1.2 + 2. * uLead);
      vec3 env = mix(uColA, uColB, ref.y * .5 + .5) * (.4 + spec(tri(ref.x * .5)) * 1.3);
      col = base * (.15 + dif) + env * (mat < .5 ? .9 : .3) + fre * uColC * (.5 + uSnare * 2.);
    }
    col *= exp(-.04 * t * t * .1);
  }
  col += ripples(uv) * uColB;
  col *= uIntensity;
  vec3 prev = texture(uPrev, vUv).rgb;
  outColor = vec4(col + prev * .25 * uTrails, 1.);
}`;

/** Crystal Cavern — fly through a gyroid cave lit by the spectrum; the beat carries you forward. */
const CAVERN = PRELUDE + RAY + /* glsl */ `
float gyroid(vec3 p) { return dot(sin(p), cos(p.yzx)); }
float mapC(vec3 p) {
  float g = abs(gyroid(p * 1.3) + .3 * gyroid(p * 3.1 + uTime * .2)) / 1.3 - .16 - .12 * uBandsA.y;
  float tunnel = 1.25 - length(p.xy - vec2(sin(p.z * .3) * .8, cos(p.z * .23) * .6));
  return max(g, tunnel) ;
}
void main() {
  vec2 uv = cuv();
  float z = uTravel * 3. + uTime * .35 * uSpeed;
  vec3 ro = vec3(sin(z * .3) * .8, cos(z * .23) * .6, z);
  vec3 ta = vec3(sin((z + 1.) * .3) * .8, cos((z + 1.) * .23) * .6, z + 1.);
  ro.xy += uPointer * .35;
  vec3 rd = camLook(ro, ta) * normalize(vec3(uv * rot(sin(uTime * .1) * .3 + uPointerVel.x * .2), 1.3));
  float t = 0., glow = 0.;
  for (int i = 0; i < 90; i++) {
    float d = mapC(ro + rd * t);
    glow += exp(-abs(d) * 18.) * .025;
    if (abs(d) < .001 * t || t > 14.) break;
    t += d * .62; // gyroids aren't true distances
  }
  vec3 p = ro + rd * t;
  vec2 e = vec2(.003, 0.);
  vec3 n = normalize(vec3(mapC(p + e.xyy) - mapC(p - e.xyy), mapC(p + e.yxy) - mapC(p - e.yxy), mapC(p + e.yyx) - mapC(p - e.yyx)));
  float crystal = spec(tri(p.z * .05 + atan(p.y, p.x) / TAU));
  vec3 c = pal(p.z * .03 + crystal * .3);
  float fog = exp(-t * .18);
  vec3 col = c * (.25 + max(dot(n, -rd), 0.) * (.5 + 1.1 * crystal)) * fog;
  col += c * glow * (.8 + .5 * uHat + .8 * uKick);
  col += uColC * pow(max(dot(reflect(rd, n), vec3(0., 0., 1.)), 0.), 20.) * (.8 + 1.2 * uSnare) * fog;
  col *= uIntensity;
  outColor = vec4(col + texture(uPrev, vUv).rgb * .2 * uTrails, 1.);
}`;

/** Beat Planet — a world sculpted by your spectrum, ringed by moons (one per instrument). Drag to spin it; tap the pads to light the moons. */
const PLANET = PRELUDE + RAY + /* glsl */ `
float n3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  vec2 z0 = i.xy + i.z * 37., z1 = z0 + 37.;
  return mix(mix(mix(hash12(z0), hash12(z0 + vec2(1, 0)), f.x), mix(hash12(z0 + vec2(0, 1)), hash12(z0 + vec2(1, 1)), f.x), f.y),
             mix(mix(hash12(z1), hash12(z1 + vec2(1, 0)), f.x), mix(hash12(z1 + vec2(0, 1)), hash12(z1 + vec2(1, 1)), f.x), f.y), f.z);
}
/** height above the sphere. Bass rolls around the equator, highs ride up to both poles: no seam and no pinch anywhere */
float terrain(vec3 q) {
  float n = n3(q * 2.6) * .65 + n3(q * 6.1) * .35;
  float lat = dot(q, vec3(.294, .943, .157));
  float x = lat * lat * .86 + (n - .5) * .16 + .07;
  return softSpec(x) * .19 + n * .06;
}
float mapP(vec3 p, out float mat) {
  vec3 q = p;
  q.xz *= rot(uTime * .1 * uSpeed + uPointer.x * 3.);
  q.yz *= rot(uPointer.y * 1.5);
  float r = length(q);
  float d = r - 1. - .04 * uKick;
  d = d > .4 ? d - .3 : (d - terrain(q / max(r, 1e-3))) * .75; // far away the sphere alone will do
  mat = 0.;
  for (int i = 0; i < 8; i++) {
    if (i >= uOrbCount) break;
    float fi = float(i);
    float a = uTime * (.25 + fi * .02) + fi * 2.4;
    vec3 c = vec3(cos(a) * (1.7 + fi * .07), sin(fi * 1.7) * .35, sin(a) * (1.7 + fi * .07));
    float m = length(p - c) - (.06 + .08 * uOrbs[i].w);
    if (m < d) { d = m; mat = 1. + fi; }
  }
  return d;
}
float mapPD(vec3 p) { float m; return mapP(p, m); }
void main() {
  vec2 uv = cuv();
  vec3 ro = vec3(0., .5, -5.3 + .3 * sin(uTime * .2));
  vec3 rd = camLook(ro, vec3(0.)) * normalize(vec3(uv, 1.7));
  float t = 0., mat = 0.;
  for (int i = 0; i < 80; i++) {
    float d = mapP(ro + rd * t, mat);
    if (d < .0003 * t || t > 12.) break;
    t += d;
  }
  // starfield, the spectrum ring and the glow of the atmosphere behind
  float ang = atan(uv.y, uv.x) / TAU;
  vec3 col = vec3(stars(uv * 60.)) * (.8 + .8 * uHat);
  float ring = abs(length(uv) - .47 - .012 * uBass);
  float rv = spec(tri(ang + .5) * .9);
  col += pal(ang) * (rv * 1.1 + .05) * (smoothstep(.006 + .012 * rv, 0., ring) + .25 * exp(-ring * 60.));
  float miss = length(cross(ro, rd)) - 1.04; // how far this ray passes from the surface
  col += mix(uColA, uColB, .3) * exp(-max(miss, 0.) * 9.) * (.22 + .3 * uKick + .15 * uRms);
  if (t < 12.) {
    vec3 p = ro + rd * t;
    vec2 e = vec2(mat > .5 ? .002 : .009, 0.);
    vec3 n = normalize(vec3(mapPD(p + e.xyy) - mapPD(p - e.xyy), mapPD(p + e.yxy) - mapPD(p - e.yxy), mapPD(p + e.yyx) - mapPD(p - e.yyx)));
    vec3 l = normalize(vec3(-.5, .6, -.7));
    float dif = max(dot(n, l), 0.), rim = pow(1. - clamp(dot(n, -rd), 0., 1.), 2.5);
    float shine = pow(max(dot(reflect(rd, n), l), 0.), 28.);
    if (mat > .5) {
      int k = int(mat - .5);
      vec3 oc = uOrbCol[k];
      col = oc * (.25 + dif * .8) * (1. + 1.1 * uOrbs[k].w) + oc * rim * .6 + shine * .35;
    } else {
      float h = length(p) - 1. - .04 * uKick;
      vec3 land = mix(uColA * .4, uColB, smoothstep(.03, .13, h));
      land = mix(land, uColC * 1.15, smoothstep(.13, .21, h));
      land *= .8 + .4 * n3(p * 5. + 3.);
      col = land * (.1 + dif * 1.05) + rim * uColA * (.5 + .7 * uKick) + shine * .18;
    }
  }
  col += ripples(uv) * uColB;
  col *= uIntensity;
  outColor = vec4(col + texture(uPrev, vUv).rgb * .2 * uTrails, 1.);
}`;

export const SCENES: SceneDef[] = [
  { id: "flow", name: "Classic Flow", blurb: "An homage to the iTunes visualizer: ribbons of light in a spinning feedback tunnel", frag: FLOW, mood: "groove" },
  { id: "halo", name: "Halo", blurb: "A radial spectrum crown with a shockwave on every kick", frag: HALO, mood: "hype" },
  { id: "nebula", name: "Nebula", blurb: "Gas clouds in your song's key colours; stars twinkle on the hats", frag: NEBULA, mood: "calm" },
  { id: "skyline", name: "Skyline", blurb: "Synthwave sun, a spectrum city and a grid that runs at your tempo", frag: SKYLINE, mood: "groove" },
  { id: "orbs", name: "Orbs", blurb: "Every instrument is a liquid orb in its channel colour, pulsing on its own hits", frag: ORBS, mood: "calm" },
  { id: "matrix", name: "Beat Matrix", blurb: "Your actual pattern as a field of lights, lit as the playhead sweeps", frag: MATRIX, mood: "groove" },
  { id: "warp", name: "Warp", blurb: "Fly down a tunnel woven from the spectrum; snares flash the walls", frag: WARP, mood: "hype" },
  { id: "galaxy", name: "Galaxy", blurb: "30,000 stars in spiral arms that spin with the groove", frag: GALAXY, points: { vert: GALAXY_POINTS, count: 30000 }, mood: "calm" },
  { id: "kaleido", name: "Kaleido", blurb: "A kaleidoscope that changes facets every four bars", frag: KALEIDO, mood: "hype" },
  { id: "phosphor", name: "Phosphor", blurb: "An analog scope: your waveform as a glowing beam", frag: PHOSPHOR, points: { vert: PHOSPHOR_POINTS, count: 8192 }, mood: "calm" },
  { id: "monolith", name: "Bass Monolith", blurb: "3D: a chrome monolith melting into orbiting spheres. Kicks swell it, snares twist it; drag to orbit", frag: MONOLITH, mood: "hype" },
  { id: "cavern", name: "Crystal Cavern", blurb: "3D: fly through a crystal cave lit by your spectrum; the beat carries you forward", frag: CAVERN, mood: "groove" },
  { id: "planet", name: "Beat Planet", blurb: "3D: a world sculpted by your spectrum with a moon for every instrument. Drag to spin it, tap the pads to light the moons", frag: PLANET, mood: "calm" },
];
