import * as THREE from 'three';

// Deterministic smooth 3D trig-hash noise for sculpting realistic cratered/bilobed comet nuclei
function hash3(x, y, z, seed) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed * 19.19) * 43758.5453;
  return s - Math.floor(s);
}

function ridgeNoise(nx, ny, nz, seed) {
  let acc = 0;
  let amp = 0.5;
  let freq = 1.6;
  for (let i = 0; i < 4; i++) {
    const n =
      Math.sin(nx * freq * 2.1 + seed + i * 1.7) *
      Math.cos(ny * freq * 1.9 - seed * 0.7 + i * 2.3) *
      Math.sin(nz * freq * 2.3 + seed * 1.3 - i * 1.1);
    acc += n * amp;
    freq *= 2.05;
    amp *= 0.52;
  }
  return acc;
}

/**
 * Build a sculpted irregular 3D comet nucleus mesh with vertex colors representing
 * dark carbonaceous crust, rocky cliffs, and bright exposed water-ice sublimation vents.
 *
 * @param {number} radius
 * @param {'peanut' | 'bilobed' | 'cratered'} shape
 * @param {number} [seed=1]
 * @param {number} [detail=4]
 */
export function createCometNucleusGeometry(radius, shape = 'peanut', seed = 1, detail = 4) {
  const geom = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geom.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  // Pre-seed a few realistic impact craters on the nucleus
  const craters = [];
  for (let i = 0; i < 9; i++) {
    const theta = hash3(i, 1, 2, seed) * Math.PI * 2;
    const u = hash3(i, 3, 4, seed) * 2 - 1;
    const s = Math.sqrt(Math.max(0, 1 - u * u));
    craters.push({
      x: s * Math.cos(theta),
      y: u,
      z: s * Math.sin(theta),
      rad: 0.24 + hash3(i, 5, 6, seed) * 0.28,
      depth: 0.08 + hash3(i, 7, 8, seed) * 0.1,
    });
  }

  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    let sx = 1.0;
    let sy = 1.0;
    let sz = 1.0;
    let scale = 1.0;

    if (shape === 'bilobed') {
      // ESA Rosetta 67P/Churyumov–Gerasimenko bilobed "rubber duck" contact binary
      sx = 1.48;
      sy = 0.88;
      sz = 0.94;
      const neckPinch = Math.exp(-Math.pow((nx - 0.12) * 3.4, 2.0));
      const headOffset = nx > 0.12 ? 0.82 : 1.04;
      scale *= headOffset * (1.0 - 0.56 * neckPinch);
    } else if (shape === 'peanut') {
      // 1P/Halley elongated dark peanut (Giotto / Vega 15 x 8 x 8 km proportions)
      sx = 1.58;
      sy = 0.82;
      sz = 0.86;
      const waist = Math.exp(-Math.pow(nx * 2.6, 2.0));
      scale *= 1.0 - 0.24 * waist;
    } else {
      // Hale–Bopp rugged irregular active nucleus
      sx = 1.24;
      sy = 0.92;
      sz = 1.05;
    }

    const rough = ridgeNoise(nx, ny, nz, seed) * 0.16;
    let craterDelta = 0;
    for (const c of craters) {
      const d = Math.acos(Math.max(-1, Math.min(1, nx * c.x + ny * c.y + nz * c.z)));
      if (d < c.rad) {
        const t = d / c.rad;
        const bowl = (1 - t * t) * c.depth;
        const rim = Math.exp(-Math.pow((t - 0.88) * 9.0, 2.0)) * c.depth * 0.35;
        craterDelta += rim - bowl;
      }
    }

    const rScale = Math.max(0.32, scale + rough + craterDelta);
    pos.setXYZ(i, nx * radius * sx * rScale, ny * radius * sy * rScale, nz * radius * sz * rScale);

    // Dark carbonaceous surface with occasional pale icy sublimation fissures
    const icePatch = Math.max(0, ridgeNoise(nx * 2.4, ny * 2.4, nz * 2.4, seed + 11.3) - 0.26);
    const shade = 0.20 + Math.max(0, rough * 0.75 + craterDelta * 0.8);
    colors[i * 3] = Math.min(1, shade * 1.02 + icePatch * 0.85);
    colors[i * 3 + 1] = Math.min(1, shade * 1.04 + icePatch * 1.05);
    colors[i * 3 + 2] = Math.min(1, shade * 1.08 + icePatch * 1.25);
  }

  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.computeVertexNormals();
  return geom;
}

