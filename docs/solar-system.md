# Solar System Architecture & Compressed Scale Model

Solar Atlas combines an **Outer Wilds–inspired compressed interplanetary scale** with **real NASA/USGS/ESA planetary imagery, global laser/radar/stereo elevation models, and J2000 Keplerian orbital mechanics** in Float64 meters across **25 celestial bodies**: the **Sun**, all **8 planets**, **2 dwarf planets** (Ceres, Pluto), **11 prominent moons**, and **3 famous comets**.

## Coordinate Frame

- **Origin `(0, 0, 0)`**: Heliocentric center (the Sun).
- **XZ Plane (`y = 0`)**: Earth's orbital plane (the Ecliptic, inclination `0.000°`).
- **`+Y` Axis**: Ecliptic North. All prograde orbits run counter-clockwise when viewed from `+Y`.
- **`+X` / `-Z` Axes**: Ecliptic longitude `0°` (Vernal Equinox direction) and `+90°`, respectively.
- **Floating-Origin Two-Pass Rendering**:
  - **Pass 1 (`SpaceScene`)**: Positions all 25 bodies, planetary rings, comet tails, and 3D Keplerian orbital paths relative to `cameraWorldPos64`, scaled by `SPACE_SCALE = 1e-6` (`1 unit = 1,000 km`), with camera `near = 0.1`, `far = 160,000` (`160,000,000 km` headroom) and starfield radius `82,000`.
  - **Pass 2 (`LocalScene`)**: Centers only the active body at `(0, 0, 0)` in true Float64 meters with altitude-adaptive clip planes (`near` down to `5 m` for small moons/comets; `far` scaled up to `4.5×` radius for ringed planets and `50×` radius for comet plumes).

## Full 25-Body Solar System Catalog (`web/static/src/config/bodies.js`)

Planetary, dwarf-world, lunar, and comet radii are **true-to-life in meters** so real NASA/USGS/ESA DEMs, altitudes, and surface topography stay physically faithful. Only the Sun's visual radius (`82,000 km`, larger than Jupiter's `69,911 km`) and interplanetary semi-major axes are compressed into clean orbital corridors:

