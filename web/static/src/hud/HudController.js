/**
 * Minimal, fully decoupled HUD controller.
 * Talks exclusively to MultiPlanetEngine's public API and throttled telemetry stream,
 * so the HUD can later be replaced with React/Svelte/etc. without touching the 3D engine.
 */
export class HudController {
  /**
   * @param {import('../engine/MultiPlanetEngine.js').MultiPlanetEngine} engine
   */
  constructor(engine) {
    this.engine = engine;

    this.planetBar = document.getElementById('planet-bar');
    this.landmarkBar = document.getElementById('landmark-bar');
    this.flightBadge = document.getElementById('flight-badge');

    this.controlsToggle = document.getElementById('controls-toggle');
    this.controlsPanel = document.getElementById('controls-panel');
    this.exaggerationGroup = document.getElementById('exaggeration-group');
    this.exaggerationSlider = /** @type {HTMLInputElement} */ (
      document.getElementById('exaggeration-slider')
    );
    this.exaggerationValue = document.getElementById('exaggeration-value');
    this.ambientSlider = /** @type {HTMLInputElement} */ (
      document.getElementById('ambient-slider')
    );
    this.ambientValue = document.getElementById('ambient-value');
    this.layerLabel = document.getElementById('layer-label');
    this.layerSelect = /** @type {HTMLSelectElement} */ (document.getElementById('layer-select'));
    this.orbitsToggle = /** @type {HTMLInputElement} */ (document.getElementById('orbits-toggle'));
    this.wireframeToggle = /** @type {HTMLInputElement} */ (
      document.getElementById('wireframe-toggle')
    );

    this.telBody = document.getElementById('tel-body');
    this.telCoords = document.getElementById('tel-coords');
    this.telAlt = document.getElementById('tel-alt');
    this.telTiles = document.getElementById('tel-tiles');
    this.telFps = document.getElementById('tel-fps');

    /** @type {Map<string, HTMLButtonElement>} */
    this.planetButtons = new Map();

    this._buildPlanetButtons();
    this._bindControls();
    this._syncBodyUI(engine.getActiveBody().id);

    engine.onBodyChange((bodyId) => this._syncBodyUI(bodyId));
    engine.onTelemetry((tel) => this._renderTelemetry(tel));
  }

  _buildPlanetButtons() {
    this.planetBar.innerHTML = '';
    for (const body of this.engine.getBodies()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-btn';
      btn.dataset.bodyId = body.id;
      btn.dataset.bodyType = body.type;

      const swatch = document.createElement('span');
      swatch.className = 'pill-swatch';
      swatch.style.background = body.swatch;

      const label = document.createElement('span');
      label.textContent = body.name;

      btn.appendChild(swatch);
      btn.appendChild(label);
      btn.addEventListener('click', () => {
        this.engine.flyToBody(body.id);
      });

      this.planetBar.appendChild(btn);
      this.planetButtons.set(body.id, btn);
    }
  }

  _syncBodyUI(bodyId) {
    for (const [id, btn] of this.planetButtons) {
      btn.classList.toggle('active', id === bodyId);
    }

    const body = this.engine.getActiveBody();
    const globe = this.engine.getActiveGlobe();
    const isStar = body.type === 'star';

    // Terrain elevation exaggeration only applies to solid planetary/lunar bodies
    if (this.exaggerationGroup) {
      this.exaggerationGroup.classList.toggle('disabled', isStar);
    }
    this.exaggerationSlider.disabled = isStar;

    if (this.layerLabel) {
      this.layerLabel.textContent = isStar ? 'Solar Spectrum' : 'Surface Layer';
    }

    // Update quick-jump landmarks for the active body
    this.landmarkBar.innerHTML = '';
    for (const lm of body.landmarks) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'landmark-btn';
      btn.textContent = lm.name;
      btn.addEventListener('click', () => {
        this.engine.flyToLandmark(body.id, lm);
      });
      this.landmarkBar.appendChild(btn);
    }

    // Populate surface imagery / spectral layer dropdown
    this.layerSelect.innerHTML = '';
    body.imageryLayers.forEach((layer, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = layer.label;
      if (idx === globe.imageryLayerIndex) opt.selected = true;
      this.layerSelect.appendChild(opt);
    });
  }

  _bindControls() {
    this.controlsToggle.addEventListener('click', () => {
      this.controlsPanel.classList.toggle('collapsed');
    });

    this.exaggerationSlider.addEventListener('input', () => {
      const val = parseFloat(this.exaggerationSlider.value);
      this.exaggerationValue.textContent = `${val.toFixed(1)}×`;
      this.engine.setTerrainExaggeration(val);
    });

    this.ambientSlider.addEventListener('input', () => {
      const val = parseFloat(this.ambientSlider.value);
      this.ambientValue.textContent = `${Math.round(val * 100)}%`;
      this.engine.setAmbientIntensity(val);
    });

    this.layerSelect.addEventListener('change', () => {
      const idx = parseInt(this.layerSelect.value, 10);
      if (!Number.isNaN(idx)) {
        this.engine.setActiveImageryLayer(idx);
      }
    });

    this.orbitsToggle.addEventListener('change', () => {
      this.engine.setOrbitsVisible(this.orbitsToggle.checked);
    });

    this.wireframeToggle.addEventListener('change', () => {
      this.engine.setWireframe(this.wireframeToggle.checked);
    });

    // Dynamic keyboard shortcuts matching body catalog order: 1 = Sun, 2 = Earth, 3 = Moon, 4 = Mars, R = reset
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      const bodies = this.engine.getBodies();
      const idx = parseInt(e.key, 10) - 1;
      if (!Number.isNaN(idx) && idx >= 0 && idx < bodies.length) {
        this.engine.flyToBody(bodies[idx].id);
      } else if (e.key === 'r' || e.key === 'R') {
        this.engine.flyToBody(this.engine.getActiveBody().id);
      }
    });
  }

  _renderTelemetry(tel) {
    this.telBody.textContent = tel.bodyName.toUpperCase();

    const latHem = tel.latDeg >= 0 ? 'N' : 'S';
    const lonHem = tel.lonDeg >= 0 ? 'E' : 'W';
    this.telCoords.textContent = `${Math.abs(tel.latDeg).toFixed(2)}°${latHem}, ${Math.abs(tel.lonDeg).toFixed(2)}°${lonHem}`;

    if (tel.altitudeMeters >= 1_000_000_000) {
      this.telAlt.textContent = `ALT ${(tel.altitudeMeters / 1_000_000_000).toFixed(2)}M km`;
    } else if (tel.altitudeMeters >= 100_000) {
      this.telAlt.textContent = `ALT ${Math.round(tel.altitudeMeters / 1000).toLocaleString()} km`;
    } else if (tel.altitudeMeters >= 10_000) {
      this.telAlt.textContent = `ALT ${(tel.altitudeMeters / 1000).toFixed(1)} km`;
    } else {
      this.telAlt.textContent = `ALT ${Math.round(tel.altitudeMeters).toLocaleString()} m`;
    }

    if (tel.bodyType === 'star') {
      this.telTiles.textContent = tel.localReady ? 'SOLAR PLASMA' : 'SOLAR PROXY';
    } else {
      this.telTiles.textContent =
        tel.visibleTiles > 0 ? `TILES ${tel.visibleTiles} (z${tel.maxZoom})` : 'SPACE PROXY';
    }
    this.telFps.textContent = `${tel.fps} FPS`;

    this.flightBadge.classList.toggle('hidden', !tel.isFlying);
  }
}
