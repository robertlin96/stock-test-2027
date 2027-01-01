(() => {
  "use strict";

  // Faithful WebGL port of Figma's official "Moving gradient" 3D shader
  // (shader id: 92e3865a-cafa-46dd-bafc-81fac7478aaf)
  // Features: 3D cube-sphere displacement, 3D Perlin FBM domain warp, twist,
  // OKLab perceptual color blending, and Satin / Glossy / Metallic / Iridescent materials.

  const MOTION_KEY = "stockTest2027_motionBg_v1";
  const PRESET_KEY = "stockTest2027_mgPreset_v1";

  const canvas = document.getElementById("figmaShaderCanvas");
  const toggleBtn = document.getElementById("toggleMotionBgBtn");
  const presetSelect = document.getElementById("bgPresetSelect");
  if (!canvas) return;

  const PRESETS = {
    ocean: {
      label: "🐢 深海極光 3D",
      detail: 1.75,
      intensity: 4.1,
      twist: 0.35,
      warp: 0.34,
      zoomPercent: 68,
      rotationSpeed: 0.045,
      morphSpeed: 2.2,
      material: 2, // Glossy silk fluid
      shading: 0.56,
      gradientBalance: -0.05,
      gradientMethod: 0,
      stops: [
        { pos: 0.0, color: [0.024, 0.055, 0.145, 1.0] },
        { pos: 0.38, color: [0.045, 0.24, 0.44, 1.0] },
        { pos: 0.72, color: [0.06, 0.68, 0.62, 1.0] },
        { pos: 1.0, color: [0.24, 0.76, 0.99, 1.0] },
      ],
    },
    figmaNeon: {
      label: "🌈 Figma 原版流體",
      detail: 1.78,
      intensity: 4.29,
      twist: 0.22,
      warp: 0.30,
      zoomPercent: 72,
      rotationSpeed: 0.04,
      morphSpeed: 2.4,
      material: 1, // Satin
      shading: 0.48,
      gradientBalance: -0.15,
      gradientMethod: 0,
      stops: [
        { pos: 0.0, color: [0.09, 0.05, 0.22, 1.0] },
        { pos: 0.42, color: [0.36, 0.32, 0.88, 1.0] },
        { pos: 0.76, color: [0.88, 0.14, 0.56, 1.0] },
        { pos: 1.0, color: [0.98, 0.76, 0.42, 1.0] },
      ],
    },
    iridescent: {
      label: "💎 幻彩玻璃 3D",
      detail: 1.95,
      intensity: 3.9,
      twist: 0.55,
      warp: 0.36,
      zoomPercent: 66,
      rotationSpeed: 0.05,
      morphSpeed: 2.1,
      material: 4, // Iridescent Glass
      shading: 0.68,
      gradientBalance: 0.0,
      gradientMethod: 1,
      stops: [
        { pos: 0.0, color: [0.03, 0.06, 0.18, 1.0] },
        { pos: 0.45, color: [0.16, 0.42, 0.88, 1.0] },
        { pos: 0.8, color: [0.12, 0.82, 0.74, 1.0] },
        { pos: 1.0, color: [0.76, 0.52, 0.98, 1.0] },
      ],
    },
    bullGold: {
      label: "🪙 黑金多頭 3D",
      detail: 1.65,
      intensity: 4.0,
      twist: 0.42,
      warp: 0.32,
      zoomPercent: 70,
      rotationSpeed: 0.038,
      morphSpeed: 1.9,
      material: 3, // Metallic
      shading: 0.65,
      gradientBalance: -0.1,
      gradientMethod: 0,
      stops: [
        { pos: 0.0, color: [0.05, 0.05, 0.09, 1.0] },
        { pos: 0.45, color: [0.22, 0.16, 0.24, 1.0] },
        { pos: 0.78, color: [0.82, 0.32, 0.28, 1.0] },
        { pos: 1.0, color: [0.96, 0.72, 0.28, 1.0] },
      ],
    },
  };

  const prefersReduced =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let motionEnabled = localStorage.getItem(MOTION_KEY)
    ? localStorage.getItem(MOTION_KEY) === "on"
    : !prefersReduced;
  let activePresetKey = localStorage.getItem(PRESET_KEY);
  if (!activePresetKey || !PRESETS[activePresetKey]) activePresetKey = "ocean";

  if (presetSelect) {
    presetSelect.value = activePresetKey;
  }

  function syncToggleUI() {
    if (!toggleBtn) return;
    toggleBtn.textContent = motionEnabled ? "🌊 3D流動：開" : "⏸️ 3D流動：停";
    toggleBtn.setAttribute("aria-pressed", String(motionEnabled));
  }

  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: true,
    depth: true,
    powerPreference: "high-performance",
  });
  if (!gl) {
    syncToggleUI();
    return;
  }

  // Common GLSL math ported directly from Figma Moving gradient WGSL
  const COMMON_GLSL = `
    precision highp float;

    uniform float u_detail;
    uniform float u_time;
    uniform float u_aspect;
    uniform float u_zoom;
    uniform float u_morphSpeed;
    uniform float u_material;
    uniform float u_rotationSpeed;
    uniform float u_gradientBalance;
    uniform float u_shading;
    uniform float u_warp;
    uniform float u_intensity;
    uniform float u_twist;
    uniform float u_gradientMethod;
    uniform vec4 u_colors[4];
    uniform vec4 u_stops;

    vec3 hash33(vec3 p) {
      vec3 q = vec3(
        dot(p, vec3(127.1, 311.7, 74.7)),
        dot(p, vec3(269.5, 183.3, 246.1)),
        dot(p, vec3(113.5, 271.9, 124.6))
      );
      return fract(sin(q) * 43758.5453) * 2.0 - 1.0;
    }

    vec3 smootherCurve(vec3 t) {
      return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
    }

    float gradDot(vec3 cell, vec3 offset, vec3 local) {
      return dot(hash33(cell + offset), local - offset);
    }

    float perlin3(vec3 p) {
      vec3 cell = floor(p);
      vec3 local = fract(p);
      vec3 w = smootherCurve(local);

      float n000 = gradDot(cell, vec3(0.0, 0.0, 0.0), local);
      float n100 = gradDot(cell, vec3(1.0, 0.0, 0.0), local);
      float n010 = gradDot(cell, vec3(0.0, 1.0, 0.0), local);
      float n110 = gradDot(cell, vec3(1.0, 1.0, 0.0), local);
      float n001 = gradDot(cell, vec3(0.0, 0.0, 1.0), local);
      float n101 = gradDot(cell, vec3(1.0, 0.0, 1.0), local);
      float n011 = gradDot(cell, vec3(0.0, 1.0, 1.0), local);
      float n111 = gradDot(cell, vec3(1.0, 1.0, 1.0), local);

      float nx00 = mix(n000, n100, w.x);
      float nx10 = mix(n010, n110, w.x);
      float nx01 = mix(n001, n101, w.x);
      float nx11 = mix(n011, n111, w.x);
      float nxy0 = mix(nx00, nx10, w.y);
      float nxy1 = mix(nx01, nx11, w.y);

      return mix(nxy0, nxy1, w.z) * 1.1547;
    }

    vec3 rotateOctave(vec3 p) {
      return vec3(
         0.00 * p.x + 0.80 * p.y + 0.60 * p.z,
        -0.80 * p.x + 0.36 * p.y - 0.48 * p.z,
        -0.60 * p.x - 0.48 * p.y + 0.64 * p.z
      );
    }

    float fbm(vec3 p) {
      vec3 q = p;
      float total = 0.0;
      float amp = 1.0;
      float weight = 0.0;
      for (int i = 0; i < 3; i++) {
        total += perlin3(q) * amp;
        weight += amp;
        q = rotateOctave(q) * 2.02 + vec3(3.7, 1.9, 6.3);
        amp *= 0.48;
      }
      return total / max(weight, 0.0001);
    }

    vec3 warpVector(vec3 p) {
      return vec3(
        perlin3(p),
        perlin3(p + vec3(5.2, 1.3, 2.8)),
        perlin3(p + vec3(1.7, 9.2, 4.4))
      );
    }

    float wrapPhase(float phase) {
      float tau = 6.28318530718;
      return phase - floor(phase / tau) * tau;
    }

    vec3 curvedDomainMotion(float morphTime, vec3 rates, vec3 phases) {
      return vec3(
        sin(wrapPhase(morphTime * rates.x + phases.x)),
        sin(wrapPhase(morphTime * rates.y + phases.y)),
        cos(wrapPhase(morphTime * rates.z + phases.z))
      );
    }

    vec3 primaryDomainMotion(float morphTime) {
      vec3 d1 = normalize(vec3(0.73, -0.41, 0.55));
      vec3 d2 = normalize(vec3(-0.28, 0.91, 0.31));
      vec3 curve = curvedDomainMotion(morphTime, vec3(0.071, 0.043, 0.029), vec3(0.0, 1.73, 4.11)) * 0.16;
      return d1 * morphTime * 0.105 + d2 * morphTime * 0.023 + curve;
    }

    vec3 warpDomainMotion(float morphTime) {
      vec3 d1 = normalize(vec3(-0.46, 0.38, 0.80));
      vec3 d2 = normalize(vec3(0.84, 0.51, -0.18));
      vec3 curve = curvedDomainMotion(morphTime, vec3(0.089, 0.053, 0.034), vec3(2.21, 5.07, 0.83)) * 0.12;
      return d1 * morphTime * 0.137 + d2 * morphTime * 0.031 + curve;
    }

    vec3 gradientDomainMotion(float morphTime) {
      vec3 d1 = normalize(vec3(0.32, 0.76, -0.57));
      vec3 d2 = normalize(vec3(-0.88, 0.17, -0.44));
      vec3 curve = curvedDomainMotion(morphTime, vec3(0.061, 0.037, 0.023), vec3(4.37, 0.91, 2.68)) * 0.19;
      return d1 * morphTime * 0.079 + d2 * morphTime * 0.019 + curve;
    }

    float heightField(vec3 direction, float detail) {
      float detailLevel = clamp(detail / 5.0, 0.0, 1.0);
      float frequency = mix(1.05, 3.4, detailLevel);
      float morphTime = u_time * max(u_morphSpeed, 0.0);
      vec3 p = direction * frequency + vec3(1.7, 3.1, 5.3) + primaryDomainMotion(morphTime);
      vec3 warp = warpVector(p * 0.55 + warpDomainMotion(morphTime) * 0.42 + vec3(0.7, -1.1, 0.4)) * u_warp;
      return fbm(p + warp);
    }

    float displacementAmount(float detail) {
      float amount = clamp(detail, 0.0, 1.0);
      float eased = amount * amount * (3.0 - 2.0 * amount);
      return eased * 0.30 * clamp(u_intensity, 0.0, 5.0);
    }

    vec3 surfacePoint(vec3 direction, float detail) {
      float h = heightField(direction, detail);
      float safeRadius = max(1.0 + h * displacementAmount(detail), 0.72);
      return direction * safeRadius;
    }

    vec3 rotateAroundAxis(vec3 p, vec3 axis, float angle) {
      float c = cos(angle);
      float s = sin(angle);
      return p * c + cross(axis, p) * s + axis * dot(axis, p) * (1.0 - c);
    }

    vec3 twistAxis() {
      return normalize(vec3(-0.68, 0.54, 0.49));
    }

    float torsionAngle(vec3 direction) {
      float axial = clamp(dot(direction, twistAxis()), -1.0, 1.0);
      float smoothAxial = axial * (1.5 - 0.5 * axial * axial);
      return smoothAxial * clamp(u_twist, 0.0, 7.0);
    }

    vec3 twistedSurfacePoint(vec3 direction, float detail) {
      return rotateAroundAxis(surfacePoint(direction, detail), twistAxis(), torsionAngle(direction));
    }

    vec3 rotateX(vec3 p, float angle) {
      float c = cos(angle);
      float s = sin(angle);
      return vec3(p.x, c * p.y - s * p.z, s * p.y + c * p.z);
    }

    vec3 animatedOrientation(vec3 p, float rotationTime) {
      vec3 axisA = normalize(vec3(0.36, 0.81, 0.46));
      vec3 axisB = normalize(vec3(-0.71, 0.29, 0.64));
      vec3 axisC = normalize(vec3(0.58, -0.69, 0.43));
      vec3 oriented = rotateAroundAxis(p, axisA, wrapPhase(rotationTime * 0.287));
      oriented = rotateAroundAxis(oriented, axisB, wrapPhase(rotationTime * 0.2236068));
      oriented = rotateAroundAxis(oriented, axisC, wrapPhase(rotationTime * 0.1732051));
      return rotateX(oriented, -0.24);
    }

    float coverSphereScale(float aspect) {
      float safeRadius = 0.72;
      float cameraDistance = 3.0;
      float targetZoom = 4.0;
      float baseFocalLength = 1.73;
      float diagonal = sqrt(1.0 + aspect * aspect);
      float targetFocalLength = baseFocalLength * targetZoom;
      float requiredRadius = cameraDistance * diagonal /
        sqrt(targetFocalLength * targetFocalLength + diagonal * diagonal);
      return max(0.82, requiredRadius / safeRadius);
    }
  `;

  const VS_MESH = `
    ${COMMON_GLSL}
    attribute vec3 a_pos;
    varying vec3 v_baseDir;
    varying vec3 v_worldPos;

    void main() {
      float detail = clamp(u_detail, 0.0, 5.0);
      float rotationTime = u_time * max(u_rotationSpeed, 0.0);
      float aspect = max(u_aspect, 0.001);
      float zoom = clamp(u_zoom, 0.5, 10.0);

      vec3 baseDir = normalize(a_pos);
      vec3 objPos = twistedSurfacePoint(baseDir, detail);
      vec3 rotPos = animatedOrientation(objPos, rotationTime);
      float sphereScale = coverSphereScale(aspect);
      vec3 worldPos = rotPos * sphereScale;

      vec3 viewPos = worldPos + vec3(0.0, 0.0, -3.0);
      float focal = 1.73 * zoom;
      float nearP = 0.1;
      float farP = 10.0;
      float depthA = -(farP + nearP) / (farP - nearP);
      float depthB = -(2.0 * farP * nearP) / (farP - nearP);

      gl_Position = vec4(
        viewPos.x * focal / aspect,
        viewPos.y * focal,
        depthA * viewPos.z + depthB,
        -viewPos.z
      );
      v_baseDir = baseDir;
      v_worldPos = worldPos;
    }
  `;

  const FS_MESH = `
    ${COMMON_GLSL}
    varying vec3 v_baseDir;
    varying vec3 v_worldPos;

    vec3 twistedFieldNormal(vec3 direction, float detail) {
      vec3 reference = abs(direction.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
      vec3 tangent = normalize(cross(reference, direction));
      vec3 bitangent = normalize(cross(direction, tangent));
      float eps = 0.022;

      vec3 tA = twistedSurfacePoint(normalize(direction - tangent * eps), detail);
      vec3 tB = twistedSurfacePoint(normalize(direction + tangent * eps), detail);
      vec3 bA = twistedSurfacePoint(normalize(direction - bitangent * eps), detail);
      vec3 bB = twistedSurfacePoint(normalize(direction + bitangent * eps), detail);

      vec3 n = normalize(cross(tB - tA, bB - bA));
      vec3 outward = normalize(twistedSurfacePoint(direction, detail));
      if (dot(n, outward) < 0.0) n = -n;
      return n;
    }

    vec3 srgbToLinear(vec3 c) {
      vec3 v = max(c, vec3(0.0));
      vec3 cutoff = step(vec3(0.04045), v);
      return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), cutoff);
    }

    vec3 linearToSrgb(vec3 c) {
      vec3 v = max(c, vec3(0.0));
      vec3 cutoff = step(vec3(0.0031308), v);
      return mix(v * 12.92, 1.055 * pow(max(v, vec3(1e-5)), vec3(1.0 / 2.4)) - 0.055, cutoff);
    }

    vec3 linearToOklab(vec3 c) {
      float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
      float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
      float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
      float lc = pow(max(l, 1e-5), 1.0 / 3.0);
      float mc = pow(max(m, 1e-5), 1.0 / 3.0);
      float sc = pow(max(s, 1e-5), 1.0 / 3.0);
      return vec3(
        0.2104542553 * lc + 0.7936177850 * mc - 0.0040720468 * sc,
        1.9779984951 * lc - 2.4285922050 * mc + 0.4505937099 * sc,
        0.0259040371 * lc + 0.7827717662 * mc - 0.8086757660 * sc
      );
    }

    vec3 oklabToLinear(vec3 c) {
      float lc = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
      float mc = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
      float sc = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
      float l = lc * lc * lc;
      float m = mc * mc * mc;
      float s = sc * sc * sc;
      return vec3(
         4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
      );
    }

    vec3 mixOklab(vec3 a, vec3 b, float t) {
      vec3 labA = linearToOklab(srgbToLinear(a));
      vec3 labB = linearToOklab(srgbToLinear(b));
      return linearToSrgb(oklabToLinear(mix(labA, labB, t)));
    }

    vec4 gradientAt(float t) {
      vec4 a = u_colors[0];
      vec4 b = u_colors[1];
      float s0 = u_stops.x;
      float s1 = u_stops.y;
      if (t >= u_stops.z) {
        a = u_colors[2];
        b = u_colors[3];
        s0 = u_stops.z;
        s1 = u_stops.w;
      } else if (t >= u_stops.y) {
        a = u_colors[1];
        b = u_colors[2];
        s0 = u_stops.y;
        s1 = u_stops.z;
      }
      float amt = clamp((t - s0) / max(s1 - s0, 0.0001), 0.0, 1.0);
      amt = amt * amt * (3.0 - 2.0 * amt);
      return vec4(mixOklab(a.rgb, b.rgb, amt), 1.0);
    }

    float spreadCoordinate(float raw) {
      return clamp((raw - 0.5) * 3.0 + 0.5, 0.0, 1.0);
    }

    float balanceRemap(float coord) {
      float balance = clamp(u_gradientBalance, -1.0, 1.0);
      float expVal = pow(4.0, balance);
      return pow(clamp(coord, 1e-5, 1.0), 1.0 / expVal);
    }

    void main() {
      float detail = clamp(u_detail, 0.0, 5.0);
      float rotationTime = u_time * max(u_rotationSpeed, 0.0);
      float morphTime = u_time * max(u_morphSpeed, 0.0);
      int mat = int(u_material + 0.5);
      int method = int(u_gradientMethod + 0.5);

      vec3 dir = normalize(v_baseDir);
      float field = heightField(dir, detail);

      vec3 objNormal = twistedFieldNormal(dir, detail);
      vec3 normal = normalize(animatedOrientation(objNormal, rotationTime));
      vec3 viewDir = normalize(vec3(0.0, 0.0, 3.0) - v_worldPos);
      float facing = max(dot(normal, viewDir), 0.0);

      float gradCoord = 0.0;
      if (method == 2) {
        gradCoord = 1.0 - facing;
      } else if (method == 1) {
        vec3 p = dir * 1.18 + vec3(-2.4, 4.1, 1.6) + gradientDomainMotion(morphTime);
        vec3 broadWarp = warpVector(p * 0.42 + vec3(3.2, -1.7, 2.5) + warpDomainMotion(morphTime * 0.71) * 0.19) * 0.16;
        gradCoord = spreadCoordinate(fbm(p + broadWarp) * 0.5 + 0.5);
      } else {
        gradCoord = spreadCoordinate(field * 0.5 + 0.5);
      }

      float t = balanceRemap(gradCoord);
      vec4 baseColor = gradientAt(t);

      if (mat == 0) {
        gl_FragColor = baseColor;
        return;
      }

      vec3 keyDir = normalize(vec3(-0.45, 0.7, 0.65));
      vec3 fillDir = normalize(vec3(0.5, -0.3, 0.4));
      vec3 halfDir = normalize(keyDir + viewDir);
      float key = max(dot(normal, keyDir), 0.0);
      float fill = max(dot(normal, fillDir), 0.0) * 0.22;
      float highlight = max(dot(normal, halfDir), 0.0);

      if (mat == 4) {
        float fresnel = pow(max(1.0 - facing, 1e-5), 3.0);
        float dispersion = 0.025 + fresnel * 0.075;
        vec3 refracted = vec3(
          gradientAt(clamp(t + dispersion, 0.0, 1.0)).r,
          gradientAt(t).g,
          gradientAt(clamp(t - dispersion, 0.0, 1.0)).b
        );
        float filmPhase = (1.0 - facing) * 18.0 + field * 7.0 + morphTime * 0.18;
        vec3 filmColor = 0.5 + 0.5 * cos(vec3(filmPhase, filmPhase + 2.094, filmPhase + 4.188));
        vec3 reflDir = reflect(-viewDir, normal);
        vec3 envColor = mix(vec3(0.05, 0.03, 0.14), vec3(0.32, 0.66, 0.96), clamp(reflDir.y * 0.5 + 0.5, 0.0, 1.0));
        float glassHi = pow(max(highlight, 1e-5), 120.0);
        vec3 glassColor = refracted * (0.30 + facing * 0.50) + filmColor * (0.14 + fresnel * 0.36)
                        + envColor * (0.12 + fresnel * 0.62) + vec3(glassHi * 0.85);
        gl_FragColor = vec4(mix(baseColor.rgb, glassColor, u_shading), 1.0);
        return;
      }

      float ambientAmt = 0.40;
      float diffuseAmt = 0.60;
      float specAmt = 0.14;
      float specPow = 22.0;
      float rimAmt = 0.07;
      float rimPow = 2.8;
      float metallic = 0.0;

      if (mat == 2) {
        ambientAmt = 0.34; diffuseAmt = 0.60; specAmt = 0.42; specPow = 72.0; rimAmt = 0.14; rimPow = 2.2;
      } else if (mat == 3) {
        ambientAmt = 0.26; diffuseAmt = 0.46; specAmt = 0.66; specPow = 54.0; rimAmt = 0.20; rimPow = 1.8; metallic = 0.85;
      }

      float spec = pow(max(highlight, 1e-5), specPow) * specAmt;
      float rim = pow(max(1.0 - facing, 1e-5), rimPow) * rimAmt;
      vec3 diff = baseColor.rgb * (ambientAmt + (key + fill) * diffuseAmt);
      vec3 refl = mix(vec3(spec + rim), baseColor.rgb * (spec + rim * 1.25), metallic);
      gl_FragColor = vec4(mix(baseColor.rgb, diff + refl, u_shading), 1.0);
    }
  `;

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error("Figma Moving Gradient shader error:", gl.getShaderInfoLog(sh));
      return null;
    }
    return sh;
  }

  const vs = compileShader(gl.VERTEX_SHADER, VS_MESH);
  const fs = compileShader(gl.FRAGMENT_SHADER, FS_MESH);
  if (!vs || !fs) return;

  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.error("Program link error:", gl.getProgramInfoLog(prog));
    return;
  }
  gl.useProgram(prog);

  // Build 6-face subdivided cube-sphere (52x52 per face -> 16,854 vertices, fits Uint16 universally)
  const faces = [
    { right: [0, 0, -1], up: [0, 1, 0] },
    { right: [0, 0, 1], up: [0, 1, 0] },
    { right: [1, 0, 0], up: [0, 0, -1] },
    { right: [1, 0, 0], up: [0, 0, 1] },
    { right: [1, 0, 0], up: [0, 1, 0] },
    { right: [-1, 0, 0], up: [0, 1, 0] },
  ];
  const resolution = 52;
  const vertsPerFace = (resolution + 1) * (resolution + 1);
  const vertices = new Float32Array(faces.length * vertsPerFace * 3);
  const indices = new Uint16Array(faces.length * resolution * resolution * 6);
  let vOff = 0;
  let iOff = 0;

  for (let f = 0; f < faces.length; f++) {
    const right = faces[f].right;
    const up = faces[f].up;
    const fwd = [
      right[1] * up[2] - right[2] * up[1],
      right[2] * up[0] - right[0] * up[2],
      right[0] * up[1] - right[1] * up[0],
    ];
    const baseIdx = vOff / 3;

    for (let r = 0; r <= resolution; r++) {
      const v = (r / resolution) * 2 - 1;
      for (let c = 0; c <= resolution; c++) {
        const u = (c / resolution) * 2 - 1;
        const x = fwd[0] + right[0] * u + up[0] * v;
        const y = fwd[1] + right[1] * u + up[1] * v;
        const z = fwd[2] + right[2] * u + up[2] * v;
        const x2 = x * x, y2 = y * y, z2 = z * z;
        vertices[vOff] = x * Math.sqrt(1 - y2 / 2 - z2 / 2 + (y2 * z2) / 3);
        vertices[vOff + 1] = y * Math.sqrt(1 - z2 / 2 - x2 / 2 + (z2 * x2) / 3);
        vertices[vOff + 2] = z * Math.sqrt(1 - x2 / 2 - y2 / 2 + (x2 * y2) / 3);
        vOff += 3;
      }
    }

    const rowSize = resolution + 1;
    for (let r = 0; r < resolution; r++) {
      for (let c = 0; c < resolution; c++) {
        const a = baseIdx + r * rowSize + c;
        const b = a + 1;
        const d = a + rowSize;
        const e = d + 1;
        indices[iOff++] = a;
        indices[iOff++] = b;
        indices[iOff++] = e;
        indices[iOff++] = a;
        indices[iOff++] = e;
        indices[iOff++] = d;
      }
    }
  }

  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

  const posLoc = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 0, 0);

  const U = {
    detail: gl.getUniformLocation(prog, "u_detail"),
    time: gl.getUniformLocation(prog, "u_time"),
    aspect: gl.getUniformLocation(prog, "u_aspect"),
    zoom: gl.getUniformLocation(prog, "u_zoom"),
    morphSpeed: gl.getUniformLocation(prog, "u_morphSpeed"),
    material: gl.getUniformLocation(prog, "u_material"),
    rotationSpeed: gl.getUniformLocation(prog, "u_rotationSpeed"),
    gradientBalance: gl.getUniformLocation(prog, "u_gradientBalance"),
    shading: gl.getUniformLocation(prog, "u_shading"),
    warp: gl.getUniformLocation(prog, "u_warp"),
    intensity: gl.getUniformLocation(prog, "u_intensity"),
    twist: gl.getUniformLocation(prog, "u_twist"),
    gradientMethod: gl.getUniformLocation(prog, "u_gradientMethod"),
    colors: gl.getUniformLocation(prog, "u_colors"),
    stops: gl.getUniformLocation(prog, "u_stops"),
  };

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LESS);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  gl.frontFace(gl.CCW);

  function computeZoom(aspect, zoomPercent) {
    const maximumZoom = 10;
    const diagonal = Math.sqrt(1 + aspect * aspect);
    const safeRadius = 0.72;
    const cameraDistance = 3;
    const baseFocalLength = 1.73;
    const targetFocalLength = baseFocalLength * 4;
    const requiredRadius =
      (cameraDistance * diagonal) /
      Math.sqrt(targetFocalLength * targetFocalLength + diagonal * diagonal);
    const sphereScale = Math.max(0.82, requiredRadius / safeRadius);
    const conservativeRadius = Math.min(cameraDistance - 0.001, sphereScale * safeRadius);
    const perspectiveDepth = Math.sqrt(
      Math.max(0.0001, cameraDistance * cameraDistance - conservativeRadius * conservativeRadius)
    );
    const minCoverZoom = Math.min(
      maximumZoom,
      Math.max(0.5, ((diagonal * perspectiveDepth) / (baseFocalLength * conservativeRadius)) * 1.12)
    );
    const minZoom = Math.min(maximumZoom, Math.max(0.5, minCoverZoom * 0.65));
    const progress = Math.min(1, Math.max(0, zoomPercent / 100));
    return Math.min(maximumZoom, Math.max(minZoom, minZoom * Math.pow(maximumZoom / minZoom, progress)));
  }

  let aspect = 1.77;
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.35);
    canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
    aspect = canvas.width / Math.max(canvas.height, 1);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  let rafId = 0;
  let elapsedSec = 4.2; // Start at an already sculpted fluid frame
  let lastNow = performance.now();

  function renderFrame(now) {
    const dt = Math.min(0.05, (now - lastNow) * 0.001);
    lastNow = now;
    if (motionEnabled) {
      elapsedSec += dt;
    }

    const p = PRESETS[activePresetKey] || PRESETS.ocean;
    const flatColors = new Float32Array(16);
    for (let i = 0; i < 4; i++) {
      flatColors.set(p.stops[i].color, i * 4);
    }

    gl.clearColor(p.stops[0].color[0], p.stops[0].color[1], p.stops[0].color[2], 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.uniform1f(U.detail, p.detail);
    gl.uniform1f(U.time, elapsedSec);
    gl.uniform1f(U.aspect, aspect);
    gl.uniform1f(U.zoom, computeZoom(aspect, p.zoomPercent));
    gl.uniform1f(U.morphSpeed, p.morphSpeed);
    gl.uniform1f(U.material, p.material);
    gl.uniform1f(U.rotationSpeed, p.rotationSpeed);
    gl.uniform1f(U.gradientBalance, p.gradientBalance);
    gl.uniform1f(U.shading, p.shading);
    gl.uniform1f(U.warp, p.warp);
    gl.uniform1f(U.intensity, p.intensity);
    gl.uniform1f(U.twist, p.twist);
    gl.uniform1f(U.gradientMethod, p.gradientMethod);
    gl.uniform4fv(U.colors, flatColors);
    gl.uniform4f(U.stops, p.stops[0].pos, p.stops[1].pos, p.stops[2].pos, p.stops[3].pos);

    gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);

    if (motionEnabled) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  resize();
  syncToggleUI();
  renderFrame(performance.now());

  window.addEventListener("resize", () => {
    resize();
    if (!motionEnabled) renderFrame(performance.now());
  });

  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      motionEnabled = !motionEnabled;
      localStorage.setItem(MOTION_KEY, motionEnabled ? "on" : "off");
      syncToggleUI();
      cancelAnimationFrame(rafId);
      lastNow = performance.now();
      renderFrame(lastNow);
    });
  }

  if (presetSelect) {
    presetSelect.addEventListener("change", (e) => {
      const val = e.target.value;
      if (PRESETS[val]) {
        activePresetKey = val;
        localStorage.setItem(PRESET_KEY, val);
        if (!motionEnabled) renderFrame(performance.now());
      }
    });
  }
})();