| Body | Type | Parent | Radius (km) | Compressed SMA (km) | Inclination (J2000) | Period (days) | Imagery & 3D Elevation Data |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| **Sun** | Star | — | 82,000 *(real 695,700)* | 0 | — | — | Procedural photosphere (Visible, H-Alpha, SDO 171 Å EUV), volumetric corona, 3D prominences |
| **Mercury** | Planet | Sun | 2,439.7 | 280,000 | 7.005° | 87.97 | Live NASA Trek MESSENGER Enhanced Color / 166m BDR + **USGS MESSENGER 665m Global DEM** |
| **Venus** | Planet | Sun | 6,051.8 | 470,000 | 3.395° | 224.70 | Live NASA Trek Magellan SAR (4.6 km & 75 m) + Cloud Deck + **USGS Magellan Global DEM**; retrograde spin |
| **Earth** | Planet | Sun | 6,371.0 | 680,000 | 0.000° | 365.256 | Live ESRI World Imagery (up to `z17`) / EOX Sentinel-2 + **AWS Terrarium RGB DEM tiles** + **Tokyo 23-Ward Textured 3D Buildings (PLATEAU)** |
| **Moon** | Moon | Earth | 1,737.4 | 42,000 | 5.145° | 27.322 | Live NASA Trek LRO WAC + **NASA PDS LRO LOLA Global DEM**; tidally locked |
| **Mars** | Planet | Sun | 3,389.5 | 960,000 | 1.850° | 686.98 | Live NASA Trek Viking Color / MOLA Relief + **NASA PDS MGS MOLA Global DEM** |
| **Phobos** | Moon | Mars | 11.27 | 14,500 | 25.19° *(eq.)* | 0.319 | Live NASA Trek Mars Express 4m Ortho / Viking + **USGS/ESA HRSC Global DEM**; tidally locked |
| **Ceres** | Dwarf | Sun | 469.73 | 1,260,000 | 10.593° | 1,681.63 | NASA Dawn FC Global Mosaic + live NASA Trek Dawn Relief + **USGS Dawn HAMO Global DEM** |
| **Jupiter** | Planet | Sun | 69,911.0 | 1,850,000 | 1.303° | 4,332.59 | NASA Cassini Global Mosaic (`jupiter_cassini.jpg`) |
| **Io** | Moon | Jupiter | 1,821.6 | 135,000 | 3.13° *(eq.)* | 1.769 | Live NASA Trek Voyager/Galileo Color & DEM Hillshade; tidally locked |
| **Europa** | Moon | Jupiter | 1,560.8 | 195,000 | 3.13° *(eq.)* | 3.551 | Live NASA Trek Voyager/Galileo 270m & 500m Color; tidally locked |
| **Ganymede** | Moon | Jupiter | 2,634.1 | 270,000 | 3.13° *(eq.)* | 7.155 | Live NASA Trek Voyager/Galileo/Juno 359m Global Mosaic; tidally locked |
| **Callisto** | Moon | Jupiter | 2,410.3 | 355,000 | 3.13° *(eq.)* | 16.689 | NASA/USGS Voyager & Galileo Global Mosaic (`callisto_usgs.jpg`); tidally locked |
| **Saturn** | Planet | Sun | 58,232.0 | 2,850,000 | 2.489° | 10,759.22 | Cassini Global Map + **3D Cassini Ring System** (`saturn_ring_alpha.png`) with real planet shadow |
| **Enceladus** | Moon | Saturn | 252.1 | 180,000 | 26.73° *(eq.)* | 1.370 | Live NASA Trek Cassini 100m Color, HPF & 375m Relief; orbits in Saturn's ring plane |
| **Titan** | Moon | Saturn | 2,574.73 | 275,000 | 26.73° *(eq.)* | 15.945 | Live NASA Trek Cassini VIMS Color & ISS Global + thick golden haze atmosphere |
| **Iapetus** | Moon | Saturn | 734.5 | 365,000 | 18.00° | 79.322 | Live NASA Trek Cassini/Voyager Global Mosaic; tidally locked |
| **Uranus** | Planet | Sun | 25,362.0 | 3,850,000 | 0.773° | 30,688.5 | Voyager 2 Atmosphere + **97.77° sideways obliquity** + vertical icy ring system |
| **Titania** | Moon | Uranus | 788.4 | 145,000 | 97.77° *(eq.)* | 8.706 | NASA/USGS Voyager 2 Global Mosaic (`titania_usgs.jpg`); orbits in Uranus's vertical ring plane |
| **Neptune** | Planet | Sun | 24,622.0 | 4,850,000 | 1.770° | 60,182.0 | Voyager 2 Atmosphere + faint icy ring system |
| **Triton** | Moon | Neptune | 1,353.4 | 165,000 | **156.885°** *(retro.)* | 5.877 | NASA/USGS Voyager 2 Global Mosaic (`triton_usgs.jpg`); real retrograde captured orbit |
| **Pluto** | Dwarf | Sun | 1,188.3 | 5,750,000 | 17.160° | 90,560.0 | NASA New Horizons Color Mosaic (`pluto_newhorizons.jpg`) + **USGS New Horizons 300m Global DEM**; retrograde spin |
| **1P/Halley** | Comet | Sun | 5.5 | 2,650,000 | **162.26°** *(retro.)* | 27,510.0 | Sculpted peanut nucleus (Giotto), coma + twin anti-sunward ion & swept dust tails (`e = 0.875`) |
| **67P/C–G** | Comet | Sun | 2.1 | 1,450,000 | 7.04° | 2,352.0 | Sculpted bilobed contact-binary nucleus (ESA Rosetta), active coma & tails (`e = 0.641`) |
| **Hale–Bopp** | Comet | Sun | 30.0 | 3,300,000 | **89.43°** | 45,000.0 | Rugged irregular active nucleus + dramatic high-inclination great coma & twin tails (`e = 0.865`) |

