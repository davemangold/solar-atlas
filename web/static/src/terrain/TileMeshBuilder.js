import * as THREE from 'three';
import {
  geodeticToCartesian,
  geodeticToUnit,
  MAX_MERCATOR_LAT_RAD,
  mercatorYToLat,
} from '../math/float64.js';

export const TILE_SEGMENTS = 24;

/**
 * Compute tile geographic bounds and geometric metadata for either
 * Web Mercator (EPSG:3857) or Equirectangular (EPSG:4326) tiles.
 *
 * @param {import('../config/bodies.js').BodyConfig} body
 * @param {number} z
 * @param {number} x
 * @param {number} y
 */
export function computeTileBounds(body, z, x, y) {
  const isEq = body.projection === 'equirectangular';
  const cols = isEq ? 1 << (z + 1) : 1 << z;
  const rows = 1 << z;

  const lonMin = -Math.PI + (x / cols) * Math.PI * 2;
  const lonMax = -Math.PI + ((x + 1) / cols) * Math.PI * 2;

  let latMax;
  let latMin;
  let ty0 = 0;
  let ty1 = 1;

  if (isEq) {
    latMax = Math.PI * 0.5 - (y / rows) * Math.PI;
    latMin = Math.PI * 0.5 - ((y + 1) / rows) * Math.PI;
  } else {
    ty0 = y / rows;
    ty1 = (y + 1) / rows;
    latMax = mercatorYToLat(ty0);
    latMin = mercatorYToLat(ty1);
  }

  const midLat = (latMax + latMin) * 0.5;
  const midLon = (lonMin + lonMax) * 0.5;
  const midNormal = geodeticToUnit(midLat, midLon);
  const center64 = geodeticToCartesian(midLat, midLon, body.radius);

  const lonSpan = lonMax - lonMin;
  const latSpan = latMax - latMin;
  const cosMid = Math.max(0.08, Math.cos(midLat));
  const arcWidth = body.radius * lonSpan * cosMid;
  const arcHeight = body.radius * latSpan;
  const arcLength = Math.max(arcWidth, arcHeight);

  // Conservative bounding sphere radius covering tile corners + terrain relief
  const corners = [
    geodeticToCartesian(latMax, lonMin, body.radius),
    geodeticToCartesian(latMax, lonMax, body.radius),
    geodeticToCartesian(latMin, lonMin, body.radius),
    geodeticToCartesian(latMin, lonMax, body.radius),
  ];
  let maxDist = 0;
  for (const c of corners) {
    const d = Math.hypot(c.x - center64.x, c.y - center64.y, c.z - center64.z);
    if (d > maxDist) maxDist = d;
  }
  const minBaseElev = body.dem ? body.dem.minElevation : 0;
  const maxBaseElev = body.dem ? body.dem.maxElevation : 0;
  const reliefMargin = Math.max(Math.abs(maxBaseElev), Math.abs(minBaseElev));
  const boundingRadius = maxDist + reliefMargin;
  const halfAngle = Math.min(Math.PI * 0.5, Math.hypot(lonSpan * cosMid, latSpan) * 0.55);

  return {
    lonMin,
    lonMax,
    latMin,
    latMax,
    ty0,
    ty1,
    midLat,
    midLon,
    midNormal,
    center64,
    arcLength,
    surfaceRadius: maxDist,
    minBaseElev,
    maxBaseElev,
    boundingRadius,
    halfAngle,
  };
}

/**
 * Build an RTC (Relative-To-Center) spherical terrain tile mesh with downward
 * edge skirts along all 4 boundaries (eliminating LOD T-junction cracks) and
 * real finite-difference surface normals for crisp sunlight relief.
 *
 * @param {import('../config/bodies.js').BodyConfig} body
 * @param {ReturnType<typeof computeTileBounds>} bounds
 * @param {Float32Array} elevations  // length = (segments+1)^2, meters
 * @param {number} exaggeration
 * @param {number} segments
 * @param {{ u0: number, v0: number, uSpan: number, vSpan: number } | null} [uvRect]
 */
