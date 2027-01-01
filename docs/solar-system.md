# Solar System Architecture & Compressed Scale Model

Solar Atlas combines **Outer Wilds–inspired compressed interplanetary scale** with **real geodetic terrain data and Keplerian orbital geometry** in Float64 meters.

## Coordinate Frame

- **Origin `(0, 0, 0)`**: Heliocentric center (the Sun).
- **XZ Plane (`y = 0`)**: Earth's orbital plane (the Ecliptic, inclination `0.000°`).
- **`+Y` Axis**: Ecliptic North. All prograde orbits run counter-clockwise when viewed from `+Y`.
- **`+X` / `-Z` Axes**: Ecliptic longitude `0°` (Vernal Equinox direction) and `+90°`, respectively.
- **Floating Origin Rendering**:
  - **Pass 1 (`SpaceScene`)**: Positions all bodies and orbital paths relative to `cameraWorldPos64`, scaled by `SPACE_SCALE = 1e-6` (`1 unit = 1,000 km`), with camera `near = 0.1`, `far = 90,000` (`90,000,000 km` headroom).
  - **Pass 2 (`LocalScene`)**: Centers only the active body at `(0, 0, 0)` in true Float64 meters for jitter-free high-res terrain and close-up solar detail.

## Full Solar System Scale & Reserved Orbital Slots

Planetary and lunar radii remain **true-to-life in meters** so real-world DEMs, elevation relief, and altitudes stay physically faithful. Only the Sun's visual radius (`82,000 km`, larger than Jupiter's `69,911 km`) and interplanetary semi-major axes are compressed.

Defined in `SOLAR_SYSTEM_SLOTS` (`web/static/src/config/bodies.js`), leaving non-overlapping corridors (including eccentricity and moon Hill spheres) for all 8 planets and major moons:

| Body | Status | Radius (km) | Compressed SMA (km) | Inclination (J2000) | Sidereal Period (days) | Notes |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| **Sun** | Active | 82,000 *(real: 695,700)* | 0 | — | — | Radiant procedural star; corona extends to `1.9×` radius |
| Mercury | Reserved | 2,440 | 280,000 | 7.005° | 87.97 | Perihelion (~222k km) clears Sun's outer corona |
| Venus | Reserved | 6,052 | 470,000 | 3.395° | 224.70 | Clears Mercury aphelion and Earth/Moon system |
| **Earth** | Active | 6,371 | 680,000 | **0.000°** | 365.256 | Ecliptic reference plane (`y = 0`) |
| **Moon** *(Earth)* | Active | 1,737.4 | 42,000 *(parent: Earth)* | **5.145°** | 27.322 | Inclined lunar orbit anchored to Earth's live position |
| **Mars** | Active | 3,389.5 | 960,000 | **1.850°** | 686.98 | Eccentric (`e = 0.0934`) orbit; room for Phobos/Deimos |
| Asteroid Belt | Reserved | — | 1,150,000–1,380,000 | — | — | Corridor for belt & Ceres |
| Jupiter | Reserved | 69,911 | 1,850,000 | 1.303° | 4,332.59 | ~500k km Hill corridor for Galilean moons |
| Saturn | Reserved | 58,232 | 2,850,000 | 2.489° | 10,759.22 | Corridor for ring system + Enceladus/Titan |
| Uranus | Reserved | 25,362 | 3,850,000 | 0.773° | 30,688.5 | Outer ice giant corridor + major moons |
| Neptune | Reserved | 24,622 | 4,850,000 | 1.770° | 60,182.0 | Outer corridor + Triton (total diameter ~9.7M km) |

## Keplerian Orbits, Axial Rotation & Accelerated Physics (`web/static/src/math/orbits.js`)