## Keplerian Orbits, Axial Rotation & Accelerated Physics (`web/static/src/math/orbits.js`)

- Regular moons (Phobos, Io, Europa, Ganymede, Callisto, Enceladus, Titan, Titania) align their orbital ascending node (`(tiltAzimuthDeg - 90) mod 360`) and inclination to their parent planet's tilted equatorial/ring plane, so moons orbit cleanly inside Saturn's rings and Uranus's sideways equatorial plane.
- Retrograde dynamics are preserved faithfully: **Venus**, **Uranus**, and **Pluto** spin retrograde; **Triton** (`156.885°`) and **1P/Halley** (`162.26°`) orbit retrograde; all 11 moons are tidally locked to their parent planets; the **Sun** remains rotationally fixed during playback (`rotationPeriodDays: 0`) so only its procedural solar plasma and corona animate.
- **Accelerated Time Scale & Speed Control**:
  - `1×` baseline: `BASE_EARTH_ROTATION_SECONDS = 10` (`BASE_SPIN_DAYS_PER_SEC = 0.1`), `BASE_EARTH_ORBIT_SECONDS = 3600` (`BASE_ORBIT_DAYS_PER_SEC = 365.256 / 3600`).
  - Logarithmic speed control spans **`0.01×` (`100×` slower)** to **`100×` (`100×` faster)**.
- `updateSystemState(BODIES, simOrbitDays, simSpinDays)` resolves parent-before-child positions, instantaneous orbital velocity directions (`velocityDir64`, used to sweep comet dust tails along their orbital wake), and body-to-world orientation quaternions (`tiltQuat * spinQuat`) every frame while playing.

## Ecliptic-Level Camera & Collision-Free Transitions (`FlightController.js`)

- **Horizontal Solar Plane Default Views**: `computeOrbitPose()` operates in the canonical Solar System Ecliptic frame (`+Y = Ecliptic North`, `XZ = average solar plane`). Default arrivals (`flyToBody`) and initial startup frame the sunlit face at `lat = 8°`, `tilt = 0°`, `heading = 0°` so `camX.y === 0` identically—keeping the average solar plane strictly horizontal across the viewport and letting real axial tilts (Earth `23.4°`, Saturn `26.7°`, Pluto `57.5°`, Uranus `97.8°`) and ring orientations read naturally with zero camera roll.
- **Spin-Tracked Surface Landmarks**: `flyToSurface()` and surface double-click picking transform body-fixed `(lat, lon)` through `body.orientationQuat` into live ecliptic coordinates so tilted, rotating worlds track surface landmarks accurately.
- **All-Body Collision-Free Flight Planner**:
  - **Interplanetary & Moon/System Flights**: Evaluates 4 clean global arc planes around the flight chord and analytically bows the cubic Bezier control points (`P1`, `P2`) via Bernstein weights so the **entire flight forms one sweeping, smooth `C²` grand arc** curving generously around all intervening bodies—including the Sun (`3.8×` arc comfort radius), ringed planets (`outerScale + 0.85`), and other planets/moons (`2.5×`, capped safely below endpoint distances for close neighbors like Mercury/Io/Enceladus)—with a broad Gaussian-smoothed fallback and per-frame live clearance guard for bodies orbiting up to `100×` speed.
  - **Same-Body & System Vantage Hops**: Use exact Rodrigues spherical great-circle SLERP arcs with angular-scaled radial lift (and smooth planet-centered tracking on wide arcs), eliminating chord cut-throughs even on `180°` antipodal hops.
  - **Manual Orbit Protection**: Enforces both active-body terrain/surface floors and neighbor-body keep-out radii so manual orbiting and zooming never clip through adjacent bodies.

## Planetary Rings (`RingRenderer.js`) & Comets (`CometRenderer.js`)

