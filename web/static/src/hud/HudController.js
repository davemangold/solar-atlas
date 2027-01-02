import { BASE_EARTH_ORBIT_SECONDS, BASE_EARTH_ROTATION_SECONDS } from '../math/orbits.js';

function formatSpeed(speed) {
  if (Math.abs(speed - 1) < 0.005) return '1×';
  if (speed < 0.1) return `${speed.toFixed(2)}×`;
  if (speed < 1) return `${speed.toFixed(2)}×`;
  if (speed < 10) return `${speed.toFixed(1)}×`;
  return `${Math.round(speed)}×`;
}

function formatDurationShort(sec) {
  if (sec < 1) return `${sec.toFixed(2)}s`;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const mins = sec / 60;
  if (mins < 60) return `${mins < 10 ? mins.toFixed(1) : Math.round(mins)}m`;
  const hrs = mins / 60;
  return `${hrs < 10 ? hrs.toFixed(1) : Math.round(hrs)}h`;
}

/**
 * Minimal, fully decoupled HUD controller.
 * Talks exclusively to MultiPlanetEngine's public API and telemetry streams.
 */
export class HudController {
  /**
   * @param {import('../engine/MultiPlanetEngine.js').MultiPlanetEngine} engine
   */
  constructor(engine) {
    this.engine = engine;

    this.spaceLabelsEl = document.getElementById('space-labels');
    this.planetBar = document.getElementById('planet-bar');
    this.satelliteBar = document.getElementById('satellite-bar');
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
    this.layerGroup = document.getElementById('layer-group');
    this.layerLabel = document.getElementById('layer-label');
    this.layerSelect = /** @type {HTMLSelectElement} */ (document.getElementById('layer-select'));
    this.orbitsToggle = /** @type {HTMLInputElement} */ (document.getElementById('orbits-toggle'));
    this.wireframeToggle = /** @type {HTMLInputElement} */ (
      document.getElementById('wireframe-toggle')
    );
    this.buildingsToggleLabel = document.getElementById('buildings-toggle-label');
    this.buildingsToggle = /** @type {HTMLInputElement} */ (
      document.getElementById('buildings-toggle')
    );

    this.playToggle = /** @type {HTMLButtonElement} */ (document.getElementById('play-toggle'));
    this.playIcon = document.getElementById('play-icon');
    this.playLabel = document.getElementById('play-label');
    this.speedSlider = /** @type {HTMLInputElement} */ (document.getElementById('speed-slider'));
    this.speedReset = /** @type {HTMLButtonElement} */ (document.getElementById('speed-reset'));
    this.simRates = document.getElementById('sim-rates');
    this.simClock = document.getElementById('sim-clock');

    this.telBody = document.getElementById('tel-body');
    this.telCoords = document.getElementById('tel-coords');
    this.telAlt = document.getElementById('tel-alt');
    this.telTiles = document.getElementById('tel-tiles');
    this.telFps = document.getElementById('tel-fps');

    /** @type {Map<string, HTMLButtonElement>} */
    this.presetButtons = new Map();
    /** @type {Map<string, HTMLButtonElement>} */
    this.spaceLabelButtons = new Map();
    /** @type {Map<string, any[]>} */
    this.moonsByParent = new Map();
    /** @type {any[]} */
    this.comets = [];
    this._indexCatalog();

    this._buildPresetButtons();
    this._buildSpaceLabels();
    this._bindControls();
    this._syncViewUI(engine.getViewMode(), engine.getActiveBody().id);
    this._syncSimUI(engine.getSimState());

    engine.onViewChange((mode, bodyId) => this._syncViewUI(mode, bodyId));
    engine.onSimStateChange((state) => this._syncSimUI(state));
    engine.onTelemetry((tel) => this._renderTelemetry(tel));
    engine.onProjectedBodies((labels) => this._renderSpaceLabels(labels));
  }

