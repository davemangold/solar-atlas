import * as THREE from 'three';
import { DEG2RAD, geodeticToUnit } from '../math/float64.js';

// Shared 256x256 tileable RGBA DataTexture powering hardware-bilinear 3D value noise:
//  - R, G store slice z and slice z+1 (shifted by +37,+17) for 3D noise field #1
//  - B, A store slice z and slice z+1 (shifted by +37,+17) for independent 3D noise field #2
// Gives two uncorrelated C1-smooth 3D noise samples in a single texture2D() lookup!
let _sharedNoiseTex = null;

function getSharedNoiseTexture() {
  if (_sharedNoiseTex) return _sharedNoiseTex;

  const size = 256;
  const mask = size - 1;
  const fieldA = new Uint8Array(size * size);
  const fieldB = new Uint8Array(size * size);

  // Deterministic LCG so solar features stay stable across reloads
  let seed = 133791;
  const nextByte = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed >>> 24) & 0xff;
  };

  for (let i = 0; i < size * size; i++) {
    fieldA[i] = nextByte();
    fieldB[i] = nextByte();
  }

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const yShift = (y + 17) & mask;
    for (let x = 0; x < size; x++) {
      const xShift = (x + 37) & mask;
      const idx = y * size + x;
      const idxShift = yShift * size + xShift;
      const out = idx * 4;
      data[out] = fieldA[idx];
      data[out + 1] = fieldA[idxShift];
      data[out + 2] = fieldB[idx];
      data[out + 3] = fieldB[idxShift];
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;

  _sharedNoiseTex = tex;
  return tex;
}

// Fast hardware-filtered 3D value noise using a single texture2D() read per octave,
// paired with an exact orthonormal rotation matrix between octaves for isotropic plasma.
const FAST_NOISE_GLSL = /* glsl */ `
  uniform sampler2D uNoiseTex;

  const mat3 OCTAVE_ROT = mat3(
     0.00,  0.80,  0.60,
    -0.80,  0.36, -0.48,
    -0.60, -0.48,  0.64
  );

  // Returns two independent C1-smooth 3D noise values in [-1, 1] from 1 texture read
  vec2 vnoise2(vec3 x) {
    vec3 p = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    vec2 uv = (p.xy + vec2(37.0, 17.0) * p.z) + f.xy;
    vec4 s = texture2D(uNoiseTex, (uv + vec2(0.5)) / 256.0);
    return vec2(mix(s.r, s.g, f.z), mix(s.b, s.a, f.z)) * 2.0 - 1.0;
  }

  float vnoise(vec3 x) {
    return vnoise2(x).x;
  }
`;

