import * as THREE from 'three';
import { BODIES, BODY_MAP, SPACE_SCALE } from '../config/bodies.js';
import {
  geodeticToUnit,
  latToMercatorY,
  MAX_MERCATOR_LAT_RAD,
  normalize64,
  sub64,
} from '../math/float64.js';
import { computeEccentricAnomaly, sampleOrbitPath64 } from '../math/orbits.js';
import { createAtmosphereMesh } from './Atmosphere.js';
import { createSunVisuals } from './SunRenderer.js';

const ORIGIN_64 = { x: 0, y: 0, z: 0 };

/**
 * Build a sphere geometry whose vertex positions and UVs strictly obey our canonical
 * geodeticToUnit(lat, lon) mapping so Pass 1 proxies match Pass 2 tiled globes
 * down to the exact pixel and longitude.
 *
 * u = 0 -> lon = -180°, u = 1 -> lon = +180°
 * v = 1 -> lat = +90°N, v = 0 -> lat = -90°S
 */
function createGeodeticSphereGeometry(radius, lonSegs = 64, latSegs = 40) {
  const cols = lonSegs + 1;
  const rows = latSegs + 1;
  const positions = new Float32Array(cols * rows * 3);
  const normals = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices = [];

  let vi = 0;
  let ui = 0;
  for (let iy = 0; iy <= latSegs; iy++) {
    const vFrac = iy / latSegs; // 0 = North, 1 = South
    const lat = Math.PI * 0.5 - vFrac * Math.PI;
    for (let ix = 0; ix <= lonSegs; ix++) {
      const uFrac = ix / lonSegs;
      const lon = -Math.PI + uFrac * Math.PI * 2;
      const n = geodeticToUnit(lat, lon);
      positions[vi] = n.x * radius;
      positions[vi + 1] = n.y * radius;
      positions[vi + 2] = n.z * radius;
      normals[vi] = n.x;
      normals[vi + 1] = n.y;
      normals[vi + 2] = n.z;
      vi += 3;

      uvs[ui] = uFrac;
      uvs[ui + 1] = 1 - vFrac;
      ui += 2;
    }
  }

  for (let iy = 0; iy < latSegs; iy++) {
    for (let ix = 0; ix < lonSegs; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      // Outward CCW winding: South x East = Outward
      indices.push(a, c, b, b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/** Procedural multi-magnitude starfield centered on the camera. */
function createStarfield(count = 4200, radius = 48000) {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  // Deterministic LCG so starfield stays stable across reloads
  let seed = 42197;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  const palette = [
    new THREE.Color('#cfe4ff'),
    new THREE.Color('#ffffff'),
    new THREE.Color('#fff5e4'),
    new THREE.Color('#ffdcb8'),
    new THREE.Color('#b8d4ff'),
  ];

  for (let i = 0; i < count; i++) {
    const u = rand() * 2 - 1;
    const phi = rand() * Math.PI * 2;
    const sqrt1u2 = Math.sqrt(1 - u * u);
    const r = radius * (0.85 + rand() * 0.25);

    positions[i * 3] = r * sqrt1u2 * Math.cos(phi);
    positions[i * 3 + 1] = r * u;
    positions[i * 3 + 2] = r * sqrt1u2 * Math.sin(phi);

    const tint = palette[Math.floor(rand() * palette.length)];
    const brightness = 0.28 + Math.pow(rand(), 2.6) * 0.72;
    colors[i * 3] = tint.r * brightness;
    colors[i * 3 + 1] = tint.g * brightness;
    colors[i * 3 + 2] = tint.b * brightness;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 1.85,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });

  const points = new THREE.Points(geom, mat);
  points.frustumCulled = false;
  points.renderOrder = -10;
  return points;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}

/**
 * Pass 1 Scene: Floating-origin heliocentric Space Scene containing the starfield,
 * physical Sun light, true 3D Keplerian orbital paths, the radiant Sun body, and
 * lightweight distant proxy spheres for every planet and moon.
 */
export class SpaceScene {
  constructor() {
    this.scene = new THREE.Scene();

    // Wide far plane (90,000 units = 90M km) easily encompasses Neptune & future God's-eye view
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 90000);
    this.camera.position.set(0, 0, 0);

    // Ambient + physical zero-decay PointLight centered at the Sun's live position so every
    // planet/moon proxy is illuminated from the true Sun direction with exact Pass 2 parity
    this.ambientLight = new THREE.AmbientLight('#92add4', 0.44);
    this.scene.add(this.ambientLight);

    this.sunLight = new THREE.PointLight('#fff8ee', 1.9, 0, 0);
    this.scene.add(this.sunLight);

    // Starfield centered on floating-origin camera
    this.stars = createStarfield();
    this.scene.add(this.stars);

    // True 3D Keplerian orbital paths (each anchored to its parent body's position64)
    this.orbitsGroup = new THREE.Group();
    this.scene.add(this.orbitsGroup);
    /** @type {Array<{ body: any, parentId: string, line: THREE.LineLoop, samples: any[], baseColor: THREE.Color }>} */
    this.orbitEntries = [];
    this._buildOrbitPaths();

    /** @type {Map<string, any>} */
    this.proxies = new Map();
    this._sunCamNorm = new THREE.Vector3();
    this._tmpSunDir = new THREE.Vector3();
    this._buildProxies();
  }

  _sunDirectionForBody(body) {
    const sunPos = BODY_MAP.sun ? BODY_MAP.sun.position64 : ORIGIN_64;
    const toSun = normalize64(sub64(sunPos, body.position64));
    return this._tmpSunDir.set(toSun.x, toSun.y, toSun.z);
  }

  _buildOrbitPaths() {
    const segments = 360;

    for (const body of BODIES) {
      if (!body.orbit) continue;

      const samples = sampleOrbitPath64(body.orbit, segments);
      const positions = new Float32Array(segments * 3);
      const colors = new Float32Array(segments * 3);

      for (let i = 0; i < segments; i++) {
        positions[i * 3] = samples[i].x * SPACE_SCALE;
        positions[i * 3 + 1] = samples[i].y * SPACE_SCALE;
        positions[i * 3 + 2] = samples[i].z * SPACE_SCALE;
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));

      const baseColor = new THREE.Color(body.orbitVisual?.color || body.swatch);
      const mat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: body.orbitVisual?.opacity ?? 0.45,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });

      const line = new THREE.LineLoop(geom, mat);
      line.frustumCulled = false;
      line.renderOrder = -2;
      this.orbitsGroup.add(line);

      const entry = {
        body,
        parentId: body.orbit.parentId,
        line,
        samples,
        baseColor,
      };
      this._shadeOrbitColors(entry, 0);
      this.orbitEntries.push(entry);
    }
  }

  /**
   * Shade closed orbital ring vertices with a subtle luminous prograde trail brightening
   * behind the body's current orbital anomaly so orbital direction and plane read clearly.
   */
  _shadeOrbitColors(entry, simDays) {
    const currentE = computeEccentricAnomaly(entry.body.orbit, simDays);
    const colorAttr = entry.line.geometry.getAttribute('color');
    const arr = colorAttr.array;
    const { r, g, b } = entry.baseColor;
    const twoPi = Math.PI * 2;

    for (let i = 0; i < entry.samples.length; i++) {
      const e = entry.samples[i].eccentricAnomaly;
      // Positive angular lag behind the body along its prograde orbital motion
      const lag = ((currentE - e) % twoPi + twoPi) % twoPi;
      const trail = Math.exp(-lag * 1.45);
      const lead = Math.exp(-(twoPi - lag) * 7.5);
      const intensity = Math.min(1.0, 0.34 + 0.66 * Math.max(trail, lead * 0.72));

      arr[i * 3] = r * intensity;
      arr[i * 3 + 1] = g * intensity;
      arr[i * 3 + 2] = b * intensity;
    }
    colorAttr.needsUpdate = true;
  }

  _buildProxies() {
    for (const body of BODIES) {
      const scaledRadius = body.radius * SPACE_SCALE;

      if (body.type === 'star') {
        const sunVisuals = createSunVisuals(scaledRadius, {
          detail: 'proxy',
          includeHalo: true,
        });
        sunVisuals.photosphere.userData.bodyId = body.id;
        this.scene.add(sunVisuals.group);
        this.proxies.set(body.id, {
          config: body,
          isStar: true,
          group: sunVisuals.group,
          mesh: sunVisuals.photosphere,
          sunVisuals,
          atmosphere: null,
          material: null,
        });
        continue;
      }

      const group = new THREE.Group();
      const geom = createGeodeticSphereGeometry(scaledRadius, 64, 40);
      const mat = new THREE.MeshLambertMaterial({
        color: new THREE.Color(body.fallbackColor),
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.userData.bodyId = body.id;
      group.add(mesh);

      let atmosphere = null;
      if (body.atmosphere) {
        const sunDir = this._sunDirectionForBody(body);
        atmosphere = createAtmosphereMesh(scaledRadius, body.atmosphere, sunDir);
        group.add(atmosphere);
      }

      this.scene.add(group);
      this.proxies.set(body.id, {
        config: body,
        isStar: false,
        group,
        mesh,
        sunVisuals: null,
        atmosphere,
        material: mat,
      });

      // Stitch proxy texture asynchronously from the exact same root tiles used in Pass 2
      if (body.imageryLayers && body.imageryLayers[0]?.url) {
        this.refreshProxyTexture(body.id, body.imageryLayers[0]);
      }
    }
  }

  /**
   * Build a 1024x512 equirectangular texture stitched directly from the planet's live root tiles
   * so Pass 1 and Pass 2 match seamlessly in color, contrast, and geographic alignment.
   *
   * @param {string} bodyId
   * @param {{ url?: (z: number, x: number, y: number) => string }} layer
   */
  async refreshProxyTexture(bodyId, layer) {
    const entry = this.proxies.get(bodyId);
    if (!entry || entry.isStar || !layer?.url) return;
    const body = entry.config;

    try {
      const outW = 1024;
      const outH = 512;
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');

      if (body.projection === 'equirectangular') {
        const z = body.proxyZoom;
        const cols = 1 << (z + 1);
        const rows = 1 << z;
        const tw = outW / cols;
        const th = outH / rows;
        const tasks = [];
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < cols; x++) {
            tasks.push(
              loadImage(layer.url(z, x, y)).then((img) => {
                ctx.drawImage(img, x * tw, y * th, tw, th);
              })
            );
          }
        }
        await Promise.all(tasks);
      } else {
        const z = body.proxyZoom;
        const n = 1 << z;
        const mercCanvas = document.createElement('canvas');
        const mercSize = n * 256;
        mercCanvas.width = mercSize;
        mercCanvas.height = mercSize;
        const mCtx = mercCanvas.getContext('2d');

        const tasks = [];
        for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
            tasks.push(
              loadImage(layer.url(z, x, y)).then((img) => {
                mCtx.drawImage(img, x * 256, y * 256, 256, 256);
              })
            );
          }
        }
        await Promise.all(tasks);

        // Reproject Mercator -> Equirectangular scanline-by-scanline
        for (let py = 0; py < outH; py++) {
          const lat = Math.PI * 0.5 - ((py + 0.5) / outH) * Math.PI;
          if (lat > MAX_MERCATOR_LAT_RAD && body.polarCaps) {
            ctx.fillStyle = body.polarCaps.northColor;
            ctx.fillRect(0, py, outW, 1);
          } else if (lat < -MAX_MERCATOR_LAT_RAD && body.polarCaps) {
            ctx.fillStyle = body.polarCaps.southColor;
            ctx.fillRect(0, py, outW, 1);
          } else {
            const ty = latToMercatorY(lat);
            const srcY = Math.max(0, Math.min(mercSize - 1, ty * (mercSize - 1)));
            ctx.drawImage(mercCanvas, 0, srcY, mercSize, 1, 0, py, outW, 1);
          }
        }
      }

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;

      if (entry.material.map) {
        entry.material.map.dispose();
      }
      entry.material.color.set('#ffffff');
      entry.material.map = tex;
      entry.material.needsUpdate = true;
    } catch {
      // Keep clean fallback color if offline/blocked
    }
  }

  /** Switch procedural spectral mode on the Pass 1 Sun proxy. */
  setSunMode(modeIndex) {
    const sunEntry = this.proxies.get('sun');
    if (sunEntry?.sunVisuals) {
      sunEntry.sunVisuals.setMode(modeIndex);
    }
  }

  /** Sync Pass 1 ambient fill intensity with Pass 2. */
  setAmbientIntensity(intensity) {
    this.ambientLight.intensity = intensity;
  }

  /** Toggle 3D Keplerian orbital paths. */
  setOrbitsVisible(visible) {
    this.orbitsGroup.visible = visible;
  }

  /** @param {boolean} visible */
  setGuidesVisible(visible) {
    this.setOrbitsVisible(visible);
  }

  /** Refresh orbital trail vertex shading when simulation epoch changes. */
  refreshOrbitTrails(simDays) {
    for (const entry of this.orbitEntries) {
      this._shadeOrbitColors(entry, simDays);
    }
  }

  /**
   * Sync Pass 1 floating-origin positions every frame.
   *
   * @param {{ x: number, y: number, z: number }} cameraWorldPos64
   * @param {THREE.Quaternion} cameraQuat
   * @param {number} aspect
   * @param {string} activeBodyId
   * @param {boolean} hideActiveProxy  // true once active body's Pass 2 is ready
   * @param {number} [elapsedSec=0]
   */
  update(cameraWorldPos64, cameraQuat, aspect, activeBodyId, hideActiveProxy, elapsedSec = 0) {
    if (this.camera.aspect !== aspect) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(0, 0, 0);
    this.camera.quaternion.copy(cameraQuat);

    // Keep physical PointLight locked to the Sun's floating-origin coordinates
    const sunPos64 = BODY_MAP.sun ? BODY_MAP.sun.position64 : ORIGIN_64;
    const sunRel = sub64(sunPos64, cameraWorldPos64);
    this.sunLight.position.set(
      sunRel.x * SPACE_SCALE,
      sunRel.y * SPACE_SCALE,
      sunRel.z * SPACE_SCALE
    );

    // Position each closed orbital ring relative to its parent body (Sun for planets, Earth for Moon)
    for (const orbitEntry of this.orbitEntries) {
      const parentPos64 = BODY_MAP[orbitEntry.parentId]?.position64 || ORIGIN_64;
      const rel = sub64(parentPos64, cameraWorldPos64);
      orbitEntry.line.position.set(
        rel.x * SPACE_SCALE,
        rel.y * SPACE_SCALE,
        rel.z * SPACE_SCALE
      );
    }

    for (const [id, entry] of this.proxies) {
      const rel = sub64(entry.config.position64, cameraWorldPos64);
      entry.group.position.set(
        rel.x * SPACE_SCALE,
        rel.y * SPACE_SCALE,
        rel.z * SPACE_SCALE
      );

      if (entry.isStar && entry.sunVisuals) {
        // Camera offset from Sun center normalized in Sun radii
        this._sunCamNorm.set(
          -rel.x / entry.config.radius,
          -rel.y / entry.config.radius,
          -rel.z / entry.config.radius
        );
        entry.sunVisuals.update(elapsedSec, this._sunCamNorm);
      } else if (entry.atmosphere) {
        const distMeters = Math.hypot(rel.x, rel.y, rel.z);
        const altRatio = (distMeters - entry.config.radius) / entry.config.radius;
        entry.atmosphere.material.uniforms.uAltRatio.value = Math.max(0.06, altRatio);
        entry.atmosphere.material.uniforms.uSunDir.value.copy(
          this._sunDirectionForBody(entry.config)
        );
      }

      const isActive = id === activeBodyId;
      entry.group.visible = !(isActive && hideActiveProxy);
    }
  }

  /**
   * Raycast against distant (visible) body spheres (Sun, planets, moons) for click-to-fly.
   * @param {THREE.Vector2} ndc
   * @param {string} activeBodyId
   * @returns {string | null}
   */
  pickDistantBody(ndc, activeBodyId) {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);

    const targets = [];
    for (const [id, entry] of this.proxies) {
      if (id !== activeBodyId && entry.group.visible) {
        targets.push(entry.mesh);
      }
    }
    const hits = raycaster.intersectObjects(targets, false);
    if (hits.length > 0) {
      return hits[0].object.userData.bodyId || null;
    }
    return null;
  }
}
