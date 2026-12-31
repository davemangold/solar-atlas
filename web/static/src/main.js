import { MultiPlanetEngine } from './engine/MultiPlanetEngine.js';
import { HudController } from './hud/HudController.js';

const viewport = document.getElementById('viewport');
const engine = new MultiPlanetEngine(viewport);
const hud = new HudController(engine);

engine.start();

// Expose cleanly on window for debugging & inspection
window.__solarAtlas = { engine, hud };
