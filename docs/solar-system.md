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

## Keplerian Orbits & Paths (`web/static/src/math/orbits.js`)

- Each orbiting body stores real J2000 elements (`parentId`, `eccentricity`, `inclinationDeg`, `ascendingNodeDeg`, `argPeriapsisDeg`, `meanAnomalyDeg`, `orbitalPeriodDays`) plus its compressed `semiMajorAxis`.
- `solveKepler(M, e)` solves Kepler's equation $M = E - e\sin E$ via Newton-Raphson to Float64 precision.
- `computeOrbitBasis(orbit)` transforms the perifocal plane into the right-handed Y-up ecliptic frame.
- `sampleOrbitPath64(orbit, 360)` generates closed 3D orbital ellipses rendered in `SpaceScene` as parent-anchored `THREE.LineLoop` paths with prograde wake brightening.
- `updateSystemPositions64(BODIES, simDays)` resolves parent-before-child positions in place.

## Radiant Sun & Heliocentric Lighting (`SunRenderer.js`)

- **Procedural Sun (`SunRenderer.js`)**: Shared across Pass 1 (space proxy) and Pass 2 (`SunGlobe`) for an invisible transition:
  - Animated 3D domain-warped Simplex fBM boiling photosphere with active sunspot belts, faculae, limb darkening, and 3 selectable spectral modes (`Photosphere Visible`, `Chromosphere H-Alpha`, `Extreme UV SDO 171 Å`).
  - Distance-invariant volumetric corona shader using ray closest-approach impact parameter (`1.0` at limb -> `0.0` at `1.9×` radius) with animated 3D coronal streamers.
  - 6 animated 3D magnetic prominence loops arching off active solar regions.
  - Wide-angle starlight glare halo sprite in `SpaceScene` that softens smoothly on close approach.
- **Physical Lighting**:
  - Pass 1 uses a zero-decay `THREE.PointLight` locked to the Sun's floating-origin position, lighting every planet/moon from the true Sun direction with exact Pass 2 irradiance parity.
  - Pass 2 computes `normalize(sun.position64 - activeBody.position64)` for its `DirectionalLight` and atmosphere scattering uniform `uSunDir`.

## Readiness for Future Phases

Because all body coordinates and orbital rings are already driven from real J2000 periods via `updateSystemPositions64(BODIES, simDays)` and `spaceScene.refreshOrbitTrails(simDays)`, adding a **God's-eye Solar System view** and **live relative-rate orbital simulation** in a future phase requires only:
1. Advancing `simDays += dt * simDaysPerSecond` in `MultiPlanetEngine._tick`, calling `updateSystemPositions64(BODIES, simDays)`, and syncing camera anchor deltas for the active body.
2. Adding an ecliptic-overview camera mode centered on the Sun (already within `SpaceScene.camera.far = 90,000` units).
