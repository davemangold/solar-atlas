# Solar Atlas — Multi-Planetary 3D Solar System Explorer

A single-binary Go + Three.js (standard JavaScript) web application featuring seamless interplanetary flight across a compressed heliocentric Solar System of **25 celestial bodies** — the radiant procedural **Sun**, all **8 planets**, **2 dwarf planets** (Ceres, Pluto), **11 prominent moons**, and **3 famous comets** — powered by real NASA/USGS/ESA surface imagery, 3D global elevation models, planetary ring systems, and J2000 Keplerian orbital physics. All frontend code, vendored Three.js modules, 7 global Terrarium DEMs, and 11 global planetary/ring maps are compiled directly into one static binary.

## Architecture Highlights

1. **Single-Binary Go Server (`cmd/solaratlas/`, `internal/server/`, `web/embed.go`)**
   - Pure-Go (`CGO_ENABLED=0`) HTTP server embedding `web/static/` via `go:embed`, exposing `GET /api/health` with build metadata, security headers, and graceful shutdown.

2. **Full 25-Body Heliocentric Scale & J2000 Orbital Physics (`web/static/src/config/bodies.js`, `web/static/src/math/orbits.js`)**
   - True-to-life radii in Float64 meters (from `2.1 km` Comet 67P and `11.3 km` Phobos up to `69,911 km` Jupiter) with compressed non-overlapping interplanetary corridors and realistic J2000 inclinations, eccentricities, obliquities, retrograde spins (Venus, Uranus `97.77°`, Pluto), retrograde orbits (Triton `156.89°`, 1P/Halley `162.26°`), ring-plane-aligned moon orbits, and tidal locking.
   - **Live Physics Playback:** Play/pause orbital & rotational physics at an accelerated `1×` baseline (**10 s** per Earth rotation, **3600 s** per Earth orbit) with a logarithmic speed control spanning **`0.01×` (100× slower)** to **`100×` (100× faster)** (Sun stays rotationally fixed during playback).
   - **System View:** Dedicated heliocentric overview preset (`System`, to the left of `Sun`) with five quick vantage angles (*Full System*, *Inner Planets*, *Outer Giants*, *Top-Down North*, *Edge-On Planes*), glowing beacons, uncluttered zoom-aware clickable labels, and collision-free ecliptic-level flights (keeping the average solar plane horizontal on default arrivals and routing cleanly around all 25 bodies, Sun corona, and planetary rings).

3. **Two-Pass Pipeline, Radiant Sun, 3D Planetary Rings & Dynamic Comets (`web/static/src/engine/`)**
   - **Flyable Sun (`SunRenderer.js`):** Fast texture-backed 3D noise boiling photosphere (Photosphere, H-Alpha Chromosphere, SDO 171 Å EUV), distance-invariant volumetric corona, 3D magnetic prominence loops, and starlight halo glare.
   - **3D Planetary Rings (`RingRenderer.js`):** Real Cassini radial-alpha rings for **Saturn** and procedural icy rings for **Uranus** and **Neptune** with analytical planet-on-ring shadow casting in both Pass 1 and Pass 2.
   - **Dynamic Comets (`CometRenderer.js`):** Sculpted irregular 3D nuclei (**1P/Halley**, bilobed Rosetta **67P/C–G**, rugged **C/1995 O1 Hale–Bopp**) with insolation-scaled glowing comae, strictly anti-sunward cyan ion tails, and orbital-velocity-swept golden dust tails.
   - **Pass 1 (`SpaceScene`) -> Clear Depth -> Pass 2 (`LocalScene`):** Floating-origin wide-field Solar System (`160M km` far clip) seamlessly transitioning into tight-clipping high-res local globes, rings, or comet nuclei.

