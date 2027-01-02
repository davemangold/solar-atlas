import * as THREE from 'three';
import { sampleElevationGrid } from '../math/elevation.js';
import { createAtmosphereMesh } from '../engine/Atmosphere.js';
import { createPlanetaryRingMesh } from '../engine/RingRenderer.js';
import {
  buildTileGeometry,
  computeTileBounds,
  createPolarCaps,
  TILE_SEGMENTS,
  updateTileGeometryDisplacement,
  updateTileGeometryUVs,
} from './TileMeshBuilder.js';

const MAX_CACHED_TILES_PER_BODY = 340;
const SPLIT_PIXEL_THRESHOLD = 310;
const STALE_CANCEL_FRAMES = 2;

/**
 * Compute UV sub-rectangle mapping `node` inside an `ancestor` tile's texture.
 */
function computeAncestorUvRect(node, ancestor) {
  const shift = node.z - ancestor.z;
  if (shift <= 0) return { u0: 0, v0: 0, uSpan: 1, vSpan: 1 };
  const span = 1 / (1 << shift);
  const dx = node.x - (ancestor.x << shift);
  const dy = node.y - (ancestor.y << shift);
  return {
    u0: dx * span,
    v0: dy * span,
    uSpan: span,
    vSpan: span,
  };
}

/**
 * Single quadtree tile node on a planetary surface with decoupled imagery & DEM states
 * and instant ancestor-UV placeholder support (zero serial waterfall, zero z-fighting).
 */
class TileNode {
  constructor(body, z, x, y, parent = null) {
    this.body = body;
    this.z = z;
    this.x = x;
    this.y = y;
    this.parent = parent;
    this.key = `${z}/${x}/${y}`;
    this.bounds = computeTileBounds(body, z, x, y);

    /** @type {'unloaded' | 'loading' | 'ready' | 'error'} */
    this.imageryState = 'unloaded';
    /** @type {'none' | 'unloaded' | 'loading' | 'ready'} */
    this.demState = body.dem ? 'unloaded' : 'none';
    this.generation = 0;

    /** @type {THREE.Mesh | null} */
    this.mesh = null;
    this.meshData = null;

    /** @type {THREE.Texture | null} */
    this.ownTexture = null;
    /** @type {string | null} */
    this.imageryCacheUrl = null;
    /** @type {TileNode | null} */
    this.borrowedFrom = null;

    /** @type {TileNode[] | null} */
    this.children = null;

    this.hasExactElev = false;
    this.elevMin = this.bounds.minBaseElev;
    this.elevMax = this.bounds.maxBaseElev;

    this._imageryHandle = null;
    this._demHandle = null;
    this._wantedFrame = -1;
    this.lastUsedFrame = 0;
    this.lastRendered = false;
  }

  cancelPending() {
    if (this._imageryHandle) {
      const h = this._imageryHandle;
      this._imageryHandle = null;
      h.cancel();
      if (this.imageryState === 'loading') {
        this.imageryState = 'unloaded';
      }
    }
    if (this._demHandle) {
      const h = this._demHandle;
      this._demHandle = null;
      h.cancel();
      if (this.demState === 'loading') {
        this.demState = 'unloaded';
      }
    }
  }

  dispose(tileCache) {
    this.cancelPending();

    if (this.mesh) {
      this.mesh.geometry.dispose();
      const mat = /** @type {THREE.MeshLambertMaterial} */ (this.mesh.material);
      mat.map = null;
      mat.dispose();
      this.mesh = null;
    }

    if (this.ownTexture) {
      this.ownTexture.dispose();
      this.ownTexture = null;
    }

    if (this.imageryCacheUrl && tileCache) {
      tileCache.releaseImagery(this.imageryCacheUrl);
      this.imageryCacheUrl = null;
    }

    this.borrowedFrom = null;
    this.meshData = null;
    this.hasExactElev = false;
    this.elevMin = this.bounds.minBaseElev;
    this.elevMax = this.bounds.maxBaseElev;
    this.imageryState = 'unloaded';
    this.demState = this.body.dem ? 'unloaded' : 'none';
  }
}

