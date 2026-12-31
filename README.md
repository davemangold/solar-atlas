# Solar Atlas — Multi-Planetary 3D Mapping Prototype

A zero-auth, zero-build-step Three.js prototype demonstrating seamless interplanetary flight with streaming multi-LOD imagery and 3D terrain elevation across **Earth**, **Moon**, and **Mars**.

## Architecture Highlights

1. **Float64 Floating Origin + Compressed Solar System (`src/config/bodies.js`, `src/math/float64.js`)**
   - Planetary radii are true-to-life (Earth `6,371 km`, Moon `1,737 km`, Mars `3,390 km`), while interplanetary spacing is compressed (~6–16 Earth radii) so neighboring worlds stay visible in the sky and flight takes 3–4 seconds.
   - All planetary and camera coordinates are tracked in JS `Float64`, anchoring `(0, 0, 0)` to the active planet with an atomic mid-flight origin swap.

2. **Two-Pass Rendering Pipeline (`src/engine/MultiPlanetEngine.js`, `src/engine/SpaceScene.js`)**
   - **Pass 1 (Space Scene):** Starfield, Sun corona, guide arcs, and lightweight distant proxy spheres (textured dynamically from the same live root imagery tiles as Pass 2 for an invisible seam).
   - **Clear Depth Buffer**
   - **Pass 2 (Local Planet Scene):** High-res quadtree imagery + displaced 3D terrain meshes for *only* the active planet, using tight altitude-adaptive near/far clipping planes. A readiness gate keeps Pass 1's proxy visible until Pass 2's root tiles finish loading.

3. **Spherical Quadtree Terrain & Open Data (`src/terrain/`, `src/math/elevation.js`)**
   - Supports both **Web Mercator (`EPSG:3857`)** for Earth and **Equirectangular (`EPSG:4326`)** for Moon and Mars.
   - Relative-To-Center (RTC) tile vertices + downward edge skirts eliminate LOD T-junction cracks and float32 jitter.
   - **Earth:** ESRI World Imagery / EOX Sentinel-2 + AWS Terrarium RGB DEM elevation tiles.
   - **Moon:** NASA Moon Trek LRO WAC imagery + NASA PDS LRO LOLA global laser altimetry DEM (`assets/moon_lola_dem.png`).
   - **Mars:** NASA Mars Trek Viking Color Mosaic + NASA PDS MGS MOLA global laser altimetry DEM (`assets/mars_mola_dem.png`).

4. **Decoupled Minimal HUD (`src/hud/HudController.js`)**
   - Communicates exclusively through `MultiPlanetEngine`'s public methods and throttled (~10 Hz) telemetry callbacks.

## Running Locally

Three.js r172 is vendored locally under `vendor/`, so no Node/npm install is required—just serve from the repository root with Python 3:

```bash
python3 -m http.server 8080
```

Then open [http://localhost:8080](http://localhost:8080).

## Controls

- **Left-drag:** Orbit / pan across planetary surface
- **Right-drag** (or **Shift/Ctrl + Drag**): Tilt toward horizon & rotate heading
- **Scroll wheel:** Smooth exponential zoom from surface ridges out to interplanetary space
- **Double-click:** Zoom smoothly into a surface spot
- **Click a distant planet in the sky** (or press `1` Earth, `2` Moon, `3` Mars): Seamless interplanetary flight
- **`R`:** Reset orbital view on the active planet