- **Planetary Rings (`RingRenderer.js`)**: Shared across Pass 1 proxies and Pass 2 `QuadtreeGlobe` scenes. Renders radial-UV equatorial ring disks using either an embedded RGBA Cassini ring profile (`saturn_ring_alpha.png`) or multi-band procedural icy rings (Uranus & Neptune), with analytical planet-shadow umbra casting in planet-local normalized space and ACES tone-mapped sRGB output.
- **Comets (`CometRenderer.js`)**:
  - **Pass 1 (`createCometSpaceVisuals`)**: True-scale pickable nucleus + distance-bounded luminous radial coma sprite (matching Pass 2 1:1 at the handoff distance and capping angular diameter `<= 34%` of camera distance so intermediate zoom ranges never whiteout the screen) + twin crossed-ribbon volumetric tails anchored right at the coma core (`headFade = 0.002`) whose width, length, and brilliance expand smoothly from Pass 2's local plumes up to full Solar System scale.
  - **Pass 2 (`CometGlobe`)**: High-detail sculpted irregular 3D nucleus (Giotto peanut for 1P/Halley, Rosetta bilobed contact binary for 67P/C–G, rugged active body for Hale–Bopp) spinning inside a local outgassing coma and streaming plumes, handing off cleanly beyond `250 km` (`540 km` for Hale–Bopp).
- **Unified Radiant Sun (`SunRenderer.js`)**: Rendered exclusively through one high-detail rig in Pass 1 (`SpaceScene`) with zero Pass 1 ↔ Pass 2 swap, Early-Z-friendly corona shading (no `discard;`), warm golden-amber coronal palette, 7-read/pixel texture-backed 3D photosphere with compact sunspots, and a starlight halo/diffraction sprite fading smoothly from `0%` (`≤ 2.8 R`) to `94%` (`≥ 8.5 R`).

## Streaming 3D City Buildings (`City3DTilesLayer.js`, `cities.js`)

- **Tokyo 23-Ward Open Dataset**: Configured in `web/static/src/config/cities.js` (`CITY_3D_DATASETS.earth`), referencing official **MLIT Project PLATEAU** 2025 textured LOD2 OGC 3D Tiles across all 23 Tokyo wards (`13101` Chiyoda through `13123` Edogawa) served directly over CORS-enabled endpoints (`assets.cms.plateau.reearth.io`) with zero API keys or backend proxy.
- **Zero-Overhead Lazy Streaming & Bounded GPU Memory**: Completely dormant and purged above `28 km` Earth altitude or away from covered cities. When descending near Tokyo (`< 28 km` altitude and within `6.5 km` + camera frustum of a ward), `City3DTilesLayer` lazily fetches ward `tileset.json` trees, uses radius-bounded Screen-Space Error (`effectiveError = min(geometricError, 0.12 * radius)`, `SSE > 56`) to skip throwaway intermediate parent downloads, streams `.b3dm` tiles through a 2-concurrent closest-first queue, and decodes Draco-compressed glTF 2.0 via vendored Three.js r172 `GLTFLoader` + `DRACOLoader` WASM (`web/static/vendor/draco/`). A custom `EXT_texture_webp` plugin reads WebP header dimensions and decodes atlases directly via resized `createImageBitmap` across 3 adaptive tiers (**`1024 px`** foreground leaves `< 650 m`, **`512 px`** mid-range `< 1.8 km`, **`256 px`** skyline `>= 1.8 km`), reducing per-tile GPU VRAM from `89–179 MB` (`4096×8192`) down to `0.4–5.6 MB`. Hard budgets (**`140 MB`** estimated GPU bytes and **`68`** loaded tiles max), deterministic `ImageBitmap.close()` disposal, and a `webglcontextlost` purge guard prevent browser VRAM exhaustion.
- **Exact Spherical Globe Alignment**: Each `.b3dm` tile's WGS84 ECEF `CESIUM_RTC` origin is converted in Float64 (`ecefToWgs84Geodetic`) into geodetic `(lat, lon, ellipsoidal height)`, adjusted by Tokyo's geoid undulation (`-36.7 m`) to match Earth's AWS Terrarium orthometric terrain datum, and oriented onto Solar Atlas's spherical Earth frame via a rigid right-handed tangent rotation (`computeTileOrientationQuat`, `det = +1`)—eliminating the ~20 km WGS84 ellipsoid-vs-sphere latitude mismatch and Float32 vertex jitter.
- **Street-Level Controls & Lighting**: Earth allows close-in zooming down to `250 m` with `z17` ESRI satellite streets (`Float64` RTC terrain vertex directions in `TileMeshBuilder.js`), altitude-proportional street panning, 4 curated Tokyo landmarks (*Tokyo (Shinjuku)*, *Tokyo (Shibuya)*, *Tokyo Tower*, *Tokyo Skytree*), a **3D Buildings** Settings toggle, terrain-relief vertical synchronization, and a local zenith `HemisphereLight` below `30 km` so facades retain crisp 3D relief on both day and night sides.

