import { extractTerrariumDemField } from '../math/elevation.js';

/**
 * Concurrency-limited, priority-queued tile loader with LRU caching for
 * decoded Float32 DEM elevation fields and per-body queue eviction on planet switch.
 */
export class TileCache {
  constructor(maxConcurrent = 20, maxDemCache = 260) {
    this.maxConcurrent = maxConcurrent;
    this.maxDemCache = maxDemCache;
    this.activeCount = 0;

    /** @type {Array<{ key: string, url: string, priority: number, bodyId: string, resolve: Function, reject: Function }>} */
    this.queue = [];
    /** @type {Map<string, Promise<HTMLImageElement>>} */
    this.inflight = new Map();
    /** @type {Map<string, HTMLImageElement>} */
    this.globalImages = new Map();

    /** @type {Map<string, { width: number, height: number, elevations: Float32Array } | null>} */
    this.demFields = new Map();
    /** @type {Map<string, Promise<{ width: number, height: number, elevations: Float32Array } | null>>} */
    this.demInflight = new Map();
  }

  /**
   * Drop queued (not-yet-started) requests belonging to departed planets so
   * the newly active planet gets 100% of network concurrency immediately.
   *
   * @param {string} keepBodyId
   */
  dropQueuedExcept(keepBodyId) {
    const kept = [];
    for (const job of this.queue) {
      if (job.bodyId === keepBodyId || job.priority < 0) {
        kept.push(job);
      } else {
        job.reject(new Error('cancelled'));
      }
    }
    this.queue = kept;
  }

  /**
   * Fetch an image with CORS enabled, deduplicated and priority-scheduled.
   *
   * @param {string} url
   * @param {number} priority
   * @param {string} bodyId
   * @returns {Promise<HTMLImageElement>}
   */
  fetchImage(url, priority = 100, bodyId = 'global') {
    const existing = this.inflight.get(url);
    if (existing) return existing;

    const promise = new Promise((resolve, reject) => {
      const doneResolve = (val) => {
        this.inflight.delete(url);
        resolve(val);
      };
      const doneReject = (err) => {
        this.inflight.delete(url);
        reject(err);
      };
      this.queue.push({ key: url, url, priority, bodyId, resolve: doneResolve, reject: doneReject });
      this._drain();
    });

    this.inflight.set(url, promise);
    return promise;
  }

  /**
   * Fetch and permanently cache a local global equirectangular map image
   * (used by single-map bodies and cloud layers so slicing sub-tiles is instant).
   *
   * @param {string} url
   * @param {string} [bodyId='global']
   * @returns {Promise<HTMLImageElement>}
   */
  fetchGlobalImage(url, bodyId = 'global') {
    const cached = this.globalImages.get(url);
    if (cached) return Promise.resolve(cached);
    return this.fetchImage(url, -1500, bodyId).then((img) => {
      this.globalImages.set(url, img);
      return img;
    });
  }

  /**
   * Fetch and decode a Terrarium DEM image into a cached Float32 elevation field (meters).
   * Global planetary DEMs (`pinned = true`) are never evicted from the LRU cache.
   *
   * @param {string} url
   * @param {boolean} clampSeaLevel
   * @param {number} priority
   * @param {string} bodyId
   * @param {boolean} pinned
   */
  fetchDemField(url, clampSeaLevel, priority = 100, bodyId = 'global', pinned = false) {
    const cacheKey = `${clampSeaLevel ? '1' : '0'}:${url}`;
    if (this.demFields.has(cacheKey)) {
      const val = this.demFields.get(cacheKey);
      if (!pinned) {
        this.demFields.delete(cacheKey);
        this.demFields.set(cacheKey, val);
      }
      return Promise.resolve(val);
    }

    const existing = this.demInflight.get(cacheKey);
    if (existing) return existing;

    const promise = this.fetchImage(url, priority, bodyId)
      .then((img) => {
        this.demInflight.delete(cacheKey);
        const field = extractTerrariumDemField(img, clampSeaLevel);
        this._putDemField(cacheKey, field, pinned);
        return field;
      })
      .catch(() => {
        this.demInflight.delete(cacheKey);
        return null;
      });

    this.demInflight.set(cacheKey, promise);
    return promise;
  }

  _putDemField(key, field, pinned) {
    this.demFields.set(key, field);
    if (!pinned && this.demFields.size > this.maxDemCache) {
      for (const oldestKey of this.demFields.keys()) {
        // Never evict local global planetary DEMs
        if (!oldestKey.includes('./assets/')) {
          this.demFields.delete(oldestKey);
          break;
        }
      }
    }
  }

  _drain() {
    while (this.activeCount < this.maxConcurrent && this.queue.length > 0) {
      let bestIdx = 0;
      let bestPri = this.queue[0].priority;
      for (let i = 1; i < this.queue.length; i++) {
        if (this.queue[i].priority < bestPri) {
          bestPri = this.queue[i].priority;
          bestIdx = i;
        }
      }
      const job = this.queue.splice(bestIdx, 1)[0];
      this.activeCount++;

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';

      img.onload = () => {
        this.activeCount--;
        job.resolve(img);
        this._drain();
      };

      img.onerror = (err) => {
        this.activeCount--;
        job.reject(err);
        this._drain();
      };

      img.src = job.url;
    }
  }
}
