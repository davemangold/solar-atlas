import * as THREE from 'three';

const VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uSunDir;
  uniform float uIntensity;
  uniform float uPower;
  uniform float uAltRatio;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);

    // BackSide sphere: -dot(N, V) is 0 at outer atmospheric rim and rises toward planet limb
    float d = clamp(-dot(N, V), 0.0, 1.0);

    // Orbital limb halo: peaks right around the solid planet horizon, feathers softly to 0 at outer shell edge
    float orbitalHalo = pow(clamp(d / 0.28, 0.0, 1.0), uPower);

    // Low-altitude sky dome when camera descends inside the atmosphere shell
    float insideMix = 1.0 - smoothstep(0.015, 0.065, uAltRatio);
    float skyDome = pow(clamp(1.0 - d, 0.0, 1.0), 2.0) * 0.62 + 0.08;

    float glow = mix(orbitalHalo, skyDome, insideMix);

    // Modulate by solar illumination with soft twilight wrap around the terminator
    float sunDot = dot(N, normalize(uSunDir));
    float dayFactor = smoothstep(-0.35, 0.38, sunDot);
    float alpha = clamp(glow * uIntensity * (0.16 + 0.84 * dayFactor), 0.0, 1.0);

    // Subtle warm scattering tint near the terminator
    vec3 twilight = vec3(1.0, 0.48, 0.24);
    float termBand = exp(-pow((sunDot + 0.05) * 4.5, 2.0)) * 0.32;
    vec3 finalColor = mix(uColor, twilight, termBand * (1.0 - insideMix * 0.5));

    gl_FragColor = vec4(finalColor * alpha, alpha);
  }
`;

/**
 * Create a BackSide Fresnel atmosphere mesh that works identically in both
 * Pass 1 (space-scale proxy) and Pass 2 (meter-scale local planet).
 *
 * @param {number} radius
 * @param {{ color: string, intensity: number, power: number, scale: number }} cfg
 * @param {THREE.Vector3} sunDir
 */
export function createAtmosphereMesh(radius, cfg, sunDir) {
  const geom = new THREE.SphereGeometry(radius * cfg.scale, 64, 48);
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uColor: { value: new THREE.Color(cfg.color) },
      uSunDir: { value: sunDir.clone().normalize() },
      uIntensity: { value: cfg.intensity },
      uPower: { value: cfg.power },
      uAltRatio: { value: 2.0 },
    },
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 2;
  return mesh;
}
