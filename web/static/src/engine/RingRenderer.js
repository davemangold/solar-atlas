import * as THREE from 'three';

const RING_VERT = /* glsl */ `
  uniform float uPlanetRadius;
  varying vec2 vUv;
  varying vec3 vLocalNormPos;

  void main() {
    vUv = uv;
    vLocalNormPos = position / uPlanetRadius;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const RING_FRAG = /* glsl */ `
  uniform sampler2D uRingTex;
  uniform int uHasTex;
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform vec3 uSunDirLocal;
  uniform float uAmbient;

  varying vec2 vUv;
  varying vec3 vLocalNormPos;

  void main() {
    vec4 texCol;
    if (uHasTex == 1) {
      texCol = texture2D(uRingTex, vec2(vUv.x, 0.5));
      texCol.a *= uOpacity;
    } else {
      // Procedural fine icy ring bands for Uranus & Neptune
      float r = vUv.x;
      float bands =
        exp(-pow((r - 0.14) * 32.0, 2.0)) * 0.25 +
        exp(-pow((r - 0.34) * 26.0, 2.0)) * 0.42 +
        exp(-pow((r - 0.52) * 38.0, 2.0)) * 0.35 +
        exp(-pow((r - 0.72) * 22.0, 2.0)) * 0.55 +
        exp(-pow((r - 0.88) * 18.0, 2.0)) * 0.88;
      float fine = 0.78 + 0.22 * sin(r * 130.0);
      float edgeFade = smoothstep(0.0, 0.06, r) * smoothstep(1.0, 0.92, r);
      texCol = vec4(uColor * fine, clamp(bands * edgeFade * uOpacity, 0.0, 1.0));
    }

    if (texCol.a < 0.01) discard;

    // Analytical planet shadow cast onto the ring plane in planet-local normalized space
    vec3 sunDir = normalize(uSunDirLocal);
    float proj = dot(vLocalNormPos, sunDir);
    float shadow = 1.0;
    if (proj < 0.0) {
      vec3 perp = vLocalNormPos - sunDir * proj;
      float d = length(perp);
      shadow = smoothstep(0.96, 1.04, d);
    }

    // Subtle sunlit ring illumination + shadow umbra + gentle ambient fill
    float lit = mix(max(0.06, uAmbient * 0.34), 1.85, shadow);
    vec3 finalCol = texCol.rgb * vec3(1.08, 1.04, 0.98) * lit;
    gl_FragColor = vec4(finalCol, texCol.a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** @type {Map<string, THREE.Texture>} */
const _ringTexCache = new Map();

function loadRingTexture(url) {
  if (_ringTexCache.has(url)) return _ringTexCache.get(url);
  const loader = new THREE.TextureLoader();
  const tex = loader.load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  _ringTexCache.set(url, tex);
  return tex;
}

// 1x1 dummy white texture for procedural rings without a texture URL
let _dummyTex = null;
function getDummyTexture() {
  if (_dummyTex) return _dummyTex;
  _dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
  _dummyTex.needsUpdate = true;
  return _dummyTex;
}

/**
 * Create a radial-UV equatorial ring mesh in the XZ plane with real planet-shadow casting.
 * Works identically in Pass 1 (space-scale proxy) and Pass 2 (meter-scale local planet).
 *
 * @param {number} planetRadius
 * @param {{ innerScale: number, outerScale: number, texture?: string, color?: string, opacity?: number }} cfg
 * @param {THREE.Vector3} sunDirLocal
 */
export function createPlanetaryRingMesh(planetRadius, cfg, sunDirLocal) {
  const innerR = planetRadius * cfg.innerScale;
  const outerR = planetRadius * cfg.outerScale;
  const segments = 160;

  const positions = new Float32Array((segments + 1) * 2 * 3);
  const uvs = new Float32Array((segments + 1) * 2 * 2);
  const indices = [];

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const angle = t * Math.PI * 2;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    // Inner vertex
    const vi = i * 2;
    positions[vi * 3] = cosA * innerR;
    positions[vi * 3 + 1] = 0;
    positions[vi * 3 + 2] = sinA * innerR;
    uvs[vi * 2] = 0;
    uvs[vi * 2 + 1] = t;

    // Outer vertex
    const vo = vi + 1;
    positions[vo * 3] = cosA * outerR;
    positions[vo * 3 + 1] = 0;
    positions[vo * 3 + 2] = sinA * outerR;
    uvs[vo * 2] = 1;
    uvs[vo * 2 + 1] = t;

    if (i < segments) {
      const a = vi;
      const b = vo;
      const c = vi + 2;
      const d = vi + 3;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);

  const hasTex = Boolean(cfg.texture);
  const tex = hasTex ? loadRingTexture(cfg.texture) : getDummyTexture();

  const mat = new THREE.ShaderMaterial({
    vertexShader: RING_VERT,
    fragmentShader: RING_FRAG,
    uniforms: {
      uRingTex: { value: tex },
      uHasTex: { value: hasTex ? 1 : 0 },
      uColor: { value: new THREE.Color(cfg.color || '#d8ccb8') },
      uOpacity: { value: cfg.opacity ?? 0.92 },
      uPlanetRadius: { value: planetRadius },
      uSunDirLocal: { value: sunDirLocal.clone().normalize() },
      uAmbient: { value: 0.44 },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 1;
  return mesh;
}