const PHOTOSPHERE_VERT = /* glsl */ `
  varying vec3 vUnitPos;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vUnitPos = normalize(position);
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const PHOTOSPHERE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform int uMode;

  varying vec3 vUnitPos;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  ${FAST_NOISE_GLSL}

  void main() {
    vec3 dir = normalize(vUnitPos);
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndotv = clamp(dot(N, V), 0.0, 1.0);

    // 1. Cheap 2-lookup turbulent 3D domain warp (replaces 12 analytic snoise calls)
    float t = uTime * 0.06;
    vec3 wp = dir * 9.5;
    vec2 w0 = vnoise2(wp + vec3(t, -t * 0.6, t * 0.4));
    vec2 w1 = vnoise2(OCTAVE_ROT * wp * 1.9 + vec3(-t * 0.5, t * 0.8, -t * 0.3));
    vec3 warp = vec3(w0.x + w1.x * 0.45, w0.y - w1.y * 0.45, w1.x + w0.y * 0.45);

    // 2. Single shared 5-octave multi-scale plasma pass (still 7 texture reads total)
    //    Higher spatial scale (~2.2x finer) gives intricate granulation, filaments, and compact
    //    sunspot groups, with hardware fwidth() LOD attenuation to prevent distant shimmer.
    vec3 q = dir * 11.5 + warp * 0.68 + vec3(0.0, t * 0.35, 0.0);
    vec2 o0 = vnoise2(q);
    q = OCTAVE_ROT * q * 2.04 + vec3(-t * 0.35, t * 0.25, t * 0.30);
    vec2 o1 = vnoise2(q);
    q = OCTAVE_ROT * q * 2.06 + vec3(t * 0.45, -t * 0.30, -t * 0.25);
    vec2 o2 = vnoise2(q);
    q = OCTAVE_ROT * q * 2.05 - vec3(t * 0.55, 0.0, t * 0.40);
    float o3 = vnoise(q);
    q = OCTAVE_ROT * q * 2.04 + vec3(t * 0.70);
    float o4 = vnoise(q);

    float pxScale = length(fwidth(dir));
    float lod3 = 1.0 - smoothstep(0.018, 0.045, pxScale);
    float lod4 = 1.0 - smoothstep(0.009, 0.022, pxScale);

    float superGranule = (o0.x * 0.64 + o1.x * 0.36) * 1.16;
    float fineGranule = (o2.x * 0.52 + o3 * 0.31 * lod3 + o4 * 0.17 * lod4) * 1.24;

    // Compact magnetic sunspot groups & bright faculae along ±10°..±28° active latitude belts:
    // o0.y clusters sparse active regions; free o1.y/o2.y carve small crisp umbra + penumbra spots.
    float beltMask = exp(-pow((abs(dir.y) - 0.25) * 4.8, 2.0));
    float activeRegion = smoothstep(-0.08, 0.42, o0.y) * beltMask;
    float spotField = (o1.y * 0.62 + o2.y * 0.38) * 1.25;
    float penumbra = smoothstep(-0.22, -0.44, spotField) * activeRegion;
    float umbraSpot = smoothstep(-0.44, -0.66, spotField) * activeRegion;
    float sunspots = penumbra * 0.42 + umbraSpot * 0.58;
    float faculae = smoothstep(0.24, 0.62, spotField) * activeRegion;

    // Combine plasma heat signal in [0, 1.45]
    float plasma = 0.58 + superGranule * 0.28 + fineGranule * 0.25;
    plasma = plasma - sunspots * 0.68 + faculae * 0.42;
    plasma = clamp(plasma, 0.04, 1.45);

    // Physical limb darkening + incandescent chromospheric rim flare
    float limbDark = pow(ndotv, 0.42);
    float rim = pow(1.0 - ndotv, 3.2);

    vec3 col;
    if (uMode == 1) {
      // Chromosphere (H-Alpha 656 nm): fiery crimson magnetic filaments & bright plages
      vec3 deepRed = vec3(0.32, 0.02, 0.01);
      vec3 midCrimson = vec3(1.05, 0.22, 0.04);
      vec3 hotOrange = vec3(1.65, 0.66, 0.16);
      vec3 flareWhite = vec3(2.2, 1.65, 0.95);

      float filament = abs(o1.x * 0.52 + o2.x * 0.48) * 1.35;
      float h = clamp(plasma * 0.82 + (1.0 - clamp(filament, 0.0, 1.0)) * 0.36, 0.0, 1.4);
      col = mix(deepRed, midCrimson, smoothstep(0.08, 0.45, h));
      col = mix(col, hotOrange, smoothstep(0.45, 0.88, h));
      col = mix(col, flareWhite, smoothstep(0.88, 1.32, h));
      col *= (0.48 + 0.62 * limbDark);
      col += vec3(1.85, 0.38, 0.12) * rim * (0.85 + 0.35 * fineGranule);
    } else if (uMode == 2) {
      // Extreme UV (SDO AIA 171 Å): scorching golden-amber magnetic plasma & active loops
      vec3 darkBase = vec3(0.16, 0.06, 0.01);
      vec3 goldMid = vec3(1.15, 0.58, 0.06);
      vec3 brightGold = vec3(2.05, 1.42, 0.36);
      vec3 euvCore = vec3(2.5, 2.35, 1.85);

      float ridge = 1.0 - abs(o2.x * 0.64 + o3 * 0.36 * lod3) * 1.35;
      float loops = pow(clamp(ridge, 0.0, 1.0), 3.0) * (0.45 + 0.9 * beltMask);
      float euv = clamp(plasma * 0.65 + loops * 0.85 + faculae * 0.45, 0.0, 1.5);
      col = mix(darkBase, goldMid, smoothstep(0.08, 0.48, euv));
      col = mix(col, brightGold, smoothstep(0.48, 0.95, euv));
      col = mix(col, euvCore, smoothstep(0.95, 1.38, euv));
      col *= (0.55 + 0.52 * limbDark);
      col += vec3(1.9, 1.15, 0.28) * rim * (1.1 + 0.5 * loops);
    } else {
      // Photosphere (Visible Light): incandescent white-gold convective plasma
      vec3 umbra = vec3(0.42, 0.08, 0.01);
      vec3 orange = vec3(1.22, 0.44, 0.05);
      vec3 gold = vec3(1.78, 1.12, 0.28);
      vec3 coreWhite = vec3(2.35, 2.15, 1.62);

      col = mix(umbra, orange, smoothstep(0.06, 0.36, plasma));
      col = mix(col, gold, smoothstep(0.36, 0.76, plasma));
      col = mix(col, coreWhite, smoothstep(0.76, 1.24, plasma));
      col *= (0.46 + 0.66 * limbDark);
      col += vec3(1.65, 0.58, 0.14) * rim * (0.95 + 0.25 * fineGranule);
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

const CORONA_VERT = /* glsl */ `
  uniform float uRadius;
  varying vec3 vOffsetNorm;

  void main() {
    vOffsetNorm = position / uRadius;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const CORONA_FRAG = /* glsl */ `
  uniform vec3 uCamOffsetNorm;
  uniform float uOuterScale;
  uniform float uTime;
  uniform int uMode;

  varying vec3 vOffsetNorm;

  ${FAST_NOISE_GLSL}

  void main() {
    vec3 c = uCamOffsetNorm;
    vec3 p = vOffsetNorm;
    vec3 rayDir = normalize(p - c);

    // Closest approach of the camera ray to the Sun's center (in Sun-radius units)
    float tClosest = max(0.0, -dot(c, rayDir));
    vec3 closestPt = c + rayDir * tClosest;
    float b = length(closestPt);

    // Early-out outside the visible corona shell before evaluating streamer noise
    float radialT = clamp((b - 1.0) / max(0.05, uOuterScale - 1.0), 0.0, 1.0);
    if (radialT >= 0.995) discard;

    float baseFalloff = pow(1.0 - radialT, 3.3);
    float innerFlare = exp(-max(0.0, b - 1.0) * 7.2) * 1.15;

    // Animated 3D coronal streamers via 2 fast texture lookups
    vec3 dir = normalize(closestPt + vec3(1e-5));
    float t = uTime * 0.12;
    float streamA = vnoise(dir * 10.5 + vec3(t, -t * 0.6, t * 0.4));
    float streamB = vnoise(OCTAVE_ROT * dir * 22.0 - vec3(t * 0.8, t * 0.5, -t * 0.7));
    float streamers = 0.72 + 0.36 * streamA + 0.18 * streamB;
    float radialMask = smoothstep(1.0, 0.0, radialT);
    float corona = (baseFalloff * streamers * 0.92 + innerFlare) * radialMask;

    vec3 innerCol;
    vec3 outerCol;
    if (uMode == 1) {
      innerCol = vec3(1.85, 0.48, 0.14);
      outerCol = vec3(1.15, 0.14, 0.04);
    } else if (uMode == 2) {
      innerCol = vec3(2.0, 1.38, 0.42);
      outerCol = vec3(0.95, 0.42, 0.06);
    } else {
      innerCol = vec3(2.15, 1.55, 0.72);
      outerCol = vec3(1.45, 0.52, 0.10);
    }

    vec3 col = mix(innerCol, outerCol, smoothstep(0.0, 0.62, radialT));
    float alpha = clamp(corona, 0.0, 1.0);
    gl_FragColor = vec4(col * corona, alpha);
  }
`;

const PROMINENCE_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const PROMINENCE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uPhase;
  uniform int uMode;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float coreEdge = pow(abs(dot(N, V)), 1.35);

    // Taper smoothly into photosphere footpoints (u = 0 and u = 1)
    float archFade = sin(vUv.x * 3.14159265);
    archFade = pow(clamp(archFade, 0.0, 1.0), 0.75);

    // Flowing plasma pulses along the magnetic arch
    float flowA = 0.5 + 0.5 * sin(vUv.x * 16.0 - uTime * 1.4 + uPhase);
    float flowB = 0.5 + 0.5 * sin(vUv.x * 9.0 + uTime * 0.9 - uPhase * 1.7);
    float pulse = 0.58 + 0.42 * (flowA * 0.65 + flowB * 0.35);

    vec3 col;
    if (uMode == 1) {
      col = mix(vec3(1.5, 0.16, 0.06), vec3(2.1, 0.85, 0.35), coreEdge * flowA);
    } else if (uMode == 2) {
      col = mix(vec3(1.3, 0.65, 0.08), vec3(2.2, 1.85, 0.95), coreEdge * flowA);
    } else {
      col = mix(vec3(1.65, 0.36, 0.06), vec3(2.25, 1.45, 0.52), coreEdge * flowA);
    }

    float alpha = clamp(coreEdge * archFade * pulse * 0.88, 0.0, 1.0);
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

// Curated active-region magnetic prominence loops arching off the solar surface
const PROMINENCE_SPECS = [
  { lat1: 13, lon1: -30, lat2: 19, lon2: -18, height: 0.12, tube: 0.0085, phase: 0.0 },
  { lat1: 12, lon1: 31, lat2: 20, lon2: 43, height: 0.09, tube: 0.007, phase: 1.4 },
  { lat1: -13, lon1: 110, lat2: -5, lon2: 124, height: 0.13, tube: 0.009, phase: 2.7 },
  { lat1: -20, lon1: -120, lat2: -12, lon2: -108, height: 0.10, tube: 0.0075, phase: 4.1 },
  { lat1: 22, lon1: 162, lat2: 15, lon2: 173, height: 0.095, tube: 0.007, phase: 5.2 },
  { lat1: -10, lon1: 60, lat2: -17, lon2: 70, height: 0.08, tube: 0.0065, phase: 3.3 },
];

/**
 * Create a high-radiance radial solar glare sprite with subtle optical diffraction rays
 * so the Sun shines powerfully across the solar system from Earth, Moon, and Mars.
 */
export function createSunHaloSprite(scale) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size / 2;

  // Soft wide radiant solar bloom
  const grad = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
  grad.addColorStop(0.0, 'rgba(255, 255, 246, 1.0)');
  grad.addColorStop(0.09, 'rgba(255, 242, 200, 0.96)');
  grad.addColorStop(0.20, 'rgba(255, 204, 112, 0.62)');
  grad.addColorStop(0.38, 'rgba(255, 146, 52, 0.22)');
  grad.addColorStop(0.66, 'rgba(255, 108, 28, 0.055)');
  grad.addColorStop(1.0, 'rgba(255, 84, 16, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle horizontal & vertical starlight diffraction spikes
  ctx.save();
  ctx.translate(cx, cx);
  for (let i = 0; i < 2; i++) {
    ctx.rotate(i * Math.PI * 0.5);
    const spike = ctx.createLinearGradient(-cx, 0, cx, 0);
    spike.addColorStop(0.0, 'rgba(255, 190, 110, 0.0)');
    spike.addColorStop(0.32, 'rgba(255, 215, 145, 0.06)');
    spike.addColorStop(0.5, 'rgba(255, 250, 232, 0.34)');
    spike.addColorStop(0.68, 'rgba(255, 215, 145, 0.06)');
    spike.addColorStop(1.0, 'rgba(255, 190, 110, 0.0)');
    ctx.fillStyle = spike;
    ctx.fillRect(-cx, -3, size, 6);
  }
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    blending: THREE.AdditiveBlending,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    depthTest: true,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scale, scale, 1);
  sprite.renderOrder = 3;
  return sprite;
}

