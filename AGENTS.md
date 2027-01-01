# AGENTS.md

Living guidance for agents working in `solar-atlas`. Keep entries concise; additional sections may be added over time as the workspace grows.

## Start Here

Orientation for this workspace—repository layout, active projects, key files, and common commands.

- **Active Project**: Solar Atlas — a single-binary Go + Three.js (standard JavaScript) multi-planetary 3D solar system app demonstrating seamless interplanetary flight across a compressed heliocentric solar system with a radiant flyable Sun, realistic inclined Keplerian orbital planes, and streaming multi-LOD imagery and 3D terrain elevation across Earth, Moon, and Mars.
- **Key Files**:
  - `cmd/solaratlas/main.go` — Server entry point (CLI flags `-addr`, `-version`; `SOLARATLAS_ADDR` env override; graceful shutdown; prints local and LAN URLs).
  - `internal/server/{server.go,server_test.go}` — Embedded static file server, security headers, `GET /api/health`, JSON `/api/` 404 catch-all, and HTTP unit tests.
  - `web/embed.go` & `web/static/` — Embedded frontend bundle (`go:embed static`), containing:
    - `web/static/{index.html,styles/main.css,src/main.js}` — App shell (importmap for vendored Three.js), HUD layout/styling, and entry point wiring `MultiPlanetEngine` and `HudController`.
    - `web/static/src/config/bodies.js` — Solar System catalog (`BODIES` in order Sun, Earth, Moon, Mars; `BODY_MAP`; `SOLAR_SYSTEM_SLOTS`; `SYSTEM_VIEW` preset & vantages) with J2000 orbital elements, axial tilts/sidereal rotation periods, spectral/imagery layers, DEM sources, and landmarks.
    - `web/static/src/engine/{MultiPlanetEngine.js,SpaceScene.js,SunRenderer.js,Atmosphere.js}` — Two-pass heliocentric WebGL pipeline (live orbital/spin clock, `PointLight` at Sun, 3D orbital paths, distant beacons, 60fps label projection, System overview), radiant procedural Sun (`SunGlobe` + photosphere/corona/prominence shaders), and atmospheric limb/sky shader.
    - `web/static/src/terrain/{QuadtreeGlobe.js,TileCache.js,TileMeshBuilder.js}` — Spherical quadtree LOD terrain (Web Mercator `EPSG:3857` and Equirectangular `EPSG:4326`) with body-fixed frustum culling for tilted/spinning globes, RTC tile meshes with edge skirts, and priority tile/DEM cache.
    - `web/static/src/camera/FlightController.js` — Float64 camera controller supporting tilted inertial planet orbit, System spherical overview, surface picking, and sun-avoiding moving-target Bezier flights.
    - `web/static/src/math/{float64.js,orbits.js,elevation.js}` — Float64 geodetic/spherical math, J2000 Keplerian orbital & axial rotation physics (`solveKepler`, `sampleOrbitPath64`, `updateSystemState`, tidal locking, 10s/3600s baseline constants), and 24-bit Terrarium PNG DEM decoder/sampler.
    - `web/static/src/hud/HudController.js` — Decoupled HUD (`System` to the left of Sun/Earth/Moon/Mars presets, 60fps space labels, Play/Pause & `0.01×`–`100×` logarithmic speed bar, shortcuts `0`/`S`/`G`, `1–4`, `Space`, `[`/`]`, `R`, telemetry).
    - `web/static/assets/{moon_lola_dem.png,mars_mola_dem.png}` — Global NASA PDS LRO LOLA and MGS MOLA Terrarium-encoded elevation maps.
    - `web/static/vendor/{three.module.min.js,three.core.min.js}` — Vendored Three.js r172 ES modules (no Node/npm install or frontend build step required).
  - `build/{build.sh,test.sh}` — Pure-Go build and test scripts (`CGO_ENABLED=0`, Snap Go `PATH`, embedded version metadata -> `bin/solaratlas`).
  - `docs/solar-system.md` — Compressed solar system scale model, reserved full-system orbital slots, Keplerian mechanics, and live-orbit roadmap.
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
