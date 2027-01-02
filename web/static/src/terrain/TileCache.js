import { extractTerrariumDemField } from '../math/elevation.js';

function decodeBlobAsImage(blob) {
  return new Promise((resolve, reject) => {
    const objUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(objUrl);
      reject(err);
    };
    img.src = objUrl;
  });
}

/**
 * Decode an image Blob off the main thread when createImageBitmap is supported.
 * For WebGL tile textures (`flipY = true`), flips off-thread via `imageOrientation: 'flipY'`
 * so WebGL2 can upload cleanly with `texture.flipY = false` and zero warnings.
 * Falls back to an unflipped HTMLImageElement (uploaded with `texture.flipY = true`) if needed.
 *
 * @param {Blob} blob
 * @param {boolean} flipY
 * @returns {Promise<ImageBitmap | HTMLImageElement>}
 */
async function decodeBlob(blob, flipY) {
  if (typeof createImageBitmap === 'function') {
    const opts = flipY
      ? { imageOrientation: 'flipY', premultiplyAlpha: 'none' }
      : { imageOrientation: 'none', premultiplyAlpha: 'none' };
    try {
      return await createImageBitmap(blob, opts);
    } catch {
      // Fall back to HTMLImageElement if options are unsupported
    }
  }
  return decodeBlobAsImage(blob);
}

function closeIfBitmap(img) {
  if (img && typeof img.close === 'function') {
    try {
      img.close();
    } catch {
      // Already closed
    }
  }
}

/**
 * Priority-queued, AbortController-backed fetch pool with live reprioritization
 * and shared waiter deduplication per URL.
 */
class FetchPool {
  constructor(maxConcurrent, flipY) {
    this.maxConcurrent = maxConcurrent;
    this.flipY = flipY;
    this.activeCount = 0;

    /** @type {Array<any>} */
    this.queue = [];
    /** @type {Map<string, any>} */
    this.jobs = new Map();
  }

  /**
   * Enqueue (or attach to an existing) fetch job with dynamic priority & cancel handle.
   *
   * @param {string} url
   * @param {number} priority
   * @param {string} bodyId
   * @param {boolean} [pinned=false]
   * @returns {{ promise: Promise<ImageBitmap | HTMLImageElement>, setPriority: (p: number) => void, cancel: () => void }}
   */
  request(url, priority, bodyId, pinned = false) {
    let job = this.jobs.get(url);
    if (!job) {
      job = {
        url,
        bodyId,
        pinned,
        state: 'queued', // 'queued' | 'active' | 'done' | 'cancelled'
        controller: null,
        waiters: new Set(),
        priority,
      };
      this.jobs.set(url, job);
      this.queue.push(job);
    } else if (pinned) {
      job.pinned = true;
    }

    let waiter;
    const promise = new Promise((resolve, reject) => {
      waiter = { priority, resolve, reject, settled: false };
      job.waiters.add(waiter);
      this._recomputeJobPriority(job);
    });

    const setPriority = (nextPriority) => {
      if (waiter.settled) return;
      waiter.priority = nextPriority;
      this._recomputeJobPriority(job);
    };

    const cancel = () => {
      if (waiter.settled) return;
      waiter.settled = true;
      job.waiters.delete(waiter);
      waiter.reject(new Error('cancelled'));

      if (job.waiters.size === 0 && !job.pinned) {
        this._abortJob(job);
      } else {
        this._recomputeJobPriority(job);
      }
    };

    this._drain();
    return { promise, setPriority, cancel };
  }

  /**
   * Cancel all queued & in-flight non-pinned jobs belonging to bodies other than `keepBodyId`.
   */
  dropExcept(keepBodyId) {
    for (const job of Array.from(this.jobs.values())) {
      if (job.pinned || job.bodyId === keepBodyId || job.priority < 0) continue;
      this._abortJob(job);
    }
  }

  _recomputeJobPriority(job) {
    let best = Infinity;
    for (const w of job.waiters) {
      if (w.priority < best) best = w.priority;
    }
    job.priority = best;
  }

