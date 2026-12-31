/**
 * Float64 vector & spherical coordinate math for floating-origin solar system positioning.
 *
 * Canonical planet-fixed frame (Y-up, right-handed):
 *  - +Y = North Pole (lat = +90°)
 *  - +Z = Prime Meridian at Equator (lat = 0°, lon = 0°)
 *  - +X = 90° East at Equator (lat = 0°, lon = +90°)
 */

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;
export const MAX_MERCATOR_LAT_RAD = Math.atan(Math.sinh(Math.PI)); // ~85.05112878°

/**
 * @typedef {{ x: number, y: number, z: number }} Vec3d
 */

/** @returns {Vec3d} */
export function vec3d(x = 0, y = 0, z = 0) {
  return { x, y, z };
}

/** @param {Vec3d} a @param {Vec3d} b @returns {Vec3d} */
export function add64(a, b) {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

/** @param {Vec3d} a @param {Vec3d} b @returns {Vec3d} */
export function sub64(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

/** @param {Vec3d} a @param {number} s @returns {Vec3d} */
export function scale64(a, s) {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

/** @param {Vec3d} a @returns {number} */
export function len64(a) {
  return Math.hypot(a.x, a.y, a.z);
}

/** @param {Vec3d} a @param {Vec3d} b @returns {number} */
export function dist64(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** @param {Vec3d} a @returns {Vec3d} */
export function normalize64(a) {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

/** @param {Vec3d} a @param {Vec3d} b @returns {number} */
export function dot64(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** @param {Vec3d} a @param {Vec3d} b @returns {Vec3d} */
export function cross64(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** @param {Vec3d} a @param {Vec3d} b @param {number} t @returns {Vec3d} */
export function lerp64(a, b, t) {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

/**
 * Unit surface normal for geodetic (latRad, lonRad).
 * @param {number} latRad
 * @param {number} lonRad
 * @returns {Vec3d}
 */
export function geodeticToUnit(latRad, lonRad) {
  const cosLat = Math.cos(latRad);
  return {
    x: cosLat * Math.sin(lonRad),
    y: Math.sin(latRad),
    z: cosLat * Math.cos(lonRad),
  };
}

/**
 * Planet-local Cartesian point at given radius (in meters).
 * @param {number} latRad
 * @param {number} lonRad
 * @param {number} radius
 * @returns {Vec3d}
 */
export function geodeticToCartesian(latRad, lonRad, radius) {
  const cosLat = Math.cos(latRad);
  return {
    x: radius * cosLat * Math.sin(lonRad),
    y: radius * Math.sin(latRad),
    z: radius * cosLat * Math.cos(lonRad),
  };
}

/**
 * Convert planet-local Cartesian vector to { latRad, lonRad, radius }.
 * @param {Vec3d} p
 */
export function cartesianToGeodetic(p) {
  const r = Math.hypot(p.x, p.y, p.z) || 1;
  const latRad = Math.asin(Math.max(-1, Math.min(1, p.y / r)));
  const lonRad = Math.atan2(p.x, p.z);
  return { latRad, lonRad, radius: r };
}

/**
 * Local East-North-Up orthonormal tangent basis at (latRad, lonRad).
 * @param {number} latRad
 * @param {number} lonRad
 */
export function geodeticENU(latRad, lonRad) {
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const sinLon = Math.sin(lonRad);
  const cosLon = Math.cos(lonRad);

  const up = { x: cosLat * sinLon, y: sinLat, z: cosLat * cosLon };
  const east = { x: cosLon, y: 0, z: -sinLon };
  const north = { x: -sinLat * sinLon, y: cosLat, z: -sinLat * cosLon };

  return { east, north, up };
}

/**
 * Normalized Web Mercator Y in [0, 1] (0 = +85.0511°N, 1 = -85.0511°S) -> latitude in radians.
 * @param {number} ty
 */
export function mercatorYToLat(ty) {
  const mercY = Math.PI * (1 - 2 * ty);
  return Math.atan(Math.sinh(mercY));
}

/**
 * Latitude in radians -> normalized Web Mercator Y in [0, 1].
 * @param {number} latRad
 */
export function latToMercatorY(latRad) {
  const clamped = Math.max(-MAX_MERCATOR_LAT_RAD, Math.min(MAX_MERCATOR_LAT_RAD, latRad));
  const sinLat = Math.sin(clamped);
  return 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
}

/** @param {number} lonDeg */
export function wrapLonDeg(lonDeg) {
  let l = ((lonDeg + 180) % 360 + 360) % 360 - 180;
  if (l === -180 && lonDeg > 0) l = 180;
  return l;
}

/** @param {number} v @param {number} lo @param {number} hi */
export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** Smooth C2 quintic step (zero velocity and acceleration at endpoints). */
export function smootherstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}
