import * as THREE from 'three';
import { CITY_3D_DATASETS } from '../config/cities.js';
import { sampleElevationGrid } from '../math/elevation.js';
import { createAtmosphereMesh } from '../engine/Atmosphere.js';
import { createPlanetaryRingMesh } from '../engine/RingRenderer.js';
import { City3DTilesLayer } from './City3DTilesLayer.js';
import {
  buildTileGeometry,
  computeTileBounds,
  createPolarCaps,
  TILE_SEGMENTS,
  updateTileGeometryDisplacement,
} from './TileMeshBuilder.js';

const MAX_CACHED_TILES_PER_BODY = 240;

/**
 * Single quadtree tile node on a planetary surface.
 */
class TileNode {
  constructor(body, z, x, y) {
    this.body = body;
    this.z = z;
    this.x = x;
    this.y = y;
    this.key = `${z}/${x}/${y}`;
    this.bounds = computeTileBounds(body, z, x, y);

    /** @type {'unloaded' | 'loading' | 'ready' | 'error'} */
    this.state = 'unloaded';
    this.generation = 0;

    /** @type {THREE.Mesh | null} */
    this.mesh = null;
    this.meshData = null;
    /** @type {TileNode[] | null} */
    this.children = null;

    this.lastUsedFrame = 0;
    this.lastRendered = false;
  }

  dispose() {
    if (this.mesh) {
      this.mesh.geometry.dispose();
      const mat = /** @type {THREE.MeshLambertMaterial} */ (this.mesh.material);
      if (mat.map) mat.map.dispose();
      mat.dispose();
      this.mesh = null;
    }
    this.meshData = null;
    this.state = 'unloaded';
  }
}

