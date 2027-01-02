import * as THREE from 'three';
import {
  add64,
  cartesianToGeodetic,
  clamp,
  cross64,
  DEG2RAD,
  dist64,
  dot64,
  geodeticENU,
  geodeticToCartesian,
  geodeticToUnit,
  len64,
  lerp64,
  normalize64,
  RAD2DEG,
  scale64,
  smootherstep,
  sub64,
  wrapLonDeg,
} from '../math/float64.js';

const SYSTEM_ANCHOR = {
  id: 'system',
  type: 'overview',
  radius: 0,
  position64: { x: 0, y: 0, z: 0 },
  tiltQuat: null,
  orientationQuat: null,
  spinAngleRad: 0,
};

const ECLIPTIC_UP_64 = { x: 0, y: 1, z: 0 };
const ECLIPTIC_UP_3 = new THREE.Vector3(0, 1, 0);
const IDENTITY_QUAT = new THREE.Quaternion();

const _tmpVec = new THREE.Vector3();
const _tmpVecA = new THREE.Vector3();
const _tmpVecB = new THREE.Vector3();
const _tmpInvQuat = new THREE.Quaternion();
const _tmpDeltaQuat = new THREE.Quaternion();
const _tmpSlerpQuat = new THREE.Quaternion();

/**
 * Compute exact camera world position (Float64) and orientation (Quaternion)
 * from ecliptic-frame orbit parameters (latRad, lonRad, range, tiltRad, headingRad)
 * around an anchor body or the heliocentric System origin.
 *
 * Operating in the canonical Solar System Ecliptic frame (+Y = Ecliptic North,
 * XZ = average solar plane) ensures that whenever `headingRad === 0`, the camera's
 * right axis satisfies `camX.y === 0` and the average solar plane stays strictly
 * horizontal across the viewport—making axial tilts (Earth 23.4°, Saturn 26.7°,
 * Pluto 57.5°, Uranus 97.8°) and ring inclinations visually faithful and eliminating
 * sideways camera roll during transitions.
 *
 * @param {any} anchor
 * @param {number} latRad         // ecliptic latitude around anchor (radians)
 * @param {number} lonRad         // ecliptic longitude around anchor (radians)
 * @param {number} range          // meters from target point on mean surface (or origin if radius == 0)
 * @param {number} tiltRad        // 0 = centered on anchor, ~1.28 rad (~73°) = grazing horizon
 * @param {number} headingRad     // 0 = Ecliptic North up (solar plane strictly horizontal)
 * @param {number} surfaceElev    // optional surface elevation offset in meters
 */
export function computeOrbitPose(anchor, latRad, lonRad, range, tiltRad, headingRad, surfaceElev = 0) {
  const { east, north, up } = geodeticENU(latRad, lonRad);
  const cosH = Math.cos(headingRad);
  const sinH = Math.sin(headingRad);

  const fwdHoriz = {
    x: north.x * cosH + east.x * sinH,
    y: north.y * cosH + east.y * sinH,
    z: north.z * cosH + east.z * sinH,
  };

  const cosT = Math.cos(tiltRad);
  const sinT = Math.sin(tiltRad);

  // Camera +Z points away from target (target -> camera)
  const camZ = {
    x: up.x * cosT - fwdHoriz.x * sinT,
    y: up.y * cosT - fwdHoriz.y * sinT,
    z: up.z * cosT - fwdHoriz.z * sinT,
  };

  // Camera +Y is strictly orthogonal to camZ for all tilt values
  const camY = {
    x: up.x * sinT + fwdHoriz.x * cosT,
    y: up.y * sinT + fwdHoriz.y * cosT,
    z: up.z * sinT + fwdHoriz.z * cosT,
  };

  // Camera +X = camY x camZ (right-handed; strictly horizontal in solar plane when headingRad == 0)
  const camX = normalize64(cross64(camY, camZ));

  const targetLocal =
    anchor.radius > 0
      ? geodeticToCartesian(latRad, lonRad, anchor.radius + surfaceElev)
      : { x: 0, y: 0, z: 0 };
  const localPos = add64(targetLocal, scale64(camZ, range));

  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(camX.x, camX.y, camX.z),
    new THREE.Vector3(camY.x, camY.y, camY.z),
    new THREE.Vector3(camZ.x, camZ.y, camZ.z)
  );
  const quaternion = new THREE.Quaternion().setFromRotationMatrix(basis);

  const worldPos64 = add64(anchor.position64, localPos);
  return { worldPos64, localPos, quaternion };
}

/**
 * Evaluate cubic Bezier point in Float64.
 */
function cubicBezier64(p0, p1, p2, p3, t) {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  const w1 = 3 * uu * t;
  const w2 = 3 * u * tt;
  return {
    x: uuu * p0.x + w1 * p1.x + w2 * p2.x + ttt * p3.x,
    y: uuu * p0.y + w1 * p1.y + w2 * p2.y + ttt * p3.y,
    z: uuu * p0.z + w1 * p1.z + w2 * p2.z + ttt * p3.z,
  };
}

/**
 * Rotate a Float64 unit vector `v` around unit axis `axis` by `angleRad` (Rodrigues' formula).
 */
function rotateAxisAngle64(v, axis, angleRad) {
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const kCrossV = cross64(axis, v);
  const kDotV = dot64(axis, v);
  return {
    x: v.x * cosA + kCrossV.x * sinA + axis.x * kDotV * (1 - cosA),
    y: v.y * cosA + kCrossV.y * sinA + axis.y * kDotV * (1 - cosA),
    z: v.z * cosA + kCrossV.z * sinA + axis.z * kDotV * (1 - cosA),
  };
}

/**
 * Compute closest point on line segment A->B to point C in Float64, returning { point, t }.
 */
function closestPointOnSegment64(a, b, c) {
  const ab = sub64(b, a);
  const abLenSq = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
  if (abLenSq < 1e-9) {
    return { point: { x: a.x, y: a.y, z: a.z }, t: 0 };
  }
  const ac = sub64(c, a);
  const t = clamp((ac.x * ab.x + ac.y * ab.y + ac.z * ab.z) / abLenSq, 0, 1);
  return {
    point: { x: a.x + ab.x * t, y: a.y + ab.y * t, z: a.z + ab.z * t },
    t,
  };
}

/**
 * Sample a smooth Catmull-Rom spline through Float64 waypoints at normalized parameter u in [0, 1].
 */
