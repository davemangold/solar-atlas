# AGENTS.md

Living guidance for agents working in `solar-atlas`. Keep entries concise; additional sections may be added over time as the workspace grows.

## Start Here

Orientation for this workspace—repository layout, active projects, key files, and common commands.

- **Active Project**: Solar Atlas — a single-binary Go + Three.js (standard JavaScript) multi-planetary 3D solar system explorer spanning 25 celestial bodies (Sun, all 8 planets, Ceres, Pluto, 11 prominent moons, and 3 famous comets) with realistic inclined J2000 Keplerian orbits, planetary rings, dynamic comet tails, live orbital/rotational physics playback, and real NASA/USGS/ESA imagery and 3D terrain elevation models.
- **Key Files**:
  - `cmd/solaratlas/main.go` — Server entry point (CLI flags `-addr`, `-version`; `SOLARATLAS_ADDR` env override; graceful shutdown; prints local and LAN URLs).
  - `internal/server/{server.go,server_test.go}` — Embedded static file server, security headers, `GET /api/health`, JSON `/api/` 404 catch-all, and HTTP unit tests covering JS modules, DEMs, and planetary/ring textures.
  - `web/embed.go` & `web/static/` — Embedded frontend bundle (`go:embed static`), containing:
    - `web/static/{index.html,styles/main.css,src/main.js}` — App shell (importmap for vendored Three.js), 2-tier HUD layout/styling, and entry point wiring `MultiPlanetEngine` and `HudController`.
    - `web/static/src/config/{bodies.js,cities.js}` — Full 25-body Solar System catalog (`BODIES`, `BODY_MAP`, `SOLAR_SYSTEM_SLOTS`, `SYSTEM_VIEW` with 5 vantages, Earth street-level zoom & Tokyo landmarks) plus open 3D city streaming datasets (`CITY_3D_DATASETS`: all 23 Tokyo wards from MLIT Project PLATEAU 2025 textured LOD2 OGC 3D Tiles).
    - `web/static/src/engine/{MultiPlanetEngine.js,SpaceScene.js,SunRenderer.js,RingRenderer.js,CometRenderer.js,Atmosphere.js}` — Two-pass heliocentric WebGL pipeline (live orbital/spin clock, `PointLight` at Sun, 3D orbital paths with altitude-based fading, beacons, 60fps label projection, System overview), unified Pass 1 radiant procedural Sun (Early-Z corona, smooth glare fade, 7-read/pixel photosphere), shadow-casting planetary rings (`createPlanetaryRingMesh`), sculpted comets with distance-continuous coma & anchored twin tails (`createCometSpaceVisuals`, `CometGlobe`), and atmospheric limb/sky shader.
    - `web/static/src/terrain/{QuadtreeGlobe.js,City3DTilesLayer.js,TileCache.js,TileMeshBuilder.js}` — Spherical quadtree LOD terrain (Web Mercator `EPSG:3857` up to `z17` on Earth, live Equirectangular `EPSG:4326`, and sliced embedded `singleMap` textures) with Float64-derived RTC tile meshes, optional DEM/atmosphere/rings, and lazy OGC 3D Tiles city building streamer (`City3DTilesLayer` with Float64 WGS84-to-sphere ENU alignment, 3-tier adaptive decode-time WebP downscaling `1024/512/256 px`, strict `140 MB` / `68`-tile GPU budget, Draco WASM decoding, radius-bounded SSE traversal, terrain-relief sync, and deterministic `ImageBitmap` disposal).
    - `web/static/src/camera/FlightController.js` — Float64 ecliptic-frame camera controller (keeps the average solar plane strictly horizontal on default arrivals, tracks spin-rotated surface landmarks, plans smooth global cubic-Bezier grand arcs avoiding all intervening bodies + live clearance guard, and uses spherical great-circle SLERP arcs for same-body/System hops).
    - `web/static/src/math/{float64.js,orbits.js,elevation.js}` — Float64 geodetic/spherical math, J2000 Keplerian orbital position/velocity & axial rotation physics (`solveKepler`, `computeOrbitalVelocityDir64`, `sampleOrbitPath64`, `updateSystemState`, tidal locking, 10s/3600s baseline constants), and 24-bit Terrarium PNG DEM decoder/sampler.
    - `web/static/src/hud/HudController.js` — Decoupled 2-tier HUD (`System` | `Sun` | planets/dwarfs | `Comets` + contextual `#satellite-bar` for active planet moons & comets, uncluttered zoom-aware space labels, Play/Pause & `0.01×`–`100×` speed bar, shortcuts `0`/`S`/`G`, `1–9`, `C`, `Space`, `[`/`]`, `R`, telemetry).
    - `web/static/assets/{mercury_messenger,venus_magellan,moon_lola,mars_mola,phobos_hrsc,ceres_dawn,pluto_newhorizons}_dem.png` — 7 embedded global NASA PDS / USGS Terrarium-encoded elevation maps.
    - `web/static/assets/maps/` — 11 embedded global planetary/moon/ring textures (`venus_clouds.jpg`, `ceres_dawn.jpg`, `jupiter_cassini.jpg`, `callisto_usgs.jpg`, `saturn_cassini.jpg`, `saturn_ring_alpha.png`, `uranus.jpg`, `titania_usgs.jpg`, `neptune.jpg`, `triton_usgs.jpg`, `pluto_newhorizons.jpg`).
    - `web/static/vendor/{three.module.min.js,three.core.min.js,GLTFLoader.js,DRACOLoader.js,BufferGeometryUtils.js}` & `web/static/vendor/draco/` — Vendored Three.js r172 ES modules, glTF/Draco loaders, and Draco WASM decoder (no Node/npm install or frontend build step required).
  - `build/{build.sh,test.sh}` — Pure-Go build and test scripts (`CGO_ENABLED=0`, Snap Go `PATH`, embedded version metadata -> `bin/solaratlas`).
  - `docs/solar-system.md` — Full 25-body compressed solar system scale model, J2000 orbital mechanics, rings/comets architecture, and data attribution.