  _abortJob(job) {
    if (job.state === 'done' || job.state === 'cancelled') return;
    const prevState = job.state;
    job.state = 'cancelled';
    this.jobs.delete(job.url);

    if (prevState === 'queued') {
      const idx = this.queue.indexOf(job);
      if (idx !== -1) this.queue.splice(idx, 1);
    } else if (prevState === 'active' && job.controller) {
      job.controller.abort();
    }

    for (const w of job.waiters) {
      if (!w.settled) {
        w.settled = true;
        w.reject(new Error('cancelled'));
      }
    }
    job.waiters.clear();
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
      if (job.state !== 'queued') continue;

      job.state = 'active';
      job.controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      this.activeCount++;

      const fetchOpts = job.controller ? { signal: job.controller.signal, mode: 'cors' } : { mode: 'cors' };

      fetch(job.url, fetchOpts)
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return res.blob();
        })
        .then((blob) => {
          if (job.state === 'cancelled') throw new Error('cancelled');
          return decodeBlob(blob, this.flipY);
        })
        .then((img) => {
          this.activeCount--;
          this.jobs.delete(job.url);

          if (job.state === 'cancelled') {
            closeIfBitmap(img);
            this._drain();
            return;
          }

          job.state = 'done';
          for (const w of job.waiters) {
            if (!w.settled) {
              w.settled = true;
              w.resolve(img);
            }
          }
          job.waiters.clear();
          this._drain();
        })
        .catch((err) => {
          this.activeCount--;
          this.jobs.delete(job.url);

          if (job.state !== 'cancelled') {
            job.state = 'done';
            const isAbort = err && (err.name === 'AbortError' || err.message === 'cancelled');
            const outErr = isAbort ? new Error('cancelled') : err;
            for (const w of job.waiters) {
              if (!w.settled) {
                w.settled = true;
                w.reject(outErr);
              }
            }
            job.waiters.clear();
          }
          this._drain();
        });
    }
  }
}

/**
 * Dual-lane, abortable, priority-queued tile loader with:
 *  - Dedicated fast imagery pool (16 concurrent, off-thread flipY ImageBitmap decode)
 *  - Separate DEM pool (8 concurrent, never starves imagery)
 *  - Refcounted ImageBitmap LRU cache for instant revisit on zoom out/in
 *  - Synchronous DEM cache lookup for instant Frame-0 ancestor terrain sampling
 */
export class TileCache {
  constructor(maxImageryConcurrent = 16, maxDemCache = 320, maxImageryCache = 380) {
    this.maxDemCache = maxDemCache;
    this.maxImageryCache = maxImageryCache;

    this._imgPool = new FetchPool(maxImageryConcurrent, true);
    this._demPool = new FetchPool(8, false);
    this._globalPool = new FetchPool(4, false);

    /** @type {Map<string, { img: ImageBitmap | HTMLImageElement, refs: number }>} */
    this.imageryCache = new Map();
    /** @type {Map<string, ImageBitmap | HTMLImageElement>} */
    this.globalImages = new Map();

    /** @type {Map<string, { width: number, height: number, elevations: Float32Array } | null>} */
    this.demFields = new Map();
  }

  /**
   * Abort queued and in-flight requests belonging to departed planets so
   * the newly active planet immediately receives 100% of network concurrency.
   *
   * @param {string} keepBodyId
   */
  dropQueuedExcept(keepBodyId) {
    this._imgPool.dropExcept(keepBodyId);
    this._demPool.dropExcept(keepBodyId);
  }

  /**
   * Synchronously acquire an already-decoded tile imagery bitmap from LRU cache
   * (increments refcount; caller must call `releaseImagery(url)` on dispose).
   */
  acquireCachedImage(url) {
    const cached = this.imageryCache.get(url);
    if (cached && (!('width' in cached.img) || cached.img.width > 0)) {
      cached.refs++;
      this.imageryCache.delete(url);
      this.imageryCache.set(url, cached);
      return cached.img;
    }
    return null;
  }

  /**
   * Request a WebGL tile imagery bitmap (off-thread decoded & flipped) with live
   * priority updates and cancellation support. Callers owning the returned bitmap
   * must call `releaseImagery(url)` when their tile is disposed.
   *
   * @param {string} url
   * @param {number} priority
   * @param {string} bodyId
   * @returns {{ promise: Promise<ImageBitmap | HTMLImageElement>, setPriority: (p: number) => void, cancel: () => void }}
   */
  requestTileImage(url, priority = 100, bodyId = 'global') {
    const cachedImg = this.acquireCachedImage(url);
    if (cachedImg) {
      let cancelled = false;
      return {
        promise: Promise.resolve().then(() => {
          if (cancelled) {
            this.releaseImagery(url);
            throw new Error('cancelled');
          }
          return cachedImg;
        }),
        setPriority: () => {},
        cancel: () => {
          cancelled = true;
        },
      };
    }

    const handle = this._imgPool.request(url, priority, bodyId, false);
    const wrappedPromise = handle.promise.then((img) => {
      let entry = this.imageryCache.get(url);
      if (entry) {
        entry.refs++;
        this.imageryCache.delete(url);
        this.imageryCache.set(url, entry);
        return entry.img;
      }
      entry = { img, refs: 1 };
      this.imageryCache.set(url, entry);
      this._trimImageryCache();
      return img;
    });

    return {
      promise: wrappedPromise,
      setPriority: handle.setPriority,
      cancel: handle.cancel,
    };
  }