/**
 * Spherical quadtree terrain & imagery renderer for one planetary body.
 *
 * Performance architecture:
 *  - Direct-to-target LOD traversal: jumps straight to the camera's target zoom level in
 *    a single round-trip (eliminates the multi-hop z1->z2->...->z14 serial waterfall)
 *  - Instant ancestor-UV placeholder meshes: each target tile covers its exact footprint
 *    immediately using the nearest ready ancestor's texture (zero black flashes, zero
 *    z-fighting, and instant per-tile pop-in as individual target tiles arrive)
 *  - Decoupled imagery & DEM pipelines: imagery displays immediately on arrival without
 *    waiting for tiled AWS S3 DEMs; DEMs upgrade vertex elevations smoothly in-place
 *  - Tight elevation-centered culling spheres + exact tangent-disk surface distance
 *  - Live center-weighted reprioritization and AbortController cancellation of stale tiles
 */
export class QuadtreeGlobe {
  /**
   * @param {import('../config/bodies.js').BodyConfig} body
   * @param {import('./TileCache.js').TileCache} tileCache
   * @param {THREE.Vector3} sunDir
   */
  constructor(body, tileCache, sunDir) {
    this.body = body;
    this.tileCache = tileCache;

    this.imageryLayerIndex = 0;
    this.exaggeration = 1.0;
    this.wireframe = false;
    this.generation = 1;
    this._frameCount = 0;

    this.group = new THREE.Group();
    this.tilesGroup = new THREE.Group();
    this.group.add(this.tilesGroup);

    if (body.polarCaps) {
      this.polarCaps = createPolarCaps(body);
      this.group.add(this.polarCaps);
    }

    this.atmosphere = body.atmosphere
      ? createAtmosphereMesh(body.radius, body.atmosphere, sunDir)
      : null;
    if (this.atmosphere) {
      this.group.add(this.atmosphere);
    }

    this.ringMesh = body.rings
      ? createPlanetaryRingMesh(body.radius, body.rings, sunDir)
      : null;
    if (this.ringMesh) {
      this.group.add(this.ringMesh);
    }
    this._sunDirWorld = sunDir.clone().normalize();
    this._sunDirLocal = sunDir.clone().normalize();

    /** @type {TileNode[]} */
    this.roots = [];
    /** @type {Set<TileNode>} */
    this.meshNodes = new Set();
    /** @type {Set<TileNode>} */
    this._loadingImageryNodes = new Set();
    /** @type {Set<TileNode>} */
    this._loadingDemNodes = new Set();

    this.visibleTileCount = 0;
    this.maxVisibleZoom = body.rootZoom;

    this._frustum = new THREE.Frustum();
    this._projScreen = new THREE.Matrix4();
    this._groupProjScreen = new THREE.Matrix4();
    this._invQuat = new THREE.Quaternion();
    this._camLocal = new THREE.Vector3();
    this._camForwardLocal = new THREE.Vector3();
    this._tmpSphere = new THREE.Sphere();
    this._tmpCenter = new THREE.Vector3();

    this._initRoots();
  }

