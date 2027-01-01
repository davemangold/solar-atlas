/**
 * Keplerian orbital mechanics and axial rotation physics in Float64 meters
 * for the Solar Atlas heliocentric system.
 *
 * Reference Frame (J2000 Ecliptic, right-handed Y-up):
 *  - Origin (0, 0, 0) = Heliocentric center (the Sun)
 *  - XZ plane (y = 0) = Ecliptic plane (Earth's orbital plane, inclination = 0°)
 *  - +Y               = Ecliptic North (prograde orbits & spins run counter-clockwise from +Y)
 *  - +X               = Reference ecliptic longitude 0° (Vernal Equinox direction)
 *  - -Z               = Ecliptic longitude +90°
 *
 * Accelerated baseline timing at 1x speed:
 *  - 1 full Earth axial rotation = 10 seconds
 *  - 1 full Earth heliocentric orbit = 3600 seconds (1 hour)
 *  - All other bodies move and rotate at realistic relative rates derived from
 *    their true sidereal orbital and rotational periods (with Moon tidally locked to Earth).
 */

import * as THREE from 'three';
import { add64, DEG2RAD, normalize64, sub64 } from './float64.js';

export const EARTH_ORBIT_PERIOD_DAYS = 365.256;
export const BASE_EARTH_ROTATION_SECONDS = 10;
export const BASE_EARTH_ORBIT_SECONDS = 3600;

/** Simulation days advanced per real second at 1x speed for orbital motion (Earth = 3600s/orbit). */
export const BASE_ORBIT_DAYS_PER_SEC = EARTH_ORBIT_PERIOD_DAYS / BASE_EARTH_ORBIT_SECONDS;

/** Simulation days advanced per real second at 1x speed for axial spin (Earth = 10s/rotation). */
export const BASE_SPIN_DAYS_PER_SEC = 1 / BASE_EARTH_ROTATION_SECONDS;

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const _tmpSpinQuat = new THREE.Quaternion();
const _tmpInvTilt = new THREE.Quaternion();
const _tmpVec = new THREE.Vector3();

/**
 * @typedef {Object} OrbitElements
 * @property {string} parentId                // 'sun' for planets, parent planet id for moons
 * @property {number} semiMajorAxis           // compressed semi-major axis in Float64 meters
 * @property {number} eccentricity            // real orbital eccentricity (0 <= e < 1)
 * @property {number} inclinationDeg          // real inclination to the ecliptic plane (degrees)
 * @property {number} ascendingNodeDeg        // longitude of ascending node Ω (degrees)
 * @property {number} argPeriapsisDeg         // argument of periapsis ω (degrees)
 * @property {number} meanAnomalyDeg          // mean anomaly M0 at epoch t = 0 (degrees)
 * @property {number} orbitalPeriodDays       // real sidereal orbital period (Earth days)
 * @property {number} [realSemiMajorAxisAU]   // real semi-major axis in AU (heliocentric reference)
 * @property {number} [realSemiMajorAxisKm]   // real semi-major axis in km (satellite reference)
 */

/**
 * @typedef {Object} RotationElements
 * @property {number} axialTiltDeg            // obliquity to ecliptic normal (degrees)
 * @property {number} [tiltAzimuthDeg]        // orientation of tilt plane around ecliptic north (degrees)
 * @property {number} rotationPeriodDays      // sidereal rotation period in Earth sidereal days
 * @property {boolean} [retrograde]           // true for clockwise-from-north rotators (e.g. Venus)
 * @property {boolean} [tidallyLocked]        // true when near side (+Z, lon 0°) stays locked to parent
 * @property {number} [initialSpinDeg]        // initial spin phase at epoch t = 0 (degrees)
 */

/**
 * Solve Kepler's Equation M = E - e * sin(E) for eccentric anomaly E (radians).
 * Uses Newton-Raphson iteration, converging to Float64 machine precision for all
 * planetary and lunar eccentricities.
 *
 * @param {number} meanAnomalyRad
 * @param {number} eccentricity
 * @returns {number}
 */