function sampleCatmullRom64(waypoints, u) {
  const segCount = waypoints.length - 1;
  if (segCount <= 0) return { ...waypoints[0] };
  const clampedU = clamp(u, 0, 1);
  if (clampedU <= 0) return { ...waypoints[0] };
  if (clampedU >= 1) return { ...waypoints[segCount] };

  const scaled = clampedU * segCount;
  const idx = Math.min(segCount - 1, Math.floor(scaled));
  const t = scaled - idx;
  const t2 = t * t;
  const t3 = t2 * t;

  const p0 = waypoints[Math.max(0, idx - 1)];
  const p1 = waypoints[idx];
  const p2 = waypoints[idx + 1];
  const p3 = waypoints[Math.min(segCount, idx + 2)];

  const interp = (v0, v1, v2, v3) =>
    0.5 *
    (2 * v1 +
      (-v0 + v2) * t +
      (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
      (-v0 + 3 * v1 - 3 * v2 + v3) * t3);

  return {
    x: interp(p0.x, p1.x, p2.x, p3.x),
    y: interp(p0.y, p1.y, p2.y, p3.y),
    z: interp(p0.z, p1.z, p2.z, p3.z),
  };
}

/**
 * Build a lookAt quaternion in Three.js from Float64 eye and target positions,
 * keeping `upVec3` (Ecliptic North) upright whenever sightline is non-polar.
 */
function lookAtQuat64(eye64, target64, upVec3) {
  const diff = sub64(eye64, target64);
  if (len64(diff) < 1e-3) {
    return new THREE.Quaternion();
  }
  const dir = normalize64(diff); // +Z away from target
  const zAxis = new THREE.Vector3(dir.x, dir.y, dir.z);
  let xAxis = new THREE.Vector3().crossVectors(upVec3, zAxis);
  if (xAxis.lengthSq() < 1e-6) {
    xAxis.set(1, 0, 0).cross(zAxis);
  }
  xAxis.normalize();
  const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
  const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/**
 * Hard minimum keep-out radius around a celestial body (never penetrable even on arrival/departure).
 */
function getHardBodyRadius(body) {
  if (!body || !body.radius) return 0;
  if (body.type === 'star') {
    const minAlt = body.minAltitude ?? 14_000_000;
    return body.radius + Math.max(body.radius * 0.14, minAlt * 0.8);
  }
  if (body.type === 'comet') {
    // Sculpted irregular comet lobes (Halley peanut / 67P bilobed) extend up to ~1.60 * radius
    return body.radius * 1.68;
  }
  const clearance = Math.min(
    body.minAltitude ? body.minAltitude * 0.5 : 1600,
    1600,
    Math.max(120, body.radius * 0.14)
  );
  return body.radius + clearance;
}

/**
 * Generous transit clearance radius around a body during flight so trajectories gracefully
 * clear atmospheres, the Sun's volumetric corona, planetary rings, and comet nuclei.
 */
function getTransitBodyRadius(body) {
  if (!body || !body.radius) return 0;
  if (body.type === 'star') {
    return body.radius * 2.25; // Clears the entire 1.9x volumetric corona + prominences
  }
  if (body.rings) {
    return body.radius * (body.rings.outerScale + 0.25); // Clears full planetary ring disk
  }
  if (body.type === 'comet') {
    return Math.max(body.radius * 2.4, 35_000);
  }
  return body.radius * 1.45;
}

/**
 * Relaxed arc comfort clearance radius used by the global Bezier arc planner so
 * interplanetary flights curve gracefully wide around intervening bodies (especially
 * the Sun and ringed giants) rather than skimming or jogging past them.
 */
function getArcComfortRadius(body) {
  if (!body || !body.radius) return 0;
  if (body.type === 'star') {
    return body.radius * 3.8; // Majestic wide slingshot well clear of the 1.9x corona
  }
  if (body.rings) {
    return body.radius * (body.rings.outerScale + 0.85);
  }
  if (body.type === 'comet') {
    return Math.max(body.radius * 4.0, 80_000);
  }
  return body.radius * 2.5;
}

/**
 * Unified Planetary Orbit, System Overview, and Collision-Free Interplanetary Flight Controller.
 */
export class FlightController {
  /**
   * @param {HTMLElement} domElement
   * @param {{
   *   getActiveBody: () => import('../config/bodies.js').BodyConfig,
   *   getAllBodies: () => import('../config/bodies.js').BodyConfig[],
   *   getBodyById: (id: string) => import('../config/bodies.js').BodyConfig | undefined,
   *   getSystemViewConfig: () => any,
   *   sampleTerrainElevation: (latRad: number, lonRad: number) => number,
   *   pickDistantBody: (ndc: THREE.Vector2) => string | null,
   *   pickLocalSurface: (ndc: THREE.Vector2) => { latRad: number, lonRad: number } | null,
   *   onPrewarmBody: (bodyId: string) => void,
   *   onSwitchActiveBody: (bodyId: string) => void,
   *   onViewModeChange: (mode: 'body' | 'system') => void,
   * }} hooks
   */
  constructor(domElement, hooks) {
    this.domElement = domElement;
    this.hooks = hooks;

    /** @type {'orbit' | 'system' | 'flight'} */
    this.mode = 'orbit';
    /** @type {'body' | 'system'} */
    this.viewMode = 'body';

    // Orbit target parameters in Ecliptic frame (heading = 0 keeps average solar plane horizontal)
    const initialBody = hooks.getActiveBody();
    const dv = initialBody.defaultView;

    this.latRad = dv.lat * DEG2RAD;
    this.lonRad = this._sunlitArrivalLonRad(initialBody);
    this.range = dv.altitude;
    this.tiltRad = (dv.tiltDeg ?? 0) * DEG2RAD;
    this.headingRad = (dv.headingDeg ?? 0) * DEG2RAD;

    this.desiredLatRad = this.latRad;
    this.desiredLonRad = this.lonRad;
    this.desiredRange = this.range;
    this.desiredTiltRad = this.tiltRad;
    this.desiredHeadingRad = this.headingRad;

    const initPose = computeOrbitPose(
      initialBody,
      this.latRad,
      this.lonRad,
      this.range,
      this.tiltRad,
      this.headingRad
    );
    this.cameraWorldPos64 = initPose.worldPos64;
    this.cameraQuat = initPose.quaternion;

    this.flight = null;

    this._dragging = false;
    this._dragMode = 'pan'; // 'pan' | 'tilt'
    this._pointerDownPos = { x: 0, y: 0 };
    this._lastPointer = { x: 0, y: 0 };
    this._movedDistance = 0;

    this._bindEvents();
  }

  _getCurrentAnchor() {
    return this.viewMode === 'system' ? SYSTEM_ANCHOR : this.hooks.getActiveBody();
  }

  _getMinAltitude(anchor) {
    if (anchor.id === 'system') {
      return this.hooks.getSystemViewConfig().minAltitude;
    }
    return anchor.minAltitude ?? Math.max(2200, anchor.radius * 0.0005);
  }

  _getMaxAltitude(anchor) {
    if (anchor.id === 'system') {
      return this.hooks.getSystemViewConfig().maxAltitude;
    }
    return 18_000_000_000;
  }

  _bindEvents() {
    const el = this.domElement;

    el.addEventListener('contextmenu', (e) => e.preventDefault());

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      el.setPointerCapture(e.pointerId);
      this._dragging = true;
      this._dragMode = e.button === 2 || e.shiftKey || e.ctrlKey ? 'tilt' : 'pan';
      this._pointerDownPos = { x: e.clientX, y: e.clientY };
      this._lastPointer = { x: e.clientX, y: e.clientY };
      this._movedDistance = 0;
      el.classList.add('dragging');
    });

    el.addEventListener('pointermove', (e) => {
      if (!this._dragging) {
        const ndc = this._eventToNdc(e);
        const hovered = this.hooks.pickDistantBody(ndc);
        el.classList.toggle('planet-hover', hovered !== null);
        return;
      }

      const dx = e.clientX - this._lastPointer.x;
      const dy = e.clientY - this._lastPointer.y;
      this._lastPointer = { x: e.clientX, y: e.clientY };
      this._movedDistance += Math.hypot(dx, dy);

      if (this.mode === 'flight' && this._movedDistance > 8) {
        this._cancelFlightToCurrentPose();
      }

      if (this.mode !== 'orbit' && this.mode !== 'system') return;

      if (this._dragMode === 'tilt') {
        this.desiredHeadingRad -= dx * 0.0055;
        this.desiredTiltRad = clamp(this.desiredTiltRad - dy * 0.005, 0, 74 * DEG2RAD);
      } else if (this.mode === 'system') {
        // Smooth full-system spherical orbit around the Sun in System View
        const cosH = Math.cos(this.headingRad);
        const sinH = Math.sin(this.headingRad);
        const dEast = -dx * cosH - dy * sinH;
        const dNorth = dy * cosH - dx * sinH;
        const lonScale = 0.0044 / Math.max(0.28, Math.cos(this.desiredLatRad * 0.85));

        this.desiredLatRad = clamp(
          this.desiredLatRad + dNorth * 0.0042,
          -86 * DEG2RAD,
          86 * DEG2RAD
        );
        this.desiredLonRad =
          wrapLonDeg((this.desiredLonRad + dEast * lonScale) * RAD2DEG) * DEG2RAD;
      } else {
        const body = this.hooks.getActiveBody();
        const altRatio = clamp(this.range / body.radius, 0.00004, 2.2);
        const angularScale =
          (0.0024 * Math.min(altRatio, 1.4)) /
          Math.max(0.25, Math.cos(this.desiredLatRad * 0.85));

        const cosH = Math.cos(this.headingRad);
        const sinH = Math.sin(this.headingRad);
        const dEast = -dx * cosH - dy * sinH;
        const dNorth = dy * cosH - dx * sinH;

        this.desiredLatRad = clamp(
          this.desiredLatRad + dNorth * angularScale,
          -86 * DEG2RAD,
          86 * DEG2RAD
        );
        this.desiredLonRad =
          wrapLonDeg((this.desiredLonRad + dEast * angularScale) * RAD2DEG) * DEG2RAD;
      }
    });

    const endDrag = (e) => {
      if (!this._dragging) return;
      this._dragging = false;
      el.classList.remove('dragging');
      if (el.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId);
      }

      if (this._movedDistance < 6 && e.button === 0) {
        const ndc = this._eventToNdc(e);
        const clickedBody = this.hooks.pickDistantBody(ndc);
        if (clickedBody) {
          this.flyToBody(clickedBody);
        }
      }
    };

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (this.mode === 'flight') {
          this._cancelFlightToCurrentPose();
        }
        const anchor = this._getCurrentAnchor();
        const zoomFactor = Math.exp(clamp(e.deltaY, -240, 240) * 0.00135);
        const minRange = this._getMinAltitude(anchor);
        const maxRange = this._getMaxAltitude(anchor);
        this.desiredRange = clamp(this.desiredRange * zoomFactor, minRange, maxRange);
      },
      { passive: false }
    );

    el.addEventListener('dblclick', (e) => {
      const ndc = this._eventToNdc(e);
      const distant = this.hooks.pickDistantBody(ndc);
      if (distant) {
        this.flyToBody(distant);
        return;
      }
      if (this.viewMode === 'system') return;

      const surface = this.hooks.pickLocalSurface(ndc);
      if (surface) {
        const body = this.hooks.getActiveBody();
        const minAlt = this._getMinAltitude(body);
        const nextRange = Math.max(minAlt, this.range * 0.38);
        this.flyToSurface(body.id, {
          lat: surface.latRad * RAD2DEG,
          lon: surface.lonRad * RAD2DEG,
          altitude: nextRange,
          tiltDeg: clamp(this.tiltRad * RAD2DEG, 12, 62),
          headingDeg: this.headingRad * RAD2DEG,
        });
      }
    });
  }

  _eventToNdc(e) {
    const rect = this.domElement.getBoundingClientRect();
    return new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
  }

  /**
   * Release an interrupted flight cleanly into either System or ecliptic-level local orbit mode.
   */
  _cancelFlightToCurrentPose() {
    const anchor = this._getCurrentAnchor();
    const localPos = sub64(this.cameraWorldPos64, anchor.position64);
    const geo = cartesianToGeodetic(localPos);

    this.latRad = clamp(geo.latRad, -86 * DEG2RAD, 86 * DEG2RAD);
    this.lonRad = geo.lonRad;
    this.range = clamp(
      geo.radius - anchor.radius,
      this._getMinAltitude(anchor),
      this._getMaxAltitude(anchor)
    );
    this.tiltRad = 0;
    this.headingRad = 0;

    this.desiredLatRad = this.latRad;
    this.desiredLonRad = this.lonRad;
    this.desiredRange = this.range;
    this.desiredTiltRad = this.tiltRad;
    this.desiredHeadingRad = this.headingRad;

    this.flight = null;
    this.mode = this.viewMode === 'system' ? 'system' : 'orbit';
  }

  /**
   * Compute an attractive sunlit ecliptic arrival longitude facing the sunlit face of `body`
   * (offset ~18° off the sub-solar meridian for rich daylight relief + twilight limb).
   */
  _sunlitArrivalLonRad(body) {
    if (body.type === 'star') {
      return body.defaultView.lon * DEG2RAD;
    }
    const sun = this.hooks.getBodyById('sun');
    if (!sun) return body.defaultView.lon * DEG2RAD;

    const toSun = normalize64(sub64(sun.position64, body.position64));
    const sunLonRad = Math.atan2(toSun.x, toSun.z);
    return wrapLonDeg((sunLonRad + 18 * DEG2RAD) * RAD2DEG) * DEG2RAD;
  }

  /**
   * Fly seamlessly to a body's default orbital view with the average solar plane strictly
   * horizontal in the viewport (`heading = 0`, `tilt = 0`, ecliptic-level camera frame).
   * @param {string} bodyId
   */
  flyToBody(bodyId) {
    const destBody = this.hooks.getBodyById(bodyId);
    if (!destBody) return;
    const dv = destBody.defaultView;
    const arrivalEclLonRad = this._sunlitArrivalLonRad(destBody);
    this._startFlight({
      destMode: 'body',
      destAnchor: destBody,
      destLatRad: (dv.lat ?? 8) * DEG2RAD,
      destEclLonRad: arrivalEclLonRad,
      destBodyUnit: null,
      destRange: dv.altitude,
      destTiltRad: (dv.tiltDeg ?? 0) * DEG2RAD,
      destHeadingRad: (dv.headingDeg ?? 0) * DEG2RAD,
      trackSpin: false,
    });
  }

  /**
   * Fly seamlessly to a specific body-fixed geodetic surface landmark on any body.
   * Converts body-fixed (lat, lon) through the body's live orientation quaternion so
   * tilted and spinning worlds are tracked accurately.
   *
   * @param {string} destBodyId
   * @param {{ lat: number, lon: number, altitude: number, tiltDeg?: number, headingDeg?: number }} target
   */
  flyToSurface(destBodyId, target) {
    const destBody = this.hooks.getBodyById(destBodyId);
    if (!destBody) return;
    const bodyUnit = geodeticToUnit(target.lat * DEG2RAD, target.lon * DEG2RAD);
    const ecl = this._bodyUnitToEclipticSpherical(destBody, bodyUnit);
    this._startFlight({
      destMode: 'body',
      destAnchor: destBody,
      destLatRad: ecl.latRad,
      destEclLonRad: ecl.lonRad,
      destBodyUnit: bodyUnit,
      destRange: target.altitude,
      destTiltRad: (target.tiltDeg ?? 18) * DEG2RAD,
      destHeadingRad: (target.headingDeg ?? 0) * DEG2RAD,
      trackSpin: true,
    });
  }

  /**
   * Fly seamlessly to the heliocentric System overview (or a chosen vantage angle).
   *
   * @param {{ lat: number, lon: number, altitude: number, tiltDeg?: number, headingDeg?: number }} [vantage]
   */
  flyToSystem(vantage) {
    const cfg = this.hooks.getSystemViewConfig();
    const v = vantage || cfg.defaultView;
    this._startFlight({
      destMode: 'system',
      destAnchor: SYSTEM_ANCHOR,
      destLatRad: v.lat * DEG2RAD,
      destEclLonRad: v.lon * DEG2RAD,
      destBodyUnit: null,
      destRange: v.altitude,
      destTiltRad: (v.tiltDeg ?? 0) * DEG2RAD,
      destHeadingRad: (v.headingDeg ?? 0) * DEG2RAD,
      trackSpin: false,
    });
  }

  /** Transform a body-fixed unit vector into clamped ecliptic spherical (latRad, lonRad). */
  _bodyUnitToEclipticSpherical(body, bodyUnit) {
    _tmpVec.set(bodyUnit.x, bodyUnit.y, bodyUnit.z);
    if (body.orientationQuat) {
      _tmpVec.applyQuaternion(body.orientationQuat);
    }
    const geo = cartesianToGeodetic(_tmpVec);
    return {
      latRad: clamp(geo.latRad, -86 * DEG2RAD, 86 * DEG2RAD),
      lonRad: geo.lonRad,
    };
  }

  _computeLiveDestPose(f) {
    let latRad = f.destLatRad;
    let lonRad = f.destEclLonRad;
    let surfaceElev = 0;
    if (f.trackSpin && f.destBodyUnit) {
      const ecl = this._bodyUnitToEclipticSpherical(f.destAnchor, f.destBodyUnit);
      latRad = ecl.latRad;
      lonRad = ecl.lonRad;
      if (
        f.destAnchor.radius > 0 &&
        f.destRange < f.destAnchor.radius * 0.4 &&
        f.destAnchor.id === this.hooks.getActiveBody().id
      ) {
        const bodyGeo = cartesianToGeodetic(f.destBodyUnit);
        surfaceElev = Math.max(
          0,
          this.hooks.sampleTerrainElevation(bodyGeo.latRad, bodyGeo.lonRad)
        );
      }
    }

    const pose = computeOrbitPose(
      f.destAnchor,
      latRad,
      lonRad,
      f.destRange,
      f.destTiltRad,
      f.destHeadingRad,
      surfaceElev
    );
    return { ...pose, latRad, lonRad };
  }

  /**
   * Compute safe keep-out radius for `body` at normalized flight parameter `t` in [0, 1].
   * Transit obstacles get generous clearance (including Sun corona & planetary rings);
   * start/destination anchors smoothly taper down to their exact arrival/departure envelope.
   */
  _clearanceRadiusForFlight(body, t, startAnchor, destAnchor, startDistFromStart, destDistFromDest) {
    if (!body || !body.radius) return 0;

    const isStart = startAnchor && body.id === startAnchor.id;
    const isDest = destAnchor && body.id === destAnchor.id;
    if (!isStart && !isDest) {
      return getTransitBodyRadius(body);
    }

    const hardR = getHardBodyRadius(body);
    const endpointDist = isStart && isDest
      ? Math.min(startDistFromStart, destDistFromDest)
      : isStart
      ? startDistFromStart
      : destDistFromDest;

    const ringOuter = body.rings ? body.radius * (body.rings.outerScale + 0.16) : 0;
    const midClear =
      body.type === 'star'
        ? body.radius * 2.1
        : ringOuter > 0 && endpointDist > ringOuter
        ? ringOuter
        : body.type === 'comet'
        ? body.radius * 1.95
        : body.radius * 1.38;

    const endFloor = Math.min(midClear, Math.max(hardR, endpointDist * 0.96));

    if (isStart && isDest) {
      const rampStart = smootherstep(clamp(t / 0.2, 0, 1));
      const rampEnd = smootherstep(clamp((1 - t) / 0.2, 0, 1));
      const blend = Math.min(rampStart, rampEnd);
      return endFloor + (midClear - endFloor) * blend;
    }
    if (isStart) {
      const blend = smootherstep(clamp(t / 0.22, 0, 1));
      return endFloor + (midClear - endFloor) * blend;
    }
    const blend = smootherstep(clamp((1 - t) / 0.22, 0, 1));
    return endFloor + (midClear - endFloor) * blend;
  }

  /**
   * Build a smooth, grand-arc trajectory from `startPos64` to `endPos64` that naturally
   * curves around ALL intervening bodies (Sun + corona, ringed planets, and every other
   * planet, dwarf, moon, and comet) using ONE continuous global cubic Bezier arc.
   *
   * Evaluates multiple clean global arc planes (in-plane left/right with subtle ecliptic lift,
   * plus arched north/south bypasses), analytically bows P1 and P2 along the chosen arc plane
   * until every segment clears every intervening body's comfort radius, and picks the shortest,
   * smoothest unobstructed grand arc. Only in rare multi-body sandwich edge cases does a wide
   * Gaussian-smoothed waypoint refinement run as a secondary safety net.
   */
  _buildCollisionFreeWaypoints(
    startPos64,
    endPos64,
    startAnchor,
    destAnchor,
    startDist,
    destDist
  ) {
    const chordVec = sub64(endPos64, startPos64);
    const chord = len64(chordVec) || 1;
    const chordDir = scale64(chordVec, 1 / chord);
    const negChordDir = scale64(chordDir, -1);

    const startOutward =
      startAnchor.radius > 0
        ? normalize64(sub64(startPos64, startAnchor.position64))
        : chordDir;
    const endOutward =
      destAnchor.radius > 0
        ? normalize64(sub64(endPos64, destAnchor.position64))
        : normalize64(endPos64);

    // Orthonormal plane perpendicular to chordDir: lateral in-ecliptic `side` + ecliptic-north `upPerp`
    let side = cross64(chordDir, ECLIPTIC_UP_64);
    if (len64(side) < 1e-4) {
      side = { x: 1, y: 0, z: 0 };
    } else {
      side = normalize64(side);
    }
    let upPerp = normalize64(cross64(side, chordDir));
    if (upPerp.y < 0) {
      upPerp = scale64(upPerp, -1);
    }

    // 4 clean global arc bow planes: right/left in-ecliptic (slightly north) + high-arch north variants
    const candidates = [
      normalize64(add64(scale64(side, 1.0), scale64(upPerp, 0.22))),
      normalize64(add64(scale64(side, -1.0), scale64(upPerp, 0.22))),
      normalize64(add64(scale64(side, 0.42), scale64(upPerp, 0.91))),
      normalize64(add64(scale64(side, -0.42), scale64(upPerp, 0.91))),
    ];

    const bodies = this.hooks.getAllBodies ? this.hooks.getAllBodies() : [];
    const segCount = 48;

    const getClearanceForBow = (body, t) => {
      if (!body || !body.radius) return 0;
      const isStart = startAnchor && body.id === startAnchor.id;
      const isDest = destAnchor && body.id === destAnchor.id;
      if (!isStart && !isDest) {
        // Never inflate comfortR beyond the start/end body's own distance to this obstacle
        // (e.g., Mercury near the Sun, Io near Jupiter, or Enceladus near Saturn's rings).
        const minEndpointDist = Math.min(
          dist64(startPos64, body.position64),
          dist64(endPos64, body.position64)
        );
        return Math.max(
          getTransitBodyRadius(body),
          Math.min(getArcComfortRadius(body), minEndpointDist * 0.85)
        );
      }
      return this._clearanceRadiusForFlight(
        body,
        t,
        startAnchor,
        destAnchor,
        startDist,
        destDist
      );
    };

    // Only wrap departure/arrival tangents around startAnchor/destAnchor when the direct chord
    // actually passes close to the anchor (avoids hairpin loops when a moon sits between camera & planet!).
    const startBlockR =
      startAnchor.radius > 0
        ? startAnchor.type === 'star'
          ? startAnchor.radius * 2.2
          : startAnchor.rings
          ? startAnchor.radius * (startAnchor.rings.outerScale + 0.25)
          : startAnchor.radius * 1.55
        : 0;
    const destBlockR =
      destAnchor.radius > 0
        ? destAnchor.type === 'star'
          ? destAnchor.radius * 2.2
          : destAnchor.rings
          ? destAnchor.radius * (destAnchor.rings.outerScale + 0.25)
          : destAnchor.radius * 1.55
        : 0;

    const startChordClosest =
      startBlockR > 0
        ? closestPointOnSegment64(startPos64, endPos64, startAnchor.position64)
        : null;
    const startBlocked =
      startChordClosest !== null &&
      startChordClosest.t > 0.01 &&
      dist64(startChordClosest.point, startAnchor.position64) < startBlockR;

    const destChordClosest =
      destBlockR > 0
        ? closestPointOnSegment64(startPos64, endPos64, destAnchor.position64)
        : null;
    const destBlocked =
      destChordClosest !== null &&
      destChordClosest.t < 0.99 &&
      dist64(destChordClosest.point, destAnchor.position64) < destBlockR;

    const buildInitialControlPoints = (candDir) => {
      const baseBow = chord * 0.11;

      let p1;
      if (startBlocked) {
        // Direct line cuts through startAnchor: swing smoothly around its limb on candDir's side
        const startClear = Math.max(startBlockR * 1.25, Math.min(startDist * 1.15, startBlockR * 1.6), chord * 0.22);
        const wrapDir = normalize64(
          add64(
            add64(scale64(startOutward, 0.45), scale64(candDir, 0.85)),
            scale64(chordDir, 0.24)
          )
        );
        p1 = add64(startAnchor.position64, scale64(wrapDir, startClear));
      } else {
        p1 = add64(
          add64(startPos64, scale64(chordDir, chord * 0.3)),
          scale64(candDir, baseBow)
        );
      }

      let p2;
      if (destBlocked) {
        // Direct line cuts through destAnchor: swing smoothly around its limb on candDir's side
        const destClear = Math.max(destBlockR * 1.25, Math.min(destDist * 1.15, destBlockR * 1.6), chord * 0.22);
        const wrapDir = normalize64(
          add64(
            add64(scale64(endOutward, 0.45), scale64(candDir, 0.85)),
            scale64(negChordDir, 0.24)
          )
        );
        p2 = add64(destAnchor.position64, scale64(wrapDir, destClear));
      } else {
        p2 = add64(
          add64(endPos64, scale64(negChordDir, chord * 0.3)),
          scale64(candDir, baseBow)
        );
      }

      return { p1, p2 };
    };

    let bestCandidate = null;

    for (const candDir of candidates) {
      let { p1, p2 } = buildInitialControlPoints(candDir);

      // Iteratively bow P1 & P2 smoothly along candDir until the global Bezier clears every body
      for (let iter = 0; iter < 18; iter++) {
        let maxShift = 0;
        let hitT = 0.5;
        let prevPt = startPos64;

        for (let k = 1; k <= segCount; k++) {
          const tEnd = k / segCount;
          const curPt = k === segCount ? endPos64 : cubicBezier64(startPos64, p1, p2, endPos64, tEnd);

          for (const body of bodies) {
            const { point: closest, t: segT } = closestPointOnSegment64(
              prevPt,
              curPt,
              body.position64
            );
            const tHit = (k - 1 + segT) / segCount;
            const clearR = getClearanceForBow(body, tHit);
            if (clearR <= 0) continue;

            const off = sub64(closest, body.position64);
            const d = len64(off);
            if (d < clearR) {
              // Exact analytical shift along +candDir that clears the sphere of radius clearR * 1.04
              const proj = dot64(off, candDir);
              const perpSq = Math.max(0, dot64(off, off) - proj * proj);
              const targetR = clearR * 1.04;
              const s = -proj + Math.sqrt(Math.max(0, targetR * targetR - perpSq));
              if (s > maxShift) {
                maxShift = s;
                hitT = clamp(tHit, 0.08, 0.92);
              }
            }
          }
          prevPt = curPt;
        }

        if (maxShift <= 1) break;

        // Distribute the global bow smoothly across P1 and P2 using Bernstein weights
        // blended toward symmetric lifting so the entire flight forms one sweeping C2 arc
        const w1 = 3 * (1 - hitT) * (1 - hitT) * hitT;
        const w2 = 3 * (1 - hitT) * hitT * hitT;
        const wSum = Math.max(0.14, w1 + w2);
        const wNormSq = Math.max(0.12, w1 * w1 + w2 * w2);

        const eqShift = maxShift / wSum;
        const dp1 = 0.58 * eqShift + 0.42 * ((maxShift * w1) / wNormSq);
        const dp2 = 0.58 * eqShift + 0.42 * ((maxShift * w2) / wNormSq);
        p1 = add64(p1, scale64(candDir, dp1));
        p2 = add64(p2, scale64(candDir, dp2));
      }

      // Measure total arc length, hard violations (if any), and alignment with natural departure/arrival side
      const pts = new Array(segCount + 1);
      let arcLen = 0;
      let hardPenalty = 0;
      for (let i = 0; i <= segCount; i++) {
        pts[i] = i === 0 ? startPos64 : i === segCount ? endPos64 : cubicBezier64(startPos64, p1, p2, endPos64, i / segCount);
        if (i > 0) {
          arcLen += dist64(pts[i - 1], pts[i]);
          const tMid = (i - 0.5) / segCount;
          for (const body of bodies) {
            const safeR = this._clearanceRadiusForFlight(
              body,
              tMid,
              startAnchor,
              destAnchor,
              startDist,
              destDist
            );
            if (safeR <= 0) continue;
            const { point: closest } = closestPointOnSegment64(pts[i - 1], pts[i], body.position64);
            const d = dist64(closest, body.position64);
            if (d < safeR) {
              hardPenalty += (safeR - d) * 20;
            }
          }
        }
      }

      const sideBonus = (dot64(startOutward, candDir) + dot64(endOutward, candDir)) * chord * 0.04;
      const inPlaneBonus = Math.abs(candDir.y) < 0.4 ? chord * 0.015 : 0;
      const score = arcLen + hardPenalty - sideBonus - inPlaneBonus;

      if (!bestCandidate || score < bestCandidate.score) {
        bestCandidate = { score, p1, p2, pts, candDir, arcLen, hardPenalty };
      }
    }

    const { p1, p2, pts, candDir, arcLen, hardPenalty } = bestCandidate;
    const fallbackEscapeDir = candDir;
    let usedFallback = false;

    // Secondary safety net ONLY if a rare multi-body sandwich still touched a hard keep-out radius:
    // apply broad Gaussian-bell deflections (never sharp single-point jogs!) across neighboring waypoints.
    if (hardPenalty > 0) {
      usedFallback = true;
      const sigma = 7.5;
      const pickEscapeDir = (fromCenter, safeR) => {
        const d = len64(fromCenter);
        if (d <= safeR * 0.12) return fallbackEscapeDir;
        const radial = scale64(fromCenter, 1 / d);
        if (d < safeR * 0.45) {
          const w = (d - safeR * 0.12) / (safeR * 0.33);
          return normalize64(add64(scale64(fallbackEscapeDir, 1 - w), scale64(radial, w)));
        }
        return radial;
      };

      for (let pass = 0; pass < 8; pass++) {
        let violated = false;
        for (let i = 0; i < segCount; i++) {
          const tMid = (i + 0.5) / segCount;
          for (const body of bodies) {
            const safeR = this._clearanceRadiusForFlight(
              body,
              tMid,
              startAnchor,
              destAnchor,
              startDist,
              destDist
            );
            if (safeR <= 0) continue;
            const { point: closest, t: segT } = closestPointOnSegment64(
              pts[i],
              pts[i + 1],
              body.position64
            );
            const offset = sub64(closest, body.position64);
            const d = len64(offset);
            if (d < safeR) {
              violated = true;
              const esc = pickEscapeDir(offset, safeR);
              const needed = safeR * 1.06 - d;
              const centerIdx = i + segT;
              for (let j = 1; j < segCount; j++) {
                const distIdx = j - centerIdx;
                const bell = Math.exp(-(distIdx * distIdx) / (2 * sigma * sigma));
                if (bell < 0.01) continue;
                const endTaper = Math.sin((j / segCount) * Math.PI);
                const weight = pass >= 6 && Math.abs(distIdx) <= 1.1 ? 1.0 : bell * Math.min(1, endTaper * 2.4);
                pts[j] = add64(pts[j], scale64(esc, needed * weight));
              }
            }
          }
        }
        if (!violated) break;
      }
    }

    return {
      waypoints: pts,
      bezierP1: p1,
      bezierP2: p2,
      usedFallback,
      arcLen,
      fallbackEscapeDir,
    };
  }

  /**
   * Real-time per-frame all-body collision guard during flights (handles moving planets/moons
   * up to 100x speed and any tiny spline overshoot so the camera NEVER penetrates any body).
   */
  _enforceLiveFlightClearance(pos64, prevPos64, f, rawT) {
    const bodies = this.hooks.getAllBodies ? this.hooks.getAllBodies() : [];
    let safePos = { x: pos64.x, y: pos64.y, z: pos64.z };
    const fallbackDir = f.fallbackEscapeDir || ECLIPTIC_UP_64;

    for (let iter = 0; iter < 2; iter++) {
      for (const body of bodies) {
        // Same-body spherical arcs use local sampled terrain clearance on destAnchor
        // instead of the interplanetary 1.38R transit envelope.
        if (f.isSameBody && f.destAnchor && body.id === f.destAnchor.id) continue;

        const safeR = this._clearanceRadiusForFlight(
          body,
          rawT,
          f.startAnchor,
          f.destAnchor,
          f.startDistFromStart,
          f.destDistFromDest
        );
        if (safeR <= 0) continue;

        // Check both current camera point and the step segment prevPos -> safePos
        const { point: closest } = closestPointOnSegment64(prevPos64, safePos, body.position64);
        const segOffset = sub64(closest, body.position64);
        const segDist = len64(segOffset);

        const ptOffset = sub64(safePos, body.position64);
        const ptDist = len64(ptOffset);

        if (ptDist < safeR) {
          const esc = ptDist > 1e-3 ? scale64(ptOffset, 1 / ptDist) : fallbackDir;
          safePos = add64(body.position64, scale64(esc, safeR * 1.01));
        } else if (segDist < safeR) {
          const esc = segDist > 1e-3 ? scale64(segOffset, 1 / segDist) : fallbackDir;
          safePos = add64(safePos, scale64(esc, safeR * 1.02 - segDist));
        }
      }
    }
    return safePos;
  }

  /**
   * Enforce local terrain / photosphere / comet-lobe surface floor around the active anchor
   * (shared identically between same-body flights and manual orbit mode).
   */
  _enforceActiveBodySurfaceFloor(anchor, worldPos64) {
    if (!anchor || !anchor.radius) return worldPos64;
    const localPos = sub64(worldPos64, anchor.position64);
    let bodyFixedCam = localPos;
    if (anchor.orientationQuat) {
      _tmpInvQuat.copy(anchor.orientationQuat).invert();
      _tmpVec.set(localPos.x, localPos.y, localPos.z).applyQuaternion(_tmpInvQuat);
      bodyFixedCam = { x: _tmpVec.x, y: _tmpVec.y, z: _tmpVec.z };
    }
    const camGeo = cartesianToGeodetic(bodyFixedCam);
    const camGroundElev = Math.max(
      0,
      this.hooks.sampleTerrainElevation(camGeo.latRad, camGeo.lonRad)
    );
    const minClearance =
      anchor.type === 'star'
        ? this._getMinAltitude(anchor) * 0.85
        : Math.min(this._getMinAltitude(anchor) * 0.5, 1600, Math.max(120, anchor.radius * 0.14));
    const minRadius = Math.max(
      anchor.radius + camGroundElev + minClearance,
      anchor.type === 'comet' ? anchor.radius * 1.68 : 0
    );
    if (camGeo.radius < minRadius) {
      const lifted = scale64(normalize64(localPos), minRadius);
      return add64(anchor.position64, lifted);
    }
    return worldPos64;
  }

  /**
   * Prevent manual orbiting/zooming around one body from clipping inside another neighboring body.
   */
  _enforceManualOtherBodiesClearance(worldPos64, activeAnchorId) {
    const bodies = this.hooks.getAllBodies ? this.hooks.getAllBodies() : [];
    let pos = worldPos64;
    for (const body of bodies) {
      if (body.id === activeAnchorId || !body.radius) continue;
      const minR =
        body.type === 'star'
          ? body.radius * 1.25
          : body.type === 'comet'
          ? body.radius * 1.72
          : body.radius * 1.08;
      const offset = sub64(pos, body.position64);
      const d = len64(offset);
      if (d < minR) {
        const esc = d > 1e-3 ? scale64(offset, 1 / d) : ECLIPTIC_UP_64;
        pos = add64(body.position64, scale64(esc, minR));
      }
    }
    return pos;
  }

  _startFlight(spec) {
    const startAnchor = this._getCurrentAnchor();
    const destAnchor = spec.destAnchor;

    const isSameBody =
      this.viewMode === 'body' &&
      spec.destMode === 'body' &&
      startAnchor.id === destAnchor.id;
    const isSystemHop = this.viewMode === 'system' && spec.destMode === 'system';
    const isInterplanetary = !isSameBody && !isSystemHop;

    // Immediately pre-warm destination planet root tiles in the background
    if (spec.destMode === 'body' && !isSameBody) {
      this.hooks.onPrewarmBody(destAnchor.id);
    }

    // Switch immediately into System mode when departing a planet so Pass 1 shows full system cleanly
    if (spec.destMode === 'system' && this.viewMode !== 'system') {
      this.viewMode = 'system';
      this.hooks.onViewModeChange('system');
    }

    const startPos64 = { ...this.cameraWorldPos64 };
    const startQuat = this.cameraQuat.clone();

    const destPose = this._computeLiveDestPose(spec);
    const initialEndPos64 = destPose.worldPos64;

    const startDistFromStart =
      startAnchor.radius > 0 ? dist64(startPos64, startAnchor.position64) : 0;
    const destDistFromDest =
      destAnchor.radius > 0 ? dist64(initialEndPos64, destAnchor.position64) : 0;

    let duration;
    let waypoints = null;
    let bezierP1 = null;
    let bezierP2 = null;
    let usedFallback = false;
    let fallbackEscapeDir = ECLIPTIC_UP_64;
    let sphericalArc = null;

    if (isInterplanetary) {
      const built = this._buildCollisionFreeWaypoints(
        startPos64,
        initialEndPos64,
        startAnchor,
        destAnchor,
        startDistFromStart,
        destDistFromDest
      );
      waypoints = built.waypoints;
      bezierP1 = built.bezierP1;
      bezierP2 = built.bezierP2;
      usedFallback = built.usedFallback;
      fallbackEscapeDir = built.fallbackEscapeDir;
      duration = clamp(2.3 + Math.log10(Math.max(1, built.arcLen / 12_000_000)) * 0.95, 2.4, 5.2);
    } else if (isSystemHop) {
      // Exact spherical great-circle arc around the Sun (never cuts through inner system/Sun!)
      const rStart = len64(startPos64);
      const rEnd = len64(initialEndPos64);
      const dirStart = normalize64(startPos64);
      const dirEnd = normalize64(initialEndPos64);
      const angle = Math.acos(clamp(dot64(dirStart, dirEnd), -1, 1));
      let rotAxis = cross64(dirStart, dirEnd);
      if (len64(rotAxis) < 1e-5) {
        const ref = Math.abs(dirStart.y) < 0.9 ? ECLIPTIC_UP_64 : { x: 1, y: 0, z: 0 };
        rotAxis = normalize64(cross64(dirStart, ref));
      } else {
        rotAxis = normalize64(rotAxis);
      }
      sphericalArc = { rStart, rEnd, dirStart, initialDirEnd: dirEnd, angle, rotAxis };
      duration = clamp(1.3 + (angle / Math.PI) * 1.0, 1.3, 2.3);
    } else {
      // Exact spherical great-circle arc around destAnchor (never cuts through planet core even at 180°!)
      const localStart = sub64(startPos64, destAnchor.position64);
      const localEnd = sub64(initialEndPos64, destAnchor.position64);
      const rStart = len64(localStart);
      const rEnd = len64(localEnd);
      const dirStart = normalize64(localStart);
      const dirEnd = normalize64(localEnd);
      const angle = Math.acos(clamp(dot64(dirStart, dirEnd), -1, 1));
      let rotAxis = cross64(dirStart, dirEnd);
      if (len64(rotAxis) < 1e-5) {
        const ref = Math.abs(dirStart.y) < 0.9 ? ECLIPTIC_UP_64 : { x: 1, y: 0, z: 0 };
        rotAxis = normalize64(cross64(dirStart, ref));
      } else {
        rotAxis = normalize64(rotAxis);
      }
      sphericalArc = { rStart, rEnd, dirStart, initialDirEnd: dirEnd, angle, rotAxis };
      duration = clamp(1.1 + (angle / Math.PI) * 1.5, 1.1, 2.6);
    }

    this.flight = {
      isInterplanetary,
      isSystemHop,
      isSameBody,
      destMode: spec.destMode,
      startAnchor,
      destAnchor,
      startDistFromStart,
      destDistFromDest,
      initialStartAnchorPos64: { ...startAnchor.position64 },
      initialEndPos64,
      startPos64,
      waypoints,
      bezierP1,
      bezierP2,
      usedFallback,
      fallbackEscapeDir,
      sphericalArc,
      startQuat,
      destLatRad: spec.destLatRad,
      destEclLonRad: spec.destEclLonRad,
      destBodyUnit: spec.destBodyUnit,
      destRange: spec.destRange,
      destTiltRad: spec.destTiltRad,
      destHeadingRad: spec.destHeadingRad,
      trackSpin: spec.trackSpin,
      elapsed: 0,
      duration,
      swappedOrigin: isSameBody || spec.destMode === 'system',
    };
    this.mode = 'flight';
  }

  /**
   * Advance camera state by `dt` seconds.
   * @param {number} dt
   */
  update(dt) {
    const safeDt = Math.min(dt, 0.12);

    if (this.mode === 'flight' && this.flight) {
      this._updateFlight(safeDt);
      return;
    }

    this._updateOrbit(safeDt);
  }

  _updateFlight(dt) {
    const f = this.flight;
    f.elapsed += dt;
    const rawT = clamp(f.elapsed / f.duration, 0, 1);
    const u = smootherstep(rawT);
    const prevPos64 = { ...this.cameraWorldPos64 };

    // Recompute live destination pose so flights intercept planets & moons moving at up to 100x speed!
    const liveDestPose = this._computeLiveDestPose(f);

    if (f.isInterplanetary) {
      const startDelta = sub64(f.startAnchor.position64, f.initialStartAnchorPos64);
      const destDelta = sub64(liveDestPose.worldPos64, f.initialEndPos64);

      const basePos =
        !f.usedFallback && f.bezierP1 && f.bezierP2
          ? cubicBezier64(f.startPos64, f.bezierP1, f.bezierP2, f.initialEndPos64, u)
          : sampleCatmullRom64(f.waypoints, u);
      const candidatePos = add64(
        add64(basePos, scale64(startDelta, 1 - u)),
        scale64(destDelta, u)
      );
      this.cameraWorldPos64 = this._enforceLiveFlightClearance(candidatePos, prevPos64, f, rawT);
    } else if (f.isSystemHop) {
      const arc = f.sphericalArc;
      const dir = rotateAxisAngle64(arc.dirStart, arc.rotAxis, arc.angle * u);
      const midBase = 0.5 * (arc.rStart + arc.rEnd);
      const minSysR = Math.max(
        this.hooks.getSystemViewConfig().minAltitude,
        midBase * (1 + 0.12 * (arc.angle / Math.PI))
      );
      const r =
        (1 - u) * arc.rStart +
        u * arc.rEnd +
        Math.max(0, minSysR - midBase) * (4 * u * (1 - u));
      const candidatePos = scale64(dir, r);
      this.cameraWorldPos64 = this._enforceLiveFlightClearance(candidatePos, prevPos64, f, rawT);
    } else {
      // Same-body spherical great-circle arc + radial lift + live spin tracking
      const arc = f.sphericalArc;
      const liveLocalEnd = sub64(liveDestPose.worldPos64, f.destAnchor.position64);
      const rEndLive = len64(liveLocalEnd);
      const dirEndLive = normalize64(liveLocalEnd);

      let dir = rotateAxisAngle64(arc.dirStart, arc.rotAxis, arc.angle * u);
      if (f.trackSpin) {
        _tmpVecA.set(arc.initialDirEnd.x, arc.initialDirEnd.y, arc.initialDirEnd.z);
        _tmpVecB.set(dirEndLive.x, dirEndLive.y, dirEndLive.z);
        _tmpDeltaQuat.setFromUnitVectors(_tmpVecA, _tmpVecB);
        _tmpSlerpQuat.copy(IDENTITY_QUAT).slerp(_tmpDeltaQuat, u);
        _tmpVec.set(dir.x, dir.y, dir.z).applyQuaternion(_tmpSlerpQuat);
        dir = { x: _tmpVec.x, y: _tmpVec.y, z: _tmpVec.z };
      }

      const arcLift = f.destAnchor.radius * Math.min(1.4, arc.angle * 0.45);
      const midBase = 0.5 * (arc.rStart + rEndLive);
      const targetMidR = Math.max(midBase, f.destAnchor.radius + arcLift);
      const r =
        (1 - u) * arc.rStart +
        u * rEndLive +
        Math.max(0, targetMidR - midBase) * (4 * u * (1 - u));

      const candidatePos = add64(f.destAnchor.position64, scale64(dir, r));
      const clearedOthers = this._enforceLiveFlightClearance(candidatePos, prevPos64, f, rawT);
      this.cameraWorldPos64 = this._enforceActiveBodySurfaceFloor(f.destAnchor, clearedOthers);
    }

    // Atomic mid-flight floating-origin swap when arriving at a planetary/solar body
    if (f.destMode === 'body' && !f.swappedOrigin && rawT >= 0.45) {
      f.swappedOrigin = true;
      this.viewMode = 'body';
      this.hooks.onSwitchActiveBody(f.destAnchor.id);
    }

    // Smooth, ecliptic-level camera orientation across all transition types
    if (f.isInterplanetary) {
      const gazeT = smootherstep(clamp((rawT - 0.08) / 0.52, 0, 1));
      const lookPoint64 = lerp64(f.startAnchor.position64, f.destAnchor.position64, gazeT);
      const cruiseQuat = lookAtQuat64(this.cameraWorldPos64, lookPoint64, ECLIPTIC_UP_3);

      const departBlend = smootherstep(clamp(rawT / 0.28, 0, 1));
      const arriveBlend = smootherstep(clamp((rawT - 0.58) / 0.42, 0, 1));

      const q = f.startQuat.clone().slerp(cruiseQuat, departBlend);
      q.slerp(liveDestPose.quaternion, arriveBlend);
      this.cameraQuat.copy(q);
    } else if (f.isSystemHop) {
      const lookQuat = lookAtQuat64(this.cameraWorldPos64, SYSTEM_ANCHOR.position64, ECLIPTIC_UP_3);
      const arriveBlend = smootherstep(clamp((rawT - 0.55) / 0.45, 0, 1));
      this.cameraQuat.copy(lookQuat).slerp(liveDestPose.quaternion, arriveBlend);
    } else if (f.sphericalArc && f.sphericalArc.angle > 0.35) {
      // Wide same-body orbital hop: smoothly keep the planet centered with solar plane horizontal
      const lookPlanetQuat = lookAtQuat64(
        this.cameraWorldPos64,
        f.destAnchor.position64,
        ECLIPTIC_UP_3
      );
      const departBlend = smootherstep(clamp(rawT / 0.28, 0, 1));
      const arriveBlend = smootherstep(clamp((rawT - 0.65) / 0.35, 0, 1));
      const q = f.startQuat.clone().slerp(lookPlanetQuat, departBlend);
      q.slerp(liveDestPose.quaternion, arriveBlend);
      this.cameraQuat.copy(q);
    } else {
      this.cameraQuat.copy(f.startQuat).slerp(liveDestPose.quaternion, u);
    }

    if (rawT >= 1) {
      this.viewMode = f.destMode;
      this.latRad = liveDestPose.latRad;
      this.lonRad = liveDestPose.lonRad;
      this.range = f.destRange;
      this.tiltRad = f.destTiltRad;
      this.headingRad = f.destHeadingRad;

      this.desiredLatRad = this.latRad;
      this.desiredLonRad = this.lonRad;
      this.desiredRange = this.range;
      this.desiredTiltRad = this.tiltRad;
      this.desiredHeadingRad = this.headingRad;

      this.cameraWorldPos64 = liveDestPose.worldPos64;
      this.cameraQuat.copy(liveDestPose.quaternion);
      this.flight = null;
      this.mode = f.destMode === 'system' ? 'system' : 'orbit';
    }
  }

  _updateOrbit(dt) {
    const anchor = this._getCurrentAnchor();
    const smoothDt = Math.min(dt, 0.05);
    const damp = 1 - Math.exp(-10 * smoothDt);
    const zoomDamp = 1 - Math.exp(-11 * smoothDt);

    let dLon = this.desiredLonRad - this.lonRad;
    if (dLon > Math.PI) dLon -= Math.PI * 2;
    if (dLon < -Math.PI) dLon += Math.PI * 2;

    this.latRad += (this.desiredLatRad - this.latRad) * damp;
    this.lonRad = wrapLonDeg((this.lonRad + dLon * damp) * RAD2DEG) * DEG2RAD;
    const logRange = Math.log(Math.max(1, this.range));
    const logDesired = Math.log(Math.max(1, this.desiredRange));
    this.range = Math.exp(logRange + (logDesired - logRange) * zoomDamp);
    this.tiltRad += (this.desiredTiltRad - this.tiltRad) * damp;
    this.headingRad += (this.desiredHeadingRad - this.headingRad) * damp;

    if (this.viewMode === 'system') {
      const pose = computeOrbitPose(
        SYSTEM_ANCHOR,
        this.latRad,
        this.lonRad,
        this.range,
        this.tiltRad,
        this.headingRad,
        0
      );
      this.cameraWorldPos64 = this._enforceManualOtherBodiesClearance(pose.worldPos64, 'system');
      this.cameraQuat.copy(pose.quaternion);
      return;
    }

    // Transform ecliptic target direction into body-fixed coordinates for terrain sampling
    let targetElev = 0;
    if (this.range < anchor.radius * 0.4) {
      const uEcl = geodeticToUnit(this.latRad, this.lonRad);
      _tmpVec.set(uEcl.x, uEcl.y, uEcl.z);
      if (anchor.orientationQuat) {
        _tmpInvQuat.copy(anchor.orientationQuat).invert();
        _tmpVec.applyQuaternion(_tmpInvQuat);
      }
      const targetGeo = cartesianToGeodetic(_tmpVec);
      targetElev = Math.max(
        0,
        this.hooks.sampleTerrainElevation(targetGeo.latRad, targetGeo.lonRad)
      );
    }

    const pose = computeOrbitPose(
      anchor,
      this.latRad,
      this.lonRad,
      this.range,
      this.tiltRad,
      this.headingRad,
      targetElev
    );

    // Surface / photosphere / comet-lobe collision floor + neighboring body clearance
    const flooredPos = this._enforceActiveBodySurfaceFloor(anchor, pose.worldPos64);
    this.cameraWorldPos64 = this._enforceManualOtherBodiesClearance(flooredPos, anchor.id);
    this.cameraQuat.copy(pose.quaternion);
  }

  /** Return live geodetic readout (in body-fixed coords for worlds, or ecliptic coords for System view). */
  getTelemetrySnapshot() {
    if (this.viewMode === 'system') {
      const geo = cartesianToGeodetic(this.cameraWorldPos64);
      return {
        latDeg: geo.latRad * RAD2DEG,
        lonDeg: wrapLonDeg(geo.lonRad * RAD2DEG),
        altitudeMeters: geo.radius,
        isFlying: this.mode === 'flight',
      };
    }

    const body = this.hooks.getActiveBody();
    let localPos = sub64(this.cameraWorldPos64, body.position64);
    if (body.orientationQuat) {
      _tmpInvQuat.copy(body.orientationQuat).invert();
      _tmpVec.set(localPos.x, localPos.y, localPos.z).applyQuaternion(_tmpInvQuat);
      localPos = { x: _tmpVec.x, y: _tmpVec.y, z: _tmpVec.z };
    }
    const geo = cartesianToGeodetic(localPos);
    return {
      latDeg: geo.latRad * RAD2DEG,
      lonDeg: wrapLonDeg(geo.lonRad * RAD2DEG),
      altitudeMeters: Math.max(0, geo.radius - body.radius),
      isFlying: this.mode === 'flight',
    };
  }
}