  _indexCatalog() {
    this.moonsByParent.clear();
    this.comets = [];
    for (const body of this.engine.getBodies()) {
      if (body.type === 'moon' && body.orbit?.parentId) {
        const pid = body.orbit.parentId;
        if (!this.moonsByParent.has(pid)) {
          this.moonsByParent.set(pid, []);
        }
        this.moonsByParent.get(pid).push(body);
      } else if (body.type === 'comet') {
        this.comets.push(body);
      }
    }
  }

  _buildPresetButtons() {
    this.planetBar.innerHTML = '';
    this.presetButtons.clear();

    const addSep = () => {
      const sep = document.createElement('span');
      sep.className = 'pill-sep';
      sep.setAttribute('aria-hidden', 'true');
      this.planetBar.appendChild(sep);
    };

    // System overview preset placed to the left of Sun
    const systemView = this.engine.getSystemViewConfig();
    const sysBtn = document.createElement('button');
    sysBtn.type = 'button';
    sysBtn.className = 'pill-btn';
    sysBtn.dataset.bodyId = systemView.id;
    sysBtn.dataset.bodyType = 'overview';
    sysBtn.title = 'Solar System overview (0 or G)';

    const sysSwatch = document.createElement('span');
    sysSwatch.className = 'pill-swatch';

    const sysLabel = document.createElement('span');
    sysLabel.textContent = systemView.name;

    sysBtn.appendChild(sysSwatch);
    sysBtn.appendChild(sysLabel);
    sysBtn.addEventListener('click', () => {
      this.engine.flyToSystem();
    });

    this.planetBar.appendChild(sysBtn);
    this.presetButtons.set(systemView.id, sysBtn);

    addSep();

    // Primary bodies: Sun, 8 Planets, Dwarf Worlds (Ceres, Pluto)
    for (const body of this.engine.getBodies()) {
      if (body.type === 'moon' || body.type === 'comet') continue;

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
      this.presetButtons.set(body.id, btn);

      if (body.type === 'star') {
        addSep();
      }
    }

    // Comets group pill -> flies to 1P/Halley and reveals all prominent comets in sub-bar
    if (this.comets.length > 0) {
      addSep();
      const cometBtn = document.createElement('button');
      cometBtn.type = 'button';
      cometBtn.className = 'pill-btn';
      cometBtn.dataset.bodyId = 'comets';
      cometBtn.dataset.bodyType = 'comet';
      cometBtn.title = 'Prominent Solar System Comets (C)';

      const swatch = document.createElement('span');
      swatch.className = 'pill-swatch';
      swatch.style.background = '#7ce2ff';

      const label = document.createElement('span');
      label.textContent = 'Comets';

      cometBtn.appendChild(swatch);
      cometBtn.appendChild(label);
      cometBtn.addEventListener('click', () => {
        const cur = this.engine.getActiveBody();
        if (this.engine.getViewMode() === 'body' && cur.type === 'comet') {
          this.engine.flyToBody(cur.id);
        } else {
          this.engine.flyToBody(this.comets[0].id);
        }
      });

      this.planetBar.appendChild(cometBtn);
      this.presetButtons.set('comets', cometBtn);
    }
  }

  _buildSpaceLabels() {
    if (!this.spaceLabelsEl) return;
    this.spaceLabelsEl.innerHTML = '';
    for (const body of this.engine.getBodies()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'space-label hidden';
      btn.dataset.bodyType = body.type;

      const dot = document.createElement('span');
      dot.className = 'space-label-dot';
      dot.style.background = body.swatch;

      const text = document.createElement('span');
      text.textContent = body.name.toUpperCase();

      btn.appendChild(dot);
      btn.appendChild(text);
      btn.addEventListener('click', () => {
        this.engine.flyToBody(body.id);
      });

      this.spaceLabelsEl.appendChild(btn);
      this.spaceLabelButtons.set(body.id, btn);
    }
  }

