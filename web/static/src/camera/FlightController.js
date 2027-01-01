import * as THREE from 'three';
import {
  add64,
  cartesianToGeodetic,
  clamp,
  cross64,
  DEG2RAD,
  dist64,
  geodeticENU,
  geodeticToCartesian,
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

const _tmpVec = new THREE.Vector3();
const _tmpInvQuat = new THREE.Quaternion();

/**
 * Compute exact camera world position (Float64) and orientation (Quaternion)
 * from local orbit parameters (lat, inertialLon, range, tilt, heading) around
 * an anchor body or the heliocentric System origin.
 *
 * Uses the body's inertial axial tilt quaternion (`anchor.tiltQuat`) so the camera
 * orbits cleanly around true tilted geographic poles while the planet spins beneath it.
 *
 * @param {any} anchor
 * @param {number} latRad
 * @param {number} lonRad         // inertial equatorial longitude (radians)
 * @param {number} range          // meters from target point on mean surface (or origin if radius == 0)
 * @param {number} tiltRad        // 0 = straight down, ~1.28 rad (~73°) = grazing horizon
 * @param {number} headingRad     // 0 = North up, +pi/2 = East up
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

  // Camera +X = camY x camZ (right-handed)
  const camX = normalize64(cross64(camY, camZ));

  const targetLocal =
    anchor.radius > 0
      ? geodeticToCartesian(latRad, lonRad, anchor.radius + surfaceElev)
      : { x: 0, y: 0, z: 0 };
  let localPos = add64(targetLocal, scale64(camZ, range));

  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(camX.x, camX.y, camX.z),
    new THREE.Vector3(camY.x, camY.y, camY.z),
    new THREE.Vector3(camZ.x, camZ.y, camZ.z)
  );
  const quaternion = new THREE.Quaternion().setFromRotationMatrix(basis);

  if (anchor.tiltQuat) {
    _tmpVec.set(localPos.x, localPos.y, localPos.z).applyQuaternion(anchor.tiltQuat);
    localPos = { x: _tmpVec.x, y: _tmpVec.y, z: _tmpVec.z };
    quaternion.premultiply(anchor.tiltQuat);
  }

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
 * Build a lookAt quaternion in Three.js from Float64 eye and target positions.
 */
function lookAtQuat64(eye64, target64, upVec3) {
  const dir = normalize64(sub64(eye64, target64)); // +Z away from target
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
 * Unified Planetary Orbit, System Overview, and Moving-Target Interplanetary Flight Controller.
 */
export class FlightController {
  /**
   * @param {HTMLElement} domElement
   * @param {{
   *   getActiveBody: () => import('../config/bodies.js').BodyConfig,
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

    // Orbit target parameters (smoothly damped toward `desired*`)
    const initialBody = hooks.getActiveBody();
    const dv = initialBody.defaultView;

    this.latRad = dv.lat * DEG2RAD;
    this.lonRad = dv.lon * DEG2RAD + (initialBody.spinAngleRad || 0);
    this.range = dv.altitude;
    this.tiltRad = dv.tiltDeg * DEG2RAD;
    this.headingRad = dv.headingDeg * DEG2RAD;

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
        const altRatio = clamp(this.range / body.radius, 0.0012, 2.2);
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
        const nextRange = Math.max(minAlt, body.radius * 0.004, this.range * 0.38);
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
   * Release an interrupted flight cleanly into either System or local orbit mode.
   */
  _cancelFlightToCurrentPose() {
    const anchor = this._getCurrentAnchor();
    let localPos = sub64(this.cameraWorldPos64, anchor.position64);
    if (anchor.tiltQuat) {
      _tmpInvQuat.copy(anchor.tiltQuat).invert();
      _tmpVec.set(localPos.x, localPos.y, localPos.z).applyQuaternion(_tmpInvQuat);
      localPos = { x: _tmpVec.x, y: _tmpVec.y, z: _tmpVec.z };
    }
    const geo = cartesianToGeodetic(localPos);

    this.latRad = clamp(geo.latRad, -86 * DEG2RAD, 86 * DEG2RAD);
    this.lonRad = geo.lonRad;
    this.range = clamp(
      geo.radius - anchor.radius,
      this._getMinAltitude(anchor),
      this._getMaxAltitude(anchor)
    );
    this.tiltRad = this.viewMode === 'system' ? 0 : 12 * DEG2RAD;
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
   * Compute an attractive inertial arrival longitude facing the sunlit side of `body`
   * so arriving at a planet after it has moved along its orbit still frames daylight cleanly.
   */
  _sunlitArrivalLonRad(body) {
    if (body.type === 'star') {
      return body.defaultView.lon * DEG2RAD;
    }
    const sun = this.hooks.getBodyById('sun');
    if (!sun) return body.defaultView.lon * DEG2RAD;

    const toSun = normalize64(sub64(sun.position64, body.position64));
    _tmpVec.set(toSun.x, toSun.y, toSun.z);
    if (body.tiltQuat) {
      _tmpInvQuat.copy(body.tiltQuat).invert();
      _tmpVec.applyQuaternion(_tmpInvQuat);
    }
    const sunLonRad = Math.atan2(_tmpVec.x, _tmpVec.z);
    // Offset ~18° off sub-solar meridian for dramatic sunlit relief + twilight limb
    return wrapLonDeg((sunLonRad + 18 * DEG2RAD) * RAD2DEG) * DEG2RAD;
  }

  /**
   * Fly seamlessly to a body's default orbital view (tracks moving planets cleanly).
   * @param {string} bodyId
   */
  flyToBody(bodyId) {
    const destBody = this.hooks.getBodyById(bodyId);
    if (!destBody) return;
    const dv = destBody.defaultView;
    const arrivalInertialLonRad = this._sunlitArrivalLonRad(destBody);
    this._startFlight({
      destMode: 'body',
      destAnchor: destBody,
      destLatRad: dv.lat * DEG2RAD,
      destInertialLonRad: arrivalInertialLonRad,
      destBodyLonRad: null,
      destRange: dv.altitude,
      destTiltRad: (dv.tiltDeg ?? 14) * DEG2RAD,
      destHeadingRad: (dv.headingDeg ?? 0) * DEG2RAD,
      trackSpin: false,
    });
  }

  /**
   * Fly seamlessly to a specific geodetic surface landmark on any body.
   *
   * @param {string} destBodyId
   * @param {{ lat: number, lon: number, altitude: number, tiltDeg?: number, headingDeg?: number }} target
   */
  flyToSurface(destBodyId, target) {
    const destBody = this.hooks.getBodyById(destBodyId);
    if (!destBody) return;
    const bodyLonRad = target.lon * DEG2RAD;
    this._startFlight({
      destMode: 'body',
      destAnchor: destBody,
      destLatRad: target.lat * DEG2RAD,
      destInertialLonRad: wrapLonDeg((bodyLonRad + (destBody.spinAngleRad || 0)) * RAD2DEG) * DEG2RAD,
      destBodyLonRad: bodyLonRad,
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
      destInertialLonRad: v.lon * DEG2RAD,
      destBodyLonRad: null,
      destRange: v.altitude,
      destTiltRad: (v.tiltDeg ?? 0) * DEG2RAD,
      destHeadingRad: (v.headingDeg ?? 0) * DEG2RAD,
      trackSpin: false,
    });
  }

  _computeLiveDestPose(f) {
    const lonRad =
      f.trackSpin && f.destBodyLonRad !== null
        ? wrapLonDeg((f.destBodyLonRad + (f.destAnchor.spinAngleRad || 0)) * RAD2DEG) * DEG2RAD
        : f.destInertialLonRad;

    const pose = computeOrbitPose(
      f.destAnchor,
      f.destLatRad,
      lonRad,
      f.destRange,
      f.destTiltRad,
      f.destHeadingRad,
      0
    );
    return { ...pose, lonRad };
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

    let p1;
    let p2;
    let duration;

    if (isInterplanetary) {
      const chord = dist64(startPos64, initialEndPos64);
      const startOutward =
        startAnchor.radius > 0
          ? normalize64(sub64(startPos64, startAnchor.position64))
          : normalize64(sub64(initialEndPos64, startPos64));
      const endOutward =
        destAnchor.radius > 0
          ? normalize64(sub64(initialEndPos64, destAnchor.position64))
          : normalize64(sub64(initialEndPos64, { x: 0, y: 0, z: 0 }));

      const pullOut = Math.max(startAnchor.radius * 2.2, chord * 0.22);
      const pullIn = Math.max(destAnchor.radius * 2.4, chord * 0.24);

      const chordDir = normalize64(sub64(initialEndPos64, startPos64));
      let sideLift = cross64(chordDir, { x: 0, y: 1, z: 0 });
      if (len64(sideLift) < 1e-4) {
        sideLift = { x: 1, y: 0, z: 0 };
      } else {
        sideLift = normalize64(sideLift);
      }
      const eclipticLift = { x: 0, y: chord * 0.045, z: 0 };

      p1 = add64(
        add64(add64(startPos64, scale64(startOutward, pullOut)), scale64(sideLift, chord * 0.08)),
        eclipticLift
      );
      p2 = add64(
        add64(add64(initialEndPos64, scale64(endOutward, pullIn)), scale64(sideLift, chord * 0.06)),
        eclipticLift
      );

      // Ensure non-solar routes curve safely around the Sun
      const sunBody = this.hooks.getBodyById('sun');
      if (sunBody && startAnchor.id !== 'sun' && destAnchor.id !== 'sun') {
        const midPt = cubicBezier64(startPos64, p1, p2, initialEndPos64, 0.5);
        const sunClearance = sunBody.radius * 2.35;
        const midDist = dist64(midPt, sunBody.position64);
        if (midDist < sunClearance) {
          const pushDir =
            midDist > 1
              ? normalize64(sub64(midPt, sunBody.position64))
              : { x: 0, y: 1, z: 0 };
          const boost = scale64(pushDir, (sunClearance - midDist) * 1.45);
          p1 = add64(p1, boost);
          p2 = add64(p2, boost);
        }
      }

      duration = clamp(2.3 + Math.log10(Math.max(1, chord / 12_000_000)) * 0.95, 2.4, 5.0);
    } else if (isSystemHop) {
      // Smooth spherical swing between System overview vantages
      const startDir = normalize64(startPos64);
      const endDir = normalize64(initialEndPos64);
      const peakR = Math.max(len64(startPos64), len64(initialEndPos64), 1_600_000_000);
      p1 = scale64(normalize64(lerp64(startDir, endDir, 0.33)), peakR);
      p2 = scale64(normalize64(lerp64(startDir, endDir, 0.67)), peakR);
      duration = 1.6;
    } else {
      // Same-planet great-circle landmark hop
      const localStart = sub64(startPos64, destAnchor.position64);
      const localEnd = sub64(initialEndPos64, destAnchor.position64);
      const chordLocal = dist64(localStart, localEnd);

      const startDir = normalize64(localStart);
      const endDir = normalize64(localEnd);
      const peakAltitude =
        destAnchor.radius +
        Math.max(
          len64(localStart) - destAnchor.radius,
          len64(localEnd) - destAnchor.radius,
          chordLocal * 0.42
        );

      const midDir1 = normalize64(lerp64(startDir, endDir, 0.33));
      const midDir2 = normalize64(lerp64(startDir, endDir, 0.67));
      p1 = add64(destAnchor.position64, scale64(midDir1, peakAltitude));
      p2 = add64(destAnchor.position64, scale64(midDir2, peakAltitude));

      duration = clamp(1.1 + (chordLocal / destAnchor.radius) * 0.9, 1.1, 2.5);
    }

    this.flight = {
      isInterplanetary,
      isSystemHop,
      destMode: spec.destMode,
      startAnchor,
      destAnchor,
      initialStartAnchorPos64: { ...startAnchor.position64 },
      initialEndPos64,
      startPos64,
      p1,
      p2,
      startQuat,
      destLatRad: spec.destLatRad,
      destInertialLonRad: spec.destInertialLonRad,
      destBodyLonRad: spec.destBodyLonRad,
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

    // Recompute live destination pose so flights intercept planets & moons moving at up to 100x speed!
    const liveDestPose = this._computeLiveDestPose(f);
    const startDelta = sub64(f.startAnchor.position64, f.initialStartAnchorPos64);
    const destDelta = sub64(liveDestPose.worldPos64, f.initialEndPos64);

    const basePos = cubicBezier64(f.startPos64, f.p1, f.p2, f.initialEndPos64, u);
    this.cameraWorldPos64 = add64(
      add64(basePos, scale64(startDelta, 1 - u)),
      scale64(destDelta, u)
    );

    // Atomic mid-flight floating-origin swap when arriving at a planetary/solar body
    if (f.destMode === 'body' && !f.swappedOrigin && rawT >= 0.45) {
      f.swappedOrigin = true;
      this.viewMode = 'body';
      this.hooks.onSwitchActiveBody(f.destAnchor.id);
    }

    if (f.isInterplanetary) {
      const gazeT = smootherstep(clamp((rawT - 0.08) / 0.52, 0, 1));
      const lookPoint64 = lerp64(f.startAnchor.position64, f.destAnchor.position64, gazeT);
      const cruiseQuat = lookAtQuat64(
        this.cameraWorldPos64,
        lookPoint64,
        new THREE.Vector3(0, 1, 0)
      );

      const departBlend = smootherstep(clamp(rawT / 0.28, 0, 1));
      const arriveBlend = smootherstep(clamp((rawT - 0.58) / 0.42, 0, 1));

      const q = f.startQuat.clone().slerp(cruiseQuat, departBlend);
      q.slerp(liveDestPose.quaternion, arriveBlend);
      this.cameraQuat.copy(q);
    } else if (f.isSystemHop) {
      const lookQuat = lookAtQuat64(
        this.cameraWorldPos64,
        SYSTEM_ANCHOR.position64,
        new THREE.Vector3(0, 1, 0)
      );
      const arriveBlend = smootherstep(clamp((rawT - 0.55) / 0.45, 0, 1));
      this.cameraQuat.copy(lookQuat).slerp(liveDestPose.quaternion, arriveBlend);
    } else {
      this.cameraQuat.copy(f.startQuat).slerp(liveDestPose.quaternion, u);
    }

    if (rawT >= 1) {
      this.viewMode = f.destMode;
      this.latRad = f.destLatRad;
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
    const damp = 1 - Math.exp(-10 * dt);

    let dLon = this.desiredLonRad - this.lonRad;
    if (dLon > Math.PI) dLon -= Math.PI * 2;
    if (dLon < -Math.PI) dLon += Math.PI * 2;

    this.latRad += (this.desiredLatRad - this.latRad) * damp;
    this.lonRad = wrapLonDeg((this.lonRad + dLon * damp) * RAD2DEG) * DEG2RAD;
    this.range += (this.desiredRange - this.range) * damp;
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
      this.cameraWorldPos64 = pose.worldPos64;
      this.cameraQuat.copy(pose.quaternion);
      return;
    }

    // Body-fixed longitude beneath orbit target for smooth terrain framing
    const targetGeoLonRad =
      wrapLonDeg((this.lonRad - (anchor.spinAngleRad || 0)) * RAD2DEG) * DEG2RAD;
    const targetElev =
      this.range < anchor.radius * 0.4
        ? Math.max(0, this.hooks.sampleTerrainElevation(this.latRad, targetGeoLonRad))
        : 0;

    const pose = computeOrbitPose(
      anchor,
      this.latRad,
      this.lonRad,
      this.range,
      this.tiltRad,
      this.headingRad,
      targetElev
    );

    // Surface / photosphere collision floor in body-fixed coordinates
    let bodyFixedCam = pose.localPos;
    if (anchor.orientationQuat) {
      _tmpInvQuat.copy(anchor.orientationQuat).invert();
      _tmpVec.set(pose.localPos.x, pose.localPos.y, pose.localPos.z).applyQuaternion(_tmpInvQuat);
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
        : Math.min(1600, Math.max(180, anchor.radius * 0.14));
    const minRadius = anchor.radius + camGroundElev + minClearance;
    if (camGeo.radius < minRadius) {
      const lifted = scale64(normalize64(pose.localPos), minRadius);
      pose.worldPos64 = add64(anchor.position64, lifted);
    }

    this.cameraWorldPos64 = pose.worldPos64;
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
