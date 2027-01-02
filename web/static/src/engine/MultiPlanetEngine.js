import * as THREE from 'three';
import { BODIES, BODY_MAP, SYSTEM_VIEW } from '../config/bodies.js';
import { clamp, normalize64, sub64 } from '../math/float64.js';
import {
  BASE_ORBIT_DAYS_PER_SEC,
  BASE_SPIN_DAYS_PER_SEC,
  updateSystemState,
} from '../math/orbits.js';
import { SpaceScene } from './SpaceScene.js';
import { SunGlobe } from './SunRenderer.js';
import { CometGlobe } from './CometRenderer.js';
import { TileCache } from '../terrain/TileCache.js';
import { QuadtreeGlobe } from '../terrain/QuadtreeGlobe.js';
import { FlightController } from '../camera/FlightController.js';

const ORIGIN_64 = { x: 0, y: 0, z: 0 };

/**
 * Decoupled Multi-Planetary 3D Solar System Engine.
 *
 * Architecture:
 *  - Heliocentric Float64 coordinates & realistic axial orientations derived from J2000
 *    Keplerian elements and sidereal periods (accelerated 1x baseline: 10s Earth rotation,
 *    3600s Earth orbit, scalable from 0.01x to 100x).
 *  - Pass 1 (SpaceScene): floating-origin starfield, radiant Sun, true 3D orbital paths,
 *    heliocentric PointLight, distant proxies + locator beacons, and System overview.
 *  - Clear depth buffer
 *  - Pass 2 (LocalScene): high-res quadtree terrain (planets/moons) or full-detail procedural
 *    photosphere + volumetric corona + prominences (Sun) centered at (0,0,0).
 */
export class MultiPlanetEngine {
  /**
   * @param {HTMLElement} container
   */
  constructor(container) {
    this.container = container;
    this.frameCount = 0;
    this.elapsedSec = 0;
    this.running = false;
    this._lastTime = 0;
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this.fps = 60;

    // Live solar-system physics simulation clock
    this.simPlaying = false;
    this.simSpeed = 1.0; // Range: 0.01x (100x slower) .. 100x (100x faster)
    this.simOrbitDays = 0.0;
    this.simSpinDays = 0.0;

    // Active view mode: 'body' (anchored to activeBodyId) or 'system' (heliocentric overview)
    /** @type {'body' | 'system'} */
    this.viewMode = 'body';

    // WebGLRenderer configured for explicit two-pass depth-cleared rendering
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight
    );
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    container.appendChild(this.renderer.domElement);

