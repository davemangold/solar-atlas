/**
 * Keplerian orbital mechanics in Float64 meters for the Solar Atlas heliocentric system.
 *
 * Reference Frame (J2000 Ecliptic, right-handed Y-up):
 *  - Origin (0, 0, 0) = Heliocentric center (the Sun)
 *  - XZ plane (y = 0) = Ecliptic plane (Earth's orbital plane, inclination = 0°)
 *  - +Y               = Ecliptic North (prograde orbits run counter-clockwise from +Y)
 *  - +X               = Reference ecliptic longitude 0° (Vernal Equinox direction)
 *  - -Z               = Ecliptic longitude +90°
 *
 * Every orbiting body stores true J2000 orbital orientation (inclination, ascending node,
 * argument of periapsis, eccentricity) and true sidereal period alongside a compressed
 * semi-major axis so interplanetary flights feel snappy while preserving realistic orbital
 * planes and future relative orbital rates.
 */

import { add64, DEG2RAD } from './float64.js';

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
 * Solve Kepler's Equation M = E - e * sin(E) for eccentric anomaly E (radians).
 * Uses Newton-Raphson iteration, converging to Float64 machine precision for all
 * planetary and lunar eccentricities.
 *
 * @param {number} meanAnomalyRad
 * @param {number} eccentricity
 * @returns {number}
 */
export function solveKepler(meanAnomalyRad, eccentricity) {
  // Normalize M to [-pi, pi] for fastest convergence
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
 * @returns {{
 *   P: { x: number, y: number, z: number },
 *   Q: { x: number, y: number, z: number },
 *   normal: { x: number, y: number, z: number }
 * }}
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

  // Perifocal +X (periapsis direction) in ecliptic (X_ecl, Y_ecl, Z_ecl) -> Y-up (X, Z, -Y)
  const pX = cosO * cosW - sinO * sinW * cosI;
  const pY_ecl = sinO * cosW + cosO * sinW * cosI;
  const pZ_ecl = sinW * sinI;

  // Perifocal +Y (90° ahead in orbit) in ecliptic -> Y-up (X, Z, -Y)
  const qX = -cosO * sinW - sinO * cosW * cosI;
  const qY_ecl = -sinO * sinW + cosO * cosW * cosI;
  const qZ_ecl = cosW * sinI;

  // Orbital plane unit normal (+Z_orb = P x Q) in Y-up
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
 * Compute a body's 3D position offset (Float64 meters) relative to its parent at `simDays`.
 *
 * @param {OrbitElements} orbit
 * @param {number} [simDays=0]
 * @returns {{ x: number, y: number, z: number }}
 */
export function computeOrbitalOffset64(orbit, simDays = 0) {
  const meanMotion = (Math.PI * 2) / orbit.orbitalPeriodDays;
  const M = orbit.meanAnomalyDeg * DEG2RAD + meanMotion * simDays;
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
 * Return the body's current eccentric anomaly E (radians) at `simDays`.
 * Useful for shading orbital trail intensity around the body's live orbital position.
 *
 * @param {OrbitElements} orbit
 * @param {number} [simDays=0]
 * @returns {number}
 */
export function computeEccentricAnomaly(orbit, simDays = 0) {
  const meanMotion = (Math.PI * 2) / orbit.orbitalPeriodDays;
  const M = orbit.meanAnomalyDeg * DEG2RAD + meanMotion * simDays;
  return solveKepler(M, orbit.eccentricity);
}

/**
 * Sample a full closed Keplerian orbital ellipse in parent-relative Float64 meters.
 * Points are ordered uniformly in eccentric anomaly E in [0, 2*pi).
 *
 * @param {OrbitElements} orbit
 * @param {number} [segments=256]
 * @returns {Array<{ x: number, y: number, z: number, eccentricAnomaly: number }>}
 */
export function sampleOrbitPath64(orbit, segments = 256) {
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
 * Resolve heliocentric Float64 positions for all bodies in topological parent order
 * at simulation epoch `simDays` (default 0). Mutates `body.position64` in place so
 * future live orbital simulation requires zero object reallocation.
 *
 * @param {Array<{ id: string, orbit: OrbitElements | null, position64: { x: number, y: number, z: number } }>} bodies
 * @param {number} [simDays=0]
 */
export function updateSystemPositions64(bodies, simDays = 0) {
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

    const offset = computeOrbitalOffset64(body.orbit, simDays);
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