export function buildTileGeometry(
  body,
  bounds,
  elevations,
  exaggeration,
  segments = TILE_SEGMENTS,
  uvRect = null
) {
  const cols = segments + 1;
  const mainVertCount = cols * cols;
  // 4 edge skirts: north, south, west, east (each has `cols` skirt vertices)
  const skirtVertCount = cols * 4;
  const totalVerts = mainVertCount + skirtVertCount;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const unitDirs = new Float64Array(mainVertCount * 3);

  const isEq = body.projection === 'equirectangular';
  const skirtDepth = Math.max(bounds.arcLength * 0.045, Math.min(2500, body.radius * 0.015));

  // 1. Compute canonical unit normals for the main grid
  for (let iy = 0; iy < cols; iy++) {
    const fy = iy / segments;
    const lat = isEq
      ? bounds.latMax + (bounds.latMin - bounds.latMax) * fy
      : mercatorYToLat(bounds.ty0 + (bounds.ty1 - bounds.ty0) * fy);

    for (let ix = 0; ix < cols; ix++) {
      const fx = ix / segments;
      const lon = bounds.lonMin + (bounds.lonMax - bounds.lonMin) * fx;
      const u = geodeticToUnit(lat, lon);
      const idx = iy * cols + ix;

      unitDirs[idx * 3] = u.x;
      unitDirs[idx * 3 + 1] = u.y;
      unitDirs[idx * 3 + 2] = u.z;
    }
  }

  // 2. Populate main + skirt UVs (supports ancestor sub-rect placeholders and full [0..1] tiles)
  const northSkirtStart = mainVertCount;
  const southSkirtStart = northSkirtStart + cols;
  const westSkirtStart = southSkirtStart + cols;
  const eastSkirtStart = westSkirtStart + cols;
  writeTileUVs(uvs, segments, uvRect);

  // 3. Build outward-facing CCW index buffer for main surface + 4 skirts
  const indices = [];

  for (let iy = 0; iy < segments; iy++) {
    for (let ix = 0; ix < segments; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  // Skirt strips (facing outward from tile boundary)
  for (let i = 0; i < segments; i++) {
    // North edge (west -> east): top=a,b; bottom=sa,sb; outward faces North
    {
      const a = i;
      const b = i + 1;
      const sa = northSkirtStart + i;
      const sb = northSkirtStart + i + 1;
      indices.push(a, b, sa, b, sb, sa);
    }
    // South edge (west -> east): top=a,b; bottom=sa,sb; outward faces South
    {
      const a = segments * cols + i;
      const b = a + 1;
      const sa = southSkirtStart + i;
      const sb = southSkirtStart + i + 1;
      indices.push(a, sa, b, b, sa, sb);
    }
    // West edge (north -> south): top=a,b; bottom=sa,sb; outward faces West
    {
      const a = i * cols;
      const b = (i + 1) * cols;
      const sa = westSkirtStart + i;
      const sb = westSkirtStart + i + 1;
      indices.push(a, sa, b, b, sa, sb);
    }
    // East edge (north -> south): top=a,b; bottom=sa,sb; outward faces East
    {
      const a = i * cols + segments;
      const b = (i + 1) * cols + segments;
      const sa = eastSkirtStart + i;
      const sb = eastSkirtStart + i + 1;
      indices.push(a, b, sa, b, sb, sa);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);

  const meshData = {
    radius: body.radius,
    center64: bounds.center64,
    unitDirs,
    elevations,
    segments,
    skirtDepth,
  };

  updateTileGeometryDisplacement(geometry, meshData, exaggeration);
  return { geometry, meshData };
}

function writeTileUVs(uvs, segments, uvRect) {
  const cols = segments + 1;
  const mainVertCount = cols * cols;
  const u0 = uvRect ? uvRect.u0 : 0;
  const v0 = uvRect ? uvRect.v0 : 0;
  const uSpan = uvRect ? uvRect.uSpan : 1;
  const vSpan = uvRect ? uvRect.vSpan : 1;

  for (let iy = 0; iy < cols; iy++) {
    const fy = iy / segments;
    const v = 1 - (v0 + fy * vSpan);
    for (let ix = 0; ix < cols; ix++) {
      const fx = ix / segments;
      const idx = iy * cols + ix;
      uvs[idx * 2] = u0 + fx * uSpan;
      uvs[idx * 2 + 1] = v;
    }
  }

  const northSkirtStart = mainVertCount;
  const southSkirtStart = northSkirtStart + cols;
  const westSkirtStart = southSkirtStart + cols;
  const eastSkirtStart = westSkirtStart + cols;

  for (let i = 0; i < cols; i++) {
    const ni = i;
    uvs[(northSkirtStart + i) * 2] = uvs[ni * 2];
    uvs[(northSkirtStart + i) * 2 + 1] = uvs[ni * 2 + 1];

    const si = segments * cols + i;
    uvs[(southSkirtStart + i) * 2] = uvs[si * 2];
    uvs[(southSkirtStart + i) * 2 + 1] = uvs[si * 2 + 1];

    const wi = i * cols;
    uvs[(westSkirtStart + i) * 2] = uvs[wi * 2];
    uvs[(westSkirtStart + i) * 2 + 1] = uvs[wi * 2 + 1];

    const ei = i * cols + segments;
    uvs[(eastSkirtStart + i) * 2] = uvs[ei * 2];
    uvs[(eastSkirtStart + i) * 2 + 1] = uvs[ei * 2 + 1];
  }
}

/**
 * Update a tile mesh's UV coordinates in-place (e.g., when upgrading from an ancestor
 * sub-rect placeholder texture to the tile's own full [0..1] crisp imagery texture).
 *
 * @param {THREE.BufferGeometry} geometry
 * @param {number} segments
 * @param {{ u0: number, v0: number, uSpan: number, vSpan: number } | null} [uvRect]
 */
export function updateTileGeometryUVs(geometry, segments = TILE_SEGMENTS, uvRect = null) {
  const uvAttr = geometry.getAttribute('uv');
  writeTileUVs(uvAttr.array, segments, uvRect);
  uvAttr.needsUpdate = true;
}

/**
 * Update a tile's RTC vertex positions and analytical displaced normals in-place
 * when the terrain relief exaggeration slider changes.
 */
export function updateTileGeometryDisplacement(geometry, meshData, exaggeration) {
  const { radius, center64, unitDirs, elevations, segments, skirtDepth } = meshData;
  const cols = segments + 1;
  const mainVertCount = cols * cols;

  const posAttr = geometry.getAttribute('position');
  const normAttr = geometry.getAttribute('normal');
  const pos = posAttr.array;
  const norm = normAttr.array;

  const cx = center64.x;
  const cy = center64.y;
  const cz = center64.z;

  // 1. Displace main grid vertices in Float64 before subtracting tile RTC center
  for (let i = 0; i < mainVertCount; i++) {
    const ux = unitDirs[i * 3];
    const uy = unitDirs[i * 3 + 1];
    const uz = unitDirs[i * 3 + 2];
    const r = radius + elevations[i] * exaggeration;

    pos[i * 3] = ux * r - cx;
    pos[i * 3 + 1] = uy * r - cy;
    pos[i * 3 + 2] = uz * r - cz;
  }

  // 2. Compute smooth displaced surface normals via central differences
  for (let iy = 0; iy < cols; iy++) {
    const iyPrev = iy > 0 ? iy - 1 : iy;
    const iyNext = iy < segments ? iy + 1 : iy;

    for (let ix = 0; ix < cols; ix++) {
      const ixPrev = ix > 0 ? ix - 1 : ix;
      const ixNext = ix < segments ? ix + 1 : ix;

      const idx = iy * cols + ix;
      const idxL = iy * cols + ixPrev;
      const idxR = iy * cols + ixNext;
      const idxU = iyPrev * cols + ix;
      const idxD = iyNext * cols + ix;

      // East tangent (R - L) and South tangent (D - U)
      const ex = pos[idxR * 3] - pos[idxL * 3];
      const ey = pos[idxR * 3 + 1] - pos[idxL * 3 + 1];
      const ez = pos[idxR * 3 + 2] - pos[idxL * 3 + 2];

      const sx = pos[idxD * 3] - pos[idxU * 3];
      const sy = pos[idxD * 3 + 1] - pos[idxU * 3 + 1];
      const sz = pos[idxD * 3 + 2] - pos[idxU * 3 + 2];

      // Outward normal = South x East
      let nx = sy * ez - sz * ey;
      let ny = sz * ex - sx * ez;
      let nz = sx * ey - sy * ex;
      const nl = Math.hypot(nx, ny, nz);

      if (nl > 1e-4) {
        nx /= nl;
        ny /= nl;
        nz /= nl;
      } else {
        // Pole degeneracy fallback: pure radial normal
        nx = unitDirs[idx * 3];
        ny = unitDirs[idx * 3 + 1];
        nz = unitDirs[idx * 3 + 2];
      }

      norm[idx * 3] = nx;
      norm[idx * 3 + 1] = ny;
      norm[idx * 3 + 2] = nz;
    }
  }

  // 3. Position skirt vertices radially inward from edge vertices, copying edge normals
  const northSkirtStart = mainVertCount;
  const southSkirtStart = northSkirtStart + cols;
  const westSkirtStart = southSkirtStart + cols;
  const eastSkirtStart = westSkirtStart + cols;

  const setSkirt = (skirtIdx, edgeIdx) => {
    const ux = unitDirs[edgeIdx * 3];
    const uy = unitDirs[edgeIdx * 3 + 1];
    const uz = unitDirs[edgeIdx * 3 + 2];

    pos[skirtIdx * 3] = pos[edgeIdx * 3] - ux * skirtDepth;
    pos[skirtIdx * 3 + 1] = pos[edgeIdx * 3 + 1] - uy * skirtDepth;
    pos[skirtIdx * 3 + 2] = pos[edgeIdx * 3 + 2] - uz * skirtDepth;

    norm[skirtIdx * 3] = norm[edgeIdx * 3];
    norm[skirtIdx * 3 + 1] = norm[edgeIdx * 3 + 1];
    norm[skirtIdx * 3 + 2] = norm[edgeIdx * 3 + 2];
  };

  for (let i = 0; i < cols; i++) {
    setSkirt(northSkirtStart + i, i);
    setSkirt(southSkirtStart + i, segments * cols + i);
    setSkirt(westSkirtStart + i, i * cols);
    setSkirt(eastSkirtStart + i, i * cols + segments);
  }

  posAttr.needsUpdate = true;
  normAttr.needsUpdate = true;
  geometry.computeBoundingSphere();
}

/**
 * Create solid polar cap meshes covering |lat| > 85.0511° for Web Mercator planets (Earth)
 * so there are zero polar holes when orbiting over the Arctic or Antarctica.
 *
 * @param {import('../config/bodies.js').BodyConfig} body
 */
export function createPolarCaps(body) {
  const group = new THREE.Group();
  if (!body.polarCaps) return group;

  const buildCap = (isNorth, colorHex) => {
    const lonSegs = 48;
    const latStart = isNorth ? MAX_MERCATOR_LAT_RAD - 0.004 : -MAX_MERCATOR_LAT_RAD + 0.004;
    const poleLat = isNorth ? Math.PI * 0.5 : -Math.PI * 0.5;
    const positions = [];
    const normals = [];
    const indices = [];

    // Vertex 0: pole
    const pole = geodeticToUnit(poleLat, 0);
    positions.push(pole.x * body.radius, pole.y * body.radius, pole.z * body.radius);
    normals.push(pole.x, pole.y, pole.z);

    for (let ix = 0; ix <= lonSegs; ix++) {
      const lon = -Math.PI + (ix / lonSegs) * Math.PI * 2;
      const u = geodeticToUnit(latStart, lon);
      positions.push(u.x * body.radius, u.y * body.radius, u.z * body.radius);
      normals.push(u.x, u.y, u.z);
    }

    for (let ix = 0; ix < lonSegs; ix++) {
      const a = 0;
      const b = ix + 1;
      const c = ix + 2;
      if (isNorth) {
        indices.push(a, b, c);
      } else {
        indices.push(a, c, b);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geom.setIndex(indices);

    const mat = new THREE.MeshLambertMaterial({ color: new THREE.Color(colorHex) });
    return new THREE.Mesh(geom, mat);
  };

  group.add(buildCap(true, body.polarCaps.northColor));
  group.add(buildCap(false, body.polarCaps.southColor));
  return group;
}
