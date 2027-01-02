import * as THREE from 'three';
import { GLTFLoader } from '../../vendor/GLTFLoader.js';
import { DRACOLoader } from '../../vendor/DRACOLoader.js';
import { geodeticENU, geodeticToCartesian } from '../math/float64.js';

const WGS84_A = 6378137.0;
const WGS84_F = 1.0 / 298.257223563;
const WGS84_E2 = WGS84_F * (2.0 - WGS84_F);

const MAX_CONCURRENT_TILE_FETCHES = 6;
const MAX_LOADED_CITY_TILES = 96;
const SSE_REFINE_THRESHOLD = 14;

// Shared GLTFLoader + Draco WASM decoder instance across all 3D city datasets
let _sharedGltfLoader = null;
function getSharedGltfLoader() {
  if (_sharedGltfLoader) return _sharedGltfLoader;

  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('./vendor/draco/');
  dracoLoader.setDecoderConfig({ type: 'wasm' });
  dracoLoader.setWorkerLimit(3);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);
  // Register CESIUM_RTC extension so GLTFLoader accepts tiles listing it in extensionsRequired
  gltfLoader.register(() => ({ name: 'CESIUM_RTC' }));

  _sharedGltfLoader = gltfLoader;
  return _sharedGltfLoader;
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
  const heightMeters = Math.abs(cosLat) > 1e-8 ? p / cosLat - N : Math.abs(z) / Math.abs(sinLat) - N * (1.0 - WGS84_E2);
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
  const magic =
    String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));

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

function disposeObject3D(root) {
  root.traverse((obj) => {
    if (obj.isMesh) {
      if (obj.geometry) obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.map) m.map.dispose();
        if (m.normalMap) m.normalMap.dispose();
        if (m.roughnessMap) m.roughnessMap.dispose();
        if (m.emissiveMap) m.emissiveMap.dispose();
        m.dispose();
      }
    }
  });
}

