# Solar Atlas — Multi-Planetary 3D Mapping App

A single-binary Go + Three.js (standard JavaScript) web application demonstrating seamless interplanetary flight across a compressed heliocentric solar system with a radiant procedural **Sun**, realistic inclined Keplerian orbital planes, and streaming multi-LOD imagery and 3D terrain elevation across **Earth**, **Moon**, and **Mars**. All frontend code, vendored Three.js modules, and global Moon/Mars DEM assets are compiled directly into one static binary.

## Architecture Highlights

1. **Single-Binary Go Server (`cmd/solaratlas/`, `internal/server/`, `web/embed.go`)**
   - Pure-Go (`CGO_ENABLED=0`) HTTP server embedding `web/static/` via `go:embed`, exposing `GET /api/health` with build metadata, security headers, and graceful shutdown.

2. **Heliocentric Float64 Orbits, Axial Rotation & System View (`web/static/src/config/bodies.js`, `web/static/src/math/orbits.js`, `web/static/src/math/float64.js`)**
   - Planetary and lunar radii are true-to-life (Earth `6,371 km`, Moon `1,737 km`, Mars `3,390 km`), while the Sun (`82,000 km`) and interplanetary orbital corridors are scaled down for snappy flight with reserved non-overlapping room for Mercury, Venus, gas/ice giants, and major moons (see [docs/solar-system.md](docs/solar-system.md)).
   - Bodies sit on realistic J2000 inclined Keplerian orbital planes (Earth `0.00°`, Moon `5.145°` around Earth, Mars `1.85°`); planets and moons rotate on realistically tilted axes (Earth `23.44°`, Mars `25.19°`, Moon `1.54°` tidally locked to Earth) while the Sun remains rotationally fixed during playback.
   - **Live Physics Playback:** Play/pause orbital & rotational physics at an accelerated `1×` baseline (**10 s** per Earth rotation, **3600 s** per Earth orbit) with a logarithmic speed control spanning **`0.01×` (100× slower)** to **`100×` (100× faster)**.
   - **System View:** Dedicated heliocentric overview preset (`System`, to the left of `Sun`) with quick vantage angles (*Oblique Ecliptic*, *Top-Down North*, *Edge-On Planes*, *Inner System*), glowing distant beacons, 60fps clickable body labels, and moving-target flights.

3. **Radiant Procedural Sun & Two-Pass Pipeline (`web/static/src/engine/SunRenderer.js`, `MultiPlanetEngine.js`, `SpaceScene.js`)**
   - **Flyable Sun (`SunRenderer.js`):** Animated boiling photosphere powered by a fast texture-backed 3D noise shader (with Photosphere, H-Alpha Chromosphere, and SDO 171 Å EUV views), distance-invariant volumetric coronal streamers, 3D magnetic prominence loops, and starlight halo glare.
   - **Pass 1 (Space Scene):** Starfield, heliocentric zero-decay `PointLight` at the Sun, parent-anchored 3D Keplerian orbital paths, radiant Sun body, and lightweight distant proxy spheres textured dynamically from the same live root imagery tiles as Pass 2.
   - **Clear Depth Buffer**
   - **Pass 2 (Local Body Scene):** High-res quadtree imagery + displaced 3D terrain meshes (or full-detail procedural Sun) for *only* the active body, using tight altitude-adaptive near/far clipping planes and a readiness gate.

4. **Spherical Quadtree Terrain & Open Data (`web/static/src/terrain/`, `web/static/src/math/elevation.js`)**
   - Supports both **Web Mercator (`EPSG:3857`)** for Earth and **Equirectangular (`EPSG:4326`)** for Moon and Mars.
   - Relative-To-Center (RTC) tile vertices + downward edge skirts eliminate LOD T-junction cracks and float32 jitter.
   - **Earth:** ESRI World Imagery / EOX Sentinel-2 + AWS Terrarium RGB DEM elevation tiles.
   - **Moon:** NASA Moon Trek LRO WAC imagery + NASA PDS LRO LOLA global laser altimetry DEM (`web/static/assets/moon_lola_dem.png`).
   - **Mars:** NASA Mars Trek Viking Color Mosaic + NASA PDS MGS MOLA global laser altimetry DEM (`web/static/assets/mars_mola_dem.png`).

5. **Decoupled Minimal HUD (`web/static/src/hud/HudController.js`)**
   - Communicates exclusively through `MultiPlanetEngine`'s public methods and throttled (~10 Hz) telemetry callbacks.

## Quick Start

Three.js r172 is vendored locally under `web/static/vendor/`, so no Node/npm install or frontend bundler is required. Build and run the single-binary Go server:

```bash
# Run vet & tests
./build/test.sh

# Vet, test, and build static single binary -> ./bin/solaratlas
./build/build.sh

# Fast local rebuild without re-running tests
./build/build.sh --skip-tests

# Run locally (serves 0.0.0.0:8080; override with -addr or SOLARATLAS_ADDR)
./bin/solaratlas
```

Then open [http://localhost:8080](http://localhost:8080).

CLI flags:
- `-addr` (env `SOLARATLAS_ADDR`, default `0.0.0.0:8080`) — HTTP listen address
- `-version` — Print embedded version, commit SHA, and build timestamp and exit

## Controls

- **Left-drag:** Orbit / pan across planetary surface, Sun, or Solar System (in System View)
- **Right-drag** (or **Shift/Ctrl + Drag**): Tilt toward horizon & rotate heading
- **Scroll wheel:** Smooth exponential zoom from surface ridges out to solar-system orbital scale
- **Double-click:** Zoom smoothly into a surface spot
- **Click any body, beacon, or label** (or press `1` Sun, `2` Earth, `3` Moon, `4` Mars): Seamless flight (intercepts moving planets)
- **`0` (or `S` / `G`):** Jump to **System** overview
- **`Space`:** Play / Pause orbital & rotational physics
- **`[` / `]`:** Halve / double simulation speed (`0.01×` – `100×`)
- **`R`:** Reset view on the active body or System overview

## Documentation

- [Solar System Scale & Orbital Mechanics](docs/solar-system.md) — Heliocentric J2000 orbital planes, reserved full-system orbital slots, radiant Sun shaders, and live-orbit roadmap.
