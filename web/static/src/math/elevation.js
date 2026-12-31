/**
 * Planetary Terrarium DEM decoder & reusable offscreen canvas sampler.
 *
 * All three bodies share lossless 24-bit Terrarium encoding:
 *   elevationMeters = (R * 256 + G + B / 256) - 32768
 *
 *  - Earth : Streaming multi-LOD AWS/Mapzen Terrarium tiles (sea level clamped >= 0 m)
 *  - Moon  : Official NASA PDS LRO LOLA laser altimetry (LDEM_4, -8,879 m .. +10,504 m)
 *  - Mars  : Official NASA PDS MGS MOLA laser altimetry (MEGDR 4ppd, -8,068 m .. +21,134 m)
 */

// Reusable scratch canvas for fast DEM pixel reads without GC churn
let scratchCanvas = null;
let scratchCtx = null;

function ensureScratchCanvas(width, height) {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
    scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas.width = width;
    scratchCanvas.height = height;
  }
  return scratchCtx;
}

/**
 * Decode a Terrarium PNG image into a Float32Array elevation field (in meters)
 * once per DEM image so all tile/sub-region reads are instantaneous.
 *
 * @param {HTMLImageElement | ImageBitmap} image
 * @param {boolean} clampSeaLevel
 * @returns {{ width: number, height: number, elevations: Float32Array }}
 */
export function extractTerrariumDemField(image, clampSeaLevel = false) {
  const w = image.width || 256;
  const h = image.height || 256;
  const ctx = ensureScratchCanvas(w, h);
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(image, 0, 0, w, h);
  const rgba = ctx.getImageData(0, 0, w, h).data;

  const elevations = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const m = rgba[o] * 256 + rgba[o + 1] + rgba[o + 2] / 256 - 32768;
    elevations[i] = clampSeaLevel && m < 0 ? 0 : m;
  }

  return { width: w, height: h, elevations };
}

/**
 * Sample a (segments + 1) x (segments + 1) elevation grid in meters using bilinear interpolation.
 *
 * @param {{ width: number, height: number, elevations: Float32Array } | null} demField
 * @param {number} segments
 * @param {{ u0: number, v0: number, uSpan: number, vSpan: number }} uvRect
 * @returns {Float32Array}
 */
export function sampleElevationGrid(demField, segments, uvRect) {
  const cols = segments + 1;
  const out = new Float32Array(cols * cols);
  if (!demField) return out;

  const { width, height, elevations } = demField;
  const maxX = width - 1;
  const maxY = height - 1;
  const { u0, v0, uSpan, vSpan } = uvRect;

  for (let iy = 0; iy < cols; iy++) {
    const fv = v0 + (iy / segments) * vSpan;
    const py = fv * maxY;
    const y0 = Math.max(0, Math.min(maxY, Math.floor(py)));
    const y1 = Math.min(maxY, y0 + 1);
    const wy = py - y0;

    for (let ix = 0; ix < cols; ix++) {
      const fu = u0 + (ix / segments) * uSpan;
      const px = fu * maxX;
      const x0 = Math.max(0, Math.min(maxX, Math.floor(px)));
      const x1 = Math.min(maxX, x0 + 1);
      const wx = px - x0;

      const h00 = elevations[y0 * width + x0];
      const h10 = elevations[y0 * width + x1];
      const h01 = elevations[y1 * width + x0];
      const h11 = elevations[y1 * width + x1];

      const top = h00 + (h10 - h00) * wx;
      const bot = h01 + (h11 - h01) * wx;
      out[iy * cols + ix] = top + (bot - top) * wy;
    }
  }

  return out;
}
