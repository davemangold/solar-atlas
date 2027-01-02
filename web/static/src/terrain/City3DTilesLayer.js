import * as THREE from 'three';
import { GLTFLoader } from '../../vendor/GLTFLoader.js';
import { DRACOLoader } from '../../vendor/DRACOLoader.js';
import { geodeticENU, geodeticToCartesian } from '../math/float64.js';

const WGS84_A = 6378137.0;
const WGS84_F = 1.0 / 298.257223563;
const WGS84_E2 = WGS84_F * (2.0 - WGS84_F);

// Strict streaming & GPU memory guardrails to prevent browser VRAM exhaustion in dense cities
const MAX_CONCURRENT_TILE_FETCHES = 2;
const MAX_LOADED_CITY_TILES = 68;
const MAX_CITY_GPU_BYTES = 140 * 1024 * 1024; // 140 MB hard GPU texture + geometry cap

// Radius-bounded SSE refinement parameters tuned for Project PLATEAU's subtree-height errors
const EFFECTIVE_ERROR_RADIUS_SCALE = 0.12;
const SSE_REFINE_THRESHOLD = 56;
const ALTITUDE_ACTIVE_LIMIT_METERS = 28_000;

// 3-tier adaptive texture resolution cap (eliminates 89-179 MB 4096x8192 WebGL atlases)
const TEX_DIM_HERO = 1024; // Close foreground leaf tiles (< 650 m)
const TEX_DIM_MID = 512; // Surrounding neighborhood (< 1,800 m)
const TEX_DIM_FAR = 256; // Distant skyline coarse LOD (>= 1,800 m)
const HERO_TEX_DIST_METERS = 650;
const MID_TEX_DIST_METERS = 1_800;

const GLTF_WRAP_MAP = {
  33071: THREE.ClampToEdgeWrapping,
  33648: THREE.MirroredRepeatWrapping,
  10497: THREE.RepeatWrapping,
};

const GLTF_FILTER_MAP = {
  9728: THREE.NearestFilter,
  9729: THREE.LinearFilter,
  9984: THREE.NearestMipmapNearestFilter,
  9985: THREE.LinearMipmapNearestFilter,
  9986: THREE.NearestMipmapLinearFilter,
  9987: THREE.LinearMipmapLinearFilter,
};

/**
 * Parse pixel dimensions directly from a WebP container header (VP8 / VP8L / VP8X)
 * without decoding the image, allowing zero-spike resized createImageBitmap decoding.
 *
 * @param {Uint8Array} bytes
 * @returns {{ width: number, height: number } | null}
 */
export function parseWebpDimensions(bytes) {
  if (!bytes || bytes.length < 30) return null;
  // 'RIFF' ... 'WEBP'
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }

  const c0 = bytes[12];
  const c1 = bytes[13];
  const c2 = bytes[14];
  const c3 = bytes[15];

  // 'VP8X' extended format
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // 'VP8 ' simple lossy format (3-byte frame tag + 0x9d 0x01 0x2a start code)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    return null;
  }

  // 'VP8L' simple lossless format (signature 0x2f at byte 20)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (bytes[20] === 0x2f) {
      const bits =
        bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | ((bytes[24] << 24) >>> 0);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    return null;
  }

  return null;
}

/**
 * Compute adaptive texture cap for a tile based on camera distance and LOD depth.
 *
 * @param {number} distMeters
 * @param {boolean} isLeaf
 */
export function selectAdaptiveTextureDim(distMeters, isLeaf) {
  if (isLeaf && distMeters < HERO_TEX_DIST_METERS) return TEX_DIM_HERO;
  if (distMeters < MID_TEX_DIST_METERS) return TEX_DIM_MID;
  return TEX_DIM_FAR;
}

function estimateBytesForTexDim(maxTexDim) {
  if (maxTexDim >= TEX_DIM_HERO) return 6 * 1024 * 1024;
  if (maxTexDim >= TEX_DIM_MID) return Math.round(1.8 * 1024 * 1024);
  return Math.round(0.6 * 1024 * 1024);
}

// Per-parse max texture cap captured synchronously inside GLTFLoader.parse() plugin creation
let _pendingMaxTexDim = TEX_DIM_MID;

/**
 * Custom GLTFLoader EXT_texture_webp extension that decodes embedded WebP atlases directly
 * at a bounded adaptive resolution via createImageBitmap(blob, { resizeWidth, resizeHeight }),
 * avoiding 89-179 MB full-size 4096x8192 allocations in both CPU RAM and WebGL VRAM.
 */
class AdaptiveWebPTextureExtension {
  constructor(parser, maxTexDim) {
    this.parser = parser;
    this.name = 'EXT_texture_webp';
    this.maxTexDim = maxTexDim;
    this._cache = new Map();
  }