  /** Release one reference to a cached tile imagery bitmap so it can be evicted cleanly. */
  releaseImagery(url) {
    if (!url) return;
    const entry = this.imageryCache.get(url);
    if (!entry) return;
    entry.refs = Math.max(0, entry.refs - 1);
    if (this.imageryCache.size > this.maxImageryCache) {
      this._trimImageryCache();
    }
  }

  _trimImageryCache() {
    if (this.imageryCache.size <= this.maxImageryCache) return;
    for (const [key, entry] of this.imageryCache) {
      if (this.imageryCache.size <= this.maxImageryCache) break;
      if (entry.refs === 0) {
        this.imageryCache.delete(key);
        closeIfBitmap(entry.img);
      }
    }
  }

  /**
   * Fetch and permanently cache a local global equirectangular map image
   * (unflipped for 2D canvas slicing by QuadtreeGlobe).
   *
   * @param {string} url
   * @param {string} [bodyId='global']
   * @returns {Promise<ImageBitmap | HTMLImageElement>}
   */
  fetchGlobalImage(url, bodyId = 'global') {
    const cached = this.globalImages.get(url);
    if (cached) return Promise.resolve(cached);
    return this._globalPool.request(url, -1500, bodyId, true).promise.then((img) => {
      this.globalImages.set(url, img);
      return img;
    });
  }

  /**
   * Synchronous lookup for an already-decoded DEM field (enables instant Frame-0
   * ancestor elevation sampling before higher-zoom DEMs arrive).
   */
  getCachedDemField(url, clampSeaLevel) {
    const cacheKey = `${clampSeaLevel ? '1' : '0'}:${url}`;
    if (!this.demFields.has(cacheKey)) return undefined;
    return this.demFields.get(cacheKey);
  }

  /**
   * Request a Terrarium DEM elevation field on the dedicated DEM fetch pool
   * with live priority updates and cancellation support.
   *
   * @param {string} url
   * @param {boolean} clampSeaLevel
   * @param {number} priority
   * @param {string} bodyId
   * @param {boolean} [pinned=false]
   * @returns {{ promise: Promise<{ width: number, height: number, elevations: Float32Array } | null>, setPriority: (p: number) => void, cancel: () => void }}
   */
  requestDemField(url, clampSeaLevel, priority = 100, bodyId = 'global', pinned = false) {
    const cacheKey = `${clampSeaLevel ? '1' : '0'}:${url}`;
    if (this.demFields.has(cacheKey)) {
      const val = this.demFields.get(cacheKey);
      if (!pinned) {
        this.demFields.delete(cacheKey);
        this.demFields.set(cacheKey, val);
      }
      return {
        promise: Promise.resolve(val),
        setPriority: () => {},
        cancel: () => {},
      };
    }

    const handle = this._demPool.request(url, priority, bodyId, pinned);
    const promise = handle.promise
      .then((img) => {
        // Check if another concurrent request already decoded and cached this exact DEM
        if (this.demFields.has(cacheKey)) {
          closeIfBitmap(img);
          return this.demFields.get(cacheKey);
        }
        const field = extractTerrariumDemField(img, clampSeaLevel);
        closeIfBitmap(img);
        this._putDemField(cacheKey, field, pinned);
        return field;
      })
      .catch((err) => {
        if (err && err.message === 'cancelled') throw err;
        return null;
      });

    return {
      promise,
      setPriority: handle.setPriority,
      cancel: handle.cancel,
    };
  }

  /** Backwards-compatible Promise-only wrapper around requestDemField. */
  fetchDemField(url, clampSeaLevel, priority = 100, bodyId = 'global', pinned = false) {
    return this.requestDemField(url, clampSeaLevel, priority, bodyId, pinned).promise;
  }

  _putDemField(key, field, pinned) {
    this.demFields.set(key, field);
    if (!pinned && this.demFields.size > this.maxDemCache) {
      for (const oldestKey of this.demFields.keys()) {
        if (!oldestKey.includes('./assets/')) {
          this.demFields.delete(oldestKey);
          break;
        }
      }
    }
  }
}
