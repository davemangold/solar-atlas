# AGENTS.md

Living guidance for agents working in `solar-atlas`. Keep entries concise; additional sections may be added over time as the workspace grows.

## Start Here

Orientation for this workspace—repository layout, active projects, key files, and common commands.

- **Active Project**: Solar Atlas — a zero-auth, zero-build-step Three.js + standard JavaScript multi-planetary 3D mapping prototype demonstrating seamless interplanetary flight with streaming multi-LOD imagery and 3D terrain elevation across Earth, Moon, and Mars.
- **Key Files**:
  - `index.html`, `styles/main.css`, `src/main.js` — App shell (importmap for vendored Three.js), HUD layout/styling, and entry point wiring `MultiPlanetEngine` and `HudController`.
  - `src/config/bodies.js` — Planetary body catalog (`BODIES`, `BODY_MAP`, `SPACE_SCALE`) defining Float64 radii/positions, projections, imagery layers, DEM sources, atmosphere settings, and landmarks.
  - `src/engine/{MultiPlanetEngine.js,SpaceScene.js,Atmosphere.js}` — Two-pass WebGL rendering pipeline (Pass 1 floating-origin space scene and proxy spheres; Pass 2 local active planet scene), atmospheric limb/sky shader, and throttled telemetry/body-change events.
  - `src/terrain/{QuadtreeGlobe.js,TileCache.js,TileMeshBuilder.js}` — Spherical quadtree LOD terrain (Web Mercator `EPSG:3857` and Equirectangular `EPSG:4326`), RTC tile meshes with downward edge skirts, and concurrency-limited priority tile/DEM cache.
  - `src/camera/FlightController.js` — Float64 orbital camera controller (orbit, tilt/heading, exponential zoom, surface picking, and Bezier interplanetary flight with atomic origin swap).
  - `src/math/{float64.js,elevation.js}` — Float64 geodetic/spherical math and 24-bit Terrarium PNG DEM decoder/sampler.
  - `src/hud/HudController.js` — Decoupled minimal HUD communicating solely through `MultiPlanetEngine`'s public API and telemetry callbacks.
  - `assets/{moon_lola_dem.png,mars_mola_dem.png}` — Global NASA PDS LRO LOLA and MGS MOLA Terrarium-encoded elevation maps.
  - `vendor/{three.module.min.js,three.core.min.js}` — Vendored Three.js r172 ES modules (no Node/npm install or build step required).
- **Common Commands**:
  - Serve locally: `python3 -m http.server 8080` (then open `http://localhost:8080`)

## Rules

Hard constraints and non-negotiable standards that must always be followed.

- Build the frontend using standard JavaScript and Three.js.
- Use Go (Golang) if/when a backend is added.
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
