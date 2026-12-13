/* blackhole5.js — Interstellar 式开场（粒子四面八方吸入 → 涌出成字 → 实体化），收尾时粒子黑洞按原图 (blackhole.jpg) 的亮度分布落位并取像素颜色，
   与原图交叉淡入无缝衔接；"o" 的位置以回退 SVG 盒子为唯一占位。无状态 GPU 粒子，单 draw call。?t=秒 冻结（截图用）。 */
(function () {
  const old = document.getElementById('blackhole'); const svgEl = document.getElementById('blackhole-fallback');
  if (!old) return;
  const imgHref = svgEl && svgEl.querySelector('image') ? (svgEl.querySelector('image').getAttribute('href') || svgEl.querySelector('image').getAttributeNS('http://www.w3.org/1999/xlink', 'href')) : 'blackhole.jpg';
  const canvas = document.createElement('canvas'); canvas.id = 'bh-full';
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:1;pointer-events:none;';
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) { document.documentElement.classList.remove('bh-pending'); old.style.display = 'none'; if (svgEl) svgEl.style.display = ''; return; }  // 无 WebGL: 直接用原图
  document.body.classList.add('bh-intro');   // 开场期间隐藏按钮, 实体化后浮现
  const st = document.createElement('style');
  st.textContent = 'body>*:not(#bh-full):not(.market-bar){position:relative;z-index:2}.logo #blackhole{display:none}.logo #blackhole-fallback{opacity:0;transition:opacity 1.2s ease}.logo.bh-ready>span{visibility:hidden;opacity:0;transition:opacity 1.1s ease}.logo.bh-solid>span{visibility:visible;opacity:1}.logo.bh-solid #blackhole-fallback{opacity:1}';
  document.head.appendChild(st); document.body.appendChild(canvas);
  if (svgEl) svgEl.style.display = '';   // 由 class 控制淡入; 它的盒子就是 "o" 的位置
  const q = new URLSearchParams(location.search), FREEZE = q.has('t') ? parseFloat(q.get('t')) : null;

  const N_TEXT = 26000, N_DISK = 22000, N_RING = 6000, N = N_TEXT + N_DISK + N_RING, STRIDE = 12;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const VS = `
    attribute vec2 aHome; attribute vec4 aSeed; attribute vec3 aKind; attribute vec3 aCol;
    uniform float u_t; uniform vec2 u_hole; uniform float u_holeR; uniform float u_aspect; uniform float u_dpr;
    varying vec3 v_col; varying float v_a;
    vec2 rot(vec2 v, float a){ float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
    void main(){
      float kind = aKind.x; vec2 pos; vec3 col; float alpha; float size = aKind.z; float lum = aKind.y;
      float tilt = smoothstep(1.0, 3.8, u_t);          // 侧面 → 接近正面 (停在大约 25°, 贴合原图的倾斜盘)
      float inc = mix(1.5708, 0.42, tilt);
      float ds  = mix(3.4, 1.9, tilt);
      float lensW = pow(sin(inc), 1.5);
      float fadeIn = smoothstep(0.0, 1.0, u_t);
      float fit = smoothstep(6.4, 7.4, u_t);           // 粒子按原图亮度分布落位
      float solid = smoothstep(7.0, 8.0, u_t);         // 实体化: 粒子淡出, DOM 文字 + 原图淡入
      vec3 outer = vec3(0.85, 0.33, 0.08), mid = vec3(1.00, 0.55, 0.15), inner = vec3(1.00, 0.92, 0.70);
      if (kind < 0.5) {
        // 文字粒子: 整页随机散布 → 四面八方螺旋吸入黑洞 (1.2–4.2s, 错峰) → 驻留视界 → 涌出到字形 (4.8–7.3s) → 实体化时淡出
        vec2 d = aHome - u_hole; float L = max(length(d), 1e-4); float ang = atan(d.y, d.x);
        vec2 scatter = vec2(mix(-1.15, 1.15, aSeed.x) * u_aspect, mix(-1.15, 1.15, aSeed.y));
        vec2 ds2 = scatter - u_hole; float Ls = max(length(ds2), 1e-4); float angs = atan(ds2.y, ds2.x);
        float pin = clamp((u_t - 1.2 - 0.6 * aSeed.z) / 2.4, 0.0, 1.0); float pinS = smoothstep(0.0, 1.0, pin);
        float e = clamp((u_t - 4.8 - 0.5 * aSeed.x) / 2.0, 0.0, 1.0);
        vec3 dust = vec3(0.62, 0.74, 1.0), hot = vec3(1.0, 0.62, 0.25), white = vec3(1.0, 0.95, 0.85), cool = vec3(0.80, 0.88, 1.0);
        if (pin <= 0.0) { pos = scatter; col = dust; alpha = (0.18 + 0.3 * aSeed.w) * fadeIn; }
        else if (pin < 1.0) {
          float r = Ls * (1.0 - pow(pinS, 0.72)); float th = angs + 3.0 * pow(pinS, 1.6);
          pos = u_hole + vec2(cos(th), sin(th)) * r;
          col = mix(dust, hot, smoothstep(0.2, 0.7, pinS)); col = mix(col, white, smoothstep(0.75, 1.0, pinS));
          alpha = mix(0.18 + 0.3 * aSeed.w, 0.9, smoothstep(0.3, 1.0, pinS)) * fadeIn;
        } else if (e <= 0.0) { float a2 = ang + u_t * 7.0; pos = u_hole + vec2(cos(a2), sin(a2)) * u_holeR * 1.25; col = white; alpha = 0.5 * fadeIn; }
        else if (e < 1.0) { float r = L * pow(e, 0.6); float th = ang - 1.2 * (1.0 - e); pos = u_hole + vec2(cos(th), sin(th)) * r; col = mix(white, cool, e); alpha = 0.55 + 0.45 * aSeed.w; }
        else { pos = aHome; col = cool; alpha = 0.55 + 0.45 * aSeed.w; }
        alpha *= 1.0 - solid;
      } else {
        // 黑洞粒子 (盘 + 光子环): 动态吸积盘 → 收尾按原图采样位置/颜色落位 (旋入)
        float f = aSeed.x;
        float r = u_holeR * mix(1.12, ds, pow(f, 0.6));
        float phi = aSeed.y * 6.2831853 + u_t * (0.7 + 0.9 * (1.0 - f));
        vec2 proj = vec2(r * cos(phi), r * sin(phi) * cos(inc) + u_holeR * 0.02 * (aSeed.w - 0.5) * sin(inc));
        proj = rot(proj, mix(0.0, -0.45, tilt));                       // 终态倾斜盘, 像原图
        float back = step(0.0, sin(phi));
        float top = step(0.3, aSeed.w);
        float Ra = u_holeR * mix(1.02 + 0.08 * f, 1.08 + 0.38 * f, top);
        float th = mix(-phi, phi, top);
        vec2 lensed = vec2(Ra * cos(th), Ra * sin(th));
        vec2 dyn = mix(proj, lensed, lensW * back);
        float b = (0.25 + 1.1 * pow(1.0 - f, 1.5)) * (1.0 + 0.6 * cos(phi));      // 右侧更亮 (原图)
        float arcDim = mix(0.7, mix(0.4, 1.3, top), lensW * back) * mix(0.62, 1.0, lensW);
        vec3 dynCol = mix(outer, mid, smoothstep(0.0, 0.55, 1.0 - f)); dynCol = mix(dynCol, inner, smoothstep(0.55, 0.95, 1.0 - f));
        float dynAlpha = b * fadeIn * arcDim;
        if (kind > 1.5) { float rr = u_holeR * (1.0 + 0.015 * aSeed.x); float tt = aSeed.y * 6.2831853 + u_t * 0.6; dyn = vec2(rr * cos(tt), rr * sin(tt)); dynCol = vec3(1.0, 0.82, 0.50); dynAlpha = (0.8 + 0.6 * aSeed.z) * (1.0 + 0.6 * cos(tt)) * fadeIn; }
        vec2 rel = rot(aHome - u_hole, (1.0 - fit) * 1.2);
        pos = u_hole + mix(dyn, rel, fit);
        col = mix(dynCol, aCol, fit);
        alpha = mix(dynAlpha, 0.35 + 1.5 * lum, fit) * (1.0 - solid);
        size *= mix(1.0, 0.9, fit);
      }
      v_col = col; v_a = alpha;
      gl_Position = vec4(pos.x / u_aspect, pos.y, 0.0, 1.0);
      gl_PointSize = max(1.0, size * u_dpr);
    }`;
  const FS = `
    precision mediump float; varying vec3 v_col; varying float v_a;
    void main(){ vec2 d = gl_PointCoord - 0.5; float dist = length(d) * 2.0; if (dist > 1.0) discard;
      float soft = exp(-dist * dist * 4.5); gl_FragColor = vec4(v_col * soft * v_a, soft * v_a); }`;
  function sh(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog); gl.useProgram(prog);
  const U = n => gl.getUniformLocation(prog, n); const uT = U('u_t'), uHole = U('u_hole'), uHR = U('u_holeR'), uAsp = U('u_aspect'), uDpr = U('u_dpr');
  gl.uniform1f(uDpr, dpr); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);

  // 原图采样: 复刻 SVG 的裁切 (120 盒, 图像平移 5,8, 圆形遮罩 r=50 @60,60), 按亮度^1.3 重要性采样 → 位置(高度单位, 相对洞心) + 像素颜色 + 亮度
  let imgSamples = null;
  function loadImgSamples(holeR) {
    return new Promise(res => { const im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = () => { try {
        const S = 120, c = document.createElement('canvas'); c.width = S; c.height = S; const x = c.getContext('2d');
        const sc = Math.max(S / im.naturalWidth, S / im.naturalHeight); const w = im.naturalWidth * sc, h = im.naturalHeight * sc;
        x.drawImage(im, (S - w) / 2 + 5, (S - h) / 2 + 8, w, h);
        const d = x.getImageData(0, 0, S, S).data; const pts = [];
        for (let yy = 0; yy < S; yy++) for (let xx = 0; xx < S; xx++) { const dx = xx + 0.5 - 60, dy = yy + 0.5 - 60; if (dx * dx + dy * dy > 50 * 50) continue;
          const o = (yy * S + xx) * 4, r = d[o] / 255, g = d[o + 1] / 255, b = d[o + 2] / 255; if (d[o + 3] < 128) continue;
          const lum = 0.299 * r + 0.587 * g + 0.114 * b; pts.push({ x: dx / 50 * holeR, y: -dy / 50 * holeR, r, g, b, lum, w: Math.pow(lum, 1.3) + 0.004 }); }
        let tot = 0; pts.forEach(p => tot += p.w); pts.forEach(p => p.c = (p.c || 0) + 0); let acc = 0; pts.forEach(p => { acc += p.w / tot; p.c = acc; });
        imgSamples = pts.length ? pts : null; } catch (e) { imgSamples = null; } res(); };
      im.onerror = () => res(); im.src = imgHref; });
  }
  const pick = () => { const t = Math.random(); let lo = 0, hi = imgSamples.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (imgSamples[m].c < t) lo = m + 1; else hi = m; } return imgSamples[lo]; };

  function layout() {
    const vw = innerWidth, vh = innerHeight, A = vw / vh, toX = px => (px - vw / 2) / (vh / 2), toY = py => (vh / 2 - py) / (vh / 2);
    const els = Array.from(document.querySelectorAll('.logo > span'));
    const cs = getComputedStyle(els[0]); const font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const hr = svgEl.getBoundingClientRect(); const hole = [toX(hr.left + hr.width / 2), toY(hr.top + hr.height / 2)];
    const holeR = (hr.width * 50 / 120) / (vh / 2);            // 原图可见圆半径 (r=50/120)
    const cand = [];
    els.forEach(el => { const r = el.getBoundingClientRect(); const c = document.createElement('canvas'); c.width = Math.ceil(r.width * dpr); c.height = Math.ceil(r.height * dpr);
      const x = c.getContext('2d'); x.scale(dpr, dpr); x.font = font; try { x.letterSpacing = cs.letterSpacing; } catch (e) {}
      x.fillStyle = '#fff'; x.textBaseline = 'middle'; x.fillText(el.textContent, 0, r.height / 2 + parseFloat(cs.fontSize) * 0.04);
      const img = x.getImageData(0, 0, c.width, c.height).data; const step = 2;
      for (let yy = 0; yy < c.height; yy += step) for (let xx = 0; xx < c.width; xx += step) if (img[(yy * c.width + xx) * 4 + 3] > 128) cand.push([toX(r.left + xx / dpr), toY(r.top + yy / dpr)]);
    });
    return { A, hole, holeR, cand };
  }
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); const data = new Float32Array(N * STRIDE);
  let ready = false;
  async function build() {
    const { A, hole, holeR, cand } = layout(); if (!cand.length) return false;
    if (!imgSamples) await loadImgSamples(holeR);
    for (let i = 0; i < N; i++) { const o = i * STRIDE, text = i < N_TEXT, ring = i >= N_TEXT + N_DISK;
      if (text) { const c = cand[(Math.random() * cand.length) | 0]; data[o] = c[0]; data[o + 1] = c[1]; data[o + 9] = data[o + 10] = data[o + 11] = 1; }
      else if (imgSamples) { const p = pick(); data[o] = hole[0] + p.x; data[o + 1] = hole[1] + p.y; data[o + 9] = p.r; data[o + 10] = p.g; data[o + 11] = p.b; data[o + 7] = p.lum; }
      else { const a = Math.random() * 6.2831853, rr = holeR * (0.45 + 0.55 * Math.sqrt(Math.random())); data[o] = hole[0] + Math.cos(a) * rr; data[o + 1] = hole[1] + Math.sin(a) * rr; data[o + 9] = 1; data[o + 10] = 0.6; data[o + 11] = 0.2; data[o + 7] = 0.6; }
      for (let k = 2; k < 6; k++) data[o + k] = Math.random();
      data[o + 6] = text ? 0 : ring ? 2 : 1; if (text) data[o + 7] = Math.random(); data[o + 8] = text ? 1.0 + Math.random() * 1.1 : ring ? 0.9 + Math.random() * 0.9 : 0.45 + Math.random() * 0.9; }
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const B = STRIDE * 4; const at = (n, sz, off) => { const a = gl.getAttribLocation(prog, n); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, sz, gl.FLOAT, false, B, off); };
    at('aHome', 2, 0); at('aSeed', 4, 8); at('aKind', 3, 24); at('aCol', 3, 36);
    gl.uniform2f(uHole, hole[0], hole[1]); gl.uniform1f(uHR, holeR); gl.uniform1f(uAsp, A);
    canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr; gl.viewport(0, 0, canvas.width, canvas.height);
    document.querySelector('.logo').classList.add('bh-ready'); ready = true;
    document.documentElement.classList.remove('bh-pending');   // 粒子即将画第一帧 → 交接 (此前首屏隐藏静态 logo/按钮, 避免先闪一下静态页)
    return true;
  }
  const logoEl = document.querySelector('.logo');
  function render(t) { gl.clear(gl.COLOR_BUFFER_BIT); gl.uniform1f(uT, t); gl.drawArrays(gl.POINTS, 0, N); if (t >= 7.0 && !logoEl.classList.contains('bh-solid')) logoEl.classList.add('bh-solid'); }
  const t0 = performance.now();
  async function start() { if (!await build()) return; if (FREEZE !== null) { render(FREEZE); window.__BH_READY__ = true; return; } requestAnimationFrame(function loop(now) { const t = (now - t0) / 1000; render(t); window.__BH_READY__ = true; if (t < 8.6) requestAnimationFrame(loop); else { gl.clear(gl.COLOR_BUFFER_BIT); window.__BH_DONE__ = true; } }); }
  (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(start);
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (ready) { build().then(ok => { if (ok && FREEZE !== null) render(FREEZE); }); } }, 150); });
})();