export function solveKepler(meanAnomalyRad, eccentricity) {
  let M = ((meanAnomalyRad + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  let E = eccentricity < 0.8 ? M + eccentricity * Math.sin(M) : Math.PI;

  for (let i = 0; i < 7; i++) {
    const f = E - eccentricity * Math.sin(E) - M;
    const fp = 1 - eccentricity * Math.cos(E);
    const dE = f / fp;
    E -= dE;
    if (Math.abs(dE) < 1e-13) break;
  }
  return E;
}

/**
 * Precompute the 3D ecliptic basis vectors (P, Q) for an orbital plane given (Ω, i, ω)
 * in our right-handed Y-up ecliptic frame (+X = 0° lon, -Z = +90° lon, +Y = ecliptic north).
 *
 * @param {OrbitElements} orbit
 */
export function computeOrbitBasis(orbit) {
  const O = orbit.ascendingNodeDeg * DEG2RAD;
  const inc = orbit.inclinationDeg * DEG2RAD;
  const w = orbit.argPeriapsisDeg * DEG2RAD;

  const cosO = Math.cos(O);
  const sinO = Math.sin(O);
  const cosI = Math.cos(inc);
  const sinI = Math.sin(inc);
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);

  const pX = cosO * cosW - sinO * sinW * cosI;
  const pY_ecl = sinO * cosW + cosO * sinW * cosI;
  const pZ_ecl = sinW * sinI;

  const qX = -cosO * sinW - sinO * cosW * cosI;
  const qY_ecl = -sinO * sinW + cosO * cosW * cosI;
  const qZ_ecl = cosW * sinI;

  const nX = sinO * sinI;
  const nY_ecl = -cosO * sinI;
  const nZ_ecl = cosI;

  return {
    P: { x: pX, y: pZ_ecl, z: -pY_ecl },
    Q: { x: qX, y: qZ_ecl, z: -qY_ecl },
    normal: { x: nX, y: nZ_ecl, z: -nY_ecl },
  };
}

/**
 * Compute a body's 3D position offset (Float64 meters) relative to its parent at `simOrbitDays`.
 *
 * @param {OrbitElements} orbit
 * @param {number} [simOrbitDays=0]
 * @returns {{ x: number, y: number, z: number }}
 */
export function computeOrbitalOffset64(orbit, simOrbitDays = 0) {
  const meanMotion = (Math.PI * 2) / orbit.orbitalPeriodDays;
  const M = orbit.meanAnomalyDeg * DEG2RAD + meanMotion * simOrbitDays;
  const E = solveKepler(M, orbit.eccentricity);

  const a = orbit.semiMajorAxis;
  const b = a * Math.sqrt(1 - orbit.eccentricity * orbit.eccentricity);
  const xOrb = a * (Math.cos(E) - orbit.eccentricity);
  const yOrb = b * Math.sin(E);

  const { P, Q } = computeOrbitBasis(orbit);
  return {
    x: P.x * xOrb + Q.x * yOrb,
    y: P.y * xOrb + Q.y * yOrb,
    z: P.z * xOrb + Q.z * yOrb,
  };
}

/**
 * Compute a body's unit orbital velocity direction vector at `simOrbitDays`
 * (tangent to the Keplerian ellipse in prograde/retrograde direction).
 *
 * @param {OrbitElements} orbit
 * @param {number} [simOrbitDays=0]
 * @returns {{ x: number, y: number, z: number }}
 */
export function computeOrbitalVelocityDir64(orbit, simOrbitDays = 0) {
  const meanMotion = (Math.PI * 2) / orbit.orbitalPeriodDays;
  const M = orbit.meanAnomalyDeg * DEG2RAD + meanMotion * simOrbitDays;
  const E = solveKepler(M, orbit.eccentricity);

  const a = orbit.semiMajorAxis;
  const b = a * Math.sqrt(1 - orbit.eccentricity * orbit.eccentricity);
  const vxOrb = -a * Math.sin(E);
  const vyOrb = b * Math.cos(E);

  const { P, Q } = computeOrbitBasis(orbit);
  return normalize64({
    x: P.x * vxOrb + Q.x * vyOrb,
    y: P.y * vxOrb + Q.y * vyOrb,
    z: P.z * vxOrb + Q.z * vyOrb,
  });
}

/**
 * Return the body's current eccentric anomaly E (radians) at `simOrbitDays`.
 *
 * @param {OrbitElements} orbit
 * @param {number} [simOrbitDays=0]
 * @returns {number}
 */
export function computeEccentricAnomaly(orbit, simOrbitDays = 0) {
  const meanMotion = (Math.PI * 2) / orbit.orbitalPeriodDays;
  const M = orbit.meanAnomalyDeg * DEG2RAD + meanMotion * simOrbitDays;
  return solveKepler(M, orbit.eccentricity);
}

/**
 * Sample a full closed Keplerian orbital ellipse in parent-relative Float64 meters.
 * Points are ordered uniformly in eccentric anomaly E in [0, 2*pi).
 *
 * @param {OrbitElements} orbit
 * @param {number} [segments=360]
 * @returns {Array<{ x: number, y: number, z: number, eccentricAnomaly: number }>}
 */
export function sampleOrbitPath64(orbit, segments = 360) {
  const a = orbit.semiMajorAxis;
  const b = a * Math.sqrt(1 - orbit.eccentricity * orbit.eccentricity);
  const { P, Q } = computeOrbitBasis(orbit);

  const points = new Array(segments);
  for (let i = 0; i < segments; i++) {
    const E = (i / segments) * Math.PI * 2;
    const xOrb = a * (Math.cos(E) - orbit.eccentricity);
    const yOrb = b * Math.sin(E);
    points[i] = {
      x: P.x * xOrb + Q.x * yOrb,
      y: P.y * xOrb + Q.y * yOrb,
      z: P.z * xOrb + Q.z * yOrb,
      eccentricAnomaly: E,
    };
  }
  return points;
}

/**
 * Build the inertial axial-tilt (obliquity) quaternion for a body.
 * Tilts the body's North Pole (+Y) away from Ecliptic North by `axialTiltDeg`
 * in an inertial direction set by `tiltAzimuthDeg` (stays fixed in inertial space
 * across the orbit so seasons occur naturally).
 *
 * @param {RotationElements | null | undefined} rotation
 * @returns {THREE.Quaternion}
 */
export function buildAxialTiltQuaternion(rotation) {
  const q = new THREE.Quaternion();
  if (!rotation || !rotation.axialTiltDeg) return q;

  const az = (rotation.tiltAzimuthDeg || 0) * DEG2RAD;
  const tilt = rotation.axialTiltDeg * DEG2RAD;

  // Tilt around an axis lying in the ecliptic XZ plane so North Pole leans along a fixed inertial heading
  const qAz = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, az);
  const qTilt = new THREE.Quaternion().setFromAxisAngle(Z_AXIS, tilt);
  const qAzInv = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, -az);
  return q.copy(qAz).multiply(qTilt).multiply(qAzInv);
}