  _initRoots() {
    const z = this.body.rootZoom;
    const isEq = this.body.projection === 'equirectangular';
    const cols = isEq ? 1 << (z + 1) : 1 << z;
    const rows = 1 << z;

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        this.roots.push(new TileNode(this.body, z, x, y, null));
      }
    }
  }

  getActiveImageryLayer() {
    return this.body.imageryLayers[this.imageryLayerIndex] || this.body.imageryLayers[0];
  }

  /** Pre-warm root tiles in the background before entering a planet's local frame. */
  prewarmRoots() {
    for (const root of this.roots) {
      root._wantedFrame = this._frameCount;
      if (root.imageryState === 'unloaded') {
        this._requestImagery(root, -1000 + root.z);
      }
      if (root.demState === 'unloaded') {
        this._requestDem(root, -1000 + root.z);
      }
    }
  }

  /** Returns true once all root tiles have imagery ready (and local global DEM if applicable). */
  isRootReady() {
    if (this.roots.length === 0) return false;
    const requireGlobalDem = this.body.dem && this.body.dem.mode === 'global-terrarium';
    for (const root of this.roots) {
      if (root.imageryState !== 'ready' || !root.mesh) return false;
      if (requireGlobalDem && root.demState !== 'ready') return false;
    }
    return true;
  }

  /** @param {THREE.Vector3} dir */
  setSunDirection(dir) {
    this._sunDirWorld.copy(dir).normalize();
    if (this.atmosphere) {
      this.atmosphere.material.uniforms.uSunDir.value.copy(this._sunDirWorld);
    }
    if (this.ringMesh) {
      this._sunDirLocal.copy(this._sunDirWorld);
      if (this.body.orientationQuat) {
        this._invQuat.copy(this.body.orientationQuat).invert();
        this._sunDirLocal.applyQuaternion(this._invQuat);
      }
      this.ringMesh.material.uniforms.uSunDirLocal.value.copy(this._sunDirLocal);
    }
  }

  /** @param {number} intensity */
  setAmbientIntensity(intensity) {
    if (this.ringMesh) {
      this.ringMesh.material.uniforms.uAmbient.value = intensity;
    }
  }

  /** @param {number} value */
  setExaggeration(value) {
    this.exaggeration = value;
    for (const node of this.meshNodes) {
      if (node.mesh && node.meshData) {
        updateTileGeometryDisplacement(node.mesh.geometry, node.meshData, value);
      }
    }
  }

  /** @param {boolean} enabled */
  setWireframe(enabled) {
    this.wireframe = enabled;
    for (const node of this.meshNodes) {
      if (node.mesh) {
        /** @type {THREE.MeshLambertMaterial} */ (node.mesh.material).wireframe = enabled;
      }
    }
  }

  /**
   * Switch active surface imagery layer cleanly.
   *
   * @param {number} layerIndex
   */
  setImageryLayer(layerIndex) {
    if (layerIndex === this.imageryLayerIndex) return;
    if (layerIndex < 0 || layerIndex >= this.body.imageryLayers.length) return;
    this.imageryLayerIndex = layerIndex;
    this.generation++;

    this._loadingImageryNodes.clear();
    this._loadingDemNodes.clear();
    this._disposeSubtrees(this.roots, true);
    this.prewarmRoots();
  }

  /**
   * Sample approximate terrain elevation (meters * exaggeration) at a geodetic point
   * from the deepest loaded quadtree tile so the camera never clips into mountains.
   *
   * @param {number} latRad
   * @param {number} lonRad
   * @returns {number}
   */
  sampleDisplacedElevation(latRad, lonRad) {
    let best = null;
    const findDeepest = (nodes) => {
      for (const n of nodes) {
        const b = n.bounds;
        if (latRad <= b.latMax && latRad >= b.latMin && lonRad >= b.lonMin && lonRad <= b.lonMax) {
          if (n.meshData && (n.demState === 'ready' || !best)) {
            best = n;
          }
          if (n.children) {
            findDeepest(n.children);
          }
          return;
        }
      }
    };
    findDeepest(this.roots);
    if (!best || !best.meshData) return 0;

    const b = best.bounds;
    const seg = best.meshData.segments;
    const fx = Math.max(0, Math.min(1, (lonRad - b.lonMin) / (b.lonMax - b.lonMin || 1)));
    const fy = Math.max(0, Math.min(1, (b.latMax - latRad) / (b.latMax - b.latMin || 1)));
    const ix = Math.min(seg, Math.round(fx * seg));
    const iy = Math.min(seg, Math.round(fy * seg));
    return best.meshData.elevations[iy * (seg + 1) + ix] * this.exaggeration;
  }

  /**
   * Update direct-to-target quadtree refinement, instant placeholder display,
   * dynamic priority reprioritization, stale fetch cancellation, and LRU eviction.
   *
   * @param {THREE.PerspectiveCamera} localCamera
   * @param {number} viewportHeight
   * @param {number} frameCount
   */
  update(localCamera, viewportHeight, frameCount) {
    this._frameCount = frameCount;

    if (this.body.orientationQuat) {
      this.group.quaternion.copy(this.body.orientationQuat);
    }
    this.group.updateMatrixWorld(true);
    localCamera.updateMatrixWorld();

    // Transform frustum, camera position, and forward view vector into body-fixed space
    this._projScreen.multiplyMatrices(localCamera.projectionMatrix, localCamera.matrixWorldInverse);
    this._groupProjScreen.multiplyMatrices(this._projScreen, this.group.matrixWorld);
    this._frustum.setFromProjectionMatrix(this._groupProjScreen);

    this._invQuat.copy(this.group.quaternion).invert();
    const camPos = this._camLocal.copy(localCamera.position).applyQuaternion(this._invQuat);
    this._camForwardLocal
      .set(0, 0, -1)
      .applyQuaternion(localCamera.quaternion)
      .applyQuaternion(this._invQuat)
      .normalize();

    const camDist = camPos.length();
    const camDirX = camPos.x / (camDist || 1);
    const camDirY = camPos.y / (camDist || 1);
    const camDirZ = camPos.z / (camDist || 1);
    const camAlt = Math.max(0, camDist - this.body.radius);
    const altRatio = camAlt / this.body.radius;

    if (this.atmosphere) {
      this.atmosphere.material.uniforms.uAltRatio.value = altRatio;
    }
    if (this.ringMesh) {
      this._sunDirLocal.copy(this._sunDirWorld).applyQuaternion(this._invQuat);
      this.ringMesh.material.uniforms.uSunDirLocal.value.copy(this._sunDirLocal);
    }

    // Altitude-scaled horizon cull margin (tight at low altitude, generous in orbit)
    const cosHorizon = Math.min(1, this.body.radius / Math.max(this.body.radius + 1, camDist));
    const horizonPad = Math.min(0.14, 0.045 + altRatio * 0.25);
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(localCamera.fov * 0.5));
    const layer = this.getActiveImageryLayer();
    const effectiveMaxZoom = Math.min(this.body.maxZoom, layer.maxZoom);
    const exagScale = Math.max(1.0, this.exaggeration);

    this.visibleTileCount = 0;
    this.maxVisibleZoom = this.body.rootZoom;

    // Reset per-frame visibility before recursive walk
    for (const node of this.meshNodes) {
      if (node.mesh) node.mesh.visible = false;
      node.lastRendered = false;
    }

    const isNodeVisible = (node) => {
      const b = node.bounds;
      if (node.z > this.body.rootZoom) {
        const dotCam = camDirX * b.midNormal.x + camDirY * b.midNormal.y + camDirZ * b.midNormal.z;
        const horizonLimit = cosHorizon - Math.sin(b.halfAngle) - horizonPad;
        if (dotCam < horizonLimit) return false;

        // Elevation-centered bounding sphere: eliminates the old 70.8 km horizontal bleed
        const minE = (node.hasExactElev ? node.elevMin : b.minBaseElev) * exagScale;
        const maxE = (node.hasExactElev ? node.elevMax : b.maxBaseElev) * exagScale;
        const midE = 0.5 * (minE + maxE);
        const halfH = 0.5 * Math.abs(maxE - minE);
        const cullRadius = Math.hypot(b.surfaceRadius, halfH);

        this._tmpCenter.set(
          b.center64.x + b.midNormal.x * midE,
          b.center64.y + b.midNormal.y * midE,
          b.center64.z + b.midNormal.z * midE
        );
        this._tmpSphere.set(this._tmpCenter, cullRadius);
        if (!this._frustum.intersectsSphere(this._tmpSphere)) return false;
      }
      return true;
    };

    const showNode = (node) => {
      if (!node.mesh) return;
      node.mesh.visible = true;
      node.lastRendered = true;
      node.lastUsedFrame = frameCount;
      if (node.borrowedFrom) {
        node.borrowedFrom.lastUsedFrame = frameCount;
      }
      this.visibleTileCount++;
      const displayZoom = node.ownTexture
        ? node.z
        : node.borrowedFrom
        ? node.borrowedFrom.z
        : node.z;
      if (displayZoom > this.maxVisibleZoom) {
        this.maxVisibleZoom = displayZoom;
      }
    };

    /**
     * When zooming out from crisp high-zoom tiles to a coarser unloaded parent,
     * keep rendering already-loaded crisp descendants until the coarser parent arrives.
     */
    const tryShowCrispDescendants = (node) => {
      if (!node.children) return false;
      const toShow = [];
      const collect = (n) => {
        if (!isNodeVisible(n)) return true;
        if (n.imageryState === 'ready' && n.mesh && n.ownTexture) {
          toShow.push(n);
          return true;
        }
        if (n.children) {
          for (const ch of n.children) {
            if (!collect(ch)) return false;
          }
          return true;
        }
        return false;
      };
      for (const ch of node.children) {
        if (!collect(ch)) return false;
      }
      if (toShow.length === 0) return false;
      for (const n of toShow) {
        showNode(n);
      }
      return true;
    };

    const walk = (node, readyAncestor) => {
      node.lastUsedFrame = frameCount;
      if (!isNodeVisible(node)) return;

      const nextAncestor = node.ownTexture ? node : readyAncestor;
      const b = node.bounds;

      // Exact tangent-disk surface distance + view-angle foreshortening for accurate SSE
      const dx = camPos.x - b.center64.x;
      const dy = camPos.y - b.center64.y;
      const dz = camPos.z - b.center64.z;
      const distCenter = Math.hypot(dx, dy, dz);
      const normalDist = dx * b.midNormal.x + dy * b.midNormal.y + dz * b.midNormal.z;
      const horizDist = Math.sqrt(Math.max(0, distCenter * distCenter - normalDist * normalDist));
      const clampedHoriz = Math.max(0, horizDist - b.surfaceRadius * 0.75);
      const refElev = node.hasExactElev ? node.elevMax * this.exaggeration : 0;
      const distSurface = Math.max(200, Math.hypot(Math.max(0, normalDist - refElev), clampedHoriz));
      const cosIncidence = Math.max(0.28, Math.min(1.0, normalDist / (distCenter || 1)));
      const projectedPixels =
        ((b.arcLength * viewportHeight) / (2 * distSurface * tanHalfFov)) *
        Math.sqrt(cosIncidence);

      const shouldRefine = projectedPixels > SPLIT_PIXEL_THRESHOLD && node.z < effectiveMaxZoom;

      // Direct-to-target descent: jump straight through unloaded intermediate levels
      // without waiting for or downloading throwaway z+1..z_target-1 tiles!
      if (shouldRefine && nextAncestor) {
        if (!node.children) {
          node.children = [
            new TileNode(this.body, node.z + 1, node.x * 2, node.y * 2, node),
            new TileNode(this.body, node.z + 1, node.x * 2 + 1, node.y * 2, node),
            new TileNode(this.body, node.z + 1, node.x * 2, node.y * 2 + 1, node),
            new TileNode(this.body, node.z + 1, node.x * 2 + 1, node.y * 2 + 1, node),
          ];
        }
        for (const child of node.children) {
          walk(child, nextAncestor);
        }
        return;
      }

      // Target LOD tile reached! Compute live screen-center-first priority (independent of z)
      const invDist = 1 / (distCenter || 1);
      const dotFwd =
        (-dx * invDist) * this._camForwardLocal.x +
        (-dy * invDist) * this._camForwardLocal.y +
        (-dz * invDist) * this._camForwardLocal.z;
      const centerPenalty = (1 - Math.max(-1, Math.min(1, dotFwd))) * 400;
      const priority =
        node.z === this.body.rootZoom
          ? -1000 + node.z
          : centerPenalty + (distSurface / this.body.radius) * 50;

      node._wantedFrame = frameCount;

      // Ensure crisp own imagery is acquired (sync cache hit or async fast-lane fetch)
      if (node.imageryState === 'unloaded') {
        this._requestImagery(node, priority);
      } else if (node.imageryState === 'loading' && node._imageryHandle) {
        node._imageryHandle.setPriority(priority);
      }

      // Independently ensure DEM on the separate DEM lane (never blocks imagery display!)
      if (node.demState === 'unloaded') {
        this._requestDem(node, priority);
      } else if (node.demState === 'loading' && node._demHandle) {
        node._demHandle.setPriority(priority);
      }

      // 1. Tile has its own crisp imagery ready -> render directly
      if (node.imageryState === 'ready' && node.mesh) {
        showNode(node);
        return;
      }

      // 2. Zooming out while coarser tile loads: keep already-loaded crisp children on screen
      if (node.children && tryShowCrispDescendants(node)) {
        return;
      }

      // 3. Otherwise build/show instant ancestor-UV placeholder mesh (zero gap, zero z-fighting!)
      if (readyAncestor && readyAncestor.ownTexture) {
        this._ensurePlaceholderMesh(node, readyAncestor);
        showNode(node);
      }
    };

    for (const root of this.roots) {
      walk(root, root.ownTexture ? root : null);
    }

    // Abort stale queued & in-flight imagery/DEM fetches that left the view or target zoom
    this._cancelStaleLoads(frameCount);

    // Periodic LRU cache trimming of deep off-screen tiles (never evicts root tiles)
    if (frameCount % 60 === 0 && this.meshNodes.size > MAX_CACHED_TILES_PER_BODY) {
      this._evictStaleNodes(frameCount);
    }
  }

  _cancelStaleLoads(frameCount) {
    for (const node of Array.from(this._loadingImageryNodes)) {
      if (node.z > this.body.rootZoom && frameCount - node._wantedFrame > STALE_CANCEL_FRAMES) {
        if (node._imageryHandle) {
          const h = node._imageryHandle;
          node._imageryHandle = null;
          h.cancel();
        }
        if (node.imageryState === 'loading') {
          node.imageryState = 'unloaded';
        }
        this._loadingImageryNodes.delete(node);
      }
    }

    for (const node of Array.from(this._loadingDemNodes)) {
      if (node.z > this.body.rootZoom && frameCount - node._wantedFrame > STALE_CANCEL_FRAMES + 1) {
        if (node._demHandle) {
          const h = node._demHandle;
          node._demHandle = null;
          h.cancel();
        }
        if (node.demState === 'loading') {
          node.demState = 'unloaded';
        }
        this._loadingDemNodes.delete(node);
      }
    }
  }

  _sliceEquirectangularTile(img, z, x, y) {
    const cols = 1 << (z + 1);
    const rows = 1 << z;
    const sx = (x / cols) * img.width;
    const sy = (y / rows) * img.height;
    const sw = img.width / cols;
    const sh = img.height / rows;
    const size = Math.min(512, Math.max(256, Math.round(Math.max(sw, sh))));
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, size, size);
    return canvas;
  }

  _getDemSpecForNode(node) {
    if (!this.body.dem) return null;

    if (this.body.dem.mode === 'global-terrarium') {
      const cols = 1 << (node.z + 1);
      const rows = 1 << node.z;
      return {
        url: this.body.dem.url(0, 0, 0),
        uvRect: {
          u0: node.x / cols,
          v0: node.y / rows,
          uSpan: 1 / cols,
          vSpan: 1 / rows,
        },
        pinned: true,
        exactZoom: true,
      };
    }

    const demMaxZ = this.body.dem.maxZoom;
    let dz = node.z;
    let dx = node.x;
    let dy = node.y;
    let uvRect = { u0: 0, v0: 0, uSpan: 1, vSpan: 1 };

    if (node.z > demMaxZ) {
      const shift = node.z - demMaxZ;
      dz = demMaxZ;
      dx = node.x >> shift;
      dy = node.y >> shift;
      const span = 1 / (1 << shift);
      uvRect = {
        u0: (node.x - (dx << shift)) * span,
        v0: (node.y - (dy << shift)) * span,
        uSpan: span,
        vSpan: span,
      };
    }

    return {
      url: this.body.dem.url(dz, dx, dy),
      uvRect,
      pinned: false,
      exactZoom: true,
    };
  }

  /**
   * Synchronously sample the sharpest already-cached DEM field (own zoom or any cached ancestor)
   * so Frame-0 placeholders and freshly arrived imagery tiles already display 3D topography.
   */
  _sampleBestCachedElevations(node) {
    if (!this.body.dem) {
      return {
        elevations: new Float32Array((TILE_SEGMENTS + 1) * (TILE_SEGMENTS + 1)),
        isExact: true,
      };
    }

    const clampSea = this.body.dem.clampSeaLevel;
    const spec = this._getDemSpecForNode(node);

    // 1. Check exact target DEM in synchronous cache
    const exactField = this.tileCache.getCachedDemField(spec.url, clampSea);
    if (exactField !== undefined) {
      return {
        elevations: sampleElevationGrid(exactField, TILE_SEGMENTS, spec.uvRect),
        isExact: true,
      };
    }

    // 2. For tiled DEMs (Earth), walk up ancestors to find the deepest cached DEM field
    if (this.body.dem.mode === 'tiled-terrarium') {
      const startZ = Math.min(node.z - 1, this.body.dem.maxZoom);
      for (let dz = startZ; dz >= this.body.rootZoom; dz--) {
        const shift = node.z - dz;
        const dx = node.x >> shift;
        const dy = node.y >> shift;
        const ancUrl = this.body.dem.url(dz, dx, dy);
        const ancField = this.tileCache.getCachedDemField(ancUrl, clampSea);
        if (ancField) {
          const span = 1 / (1 << shift);
          const uvRect = {
            u0: (node.x - (dx << shift)) * span,
            v0: (node.y - (dy << shift)) * span,
            uSpan: span,
            vSpan: span,
          };
          return {
            elevations: sampleElevationGrid(ancField, TILE_SEGMENTS, uvRect),
            isExact: false,
          };
        }
      }
    }

    return {
      elevations: new Float32Array((TILE_SEGMENTS + 1) * (TILE_SEGMENTS + 1)),
      isExact: false,
    };
  }

  _updateNodeElevBounds(node, elevations, isExact) {
    let minE = Infinity;
    let maxE = -Infinity;
    for (let i = 0; i < elevations.length; i++) {
      const v = elevations[i];
      if (v < minE) minE = v;
      if (v > maxE) maxE = v;
    }
    if (minE <= maxE) {
      node.elevMin = minE;
      node.elevMax = maxE;
      node.hasExactElev = isExact;
    }
  }

  _createMeshForNode(node, texture, uvRect) {
    const { elevations, isExact } = this._sampleBestCachedElevations(node);
    const { geometry, meshData } = buildTileGeometry(
      this.body,
      node.bounds,
      elevations,
      this.exaggeration,
      TILE_SEGMENTS,
      uvRect
    );

    if (isExact && this.body.dem) {
      node.demState = 'ready';
    }
    this._updateNodeElevBounds(node, elevations, isExact);

    const mat = new THREE.MeshLambertMaterial({
      map: texture,
      wireframe: this.wireframe,
    });

    const mesh = new THREE.Mesh(geometry, mat);
    mesh.position.set(node.bounds.center64.x, node.bounds.center64.y, node.bounds.center64.z);
    mesh.frustumCulled = false;
    mesh.visible = false;

    node.mesh = mesh;
    node.meshData = meshData;
    this.tilesGroup.add(mesh);
    this.meshNodes.add(node);
  }

  _ensurePlaceholderMesh(node, readyAncestor) {
    if (node.mesh) {
      // Upgrade placeholder texture if a sharper ancestor became ready in the meantime
      if (!node.ownTexture && node.borrowedFrom && readyAncestor.z > node.borrowedFrom.z) {
        const uvRect = computeAncestorUvRect(node, readyAncestor);
        updateTileGeometryUVs(node.mesh.geometry, TILE_SEGMENTS, uvRect);
        /** @type {THREE.MeshLambertMaterial} */ (node.mesh.material).map = readyAncestor.ownTexture;
        node.borrowedFrom = readyAncestor;
      }
      return;
    }

    const uvRect = computeAncestorUvRect(node, readyAncestor);
    node.borrowedFrom = readyAncestor;
    this._createMeshForNode(node, readyAncestor.ownTexture, uvRect);
  }

  _buildOwnTexture(img) {
    const tex = new THREE.Texture(img);
    // TileCache decodes ImageBitmaps pre-flipped off-thread (imageOrientation: 'flipY')
    // so WebGL2 uploads cleanly with flipY = false; canvas/HTMLImageElement uses flipY = true.
    tex.flipY = !(typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  _applyOwnImagery(node, img, cacheUrl) {
    const tex = this._buildOwnTexture(img);

    if (node.ownTexture) {
      node.ownTexture.dispose();
    }
    if (node.imageryCacheUrl && node.imageryCacheUrl !== cacheUrl) {
      this.tileCache.releaseImagery(node.imageryCacheUrl);
    }

    node.ownTexture = tex;
    node.imageryCacheUrl = cacheUrl;
    node.borrowedFrom = null;
    node.imageryState = 'ready';

    if (node.mesh) {
      // Upgrade existing placeholder mesh in-place with zero geometry rebuild!
      updateTileGeometryUVs(node.mesh.geometry, TILE_SEGMENTS, null);
      const mat = /** @type {THREE.MeshLambertMaterial} */ (node.mesh.material);
      mat.map = tex;
      mat.needsUpdate = true;
    } else {
      this._createMeshForNode(node, tex, null);
    }
  }

  _requestImagery(node, priority) {
    const gen = this.generation;
    node.generation = gen;
    const layer = this.getActiveImageryLayer();

    // Embedded single-map bodies (Jupiter, Saturn, Uranus, Neptune, etc.)
    if (layer.singleMap) {
      const cachedGlobal = this.tileCache.globalImages.get(layer.singleMap);
      if (cachedGlobal) {
        const sliced = this._sliceEquirectangularTile(cachedGlobal, node.z, node.x, node.y);
        this._applyOwnImagery(node, sliced, null);
        return;
      }

      node.imageryState = 'loading';
      this.tileCache
        .fetchGlobalImage(layer.singleMap, this.body.id)
        .then((img) => {
          if (gen !== this.generation) return;
          const sliced = this._sliceEquirectangularTile(img, node.z, node.x, node.y);
          this._applyOwnImagery(node, sliced, null);
        })
        .catch(() => {
          if (gen !== this.generation) return;
          node.imageryState = 'error';
        });
      return;
    }

    const url = layer.url(node.z, node.x, node.y);

    // Synchronous LRU hit: mount crisp texture immediately on Frame 0 with zero network wait!
    const cachedImg = this.tileCache.acquireCachedImage(url);
    if (cachedImg) {
      this._applyOwnImagery(node, cachedImg, url);
      return;
    }

    node.imageryState = 'loading';
    const handle = this.tileCache.requestTileImage(url, priority, this.body.id);
    node._imageryHandle = handle;
    this._loadingImageryNodes.add(node);

    handle.promise
      .then((img) => {
        if (node._imageryHandle === handle) {
          node._imageryHandle = null;
        }
        this._loadingImageryNodes.delete(node);

        if (gen !== this.generation || node.imageryState !== 'loading') {
          this.tileCache.releaseImagery(url);
          return;
        }

        this._applyOwnImagery(node, img, url);
      })
      .catch((err) => {
        if (node._imageryHandle === handle) {
          node._imageryHandle = null;
        }
        this._loadingImageryNodes.delete(node);

        if (gen !== this.generation) return;
        node.imageryState = err && err.message === 'cancelled' ? 'unloaded' : 'error';
      });
  }

  _requestDem(node, priority) {
    if (!this.body.dem) {
      node.demState = 'none';
      return;
    }

    const spec = this._getDemSpecForNode(node);
    const clampSea = this.body.dem.clampSeaLevel;

    // Synchronous cache hit: upgrade mesh immediately if already built
    const cachedField = this.tileCache.getCachedDemField(spec.url, clampSea);
    if (cachedField !== undefined) {
      node.demState = 'ready';
      if (node.mesh && node.meshData) {
        this._applyDemField(node, cachedField, spec.uvRect);
      }
      return;
    }

    const gen = this.generation;
    node.demState = 'loading';
    const handle = this.tileCache.requestDemField(
      spec.url,
      clampSea,
      spec.pinned ? -2000 : priority + 10,
      this.body.id,
      spec.pinned
    );
    node._demHandle = handle;
    if (!spec.pinned) {
      this._loadingDemNodes.add(node);
    }

    handle.promise
      .then((demField) => {
        if (node._demHandle === handle) {
          node._demHandle = null;
        }
        this._loadingDemNodes.delete(node);

        if (gen !== this.generation) return;
        node.demState = 'ready';
        if (node.mesh && node.meshData && demField) {
          this._applyDemField(node, demField, spec.uvRect);
        }
      })
      .catch((err) => {
        if (node._demHandle === handle) {
          node._demHandle = null;
        }
        this._loadingDemNodes.delete(node);

        if (gen !== this.generation) return;
        node.demState = err && err.message === 'cancelled' ? 'unloaded' : 'ready';
      });
  }

  _applyDemField(node, demField, uvRect) {
    const elevations = sampleElevationGrid(demField, TILE_SEGMENTS, uvRect);
    node.meshData.elevations = elevations;
    this._updateNodeElevBounds(node, elevations, true);
    updateTileGeometryDisplacement(node.mesh.geometry, node.meshData, this.exaggeration);
  }

  _evictStaleNodes(frameCount) {
    const candidates = [];
    for (const node of this.meshNodes) {
      if (
        node.z > this.body.rootZoom &&
        !node.lastRendered &&
        frameCount - node.lastUsedFrame > 90
      ) {
        const hasActiveChild =
          node.children &&
          node.children.some(
            (c) =>
              c.mesh !== null ||
              c.imageryState === 'loading' ||
              c.demState === 'loading' ||
              c.children !== null
          );
        if (!hasActiveChild) {
          candidates.push(node);
        }
      }
    }
    candidates.sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);

    const toRemove = Math.min(candidates.length, this.meshNodes.size - MAX_CACHED_TILES_PER_BODY);
    for (let i = 0; i < toRemove; i++) {
      const node = candidates[i];
      if (node.mesh) {
        this.tilesGroup.remove(node.mesh);
      }
      this._loadingImageryNodes.delete(node);
      this._loadingDemNodes.delete(node);
      node.dispose(this.tileCache);
      node.children = null;
      this.meshNodes.delete(node);
    }

    // Prune empty structural child arrays on stale branches so intermediate nodes don't pile up
    const pruneEmpty = (n) => {
      if (!n.children) return false;
      let anyLive = false;
      for (const ch of n.children) {
        const chLive =
          pruneEmpty(ch) ||
          ch.mesh !== null ||
          ch.imageryState === 'loading' ||
          ch.demState === 'loading';
        if (chLive) anyLive = true;
      }
      if (!anyLive && frameCount - n.lastUsedFrame > 120) {
        n.children = null;
        return false;
      }
      return anyLive;
    };
    for (const root of this.roots) {
      pruneEmpty(root);
    }
  }

  _disposeSubtrees(nodes, keepRootInstances) {
    for (const node of nodes) {
      if (node.children) {
        this._disposeSubtrees(node.children, false);
        node.children = null;
      }
      if (node.mesh) {
        this.tilesGroup.remove(node.mesh);
      }
      node.dispose(this.tileCache);
      this.meshNodes.delete(node);
      if (!keepRootInstances) {
        node.children = null;
      }
    }
  }
}