- **Common Commands**:
  - Test & vet: `./build/test.sh` (or `CGO_ENABLED=0 go test -v ./...`)
  - Build: `./build/build.sh` (add `--skip-tests` for fast local rebuilds to `bin/solaratlas`)
  - Run: `./bin/solaratlas` (serves `0.0.0.0:8080`; override with `-addr` or `SOLARATLAS_ADDR`)

## Rules

Hard constraints and non-negotiable standards that must always be followed.

- Build the backend using Go (Golang).
- Build the frontend using standard JavaScript and Three.js.
- Persist important findings as Markdown files under `docs/` using the naming scheme `<topic>.md`.
- **Keep documentation in sync**: Before committing any change that adds, modifies, or removes features, architecture, data sources/models, API endpoints, configuration, deployment steps, or key files, update the relevant `docs/*.md` files, `README.md`, and the **Start Here** section of `AGENTS.md` in the same commit.
- Whenever something costs time and would cost time again, add it to the **Traps** section in 2–3 lines.
- **Git & PR workflow**:
  - Always work on the `Development` branch; never commit directly to `main`.
  - Auto-commit completed, verified changes to `Development` with clear commit messages and auto-push to `origin/Development`.
  - Only create pull requests (`Development` -> `main`) when explicitly requested by the user, and always prompt the user to review and approve the PR (do not merge without explicit approval).

## Traps

Known gotchas, subtle bugs, misleading errors, and pitfalls to avoid.

- **Missing C headers breaks CGO / `-race`**: `gcc` is present on this machine without `libc6-dev` (`stdint.h`, `pthread.h`, `grp.h` are missing), so `go test -race` or CGO builds fail. When building/testing Go code, use pure Go with `CGO_ENABLED=0` (or install `build-essential` / `libc6-dev` if CGO is ever required).
- **Go is installed via Snap (`/snap/bin/go`)**: Restricted shells that do not mount `/snap` will report `go: command not found`. Run `go` commands in an environment with access to `/snap/bin`.

## Preferences

Preferred styles, tooling defaults, and workflow habits when multiple valid approaches exist.

<!-- Add personal conventions, preferred libraries, and communication preferences here. -->
