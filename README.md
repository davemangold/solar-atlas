# Solar Atlas — Multi-Planetary 3D Mapping App

A single-binary Go + Three.js (standard JavaScript) web application demonstrating seamless interplanetary flight with streaming multi-LOD imagery and 3D terrain elevation across **Earth**, **Moon**, and **Mars**. All frontend code, vendored Three.js modules, and global Moon/Mars DEM assets are compiled directly into one static binary.

## Architecture Highlights

1. **Single-Binary Go Server (`cmd/solaratlas/`, `internal/server/`, `web/embed.go`)**
   - Pure-Go (`CGO_ENABLED=0`) HTTP server embedding `web/static/` via `go:embed`, exposing `GET /api/health` with build metadata, security headers, and graceful shutdown.

2. **Float64 Floating Origin + Compressed Solar System (`web/static/src/config/bodies.js`, `web/static/src/math/float64.js`)**
   - Planetary radii are true-to-life (Earth `6,371 km`, Moon `1,737 km`, Mars `3,390 km`), while interplanetary spacing is compressed (~6–16 Earth radii) so neighboring worlds stay visible in the sky and flight takes 3–4 seconds.
   - All planetary and camera coordinates are tracked in JS `Float64`, anchoring `(0, 0, 0)` to the active planet with an atomic mid-flight origin swap.

3. **Two-Pass Rendering Pipeline (`web/static/src/engine/MultiPlanetEngine.js`, `web/static/src/engine/SpaceScene.js`)**
   - **Pass 1 (Space Scene):** Starfield, Sun corona, guide arcs, and lightweight distant proxy spheres (textured dynamically from the same live root imagery tiles as Pass 2 for an invisible seam).
   - **Clear Depth Buffer**
   - **Pass 2 (Local Planet Scene):** High-res quadtree imagery + displaced 3D terrain meshes for *only* the active planet, using tight altitude-adaptive near/far clipping planes. A readiness gate keeps Pass 1's proxy visible until Pass 2's root tiles finish loading.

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

- **Left-drag:** Orbit / pan across planetary surface
- **Right-drag** (or **Shift/Ctrl + Drag**): Tilt toward horizon & rotate heading
- **Scroll wheel:** Smooth exponential zoom from surface ridges out to interplanetary space
- **Double-click:** Zoom smoothly into a surface spot
- **Click a distant planet in the sky** (or press `1` Earth, `2` Moon, `3` Mars): Seamless interplanetary flight
- **`R`:** Reset orbital view on the active planet