const TAIL_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const TAIL_FRAG = /* glsl */ `
  uniform vec3 uColorHead;
  uniform vec3 uColorTip;
  uniform float uTime;
  uniform float uIntensity;
  uniform float uSpeed;

  varying vec2 vUv;

  void main() {
    // vUv.x = 0 at coma head -> 1 at distant tail tip; vUv.y = 0..1 across width
    float along = vUv.x;
    float across = abs(vUv.y - 0.5) * 2.0;

    // Taper smoothly right at coma head, flare along length, fade gracefully to tip
    float headFade = smoothstep(0.0, 0.002, along);
    float lengthFade = pow(1.0 - along, 1.75);
    float widthProfile = exp(-across * across * (3.6 - 1.5 * along));

    // Streaming solar-wind plasma/dust filaments flowing away from the nucleus
    float waveA = 0.5 + 0.5 * sin(along * 18.0 - uTime * uSpeed + across * 3.0);
    float waveB = 0.5 + 0.5 * sin(along * 9.0 - uTime * (uSpeed * 0.65) - vUv.y * 8.0);
    float streak = 0.72 + 0.28 * (waveA * 0.6 + waveB * 0.4);

    float alpha = headFade * lengthFade * widthProfile * streak * uIntensity;
    if (alpha < 0.002) {
      gl_FragColor = vec4(0.0);
      return;
    }

    vec3 col = mix(uColorHead, uColorTip, smoothstep(0.0, 0.85, along));
    gl_FragColor = vec4(col * alpha, clamp(alpha, 0.0, 1.0));
  }
`;

