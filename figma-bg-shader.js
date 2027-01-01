(() => {
  "use strict";

  // Ported from Figma official "Glowing wave" shader (26f994fa-8aff-404a-9ca4-1c61beb152c1)
  // Renders multi-layered luminous ocean-trend waves over the exported Figma background.
  const STORAGE_KEY = "stockTest2027_motionBg_v1";
  const canvas = document.getElementById("figmaShaderCanvas");
  const toggleBtn = document.getElementById("toggleMotionBgBtn");
  if (!canvas) return;

  const prefersReduced =
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let motionEnabled = localStorage.getItem(STORAGE_KEY)
    ? localStorage.getItem(STORAGE_KEY) === "on"
    : !prefersReduced;

  function syncToggleLabel() {
    if (!toggleBtn) return;
    toggleBtn.textContent = motionEnabled ? "✨ 動態極光：開" : "✨ 動態極光：關";
    toggleBtn.setAttribute("aria-pressed", String(motionEnabled));
    canvas.style.opacity = motionEnabled ? "0.78" : "0.28";
  }

  // Try WebGL first (exact port of Figma Glowing wave distance + glow attenuation math)
  const gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: true });
  let rafId = 0;
  let startTime = performance.now();

  if (gl) {
    const vsSource = `
      attribute vec2 a_pos;
      void main() {
        gl_Position = vec4(a_pos, 0.0, 1.0);
      }
    `;

    // Adapted directly from Figma's Glowing wave fragment shader:
    // core = 1.0 - smoothstep(lineHalfWidth, lineHalfWidth + 1.0, distancePx)
    // glow = 1.0 - pow(clamp(distancePx / glowSpreadPx, 0.0, 1.0), 0.4)
    const fsSource = `
      precision mediump float;
      uniform vec2 u_res;
      uniform float u_time;

      vec4 evalWave(vec2 frag, vec2 centerFrac, float angleDeg, float wavelengthFrac,
                    float ampFrac, float phase, float glowIntensity, vec3 color, float alpha) {
        float w = max(u_res.x, 1.0);
        float h = max(u_res.y, 1.0);
        float aspect = w / h;
        vec2 pos = vec2(frag.x, (h - frag.y) * aspect);
        vec2 center = vec2(w * centerFrac.x, h * centerFrac.y * aspect);
        vec2 rel = pos - center;
        float rad = radians(angleDeg);
        float ca = cos(rad);
        float sa = sin(rad);
        float along = rel.x * ca + rel.y * sa;
        float across = -rel.x * sa + rel.y * ca;

        float wavelengthPx = max(1.0, w * wavelengthFrac);
        float waveNum = 6.2831853 / wavelengthPx;
        float ampPx = w * ampFrac;

        float waveY = ampPx * sin(waveNum * along + phase)
                    + (ampPx * 0.35) * sin(waveNum * 0.55 * along - phase * 0.7);
        float distPx = abs(across - waveY) / max(aspect * 0.65, 0.5);

        float core = 1.0 - smoothstep(1.2, 2.6, distPx);
        float glowSpread = 36.0 + glowIntensity * 68.0;
        float glow = 1.0 - pow(clamp(distPx / glowSpread, 0.0, 1.0), 0.42);
        float b = clamp(core * 0.85 + glow * glowIntensity * 0.42, 0.0, 1.0);
        float a = b * alpha;
        return vec4(color * a, a);
      }

      void main() {
        vec2 frag = gl_FragCoord.xy;
        vec4 w1 = evalWave(frag, vec2(0.50, 0.46), -11.0, 0.58, 0.036, u_time * 0.55, 1.15, vec3(0.22, 0.74, 0.97), 0.52);
        vec4 w2 = evalWave(frag, vec2(0.45, 0.58), -9.0,  0.72, 0.045, -u_time * 0.38 + 1.8, 1.05, vec3(0.06, 0.73, 0.51), 0.42);
        vec4 w3 = evalWave(frag, vec2(0.56, 0.34), -13.0, 0.66, 0.028, u_time * 0.32 + 3.4, 0.9, vec3(0.98, 0.44, 0.52), 0.24);
        vec4 sum = min(w1 + w2 + w3, vec4(1.0));
        gl_FragColor = sum;
      }
    `;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null;
    }

    const vs = compile(gl.VERTEX_SHADER, vsSource);
    const fs = compile(gl.FRAGMENT_SHADER, fsSource);
    const prog = gl.createProgram();
    if (vs && fs && prog) {
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.useProgram(prog);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );
      const posLoc = gl.getAttribLocation(prog, "a_pos");
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

      const uRes = gl.getUniformLocation(prog, "u_res");
      const uTime = gl.getUniformLocation(prog, "u_time");

      function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
        canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
        gl.viewport(0, 0, canvas.width, canvas.height);
      }

      function render(now) {
        const elapsed = (now - startTime) * 0.001;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform1f(uTime, motionEnabled ? elapsed : 1.2);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        if (motionEnabled) {
          rafId = requestAnimationFrame(render);
        }
      }

      resize();
      window.addEventListener("resize", () => {
        resize();
        if (!motionEnabled) render(performance.now());
      });

      syncToggleLabel();
      render(performance.now());

      if (toggleBtn) {
        toggleBtn.addEventListener("click", () => {
          motionEnabled = !motionEnabled;
          localStorage.setItem(STORAGE_KEY, motionEnabled ? "on" : "off");
          syncToggleLabel();
          cancelAnimationFrame(rafId);
          render(performance.now());
        });
      }
    }
  } else {
    syncToggleLabel();
  }
})();
