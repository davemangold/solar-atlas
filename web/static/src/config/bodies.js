/**
 * Solar System body catalog, compressed heliocentric scale model, and preset views.
 *
 * Design philosophy ("Outer Wilds with real geo data & physics"):
 *  - Planetary and lunar radii are true-to-life in Float64 METERS so real-world DEMs,
 *    altitudes, and terrain relief remain 100% physically faithful.
 *  - The Sun uses a compressed monumental radius (82,000 km — larger than Jupiter's
 *    69,911 km and ~12.9x Earth) so it feels radiant and commanding across the sky
 *    while leaving comfortable orbital corridors for all 8 planets and major moons.
 *  - Orbital planes and axial rotations use real J2000 inclinations, eccentricities,
 *    obliquities, and relative sidereal periods; only semi-major axes are compressed
 *    so interplanetary flight takes seconds and neighboring worlds stay visible.
 */

import { updateSystemState } from '../math/orbits.js';

export const SPACE_SCALE = 1e-6; // 1 SpaceScene unit = 1,000 km

/**
 * Reserved compressed semi-major axes (meters) for the full Solar System.
 * Guarantees non-overlapping orbital corridors (including eccentricity and moon Hill
 * spheres) as Mercury, Venus, gas/ice giants, rings, and major moons are added.
 */
export const SOLAR_SYSTEM_SLOTS = {
  sun: { radius: 82_000_000, semiMajorAxis: 0 },
  mercury: { radius: 2_439_700, semiMajorAxis: 280_000_000, inclinationDeg: 7.005, periodDays: 87.969 },
  venus: { radius: 6_051_800, semiMajorAxis: 470_000_000, inclinationDeg: 3.395, periodDays: 224.701 },
  earth: { radius: 6_371_000, semiMajorAxis: 680_000_000, inclinationDeg: 0.0, periodDays: 365.256 },
  moon: { parentId: 'earth', radius: 1_737_400, semiMajorAxis: 42_000_000, inclinationDeg: 5.145, periodDays: 27.3217 },
  mars: { radius: 3_389_500, semiMajorAxis: 960_000_000, inclinationDeg: 1.85, periodDays: 686.98 },
  asteroidBelt: { innerRadius: 1_150_000_000, outerRadius: 1_380_000_000 },
  jupiter: { radius: 69_911_000, semiMajorAxis: 1_850_000_000, inclinationDeg: 1.303, periodDays: 4332.59 },
  saturn: { radius: 58_232_000, semiMajorAxis: 2_850_000_000, inclinationDeg: 2.489, periodDays: 10759.22 },
  uranus: { radius: 25_362_000, semiMajorAxis: 3_850_000_000, inclinationDeg: 0.773, periodDays: 30688.5 },
  neptune: { radius: 24_622_000, semiMajorAxis: 4_850_000_000, inclinationDeg: 1.77, periodDays: 60182.0 },
};

/**
 * Preset heliocentric God's Eye overview configuration and quick-jump vantage angles.
 */
export const GODS_EYE_VIEW = {
  id: 'gods-eye',
  name: "God's Eye",
  swatch: '#8be0ff',
  minAltitude: 320_000_000,
  maxAltitude: 12_000_000_000,
  defaultView: {
    lat: 44,
    lon: -18,
    altitude: 2_450_000_000,
    tiltDeg: 0,
    headingDeg: 0,
  },
  vantages: [
    { name: 'Oblique Ecliptic', lat: 44, lon: -18, altitude: 2_450_000_000, tiltDeg: 0, headingDeg: 0 },
    { name: 'Top-Down North', lat: 85, lon: -45, altitude: 2_650_000_000, tiltDeg: 0, headingDeg: 0 },
    { name: 'Edge-On Planes', lat: 5, lon: -32, altitude: 2_150_000_000, tiltDeg: 0, headingDeg: 0 },
    { name: 'Inner System', lat: 32, lon: 12, altitude: 1_550_000_000, tiltDeg: 0, headingDeg: 0 },
  ],
};

/**
 * @typedef {Object} ImageryLayerConfig
 * @property {string} id
 * @property {string} label
 * @property {(z: number, x: number, y: number) => string} [url]
 * @property {number} [maxZoom]
 * @property {number} [solarMode]  // procedural spectral view index for star bodies
 */

