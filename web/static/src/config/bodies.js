/**
 * Planetary body catalog for the compressed multi-planetary solar system.
 *
 * All radii and positions are in Float64 METERS:
 *  - Planetary radii are true-to-life so surface scale, elevation, and relative
 *    planet sizes stay physically consistent.
 *  - Orbital distances are compressed (~6–16 Earth radii apart) so neighboring
 *    worlds remain visible in the sky and interplanetary flights feel snappy.
 */

export const SPACE_SCALE = 1e-6; // 1 SpaceScene unit = 1,000 km

/**
 * @typedef {Object} ImageryLayerConfig
 * @property {string} id
 * @property {string} label
 * @property {(z: number, x: number, y: number) => string} url
 * @property {number} maxZoom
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
 * @property {string} name
 * @property {string} swatch
 * @property {number} radius          // meters
 * @property {{ x: number, y: number, z: number }} position64
 * @property {'mercator' | 'equirectangular'} projection
 * @property {number} rootZoom
 * @property {number} maxZoom
 * @property {number} proxyZoom
 * @property {string} fallbackColor
 * @property {{ color: string, intensity: number, power: number, scale: number }} atmosphere
 * @property {{ northColor: string, southColor: string } | null} polarCaps
 * @property {{ lat: number, lon: number, altitude: number, tiltDeg: number, headingDeg: number }} defaultView
 * @property {ImageryLayerConfig[]} imageryLayers
 * @property {DemConfig} dem
 * @property {LandmarkConfig[]} landmarks
 */

/** @type {BodyConfig[]} */
export const BODIES = [
  {
    id: 'earth',
    name: 'Earth',
    swatch: '#4da6ff',
    radius: 6_371_000,
    position64: { x: 0, y: 0, z: 0 },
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
      lat: 26,
      lon: -35,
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
    name: 'Moon',
    swatch: '#c8cfd8',
    radius: 1_737_400,
    position64: { x: 35_000_000, y: 3_200_000, z: -23_000_000 },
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
      lon: -25,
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
    name: 'Mars',
    swatch: '#e88254',
    radius: 3_389_500,
    position64: { x: -76_000_000, y: -4_200_000, z: -64_000_000 },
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
      lon: -75,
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

/** @type {Record<string, BodyConfig>} */
export const BODY_MAP = Object.fromEntries(BODIES.map((b) => [b.id, b]));