    // Defensive guard against GPU memory pressure / WebGL context loss
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.purge3DBuildings();
    });

    // Pass 1: Floating-origin heliocentric Space Scene
    this.spaceScene = new SpaceScene();

    // Pass 2: Local Body Scene (active body centered at origin)
    this.localScene = new THREE.Scene();
    this.localCamera = new THREE.PerspectiveCamera(48, 1, 1000, 1e9);

    // Lighting matches SpaceScene so proxy <-> local swap has zero brightness shift
    this.localAmbient = new THREE.AmbientLight('#92add4', 0.44);
    this.localScene.add(this.localAmbient);

    this.localSun = new THREE.DirectionalLight('#fff8ee', 1.9);
    this.localScene.add(this.localSun);

    // Shared tile fetch queue + per-body renderer instances
    this._tmpSunDir = new THREE.Vector3(0, 1, 0);
    this._tmpInvQuat = new THREE.Quaternion();
    this.tileCache = new TileCache(20, 260);
    /** @type {Map<string, QuadtreeGlobe | SunGlobe | CometGlobe>} */
    this.globes = new Map();
    for (const body of BODIES) {
      if (body.type === 'star') {
        this.globes.set(body.id, new SunGlobe(body));
      } else if (body.type === 'comet') {
        this.globes.set(body.id, new CometGlobe(body));
      } else {
        const sunDir = this._computeBodySunDir(body);
        this.globes.set(body.id, new QuadtreeGlobe(body, this.tileCache, sunDir));
      }
    }

    // Activate Earth initially (with Sun, Earth, Moon, Mars in catalog order)
    this.activeBodyId = 'earth';
    this._attachActiveGlobe('earth');

    // Camera & seamless flight controller
    this.flightController = new FlightController(this.renderer.domElement, {
      getActiveBody: () => this.getActiveBody(),
      getAllBodies: () => BODIES,
      getBodyById: (id) => BODY_MAP[id],
      getSystemViewConfig: () => SYSTEM_VIEW,
      sampleTerrainElevation: (latRad, lonRad) =>
        this.getActiveGlobe().sampleDisplacedElevation(latRad, lonRad),
      pickDistantBody: (ndc) =>
        this.spaceScene.pickDistantBody(
          ndc,
          this.viewMode === 'system' ? null : this.activeBodyId
        ),
      pickLocalSurface: (ndc) =>
        this.viewMode === 'system' ? null : this._pickLocalSphere(ndc),
      onPrewarmBody: (bodyId) => this.prewarmBody(bodyId),
      onSwitchActiveBody: (bodyId) => this.setActiveBody(bodyId),
      onViewModeChange: (mode) => this._setViewMode(mode),
    });

    // Decoupled HUD listeners
    /** @type {Set<(telemetry: any) => void>} */
    this._telemetryListeners = new Set();
    /** @type {Set<(bodyId: string) => void>} */
    this._bodyChangeListeners = new Set();
    /** @type {Set<(mode: 'body' | 'system', bodyId: string) => void>} */
    this._viewChangeListeners = new Set();
    /** @type {Set<(state: { playing: boolean, speed: number, orbitDays: number, spinDays: number }) => void>} */
    this._simStateListeners = new Set();
    /** @type {Set<(labels: any[]) => void>} */
    this._labelListeners = new Set();
    this._lastTelemetryPush = 0;

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  /**
   * Compute physical unit vector from `body` toward the Sun at (0, 0, 0).
   * @param {import('../config/bodies.js').BodyConfig} body
   */
  _computeBodySunDir(body, out = new THREE.Vector3()) {
    if (body.type === 'star') {
      return out.set(0, 1, 0);
    }
    const sunPos = BODY_MAP.sun ? BODY_MAP.sun.position64 : ORIGIN_64;
    const u = normalize64(sub64(sunPos, body.position64));
    return out.set(u.x, u.y, u.z);
  }

  _syncLocalLighting(body) {
    if (body.type === 'star') return;
    const sunDir = this._computeBodySunDir(body, this._tmpSunDir);
    this.localSun.position.copy(sunDir).multiplyScalar(1e8);
    const globe = this.globes.get(body.id);
    if (globe) {
      globe.setSunDirection(sunDir);
    }
  }

  getBodies() {
    return BODIES;
  }

  getSystemViewConfig() {
    return SYSTEM_VIEW;
  }

  getViewMode() {
    return this.viewMode;
  }

  getActiveBody() {
    return BODY_MAP[this.activeBodyId];
  }

  getActiveGlobe() {
    return this.globes.get(this.activeBodyId);
  }

  getSimState() {
    return {
      playing: this.simPlaying,
      speed: this.simSpeed,
      orbitDays: this.simOrbitDays,
      spinDays: this.simSpinDays,
    };
  }

  setPlaying(playing) {
    const next = Boolean(playing);
    if (next === this.simPlaying) return;
    this.simPlaying = next;
    this._emitSimState();
  }

  togglePlay() {
    this.setPlaying(!this.simPlaying);
    return this.simPlaying;
  }

  /** Set simulation speed multiplier in [0.01, 100] (100x slower .. 100x faster than 1x baseline). */
  setSimSpeed(speed) {
    const next = clamp(Number(speed) || 1.0, 0.01, 100);
    this.simSpeed = next;
    this._emitSimState();
  }

  _emitSimState() {
    const state = this.getSimState();
    for (const cb of this._simStateListeners) {
      cb(state);
    }
  }

  _setViewMode(mode) {
    if (mode !== 'body' && mode !== 'system') return;
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    if (mode === 'system') {
      this.tileCache.dropQueuedExcept('__none__');
    }
    for (const cb of this._viewChangeListeners) {
      cb(this.viewMode, this.activeBodyId);
    }
  }

  /** Pre-warm root tiles for a destination body before switching active origin. */
  prewarmBody(bodyId) {
    const globe = this.globes.get(bodyId);
    if (globe) globe.prewarmRoots();
  }

  /**
   * Atomically swap the active floating-origin body attached to Pass 2 (`localScene`).
   */
  setActiveBody(bodyId) {
    if (!BODY_MAP[bodyId]) return;
    const bodyChanged = bodyId !== this.activeBodyId;
    const modeChanged = this.viewMode !== 'body';
    if (!bodyChanged && !modeChanged) return;

    this.viewMode = 'body';
    if (bodyChanged) {
      this.tileCache.dropQueuedExcept(bodyId);
      this._attachActiveGlobe(bodyId);
      for (const cb of this._bodyChangeListeners) {
        cb(bodyId);
      }
    }
    for (const cb of this._viewChangeListeners) {
      cb(this.viewMode, this.activeBodyId);
    }
  }

  _attachActiveGlobe(bodyId) {
    const prevGlobe = this.globes.get(this.activeBodyId);
    if (prevGlobe && prevGlobe.group.parent === this.localScene) {
      this.localScene.remove(prevGlobe.group);
    }
    this.activeBodyId = bodyId;
    const nextBody = BODY_MAP[bodyId];
    const nextGlobe = this.globes.get(bodyId);
    if (nextGlobe && nextBody) {
      this.localScene.add(nextGlobe.group);
      this._syncLocalLighting(nextBody);
      nextGlobe.prewarmRoots();
    }
  }

  /** Fly seamlessly to any body's default orbital view (Sun, Earth, Moon, Mars). */
  flyToBody(bodyId) {
    this.flightController.flyToBody(bodyId);
  }

  /** Fly seamlessly to a specific landmark on any body. */
  flyToLandmark(bodyId, landmark) {
    this.flightController.flyToSurface(bodyId, landmark);
  }

  /** Fly seamlessly to the heliocentric System overview (or a specific vantage angle). */
  flyToSystem(vantage = SYSTEM_VIEW.defaultView) {
    this.flightController.flyToSystem(vantage);
  }

  /** Adjust terrain elevation relief exaggeration across all planetary bodies live. */
  setTerrainExaggeration(value) {
    for (const globe of this.globes.values()) {
      globe.setExaggeration(value);
    }
  }

  /** Adjust night-side ambient fill light identically across Pass 1, Pass 2, and rings. */
  setAmbientIntensity(value) {
    const clamped = Math.max(0.04, Math.min(1.0, value));
    this.localAmbient.intensity = clamped;
    this.spaceScene.setAmbientIntensity(clamped);
    for (const globe of this.globes.values()) {
      if (typeof globe.setAmbientIntensity === 'function') {
        globe.setAmbientIntensity(clamped);
      }
    }
  }

  /** Switch imagery / spectral layer on the active body and keep Pass 1 proxy synced. */
  setActiveImageryLayer(layerIndex) {
    const globe = this.getActiveGlobe();
    const body = this.getActiveBody();
    globe.setImageryLayer(layerIndex);
    const layer = body.imageryLayers[layerIndex];
    if (!layer) return;

    if (body.type === 'star') {
      this.spaceScene.setSunMode(layer.solarMode ?? 0);
    } else if (body.type !== 'comet') {
      this.spaceScene.refreshProxyTexture(body.id, layer);
    }
  }

  /** Toggle 3D Keplerian orbital paths in Pass 1. */
  setOrbitsVisible(visible) {
    this.spaceScene.setOrbitsVisible(visible);
  }

  /** Backwards-compatible alias for toggling orbital paths. */
  setGuidesVisible(visible) {
    this.setOrbitsVisible(visible);
  }

  /** Toggle streaming 3D city buildings overlay on supported planets (e.g., Earth / Tokyo). */
  setBuildingsVisible(visible) {
    for (const globe of this.globes.values()) {
      if (typeof globe.setBuildingsVisible === 'function') {
        globe.setBuildingsVisible(visible);
      }
    }
  }

  /** Return true if `bodyId` has a streaming 3D city buildings layer attached. */
  has3DBuildings(bodyId) {
    const globe = this.globes.get(bodyId);
    return Boolean(globe && globe.cityLayer);
  }

  /** Immediately free all cached 3D city meshes/textures across all bodies. */
  purge3DBuildings() {
    for (const globe of this.globes.values()) {
      if (typeof globe.purgeCityLayer === 'function') {
        globe.purgeCityLayer();
      }
    }
  }

  /** Toggle surface mesh wireframe overlay. */
  setWireframe(enabled) {
    this.spaceScene.setSunWireframe(enabled);
    for (const globe of this.globes.values()) {
      globe.setWireframe(enabled);
    }
  }

  /** Subscribe to throttled (~10 Hz) HUD telemetry updates. */
  onTelemetry(callback) {
    this._telemetryListeners.add(callback);
    return () => this._telemetryListeners.delete(callback);
  }

  /** Subscribe to active body changes (e.g. mid-flight origin swap). */
  onBodyChange(callback) {
    this._bodyChangeListeners.add(callback);
    return () => this._bodyChangeListeners.delete(callback);
  }

  /** Subscribe to view mode or active body changes (including System view transitions). */
  onViewChange(callback) {
    this._viewChangeListeners.add(callback);
    return () => this._viewChangeListeners.delete(callback);
  }

  /** Subscribe to play/pause and speed changes. */
  onSimStateChange(callback) {
    this._simStateListeners.add(callback);
    return () => this._simStateListeners.delete(callback);
  }

  /** Subscribe to per-frame projected body coordinates (used for smooth 60fps System view labels). */
  onProjectedBodies(callback) {
    this._labelListeners.add(callback);
    return () => this._labelListeners.delete(callback);
  }

  /** Analytical ray-sphere hit on the active body (converted into body-fixed lat/lon). */
  _pickLocalSphere(ndc) {
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.localCamera);
    const body = this.getActiveBody();
    const sphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), body.radius);
    const hit = new THREE.Vector3();
    if (!raycaster.ray.intersectSphere(sphere, hit)) return null;

    if (body.orientationQuat) {
      this._tmpInvQuat.copy(body.orientationQuat).invert();
      hit.applyQuaternion(this._tmpInvQuat);
    }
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
    const safeDt = Math.min(dt, 0.12);
    this.frameCount++;
    this.elapsedSec += safeDt;

    // Smooth FPS counter
    this._fpsAccum += dt;
    this._fpsFrames++;
    if (this._fpsAccum >= 0.5) {
      this.fps = Math.round(this._fpsFrames / this._fpsAccum);
      this._fpsAccum = 0;
      this._fpsFrames = 0;
    }

    // 1. Advance solar system physics (heliocentric Keplerian orbits + realistic axial spins)
    if (this.simPlaying) {
      const scaledDt = safeDt * this.simSpeed;
      this.simOrbitDays += scaledDt * BASE_ORBIT_DAYS_PER_SEC;
      this.simSpinDays += scaledDt * BASE_SPIN_DAYS_PER_SEC;
      updateSystemState(BODIES, this.simOrbitDays, this.simSpinDays);
      this.spaceScene.refreshOrbitTrails(this.simOrbitDays);
    }

    // 2. Advance camera & flight controller (tracks moving bodies and atomic origin swaps)
    this.flightController.update(dt);

    const activeBody = this.getActiveBody();
    const activeGlobe = this.getActiveGlobe();
    const isSystemView = this.viewMode === 'system';
    const camWorld64 = this.flightController.cameraWorldPos64;
    const camQuat = this.flightController.cameraQuat;

    const viewportWidth = this.renderer.domElement.clientWidth || window.innerWidth;
    const viewportHeight = this.renderer.domElement.clientHeight || window.innerHeight;
    const aspect = viewportWidth / Math.max(1, viewportHeight);

    // 3. Evaluate Pass 2 local body scene (disabled while in System overview)
    let localReadyToShow = false;
    if (!isSystemView) {
      const localCamPos64 = sub64(camWorld64, activeBody.position64);
      const camDist = Math.hypot(localCamPos64.x, localCamPos64.y, localCamPos64.z);
      const altitude = Math.max(10, camDist - activeBody.radius);

      const near = Math.max(5, Math.min(altitude * 0.035, activeBody.radius * 0.45));
      const horizonDist = Math.sqrt(
        Math.max(0, camDist * camDist - activeBody.radius * activeBody.radius)
      );
      const farScale = activeBody.type === 'comet' ? 50.0 : activeBody.rings ? 4.5 : 3.0;
      const far = Math.max(camDist + activeBody.radius * farScale, horizonDist * 2.5);

      this.localCamera.position.set(localCamPos64.x, localCamPos64.y, localCamPos64.z);
      this.localCamera.quaternion.copy(camQuat);
      this.localCamera.near = near;
      this.localCamera.far = far;
      this.localCamera.updateProjectionMatrix();

      this._syncLocalLighting(activeBody);

      const localPassFactor = activeBody.localPassRadiusFactor ?? 5.2;
      const localPassLimit =
        activeBody.type === 'comet'
          ? Math.max(activeBody.radius * localPassFactor, 250_000)
          : activeBody.radius * localPassFactor;
      // Stars render exclusively via the unified high-detail rig in Pass 1 (SpaceScene)
      const useLocalPass = activeBody.type !== 'star' && camDist < localPassLimit;
      if (useLocalPass) {
        activeGlobe.update(this.localCamera, viewportHeight, this.frameCount, this.elapsedSec);
      }
      localReadyToShow = useLocalPass && activeGlobe.isRootReady();
    }

    // 4. Sync Pass 1 floating-origin SpaceScene
    this.spaceScene.update(
      camWorld64,
      camQuat,
      aspect,
      isSystemView ? null : this.activeBodyId,
      localReadyToShow,
      this.elapsedSec
    );

    // 5. Two-Pass Render: SpaceScene -> Clear Depth -> LocalScene (when close to active body)
    this.renderer.clear(true, true, true);
    this.renderer.render(this.spaceScene.scene, this.spaceScene.camera);

    if (localReadyToShow) {
      this.renderer.clearDepth();
      this.renderer.render(this.localScene, this.localCamera);
    }

    // 6. Push smooth 60fps projected body screen positions for System view labels
    if (this._labelListeners.size > 0) {
      const labels = isSystemView
        ? this.spaceScene.projectBodies(viewportWidth, viewportHeight)
        : [];
      for (const cb of this._labelListeners) {
        cb(labels);
      }
    }

    // 7. Push throttled telemetry (~10 Hz) to any subscribed HUD
    if (now - this._lastTelemetryPush > 100) {
      this._lastTelemetryPush = now;
      const snap = this.flightController.getTelemetrySnapshot();
      const payload = {
        viewMode: this.viewMode,
        bodyId: isSystemView ? SYSTEM_VIEW.id : activeBody.id,
        bodyType: isSystemView ? 'overview' : activeBody.type,
        bodyName: isSystemView ? SYSTEM_VIEW.name : activeBody.name,
        latDeg: snap.latDeg,
        lonDeg: snap.lonDeg,
        altitudeMeters: snap.altitudeMeters,
        isFlying: snap.isFlying,
        visibleTiles: localReadyToShow ? activeGlobe.visibleTileCount : 0,
        cityTiles: localReadyToShow ? activeGlobe.visibleCityTileCount || 0 : 0,
        maxZoom: localReadyToShow ? activeGlobe.maxVisibleZoom : 0,
        localReady: localReadyToShow,
        simPlaying: this.simPlaying,
        simSpeed: this.simSpeed,
        simOrbitDays: this.simOrbitDays,
        simSpinDays: this.simSpinDays,
        fps: this.fps,
      };
      for (const cb of this._telemetryListeners) {
        cb(payload);
      }
    }
  }
}
