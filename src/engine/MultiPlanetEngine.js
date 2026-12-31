import * as THREE from 'three';
import { BODIES, BODY_MAP } from '../config/bodies.js';
import { DEG2RAD, geodeticToUnit, sub64 } from '../math/float64.js';
import { SpaceScene } from './SpaceScene.js';
import { TileCache } from '../terrain/TileCache.js';
import { QuadtreeGlobe } from '../terrain/QuadtreeGlobe.js';
import { FlightController } from '../camera/FlightController.js';

/**
 * Decoupled Multi-Planetary 3D Mapping Engine.
 *
 * Architecture:
 *  - Canonical coordinates stored in JS Float64 meters (compressed orbital spacing, true radii)
 *  - Pass 1 (SpaceScene): floating-origin starfield, Sun, guide arcs, and lightweight planet proxies
 *  - Clear depth buffer
 *  - Pass 2 (LocalScene): high-res quadtree imagery + 3D terrain for ONLY the active body centered at (0,0,0)
 *  - Zero-pop-in readiness gate: active planet's Pass 1 proxy stays visible until Pass 2 root tiles finish loading
 */
export class MultiPlanetEngine {
  /**
   * @param {HTMLElement} container
   */
  constructor(container) {
    this.container = container;
    this.frameCount = 0;
    this.running = false;
    this._lastTime = 0;
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this.fps = 60;

    // Initial solar direction (lon = -45°, lat = +20°) so Earth, Moon, and Mars landmarks have dramatic oblique light
    this.sunLonDeg = -45;
    this.sunLatDeg = 20;
    this.sunDir = this._computeSunVector(this.sunLonDeg, this.sunLatDeg);

    // WebGLRenderer configured for explicit two-pass depth-cleared rendering
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    container.appendChild(this.renderer.domElement);

    // Pass 1: Floating-origin Space Scene (stars + Sun + distant proxy planets)
    this.spaceScene = new SpaceScene(this.sunDir);

    // Pass 2: Local Planet Scene (active body centered at origin)
    this.localScene = new THREE.Scene();
    this.localCamera = new THREE.PerspectiveCamera(48, 1, 1000, 1e9);

    // Lighting matches SpaceScene so proxy <-> tiled swap has zero brightness shift
    this.localAmbient = new THREE.AmbientLight('#92add4', 0.44);
    this.localScene.add(this.localAmbient);

    this.localSun = new THREE.DirectionalLight('#fff8ee', 1.9);
    this.localSun.position.copy(this.sunDir).multiplyScalar(1e8);
    this.localScene.add(this.localSun);

    // Shared tile fetch queue + per-body QuadtreeGlobe instances
    this.tileCache = new TileCache(20, 260);
    /** @type {Map<string, QuadtreeGlobe>} */
    this.globes = new Map();
    for (const body of BODIES) {
      this.globes.set(body.id, new QuadtreeGlobe(body, this.tileCache, this.sunDir));
    }

    // Activate Earth initially and attach to Pass 2
    this.activeBodyId = 'earth';
    this._attachActiveGlobe('earth');

    // Camera & seamless flight controller
    this.flightController = new FlightController(this.renderer.domElement, {
      getActiveBody: () => this.getActiveBody(),
      getBodyById: (id) => BODY_MAP[id],
      sampleTerrainElevation: (latRad, lonRad) =>
        this.getActiveGlobe().sampleDisplacedElevation(latRad, lonRad),
      pickDistantBody: (ndc) => this.spaceScene.pickDistantBody(ndc, this.activeBodyId),
      pickLocalSurface: (ndc) => this._pickLocalSphere(ndc),
      onPrewarmBody: (bodyId) => this.prewarmBody(bodyId),
      onSwitchActiveBody: (bodyId) => this.setActiveBody(bodyId),
    });

    // Decoupled HUD listeners (throttled telemetry + instant body-change events)
    /** @type {Set<(telemetry: any) => void>} */
    this._telemetryListeners = new Set();
    /** @type {Set<(bodyId: string) => void>} */
    this._bodyChangeListeners = new Set();
    this._lastTelemetryPush = 0;

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  _computeSunVector(lonDeg, latDeg) {
    const u = geodeticToUnit(latDeg * DEG2RAD, lonDeg * DEG2RAD);
    return new THREE.Vector3(u.x, u.y, u.z).normalize();
  }

  getBodies() {
    return BODIES;
  }

  getActiveBody() {
    return BODY_MAP[this.activeBodyId];
  }

  getActiveGlobe() {
    return this.globes.get(this.activeBodyId);
  }

  /** Pre-warm root tiles for a destination body before switching active origin. */
  prewarmBody(bodyId) {
    const globe = this.globes.get(bodyId);
    if (globe) globe.prewarmRoots();
  }

  /**
   * Atomically swap the active floating-origin body attached to Pass 2 (`localScene`).
   * Camera world coordinates stay in Float64 so the swap is 100% invisible.
   */
  setActiveBody(bodyId) {
    if (!BODY_MAP[bodyId] || bodyId === this.activeBodyId) return;
    this.tileCache.dropQueuedExcept(bodyId);
    this._attachActiveGlobe(bodyId);
    for (const cb of this._bodyChangeListeners) {
      cb(bodyId);
    }
  }

  _attachActiveGlobe(bodyId) {
    const prevGlobe = this.globes.get(this.activeBodyId);
    if (prevGlobe && prevGlobe.group.parent === this.localScene) {
      this.localScene.remove(prevGlobe.group);
    }
    this.activeBodyId = bodyId;
    const nextGlobe = this.globes.get(bodyId);
    if (nextGlobe) {
      this.localScene.add(nextGlobe.group);
      nextGlobe.prewarmRoots();
    }
  }

  /** Fly seamlessly to a planet's default orbital view. */
  flyToBody(bodyId) {
    this.flightController.flyToBody(bodyId);
  }

  /** Fly seamlessly to a specific landmark on any planet. */
  flyToLandmark(bodyId, landmark) {
    this.flightController.flyToSurface(bodyId, landmark);
  }

  /** Adjust terrain elevation relief exaggeration across all bodies live. */
  setTerrainExaggeration(value) {
    for (const globe of this.globes.values()) {
      globe.setExaggeration(value);
    }
  }

  /** Rotate solar illumination longitude across both Pass 1 and Pass 2 simultaneously. */
  setSunLongitude(lonDeg) {
    this.sunLonDeg = lonDeg;
    this.sunDir = this._computeSunVector(this.sunLonDeg, this.sunLatDeg);
    this.spaceScene.setSunDirection(this.sunDir);
    this.localSun.position.copy(this.sunDir).multiplyScalar(1e8);
    for (const globe of this.globes.values()) {
      globe.setSunDirection(this.sunDir);
    }
  }

  /** Switch imagery layer on the active planet (also updates its Pass 1 proxy for seamless matching). */
  setActiveImageryLayer(layerIndex) {
    const globe = this.getActiveGlobe();
    const body = this.getActiveBody();
    globe.setImageryLayer(layerIndex);
    const layer = body.imageryLayers[layerIndex];
    if (layer) {
      this.spaceScene.refreshProxyTexture(body.id, layer);
    }
  }

  /** Toggle Pass 1 interplanetary guide arcs. */
  setGuidesVisible(visible) {
    this.spaceScene.setGuidesVisible(visible);
  }

  /** Toggle terrain mesh wireframe overlay (great for visualizing quadtree LOD patches). */
  setWireframe(enabled) {
    for (const globe of this.globes.values()) {
      globe.setWireframe(enabled);
    }
  }

  /** Subscribe to throttled (~10 Hz) HUD telemetry updates. */
  onTelemetry(callback) {
    this._telemetryListeners.add(callback);
    return () => this._telemetryListeners.delete(callback);
  }

  /** Subscribe to active planetary body changes (e.g. mid-flight origin swap). */
  onBodyChange(callback) {
    this._bodyChangeListeners.add(callback);
    return () => this._bodyChangeListeners.delete(callback);
  }

  /** Analytical ray-sphere hit on the active planet for double-click zoom. */
  _pickLocalSphere(ndc) {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.localCamera);
    const sphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), this.getActiveBody().radius);
    const hit = new THREE.Vector3();
    if (!raycaster.ray.intersectSphere(sphere, hit)) return null;
    const r = hit.length() || 1;
    return {
      latRad: Math.asin(Math.max(-1, Math.min(1, hit.y / r))),
      lonRad: Math.atan2(hit.x, hit.z),
    };
  }

  resize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    const aspect = w / Math.max(1, h);
    this.localCamera.aspect = aspect;
    this.localCamera.updateProjectionMatrix();
    this.spaceScene.camera.aspect = aspect;
    this.spaceScene.camera.updateProjectionMatrix();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._lastTime = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      this._tick(now);
    };
    requestAnimationFrame(loop);
  }

  _tick(now) {
    const dt = (now - this._lastTime) / 1000;
    this._lastTime = now;
    this.frameCount++;

    // Smooth FPS counter
    this._fpsAccum += dt;
    this._fpsFrames++;
    if (this._fpsAccum >= 0.5) {
      this.fps = Math.round(this._fpsFrames / this._fpsAccum);
      this._fpsAccum = 0;
      this._fpsFrames = 0;
    }

    // 1. Advance camera & flight controller (may synchronously trigger atomic origin swap!)
    this.flightController.update(dt);

    const activeBody = this.getActiveBody();
    const activeGlobe = this.getActiveGlobe();
    const camWorld64 = this.flightController.cameraWorldPos64;
    const camQuat = this.flightController.cameraQuat;

    // 2. Sync Pass 2 local camera in active-planet-local coordinates with tight dynamic clip planes
    const localCamPos64 = sub64(camWorld64, activeBody.position64);
    const camDist = Math.hypot(localCamPos64.x, localCamPos64.y, localCamPos64.z);
    const altitude = Math.max(100, camDist - activeBody.radius);

    const near = Math.max(120, Math.min(altitude * 0.08, activeBody.radius * 0.45));
    const horizonDist = Math.sqrt(Math.max(0, camDist * camDist - activeBody.radius * activeBody.radius));
    const far = Math.max(camDist + activeBody.radius * 2.2, horizonDist * 2.5);

    this.localCamera.position.set(localCamPos64.x, localCamPos64.y, localCamPos64.z);
    this.localCamera.quaternion.copy(camQuat);
    this.localCamera.near = near;
    this.localCamera.far = far;
    this.localCamera.updateProjectionMatrix();

    // 3. Update active planet quadtree streaming.
    // Keep Pass 2 strictly inside 5.2 planetary radii so distant worlds can pass
    // cleanly in front of each other with true depth occlusion during deep-space zoom-out.
    const viewportHeight = this.renderer.domElement.clientHeight || window.innerHeight;
    const useLocalPass = camDist < activeBody.radius * 5.2;
    if (useLocalPass) {
      activeGlobe.update(this.localCamera, viewportHeight, this.frameCount);
    }
    const localReadyToShow = useLocalPass && activeGlobe.isRootReady();

    // 4. Sync Pass 1 floating-origin space scene (hide active proxy ONLY once Pass 2 roots are ready)
    const aspect =
      (this.renderer.domElement.clientWidth || window.innerWidth) / Math.max(1, viewportHeight);
    this.spaceScene.update(camWorld64, camQuat, aspect, this.activeBodyId, localReadyToShow);

    // 5. Two-Pass Render: SpaceScene -> Clear Depth -> LocalScene
    this.renderer.clear(true, true, true);
    this.renderer.render(this.spaceScene.scene, this.spaceScene.camera);

    if (localReadyToShow) {
      this.renderer.clearDepth();
      this.renderer.render(this.localScene, this.localCamera);
    }

    // 6. Push throttled telemetry (~10 Hz) to any subscribed HUD
    if (now - this._lastTelemetryPush > 100) {
      this._lastTelemetryPush = now;
      const snap = this.flightController.getTelemetrySnapshot();
      const payload = {
        bodyId: activeBody.id,
        bodyName: activeBody.name,
        latDeg: snap.latDeg,
        lonDeg: snap.lonDeg,
        altitudeMeters: snap.altitudeMeters,
        isFlying: snap.isFlying,
        visibleTiles: localReadyToShow ? activeGlobe.visibleTileCount : 0,
        maxZoom: localReadyToShow ? activeGlobe.maxVisibleZoom : 0,
        fps: this.fps,
      };
      for (const cb of this._telemetryListeners) {
        cb(payload);
      }
    }
  }
}
