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

/**
 * Compute exact camera world position (Float64) and orientation (Quaternion)
 * from local planetary orbit parameters (lat, lon, range, tilt, heading).
 *
 * Orthogonal basis guarantees zero gimbal lock even at tilt = 0 (nadir view).
 *
 * @param {import('../config/bodies.js').BodyConfig} body
 * @param {number} latRad
 * @param {number} lonRad
 * @param {number} range          // meters from target point on mean surface
 * @param {number} tiltRad        // 0 = straight down, ~1.28 rad (~73°) = grazing horizon
 * @param {number} headingRad     // 0 = North up, +pi/2 = East up
 * @param {number} surfaceElev    // optional surface elevation offset in meters
 */
export function computeOrbitPose(body, latRad, lonRad, range, tiltRad, headingRad, surfaceElev = 0) {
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

  const targetLocal = geodeticToCartesian(latRad, lonRad, body.radius + surfaceElev);
  const localPos = add64(targetLocal, scale64(camZ, range));
  const worldPos64 = add64(body.position64, localPos);

  const basis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(camX.x, camX.y, camX.z),
    new THREE.Vector3(camY.x, camY.y, camY.z),
    new THREE.Vector3(camZ.x, camZ.y, camZ.z)
  );
  const quaternion = new THREE.Quaternion().setFromRotationMatrix(basis);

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
 * Unified Planetary Orbit + Interplanetary Flight Camera Controller.
 *
 * Manages:
 *  - Smooth damped planetary orbit, pan, tilt, heading, and exponential zoom
 *  - Terrain collision floor so camera never clips underground
 *  - C2-continuous cubic Bezier interplanetary flight with atomic mid-flight origin swap
 *  - Same-planet great-circle landmark hops
 */
export class FlightController {
  /**
   * @param {HTMLElement} domElement
   * @param {{
   *   getActiveBody: () => import('../config/bodies.js').BodyConfig,
   *   getBodyById: (id: string) => import('../config/bodies.js').BodyConfig | undefined,
   *   sampleTerrainElevation: (latRad: number, lonRad: number) => number,
   *   pickDistantBody: (ndc: THREE.Vector2) => string | null,
   *   pickLocalSurface: (ndc: THREE.Vector2) => { latRad: number, lonRad: number } | null,
   *   onPrewarmBody: (bodyId: string) => void,
   *   onSwitchActiveBody: (bodyId: string) => void,
   * }} hooks
   */
  constructor(domElement, hooks) {
    this.domElement = domElement;
    this.hooks = hooks;

    /** @type {'orbit' | 'flight'} */
    this.mode = 'orbit';

    // Orbit target parameters (smoothly damped toward `desired*`)
    const initialBody = hooks.getActiveBody();
    const dv = initialBody.defaultView;

    this.latRad = dv.lat * DEG2RAD;
    this.lonRad = dv.lon * DEG2RAD;
    this.range = dv.altitude;
    this.tiltRad = dv.tiltDeg * DEG2RAD;
    this.headingRad = dv.headingDeg * DEG2RAD;

    this.desiredLatRad = this.latRad;
    this.desiredLonRad = this.lonRad;
    this.desiredRange = this.range;
    this.desiredTiltRad = this.tiltRad;
    this.desiredHeadingRad = this.headingRad;

    // Canonical Float64 world pose synced every frame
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

    // Flight animation state
    this.flight = null;

    // Pointer interaction state
    this._dragging = false;
    this._dragMode = 'pan'; // 'pan' | 'tilt'
    this._pointerDownPos = { x: 0, y: 0 };
    this._lastPointer = { x: 0, y: 0 };
    this._movedDistance = 0;

    this._bindEvents();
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
        // Hover cursor check for clickable distant planets in the sky
        const ndc = this._eventToNdc(e);
        const hovered = this.hooks.pickDistantBody(ndc);
        el.classList.toggle('planet-hover', hovered !== null);
        return;
      }