  loadTexture(textureIndex) {
    const parser = this.parser;
    const json = parser.json;
    const textureDef = json.textures?.[textureIndex];
    const ext = textureDef?.extensions?.[this.name];
    if (!ext) return null;

    const sourceIndex = ext.source;
    const sourceDef = json.images?.[sourceIndex];
    if (!sourceDef || sourceDef.bufferView === undefined || typeof createImageBitmap !== 'function') {
      return parser.loadTextureImage(textureIndex, sourceIndex, parser.textureLoader);
    }

    const cacheKey = `${sourceIndex}:${textureDef.sampler ?? 'd'}`;
    if (this._cache.has(cacheKey)) {
      return this._cache.get(cacheKey);
    }

    const maxTexDim = this.maxTexDim;
    const promise = parser
      .getDependency('bufferView', sourceDef.bufferView)
      .then((bufferView) => {
        const bytes = new Uint8Array(bufferView);
        const dims = parseWebpDimensions(bytes);
        const blob = new Blob([bufferView], { type: sourceDef.mimeType || 'image/webp' });

        if (dims && Math.max(dims.width, dims.height) > maxTexDim) {
          const scale = maxTexDim / Math.max(dims.width, dims.height);
          const resizeWidth = Math.max(1, Math.round(dims.width * scale));
          const resizeHeight = Math.max(1, Math.round(dims.height * scale));
          return createImageBitmap(blob, {
            resizeWidth,
            resizeHeight,
            resizeQuality: 'medium',
          }).catch(() => createImageBitmap(blob));
        }

        return createImageBitmap(blob);
      })
      .then((bitmap) => {
        const texture = new THREE.Texture(bitmap);
        texture.flipY = false;
        texture.name = textureDef.name || sourceDef.name || '';

        const sampler = (json.samplers && json.samplers[textureDef.sampler]) || {};
        texture.magFilter = GLTF_FILTER_MAP[sampler.magFilter] || THREE.LinearFilter;
        texture.minFilter = GLTF_FILTER_MAP[sampler.minFilter] || THREE.LinearMipmapLinearFilter;
        texture.wrapS = GLTF_WRAP_MAP[sampler.wrapS] || THREE.RepeatWrapping;
        texture.wrapT = GLTF_WRAP_MAP[sampler.wrapT] || THREE.RepeatWrapping;
        texture.generateMipmaps =
          texture.minFilter !== THREE.NearestFilter && texture.minFilter !== THREE.LinearFilter;
        texture.needsUpdate = true;

        parser.associations.set(texture, { textures: textureIndex });
        return texture;
      })
      .catch(() => parser.loadTextureImage(textureIndex, sourceIndex, parser.textureLoader));

    this._cache.set(cacheKey, promise);
    return promise;
  }
}

// Shared GLTFLoader + Draco WASM decoder instance across all 3D city datasets
let _sharedGltfLoader = null;
function getSharedGltfLoader() {
  if (_sharedGltfLoader) return _sharedGltfLoader;

  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('./vendor/draco/');
  dracoLoader.setDecoderConfig({ type: 'wasm' });
  dracoLoader.setWorkerLimit(2);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);
  // Register CESIUM_RTC so GLTFLoader accepts tiles listing it in extensionsRequired
  gltfLoader.register(() => ({ name: 'CESIUM_RTC' }));
  // Override built-in EXT_texture_webp with adaptive decode-time downscaling
  gltfLoader.register((parser) => new AdaptiveWebPTextureExtension(parser, _pendingMaxTexDim));

  _sharedGltfLoader = gltfLoader;
  return _sharedGltfLoader;
}

/**
 * Safety fallback downscaler for any non-WebP texture (or browsers without createImageBitmap resize)
 * that still exceeds `maxTexDim` prior to WebGL upload.
 */
function downscaleTextureIfNeeded(tex, maxTexDim) {
  const img = tex?.image;
  if (!img) return;
  const w = img.width || img.naturalWidth || 0;
  const h = img.height || img.naturalHeight || 0;
  if (w <= maxTexDim && h <= maxTexDim) return;

  const scale = maxTexDim / Math.max(w, h);
  const nw = Math.max(1, Math.round(w * scale));
  const nh = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = nw;
  canvas.height = nh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.drawImage(img, 0, 0, nw, nh);
  if (typeof img.close === 'function') {
    try {
      img.close();
    } catch {
      // Ignore already closed ImageBitmap
    }
  }
  tex.image = canvas;
  tex.needsUpdate = true;
}

/**
 * Estimate total GPU memory footprint (textures + mipmaps + geometry buffers) of an Object3D.
 */
function estimateObjectGpuBytes(root) {
  let bytes = 0;
  const seenGeom = new Set();
  const seenTex = new Set();

  root.traverse((obj) => {
    if (!obj.isMesh) return;
    if (obj.geometry && !seenGeom.has(obj.geometry)) {
      seenGeom.add(obj.geometry);
      for (const attr of Object.values(obj.geometry.attributes)) {
        if (attr?.array?.byteLength) bytes += attr.array.byteLength;
      }
      if (obj.geometry.index?.array?.byteLength) {
        bytes += obj.geometry.index.array.byteLength;
      }
    }
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!mat) continue;
      for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.emissiveMap]) {
        if (!tex || seenTex.has(tex)) continue;
        seenTex.add(tex);
        const img = tex.image;
        const w = img?.width || img?.naturalWidth || 0;
        const h = img?.height || img?.naturalHeight || 0;
        if (w > 0 && h > 0) {
          bytes += Math.ceil(w * h * 4 * (tex.generateMipmaps ? 1.334 : 1.0));
        }
      }
    }
  });
  return bytes;
}

/**
 * Convert WGS84 ECEF (meters, Z-up) to WGS84 geodetic { latRad, lonRad, heightMeters } in Float64.
 */