## System View (`SYSTEM_VIEW`) & Hierarchical Navigation

- **System View**: Anchored at `(0, 0, 0)` with zoom range `320,000 km` – `28,000,000 km` and five quick-jump vantages (**Full System**, **Inner Planets**, **Outer Giants**, **Top-Down North**, **Edge-On Planes**). All 24 orbital paths render at full brightness in System View; when centered on a specific body, other bodies' orbital paths fade dynamically by altitude—invisible when close (`<= 0.55×` default view altitude), subtly diminished at default orbital view (`~20%`, or `~29%` for direct planetary moons), and smoothly returning to full brightness as you zoom out into surrounding space. Moon labels stay unobtrusively hidden when overlapping their parent planet (`< 34 px` screen separation) and reveal smoothly as you zoom into a planetary system.
- **Two-Tier HUD (`HudController.js`)**:
  - Primary bar: `System` | `Sun` | `Mercury` through `Pluto` (including `Ceres`) | `Comets`.
  - Contextual secondary bar (`#satellite-bar`): Automatically displays the active planetary system's moons (e.g., `JUPITER MOONS: Io · Europa · Ganymede · Callisto`) or the 3 comets (`1P/Halley · 67P/C–G · Hale–Bopp`), while keeping `Terrain Relief` enabled exclusively on bodies with real 3D elevation models.

## Data Sources & Attribution

- **Live WMTS Planetary Tiles**: NASA Solar System Treks (`trek.nasa.gov`: Mercury, Venus, Moon, Mars, Phobos, Ceres, Io, Europa, Ganymede, Enceladus, Titan, Iapetus), ESRI World Imagery, EOX Sentinel-2 Cloudless, and AWS Open Terrain Tiles.
- **Global Terrarium DEMs (embedded in `web/static/assets/`)**: Derived from official USGS Astrogeology Science Center & NASA PDS global digital elevation models (MESSENGER 665m Mercury DEM, Magellan Global Venus Topography, LRO LOLA Moon DEM, MGS MOLA Mars DEM, ESA/USGS Mars Express HRSC Phobos DEM, Dawn FC HAMO Ceres DTM, New Horizons 300m Pluto DEM).
- **Open Streaming 3D City Data**: **Tokyo 23 Wards** textured LOD2 buildings (OGC 3D Tiles) from **MLIT Project PLATEAU** (Ministry of Land, Infrastructure, Transport and Tourism, Japan) licensed under **CC BY 4.0** (https://www.mlit.go.jp/plateau/).
- **Embedded Global Maps (`web/static/assets/maps/`)**: Public-domain NASA/JPL/USGS mission mosaics (Dawn Ceres, Cassini Jupiter, Voyager/Galileo Callisto, Voyager 2 Titania & Triton, New Horizons Pluto) and **Solar System Scope** planetary/ring textures (`venus_clouds.jpg`, `saturn_cassini.jpg`, `saturn_ring_alpha.png`, `uranus.jpg`, `neptune.jpg`) licensed under **CC BY 4.0** (https://www.solarsystemscope.com/textures/).
