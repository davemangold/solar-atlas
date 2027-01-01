import * as THREE from 'three';
import { BODIES, BODY_MAP } from '../config/bodies.js';
import { normalize64, sub64 } from '../math/float64.js';
import { SpaceScene } from './SpaceScene.js';
import { SunGlobe } from './SunRenderer.js';
import { TileCache } from '../terrain/TileCache.js';
import { QuadtreeGlobe } from '../terrain/QuadtreeGlobe.js';
import { FlightController } from '../camera/FlightController.js';

const ORIGIN_64 = { x: 0, y: 0, z: 0 };

/**
 * Decoupled Multi-Planetary 3D Solar System Engine.
 *
 * Architecture:
 *  - Heliocentric Float64 coordinates derived from real J2000 Keplerian orbital elements
 *    with compressed interplanetary semi-major axes and true planetary/lunar radii
 *  - Pass 1 (SpaceScene): floating-origin starfield, radiant Sun, true 3D orbital paths,
 *    heliocentric PointLight, and lightweight distant planet/moon proxies
 *  - Clear depth buffer
 *  - Pass 2 (LocalScene): high-res quadtree terrain (planets/moons) or full-detail procedural
 *    photosphere + volumetric corona + prominences (Sun) centered at (0,0,0)
 *  - Zero-pop-in readiness gate: active body's Pass 1 proxy stays visible until Pass 2 is ready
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

    // Shared tile fetch queue + per-body renderer instances (SunGlobe for stars, QuadtreeGlobe for worlds)
    this._tmpSunDir = new THREE.Vector3(0, 1, 0);
    this.tileCache = new TileCache(20, 260);
    /** @type {Map<string, QuadtreeGlobe | SunGlobe>} */
    this.globes = new Map();
    for (const body of BODIES) {
      if (body.type === 'star') {
        this.globes.set(body.id, new SunGlobe(body));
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

  /** Adjust terrain elevation relief exaggeration across all planetary bodies live. */
  setTerrainExaggeration(value) {
    for (const globe of this.globes.values()) {
      globe.setExaggeration(value);
    }
  }

  /** Adjust night-side ambient fill light identically across Pass 1 and Pass 2. */
  setAmbientIntensity(value) {
    const clamped = Math.max(0.04, Math.min(1.0, value));
    this.localAmbient.intensity = clamped;
    this.spaceScene.setAmbientIntensity(clamped);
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
    } else {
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

  /** Toggle surface mesh wireframe overlay. */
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

  /** Subscribe to active body changes (e.g. mid-flight origin swap). */
  onBodyChange(callback) {
    this._bodyChangeListeners.add(callback);
    return () => this._bodyChangeListeners.delete(callback);
  }

  /** Analytical ray-sphere hit on the active body for double-click zoom. */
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
    this.elapsedSec += Math.min(dt, 0.12);

    // Smooth FPS counter
    this._fpsAccum += dt;
    this._fpsFrames++;
    if (this._fpsAccum >= 0.5) {
      this.fps = Math.round(this._fpsFrames / this._fpsAccum);
      this._fpsAccum = 0;
      this._fpsFrames = 0;
    }

    // 1. Advance camera & flight controller (may synchronously trigger atomic origin swap)
    this.flightController.update(dt);

    const activeBody = this.getActiveBody();
    const activeGlobe = this.getActiveGlobe();
    const camWorld64 = this.flightController.cameraWorldPos64;
    const camQuat = this.flightController.cameraQuat;

    // 2. Sync Pass 2 local camera in active-body-local coordinates with tight dynamic clip planes
    const localCamPos64 = sub64(camWorld64, activeBody.position64);
    const camDist = Math.hypot(localCamPos64.x, localCamPos64.y, localCamPos64.z);
    const altitude = Math.max(100, camDist - activeBody.radius);

    const near = Math.max(120, Math.min(altitude * 0.08, activeBody.radius * 0.45));
    const horizonDist = Math.sqrt(
      Math.max(0, camDist * camDist - activeBody.radius * activeBody.radius)
    );
    const far = Math.max(camDist + activeBody.radius * 3.0, horizonDist * 2.5);

    this.localCamera.position.set(localCamPos64.x, localCamPos64.y, localCamPos64.z);
    this.localCamera.quaternion.copy(camQuat);
    this.localCamera.near = near;
    this.localCamera.far = far;
    this.localCamera.updateProjectionMatrix();

    // Keep physical heliocentric direction synced for Pass 2 lighting
    this._syncLocalLighting(activeBody);

    // 3. Update active body local renderer inside its Pass 2 radius threshold
    const viewportHeight = this.renderer.domElement.clientHeight || window.innerHeight;
    const localPassFactor = activeBody.localPassRadiusFactor ?? 5.2;
    const useLocalPass = camDist < activeBody.radius * localPassFactor;
    if (useLocalPass) {
      activeGlobe.update(this.localCamera, viewportHeight, this.frameCount, this.elapsedSec);
    }
    const localReadyToShow = useLocalPass && activeGlobe.isRootReady();

    // 4. Sync Pass 1 floating-origin space scene (hide active proxy ONLY once Pass 2 is ready)
    const aspect =
      (this.renderer.domElement.clientWidth || window.innerWidth) / Math.max(1, viewportHeight);
    this.spaceScene.update(
      camWorld64,
      camQuat,
      aspect,
      this.activeBodyId,
      localReadyToShow,
      this.elapsedSec
    );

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
        bodyType: activeBody.type,
        bodyName: activeBody.name,
        latDeg: snap.latDeg,
        lonDeg: snap.lonDeg,
        altitudeMeters: snap.altitudeMeters,
        isFlying: snap.isFlying,
        visibleTiles: localReadyToShow ? activeGlobe.visibleTileCount : 0,
        maxZoom: localReadyToShow ? activeGlobe.maxVisibleZoom : 0,
        localReady: localReadyToShow,
        fps: this.fps,
      };
      for (const cb of this._telemetryListeners) {
        cb(payload);
      }
    }
  }
}