/**
 * Create the complete procedural Sun visual assembly at any world scale
 * (works identically for Pass 1 SpaceScene and Pass 2 LocalScene).
 *
 * @param {number} radius
 * @param {{ detail?: 'proxy' | 'local', includeHalo?: boolean }} [opts]
 */
export function createSunVisuals(radius, opts = {}) {
  const detail = opts.detail || 'local';
  const includeHalo = opts.includeHalo ?? false;
  const outerCoronaScale = 1.9;
  const noiseTex = getSharedNoiseTexture();

  const group = new THREE.Group();

  // 1. Animated boiling photosphere sphere (7 fast texture reads/pixel)
  const segW = detail === 'local' ? 128 : 64;
  const segH = detail === 'local' ? 96 : 48;
  const photoGeom = new THREE.SphereGeometry(radius, segW, segH);
  const photoMat = new THREE.ShaderMaterial({
    vertexShader: PHOTOSPHERE_VERT,
    fragmentShader: PHOTOSPHERE_FRAG,
    uniforms: {
      uNoiseTex: { value: noiseTex },
      uTime: { value: 0 },
      uMode: { value: 0 },
    },
  });
  const photosphere = new THREE.Mesh(photoGeom, photoMat);
  photosphere.userData.bodyId = 'sun';
  photosphere.renderOrder = 0;
  group.add(photosphere);

  // 2. Volumetric ray-impact-parameter corona shell (seamless at every distance)
  const coronaGeom = new THREE.SphereGeometry(radius * outerCoronaScale, 72, 54);
  const coronaMat = new THREE.ShaderMaterial({
    vertexShader: CORONA_VERT,
    fragmentShader: CORONA_FRAG,
    uniforms: {
      uNoiseTex: { value: noiseTex },
      uRadius: { value: radius },
      uOuterScale: { value: outerCoronaScale },
      uCamOffsetNorm: { value: new THREE.Vector3(0, 0, 5) },
      uTime: { value: 0 },
      uMode: { value: 0 },
    },
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });
  const corona = new THREE.Mesh(coronaGeom, coronaMat);
  corona.renderOrder = 2;
  group.add(corona);

  // 3. 3D glowing magnetic prominence loops arching off active regions
  const prominenceMats = [];
  const promGroup = new THREE.Group();
  const tubeSegs = detail === 'local' ? 40 : 22;
  const radialSegs = detail === 'local' ? 10 : 6;

  for (const spec of PROMINENCE_SPECS) {
    const u1 = geodeticToUnit(spec.lat1 * DEG2RAD, spec.lon1 * DEG2RAD);
    const u2 = geodeticToUnit(spec.lat2 * DEG2RAD, spec.lon2 * DEG2RAD);
    const v1 = new THREE.Vector3(u1.x, u1.y, u1.z);
    const v2 = new THREE.Vector3(u2.x, u2.y, u2.z);

    // Build graceful magnetic arch rising out of the photosphere and returning
    const mid = v1.clone().add(v2).normalize();
    const q1 = v1.clone().lerp(mid, 0.45).normalize();
    const q2 = v2.clone().lerp(mid, 0.45).normalize();

    const curve = new THREE.CatmullRomCurve3([
      v1.clone().multiplyScalar(radius * 0.985),
      q1.multiplyScalar(radius * (1.0 + spec.height * 0.72)),
      mid.clone().multiplyScalar(radius * (1.0 + spec.height)),
      q2.multiplyScalar(radius * (1.0 + spec.height * 0.72)),
      v2.clone().multiplyScalar(radius * 0.985),
    ]);

    const tubeGeom = new THREE.TubeGeometry(curve, tubeSegs, radius * spec.tube, radialSegs, false);
    const tubeMat = new THREE.ShaderMaterial({
      vertexShader: PROMINENCE_VERT,
      fragmentShader: PROMINENCE_FRAG,
      uniforms: {
        uTime: { value: 0 },
        uPhase: { value: spec.phase },
        uMode: { value: 0 },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const archMesh = new THREE.Mesh(tubeGeom, tubeMat);
    archMesh.renderOrder = 2;
    promGroup.add(archMesh);
    prominenceMats.push(tubeMat);
  }
  group.add(promGroup);

  // 4. Optional wide-angle starlight glare halo (used in Pass 1 SpaceScene)
  let haloSprite = null;
  if (includeHalo) {
    haloSprite = createSunHaloSprite(radius * 8.4);
    group.add(haloSprite);
  }

  return {
    group,
    photosphere,
    corona,
    promGroup,
    haloSprite,
    setMode(modeIndex) {
      const m = Number.isInteger(modeIndex) ? modeIndex : 0;
      photoMat.uniforms.uMode.value = m;
      coronaMat.uniforms.uMode.value = m;
      for (const mat of prominenceMats) {
        mat.uniforms.uMode.value = m;
      }
      if (haloSprite) {
        if (m === 1) haloSprite.material.color.set('#ff8855');
        else if (m === 2) haloSprite.material.color.set('#ffd470');
        else haloSprite.material.color.set('#ffffff');
      }
    },
    setWireframe(enabled) {
      photoMat.wireframe = enabled;
    },
    update(elapsedSec, camOffsetNorm) {
      photoMat.uniforms.uTime.value = elapsedSec;
      coronaMat.uniforms.uTime.value = elapsedSec;
      coronaMat.uniforms.uCamOffsetNorm.value.copy(camOffsetNorm);
      for (const mat of prominenceMats) {
        mat.uniforms.uTime.value = elapsedSec;
      }

      if (haloSprite) {
        const distRadii = camOffsetNorm.length();
        // Radiate powerfully from planetary distances; gently soften right next to the photosphere
        const farFade = THREE.MathUtils.smoothstep(distRadii, 1.5, 4.4);
        haloSprite.material.opacity = 0.24 + 0.72 * farFade;
        const dynamicScale = radius * (5.2 + 4.4 * farFade);
        haloSprite.scale.set(dynamicScale, dynamicScale, 1);
      }
    },
  };
}

/**
 * Pass 2 Local Globe adapter for the Sun, implementing the same interface as QuadtreeGlobe
 * so MultiPlanetEngine treats the Sun as a first-class flyable body.
 */
export class SunGlobe {
  /**
   * @param {import('../config/bodies.js').BodyConfig} body
   */
  constructor(body) {
    this.body = body;
    this.imageryLayerIndex = 0;
    this.visibleTileCount = 0;
    this.maxVisibleZoom = 0;

    this.visuals = createSunVisuals(body.radius, { detail: 'local', includeHalo: false });
    this.group = this.visuals.group;
    this._camNorm = new THREE.Vector3();
    this._invQuat = new THREE.Quaternion();
  }

  prewarmRoots() {}

  isRootReady() {
    return true;
  }

  setExaggeration() {}

  setSunDirection() {}

  setImageryLayer(layerIndex) {
    const layer = this.body.imageryLayers[layerIndex] || this.body.imageryLayers[0];
    this.imageryLayerIndex = layerIndex;
    this.visuals.setMode(layer?.solarMode ?? 0);
  }

  setWireframe(enabled) {
    this.visuals.setWireframe(enabled);
  }

  sampleDisplacedElevation() {
    return 0;
  }

  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {number} _viewportHeight
   * @param {number} _frameCount
   * @param {number} [elapsedSec=0]
   */
  update(camera, _viewportHeight, _frameCount, elapsedSec = 0) {
    if (this.body.orientationQuat) {
      this.group.quaternion.copy(this.body.orientationQuat);
      this._invQuat.copy(this.body.orientationQuat).invert();
      this._camNorm.copy(camera.position).applyQuaternion(this._invQuat).divideScalar(this.body.radius);
    } else {
      this._camNorm.copy(camera.position).divideScalar(this.body.radius);
    }
    this.visuals.update(elapsedSec, this._camNorm);
  }
}
