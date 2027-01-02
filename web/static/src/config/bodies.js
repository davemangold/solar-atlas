/**
 * Full Solar System body catalog, compressed heliocentric scale model, and System View presets.
 *
 * Design philosophy ("Outer Wilds with real geo data & physics"):
 *  - Planetary, lunar, and comet radii are true-to-life in Float64 METERS so real NASA/USGS/ESA
 *    DEMs, altitudes, and surface topography remain 100% physically faithful.
 *  - The Sun uses a compressed monumental radius (82,000 km — larger than Jupiter's 69,911 km)
 *    while interplanetary semi-major axes are scaled down into non-overlapping corridors so
 *    flights take seconds and the full Solar System reads cleanly in System View.
 *  - Orbital planes, eccentricities, obliquities, and relative sidereal periods use real J2000
 *    values (with regular moons aligned to their parent planet's tilted equatorial / ring plane).
 */

import { updateSystemState } from '../math/orbits.js';

export const SPACE_SCALE = 1e-6; // 1 SpaceScene unit = 1,000 km

/**
 * Compressed heliocentric orbital corridors (Float64 meters) covering the entire Solar System
 * from the Sun out past Neptune, Pluto, and long-period comets without orbital overlap.
 */
export const SOLAR_SYSTEM_SLOTS = {
  sun: { radius: 82_000_000, semiMajorAxis: 0 },
  mercury: { radius: 2_439_700, semiMajorAxis: 280_000_000, inclinationDeg: 7.005, periodDays: 87.969 },
  venus: { radius: 6_051_800, semiMajorAxis: 470_000_000, inclinationDeg: 3.395, periodDays: 224.701 },
  earth: { radius: 6_371_000, semiMajorAxis: 680_000_000, inclinationDeg: 0.0, periodDays: 365.256 },
  moon: { parentId: 'earth', radius: 1_737_400, semiMajorAxis: 42_000_000, inclinationDeg: 5.145, periodDays: 27.3217 },
  mars: { radius: 3_389_500, semiMajorAxis: 960_000_000, inclinationDeg: 1.85, periodDays: 686.98 },
  phobos: { parentId: 'mars', radius: 11_267, semiMajorAxis: 14_500_000, inclinationDeg: 25.19, periodDays: 0.3189 },
  ceres: { radius: 469_730, semiMajorAxis: 1_260_000_000, inclinationDeg: 10.593, periodDays: 1681.63 },
  jupiter: { radius: 69_911_000, semiMajorAxis: 1_850_000_000, inclinationDeg: 1.303, periodDays: 4332.59 },
  saturn: { radius: 58_232_000, semiMajorAxis: 2_850_000_000, inclinationDeg: 2.489, periodDays: 10759.22 },
  uranus: { radius: 25_362_000, semiMajorAxis: 3_850_000_000, inclinationDeg: 0.773, periodDays: 30688.5 },
  neptune: { radius: 24_622_000, semiMajorAxis: 4_850_000_000, inclinationDeg: 1.77, periodDays: 60182.0 },
  pluto: { radius: 1_188_300, semiMajorAxis: 5_750_000_000, inclinationDeg: 17.16, periodDays: 90560.0 },
};

/**
 * Preset heliocentric System overview configuration and quick-jump vantage angles.
 */
export const SYSTEM_VIEW = {
  id: 'system',
  name: 'System',
  swatch: '#8be0ff',
  minAltitude: 320_000_000,
  maxAltitude: 28_000_000_000,
  defaultView: {
    lat: 42,
    lon: -24,
    altitude: 12_800_000_000,
    tiltDeg: 0,
    headingDeg: 0,
  },
  vantages: [
    { name: 'Full System', lat: 42, lon: -24, altitude: 12_800_000_000, tiltDeg: 0, headingDeg: 0 },
    { name: 'Inner Planets', lat: 44, lon: -18, altitude: 2_450_000_000, tiltDeg: 0, headingDeg: 0 },
    { name: 'Outer Giants', lat: 36, lon: 22, altitude: 11_400_000_000, tiltDeg: 0, headingDeg: 0 },
    { name: 'Top-Down North', lat: 85, lon: -45, altitude: 13_800_000_000, tiltDeg: 0, headingDeg: 0 },
    { name: 'Edge-On Planes', lat: 4, lon: -32, altitude: 11_200_000_000, tiltDeg: 0, headingDeg: 0 },
  ],
};

/**
 * @typedef {Object} ImageryLayerConfig
 * @property {string} id
 * @property {string} label
 * @property {(z: number, x: number, y: number) => string} [url]
 * @property {string} [singleMap]   // local 2:1 equirectangular asset sliced seamlessly by QuadtreeGlobe
 * @property {number} [maxZoom]
 * @property {number} [solarMode]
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
 * @typedef {Object} RingConfig
 * @property {number} innerScale
 * @property {number} outerScale
 * @property {string} [texture]
 * @property {string} [color]
 * @property {number} [opacity]
 */

/**
 * @typedef {Object} LandmarkConfig
 * @property {string} name
 * @property {number} lat
 * @property {number} lon
 * @property {number} altitude
 * @property {number} tiltDeg
 * @property {number} headingDeg
 */

/**
 * @typedef {Object} BodyConfig
 * @property {string} id
 * @property {'star' | 'planet' | 'dwarf' | 'moon' | 'comet'} type
 * @property {string} name
 * @property {string} swatch
 * @property {number} radius
 * @property {number} [realRadiusMeters]
 * @property {number} [minAltitude]
 * @property {number} [localPassRadiusFactor]
 * @property {{ x: number, y: number, z: number }} position64
 * @property {{ x: number, y: number, z: number }} [velocityDir64]
 * @property {import('../math/orbits.js').OrbitElements | null} orbit
 * @property {import('../math/orbits.js').RotationElements} rotation
 * @property {import('three').Quaternion} [tiltQuat]
 * @property {import('three').Quaternion} [orientationQuat]
 * @property {number} [spinAngleRad]
 * @property {{ color: string, opacity?: number } | null} orbitVisual
 * @property {'mercator' | 'equirectangular' | 'procedural-star' | 'procedural-comet'} projection
 * @property {number} rootZoom
 * @property {number} maxZoom
 * @property {number} proxyZoom
 * @property {string} fallbackColor
 * @property {{ color: string, intensity: number, power: number, scale: number } | null} atmosphere
 * @property {RingConfig | null} [rings]
 * @property {any} [cometVisual]
 * @property {{ northColor: string, southColor: string } | null} polarCaps
 * @property {{ lat: number, lon: number, altitude: number, tiltDeg: number, headingDeg: number }} defaultView
 * @property {ImageryLayerConfig[]} imageryLayers
 * @property {DemConfig | null} dem
 * @property {LandmarkConfig[]} landmarks
 */