  _renderSpaceLabels(projected) {
    if (!this.spaceLabelsEl) return;
    if (!projected || projected.length === 0) {
      for (const btn of this.spaceLabelButtons.values()) {
        btn.classList.add('hidden');
      }
      return;
    }

    const byId = new Map();
    for (const p of projected) {
      byId.set(p.id, p);
    }

    for (const item of projected) {
      const btn = this.spaceLabelButtons.get(item.id);
      if (!btn) continue;
      if (!item.visible) {
        btn.classList.add('hidden');
        continue;
      }

      // Suppress overlapping moon labels until the user zooms in enough to distinguish them
      if (item.type === 'moon' && item.parentId) {
        const parent = byId.get(item.parentId);
        if (parent && parent.visible) {
          const screenDist = Math.hypot(item.x - parent.x, item.y - parent.y);
          if (screenDist < 34) {
            btn.classList.add('hidden');
            continue;
          }
        }
      }

      let ox = 13;
      let oy = -11;
      if (item.id === 'sun') {
        ox = 22;
        oy = -20;
      } else if (item.type === 'moon') {
        ox = 10;
        oy = 8;
      }

      btn.classList.remove('hidden');
      btn.style.transform = `translate3d(${Math.round(item.x + ox)}px, ${Math.round(item.y + oy)}px, 0)`;
    }
  }

  _renderSatelliteBar(caption, items, activeId) {
    if (!this.satelliteBar) return;
    if (!items || items.length === 0) {
      this.satelliteBar.innerHTML = '';
      this.satelliteBar.classList.add('hidden');
      return;
    }

    this.satelliteBar.innerHTML = '';
    this.satelliteBar.classList.remove('hidden');

    const cap = document.createElement('span');
    cap.className = 'bar-caption';
    cap.textContent = caption;
    this.satelliteBar.appendChild(cap);

    for (const body of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-btn sub-pill';
      btn.dataset.bodyId = body.id;
      btn.dataset.bodyType = body.type;
      btn.classList.toggle('active', body.id === activeId);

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

      this.satelliteBar.appendChild(btn);
    }
  }

  _syncViewUI(viewMode, bodyId) {
    const isSystemView = viewMode === 'system';
    const body = this.engine.getActiveBody();
    const activePresetId = isSystemView
      ? this.engine.getSystemViewConfig().id
      : body.type === 'comet'
      ? 'comets'
      : bodyId;
    const parentHighlightId =
      !isSystemView && body.type === 'moon' ? body.orbit?.parentId || null : null;

    for (const [id, btn] of this.presetButtons) {
      btn.classList.toggle('active', id === activePresetId);
      btn.classList.toggle('parent-active', id === parentHighlightId);
    }

    if (isSystemView) {
      this._renderSatelliteBar('', [], null);
      if (this.exaggerationGroup) this.exaggerationGroup.classList.add('disabled');
      this.exaggerationSlider.disabled = true;
      if (this.buildingsToggleLabel) this.buildingsToggleLabel.classList.add('disabled');
      if (this.buildingsToggle) this.buildingsToggle.disabled = true;
      if (this.layerGroup) this.layerGroup.classList.add('disabled');
      this.layerSelect.disabled = true;
      if (this.layerLabel) this.layerLabel.textContent = 'Surface Layer';
      this.layerSelect.innerHTML = '<option>Solar System Overview</option>';

      this.landmarkBar.innerHTML = '';
      for (const v of this.engine.getSystemViewConfig().vantages) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'landmark-btn';
        btn.textContent = v.name;
        btn.addEventListener('click', () => {
          this.engine.flyToSystem(v);
        });
        this.landmarkBar.appendChild(btn);
      }
      return;
    }