/**
 * Streaming OGC 3D Tiles layer for textured urban buildings (e.g., Tokyo Project PLATEAU)
 * mounted directly inside a planet's body-fixed QuadtreeGlobe group.
 *
 * Features:
 *  - Zero network or CPU overhead when away from covered cities
 *  - Lazy ward-level tileset.json fetching based on frustum + distance
 *  - Exact per-tile WGS84 ECEF -> Solar Atlas spherical ENU placement (sub-cm RTC precision)
 *  - Seamless REPLACE LOD hierarchy, priority fetch queue, Draco WASM decoding, and LRU eviction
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

    // Local zenith sky/ground bounce light (fades in only below 30 km near a 3D city so
    // skyscraper facades and roofs keep crisp 3D architectural relief even on Earth's night side)
    this._cityHemiLight = new THREE.HemisphereLight('#cfe3ff', '#26344a', 0);
    this.group.add(this._cityHemiLight);

    // Concurrency-limited priority queue for .b3dm tile downloads & parses
    this._activeFetches = 0;
    /** @type {Array<{ node: any, ward: any, priority: number, frameQueued: number }>} */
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
        activationDist: ds.wardActivationDistMeters || 32_000,
        sphere: regionToAtlasSphere(w.region, body.radius, ds.geoidOffsetMeters),
        state: 'unloaded', // 'unloaded' | 'loading' | 'ready' | 'error'
        root: null,
      })),
    }));
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this.group.visible = this.enabled;
    if (!this.enabled) {
      this._cityHemiLight.intensity = 0;
      this._fetchQueue.length = 0;
      this.visibleTileCount = 0;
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
    // At 1.0x relief, buildings sit at exact orthometric elevation on AWS Terrarium terrain.
    // When terrain relief is exaggerated (or flattened to 0x), shift vertically with underlying
    // terrain elevation while preserving true 1:1 building proportions.
    let reliefShift = 0;
    if (Math.abs(this.exaggeration - 1.0) > 1e-3 && this.sampleBaseElevation) {
      const baseGround = Math.max(0, this.sampleBaseElevation(latRad, lonRad));
      reliefShift = (this.exaggeration - 1.0) * baseGround;
    }
    const pos = geodeticToCartesian(latRad, lonRad, this.body.radius + orthoHeight + reliefShift);
    node._meshRoot.position.set(pos.x, pos.y, pos.z);
  }

  /**
   * Update 3D Tiles LOD traversal, visibility, lazy ward loading, and LRU eviction.
   *
   * @param {THREE.Vector3} camLocal    // Camera position in body-fixed Earth coordinates
   * @param {THREE.Frustum} frustum     // Camera frustum in body-fixed Earth coordinates
   * @param {number} viewportHeight
   * @param {number} tanHalfFov
   * @param {number} frameCount
   */
  update(camLocal, frustum, viewportHeight, tanHalfFov, frameCount) {
    this.visibleTileCount = 0;

    if (!this.enabled) {
      this._cityHemiLight.intensity = 0;
      this.group.visible = false;
      return;
    }

    // Fast altitude gate: skip everything when orbiting high above Earth
    const camAlt = camLocal.length() - this.body.radius;
    if (camAlt > 85_000) {
      this._cityHemiLight.intensity = 0;
      this.group.visible = false;
      if (this._fetchQueue.length > 0) this._fetchQueue.length = 0;
      if (frameCount % 60 === 0 && this._loadedTiles.size > 0) {
        this._evictStaleTiles(frameCount, 0);
      }
      return;
    }

    this.group.visible = true;

    // Hide all loaded meshes before traversing active LOD tree
    for (const node of this._loadedTiles) {
      if (node._meshRoot) node._meshRoot.visible = false;
      node._rendered = false;
    }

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

        this._traverseNode(ward.root, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount);
      }
    }

    // Smoothly fade in local zenith sky/ground fill when close to a 3D city
    if (nearestDs && camAlt < 30_000 && nearestDist < 25_000) {
      this._cityHemiLight.position.copy(nearestDs.sphere.center).normalize();
      const tAlt = Math.max(0, Math.min(1, (30_000 - camAlt) / 24_000));
      const tDist = Math.max(0, Math.min(1, (25_000 - nearestDist) / 20_000));
      this._cityHemiLight.intensity = 0.34 * tAlt * tDist;
    } else {
      this._cityHemiLight.intensity = 0;
    }

    // Drop stale queued tiles that left the frustum before starting download
    if (this._fetchQueue.length > 0) {
      this._fetchQueue = this._fetchQueue.filter((job) => {
        if (frameCount - job.frameQueued > 4) {
          if (job.node._state === 'queued') job.node._state = 'unloaded';
          return false;
        }
        return true;
      });
      this._drainFetchQueue();
    }

    if (frameCount % 60 === 0 && this._loadedTiles.size > MAX_LOADED_CITY_TILES) {
      this._evictStaleTiles(frameCount, MAX_LOADED_CITY_TILES);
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

    const node = {
      region,
      sphere: regionToAtlasSphere(region, this.body.radius, ward.geoidOffset),
      geometricError: rawNode.geometricError ?? 0,
      refine,
      uri,
      children: null,
      _state: uri ? 'unloaded' : 'empty', // 'empty' | 'unloaded' | 'queued' | 'loading' | 'ready' | 'error'
      _meshRoot: null,
      _placement: null,
      _lastUsedFrame: 0,
      _rendered: false,
    };

    if (Array.isArray(rawNode.children) && rawNode.children.length > 0) {
      node.children = rawNode.children.map((ch) => this._prepareTreeNode(ch, ward, refine));
    }
    return node;
  }

  _traverseNode(node, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount) {
    node._lastUsedFrame = frameCount;
    if (!frustum.intersectsSphere(node.sphere)) return;

    const dist = Math.max(1, camLocal.distanceTo(node.sphere.center) - node.sphere.radius);
    const sse = (node.geometricError * viewportHeight) / (2 * dist * tanHalfFov);
    const shouldRefine = sse > SSE_REFINE_THRESHOLD && node.children && node.children.length > 0;

    // Ensure own content is loaded if this node has geometry
    if (node._state === 'unloaded') {
      this._enqueueTile(node, ward, dist, frameCount);
    }

    if (shouldRefine) {
      const visibleChildren = [];
      let allVisibleReady = true;

      for (const child of node.children) {
        if (!frustum.intersectsSphere(child.sphere)) continue;
        visibleChildren.push(child);
        child._lastUsedFrame = frameCount;

        if (child._state === 'unloaded') {
          const cDist = Math.max(1, camLocal.distanceTo(child.sphere.center) - child.sphere.radius);
          this._enqueueTile(child, ward, cDist * 0.9, frameCount);
          allVisibleReady = false;
        } else if (child._state === 'queued' || child._state === 'loading') {
          allVisibleReady = false;
        }
      }

      if (node.refine === 'ADD') {
        this._showNode(node);
        for (const child of visibleChildren) {
          this._traverseNode(child, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount);
        }
        return;
      }

      // REPLACE refinement: descend once all visible children are ready (or empty containers)
      if (visibleChildren.length > 0 && allVisibleReady) {
        for (const child of visibleChildren) {
          this._traverseNode(child, ward, camLocal, frustum, viewportHeight, tanHalfFov, frameCount);
        }
        return;
      }
    }

    // Fallback or leaf render
    this._showNode(node);
  }

  _showNode(node) {
    if (node._state === 'ready' && node._meshRoot) {
      node._meshRoot.visible = true;
      node._rendered = true;
      this.visibleTileCount++;
    }
  }

  _enqueueTile(node, ward, priority, frameCount) {
    node._state = 'queued';
    this._fetchQueue.push({ node, ward, priority, frameQueued: frameCount });
  }

  _drainFetchQueue() {
    while (this._activeFetches < MAX_CONCURRENT_TILE_FETCHES && this._fetchQueue.length > 0) {
      let bestIdx = 0;
      let bestPri = this._fetchQueue[0].priority;
      for (let i = 1; i < this._fetchQueue.length; i++) {
        if (this._fetchQueue[i].priority < bestPri) {
          bestPri = this._fetchQueue[i].priority;
          bestIdx = i;
        }
      }
      const { node, ward } = this._fetchQueue.splice(bestIdx, 1)[0];
      if (node._state !== 'queued') continue;

      this._activeFetches++;
      node._state = 'loading';
      this._fetchAndBuildTile(node, ward);
    }
  }

  _fetchAndBuildTile(node, ward) {
    const tileUrl = resolveTileUri(ward.url, node.uri);
    const gltfLoader = getSharedGltfLoader();

    fetch(tileUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((buf) => {
        const { glbBuffer, rtcCenter } = unpackB3dm(buf);
        return new Promise((resolve, reject) => {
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

        if (!this.enabled) {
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

        // Tune architectural PBR materials for bright, clean sunlit shading without an envMap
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
              mat.map.colorSpace = THREE.SRGBColorSpace;
              mat.map.anisotropy = 4;
            }
            mat.wireframe = this.wireframe;
          }
        });

        node._meshRoot = tileRoot;
        this._updateTileVerticalPosition(node);
        tileRoot.visible = false;

        this.group.add(tileRoot);
        this._loadedTiles.add(node);
        node._state = 'ready';

        this._drainFetchQueue();
      })
      .catch(() => {
        this._activeFetches--;
        node._state = 'error';
        this._drainFetchQueue();
      });
  }

  _evictStaleTiles(frameCount, targetSize) {
    const candidates = [];
    for (const node of this._loadedTiles) {
      if (!node._rendered && frameCount - node._lastUsedFrame > 90) {
        candidates.push(node);
      }
    }
    candidates.sort((a, b) => a._lastUsedFrame - b._lastUsedFrame);

    const toRemove = Math.min(candidates.length, this._loadedTiles.size - targetSize);
    for (let i = 0; i < toRemove; i++) {
      const node = candidates[i];
      if (node._meshRoot) {
        this.group.remove(node._meshRoot);
        disposeObject3D(node._meshRoot);
        node._meshRoot = null;
      }
      node._placement = null;
      node._state = 'unloaded';
      this._loadedTiles.delete(node);
    }
  }
}