/** @type {BodyConfig[]} */
export const BODIES = [
  // =========================================================================
  // STAR
  // =========================================================================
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
    rotation: {
      axialTiltDeg: 7.25,
      tiltAzimuthDeg: 15,
      rotationPeriodDays: 0,
      initialSpinDeg: 0,
    },
    orbitVisual: null,
    projection: 'procedural-star',
    rootZoom: 0,
    maxZoom: 0,
    proxyZoom: 0,
    fallbackColor: '#ffaa28',
    atmosphere: null,
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -38, altitude: 170_000_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      { id: 'solar-photosphere', label: 'Photosphere (Visible)', solarMode: 0 },
      { id: 'solar-halpha', label: 'Chromosphere (H-Alpha)', solarMode: 1 },
      { id: 'solar-euv', label: 'Extreme UV (SDO 171 Å)', solarMode: 2 },
    ],
    dem: null,
    landmarks: [
      { name: 'Active Sunspots', lat: 14, lon: 38, altitude: 32_000_000, tiltDeg: 54, headingDeg: 30 },
      { name: 'Solar Prominence', lat: 16, lon: -24, altitude: 44_000_000, tiltDeg: 68, headingDeg: 78 },
      { name: 'Equatorial Flare', lat: -8, lon: 118, altitude: 36_000_000, tiltDeg: 58, headingDeg: 320 },
      { name: 'North Polar Corona', lat: 76, lon: 15, altitude: 82_000_000, tiltDeg: 52, headingDeg: 0 },
    ],
  },

  // =========================================================================
  // MERCURY (Live NASA Trek MESSENGER + USGS 665m Global DEM)
  // =========================================================================
  {
    id: 'mercury',
    type: 'planet',
    name: 'Mercury',
    swatch: '#a89f96',
    radius: SOLAR_SYSTEM_SLOTS.mercury.radius,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.mercury.semiMajorAxis,
      realSemiMajorAxisAU: 0.387,
      eccentricity: 0.2056,
      inclinationDeg: 7.005,
      ascendingNodeDeg: 48.331,
      argPeriapsisDeg: 29.124,
      meanAnomalyDeg: 118.0,
      orbitalPeriodDays: 87.969,
    },
    rotation: {
      axialTiltDeg: 0.034,
      tiltAzimuthDeg: 0,
      rotationPeriodDays: 58.646,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#a89f96', opacity: 0.38 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 7,
    proxyZoom: 1,
    fallbackColor: '#7a746e',
    atmosphere: null,
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: 25, altitude: 6_200_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'msgr-enhanced',
        label: 'MESSENGER Enhanced Color (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Mercury/EQ/Mercury_MESSENGER_MDIS_Basemap_EnhancedColor_Mosaic_Global_665m/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 7,
      },
      {
        id: 'msgr-bdr',
        label: 'MESSENGER 166m Basemap (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Mercury/EQ/Mercury_MESSENGER_MDIS_Basemap_BDR_Mosaic_Global_166m/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 7,
      },
      {
        id: 'msgr-dem-clr',
        label: 'MESSENGER Elevation Relief (USGS)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Mercury/EQ/Mercury_Messenger_USGS_DEM_665m_v2_HillshadeColor/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 5,
      },
    ],
    dem: {
      mode: 'global-terrarium',
      clampSeaLevel: false,
      url: () => './assets/mercury_messenger_dem.png',
      maxZoom: 0,
      minElevation: -5380,
      maxElevation: 4480,
    },
    landmarks: [
      { name: 'Caloris Basin', lat: 30.5, lon: -170.2, altitude: 520_000, tiltDeg: 52, headingDeg: 30 },
      { name: 'Rembrandt Basin', lat: -32.9, lon: 87.9, altitude: 360_000, tiltDeg: 56, headingDeg: 15 },
      { name: 'Kuiper Crater', lat: -11.3, lon: -31.1, altitude: 110_000, tiltDeg: 58, headingDeg: 45 },
      { name: 'Discovery Rupes', lat: -56.3, lon: -38.3, altitude: 220_000, tiltDeg: 60, headingDeg: 310 },
    ],
  },

  // =========================================================================
  // VENUS (Live NASA Trek Magellan SAR + Cloud Deck + USGS Magellan Global DEM)
  // =========================================================================
  {
    id: 'venus',
    type: 'planet',
    name: 'Venus',
    swatch: '#e8c47a',
    radius: SOLAR_SYSTEM_SLOTS.venus.radius,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.venus.semiMajorAxis,
      realSemiMajorAxisAU: 0.723,
      eccentricity: 0.0068,
      inclinationDeg: 3.395,
      ascendingNodeDeg: 76.68,
      argPeriapsisDeg: 54.884,
      meanAnomalyDeg: 186.0,
      orbitalPeriodDays: 224.701,
    },
    // Venus rotates slowly RETROGRADE (243.025 Earth days, 177.36° obliquity -> 2.64° axial lean + retrograde)
    rotation: {
      axialTiltDeg: 2.64,
      tiltAzimuthDeg: 110,
      rotationPeriodDays: 243.025,
      retrograde: true,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#e8c47a', opacity: 0.38 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 8,
    proxyZoom: 1,
    fallbackColor: '#b58a4a',
    atmosphere: {
      color: '#f2ce7e',
      intensity: 1.08,
      power: 2.0,
      scale: 1.055,
    },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: 10, altitude: 14_000_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'venus-magellan-color',
        label: 'Magellan Radar Surface (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Venus/EQ/Venus_Magellan_C3-MDIR_Colorized_Global_Mosaic_4641m/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 4,
      },
      {
        id: 'venus-clouds',
        label: 'Sulfuric Cloud Deck (Visible/UV)',
        singleMap: './assets/maps/venus_clouds.jpg',
        maxZoom: 3,
      },
      {
        id: 'venus-magellan-75m',
        label: 'Magellan SAR 75m High-Res (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Venus/EQ/Venus_Magellan_LeftLook_mosaic_global_75m/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 8,
      },
      {
        id: 'venus-magellan-relief',
        label: 'Magellan Elevation Relief (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Venus/EQ/Venus_Magellan_ClrHillshade_Global_4641m_gapfilled_v02/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 4,
      },
    ],
    dem: {
      mode: 'global-terrarium',
      clampSeaLevel: false,
      url: () => './assets/venus_magellan_dem.png',
      maxZoom: 0,
      minElevation: -2900,
      maxElevation: 11000,
    },
    landmarks: [
      { name: 'Maxwell Montes', lat: 65.2, lon: 3.3, altitude: 320_000, tiltDeg: 60, headingDeg: 25 },
      { name: 'Ishtar Terra', lat: 68.0, lon: 15.0, altitude: 1_250_000, tiltDeg: 48, headingDeg: 10 },
      { name: 'Aphrodite Terra', lat: -5.8, lon: 104.8, altitude: 1_450_000, tiltDeg: 50, headingDeg: 320 },
      { name: 'Maat Mons', lat: 0.5, lon: -165.4, altitude: 280_000, tiltDeg: 60, headingDeg: 40 },
    ],
  },

  // =========================================================================
  // EARTH + MOON
  // =========================================================================
  {
    id: 'earth',
    type: 'planet',
    name: 'Earth',
    swatch: '#4da6ff',
    radius: SOLAR_SYSTEM_SLOTS.earth.radius,
    minAltitude: 250,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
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
    rotation: {
      axialTiltDeg: 23.439,
      tiltAzimuthDeg: 0,
      rotationPeriodDays: 1.0,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#4da6ff', opacity: 0.42 },
    projection: 'mercator',
    rootZoom: 1,
    maxZoom: 17,
    proxyZoom: 1,
    fallbackColor: '#163d61',
    atmosphere: { color: '#5ab6ff', intensity: 1.05, power: 2.1, scale: 1.052 },
    rings: null,
    polarCaps: { northColor: '#d9e5f0', southColor: '#e8eff7' },
    defaultView: { lat: 8, lon: -27, altitude: 14_500_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'esri-imagery',
        label: 'World Imagery (ESRI)',
        url: (z, x, y) =>
          `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
        maxZoom: 17,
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
      { name: 'Tokyo (Shinjuku)', lat: 35.6896, lon: 139.6917, altitude: 1_100, tiltDeg: 58, headingDeg: 55 },
      { name: 'Tokyo (Shibuya)', lat: 35.6595, lon: 139.7004, altitude: 900, tiltDeg: 58, headingDeg: 25 },
      { name: 'Tokyo Tower', lat: 35.6586, lon: 139.7454, altitude: 950, tiltDeg: 60, headingDeg: 35 },
      { name: 'Tokyo Skytree', lat: 35.7101, lon: 139.8107, altitude: 1_200, tiltDeg: 58, headingDeg: 235 },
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
    rotation: {
      axialTiltDeg: 1.542,
      tiltAzimuthDeg: 35,
      rotationPeriodDays: 27.3217,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#c8cfd8', opacity: 0.45 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 7,
    proxyZoom: 1,
    fallbackColor: '#757980',
    atmosphere: { color: '#a8bdd8', intensity: 0.22, power: 3.2, scale: 1.022 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -10, altitude: 4_600_000, tiltDeg: 0, headingDeg: 0 },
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

  // =========================================================================
  // MARS + PHOBOS
  // =========================================================================
  {
    id: 'mars',
    type: 'planet',
    name: 'Mars',
    swatch: '#e88254',
    radius: SOLAR_SYSTEM_SLOTS.mars.radius,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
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
    rotation: {
      axialTiltDeg: 25.19,
      tiltAzimuthDeg: 28,
      rotationPeriodDays: 1.02876,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#e88254', opacity: 0.42 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 7,
    proxyZoom: 1,
    fallbackColor: '#9c4e32',
    atmosphere: { color: '#f09b68', intensity: 0.72, power: 2.4, scale: 1.044 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -42, altitude: 8_800_000, tiltDeg: 0, headingDeg: 0 },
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
  {
    id: 'phobos',
    type: 'moon',
    name: 'Phobos',
    swatch: '#9c8f86',
    radius: SOLAR_SYSTEM_SLOTS.phobos.radius,
    minAltitude: 1_800,
    localPassRadiusFactor: 14.0,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'mars',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.phobos.semiMajorAxis,
      realSemiMajorAxisKm: 9_376,
      eccentricity: 0.0151,
      inclinationDeg: 25.19,
      ascendingNodeDeg: 298.0,
      argPeriapsisDeg: 150.0,
      meanAnomalyDeg: 42.0,
      orbitalPeriodDays: 0.3189,
    },
    rotation: {
      axialTiltDeg: 25.19,
      tiltAzimuthDeg: 28,
      rotationPeriodDays: 0.3189,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#9c8f86', opacity: 0.40 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 5,
    proxyZoom: 1,
    fallbackColor: '#6d625a',
    atmosphere: null,
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -30, altitude: 28_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'phobos-mex',
        label: 'Mars Express 4m Ortho (ESA/NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Phobos/EQ/Base_Orthomosaik_MExLab/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 5,
      },
      {
        id: 'phobos-viking',
        label: 'Viking Global Mosaic (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Phobos/EQ/Phobos_Viking_Mosaic_40ppd_DLRcontrol/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 5,
      },
    ],
    dem: {
      mode: 'global-terrarium',
      clampSeaLevel: false,
      url: () => './assets/phobos_hrsc_dem.png',
      maxZoom: 0,
      minElevation: -2400,
      maxElevation: 2600,
    },
    landmarks: [
      { name: 'Stickney Crater', lat: 1.0, lon: -49.0, altitude: 9_500, tiltDeg: 52, headingDeg: 20 },
      { name: 'Hall Crater', lat: -80.0, lon: 150.0, altitude: 12_000, tiltDeg: 48, headingDeg: 0 },
      { name: 'Kepler Dorsum', lat: -45.0, lon: 4.0, altitude: 11_000, tiltDeg: 56, headingDeg: 35 },
    ],
  },

  // =========================================================================
  // CERES (Asteroid Belt Dwarf Planet — NASA Dawn Map + Dawn HAMO DEM)
  // =========================================================================
  {
    id: 'ceres',
    type: 'dwarf',
    name: 'Ceres',
    swatch: '#9aa0a8',
    radius: SOLAR_SYSTEM_SLOTS.ceres.radius,
    localPassRadiusFactor: 6.5,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.ceres.semiMajorAxis,
      realSemiMajorAxisAU: 2.769,
      eccentricity: 0.0758,
      inclinationDeg: 10.593,
      ascendingNodeDeg: 80.305,
      argPeriapsisDeg: 73.597,
      meanAnomalyDeg: 210.0,
      orbitalPeriodDays: 1681.63,
    },
    rotation: {
      axialTiltDeg: 4.0,
      tiltAzimuthDeg: 10,
      rotationPeriodDays: 0.3781,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#8f98a6', opacity: 0.34 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 5,
    proxyZoom: 1,
    fallbackColor: '#6b6f75',
    atmosphere: null,
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -120, altitude: 1_250_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'ceres-dawn-map',
        label: 'Dawn FC Global Mosaic (NASA)',
        singleMap: './assets/maps/ceres_dawn.jpg',
        maxZoom: 3,
      },
      {
        id: 'ceres-dawn-relief',
        label: 'Dawn HAMO Elevation Relief (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Ceres/EQ/Ceres_Dawn_FC_HAMO_ClrShade_DLR_Global_60ppd_Oct2016/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 5,
      },
    ],
    dem: {
      mode: 'global-terrarium',
      clampSeaLevel: false,
      url: () => './assets/ceres_dawn_dem.png',
      maxZoom: 0,
      minElevation: -7300,
      maxElevation: 9200,
    },
    landmarks: [
      { name: 'Occator Crater', lat: 19.8, lon: -120.7, altitude: 110_000, tiltDeg: 56, headingDeg: 25 },
      { name: 'Ahuna Mons', lat: -10.5, lon: -43.8, altitude: 68_000, tiltDeg: 62, headingDeg: 40 },
      { name: 'Kerwan Basin', lat: -10.8, lon: 123.9, altitude: 320_000, tiltDeg: 48, headingDeg: 10 },
      { name: 'Yalode Crater', lat: -42.6, lon: -67.5, altitude: 280_000, tiltDeg: 50, headingDeg: 340 },
    ],
  },

  // =========================================================================
  // JUPITER + GALILEAN MOONS (Io, Europa, Ganymede, Callisto)
  // =========================================================================
  {
    id: 'jupiter',
    type: 'planet',
    name: 'Jupiter',
    swatch: '#d8a679',
    radius: SOLAR_SYSTEM_SLOTS.jupiter.radius,
    minAltitude: 18_000_000,
    localPassRadiusFactor: 4.5,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.jupiter.semiMajorAxis,
      realSemiMajorAxisAU: 5.204,
      eccentricity: 0.0489,
      inclinationDeg: 1.303,
      ascendingNodeDeg: 100.464,
      argPeriapsisDeg: 273.867,
      meanAnomalyDeg: 195.0,
      orbitalPeriodDays: 4332.59,
    },
    rotation: {
      axialTiltDeg: 3.13,
      tiltAzimuthDeg: 40,
      rotationPeriodDays: 0.41354,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#d8a679', opacity: 0.42 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#b98b63',
    atmosphere: { color: '#e8c496', intensity: 0.62, power: 2.5, scale: 1.036 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -20, altitude: 165_000_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'jupiter-cassini',
        label: 'Cassini Global Mosaic (NASA)',
        singleMap: './assets/maps/jupiter_cassini.jpg',
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Great Red Spot', lat: -22.0, lon: -48.0, altitude: 45_000_000, tiltDeg: 46, headingDeg: 15 },
      { name: 'Equatorial Belts', lat: 8.0, lon: 35.0, altitude: 68_000_000, tiltDeg: 52, headingDeg: 0 },
      { name: 'North Polar Cyclones', lat: 78.0, lon: 0.0, altitude: 85_000_000, tiltDeg: 42, headingDeg: 0 },
    ],
  },
  {
    id: 'io',
    type: 'moon',
    name: 'Io',
    swatch: '#f0cf5b',
    radius: 1_821_600,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'jupiter',
      semiMajorAxis: 135_000_000,
      realSemiMajorAxisKm: 421_700,
      eccentricity: 0.0041,
      inclinationDeg: 3.13,
      ascendingNodeDeg: 310.0,
      argPeriapsisDeg: 84.0,
      meanAnomalyDeg: 40.0,
      orbitalPeriodDays: 1.7691,
    },
    rotation: {
      axialTiltDeg: 3.13,
      tiltAzimuthDeg: 40,
      rotationPeriodDays: 1.7691,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#f0cf5b', opacity: 0.42 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 4,
    proxyZoom: 1,
    fallbackColor: '#c9aa48',
    atmosphere: { color: '#ffe078', intensity: 0.25, power: 3.0, scale: 1.024 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -45, altitude: 4_800_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'io-galileo-voyager',
        label: 'Voyager & Galileo Color (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Io/EQ/Io_GalileoSSI_Voyager_Global_Mosaic_ClrMerge_1km/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 4,
      },
      {
        id: 'io-dem-relief',
        label: 'Io Global Elevation Relief (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Io/EQ/IoDEM_ClrHillshade/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 4,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Loki Patera', lat: 13.0, lon: 51.0, altitude: 280_000, tiltDeg: 52, headingDeg: 20 },
      { name: 'Pele Volcano', lat: -18.7, lon: 104.7, altitude: 420_000, tiltDeg: 48, headingDeg: 330 },
      { name: 'Prometheus', lat: -1.5, lon: -153.9, altitude: 240_000, tiltDeg: 54, headingDeg: 15 },
    ],
  },
  {
    id: 'europa',
    type: 'moon',
    name: 'Europa',
    swatch: '#d6cbb8',
    radius: 1_560_800,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'jupiter',
      semiMajorAxis: 195_000_000,
      realSemiMajorAxisKm: 671_034,
      eccentricity: 0.009,
      inclinationDeg: 3.13,
      ascendingNodeDeg: 310.0,
      argPeriapsisDeg: 120.0,
      meanAnomalyDeg: 155.0,
      orbitalPeriodDays: 3.5512,
    },
    rotation: {
      axialTiltDeg: 3.13,
      tiltAzimuthDeg: 40,
      rotationPeriodDays: 3.5512,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#d6cbb8', opacity: 0.42 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 5,
    proxyZoom: 1,
    fallbackColor: '#a89f90',
    atmosphere: { color: '#b8d8f5', intensity: 0.28, power: 3.0, scale: 1.025 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -85, altitude: 4_200_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'europa-color-blend',
        label: 'Voyager & Galileo 270m Color (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Europa/EQ/20150218_europa_global_map_20000x10000/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 5,
      },
      {
        id: 'europa-500m',
        label: 'Voyager & Galileo 500m (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Europa/EQ/Europa_Voyager_GalileoSSI_global_mosaic_500m/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 5,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Conamara Chaos', lat: 9.7, lon: 87.3, altitude: 180_000, tiltDeg: 54, headingDeg: 20 },
      { name: 'Pwyll Crater', lat: -25.2, lon: 88.6, altitude: 220_000, tiltDeg: 50, headingDeg: 35 },
      { name: 'Tyre Basin', lat: 33.6, lon: -146.6, altitude: 260_000, tiltDeg: 52, headingDeg: 315 },
    ],
  },
  {
    id: 'ganymede',
    type: 'moon',
    name: 'Ganymede',
    swatch: '#a99e91',
    radius: 2_634_100,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'jupiter',
      semiMajorAxis: 270_000_000,
      realSemiMajorAxisKm: 1_070_412,
      eccentricity: 0.0013,
      inclinationDeg: 3.13,
      ascendingNodeDeg: 310.0,
      argPeriapsisDeg: 192.0,
      meanAnomalyDeg: 260.0,
      orbitalPeriodDays: 7.1546,
    },
    rotation: {
      axialTiltDeg: 3.13,
      tiltAzimuthDeg: 40,
      rotationPeriodDays: 7.1546,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#a99e91', opacity: 0.40 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 6,
    proxyZoom: 1,
    fallbackColor: '#7f776e',
    atmosphere: { color: '#b4c6dc', intensity: 0.2, power: 3.1, scale: 1.022 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -120, altitude: 6_800_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'ganymede-color',
        label: 'Voyager & Galileo Color (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Ganymede/EQ/Ganymede_Voyager_GalileoSSI_Global_ClrMosaic_1435m/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 4,
      },
      {
        id: 'ganymede-juno',
        label: 'Voyager, Galileo & Juno 359m (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Ganymede/EQ/Ganymede_global_equi_000_359m_Juno/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 6,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Galileo Regio', lat: 47.0, lon: -129.6, altitude: 650_000, tiltDeg: 48, headingDeg: 20 },
      { name: 'Uruk Sulcus', lat: 0.8, lon: -160.3, altitude: 420_000, tiltDeg: 54, headingDeg: 35 },
      { name: 'Osiris Crater', lat: -38.1, lon: -166.3, altitude: 310_000, tiltDeg: 52, headingDeg: 310 },
    ],
  },
  {
    id: 'callisto',
    type: 'moon',
    name: 'Callisto',
    swatch: '#7b746c',
    radius: 2_410_300,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'jupiter',
      semiMajorAxis: 355_000_000,
      realSemiMajorAxisKm: 1_882_709,
      eccentricity: 0.0074,
      inclinationDeg: 3.13,
      ascendingNodeDeg: 310.0,
      argPeriapsisDeg: 52.0,
      meanAnomalyDeg: 335.0,
      orbitalPeriodDays: 16.689,
    },
    rotation: {
      axialTiltDeg: 3.13,
      tiltAzimuthDeg: 40,
      rotationPeriodDays: 16.689,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#7b746c', opacity: 0.38 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#58524c',
    atmosphere: null,
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -56, altitude: 6_200_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'callisto-voyager',
        label: 'Voyager & Galileo Global (NASA/USGS)',
        singleMap: './assets/maps/callisto_usgs.jpg',
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Valhalla Basin', lat: 14.7, lon: -56.0, altitude: 780_000, tiltDeg: 48, headingDeg: 15 },
      { name: 'Asgard Basin', lat: 32.2, lon: -139.9, altitude: 620_000, tiltDeg: 50, headingDeg: 30 },
      { name: 'Burr Crater', lat: 42.7, lon: -134.5, altitude: 280_000, tiltDeg: 54, headingDeg: 0 },
    ],
  },

  // =========================================================================
  // SATURN + 3D RINGS + PROMINENT MOONS (Enceladus, Titan, Iapetus)
  // =========================================================================
  {
    id: 'saturn',
    type: 'planet',
    name: 'Saturn',
    swatch: '#e5cf99',
    radius: SOLAR_SYSTEM_SLOTS.saturn.radius,
    minAltitude: 16_000_000,
    localPassRadiusFactor: 5.0,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.saturn.semiMajorAxis,
      realSemiMajorAxisAU: 9.582,
      eccentricity: 0.0565,
      inclinationDeg: 2.489,
      ascendingNodeDeg: 113.665,
      argPeriapsisDeg: 339.392,
      meanAnomalyDeg: 318.0,
      orbitalPeriodDays: 10759.22,
    },
    rotation: {
      axialTiltDeg: 26.73,
      tiltAzimuthDeg: 20,
      rotationPeriodDays: 0.44401,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#e5cf99', opacity: 0.42 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#c7b07e',
    atmosphere: { color: '#edd9a8', intensity: 0.64, power: 2.5, scale: 1.04 },
    rings: {
      innerScale: 1.24,
      outerScale: 2.38,
      texture: './assets/maps/saturn_ring_alpha.png',
      opacity: 0.96,
    },
    polarCaps: null,
    defaultView: { lat: 8, lon: -32, altitude: 175_000_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'saturn-cassini',
        label: 'Cassini Global Map (SSS / NASA)',
        singleMap: './assets/maps/saturn_cassini.jpg',
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Ring Plane Grazing', lat: 4, lon: -28, altitude: 145_000_000, tiltDeg: 42, headingDeg: 20 },
      { name: 'North Polar Hexagon', lat: 82, lon: 0, altitude: 95_000_000, tiltDeg: 24, headingDeg: 0 },
      { name: 'Cassini Division', lat: 34, lon: 25, altitude: 165_000_000, tiltDeg: 28, headingDeg: 335 },
    ],
  },
  {
    id: 'enceladus',
    type: 'moon',
    name: 'Enceladus',
    swatch: '#e8f3ff',
    radius: 252_100,
    minAltitude: 8_000,
    localPassRadiusFactor: 7.5,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'saturn',
      semiMajorAxis: 180_000_000,
      realSemiMajorAxisKm: 238_020,
      eccentricity: 0.0047,
      inclinationDeg: 26.73,
      ascendingNodeDeg: 290.0,
      argPeriapsisDeg: 0.0,
      meanAnomalyDeg: 55.0,
      orbitalPeriodDays: 1.3702,
    },
    rotation: {
      axialTiltDeg: 26.73,
      tiltAzimuthDeg: 20,
      rotationPeriodDays: 1.3702,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#d8ecff', opacity: 0.44 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 5,
    proxyZoom: 1,
    fallbackColor: '#cfdbe6',
    atmosphere: { color: '#c4e6ff', intensity: 0.35, power: 2.8, scale: 1.035 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: 15, altitude: 720_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'enceladus-color',
        label: 'Cassini 100m Color Mosaic (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Enceladus/EQ/Enceladus_cyl_KH/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 5,
      },
      {
        id: 'enceladus-hpf',
        label: 'Cassini 100m High-Pass (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Enceladus/EQ/Enceladus_Cassini_ISS_Global_Mosaic_100m_HPF/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 5,
      },
      {
        id: 'enceladus-relief',
        label: 'Cassini 375m Elevation Relief (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Enceladus/EQ/Cassini_ISS_ClrHillshade_375m_Global/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Tiger Stripes (South Pole)', lat: -80.0, lon: 25.0, altitude: 160_000, tiltDeg: 52, headingDeg: 0 },
      { name: 'Damascus Sulcus', lat: -81.0, lon: 75.0, altitude: 120_000, tiltDeg: 56, headingDeg: 40 },
      { name: 'Samarkand Sulci', lat: 30.5, lon: 33.2, altitude: 150_000, tiltDeg: 50, headingDeg: 320 },
    ],
  },
  {
    id: 'titan',
    type: 'moon',
    name: 'Titan',
    swatch: '#e09f48',
    radius: 2_574_730,
    localPassRadiusFactor: 5.2,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'saturn',
      semiMajorAxis: 275_000_000,
      realSemiMajorAxisKm: 1_221_870,
      eccentricity: 0.0288,
      inclinationDeg: 26.73,
      ascendingNodeDeg: 290.0,
      argPeriapsisDeg: 180.0,
      meanAnomalyDeg: 215.0,
      orbitalPeriodDays: 15.945,
    },
    rotation: {
      axialTiltDeg: 26.73,
      tiltAzimuthDeg: 20,
      rotationPeriodDays: 15.945,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#e09f48', opacity: 0.44 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 4,
    proxyZoom: 1,
    fallbackColor: '#b57e36',
    atmosphere: { color: '#f2a944', intensity: 1.22, power: 1.85, scale: 1.072 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -65, altitude: 6_800_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'titan-vims',
        label: 'Cassini VIMS Color Surface (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Titan/EQ/Titan_global_32ppd_ColorRatio_v2/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 4,
      },
      {
        id: 'titan-iss',
        label: 'Cassini ISS Global Mosaic (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Titan/EQ/Titan_ISS_P19658_Mosaic_Global_4km/1.0.0/default/default028mm/${z}/${y}/${x}.png`,
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Kraken Mare', lat: 68.0, lon: 50.0, altitude: 950_000, tiltDeg: 48, headingDeg: 15 },
      { name: 'Xanadu', lat: -15.0, lon: -100.0, altitude: 1_200_000, tiltDeg: 50, headingDeg: 340 },
      { name: 'Huygens Site', lat: -10.3, lon: 167.7, altitude: 520_000, tiltDeg: 56, headingDeg: 30 },
    ],
  },
  {
    id: 'iapetus',
    type: 'moon',
    name: 'Iapetus',
    swatch: '#b8a898',
    radius: 734_500,
    localPassRadiusFactor: 6.0,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'saturn',
      semiMajorAxis: 365_000_000,
      realSemiMajorAxisKm: 3_560_820,
      eccentricity: 0.0286,
      inclinationDeg: 18.0,
      ascendingNodeDeg: 295.0,
      argPeriapsisDeg: 270.0,
      meanAnomalyDeg: 120.0,
      orbitalPeriodDays: 79.3215,
    },
    rotation: {
      axialTiltDeg: 18.0,
      tiltAzimuthDeg: 25,
      rotationPeriodDays: 79.3215,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#b8a898', opacity: 0.36 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#7a6c60',
    atmosphere: null,
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: -85, altitude: 2_100_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'iapetus-cassini',
        label: 'Cassini & Voyager Global (NASA)',
        url: (z, x, y) =>
          `https://trek.nasa.gov/tiles/Iapetus/EQ/Iapetus_Cassini_Voyager_mosaic_global_783m/1.0.0/default/default028mm/${z}/${y}/${x}.jpg`,
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Cassini Regio', lat: -5.0, lon: -92.0, altitude: 520_000, tiltDeg: 50, headingDeg: 20 },
      { name: 'Equatorial Ridge', lat: 0.0, lon: -110.0, altitude: 310_000, tiltDeg: 60, headingDeg: 45 },
      { name: 'Turgis Crater', lat: 16.9, lon: -28.4, altitude: 420_000, tiltDeg: 52, headingDeg: 330 },
    ],
  },

  // =========================================================================
  // URANUS (97.77° Sideways Obliquity + Vertical Rings) + TITANIA
  // =========================================================================
  {
    id: 'uranus',
    type: 'planet',
    name: 'Uranus',
    swatch: '#8be0ec',
    radius: SOLAR_SYSTEM_SLOTS.uranus.radius,
    minAltitude: 8_000_000,
    localPassRadiusFactor: 5.0,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.uranus.semiMajorAxis,
      realSemiMajorAxisAU: 19.201,
      eccentricity: 0.0472,
      inclinationDeg: 0.773,
      ascendingNodeDeg: 74.006,
      argPeriapsisDeg: 96.999,
      meanAnomalyDeg: 48.0,
      orbitalPeriodDays: 30688.5,
    },
    // Iconic 97.77° sideways axial tilt!
    rotation: {
      axialTiltDeg: 97.77,
      tiltAzimuthDeg: 65,
      rotationPeriodDays: 0.71833,
      retrograde: true,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#8be0ec', opacity: 0.40 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#6ec4d2',
    atmosphere: { color: '#9cf0ff', intensity: 0.85, power: 2.3, scale: 1.046 },
    rings: {
      innerScale: 1.58,
      outerScale: 2.04,
      color: '#a8dce8',
      opacity: 0.44,
    },
    polarCaps: null,
    defaultView: { lat: 8, lon: -35, altitude: 72_000_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'uranus-global',
        label: 'Voyager 2 Atmosphere (SSS / NASA)',
        singleMap: './assets/maps/uranus.jpg',
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Vertical Rings View', lat: 18, lon: 40, altitude: 65_000_000, tiltDeg: 40, headingDeg: 15 },
      { name: 'Polar Methane Hood', lat: 76, lon: 0, altitude: 48_000_000, tiltDeg: 30, headingDeg: 0 },
    ],
  },
  {
    id: 'titania',
    type: 'moon',
    name: 'Titania',
    swatch: '#c4bfb8',
    radius: 788_400,
    localPassRadiusFactor: 6.0,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'uranus',
      semiMajorAxis: 145_000_000,
      realSemiMajorAxisKm: 435_910,
      eccentricity: 0.0011,
      inclinationDeg: 97.77,
      ascendingNodeDeg: 335.0,
      argPeriapsisDeg: 0.0,
      meanAnomalyDeg: 65.0,
      orbitalPeriodDays: 8.7062,
    },
    rotation: {
      axialTiltDeg: 97.77,
      tiltAzimuthDeg: 65,
      rotationPeriodDays: 8.7062,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#c4bfb8', opacity: 0.42 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#8d8780',
    atmosphere: null,
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: 25, altitude: 2_200_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'titania-voyager',
        label: 'Voyager 2 Global Mosaic (NASA/USGS)',
        singleMap: './assets/maps/titania_usgs.jpg',
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Messina Chasma', lat: -33.3, lon: 33.5, altitude: 320_000, tiltDeg: 54, headingDeg: 25 },
      { name: 'Gertrude Crater', lat: -15.8, lon: -72.9, altitude: 360_000, tiltDeg: 50, headingDeg: 15 },
      { name: 'Ursula Crater', lat: -12.4, lon: 45.2, altitude: 280_000, tiltDeg: 52, headingDeg: 330 },
    ],
  },

  // =========================================================================
  // NEPTUNE + FAINT RINGS + TRITON (Retrograde 156.88° Orbit!)
  // =========================================================================
  {
    id: 'neptune',
    type: 'planet',
    name: 'Neptune',
    swatch: '#4b7bff',
    radius: SOLAR_SYSTEM_SLOTS.neptune.radius,
    minAltitude: 8_000_000,
    localPassRadiusFactor: 5.0,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.neptune.semiMajorAxis,
      realSemiMajorAxisAU: 30.047,
      eccentricity: 0.0086,
      inclinationDeg: 1.77,
      ascendingNodeDeg: 131.784,
      argPeriapsisDeg: 276.336,
      meanAnomalyDeg: 142.0,
      orbitalPeriodDays: 60182.0,
    },
    rotation: {
      axialTiltDeg: 28.32,
      tiltAzimuthDeg: 32,
      rotationPeriodDays: 0.67125,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#4b7bff', opacity: 0.40 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#2c54cc',
    atmosphere: { color: '#5894ff', intensity: 0.96, power: 2.2, scale: 1.048 },
    rings: {
      innerScale: 1.65,
      outerScale: 2.52,
      color: '#7aa6e8',
      opacity: 0.24,
    },
    polarCaps: null,
    defaultView: { lat: 8, lon: -20, altitude: 68_000_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'neptune-global',
        label: 'Voyager 2 Atmosphere (SSS / NASA)',
        singleMap: './assets/maps/neptune.jpg',
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Great Dark Spot', lat: -22.0, lon: -32.0, altitude: 28_000_000, tiltDeg: 46, headingDeg: 15 },
      { name: 'South Polar Band', lat: -62.0, lon: 15.0, altitude: 42_000_000, tiltDeg: 40, headingDeg: 0 },
    ],
  },
  {
    id: 'triton',
    type: 'moon',
    name: 'Triton',
    swatch: '#d9c6c0',
    radius: 1_353_400,
    localPassRadiusFactor: 5.5,
    position64: { x: 0, y: 0, z: 0 },
    // Real retrograde 156.88° captured Kuiper-belt moon orbit!
    orbit: {
      parentId: 'neptune',
      semiMajorAxis: 165_000_000,
      realSemiMajorAxisKm: 354_759,
      eccentricity: 0.000016,
      inclinationDeg: 156.885,
      ascendingNodeDeg: 177.6,
      argPeriapsisDeg: 220.0,
      meanAnomalyDeg: 45.0,
      orbitalPeriodDays: 5.8769,
    },
    rotation: {
      axialTiltDeg: 23.0,
      tiltAzimuthDeg: 32,
      rotationPeriodDays: 5.8769,
      tidallyLocked: true,
    },
    orbitVisual: { color: '#d9c6c0', opacity: 0.44 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#a6948e',
    atmosphere: { color: '#b2d4f0', intensity: 0.34, power: 2.8, scale: 1.032 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: 18, altitude: 3_800_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'triton-voyager',
        label: 'Voyager 2 Global Mosaic (NASA/USGS)',
        singleMap: './assets/maps/triton_usgs.jpg',
        maxZoom: 3,
      },
    ],
    dem: null,
    landmarks: [
      { name: 'Cantaloupe Terrain', lat: 15.0, lon: -20.0, altitude: 420_000, tiltDeg: 52, headingDeg: 20 },
      { name: 'South Nitrogen Cap', lat: -55.0, lon: 15.0, altitude: 680_000, tiltDeg: 46, headingDeg: 0 },
      { name: 'Leviathan Patera', lat: 17.0, lon: 28.5, altitude: 360_000, tiltDeg: 54, headingDeg: 340 },
    ],
  },

  // =========================================================================
  // PLUTO (Kuiper Belt Dwarf Planet — NASA New Horizons Color + Global DEM)
  // =========================================================================
  {
    id: 'pluto',
    type: 'dwarf',
    name: 'Pluto',
    swatch: '#d6b99c',
    radius: SOLAR_SYSTEM_SLOTS.pluto.radius,
    localPassRadiusFactor: 5.5,
    position64: { x: 0, y: 0, z: 0 },
    orbit: {
      parentId: 'sun',
      semiMajorAxis: SOLAR_SYSTEM_SLOTS.pluto.semiMajorAxis,
      realSemiMajorAxisAU: 39.482,
      eccentricity: 0.2488,
      inclinationDeg: 17.16,
      ascendingNodeDeg: 110.299,
      argPeriapsisDeg: 113.834,
      meanAnomalyDeg: 22.0,
      orbitalPeriodDays: 90560.0,
    },
    rotation: {
      axialTiltDeg: 57.47,
      tiltAzimuthDeg: 45,
      rotationPeriodDays: 6.3872,
      retrograde: true,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#c8ad94', opacity: 0.36 },
    projection: 'equirectangular',
    rootZoom: 1,
    maxZoom: 3,
    proxyZoom: 1,
    fallbackColor: '#9e846c',
    atmosphere: { color: '#9ac6f0', intensity: 0.42, power: 2.6, scale: 1.04 },
    rings: null,
    polarCaps: null,
    defaultView: { lat: 8, lon: 175, altitude: 3_400_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      {
        id: 'pluto-newhorizons',
        label: 'New Horizons Color Mosaic (NASA)',
        singleMap: './assets/maps/pluto_newhorizons.jpg',
        maxZoom: 3,
      },
    ],
    dem: {
      mode: 'global-terrarium',
      clampSeaLevel: false,
      url: () => './assets/pluto_newhorizons_dem.png',
      maxZoom: 0,
      minElevation: -5200,
      maxElevation: 6200,
    },
    landmarks: [
      { name: 'Sputnik Planitia', lat: 24.0, lon: 175.0, altitude: 520_000, tiltDeg: 50, headingDeg: 15 },
      { name: 'Tenzing Montes', lat: -16.0, lon: 178.0, altitude: 180_000, tiltDeg: 60, headingDeg: 40 },
      { name: 'Cthulhu Macula', lat: -6.0, lon: 95.0, altitude: 680_000, tiltDeg: 48, headingDeg: 320 },
    ],
  },

  // =========================================================================
  // FAMOUS COMETS (1P/Halley, 67P/Churyumov–Gerasimenko, C/1995 O1 Hale–Bopp)
  // =========================================================================
  {
    id: 'halley',
    type: 'comet',
    name: '1P/Halley',
    swatch: '#7ce2ff',
    radius: 5_500,
    minAltitude: 4_500,
    localPassRadiusFactor: 22.0,
    position64: { x: 0, y: 0, z: 0 },
    // Iconic retrograde 162.26° inclined highly eccentric orbit sweeping past Earth & Neptune!
    orbit: {
      parentId: 'sun',
      semiMajorAxis: 2_650_000_000,
      realSemiMajorAxisAU: 17.834,
      eccentricity: 0.875,
      inclinationDeg: 162.26,
      ascendingNodeDeg: 58.42,
      argPeriapsisDeg: 111.33,
      meanAnomalyDeg: 356.2,
      orbitalPeriodDays: 27510.0,
    },
    rotation: {
      axialTiltDeg: 30.0,
      tiltAzimuthDeg: 15,
      rotationPeriodDays: 2.2,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#68d4ff', opacity: 0.42 },
    projection: 'procedural-comet',
    rootZoom: 0,
    maxZoom: 0,
    proxyZoom: 0,
    fallbackColor: '#4c5866',
    atmosphere: null,
    rings: null,
    cometVisual: {
      shape: 'peanut',
      seed: 1986,
      comaRadiusKm: 18000,
      ionTailKm: 340000,
      dustTailKm: 250000,
      comaColor: '#b8f3ff',
      ionColor: '#66dcff',
      dustColor: '#ffe4b5',
    },
    polarCaps: null,
    defaultView: { lat: 8, lon: -42, altitude: 26_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      { id: 'halley-nucleus', label: 'Nucleus & Active Coma (Giotto)' },
      { id: 'halley-enhanced', label: 'Enhanced Outgassing Plume' },
    ],
    dem: null,
    landmarks: [
      { name: 'Sunlit Jets', lat: 10, lon: -35, altitude: 14_000, tiltDeg: 52, headingDeg: 25 },
      { name: 'Coma Overview', lat: 24, lon: 120, altitude: 68_000, tiltDeg: 36, headingDeg: 0 },
    ],
  },
  {
    id: 'comet-67p',
    type: 'comet',
    name: '67P/C–G',
    swatch: '#9ad4ff',
    radius: 2_100,
    minAltitude: 1_800,
    localPassRadiusFactor: 26.0,
    position64: { x: 0, y: 0, z: 0 },
    // ESA Rosetta's Jupiter-family comet (exact e = 0.641, i = 7.04°, period 6.44 yr)
    orbit: {
      parentId: 'sun',
      semiMajorAxis: 1_450_000_000,
      realSemiMajorAxisAU: 3.463,
      eccentricity: 0.641,
      inclinationDeg: 7.04,
      ascendingNodeDeg: 50.147,
      argPeriapsisDeg: 12.78,
      meanAnomalyDeg: 18.0,
      orbitalPeriodDays: 2352.0,
    },
    rotation: {
      axialTiltDeg: 52.0,
      tiltAzimuthDeg: 75,
      rotationPeriodDays: 0.517,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#8ac4f0', opacity: 0.38 },
    projection: 'procedural-comet',
    rootZoom: 0,
    maxZoom: 0,
    proxyZoom: 0,
    fallbackColor: '#484d56',
    atmosphere: null,
    rings: null,
    cometVisual: {
      shape: 'bilobed',
      seed: 2014,
      comaRadiusKm: 12000,
      ionTailKm: 220000,
      dustTailKm: 175000,
      comaColor: '#c2e8ff',
      ionColor: '#76cfff',
      dustColor: '#f5ddb2',
    },
    polarCaps: null,
    defaultView: { lat: 8, lon: -32, altitude: 11_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      { id: '67p-rosetta', label: 'Bilobed Nucleus (Rosetta)' },
      { id: '67p-plume', label: 'Enhanced Dust & Gas Jets' },
    ],
    dem: null,
    landmarks: [
      { name: 'Hapi Neck', lat: 14, lon: 15, altitude: 5_200, tiltDeg: 54, headingDeg: 35 },
      { name: 'Imhotep Plains', lat: -12, lon: -135, altitude: 6_800, tiltDeg: 50, headingDeg: 10 },
    ],
  },
  {
    id: 'hale-bopp',
    type: 'comet',
    name: 'Hale–Bopp',
    swatch: '#a6f0ff',
    radius: 30_000,
    minAltitude: 22_000,
    localPassRadiusFactor: 18.0,
    position64: { x: 0, y: 0, z: 0 },
    // Great Comet of 1997: dramatic nearly-vertical 89.43° inclination!
    orbit: {
      parentId: 'sun',
      semiMajorAxis: 3_300_000_000,
      realSemiMajorAxisAU: 186.0,
      eccentricity: 0.865,
      inclinationDeg: 89.43,
      ascendingNodeDeg: 282.47,
      argPeriapsisDeg: 130.59,
      meanAnomalyDeg: 4.5,
      orbitalPeriodDays: 45000.0,
    },
    rotation: {
      axialTiltDeg: 40.0,
      tiltAzimuthDeg: 200,
      rotationPeriodDays: 0.477,
      initialSpinDeg: 0,
    },
    orbitVisual: { color: '#9eeaff', opacity: 0.40 },
    projection: 'procedural-comet',
    rootZoom: 0,
    maxZoom: 0,
    proxyZoom: 0,
    fallbackColor: '#667a8a',
    atmosphere: null,
    rings: null,
    cometVisual: {
      shape: 'cratered',
      seed: 1997,
      comaRadiusKm: 28000,
      ionTailKm: 480000,
      dustTailKm: 390000,
      comaColor: '#d4faff',
      ionColor: '#68e2ff',
      dustColor: '#ffebc2',
    },
    polarCaps: null,
    defaultView: { lat: 8, lon: -38, altitude: 135_000, tiltDeg: 0, headingDeg: 0 },
    imageryLayers: [
      { id: 'halebopp-nucleus', label: 'Active Nucleus & Great Coma' },
      { id: 'halebopp-enhanced', label: 'Enhanced Twin Tails' },
    ],
    dem: null,
    landmarks: [
      { name: 'Active Vents', lat: 16, lon: -30, altitude: 68_000, tiltDeg: 54, headingDeg: 20 },
      { name: 'Great Coma View', lat: 24, lon: 130, altitude: 320_000, tiltDeg: 35, headingDeg: 0 },
    ],
  },
];

// Initialize all heliocentric Float64 positions, velocities, and axial orientations at epoch t = 0
updateSystemState(BODIES, 0, 0);

/** @type {Record<string, BodyConfig>} */
export const BODY_MAP = Object.fromEntries(BODIES.map((b) => [b.id, b]));
