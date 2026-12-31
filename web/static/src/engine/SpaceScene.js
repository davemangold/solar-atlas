import * as THREE from 'three';
import { BODIES, SPACE_SCALE } from '../config/bodies.js';
import {
  geodeticToUnit,
  latToMercatorY,
  MAX_MERCATOR_LAT_RAD,
  sub64,
} from '../math/float64.js';
import { createAtmosphereMesh } from './Atmosphere.js';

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
function createStarfield(count = 3600, radius = 22000) {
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

/** Soft radial Sun glow sprite rendered far along the Sun direction vector. */
function createSunSprite() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size / 2;
  const grad = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
  grad.addColorStop(0.0, 'rgba(255, 254, 245, 1.0)');
  grad.addColorStop(0.11, 'rgba(255, 244, 210, 0.96)');
  grad.addColorStop(0.28, 'rgba(255, 206, 130, 0.36)');
  grad.addColorStop(0.55, 'rgba(255, 165, 90, 0.08)');
  grad.addColorStop(1.0, 'rgba(255, 140, 60, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(2200, 2200, 1);
  sprite.frustumCulled = false;
  sprite.renderOrder = -5;
  return sprite;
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
 * Pass 1 Scene: Floating-origin Space Scene containing stars, Sun, transfer guide arcs,
 * and lightweight distant proxy spheres for every planet.
 */
export class SpaceScene {
  /**
   * @param {THREE.Vector3} sunDir
   */
  constructor(sunDir) {
    this.scene = new THREE.Scene();
    this.sunDir = sunDir.clone().normalize();

    this.camera = new THREE.PerspectiveCamera(48, 1, 0.02, 50000);
    this.camera.position.set(0, 0, 0);

    // Lighting matches Pass 2 identically so proxy <-> local swap has zero brightness seam
    this.ambientLight = new THREE.AmbientLight('#92add4', 0.44);
    this.scene.add(this.ambientLight);

    this.sunLight = new THREE.DirectionalLight('#fff8ee', 1.9);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(1000);
    this.scene.add(this.sunLight);

    // Starfield & distant Sun
    this.stars = createStarfield();
    this.scene.add(this.stars);

    this.sunSprite = createSunSprite();
    this.sunSprite.position.copy(this.sunDir).multiplyScalar(18000);
    this.scene.add(this.sunSprite);

    // Guide arcs group (shifted relative to cameraWorldPos64 every frame)
    this.guidesGroup = new THREE.Group();
    this.scene.add(this.guidesGroup);
    this._buildGuideArcs();

    /** @type {Map<string, { config: any, group: THREE.Group, mesh: THREE.Mesh, atmosphere: THREE.Mesh, material: THREE.MeshLambertMaterial }>} */
    this.proxies = new Map();
    this._buildProxies();
  }

  _buildGuideArcs() {
    const earth = BODIES.find((b) => b.id === 'earth');
    if (!earth) return;

    for (const body of BODIES) {
      if (body.id === 'earth') continue;
      const p0 = new THREE.Vector3(
        earth.position64.x * SPACE_SCALE,
        earth.position64.y * SPACE_SCALE,
        earth.position64.z * SPACE_SCALE
      );
      const p1 = new THREE.Vector3(
        body.position64.x * SPACE_SCALE,
        body.position64.y * SPACE_SCALE,
        body.position64.z * SPACE_SCALE
      );

      // Gentle elevated bezier transfer arc between Earth and each body
      const mid = p0.clone().lerp(p1, 0.5);
      const span = p0.distanceTo(p1);
      mid.y += span * 0.12;

      const curve = new THREE.QuadraticBezierCurve3(p0, mid, p1);
      const pts = curve.getPoints(72);
      const geom = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: body.swatch,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
      });
      const line = new THREE.Line(geom, mat);
      this.guidesGroup.add(line);
    }
  }

  _buildProxies() {
    for (const body of BODIES) {
      const group = new THREE.Group();
      const scaledRadius = body.radius * SPACE_SCALE;

      const geom = createGeodeticSphereGeometry(scaledRadius, 64, 40);
      const mat = new THREE.MeshLambertMaterial({
        color: new THREE.Color(body.fallbackColor),
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.userData.bodyId = body.id;
      group.add(mesh);

      const atmosphere = createAtmosphereMesh(scaledRadius, body.atmosphere, this.sunDir);
      group.add(atmosphere);

      this.scene.add(group);
      this.proxies.set(body.id, { config: body, group, mesh, atmosphere, material: mat });

      // Stitch proxy texture asynchronously from the exact same root tiles used in Pass 2
      this.refreshProxyTexture(body.id, body.imageryLayers[0]);
    }
  }

  /**
   * Build a 1024x512 equirectangular texture stitched directly from the planet's live root tiles
   * so Pass 1 and Pass 2 match seamlessly in color, contrast, and geographic alignment.
   *
   * @param {string} bodyId
   * @param {{ url: (z: number, x: number, y: number) => string }} layer
   */
  async refreshProxyTexture(bodyId, layer) {
    const entry = this.proxies.get(bodyId);
    if (!entry) return;
    const body = entry.config;

    try {
      const outW = 1024;
      const outH = 512;
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');

      if (body.projection === 'equirectangular') {
        // NASA Trek z=1 has 4 columns x 2 rows = 1024x512 native!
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
        // Web Mercator z=1 has 2x2 tiles -> stitch to 512x512 then reproject rows to Equirectangular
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

  /** @param {THREE.Vector3} dir */
  setSunDirection(dir) {
    this.sunDir.copy(dir).normalize();
    this.sunLight.position.copy(this.sunDir).multiplyScalar(1000);
    this.sunSprite.position.copy(this.sunDir).multiplyScalar(18000);
    for (const entry of this.proxies.values()) {
      entry.atmosphere.material.uniforms.uSunDir.value.copy(this.sunDir);
    }
  }

  /** @param {boolean} visible */
  setGuidesVisible(visible) {
    this.guidesGroup.visible = visible;
  }

  /**
   * Sync Pass 1 floating-origin positions every frame.
   *
   * @param {{ x: number, y: number, z: number }} cameraWorldPos64
   * @param {THREE.Quaternion} cameraQuat
   * @param {number} aspect
   * @param {string} activeBodyId
   * @param {boolean} hideActiveProxy  // true once active planet's Pass 2 root tiles are ready
   */
  update(cameraWorldPos64, cameraQuat, aspect, activeBodyId, hideActiveProxy) {
    if (this.camera.aspect !== aspect) {
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(0, 0, 0);
    this.camera.quaternion.copy(cameraQuat);

    // Shift guide arcs into floating-origin frame
    this.guidesGroup.position.set(
      -cameraWorldPos64.x * SPACE_SCALE,
      -cameraWorldPos64.y * SPACE_SCALE,
      -cameraWorldPos64.z * SPACE_SCALE
    );

    for (const [id, entry] of this.proxies) {
      const rel = sub64(entry.config.position64, cameraWorldPos64);
      entry.group.position.set(
        rel.x * SPACE_SCALE,
        rel.y * SPACE_SCALE,
        rel.z * SPACE_SCALE
      );

      const distMeters = Math.hypot(rel.x, rel.y, rel.z);
      const altRatio = (distMeters - entry.config.radius) / entry.config.radius;
      entry.atmosphere.material.uniforms.uAltRatio.value = Math.max(0.06, altRatio);

      const isActive = id === activeBodyId;
      entry.group.visible = !(isActive && hideActiveProxy);
    }
  }

  /**
   * Raycast against distant (visible) planet proxy spheres for click-to-fly.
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