/**
 * @typedef {Object} DemConfig
 * @property {'tiled-terrarium' | 'global-terrarium'} mode
 * @property {boolean} clampSeaLevel
 * @property {(z: number, x: number, y: number) => string} url
 * @property {number} maxZoom
 * @property {number} minElevation
 * @property {number} maxElevation
 */

/**
 * @typedef {Object} LandmarkConfig
 * @property {string} name
 * @property {number} lat
 * @property {number} lon
 * @property {number} altitude  // meters above mean surface
 * @property {number} tiltDeg   // 0 = straight down, 70 = looking toward horizon
 * @property {number} headingDeg
 */

/**
 * @typedef {Object} BodyConfig
 * @property {string} id
 * @property {'star' | 'planet' | 'moon'} type
 * @property {string} name
 * @property {string} swatch
 * @property {number} radius          // visual/geodetic radius in Float64 meters
 * @property {number} [realRadiusMeters] // true physical radius when visually compressed (e.g. Sun)
 * @property {number} [minAltitude]   // minimum safe camera altitude above surface (meters)
 * @property {number} [localPassRadiusFactor] // Pass 2 activation threshold in multiples of radius
 * @property {{ x: number, y: number, z: number }} position64
 * @property {import('../math/orbits.js').OrbitElements | null} orbit
 * @property {import('../math/orbits.js').RotationElements} rotation
 * @property {import('three').Quaternion} [tiltQuat]
 * @property {import('three').Quaternion} [orientationQuat]
 * @property {number} [spinAngleRad]
 * @property {{ color: string, opacity?: number } | null} orbitVisual
 * @property {'mercator' | 'equirectangular' | 'procedural-star'} projection
 * @property {number} rootZoom
 * @property {number} maxZoom
 * @property {number} proxyZoom
 * @property {string} fallbackColor
 * @property {{ color: string, intensity: number, power: number, scale: number } | null} atmosphere
 * @property {{ northColor: string, southColor: string } | null} polarCaps
 * @property {{ lat: number, lon: number, altitude: number, tiltDeg: number, headingDeg: number }} defaultView
 * @property {ImageryLayerConfig[]} imageryLayers
 * @property {DemConfig | null} dem
 * @property {LandmarkConfig[]} landmarks
 */

