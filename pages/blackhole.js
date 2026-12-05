/* blackhole.js — WebGL 粒子黑洞：粒子沿开普勒式螺旋加速汇入事件视界 + 光子环
   无状态 GPU 粒子（位置由时间函数生成），单 draw call；canvas 透明，CSS drop-shadow 保留主页的蓝色光晕。 */
(function () {
  const canvas = document.getElementById('blackhole');
  if (!canvas) return;
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) { canvas.style.display = 'none'; const svg = document.getElementById('blackhole-fallback'); if (svg) svg.style.display = ''; return; }

  const N_INFALL = 42000, N_RING = 7000, N = N_INFALL + N_RING;
  const dpr = Math.min(window.devicePixelRatio || 1, 2), SIZE = 120;
  canvas.width = SIZE * dpr; canvas.height = SIZE * dpr;

  const VS = `
    attribute vec4 a_a;   // r0, th0, spd, size
    attribute vec2 a_b;   // kind (0 infall, 1 ring), hue
    uniform float u_t; uniform float u_dpr;
    varying float v_u; varying float v_kind; varying float v_hue; varying float v_b;
    const float R_OUT = 0.97, R_IN = 0.30;
    void main(){
      float kind = a_b.x; vec2 pos; float u = 0.0; float bright;
      if (kind < 0.5) {
        float period = 11.0 / a_a.z;                       // 每粒子 8–18s 落入一次
        u = fract(a_a.x + u_t / period);
        float r = mix(R_OUT, R_IN * 0.80, pow(u, 0.72));   // 半径收缩
        float th = a_a.y + (1.6 + 2.2 * a_a.z) * pow(u, 1.7) * 6.2831853;  // 越近转越快
        pos = vec2(cos(th), sin(th)) * r;
        bright = smoothstep(0.0, 0.15, u) * (1.0 - smoothstep(0.84, 1.0, u)) * (0.18 + 1.9 * pow(u, 2.4));
      } else {
        float r = R_IN * (1.0 + 0.035 * a_a.x);            // 紧贴视界的环
        float th = a_a.y + u_t * (0.45 + 0.4 * a_a.z);
        pos = vec2(cos(th), sin(th)) * r;
        bright = 0.55 + 0.7 * a_a.z;
      }
      v_u = u; v_kind = kind; v_hue = a_b.y; v_b = bright;
      gl_Position = vec4(pos.x, -pos.y, 0.0, 1.0);
      gl_PointSize = max(1.0, a_a.w * (0.75 + 1.0 * u) * u_dpr);
    }`;
  const FS = `
    precision mediump float;
    varying float v_u; varying float v_kind; varying float v_hue; varying float v_b;
    void main(){
      vec2 d = gl_PointCoord - 0.5; float dist = length(d) * 2.0;
      if (dist > 1.0) discard;
      float soft = exp(-dist * dist * 4.5);
      float t = clamp(v_u, 0.0, 1.0);
      vec3 outer = vec3(0.80, 0.30, 0.08), mid = vec3(1.00, 0.58, 0.18), inner = vec3(1.00, 0.90, 0.62), ring = vec3(1.00, 0.82, 0.50);
      vec3 col = mix(outer, mid, smoothstep(0.0, 0.55, t));
      col = mix(col, inner, smoothstep(0.55, 0.96, t));
      if (v_kind > 0.5) col = ring;
      col *= 0.85 + 0.3 * v_hue;
      gl_FragColor = vec4(col * soft * v_b, soft * v_b);
    }`;
  function sh(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog); gl.useProgram(prog);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const data = new Float32Array(N * 6);
  for (let i = 0; i < N; i++) {
    const ring = i >= N_INFALL, o = i * 6;
    data[o] = Math.random(); data[o + 1] = Math.random() * Math.PI * 2; data[o + 2] = 0.6 + Math.random() * 0.9;
    data[o + 3] = ring ? 0.9 + Math.random() * 0.9 : 0.6 + Math.random() * 1.5;
    data[o + 4] = ring ? 1 : 0; data[o + 5] = Math.random();
  }
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const aA = gl.getAttribLocation(prog, 'a_a'), aB = gl.getAttribLocation(prog, 'a_b'), uT = gl.getUniformLocation(prog, 'u_t'), uDpr = gl.getUniformLocation(prog, 'u_dpr');
  gl.enableVertexAttribArray(aA); gl.vertexAttribPointer(aA, 4, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(aB); gl.vertexAttribPointer(aB, 2, gl.FLOAT, false, 24, 16);
  gl.uniform1f(uDpr, dpr); gl.viewport(0, 0, canvas.width, canvas.height);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);   // 加性发光
  const t0 = performance.now(); let frames = 0;
  (function loop(now) {
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uT, (now - t0) / 1000);
    gl.drawArrays(gl.POINTS, 0, N); frames++;
    if (frames === 3 && window.__BH_READY__ !== undefined) window.__BH_READY__ = true;
    requestAnimationFrame(loop);
  })(t0);
})();