    // Contextual secondary bar: moons of the active planetary system, or comets roster
    if (body.type === 'comet') {
      this._renderSatelliteBar('COMETS', this.comets, body.id);
    } else {
      const systemPlanetId = body.type === 'moon' ? body.orbit?.parentId : body.id;
      const moons = systemPlanetId ? this.moonsByParent.get(systemPlanetId) || [] : [];
      if (moons.length > 0) {
        const parentBody = this.engine.getBodies().find((b) => b.id === systemPlanetId);
        const cap = parentBody ? `${parentBody.name.toUpperCase()} MOONS` : 'MOONS';
        this._renderSatelliteBar(cap, moons, body.id);
      } else {
        this._renderSatelliteBar('', [], null);
      }
    }

    const globe = this.engine.getActiveGlobe();
    const hasDem = Boolean(body.dem);
    const has3DBuildings = this.engine.has3DBuildings(body.id);

    if (this.exaggerationGroup) {
      this.exaggerationGroup.classList.toggle('disabled', !hasDem);
    }
    this.exaggerationSlider.disabled = !hasDem;

    if (this.buildingsToggleLabel) {
      this.buildingsToggleLabel.classList.toggle('disabled', !has3DBuildings);
    }
    if (this.buildingsToggle) {
      this.buildingsToggle.disabled = !has3DBuildings;
    }

    if (this.layerGroup) {
      this.layerGroup.classList.remove('disabled');
    }
    this.layerSelect.disabled = false;

    if (this.layerLabel) {
      this.layerLabel.textContent =
        body.type === 'star'
          ? 'Solar Spectrum'
          : body.type === 'comet'
          ? 'Comet View'
          : 'Surface Layer';
    }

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