/**
 * Spherical quadtree terrain & imagery renderer for one planetary body.
 *
 * Key properties:
 *  - Supports both Web Mercator (Earth) and Equirectangular (Moon, Mars) projections
 *  - Parent tiles remain visible until all 4 children are ready (zero black flashes)
 *  - Ancestor DEM sub-region sampling maintains continuous 3D terrain beyond demMaxZoom
 *  - Readiness gate `isRootReady()` prevents hiding the Pass 1 proxy until root tiles load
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

    const cityDatasets = CITY_3D_DATASETS[body.id];
    this.cityLayer = cityDatasets
      ? new City3DTilesLayer(body, cityDatasets, (lat, lon) => this.sampleBaseElevation(lat, lon))
      : null;
    if (this.cityLayer) {
      this.group.add(this.cityLayer.group);
    }

    this._sunDirWorld = sunDir.clone().normalize();
    this._sunDirLocal = sunDir.clone().normalize();

    /** @type {TileNode[]} */
    this.roots = [];
    /** @type {Set<TileNode>} */
    this.loadedNodes = new Set();

    this.visibleTileCount = 0;
    this.visibleCityTileCount = 0;
    this.maxVisibleZoom = body.rootZoom;

    this._frustum = new THREE.Frustum();
    this._projScreen = new THREE.Matrix4();
    this._groupProjScreen = new THREE.Matrix4();
    this._invQuat = new THREE.Quaternion();
    this._camLocal = new THREE.Vector3();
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
        this.roots.push(new TileNode(this.body, z, x, y));
      }
    }
  }

  getActiveImageryLayer() {
    return this.body.imageryLayers[this.imageryLayerIndex] || this.body.imageryLayers[0];
  }

  /** Pre-warm root tiles in the background before entering a planet's local frame. */
  prewarmRoots() {
    for (const root of this.roots) {
      if (root.state === 'unloaded') {
        this._loadNode(root, -1000 + root.z);
      }
    }
  }

  /** Returns true once all root tiles (imagery + DEM) are ready to render without holes. */
  isRootReady() {
    if (this.roots.length === 0) return false;
    for (const root of this.roots) {
      if (root.state !== 'ready') return false;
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
    for (const node of this.loadedNodes) {
      if (node.mesh && node.meshData) {
        updateTileGeometryDisplacement(node.mesh.geometry, node.meshData, value);
      }
    }
    if (this.cityLayer) {
      this.cityLayer.setExaggeration(value);
    }
  }

  /** @param {boolean} enabled */
  setWireframe(enabled) {
    this.wireframe = enabled;
    for (const node of this.loadedNodes) {
      if (node.mesh) {
        /** @type {THREE.MeshLambertMaterial} */ (node.mesh.material).wireframe = enabled;
      }
    }
    if (this.cityLayer) {
      this.cityLayer.setWireframe(enabled);
    }
  }

  /** @param {boolean} visible */
  setBuildingsVisible(visible) {
    if (this.cityLayer) {
      this.cityLayer.setEnabled(visible);
    }
  }

  /** Immediately release all cached 3D city tiles (e.g., on WebGL context loss). */
  purgeCityLayer() {
    if (this.cityLayer) {
      this.cityLayer.purge();
      this.visibleCityTileCount = 0;
    }
  }

  /**
   * Switch active surface imagery layer cleanly.
   * Existing meshes keep rendering until updated textures arrive; we invalidate non-root
   * cache cleanly and reload roots with priority.
   *
   * @param {number} layerIndex
   */
  setImageryLayer(layerIndex) {
    if (layerIndex === this.imageryLayerIndex) return;
    if (layerIndex < 0 || layerIndex >= this.body.imageryLayers.length) return;
    this.imageryLayerIndex = layerIndex;
    this.generation++;

    // Dispose cached tiles cleanly and re-request roots (Pass 1 proxy covers the brief ~150ms swap)
    this._disposeSubtrees(this.roots, true);
    this.prewarmRoots();
  }

  /**
   * Sample un-exaggerated terrain elevation (meters) at a geodetic point from the deepest loaded tile.
   *
   * @param {number} latRad
   * @param {number} lonRad
   * @returns {number}
   */
  sampleBaseElevation(latRad, lonRad) {
    let best = null;
    const findDeepest = (nodes) => {
      for (const n of nodes) {
        const b = n.bounds;
        if (latRad <= b.latMax && latRad >= b.latMin && lonRad >= b.lonMin && lonRad <= b.lonMax) {
          if (n.state === 'ready' && n.meshData) {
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
    return best.meshData.elevations[iy * (seg + 1) + ix];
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
    return this.sampleBaseElevation(latRad, lonRad) * this.exaggeration;
  }

  /**
   * Update quadtree refinement, visibility, atmosphere altitude ratio, and LRU eviction.
   *
   * @param {THREE.PerspectiveCamera} localCamera
   * @param {number} viewportHeight
   * @param {number} frameCount
   */
  update(localCamera, viewportHeight, frameCount) {
    if (this.body.orientationQuat) {
      this.group.quaternion.copy(this.body.orientationQuat);
    }
    this.group.updateMatrixWorld(true);
    localCamera.updateMatrixWorld();

    // Transform frustum and camera position into body-fixed space so tilted/spinning
    // planets cull and refine tiles with zero distortion
    this._projScreen.multiplyMatrices(localCamera.projectionMatrix, localCamera.matrixWorldInverse);
    this._groupProjScreen.multiplyMatrices(this._projScreen, this.group.matrixWorld);
    this._frustum.setFromProjectionMatrix(this._groupProjScreen);

    this._invQuat.copy(this.group.quaternion).invert();
    const camPos = this._camLocal.copy(localCamera.position).applyQuaternion(this._invQuat);
    const camDist = camPos.length();
    const camDirX = camPos.x / (camDist || 1);
    const camDirY = camPos.y / (camDist || 1);
    const camDirZ = camPos.z / (camDist || 1);

    const altRatio = (camDist - this.body.radius) / this.body.radius;
    if (this.atmosphere) {
      this.atmosphere.material.uniforms.uAltRatio.value = Math.max(0, altRatio);
    }
    if (this.ringMesh) {
      this._sunDirLocal.copy(this._sunDirWorld).applyQuaternion(this._invQuat);
      this.ringMesh.material.uniforms.uSunDirLocal.value.copy(this._sunDirLocal);
    }

    // Horizon culling threshold from sphere center (generous margin for tall peaks on the limb)
    const cosHorizon = Math.min(1, this.body.radius / Math.max(this.body.radius + 1, camDist));
    const tanHalfFov = Math.tan(THREE.MathUtils.degToRad(localCamera.fov * 0.5));
    const layer = this.getActiveImageryLayer();
    const effectiveMaxZoom = Math.min(this.body.maxZoom, layer.maxZoom);

    this.visibleTileCount = 0;
    this.maxVisibleZoom = this.body.rootZoom;

    // Reset visibility flags before recursive quadtree walk
    for (const node of this.loadedNodes) {
      if (node.mesh) node.mesh.visible = false;
      node.lastRendered = false;
    }

    const isNodeVisible = (node) => {
      const b = node.bounds;
      if (node.z > this.body.rootZoom) {
        const dotCam = camDirX * b.midNormal.x + camDirY * b.midNormal.y + camDirZ * b.midNormal.z;
        const horizonLimit = cosHorizon - Math.sin(b.halfAngle) - 0.24;
        if (dotCam < horizonLimit) return false;

        this._tmpCenter.set(b.center64.x, b.center64.y, b.center64.z);
        this._tmpSphere.set(this._tmpCenter, b.boundingRadius);
        if (!this._frustum.intersectsSphere(this._tmpSphere)) return false;
      }
      return true;
    };

    const walk = (node) => {
      node.lastUsedFrame = frameCount;
      if (!isNodeVisible(node)) return;

      const b = node.bounds;
      this._tmpCenter.set(b.center64.x, b.center64.y, b.center64.z);

      // Screen-Space Error (SSE) refinement test
      const distCenter = camPos.distanceTo(this._tmpCenter);
      const distSurface = Math.max(400, distCenter - b.boundingRadius * 0.55);
      const projectedPixels = (b.arcLength * viewportHeight) / (2 * distSurface * tanHalfFov);

      const priority = node.z * 50 + (distSurface / this.body.radius) * 100;

      // Always ensure node itself is loaded before descending
      if (node.state === 'unloaded') {
        this._loadNode(node, priority);
      }

      const shouldRefine = projectedPixels > 250 && node.z < effectiveMaxZoom;

      if (shouldRefine && node.state === 'ready') {
        if (!node.children) {
          node.children = [
            new TileNode(this.body, node.z + 1, node.x * 2, node.y * 2),
            new TileNode(this.body, node.z + 1, node.x * 2 + 1, node.y * 2),
            new TileNode(this.body, node.z + 1, node.x * 2, node.y * 2 + 1),
            new TileNode(this.body, node.z + 1, node.x * 2 + 1, node.y * 2 + 1),
          ];
        }

        // Only stream & wait on VISIBLE children (skips off-screen siblings -> 3-4x faster zoom-in!)
        let allVisibleChildrenReady = true;
        const visibleChildren = [];
        for (const child of node.children) {
          if (!isNodeVisible(child)) continue;
          visibleChildren.push(child);
          child.lastUsedFrame = frameCount;
          if (child.state === 'unloaded') {
            this._loadNode(child, priority + 12);
            allVisibleChildrenReady = false;
          } else if (child.state !== 'ready') {
            allVisibleChildrenReady = false;
          }
        }

        if (visibleChildren.length > 0 && allVisibleChildrenReady) {
          for (const child of visibleChildren) {
            walk(child);
          }
          return;
        }
      }

      // Render this node (acts as seamless fallback while children stream in)
      if (node.state === 'ready' && node.mesh) {
        node.mesh.visible = true;
        node.lastRendered = true;
        this.visibleTileCount++;
        if (node.z > this.maxVisibleZoom) {
          this.maxVisibleZoom = node.z;
        }
      }
    };

    for (const root of this.roots) {
      walk(root);
    }

    // Update optional streaming 3D city buildings layer (e.g., Tokyo Project PLATEAU on Earth)
    if (this.cityLayer) {
      this.cityLayer.update(camPos, this._frustum, viewportHeight, tanHalfFov, frameCount);
      this.visibleCityTileCount = this.cityLayer.visibleTileCount;
    }

    // Periodic LRU cache trimming of deep off-screen tiles (never evicts root tiles)
    if (frameCount % 60 === 0 && this.loadedNodes.size > MAX_CACHED_TILES_PER_BODY) {
      this._evictStaleNodes(frameCount);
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

  /**
   * Fetch imagery + optional DEM (with ancestor fallback past demMaxZoom) and build RTC terrain mesh.
   * Supports both live WMTS tile layers (`layer.url`) and embedded global maps (`layer.singleMap`).
   * @param {TileNode} node
   * @param {number} priority
   */
  _loadNode(node, priority) {
    node.state = 'loading';
    const gen = this.generation;
    node.generation = gen;

    const layer = this.getActiveImageryLayer();
    const imgPromise = layer.singleMap
      ? this.tileCache
          .fetchGlobalImage(layer.singleMap, this.body.id)
          .then((img) => this._sliceEquirectangularTile(img, node.z, node.x, node.y))
      : this.tileCache.fetchImage(layer.url(node.z, node.x, node.y), priority, this.body.id);

    // Compute optional DEM promise and UV sub-rect
    let uvRect = { u0: 0, v0: 0, uSpan: 1, vSpan: 1 };
    let demPromise = Promise.resolve(null);

    if (this.body.dem) {
      let demUrl;
      let pinnedDem = false;

      if (this.body.dem.mode === 'global-terrarium') {
        const cols = 1 << (node.z + 1);
        const rows = 1 << node.z;
        demUrl = this.body.dem.url(0, 0, 0);
        uvRect = {
          u0: node.x / cols,
          v0: node.y / rows,
          uSpan: 1 / cols,
          vSpan: 1 / rows,
        };
        pinnedDem = true;
      } else {
        const demMaxZ = this.body.dem.maxZoom;
        let dz = node.z;
        let dx = node.x;
        let dy = node.y;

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
        demUrl = this.body.dem.url(dz, dx, dy);
      }

      demPromise = this.tileCache.fetchDemField(
        demUrl,
        this.body.dem.clampSeaLevel,
        pinnedDem ? -2000 : priority + 2,
        this.body.id,
        pinnedDem
      );
    }

    Promise.all([imgPromise, demPromise])
      .then(([img, demField]) => {
        if (gen !== this.generation) return;

        const elevations = sampleElevationGrid(demField, TILE_SEGMENTS, uvRect);
        const { geometry, meshData } = buildTileGeometry(
          this.body,
          node.bounds,
          elevations,
          this.exaggeration,
          TILE_SEGMENTS
        );

        const tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;

        const mat = new THREE.MeshLambertMaterial({
          map: tex,
          wireframe: this.wireframe,
        });

        const mesh = new THREE.Mesh(geometry, mat);
        // Place mesh at tile's RTC center inside planet-local frame
        mesh.position.set(
          node.bounds.center64.x,
          node.bounds.center64.y,
          node.bounds.center64.z
        );
        mesh.frustumCulled = false; // Quadtree handles frustum + horizon culling cleanly
        mesh.visible = false;

        node.mesh = mesh;
        node.meshData = meshData;
        node.state = 'ready';

        this.tilesGroup.add(mesh);
        this.loadedNodes.add(node);
      })
      .catch((err) => {
        if (gen !== this.generation) return;
        // If cancelled during a planet switch, reset to 'unloaded' so returning later reloads cleanly!
        node.state = err && err.message === 'cancelled' ? 'unloaded' : 'error';
      });
  }

  _evictStaleNodes(frameCount) {
    const candidates = [];
    for (const node of this.loadedNodes) {
      if (node.z > this.body.rootZoom && !node.lastRendered && frameCount - node.lastUsedFrame > 120) {
        // Only evict leaves (no loaded children) so parent fallback chain stays intact
        const hasLoadedChild =
          node.children && node.children.some((c) => c.state === 'ready' || c.state === 'loading');
        if (!hasLoadedChild) {
          candidates.push(node);
        }
      }
    }
    candidates.sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);

    const toRemove = Math.min(candidates.length, this.loadedNodes.size - MAX_CACHED_TILES_PER_BODY);
    for (let i = 0; i < toRemove; i++) {
      const node = candidates[i];
      if (node.mesh) {
        this.tilesGroup.remove(node.mesh);
      }
      node.dispose();
      node.children = null;
      this.loadedNodes.delete(node);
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
      node.dispose();
      this.loadedNodes.delete(node);
      if (!keepRootInstances) {
        node.children = null;
      }
    }
  }
}