export function ecefToWgs84Geodetic(x, y, z) {
  const lonRad = Math.atan2(y, x);
  const p = Math.hypot(x, y);
  let latRad = Math.atan2(z, p * (1.0 - WGS84_E2));
  for (let i = 0; i < 6; i++) {
    const sinLat = Math.sin(latRad);
    const N = WGS84_A / Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);
    latRad = Math.atan2(z + WGS84_E2 * N * sinLat, p);
  }
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const N = WGS84_A / Math.sqrt(1.0 - WGS84_E2 * sinLat * sinLat);
  const heightMeters =
    Math.abs(cosLat) > 1e-8
      ? p / cosLat - N
      : Math.abs(z) / Math.abs(sinLat) - N * (1.0 - WGS84_E2);
  return { latRad, lonRad, heightMeters };
}

/**
 * Compute exact rigid rotation quaternion mapping a glTF Y-up .b3dm tile anchored at
 * WGS84 (latRad, lonRad) into Solar Atlas's spherical Earth-local Y-up frame.
 *
 * Composition (all right-handed, det = +1):
 *   R = M_enu_to_atlas * M_ecef_to_enu * R_gltfY_to_ecefZ
 * where R_gltfY_to_ecefZ maps (x, y, z) -> (x, -z, y).
 */
export function computeTileOrientationQuat(latRad, lonRad) {
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const sinLon = Math.sin(lonRad);
  const cosLon = Math.cos(lonRad);

  // WGS84 ECEF local East, North, Up unit vectors
  const eE = [-sinLon, cosLon, 0];
  const nE = [-sinLat * cosLon, -sinLat * sinLon, cosLat];
  const uE = [cosLat * cosLon, cosLat * sinLon, sinLat];

  // Solar Atlas spherical local East, North, Up unit vectors
  const { east: eA, north: nA, up: uA } = geodeticENU(latRad, lonRad);

  // Transform glTF basis vectors through R_gltfY_to_ecefZ -> M_ecef_to_enu -> M_enu_to_atlas:
  //   glTF +X -> ECEF (1, 0, 0)
  //   glTF +Y -> ECEF (0, 0, 1)
  //   glTF +Z -> ECEF (0, -1, 0)
  const mapEcefDir = (ex, ey, ez) => {
    const e = eE[0] * ex + eE[1] * ey + eE[2] * ez;
    const n = nE[0] * ex + nE[1] * ey + nE[2] * ez;
    const u = uE[0] * ex + uE[1] * ey + uE[2] * ez;
    return new THREE.Vector3(
      eA.x * e + nA.x * n + uA.x * u,
      eA.y * e + nA.y * n + uA.y * u,
      eA.z * e + nA.z * n + uA.z * u
    );
  };

  const colX = mapEcefDir(1, 0, 0);
  const colY = mapEcefDir(0, 0, 1);
  const colZ = mapEcefDir(0, -1, 0);

  const m = new THREE.Matrix4().makeBasis(colX, colY, colZ);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/**
 * Compute a conservative bounding sphere in Solar Atlas Earth-local coordinates
 * from a 3D Tiles boundingVolume.region = [westRad, southRad, eastRad, northRad, minH, maxH].
 */
function regionToAtlasSphere(region, earthRadius, geoidOffset) {
  const [west, south, east, north, minH, maxH] = region;
  const midLat = (south + north) * 0.5;
  const midLon = (west + east) * 0.5;
  const midOrtho = (minH + maxH) * 0.5 - geoidOffset;
  const c = geodeticToCartesian(midLat, midLon, earthRadius + midOrtho);

  const rLow = earthRadius + (minH - geoidOffset);
  const rHigh = earthRadius + (maxH - geoidOffset);
  const lats = [south, north];
  const lons = [west, east];
  const radii = [rLow, rHigh];

  let maxR = 25;
  for (const lat of lats) {
    for (const lon of lons) {
      for (const r of radii) {
        const pt = geodeticToCartesian(lat, lon, r);
        const d = Math.hypot(pt.x - c.x, pt.y - c.y, pt.z - c.z);
        if (d > maxR) maxR = d;
      }
    }
  }

  return new THREE.Sphere(new THREE.Vector3(c.x, c.y, c.z), maxR);
}

/**
 * Parse an OGC 3D Tiles .b3dm (or raw .glb) binary tile buffer, extracting its embedded
 * glTF 2.0 binary payload and CESIUM_RTC / RTC_CENTER ECEF origin.
 */
function unpackB3dm(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(
    view.getUint8(0),
    view.getUint8(1),
    view.getUint8(2),
    view.getUint8(3)
  );

  let glbBuffer = buffer;
  let rtcCenter = null;

  if (magic === 'b3dm') {
    const ftJsonLen = view.getUint32(12, true);
    const ftBinLen = view.getUint32(16, true);
    const btJsonLen = view.getUint32(20, true);
    const btBinLen = view.getUint32(24, true);

    if (ftJsonLen > 0) {
      try {
        const ftText = new TextDecoder().decode(new Uint8Array(buffer, 28, ftJsonLen));
        const ft = JSON.parse(ftText);
        if (Array.isArray(ft.RTC_CENTER) && ft.RTC_CENTER.length === 3) {
          rtcCenter = ft.RTC_CENTER;
        }
      } catch {
        // Fallback to glTF CESIUM_RTC below
      }
    }

    const glbOffset = 28 + ftJsonLen + ftBinLen + btJsonLen + btBinLen;
    glbBuffer = buffer.slice(glbOffset);
  }

  // Extract CESIUM_RTC.center from GLB JSON chunk if not present in b3dm Feature Table
  if (!rtcCenter && glbBuffer.byteLength >= 20) {
    const gView = new DataView(glbBuffer);
    const gMagic = gView.getUint32(0, true);
    if (gMagic === 0x46546c67) {
      // 'glTF'
      const chunk0Len = gView.getUint32(12, true);
      const chunk0Type = gView.getUint32(16, true);
      if (chunk0Type === 0x4e4f534a && 20 + chunk0Len <= glbBuffer.byteLength) {
        try {
          const gltfJson = JSON.parse(
            new TextDecoder().decode(new Uint8Array(glbBuffer, 20, chunk0Len))
          );
          const c = gltfJson.extensions?.CESIUM_RTC?.center;
          if (Array.isArray(c) && c.length === 3) {
            rtcCenter = c;
          }
        } catch {
          // Ignore malformed chunk JSON
        }
      }
    }
  }

  return { glbBuffer, rtcCenter };
}

function resolveTileUri(baseUrl, uri) {
  if (/^https?:\/\//i.test(uri)) return uri;
  const dir = baseUrl.slice(0, baseUrl.lastIndexOf('/') + 1);
  return dir + uri.replace(/^\.\//, '');
}

/**
 * Deterministically free GPU geometries, WebGL textures, materials, and CPU ImageBitmaps.
 */
function disposeObject3D(root) {
  const closedBitmaps = new Set();
  const disposedTex = new Set();
  const disposedMat = new Set();
  const disposedGeom = new Set();

  root.traverse((obj) => {
    if (!obj.isMesh) return;
    if (obj.geometry && !disposedGeom.has(obj.geometry)) {
      disposedGeom.add(obj.geometry);
      obj.geometry.dispose();
    }
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m || disposedMat.has(m)) continue;
      disposedMat.add(m);
      for (const tex of [m.map, m.normalMap, m.roughnessMap, m.emissiveMap]) {
        if (!tex || disposedTex.has(tex)) continue;
        disposedTex.add(tex);
        if (tex.image && typeof tex.image.close === 'function' && !closedBitmaps.has(tex.image)) {
          closedBitmaps.add(tex.image);
          try {
            tex.image.close();
          } catch {
            // Already closed
          }
        }
        tex.dispose();
      }
      m.dispose();
    }
  });
}

/**
 * Streaming OGC 3D Tiles layer for textured urban buildings (e.g., Tokyo Project PLATEAU)
 * mounted directly inside a planet's body-fixed QuadtreeGlobe group.
 *
 * Features:
 *  - Zero network or CPU overhead away from covered cities (dormant > 28 km altitude)
 *  - 3-tier adaptive decode-time WebP downscaling (1024px hero / 512px mid / 256px skyline)
 *  - Hard GPU byte budget (140 MB) + hard tile cap (68 tiles) enforced before every fetch
 *  - Radius-bounded SSE traversal skipping throwaway intermediate parent downloads
 *  - Deterministic ImageBitmap + WebGL disposal preventing tab VRAM crashes
 */
export class City3DTilesLayer {
  /**
   * @param {any} body
   * @param {Array<any>} datasets
   * @param {(latRad: number, lonRad: number) => number} sampleBaseElevation
   */
  constructor(body, datasets, sampleBaseElevation) {
    this.body = body;
    this.sampleBaseElevation = sampleBaseElevation;
    this.enabled = true;
    this.wireframe = false;
    this.exaggeration = 1.0;

    this.group = new THREE.Group();
    this.visibleTileCount = 0;

    // Local zenith sky/ground bounce light (fades in only below 24 km near a 3D city so
    // skyscraper facades and roofs keep crisp 3D architectural relief even on Earth's night side)
    this._cityHemiLight = new THREE.HemisphereLight('#cfe3ff', '#26344a', 0);
    this.group.add(this._cityHemiLight);

    // Concurrency-limited priority queue & strict GPU memory accounting
    this._activeFetches = 0;
    this._inflightGpuBytes = 0;
    this._totalGpuBytes = 0;
    this._frameCount = 0;
    this._generation = 1;
    /** @type {Array<{ node: any, ward: any, priority: number, maxTexDim: number, estBytes: number, frameQueued: number }>} */
    this._fetchQueue = [];
    /** @type {Set<any>} */
    this._loadedTiles = new Set();

    // Precompute bounding spheres for each dataset and ward
    this.datasets = datasets.map((ds) => ({
      ...ds,
      sphere: regionToAtlasSphere(ds.region, body.radius, ds.geoidOffsetMeters),
      wards: ds.wards.map((w) => ({
        ...w,
        geoidOffset: ds.geoidOffsetMeters,
        activationDist: ds.wardActivationDistMeters || 6_500,
        sphere: regionToAtlasSphere(w.region, body.radius, ds.geoidOffsetMeters),
        state: 'unloaded', // 'unloaded' | 'loading' | 'ready' | 'error'
        root: null,
      })),
    }));
  }

  /** Immediately dispose all loaded city tiles and clear queued downloads. */
  purge() {
    this._generation++;
    for (const job of this._fetchQueue) {
      if (job.node._state === 'queued') job.node._state = 'unloaded';
    }
    this._fetchQueue.length = 0;
    for (const node of Array.from(this._loadedTiles)) {
      this._evictNode(node);
    }
    this._totalGpuBytes = 0;
    this.visibleTileCount = 0;
    this._cityHemiLight.intensity = 0;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this.group.visible = this.enabled;
    if (!this.enabled) {
      this.purge();
    }
  }

  setWireframe(enabled) {
    this.wireframe = Boolean(enabled);
    for (const node of this._loadedTiles) {
      if (!node._meshRoot) continue;
      node._meshRoot.traverse((obj) => {
        if (obj.isMesh && obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            m.wireframe = this.wireframe;
          }
        }
      });
    }
  }

  setExaggeration(value) {
    if (value === this.exaggeration) return;
    this.exaggeration = value;
    for (const node of this._loadedTiles) {
      this._updateTileVerticalPosition(node);
    }
  }

  _updateTileVerticalPosition(node) {
    if (!node._meshRoot || !node._placement) return;
    const { latRad, lonRad, orthoHeight } = node._placement;
    let reliefShift = 0;
    if (Math.abs(this.exaggeration - 1.0) > 1e-3 && this.sampleBaseElevation) {
      const baseGround = Math.max(0, this.sampleBaseElevation(latRad, lonRad));
      reliefShift = (this.exaggeration - 1.0) * baseGround;
    }
    const pos = geodeticToCartesian(latRad, lonRad, this.body.radius + orthoHeight + reliefShift);
    node._meshRoot.position.set(pos.x, pos.y, pos.z);
  }

  /**
   * Update 3D Tiles LOD traversal, visibility, lazy ward loading, and bounded GPU eviction.
   *
   * @param {THREE.Vector3} camLocal    // Camera position in body-fixed Earth coordinates
   * @param {THREE.Frustum} frustum     // Camera frustum in body-fixed Earth coordinates
   * @param {number} viewportHeight
   * @param {number} tanHalfFov
   * @param {number} frameCount
   */
  update(camLocal, frustum, viewportHeight, tanHalfFov, frameCount) {
    this._frameCount = frameCount;
    this.visibleTileCount = 0;

    if (!this.enabled) {
      this._cityHemiLight.intensity = 0;
      this.group.visible = false;
      return;
    }

    // Fast altitude gate: completely dormant and purged when orbiting above 28 km
    const camAlt = camLocal.length() - this.body.radius;
    if (camAlt > ALTITUDE_ACTIVE_LIMIT_METERS) {
      this._cityHemiLight.intensity = 0;
      this.group.visible = false;
      if (this._fetchQueue.length > 0 || this._loadedTiles.size > 0) {
        this.purge();
      }
      return;
    }

    this.group.visible = true;

    // Reset per-frame render flags and refresh live distance for eviction ranking
    for (const node of this._loadedTiles) {
      if (node._meshRoot) node._meshRoot.visible = false;
      node._rendered = false;
      node._lastDist = Math.max(1, camLocal.distanceTo(node.sphere.center) - node.sphere.radius);
    }

    // Rebuild fresh frame-accurate target queue from scratch (drops stale/off-screen requests cleanly)
    for (const job of this._fetchQueue) {
      if (job.node._state === 'queued') job.node._state = 'unloaded';
    }
    this._fetchQueue.length = 0;

    let nearestDs = null;
    let nearestDist = Infinity;

    for (const ds of this.datasets) {
      const distDs = Math.max(0, camLocal.distanceTo(ds.sphere.center) - ds.sphere.radius);
      if (distDs < nearestDist) {
        nearestDist = distDs;
        nearestDs = ds;
      }
      if (distDs > ds.activationDistMeters) continue;
      if (!frustum.intersectsSphere(ds.sphere)) continue;

      for (const ward of ds.wards) {
        const distWard = Math.max(0, camLocal.distanceTo(ward.sphere.center) - ward.sphere.radius);
        if (distWard > ward.activationDist) continue;
        if (!frustum.intersectsSphere(ward.sphere)) continue;

        if (ward.state === 'unloaded') {
          this._loadWardTileset(ward);
          continue;
        }
        if (ward.state !== 'ready' || !ward.root) continue;

        this._traverseNode(
          ward.root,
          ward,
          camLocal,
          frustum,
          viewportHeight,
          tanHalfFov,
          frameCount
        );
      }
    }

    // Smoothly fade in local zenith sky/ground fill when close to a 3D city
    if (nearestDs && camAlt < 24_000 && nearestDist < 18_000) {
      this._cityHemiLight.position.copy(nearestDs.sphere.center).normalize();
      const tAlt = Math.max(0, Math.min(1, (24_000 - camAlt) / 18_000));
      const tDist = Math.max(0, Math.min(1, (18_000 - nearestDist) / 14_000));
      this._cityHemiLight.intensity = 0.34 * tAlt * tDist;
    } else {
      this._cityHemiLight.intensity = 0;
    }

    if (this._fetchQueue.length > 0) {
      this._drainFetchQueue();
    }

    // Periodic cleanup of off-screen & replaced-parent tiles so VRAM shrinks promptly when panning away
    if (frameCount % 30 === 0 && this._loadedTiles.size > 0) {
      this._evictStaleTiles(frameCount);
    }
  }

  _loadWardTileset(ward) {
    ward.state = 'loading';
    fetch(ward.url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json) => {
        ward.root = this._prepareTreeNode(json.root, ward, json.root?.refine || 'REPLACE');
        ward.state = 'ready';
      })
      .catch(() => {
        ward.state = 'error';
      });
  }

  _prepareTreeNode(rawNode, ward, inheritedRefine) {
    const refine = rawNode.refine || inheritedRefine;
    const region = rawNode.boundingVolume?.region || ward.region;
    const content = rawNode.content || (rawNode.contents ? rawNode.contents[0] : null);
    const uri = content?.uri || content?.url || null;
    const sphere = regionToAtlasSphere(region, this.body.radius, ward.geoidOffset);
    const hasChildren = Array.isArray(rawNode.children) && rawNode.children.length > 0;

    const node = {
      region,
      sphere,
      geometricError: rawNode.geometricError ?? 0,
      effectiveError: Math.min(
        rawNode.geometricError ?? 0,
        sphere.radius * EFFECTIVE_ERROR_RADIUS_SCALE
      ),
      refine,
      uri,
      isLeaf: !hasChildren,
      children: null,
      _state: uri ? 'unloaded' : 'empty', // 'empty' | 'unloaded' | 'queued' | 'loading' | 'ready' | 'error'
      _meshRoot: null,
      _placement: null,
      _gpuBytes: 0,
      _lastUsedFrame: 0,
      _lastDist: Infinity,
      _rendered: false,
    };

    if (hasChildren) {
      node.children = rawNode.children.map((ch) => this._prepareTreeNode(ch, ward, refine));
    }
    return node;
  }

  /**
   * Traverse a ward's 3D Tiles tree using radius-bounded SSE.
   * Returns true if this subtree is fully covered by currently-rendered ready meshes.
   */
  _traverseNode(node, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount) {
    const dist = Math.max(1, camLocal.distanceTo(node.sphere.center) - node.sphere.radius);
    if (dist > ward.activationDist) return true;
    if (!frustum.intersectsSphere(node.sphere)) return true;

    node._lastDist = dist;

    const sse = (node.effectiveError * viewportHeight) / (2 * dist * tanHalfFov);
    const shouldRefine = sse > SSE_REFINE_THRESHOLD && node.children && node.children.length > 0;

    if (shouldRefine) {
      if (node.refine === 'ADD') {
        if (node._state === 'unloaded') {
          this._enqueueTile(node, ward, dist, frameCount);
        }
        this._showNode(node, frameCount);
        for (const child of node.children) {
          this._traverseNode(child, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount);
        }
        return true;
      }

      // REPLACE refinement: descend directly to target LOD frontier without downloading
      // throwaway intermediate parents! If THIS parent is already loaded, keep showing it
      // only while its target descendants finish streaming, then let it age out and evict.
      const visibleChildren = [];
      for (const child of node.children) {
        const cDist = Math.max(1, camLocal.distanceTo(child.sphere.center) - child.sphere.radius);
        if (cDist > ward.activationDist) continue;
        if (!frustum.intersectsSphere(child.sphere)) continue;
        visibleChildren.push(child);
      }

      if (visibleChildren.length === 0) return true;

      if (node._state === 'ready' && node._meshRoot) {
        // Check if every visible child subtree is ready before hiding this coarser parent
        let allSubtreesReady = true;
        for (const child of visibleChildren) {
          if (!this._isSubtreeTargetReady(child, ward, camLocal, frustum, viewportHeight, tanHalfFov)) {
            allSubtreesReady = false;
            // Queue missing target descendants directly
            this._queueTargetFrontier(child, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount);
          }
        }
        if (!allSubtreesReady) {
          this._showNode(node, frameCount);
          return true;
        }
        // All visible target descendants are ready -> descend and DO NOT refresh parent._lastUsedFrame
        for (const child of visibleChildren) {
          this._traverseNode(child, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount);
        }
        return true;
      }

      // Parent is not loaded: descend straight to target frontier (zero intermediate waste!)
      let allReady = true;
      for (const child of visibleChildren) {
        const ok = this._traverseNode(
          child,
          ward,
          camLocal,
          frustum,
          viewportHeight,
          tanHalfFov,
          frameCount
        );
        if (!ok) allReady = false;
      }
      return allReady;
    }

    // Target LOD node reached!
    if (node._state === 'ready' && node._meshRoot) {
      this._showNode(node, frameCount);
      return true;
    }

    if (node._state === 'unloaded') {
      this._enqueueTile(node, ward, dist, frameCount);
    }

    // If zooming out while this coarser tile streams in, keep any already-loaded ready children visible
    if (node.children) {
      return this._showLoadedDescendants(node, frameCount);
    }

    return node._state === 'empty';
  }

  _isSubtreeTargetReady(node, ward, camLocal, frustum, viewportHeight, tanHalfFov) {
    const dist = Math.max(1, camLocal.distanceTo(node.sphere.center) - node.sphere.radius);
    if (dist > ward.activationDist || !frustum.intersectsSphere(node.sphere)) return true;

    const sse = (node.effectiveError * viewportHeight) / (2 * dist * tanHalfFov);
    if (sse > SSE_REFINE_THRESHOLD && node.children && node.children.length > 0) {
      for (const child of node.children) {
        if (!this._isSubtreeTargetReady(child, ward, camLocal, frustum, viewportHeight, tanHalfFov)) {
          return false;
        }
      }
      return true;
    }
    return node._state === 'ready' || node._state === 'empty' || node._state === 'error';
  }

  _queueTargetFrontier(node, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount) {
    const dist = Math.max(1, camLocal.distanceTo(node.sphere.center) - node.sphere.radius);
    if (dist > ward.activationDist || !frustum.intersectsSphere(node.sphere)) return;

    const sse = (node.effectiveError * viewportHeight) / (2 * dist * tanHalfFov);
    if (sse > SSE_REFINE_THRESHOLD && node.children && node.children.length > 0) {
      for (const child of node.children) {
        this._queueTargetFrontier(child, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount);
      }
      return;
    }

    if (node._state === 'unloaded') {
      this._enqueueTile(node, ward, dist, frameCount);
    }
  }

  _showLoadedDescendants(node, frameCount) {
    let showedAny = false;
    if (!node.children) return false;
    for (const child of node.children) {
      if (child._state === 'ready' && child._meshRoot) {
        this._showNode(child, frameCount);
        showedAny = true;
      } else if (child.children) {
        if (this._showLoadedDescendants(child, frameCount)) showedAny = true;
      }
    }
    return showedAny;
  }

  _showNode(node, frameCount) {
    if (node._state === 'ready' && node._meshRoot) {
      node._meshRoot.visible = true;
      node._rendered = true;
      node._lastUsedFrame = frameCount;
      this.visibleTileCount++;
    }
  }

  _enqueueTile(node, ward, dist, frameCount) {
    node._state = 'queued';
    const maxTexDim = selectAdaptiveTextureDim(dist, node.isLeaf);
    this._fetchQueue.push({
      node,
      ward,
      priority: dist,
      maxTexDim,
      estBytes: estimateBytesForTexDim(maxTexDim),
      frameQueued: frameCount,
    });
  }

  /**
   * Ensure room within both MAX_LOADED_CITY_TILES and MAX_CITY_GPU_BYTES before starting
   * a download at `candidateDist`. Evicts unused/replaced tiles first, then farthest rendered
   * tiles only if strictly farther than `candidateDist * 1.18` (hysteresis prevents thrash).
   */
  _ensureBudgetForFetch(candidateDist, candidateEstBytes) {
    const projectedCount = () => this._loadedTiles.size + this._activeFetches;
    const projectedBytes = () =>
      this._totalGpuBytes + this._inflightGpuBytes + candidateEstBytes;

    while (
      projectedCount() >= MAX_LOADED_CITY_TILES ||
      projectedBytes() > MAX_CITY_GPU_BYTES
    ) {
      // 1. Prefer evicting non-rendered tiles (off-screen or replaced parents) after a 4-frame
      // grace period so tiles that just finished loading mid-frame are never evicted before render
      let victim = null;
      let victimScore = -Infinity;

      for (const node of this._loadedTiles) {
        const age = this._frameCount - node._lastUsedFrame;
        if (!node._rendered && age >= 4) {
          const score = age * 100 + node._lastDist;
          if (score > victimScore) {
            victimScore = score;
            victim = node;
          }
        }
      }

      if (victim) {
        this._evictNode(victim);
        continue;
      }

      // 2. All loaded tiles are active: only swap out the farthest active tile if it is
      // significantly farther away than the new foreground candidate (1.18x hysteresis)
      let farthest = null;
      let farthestDist = -Infinity;
      for (const node of this._loadedTiles) {
        if (node._lastDist > farthestDist) {
          farthestDist = node._lastDist;
          farthest = node;
        }
      }

      if (farthest && farthestDist > candidateDist * 1.18) {
        this._evictNode(farthest);
        continue;
      }

      // Budget is completely full with closer foreground tiles -> stop loading farther ones
      return false;
    }

    return true;
  }

  _drainFetchQueue() {
    if (this._fetchQueue.length === 0) return;

    // Sort closest-first so foreground buildings always win budget & appear first
    this._fetchQueue.sort((a, b) => a.priority - b.priority);

    while (this._activeFetches < MAX_CONCURRENT_TILE_FETCHES && this._fetchQueue.length > 0) {
      const job = this._fetchQueue[0];
      if (job.node._state !== 'queued') {
        this._fetchQueue.shift();
        continue;
      }

      if (!this._ensureBudgetForFetch(job.priority, job.estBytes)) {
        // Remaining jobs are even farther away -> release queued state cleanly
        for (const rem of this._fetchQueue) {
          if (rem.node._state === 'queued') rem.node._state = 'unloaded';
        }
        this._fetchQueue.length = 0;
        return;
      }

      this._fetchQueue.shift();
      this._activeFetches++;
      this._inflightGpuBytes += job.estBytes;
      job.node._state = 'loading';
      this._fetchAndBuildTile(job.node, job.ward, job.maxTexDim, job.estBytes, this._generation);
    }
  }

  _fetchAndBuildTile(node, ward, maxTexDim, estBytes, gen) {
    const tileUrl = resolveTileUri(ward.url, node.uri);
    const gltfLoader = getSharedGltfLoader();

    fetch(tileUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => {
        if (gen !== this._generation || !this.enabled) {
          throw new Error('stale');
        }
        const { glbBuffer, rtcCenter } = unpackB3dm(buf);
        return new Promise((resolve, reject) => {
          // Captured synchronously by AdaptiveWebPTextureExtension during gltfLoader.parse()
          _pendingMaxTexDim = maxTexDim;
          gltfLoader.parse(
            glbBuffer,
            tileUrl.slice(0, tileUrl.lastIndexOf('/') + 1),
            (gltf) => resolve({ gltf, rtcCenter }),
            reject
          );
        });
      })
      .then(({ gltf, rtcCenter }) => {
        this._activeFetches--;
        this._inflightGpuBytes = Math.max(0, this._inflightGpuBytes - estBytes);

        if (gen !== this._generation || !this.enabled) {
          disposeObject3D(gltf.scene);
          node._state = 'unloaded';
          this._drainFetchQueue();
          return;
        }

        const tileRoot = new THREE.Group();
        tileRoot.add(gltf.scene);

        // Position & orient tile accurately from WGS84 ECEF CESIUM_RTC into Solar Atlas Earth frame
        let latRad;
        let lonRad;
        let orthoHeight;
        if (rtcCenter) {
          const geo = ecefToWgs84Geodetic(rtcCenter[0], rtcCenter[1], rtcCenter[2]);
          latRad = geo.latRad;
          lonRad = geo.lonRad;
          orthoHeight = geo.heightMeters - ward.geoidOffset;
        } else {
          const [w, s, e, n, minH, maxH] = node.region;
          latRad = (s + n) * 0.5;
          lonRad = (w + e) * 0.5;
          orthoHeight = (minH + maxH) * 0.5 - ward.geoidOffset;
        }

        node._placement = { latRad, lonRad, orthoHeight };
        tileRoot.quaternion.copy(computeTileOrientationQuat(latRad, lonRad));

        // Tune architectural PBR materials & enforce texture cap fallback before first WebGL upload
        gltf.scene.traverse((obj) => {
          if (!obj.isMesh) return;
          obj.frustumCulled = false;
          if (obj.geometry && !obj.geometry.attributes.normal) {
            obj.geometry.computeVertexNormals();
          }
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const mat of mats) {
            if (!mat) continue;
            if (typeof mat.roughness === 'number') {
              mat.roughness = Math.max(mat.roughness, 0.82);
            }
            if (typeof mat.metalness === 'number') {
              mat.metalness = 0.0;
            }
            if (mat.map) {
              downscaleTextureIfNeeded(mat.map, maxTexDim);
              mat.map.colorSpace = THREE.SRGBColorSpace;
              mat.map.anisotropy = 4;
            }
            mat.wireframe = this.wireframe;
          }
        });

        node._meshRoot = tileRoot;
        node._gpuBytes = estimateObjectGpuBytes(tileRoot);
        node._lastUsedFrame = this._frameCount;
        this._updateTileVerticalPosition(node);
        tileRoot.visible = false;

        this.group.add(tileRoot);
        this._loadedTiles.add(node);
        this._totalGpuBytes += node._gpuBytes;
        node._state = 'ready';

        // Immediately trim if this tile pushed actual measured bytes past our hard GPU cap
        if (
          this._totalGpuBytes > MAX_CITY_GPU_BYTES ||
          this._loadedTiles.size > MAX_LOADED_CITY_TILES
        ) {
          this._evictOverBudget(node);
        }

        this._drainFetchQueue();
      })
      .catch((err) => {
        this._activeFetches--;
        this._inflightGpuBytes = Math.max(0, this._inflightGpuBytes - estBytes);
        node._state = err && err.message === 'stale' ? 'unloaded' : 'error';
        this._drainFetchQueue();
      });
  }

  _evictNode(node) {
    if (node._meshRoot) {
      this.group.remove(node._meshRoot);
      disposeObject3D(node._meshRoot);
      node._meshRoot = null;
    }
    this._totalGpuBytes = Math.max(0, this._totalGpuBytes - (node._gpuBytes || 0));
    node._gpuBytes = 0;
    node._placement = null;
    node._rendered = false;
    node._state = 'unloaded';
    this._loadedTiles.delete(node);
  }

  _evictOverBudget(protectedNode) {
    while (
      (this._totalGpuBytes > MAX_CITY_GPU_BYTES ||
        this._loadedTiles.size > MAX_LOADED_CITY_TILES) &&
      this._loadedTiles.size > 1
    ) {
      let victim = null;
      let victimScore = -Infinity;

      for (const node of this._loadedTiles) {
        if (node === protectedNode) continue;
        // Strongly prefer stale non-rendered tiles first, then farthest active tiles
        const isActive = node._rendered || this._frameCount - node._lastUsedFrame < 4;
        const score = (isActive ? 0 : 1e9) + node._lastDist;
        if (score > victimScore) {
          victimScore = score;
          victim = node;
        }
      }

      if (!victim) break;
      this._evictNode(victim);
    }
  }

  _evictStaleTiles(frameCount) {
    for (const node of Array.from(this._loadedTiles)) {
      if (!node._rendered && frameCount - node._lastUsedFrame > 120) {
        this._evictNode(node);
      }
    }
  }
}