4. **Spherical Quadtree Terrain, Streaming 3D City Buildings & Real Planetary Data (`web/static/src/terrain/`, `web/static/assets/`)**
   - Supports live **Web Mercator (`EPSG:3857`, up to `z17` on Earth)** tiles, live **NASA Solar System Treks Equirectangular (`EPSG:4326`)** WMTS tiles, and embedded 2:1 global maps sliced on demand, with Float64-derived RTC tile meshes and proportional edge skirts.
   - **Open Streaming 3D City Data (Tokyo 23 Wards):** `City3DTilesLayer.js` lazily streams official **MLIT Project PLATEAU** (2025 textured LOD2 OGC 3D Tiles, Draco-compressed `.b3dm` with 3-tier adaptive decode-time WebP downscaling, `140 MB` / `68`-tile GPU budget, and deterministic `ImageBitmap` disposal) directly onto Earth's globe with Float64 WGS84-to-spherical ENU alignment, `250 m` street-level zoom, four Tokyo landmarks (*Shinjuku*, *Shibuya*, *Tokyo Tower*, *Tokyo Skytree*), and a **3D Buildings** HUD toggle.
   - **3D Terrain DEMs (8 worlds):** Earth (live AWS Terrarium tiles) plus 7 embedded global NASA PDS / USGS Terrarium DEMs: **Mercury** (MESSENGER), **Venus** (Magellan), **Moon** (LRO LOLA), **Mars** (MGS MOLA), **Phobos** (ESA/USGS HRSC), **Ceres** (Dawn HAMO), and **Pluto** (New Horizons).
   - **True Surface Imagery (21 solid/gaseous worlds):** Live NASA Trek mosaics for Mercury, Venus, Moon, Mars, Phobos, Ceres, Io, Europa, Ganymede, Enceladus, Titan, and Iapetus; ESRI / Sentinel-2 for Earth; embedded NASA/JPL/USGS & Solar System Scope (CC BY 4.0) global maps for Venus clouds, Ceres, Jupiter, Callisto, Saturn + rings, Uranus, Titania, Neptune, Triton, and Pluto.

5. **Decoupled Two-Tier HUD (`web/static/src/hud/HudController.js`)**
   - Primary bar (`System` | `Sun` | `Mercury`..`Pluto` | `Comets`) plus a contextual sub-bar displaying the active planet's moons or the comets roster, surface landmarks, layer/spectrum switcher, and live telemetry.

## Quick Start

Three.js r172 (`three.module.min.js`, `GLTFLoader.js`, `DRACOLoader.js`, and the Draco WASM decoder) is vendored locally under `web/static/vendor/`, so no Node/npm install or frontend bundler is required. Build and run the single-binary Go server:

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

- **Left-drag:** Orbit / pan across a body, Sun, or Solar System (in System View)
- **Right-drag** (or **Shift/Ctrl + Drag**): Tilt toward horizon & rotate heading
- **Scroll wheel:** Smooth exponential zoom from surface ridges out to full Solar System scale
- **Double-click:** Zoom smoothly into a surface spot
- **Click any body, beacon, or label:** Seamless flight (intercepts moving worlds)
- **`0` (or `S` / `G`):** Jump to **System** overview
- **`1`–`9`:** Fly directly to Sun (`1`) and Mercury–Neptune (`2`–`9`); **`C`:** Fly to Comets
- **`Space`:** Play / Pause orbital & rotational physics
- **`[` / `]`:** Halve / double simulation speed (`0.01×` – `100×`)
- **`R`:** Reset view on the active body or System overview

## Data Sources & Attribution

- Imagery & DEMs from **NASA Solar System Treks**, **USGS Astrogeology Science Center**, **NASA PDS / JPL**, **ESA Mars Express & Rosetta**, **ESRI World Imagery**, **EOX Sentinel-2 Cloudless**, and **AWS Terrain Tiles**.
- **Tokyo 23 Wards** 3D textured city buildings streamed from **MLIT Project PLATEAU** (2025 LOD2 OGC 3D Tiles), licensed under **CC BY 4.0** (https://www.mlit.go.jp/plateau/).
- Embedded Venus cloud, Saturn, Saturn rings, Uranus, and Neptune maps include textures by **Solar System Scope** licensed under **CC BY 4.0** (https://www.solarsystemscope.com/textures/).

## Documentation

- [Solar System Scale, Catalog & Orbital Mechanics](docs/solar-system.md) — Full 25-body scale table, J2000 orbital parameters, rings/comets shaders, and data sources.