    this.layerSelect.innerHTML = '';
    body.imageryLayers.forEach((layer, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = layer.label;
      if (idx === globe.imageryLayerIndex) opt.selected = true;
      this.layerSelect.appendChild(opt);
    });
  }

  _syncSimUI(state) {
    this.playToggle.classList.toggle('playing', state.playing);
    this.playIcon.textContent = state.playing ? '⏸' : '▶';
    this.playLabel.textContent = state.playing ? 'Pause' : 'Play';

    const logVal = Math.log10(Math.max(0.01, Math.min(100, state.speed)));
    if (document.activeElement !== this.speedSlider) {
      this.speedSlider.value = logVal.toFixed(2);
    }

    this.speedReset.textContent = formatSpeed(state.speed);
    const rotSec = BASE_EARTH_ROTATION_SECONDS / state.speed;
    const orbSec = BASE_EARTH_ORBIT_SECONDS / state.speed;
    this.simRates.textContent = `Earth rot ${formatDurationShort(rotSec)} · orbit ${formatDurationShort(orbSec)}`;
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

    if (this.buildingsToggle) {
      this.buildingsToggle.addEventListener('change', () => {
        this.engine.setBuildingsVisible(this.buildingsToggle.checked);
      });
    }

    // Physics Play / Pause & logarithmic 0.01x .. 100x speed controls
    this.playToggle.addEventListener('click', () => {
      this.engine.togglePlay();
    });

    this.speedSlider.addEventListener('input', () => {
      let exp = parseFloat(this.speedSlider.value);
      // Gentle magnetic detent right at 1x (exp == 0)
      if (Math.abs(exp) < 0.035) {
        exp = 0;
        this.speedSlider.value = '0';
      }
      const speed = Math.pow(10, exp);
      this.engine.setSimSpeed(speed);
    });

    this.speedReset.addEventListener('click', () => {
      this.speedSlider.value = '0';
      this.engine.setSimSpeed(1.0);
    });

    // Keyboard shortcuts: 0/S/G System, 1=Sun, 2-9=Mercury..Neptune, C=Comets, Space=Play, [/]=Speed, R=Reset
    const quickKeys = [
      'sun',
      'mercury',
      'venus',
      'earth',
      'mars',
      'jupiter',
      'saturn',
      'uranus',
      'neptune',
    ];
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;

      if (e.code === 'Space') {
        e.preventDefault();
        if (document.activeElement instanceof HTMLButtonElement) {
          document.activeElement.blur();
        }
        this.engine.togglePlay();
        return;
      }
      if (e.key === '0' || e.key === 's' || e.key === 'S' || e.key === 'g' || e.key === 'G') {
        this.engine.flyToSystem();
        return;
      }
      if (e.key === 'c' || e.key === 'C') {
        if (this.comets.length > 0) {
          this.engine.flyToBody(this.comets[0].id);
        }
        return;
      }
      if (e.key === '[') {
        this.engine.setSimSpeed(this.engine.getSimState().speed / 2);
        return;
      }
      if (e.key === ']') {
        this.engine.setSimSpeed(this.engine.getSimState().speed * 2);
        return;
      }

      const idx = parseInt(e.key, 10) - 1;
      if (!Number.isNaN(idx) && idx >= 0 && idx < quickKeys.length) {
        this.engine.flyToBody(quickKeys[idx]);
      } else if (e.key === 'r' || e.key === 'R') {
        if (this.engine.getViewMode() === 'system') {
          this.engine.flyToSystem();
        } else {
          this.engine.flyToBody(this.engine.getActiveBody().id);
        }
      }
    });
  }

  _renderTelemetry(tel) {
    this.telBody.textContent = tel.bodyName.toUpperCase();

    const latHem = tel.latDeg >= 0 ? 'N' : 'S';
    const lonHem = tel.lonDeg >= 0 ? 'E' : 'W';
    this.telCoords.textContent = `${Math.abs(tel.latDeg).toFixed(2)}°${latHem}, ${Math.abs(tel.lonDeg).toFixed(2)}°${lonHem}`;

    const distLabel = tel.viewMode === 'system' ? 'DIST' : 'ALT';
    if (tel.altitudeMeters >= 1_000_000_000) {
      this.telAlt.textContent = `${distLabel} ${(tel.altitudeMeters / 1_000_000_000).toFixed(2)}M km`;
    } else if (tel.altitudeMeters >= 100_000) {
      this.telAlt.textContent = `${distLabel} ${Math.round(tel.altitudeMeters / 1000).toLocaleString()} km`;
    } else if (tel.altitudeMeters >= 10_000) {
      this.telAlt.textContent = `${distLabel} ${(tel.altitudeMeters / 1000).toFixed(1)} km`;
    } else {
      this.telAlt.textContent = `${distLabel} ${Math.round(tel.altitudeMeters).toLocaleString()} m`;
    }

    if (tel.viewMode === 'system') {
      this.telTiles.textContent = tel.simPlaying ? 'ORBITING LIVE' : 'SYSTEM OVERVIEW';
    } else if (tel.bodyType === 'star') {
      this.telTiles.textContent = 'SOLAR PLASMA';
    } else if (tel.bodyType === 'comet') {
      this.telTiles.textContent = tel.localReady ? 'COMET NUCLEUS' : 'COMET COMA';
    } else {
      const citySuffix = tel.cityTiles > 0 ? ` · 3D ${tel.cityTiles}` : '';
      this.telTiles.textContent =
        tel.visibleTiles > 0
          ? `TILES ${tel.visibleTiles} (z${tel.maxZoom})${citySuffix}`
          : 'SPACE PROXY';
    }
    this.telFps.textContent = `${tel.fps} FPS`;

    // Update elapsed simulation day clock
    const d = tel.simOrbitDays || 0;
    if (d >= 365.256) {
      const years = Math.floor(d / 365.256);
      const remDays = d - years * 365.256;
      this.simClock.textContent = `Y${years} D${remDays.toFixed(0).padStart(3, '0')}`;
    } else {
      this.simClock.textContent = `DAY ${d.toFixed(1)}`;
    }

    this.flightBadge.classList.toggle('hidden', !tel.isFlying);
  }
}