/**
 * Resolve heliocentric Float64 positions for all bodies in topological parent order
 * at simulation epoch `simOrbitDays` (default 0). Mutates `body.position64` in place.
 *
 * @param {Array<any>} bodies
 * @param {number} [simOrbitDays=0]
 */
export function updateSystemPositions64(bodies, simOrbitDays = 0) {
  /** @type {Map<string, any>} */
  const byId = new Map(bodies.map((b) => [b.id, b]));
  /** @type {Set<string>} */
  const resolved = new Set();

  const resolve = (body) => {
    if (resolved.has(body.id)) return;
    if (!body.orbit) {
      body.position64.x = 0;
      body.position64.y = 0;
      body.position64.z = 0;
      resolved.add(body.id);
      return;
    }

    const parent = byId.get(body.orbit.parentId);
    if (parent && !resolved.has(parent.id)) {
      resolve(parent);
    }

    const offset = computeOrbitalOffset64(body.orbit, simOrbitDays);
    const pos = parent ? add64(parent.position64, offset) : offset;
    body.position64.x = pos.x;
    body.position64.y = pos.y;
    body.position64.z = pos.z;
    resolved.add(body.id);
  };

  for (const body of bodies) {
    resolve(body);
  }
}

/**
 * Update both orbital positions (`simOrbitDays`) and axial spin / obliquity orientations
 * (`simSpinDays`) for every body in the Solar System.
 *
 * @param {Array<any>} bodies
 * @param {number} [simOrbitDays=0]
 * @param {number} [simSpinDays=0]
 */
export function updateSystemState(bodies, simOrbitDays = 0, simSpinDays = 0) {
  updateSystemPositions64(bodies, simOrbitDays);

  /** @type {Map<string, any>} */
  const byId = new Map(bodies.map((b) => [b.id, b]));
  const twoPi = Math.PI * 2;

  for (const body of bodies) {
    if (!body.tiltQuat) {
      body.tiltQuat = buildAxialTiltQuaternion(body.rotation);
    }
    if (!body.orientationQuat) {
      body.orientationQuat = new THREE.Quaternion();
    }

    const rot = body.rotation;
    let spinRad = 0;

    if (rot?.tidallyLocked && body.orbit) {
      const parent = byId.get(body.orbit.parentId);
      if (parent) {
        const toParent = sub64(parent.position64, body.position64);
        _tmpInvTilt.copy(body.tiltQuat).invert();
        _tmpVec.set(toParent.x, toParent.y, toParent.z).applyQuaternion(_tmpInvTilt);
        // Point +Z (near side, lon = 0°) continuously toward parent body
        spinRad = Math.atan2(_tmpVec.x, _tmpVec.z);
      }
    } else if (rot && rot.rotationPeriodDays) {
      const sign = rot.retrograde ? -1 : 1;
      const baseRad = (rot.initialSpinDeg || 0) * DEG2RAD;
      spinRad = (baseRad + sign * (simSpinDays / rot.rotationPeriodDays) * twoPi) % twoPi;
    } else if (rot && rot.initialSpinDeg) {
      spinRad = rot.initialSpinDeg * DEG2RAD;
    }

    body.spinAngleRad = spinRad;
    _tmpSpinQuat.setFromAxisAngle(Y_AXIS, spinRad);
    body.orientationQuat.copy(body.tiltQuat).multiply(_tmpSpinQuat);

    if (body.orbit) {
      body.velocityDir64 = computeOrbitalVelocityDir64(body.orbit, simOrbitDays);
    } else {
      body.velocityDir64 = { x: 0, y: 0, z: 0 };
    }
  }
}