/** @type {BodyConfig[]} */
export const BODIES = [
  {
    id: 'sun',
    type: 'star',
    name: 'Sun',
    swatch: '#ffbe3d',
    radius: SOLAR_SYSTEM_SLOTS.sun.radius,
    realRadiusMeters: 695_700_000,
    minAltitude: 14_000_000,
    localPassRadiusFactor: 3.4,
    position64: { x: 0, y: 0, z: 0 },
    orbit: null,
    // Real 7.25° solar obliquity to the ecliptic; 25.05-day equatorial sidereal rotation
    rotation: {
      axialTiltDeg: 7.25,
      tiltAzimuthDeg: 15,
      rotationPeriodDays: 25.05,
      initialSpinDeg: 0,
    },
    orbitVisual: null,
    projection: 'procedural-star',
    rootZoom: 0,
    maxZoom: 0,
    proxyZoom: 0,
    fallbackColor: '#ffaa28',
    atmosphere: null,
    polarCaps: null,
    defaultView: {
      lat: 16,
      lon: -38,
      altitude: 170_000_000,
      tiltDeg: 14,
      headingDeg: 0,
    },
    imageryLayers: [
      {
        id: 'solar-photosphere',
        label: 'Photosphere (Visible)',
        solarMode: 0,
      },
      {
        id: 'solar-halpha',
        label: 'Chromosphere (H-Alpha)',
        solarMode: 1,
      },
      {
        id: 'solar-euv',
        label: 'Extreme UV (SDO 171 Å)',
        solarMode: 2,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Active Sunspots', lat: 14, lon: 38, altitude: 32_000_000, tiltDeg: 54, headingDeg: 30 },
      { name: 'Solar Prominence', lat: 16, lon: -24, altitude: 44_000_000, tiltDeg: 68, headingDeg: 78 },
      { name: 'Equatorial Flare', lat: -8, lon: 118, altitude: 36_000_000, tiltDeg: 58, headingDeg: 320 },
      { name: 'North Polar Corona', lat: 76, lon: 15, altitude: 82_000_000, tiltDeg: 52, headingDeg: 0 },
    ],
  },
  {
    id: 'earth',
    type: 'planet',
    name: 'Earth',
    swatch: '#4da6ff',
    radius: SOLAR_SYSTEM_SLOTS.earth.radius,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    // Reference ecliptic plane (i = 0°); epoch anomaly places Earth at ~45° ecliptic lon
    // so sunlight from the Sun at (0,0,0) strikes Earth along lon ≈ -45° (Americas/Europe/Africa).
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.earth.semiMajorAxis,
      realSemiMajorAxisAU: 1.0,
      eccentricity: 0.0167,
      inclinationDeg: 0.0,
      ascendingNodeDeg: 0.0,
      argPeriapsisDeg: 102.937,
      meanAnomalyDeg: 303.7,
      orbitalPeriodDays: 365.256,
    },
    // Real 23.439° axial obliquity (causes realistic seasons along orbit); 1.000 Earth rotation baseline
    rotation: {
      axialTiltDeg: 23.439,
      tiltAzimuthDeg: 0,
      rotationPeriodDays: 1.0,
      initialSpinDeg: 0,
    },
    orbitVisual: {
      color: '#4da6ff',
      opacity: 0.42,
    },
    projection: 'mercator',
    rootZoom: 1,
    maxZoom: 14,
    proxyZoom: 1,
    fallbackColor: '#163d61',
    atmosphere: {
      color: '#5ab6ff',
      intensity: 1.05,
      power: 2.1,
      scale: 1.052,
    },
    polarCaps: {
      northColor: '#d9e5f0',
      southColor: '#e8eff7',
    },
    defaultView: {
      lat: 24,
      lon: -28,
      altitude: 14_500_000,
      tiltDeg: 14,
      headingDeg: 0,
    },
    imageryLayers: [
      {
        id: 'esri-imagery',
        label: 'World Imagery (ESRI)',
        url: (z, x, y) =>
          `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
        maxZoom: 14,
      },
      {
        id: 'eox-s2',
        label: 'Sentinel-2 Cloudless (EOX)',
        url: (z, x, y) =>
          `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/${z}/${y}/${x}.jpg`,
        maxZoom: 13,
      },
    ],
    dem: {
      mode: 'tiled-terrarium',
      clampSeaLevel: true,
      url: (z, x, y) =>
        `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
      maxZoom: 11,
      minElevation: 0,
      maxElevation: 8850,
    },
    landmarks: [
      { name: 'Grand Canyon', lat: 36.107, lon: -112.113, altitude: 42_000, tiltDeg: 60, headingDeg: 45 },
      { name: 'Swiss Alps', lat: 45.976, lon: 7.658, altitude: 52_000, tiltDeg: 62, headingDeg: 20 },
      { name: 'Himalayas', lat: 27.988, lon: 86.925, altitude: 72_000, tiltDeg: 62, headingDeg: 28 },
      { name: 'Andes', lat: -32.653, lon: -70.011, altitude: 65_000, tiltDeg: 60, headingDeg: 110 },
    ],
  },
  {
    id: 'moon',
    type: 'moon',
    name: 'Moon',
    swatch: '#c8cfd8',
    radius: SOLAR_SYSTEM_SLOTS.moon.radius,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    // True 5.145° inclination to the ecliptic orbiting Earth
    orbit: {
      parentId: 'earth',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.moon.semiMajorAxis,
      realSemiMajorAxisKm: 384_400,
      eccentricity: 0.0549,
      inclinationDeg: 5.145,
      ascendingNodeDeg: 125.08,
      argPeriapsisDeg: 318.15,
      meanAnomalyDeg: 306.0,
      orbitalPeriodDays: 27.3217,
    },
    // Real 1.542° obliquity to ecliptic; tidally locked so the lunar Near Side (+Z, lon 0°) always faces Earth
    rotation: {
      axialTiltDeg: 1.542,
      tiltAzimuthDeg: 35,
      rotationPeriodDays: 27.3217,
      tidallyLocked: true,
    },
    orbitVisual: {
      color: '#c8cfd8',
      opacity: 0.45,
    },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 7,
    proxyZoom: 1,
    fallbackColor: '#757980',
    atmosphere: {
      color: '#a8bdd8',
      intensity: 0.22,
      power: 3.2,
      scale: 1.022,
    },
    polarCaps: null,
    defaultView: {
      lat: 8,
      lon: -10,
      altitude: 4_600_000,
      tiltDeg: 12,
      headingDeg: 0,
    },
    imageryLayers: [
      {
        id: 'lro-wac',
        label: 'LRO WAC Mosaic (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Moon/EQ/LRO_WAC_Mosaic_Global_303ppd_v02/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 7,
      },
      {
        id: 'lola-clrshade',
        label: 'LOLA Elevation Relief (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Moon/EQ/LRO_LOLA_ClrShade_Global_128ppd_v04/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 5,
      },
    ],
    dem: {
      mode: 'global-terrarium',
      clampSeaLevel: false,
      url: () => './assets/moon_lola_dem.png',
      maxZoom: 0,
      minElevation: -8880,
      maxElevation: 10510,
    },
    landmarks: [
      { name: 'Tycho Crater', lat: -43.31, lon: -11.36, altitude: 95_000, tiltDeg: 58, headingDeg: 25 },
      { name: 'Copernicus', lat: 9.62, lon: -20.08, altitude: 115_000, tiltDeg: 58, headingDeg: 35 },
      { name: 'Mare Orientale', lat: -19.4, lon: -92.8, altitude: 480_000, tiltDeg: 48, headingDeg: 15 },
      { name: 'Apennines', lat: 18.9, lon: -3.7, altitude: 135_000, tiltDeg: 60, headingDeg: 315 },
    ],
  },
  {
    id: 'mars',
    type: 'planet',
    name: 'Mars',
    swatch: '#e88254',
    radius: SOLAR_SYSTEM_SLOTS.mars.radius,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    // True 1.85° inclination to the ecliptic with real 0.0934 eccentricity
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.mars.semiMajorAxis,
      realSemiMajorAxisAU: 1.524,
      eccentricity: 0.0934,
      inclinationDeg: 1.85,
      ascendingNodeDeg: 49.558,
      argPeriapsisDeg: 286.502,
      meanAnomalyDeg: 88.0,
      orbitalPeriodDays: 686.98,
    },
    // Real 25.19° axial obliquity; sidereal rotation ratio 24.6229h / 23.9345h = 1.02876 Earth sidereal days
    rotation: {
      axialTiltDeg: 25.19,
      tiltAzimuthDeg: 28,
      rotationPeriodDays: 1.02876,
      initialSpinDeg: 0,
    },
    orbitVisual: {
      color: '#e88254',
      opacity: 0.42,
    },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 7,
    proxyZoom: 1,
    fallbackColor: '#9c4e32',
    atmosphere: {
      color: '#f09b68',
      intensity: 0.72,
      power: 2.4,
      scale: 1.044,
    },
    polarCaps: null,
    defaultView: {
      lat: 8,
      lon: -42,
      altitude: 8_800_000,
      tiltDeg: 14,
      headingDeg: 0,
    },
    imageryLayers: [
      {
        id: 'viking-color',
        label: 'Viking Color Mosaic (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Mars/EQ/Mars_Viking_MDIM21_ClrMosaic_global_232m/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 7,
      },
      {
        id: 'mola-clrshade',
        label: 'MOLA Elevation Relief (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Mars/EQ/Mars_MGS_MOLA_ClrShade_merge_global_463m/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 6,
      },
    ],
    dem: {
      mode: 'global-terrarium',
      clampSeaLevel: false,
      url: () => './assets/mars_mola_dem.png',
      maxZoom: 0,
      minElevation: -8070,
      maxElevation: 21140,
    },
    landmarks: [
      { name: 'Olympus Mons', lat: 18.65, lon: -133.8, altitude: 360_000, tiltDeg: 56, headingDeg: 45 },
      { name: 'Valles Marineris', lat: -13.9, lon: -59.2, altitude: 240_000, tiltDeg: 60, headingDeg: 285 },
      { name: 'Tharsis Montes', lat: 1.5, lon: -112.6, altitude: 520_000, tiltDeg: 54, headingDeg: 35 },
      { name: 'Hellas Basin', lat: -42.4, lon: 70.5, altitude: 720_000, tiltDeg: 50, headingDeg: 10 },
    ],
  },
];

// Initialize all heliocentric Float64 positions and axial orientations at epoch t = 0
updateSystemState(BODIES, 0, 0);

/** @type {Record<string, BodyConfig>} */
export const BODY_MAP = Object.fromEntries(BODIES.map((b) => [b.id, b]));