/** Create a crossed-plane (2 orthogonal ribbons) volumetric comet tail mesh pointing along +Z. */
function createTailPlumeMesh(length, headWidth, tipWidth, headColor, tipColor, speed) {
  const segX = 24;
  const positions = [];
  const uvs = [];
  const indices = [];

  // Build two perpendicular ribbons (XZ and YZ) so the tail looks volumetric from every 3D angle
  for (let plane = 0; plane < 2; plane++) {
    const baseVert = positions.length / 3;
    for (let i = 0; i <= segX; i++) {
      const t = i / segX;
      const z = t * length;
      const halfW = (headWidth + (tipWidth - headWidth) * Math.pow(t, 0.82)) * 0.5;
      if (plane === 0) {
        positions.push(-halfW, 0, z, halfW, 0, z);
      } else {
        positions.push(0, -halfW, z, 0, halfW, z);
      }
      uvs.push(t, 0, t, 1);

      if (i < segX) {
        const a = baseVert + i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);

  const mat = new THREE.ShaderMaterial({
    vertexShader: TAIL_VERT,
    fragmentShader: TAIL_FRAG,
    uniforms: {
      uColorHead: { value: new THREE.Color(headColor) },
      uColorTip: { value: new THREE.Color(tipColor) },
      uTime: { value: 0 },
      uIntensity: { value: 0.55 },
      uSpeed: { value: speed },
    },
    side: THREE.DoubleSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return mesh;
}

let _comaTex = null;
function getComaTexture() {
  if (_comaTex) return _comaTex;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size / 2;
  const grad = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
  grad.addColorStop(0.0, 'rgba(235, 252, 255, 1.0)');
  grad.addColorStop(0.16, 'rgba(165, 232, 255, 0.72)');
  grad.addColorStop(0.42, 'rgba(110, 198, 245, 0.24)');
  grad.addColorStop(0.75, 'rgba(90, 165, 225, 0.05)');
  grad.addColorStop(1.0, 'rgba(70, 130, 210, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  _comaTex = new THREE.CanvasTexture(canvas);
  _comaTex.colorSpace = THREE.SRGBColorSpace;
  return _comaTex;
}

const _zForward = new THREE.Vector3(0, 0, 1);
const _tmpDir = new THREE.Vector3();
const _tmpDustDir = new THREE.Vector3();

/**
 * Create the Pass 1 SpaceScene comet visual assembly: glowing coma + dynamic twin
 * anti-sunward cyan ion tail and golden swept dust tail that brighten near perihelion.
 *
 * @param {any} body
 * @param {number} spaceScale
 */
export function createCometSpaceVisuals(body, spaceScale) {
  const cfg = body.cometVisual || {};
  const group = new THREE.Group();

  // True physical scale so Pass 1 matches Pass 2 1:1 (distant picking uses SpaceScene's beacon fallback)
  const coreRadius = body.radius * spaceScale;
  const coreGeom = createCometNucleusGeometry(coreRadius, cfg.shape || 'peanut', cfg.seed || 1, 2);
  const coreMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const coreMesh = new THREE.Mesh(coreGeom, coreMat);
  coreMesh.userData.bodyId = body.id;
  group.add(coreMesh);

  // Luminous coma sprite
  const comaBaseScale = (cfg.comaRadiusKm || 14000) * 0.002; // SpaceScene units
  const comaMat = new THREE.SpriteMaterial({
    map: getComaTexture(),
    color: new THREE.Color(cfg.comaColor || '#b8f0ff'),
    blending: THREE.AdditiveBlending,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    depthTest: true,
  });
  const comaSprite = new THREE.Sprite(comaMat);
  comaSprite.scale.set(comaBaseScale, comaBaseScale, 1);
  comaSprite.renderOrder = 4;
  group.add(comaSprite);

  // Twin dynamic tails anchored cleanly at the coma core (narrow headWidth prevents mid-range walls)
  const ionLen = (cfg.ionTailKm || 260000) * 0.001;
  const dustLen = (cfg.dustTailKm || 195000) * 0.001;

  const ionTail = createTailPlumeMesh(
    ionLen,
    comaBaseScale * 0.008,
    comaBaseScale * 0.68,
    cfg.ionColor || '#70dcff',
    '#2a66ff',
    2.8
  );
  const dustTail = createTailPlumeMesh(
    dustLen,
    comaBaseScale * 0.014,
    comaBaseScale * 1.35,
    cfg.dustColor || '#ffe8b8',
    '#c78c48',
    1.25
  );
  group.add(ionTail);
  group.add(dustTail);

  const handoffMeters = Math.max(body.radius * (body.localPassRadiusFactor || 22), 250_000);
  const localComaSpaceScale = body.radius * 8.5 * spaceScale;
  const minIonLenScale = Math.min(1, (body.radius * 42 * spaceScale) / Math.max(1e-4, ionLen));
  const minDustLenScale = Math.min(1, (body.radius * 32 * spaceScale) / Math.max(1e-4, dustLen));
  const minWidthScale = Math.min(1, (body.radius * 11 * spaceScale) / Math.max(1e-4, comaBaseScale * 0.68));

  return {
    group,
    mesh: coreMesh,
    comaSprite,
    ionTail,
    dustTail,
    /**
     * Orient tails strictly anti-sunward / trailing orbital velocity and scale smoothly by
     * both solar proximity and camera distance (exact 1:1 continuity at Pass 2 -> Pass 1
     * handoff, preventing full-screen coma whiteout and keeping tails anchored to the nucleus).
     */
    update(elapsedSec, antiSunDir, antiVelDir, sunDistMeters, camDistMeters) {
      // Solar insolation activity: blazes dramatically at perihelion, softens toward aphelion
      const refDist = 900_000_000; // ~Mars orbit reference
      const activity = THREE.MathUtils.clamp(
        Math.pow(refDist / Math.max(sunDistMeters, 240_000_000), 1.25),
        0.18,
        1.45
      );

      // Smoothly grow tails from exact Pass 2 local plume scale at handoff up to full Solar System tails
      const distNorm = THREE.MathUtils.clamp(
        (camDistMeters - handoffMeters) / 55_000_000,
        0,
        1
      );
      const widthScale = THREE.MathUtils.lerp(minWidthScale, 1.0, Math.pow(distNorm, 0.8));
      const ionLenScale = THREE.MathUtils.lerp(
        minIonLenScale,
        0.42 + 0.78 * activity,
        Math.pow(distNorm, 0.65)
      );
      const dustLenScale = THREE.MathUtils.lerp(
        minDustLenScale,
        0.38 + 0.72 * activity,
        Math.pow(distNorm, 0.65)
      );
      const intensityBlend = THREE.MathUtils.smoothstep(camDistMeters, handoffMeters, 40_000_000);

      // Ion tail points strictly anti-sunward
      _tmpDir.copy(antiSunDir).normalize();
      ionTail.quaternion.setFromUnitVectors(_zForward, _tmpDir);
      ionTail.scale.set(widthScale, widthScale, ionLenScale);
      ionTail.material.uniforms.uTime.value = elapsedSec;
      ionTail.material.uniforms.uIntensity.value = THREE.MathUtils.lerp(
        0.36,
        0.22 + 0.56 * activity,
        intensityBlend
      );

      // Dust tail sweeps smoothly between anti-sunward and anti-velocity orbital wake
      _tmpDustDir.copy(_tmpDir).multiplyScalar(0.76);
      if (antiVelDir && antiVelDir.lengthSq() > 1e-6) {
        _tmpDustDir.addScaledVector(antiVelDir, 0.34);
      }
      _tmpDustDir.normalize();
      dustTail.quaternion.setFromUnitVectors(_zForward, _tmpDustDir);
      dustTail.scale.set(widthScale, widthScale, dustLenScale);
      dustTail.material.uniforms.uTime.value = elapsedSec;
      dustTail.material.uniforms.uIntensity.value = THREE.MathUtils.lerp(
        0.24,
        0.16 + 0.40 * activity,
        intensityBlend
      );

      // Match Pass 2 localComa 1:1 at handoff, then cap angular diameter <= 34% of camera distance
      // so the coma NEVER washes out the screen at intermediate altitudes!
      const fullComaScale = comaBaseScale * (0.65 + 0.65 * activity);
      const handoffGrow = THREE.MathUtils.smoothstep(
        camDistMeters,
        handoffMeters,
        handoffMeters * 6
      );
      const distCappedComa = Math.max(
        localComaSpaceScale,
        THREE.MathUtils.lerp(localComaSpaceScale, camDistMeters * spaceScale * 0.34, handoffGrow)
      );
      const comaScale = Math.min(fullComaScale, distCappedComa);
      comaSprite.scale.set(comaScale, comaScale, 1);

      // Keep coma opacity airy at intermediate ranges, reaching full radiance once well outside coma
      const fullOpacity = 0.28 + 0.62 * Math.min(1, activity);
      const outsideMix = THREE.MathUtils.smoothstep(
        camDistMeters * spaceScale,
        fullComaScale * 0.8,
        fullComaScale * 2.6
      );
      comaMat.opacity = THREE.MathUtils.lerp(0.30, fullOpacity, outsideMix);
    },
  };
}

/**
 * Pass 2 Local Globe adapter for Comets: renders the true-scale sculpted 3D irregular
 * nucleus + subtle outgassing coma haze + faint local ion/dust plume extending into space.
 */
export class CometGlobe {
  /**
   * @param {any} body
   */
  constructor(body) {
    this.body = body;
    this.imageryLayerIndex = 0;
    this.visibleTileCount = 0;
    this.maxVisibleZoom = 0;

    const cfg = body.cometVisual || {};
    this.group = new THREE.Group();

    // Nucleus rotates with body.orientationQuat while tails remain aligned to solar wind!
    this.nucleusGroup = new THREE.Group();
    const geom = createCometNucleusGeometry(body.radius, cfg.shape || 'peanut', cfg.seed || 1, 5);
    this.nucleusMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.04,
    });
    this.nucleusMesh = new THREE.Mesh(geom, this.nucleusMat);
    this.nucleusGroup.add(this.nucleusMesh);
    this.group.add(this.nucleusGroup);

    // Subtle enveloping coma glow around the close-up nucleus
    const comaMat = new THREE.SpriteMaterial({
      map: getComaTexture(),
      color: new THREE.Color(cfg.comaColor || '#b8f0ff'),
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: 0.3,
      depthWrite: false,
      depthTest: true,
    });
    this.localComa = new THREE.Sprite(comaMat);
    this.localComa.scale.set(body.radius * 8.5, body.radius * 8.5, 1);
    this.localComa.renderOrder = 2;
    this.group.add(this.localComa);

    // Close-range streaming ion & dust plumes extending out from the coma
    this.localIonTail = createTailPlumeMesh(
      body.radius * 42,
      body.radius * 1.9,
      body.radius * 11,
      cfg.ionColor || '#70dcff',
      '#2a66ff',
      2.6
    );
    this.localDustTail = createTailPlumeMesh(
      body.radius * 32,
      body.radius * 2.8,
      body.radius * 18,
      cfg.dustColor || '#ffe8b8',
      '#c78c48',
      1.2
    );
    this.group.add(this.localIonTail);
    this.group.add(this.localDustTail);

    this._antiSun = new THREE.Vector3(0, 0, 1);
  }

  prewarmRoots() {}

  isRootReady() {
    return true;
  }

  setExaggeration() {}

  setSunDirection(sunDir) {
    // sunDir points comet -> Sun; anti-sunward tail points opposite!
    this._antiSun.copy(sunDir).negate().normalize();
  }

  setImageryLayer(layerIndex) {
    this.imageryLayerIndex = layerIndex;
    const isComaBoost = layerIndex === 1;
    this.localComa.material.opacity = isComaBoost ? 0.56 : 0.30;
    this.localIonTail.material.uniforms.uIntensity.value = isComaBoost ? 0.62 : 0.36;
    this.localDustTail.material.uniforms.uIntensity.value = isComaBoost ? 0.44 : 0.24;
  }

  setWireframe(enabled) {
    this.nucleusMat.wireframe = enabled;
  }

  sampleDisplacedElevation() {
    return this.body.radius * 0.45;
  }

  update(_camera, _viewportHeight, _frameCount, elapsedSec = 0) {
    if (this.body.orientationQuat) {
      this.nucleusGroup.quaternion.copy(this.body.orientationQuat);
    }
    this.localIonTail.quaternion.setFromUnitVectors(_zForward, this._antiSun);
    this.localIonTail.material.uniforms.uTime.value = elapsedSec;

    _tmpDustDir.copy(this._antiSun).multiplyScalar(0.78);
    if (this.body.velocityDir64) {
      const v = this.body.velocityDir64;
      _tmpDustDir.x -= v.x * 0.34;
      _tmpDustDir.y -= v.y * 0.34;
      _tmpDustDir.z -= v.z * 0.34;
    }
    _tmpDustDir.normalize();
    this.localDustTail.quaternion.setFromUnitVectors(_zForward, _tmpDustDir);
    this.localDustTail.material.uniforms.uTime.value = elapsedSec;
  }
}