      const dx = e.clientX - this._lastPointer.x;
      const dy = e.clientY - this._lastPointer.y;
      this._lastPointer = { x: e.clientX, y: e.clientY };
      this._movedDistance += Math.hypot(dx, dy);

      // Cancel active flight smoothly if the user intentionally grabs the camera
      if (this.mode === 'flight' && this._movedDistance > 8) {
        this._cancelFlightToCurrentPose();
      }

      if (this.mode !== 'orbit') return;

      const body = this.hooks.getActiveBody();

      if (this._dragMode === 'tilt') {
        this.desiredHeadingRad -= dx * 0.0055;
        this.desiredTiltRad = clamp(this.desiredTiltRad - dy * 0.005, 0, 74 * DEG2RAD);
      } else {
        // Scale angular pan speed proportionally with altitude so both global orbit and low canyon panning feel crisp
        const altRatio = clamp(this.range / body.radius, 0.0012, 2.2);
        const angularScale = (0.0024 * Math.min(altRatio, 1.4)) / Math.max(0.25, Math.cos(this.desiredLatRad * 0.85));

        // Rotate screen drag into planet-local heading frame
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

      // Single click on a distant planet in the sky -> launch interplanetary flight!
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
        const body = this.hooks.getActiveBody();
        const zoomFactor = Math.exp(clamp(e.deltaY, -240, 240) * 0.00135);
        const minRange = this._getMinAltitude(body);
        const maxRange = 3_200_000_000; // Wide enough to view full inner system orbital planes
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

  _getMinAltitude(body) {
    return body.minAltitude ?? Math.max(2200, body.radius * 0.0005);
  }

  /**
   * Smoothly release an interrupted flight into local orbit mode anchored to the current view.
   */
  _cancelFlightToCurrentPose() {
    const body = this.hooks.getActiveBody();
    const localPos = sub64(this.cameraWorldPos64, body.position64);
    const geo = cartesianToGeodetic(localPos);

    this.latRad = clamp(geo.latRad, -86 * DEG2RAD, 86 * DEG2RAD);
    this.lonRad = geo.lonRad;
    this.range = Math.max(this._getMinAltitude(body), geo.radius - body.radius);
    this.tiltRad = 12 * DEG2RAD;
    this.headingRad = 0;

    this.desiredLatRad = this.latRad;
    this.desiredLonRad = this.lonRad;
    this.desiredRange = this.range;
    this.desiredTiltRad = this.tiltRad;
    this.desiredHeadingRad = this.headingRad;

    this.flight = null;
    this.mode = 'orbit';
  }

  /**
   * Fly seamlessly to a planet's default orbital view.
   * @param {string} bodyId
   */
  flyToBody(bodyId) {
    const destBody = this.hooks.getBodyById(bodyId);
    if (!destBody) return;
    this.flyToSurface(bodyId, destBody.defaultView);
  }

  /**
   * Fly seamlessly to any surface location on either the active planet or another planet.
   *
   * @param {string} destBodyId
   * @param {{ lat: number, lon: number, altitude: number, tiltDeg?: number, headingDeg?: number }} target
   */
  flyToSurface(destBodyId, target) {
    const startBody = this.hooks.getActiveBody();
    const destBody = this.hooks.getBodyById(destBodyId);
    if (!destBody) return;

    const isInterplanetary = startBody.id !== destBody.id;

    // Immediately pre-warm destination planet's root tiles in the background!
    if (isInterplanetary) {
      this.hooks.onPrewarmBody(destBody.id);
    }

    const destLatRad = target.lat * DEG2RAD;
    const destLonRad = target.lon * DEG2RAD;
    const destRange = target.altitude;
    const destTiltRad = (target.tiltDeg ?? 18) * DEG2RAD;
    const destHeadingRad = (target.headingDeg ?? 0) * DEG2RAD;

    const startPos64 = { ...this.cameraWorldPos64 };
    const startQuat = this.cameraQuat.clone();

    const destPose = computeOrbitPose(
      destBody,
      destLatRad,
      destLonRad,
      destRange,
      destTiltRad,
      destHeadingRad,
      0
    );

    const endPos64 = destPose.worldPos64;
    const endQuat = destPose.quaternion;

    let p1;
    let p2;
    let duration;

    if (isInterplanetary) {
      const chord = dist64(startPos64, endPos64);
      const startOutward = normalize64(sub64(startPos64, startBody.position64));
      const endOutward = normalize64(sub64(endPos64, destBody.position64));

      // Lift cleanly out of departure gravity well and swing gracefully into arrival orbit
      const pullOut = Math.max(startBody.radius * 2.2, chord * 0.22);
      const pullIn = Math.max(destBody.radius * 2.4, chord * 0.24);

      // Gentle cross-track + slight above-ecliptic arc so orbital paths sweep cinematically below
      const chordDir = normalize64(sub64(endPos64, startPos64));
      const sideLift = normalize64(cross64(chordDir, { x: 0, y: 1, z: 0 }));
      const eclipticLift = { x: 0, y: chord * 0.045, z: 0 };

      p1 = add64(
        add64(add64(startPos64, scale64(startOutward, pullOut)), scale64(sideLift, chord * 0.08)),
        eclipticLift
      );
      p2 = add64(
        add64(add64(endPos64, scale64(endOutward, pullIn)), scale64(sideLift, chord * 0.06)),
        eclipticLift
      );

      // Ensure non-solar interplanetary routes curve safely around the Sun
      const sunBody = this.hooks.getBodyById('sun');
      if (sunBody && startBody.id !== 'sun' && destBody.id !== 'sun') {
        const midPt = cubicBezier64(startPos64, p1, p2, endPos64, 0.5);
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

      // Smoothly scaled duration: ~3.1s Earth<->Moon, ~4.4s Earth<->Mars, ~4.6s Earth<->Sun
      duration = clamp(2.4 + Math.log10(Math.max(1, chord / 12_000_000)) * 1.25, 2.7, 5.0);
    } else {
      // Same-planet hop: lift radially along the great-circle midpoint so we never clip the sphere
      const localStart = sub64(startPos64, destBody.position64);
      const localEnd = sub64(endPos64, destBody.position64);
      const chordLocal = dist64(localStart, localEnd);

      const startDir = normalize64(localStart);
      const endDir = normalize64(localEnd);
      const peakAltitude =
        destBody.radius +
        Math.max(
          len64(localStart) - destBody.radius,
          len64(localEnd) - destBody.radius,
          chordLocal * 0.42
        );

      const midDir1 = normalize64(lerp64(startDir, endDir, 0.33));
      const midDir2 = normalize64(lerp64(startDir, endDir, 0.67));
      p1 = add64(destBody.position64, scale64(midDir1, peakAltitude));
      p2 = add64(destBody.position64, scale64(midDir2, peakAltitude));

      duration = clamp(1.1 + (chordLocal / destBody.radius) * 0.9, 1.1, 2.5);
    }

    this.flight = {
      isInterplanetary,
      startBody,
      destBody,
      startPos64,
      p1,
      p2,
      endPos64,
      startQuat,
      endQuat,
      destLatRad,
      destLonRad,
      destRange,
      destTiltRad,
      destHeadingRad,
      elapsed: 0,
      duration,
      swappedOrigin: !isInterplanetary,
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

    // Position along C2-smooth Float64 Bezier trajectory
    this.cameraWorldPos64 = cubicBezier64(f.startPos64, f.p1, f.p2, f.endPos64, u);

    // Atomic mid-flight floating-origin swap (0-pixel discontinuity!)
    if (f.isInterplanetary && !f.swappedOrigin && rawT >= 0.45) {
      f.swappedOrigin = true;
      this.hooks.onSwitchActiveBody(f.destBody.id);
    }

    if (f.isInterplanetary) {
      // Smoothly turn camera gaze from departure planet toward arrival planet, then lock into arrival pose
      const gazeT = smootherstep(clamp((rawT - 0.08) / 0.52, 0, 1));
      const lookPoint64 = lerp64(f.startBody.position64, f.destBody.position64, gazeT);
      const cruiseQuat = lookAtQuat64(
        this.cameraWorldPos64,
        lookPoint64,
        new THREE.Vector3(0, 1, 0)
      );

      // Blend startQuat -> cruiseQuat -> endQuat with smooth envelopes
      const departBlend = smootherstep(clamp(rawT / 0.28, 0, 1));
      const arriveBlend = smootherstep(clamp((rawT - 0.58) / 0.42, 0, 1));

      const q = f.startQuat.clone().slerp(cruiseQuat, departBlend);
      q.slerp(f.endQuat, arriveBlend);
      this.cameraQuat.copy(q);
    } else {
      // Same-planet hop: smoothly slerp orientation from departure to landmark framing
      this.cameraQuat.copy(f.startQuat).slerp(f.endQuat, u);
    }

    if (rawT >= 1) {
      // Hand off cleanly to orbit controller at exact destination coordinates
      this.latRad = f.destLatRad;
      this.lonRad = f.destLonRad;
      this.range = f.destRange;
      this.tiltRad = f.destTiltRad;
      this.headingRad = f.destHeadingRad;

      this.desiredLatRad = this.latRad;
      this.desiredLonRad = this.lonRad;
      this.desiredRange = this.range;
      this.desiredTiltRad = this.tiltRad;
      this.desiredHeadingRad = this.headingRad;

      this.cameraWorldPos64 = f.endPos64;
      this.cameraQuat.copy(f.endQuat);
      this.flight = null;
      this.mode = 'orbit';
    }
  }

  _updateOrbit(dt) {
    const body = this.hooks.getActiveBody();
    const damp = 1 - Math.exp(-10 * dt);

    // Shortest-arc longitude damping across ±180° dateline
    let dLon = this.desiredLonRad - this.lonRad;
    if (dLon > Math.PI) dLon -= Math.PI * 2;
    if (dLon < -Math.PI) dLon += Math.PI * 2;

    this.latRad += (this.desiredLatRad - this.latRad) * damp;
    this.lonRad = wrapLonDeg((this.lonRad + dLon * damp) * RAD2DEG) * DEG2RAD;
    this.range += (this.desiredRange - this.range) * damp;
    this.tiltRad += (this.desiredTiltRad - this.tiltRad) * damp;
    this.headingRad += (this.desiredHeadingRad - this.headingRad) * damp;

    // Frame surface elevation cleanly when close to high mountains (Everest, Olympus Mons)
    const targetElev =
      this.range < body.radius * 0.4
        ? Math.max(0, this.hooks.sampleTerrainElevation(this.latRad, this.lonRad))
        : 0;

    const pose = computeOrbitPose(
      body,
      this.latRad,
      this.lonRad,
      this.range,
      this.tiltRad,
      this.headingRad,
      targetElev
    );

    // Surface / corona collision floor so cameras never clip inside terrain or photosphere
    const camGeo = cartesianToGeodetic(pose.localPos);
    const camGroundElev = Math.max(
      0,
      this.hooks.sampleTerrainElevation(camGeo.latRad, camGeo.lonRad)
    );
    const minClearance = body.type === 'star' ? this._getMinAltitude(body) * 0.85 : 1600;
    const minRadius = body.radius + camGroundElev + minClearance;
    if (camGeo.radius < minRadius) {
      const lifted = scale64(normalize64(pose.localPos), minRadius);
      pose.worldPos64 = add64(body.position64, lifted);
    }

    this.cameraWorldPos64 = pose.worldPos64;
    this.cameraQuat.copy(pose.quaternion);
  }

  /** Return current sub-camera geodetic readout relative to active body. */
  getTelemetrySnapshot() {
    const body = this.hooks.getActiveBody();
    const localPos = sub64(this.cameraWorldPos64, body.position64);
    const geo = cartesianToGeodetic(localPos);
    return {
      latDeg: geo.latRad * RAD2DEG,
      lonDeg: wrapLonDeg(geo.lonRad * RAD2DEG),
      altitudeMeters: Math.max(0, geo.radius - body.radius),
      isFlying: this.mode === 'flight',
    };
  }
}