- Each orbiting body stores real J2000 elements (`parentId`, `eccentricity`, `inclinationDeg`, `ascendingNodeDeg`, `argPeriapsisDeg`, `meanAnomalyDeg`, `orbitalPeriodDays`) plus its compressed `semiMajorAxis`, alongside realistic axial obliquity and sidereal rotation periods:
  - **Sun**: `7.25°` axial tilt; held rotationally static during orbital playback (`rotationPeriodDays: 0`) so only its procedural boiling plasma and coronal streamers animate.
  - **Earth**: `23.439°` axial tilt (creating natural seasons along its orbit), `1.0` Earth rotation baseline (`10.0 s` at `1×`), `365.256`-day orbit (`3600 s` at `1×`).
  - **Moon**: `1.542°` axial tilt, `27.3217`-day orbit (`269.3 s` at `1×`), tidally locked so the lunar Near Side (`lon = 0°`, `+Z`) continuously faces Earth.
  - **Mars**: `25.19°` axial tilt, `1.02876` Earth sidereal days (`10.29 s` at `1×`), `686.98`-day orbit (`6771 s` at `1×`).
- **Accelerated Time Scale & Speed Control**:
  - `1×` baseline: `BASE_EARTH_ROTATION_SECONDS = 10` (`BASE_SPIN_DAYS_PER_SEC = 0.1`), `BASE_EARTH_ORBIT_SECONDS = 3600` (`BASE_ORBIT_DAYS_PER_SEC = 365.256 / 3600`).
  - Logarithmic speed control spans **`0.01×` (`100×` slower)** to **`100×` (`100×` faster)**:
    - At `0.01×`: Earth rotation = `1,000 s`, Earth orbit = `360,000 s`.
    - At `100×`: Earth rotation = `0.10 s`, Moon orbit = `2.69 s`, Earth orbit = `36.0 s`, Mars orbit = `67.7 s`.
- `updateSystemState(BODIES, simOrbitDays, simSpinDays)` resolves parent-before-child positions and body-to-world orientation quaternions (`tiltQuat * spinQuat`) in place every frame while playing, and `spaceScene.refreshOrbitTrails(simOrbitDays)` updates prograde trail highlights live.
- `FlightController` orbits planets in their inertial tilted equatorial frame (`body.tiltQuat`), so continents spin smoothly West → East beneath a steady camera while moving-target Bezier flights dynamically track orbiting worlds up to `100×` speed.

## System View (`SYSTEM_VIEW`)

- First-class heliocentric overview preset placed to the left of **Sun** in the preset bar (`System | Sun, Earth, Moon, Mars`), anchored at `(0, 0, 0)` with four quick-jump vantages (**Oblique Ecliptic**, **Top-Down North**, **Edge-On Planes**, **Inner System**) and zoom range `320,000 km` – `12,000,000 km`.
- Renders the entire Solar System in Pass 1 (`SpaceScene`) with constant screen-size glowing locator beacons (auto-fading as worlds grow large on approach), 60fps projected clickable labels, and generous screen-space beacon picking so clicking any moving world dives smoothly into its orbit.

## Radiant Sun & Heliocentric Lighting (`SunRenderer.js`)

- **Procedural Sun (`SunRenderer.js`)**: Shared across Pass 1 (space proxy) and Pass 2 (`SunGlobe`) for an invisible transition:
  - Animated boiling photosphere powered by a shared `256×256` RGBA tileable 3D noise `DataTexture` (2-lookup domain warp + single 5-octave orthonormal-rotated multi-scale fBM = 7 hardware-bilinear texture lookups per pixel across all 3 spectral modes: `Photosphere Visible`, `Chromosphere H-Alpha`, `Extreme UV SDO 171 Å`).
  - Distance-invariant volumetric corona shader using ray closest-approach impact parameter (`1.0` at limb -> `0.0` at `1.9×` radius) with outer-edge early discard and 2 texture-backed 3D streamer lookups.
  - 6 animated 3D magnetic prominence loops arching off active solar regions.
  - Wide-angle starlight glare halo sprite in `SpaceScene` that softens smoothly on close approach.
- **Physical Lighting**:
  - Pass 1 uses a zero-decay `THREE.PointLight` locked to the Sun's floating-origin position, lighting every planet/moon from the true Sun direction with exact Pass 2 irradiance parity.
  - Pass 2 computes `normalize(sun.position64 - activeBody.position64)` for its `DirectionalLight` and atmosphere scattering uniform `uSunDir`.

## Next Expansions

- Populate reserved orbital slots in `SOLAR_SYSTEM_SLOTS` (Mercury, Venus, Jupiter + Galilean moons, Saturn + rings + Titan, Uranus, Neptune + Triton) using real open planetary imagery/DEM datasets.
