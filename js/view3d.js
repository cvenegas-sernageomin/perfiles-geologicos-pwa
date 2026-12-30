"use strict";
/* =============================================================================
   view3d.js — módulo 3D: la sección y sus datos sobre el relieve (Three.js)
   -----------------------------------------------------------------------------
   V3Math  geometría pura (también `require` en Node: pwa/test/test-view3d.js)
   View3D  escena, panel e interacción. Se abre sobre el mapa; el lienzo 2D queda
           abajo y cada cambio en él se refleja aquí (Profile.draw → schedule()).
   Escena: x = este, y = norte, z = cota, en km respecto del centro del modelo.
   La exageración vertical es la escala z del grupo `world`: los datos se calculan
   con sus ángulos verdaderos y se deforman junto con el relieve.
   ========================================================================== */
const V3Math = {
  R: Math.PI / 180,

  /** vectores unitarios del plano dip/dir: rumbo (regla de la mano derecha) y línea de manteo */
  planeAxes(dip, dir) {
    const d = dip * this.R, a = dir * this.R;
    return {
      strike: [Math.sin(a - Math.PI / 2), Math.cos(a - Math.PI / 2), 0],
      down: [Math.sin(a) * Math.cos(d), Math.cos(a) * Math.cos(d), -Math.sin(d)],
    };
  },

  /** esquinas de una tableta centrada en c con la orientación del plano (2r en el rumbo, 1,4r en el manteo) */
  tablet(c, dip, dir, r) {
    const { strike: u, down: v } = this.planeAxes(dip, dir);
    const p = (a, b) => [0, 1, 2].map((i) => c[i] + r * (a * u[i] + b * v[i]));
    return { corners: [p(-1, -0.7), p(1, -0.7), p(1, 0.7), p(-1, 0.7)], tick: [p(0, 0), p(0, 0.7)] };
  },

  /** dirección de manteo (°) que cumple el lado `side` (+1 hacia B) para un rumbo dado */
  dipDirFor(strike, side, azSection) {
    const a = (strike + 90) % 360, b = (strike + 270) % 360;
    return Math.cos((a - azSection) * this.R) * side >= 0 ? a : b;
  },

  /** lleva un punto [x,y,z] manteo abajo hasta la cota zb, sin pasar de `maxH` en horizontal */
  downDip(p, dip, dir, zb, maxH) {
    const t = Math.tan(Math.min(dip, 89.9) * this.R);
    const h = Math.min(Math.max(0, p[2] - zb) / t, maxH);
    const a = dir * this.R;
    return [p[0] + h * Math.sin(a), p[1] + h * Math.cos(a), p[2] - h * t];
  },

  /** parte una línea [[s,z]…] por la topografía: tramos bajo y sobre el terreno, recortada a [0,L] y z ≥ vlo */
  splitByTopo(pts, topo, L, vlo, step) {
    const q = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.abs(b[0] - a[0]) / step));
      for (let k = i ? 1 : 0; k <= n; k++) q.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    }
    const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const cut = (segs, f) => {            // conserva la parte con f ≥ 0
      const out = [];
      for (const [a, b] of segs) {
        const fa = f(a), fb = f(b);
        if (fa == null || fb == null || (fa < 0 && fb < 0)) continue;
        if (fa >= 0 && fb >= 0) { out.push([a, b]); continue; }
        const m = lerp(a, b, fa / (fa - fb));
        out.push(fa >= 0 ? [a, m] : [m, b]);
      }
      return out;
    };
    let segs = q.slice(1).map((b, i) => [q[i], b]);
    segs = cut(cut(cut(segs, (p) => p[0]), (p) => L - p[0]), (p) => p[1] - vlo);
    const d = (p) => { const z = topo(clampN(p[0], 0, L)); return z == null ? null : z - p[1]; };
    return { below: cut(segs, d), above: cut(segs, (p) => { const v = d(p); return v == null ? null : -v; }) };
  },

  /** recta con manteo aparente desde (s,z) hasta la base o el borde de la sección */
  faultLine(s, z, ap, side, vlo, L) {
    const t = Math.tan(Math.max(0, Math.min(ap, 89.99)) * this.R);
    const room = side > 0 ? L - s : s;
    const h = t > 1e-6 ? Math.min((z - vlo) / t, room) : room;
    return [[s, z], [s + side * h, z - h * t]];
  },

  /** color turbo aproximado (polinomio de Google, Apache-2.0); x en [0,1] → [r,g,b] 0–255 */
  turbo(x) {
    x = clampN(x, 0, 1);
    const p = (c) => Math.round(255 * clampN(c.reduceRight((s, k) => s * x + k, 0), 0, 1));
    return [
      p([0.13572138, 4.61539260, -42.66032258, 132.13108234, -152.94239396, 59.28637943]),
      p([0.09140261, 2.19418839, 4.84296658, -14.18503333, 4.27729857, 2.82956604]),
      p([0.10667330, 12.64194608, -60.58204836, 110.36276771, -89.90310912, 27.34824973]),
    ];
  },

  /** sombreado (az 315°, alt 45°) de una grilla con fila 0 al norte; NaN = sin dato */
  hillshade(z, nx, ny, cell) {
    const out = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const a = Math.max(0, i - 1), b = Math.min(nx - 1, i + 1), c = Math.max(0, j - 1), d = Math.min(ny - 1, j + 1);
      const gx = (z[j * nx + b] - z[j * nx + a]) / ((b - a) * cell);       // hacia el este
      const gy = (z[c * nx + i] - z[d * nx + i]) / ((d - c) * cell);       // hacia el norte
      // normal (−gx, −gy, 1) · luz (−½, ½, √½)
      out[j * nx + i] = Math.max(0, (gx * 0.5 - gy * 0.5 + Math.SQRT1_2) / Math.hypot(gx, gy, 1));
    }
    return out;
  },
};
function clampN(v, a, b) { return Math.max(a, Math.min(b, v)); }

if (typeof module === "object" && module.exports) module.exports = V3Math;

const View3D = typeof document === "undefined" ? null : {
  on: false,
  T: null,                 // THREE
  ctx: null,               // renderer, escena, cámara…
  model: null,             // recuadro y grilla del relieve
  secs: [],                // secciones dibujadas
  opt: { ve: 1, tex: null, alpha: 1, cut: -1, others: true, dips: true, pts: true, proj: true, lines: true, faults: true, labels: true, air: true },
  seq: 0,

  /* ================================ abrir / cerrar ============================ */
  bind() {
    try { Object.assign(this.opt, JSON.parse(localStorage.getItem("perfil.v3d") || "{}")); } catch { /* sin almacenamiento */ }
    $("btn3D").onclick = () => (this.on ? this.close() : this.open());
    // una herramienta del mapa necesita ver el mapa
    $("tools").addEventListener("click", (e) => {
      const b = e.target.closest(".tool");
      if (this.on && b && b.dataset.tool !== "move") this.close();
    });
    // cursor de la sección 2D → marca en la cortina 3D
    $("pf").addEventListener("mousemove", (e) => {
      if (!this.on || !Profile.geom) return;
      const g = Profile.geom, r = $("pf").getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      const ok = x >= g.x0 && x <= g.x1 && y >= g.y0 && y <= g.y1;
      this.setCursor(ok ? g.xToS(x) : null, ok ? g.yToZ(y) : null);
    });
    $("pf").addEventListener("mouseleave", () => this.setCursor(null));
    this.refresh = debounce(() => { if (this.on && this.ctx) this.rebuild().catch((e) => this.fail(e)); }, 220);
  },

  schedule() { if (this.on && this.refresh) this.refresh(); },
  savePrefs() { try { localStorage.setItem("perfil.v3d", JSON.stringify(this.opt)); } catch { /* sin almacenamiento */ } },
  msg(t, bad) { const el = $("v3msg"); if (el) { el.textContent = t || ""; el.hidden = !t; el.classList.toggle("bad", !!bad); } },
  fail(e) { console.error(e); this.msg("No se pudo armar el 3D: " + e.message, true); },

  loadLib() {
    if (window.THREE) return Promise.resolve(window.THREE);
    return this.libP || (this.libP = new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = "js/vendor/three/three.iife.min.js";
      s.onload = () => res(window.THREE);
      s.onerror = () => { this.libP = null; s.remove(); rej(new Error("no se pudo cargar el motor 3D")); };
      document.head.appendChild(s);
    }));
  },

  async open() {
    if (this.on) return;
    if (!State.trace) { toast("Primero marca la traza de la sección en el mapa.", "bad"); return; }
    this.on = true;
    const token = this.opening = {};
    document.body.classList.add("v3d");
    $("btn3D").classList.add("on");
    this.renderPanel();
    $("v3d").hidden = false;
    this.msg("Cargando el motor 3D…");
    try {
      this.T = await this.loadLib();
      if (!this.on || this.opening !== token) return;
      this.initScene();
      await this.rebuild();
    } catch (e) { if (this.on) this.fail(e); }
  },

  close() {
    this.on = false; this.seq++;
    document.body.classList.remove("v3d", "v3dbig");
    $("btn3D").classList.remove("on");
    $("v3d").hidden = true;
    const c = this.ctx;
    if (c) {
      c.ro.disconnect(); c.controls.dispose(); cancelAnimationFrame(c.raf);
      this.empty(c.world);
      c.renderer.dispose(); c.renderer.forceContextLoss();       // iOS limita los contextos vivos
    }
    this.ctx = this.model = this.cur = null; this.secs = [];
    $("v3d").innerHTML = "";
    View.map.invalidateSize();
  },

  /* ================================== escena ================================= */
  initScene() {
    const T = this.T, root = $("v3d"), canvas = $("v3cv");
    const renderer = new T.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(new T.Color(0x0d1117), 1);
    const scene = new T.Scene(), world = new T.Group();
    scene.add(world);
    const camera = new T.PerspectiveCamera(36, 1, 0.01, 1000);
    camera.up.set(0, 0, 1);
    const controls = new T.OrbitControls(camera, canvas);
    controls.maxPolarAngle = Math.PI * 0.97;
    controls.addEventListener("change", () => this.draw());
    const g = {};
    for (const k of ["terrain", "over", "data", "secs", "cursor"]) world.add(g[k] = new T.Group());
    const ro = new ResizeObserver(() => this.resize());
    this.ctx = { renderer, scene, world, camera, controls, g, ro, raf: 0, labels: [], framed: false };
    ro.observe(root);
    this.ctx.nav = navegar3d({
      ctl: controls, cam: camera, canvas, caja: root, dibuja: () => this.draw(), inicio: () => this.view("obl"),
      punto: (e) => {                                            // relieve visible o, si no, la sección
        if (!this.model || !this.secs.length) return null;
        const h = this.ray(e); return h ? h.point.clone() : null;
      },
    });
    this.resize();

    let down = null;
    canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener("pointerup", (e) => {
      if (down && e.button === 0 && this.secs.length && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) this.pick(e);
      down = null;
    });
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      if (this.on && this.ctx && this.ctx.renderer === renderer) this.msg("El navegador liberó la memoria gráfica: cierra y vuelve a abrir el 3D.", true);
    });
  },

  resize() {
    const c = this.ctx, root = $("v3d");
    if (!c || !root.clientWidth || !root.clientHeight) return;
    c.renderer.setSize(root.clientWidth, root.clientHeight, false);
    this.offset();
    for (const s of c.labels) this.sizeLabel(s);
    this.draw();
  },

  /** centra la escena en el ancho que el panel deja libre */
  offset() {
    const c = this.ctx, root = $("v3d"), W = root.clientWidth, H = root.clientHeight;
    const p = $("v3panel"), used = W > 620 && !p.classList.contains("shut") ? p.offsetWidth + 10 : 0;
    c.free = (W - used) / H;                                     // proporción útil, para encuadrar
    c.camera.aspect = W / H;
    c.camera.setViewOffset(W, H, -used / 2, 0, W, H);            // actualiza la matriz de proyección
  },

  /** dibuja solo cuando algo cambió (sin bucle permanente: cuida la batería) */
  draw() {
    const c = this.ctx;
    if (!c || c.raf) return;
    c.raf = requestAnimationFrame(() => { c.raf = 0; if (this.ctx === c) { c.nav.pinta(); c.renderer.render(c.scene, c.camera); } });
  },

  empty(grp) {
    const c = this.ctx, gone = new Set();
    grp.traverse((o) => {
      gone.add(o);
      if (o.geometry && !o.isSprite) o.geometry.dispose();      // los sprites comparten geometría
      if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); }
    });
    c.labels = c.labels.filter((s) => !gone.has(s));
    if (grp !== c.world) grp.clear();
  },

  /* ================================ modelo ==================================== */
  /** ejecuta fn con otra sección como activa (las funciones de Profile leen el estado global) */
  withSection(sec, fn) {
    const keep = [State.trace, State.profile, State.secId, View.frame, Profile._surf];
    if (sec.id !== State.secId) {
      State.trace = sec.trace; State.profile = sec.profile; State.secId = sec.id;
      View.frame = Geo.frame(sec.trace);
    }
    try { return fn(); } finally { [State.trace, State.profile, State.secId, View.frame, Profile._surf] = keep; }
  },

  /** la activa y, si se piden, las que están a menos de media sección de ella */
  pickSections() {
    const out = [State.active()]; this.far = 0;
    if (!this.opt.others) return out;
    const b = bboxOf(View.frame.pts), L2 = View.frame.L / 2;
    const pa = L2 / View.frame.my, po = L2 / View.frame.mx;
    for (const s of State.others()) {
      const q = bboxOf(Geo.tracePts(s.trace));
      if (q[0] > b[2] + pa || q[2] < b[0] - pa || q[1] > b[3] + po || q[3] < b[1] - po) this.far++;
      else out.push(s);
    }
    return out;
  },

  async rebuild() {
    const seq = ++this.seq, stale = () => seq !== this.seq || !this.on || !this.ctx;
    if (!State.trace || !View.frame) { this.msg("La sección activa no tiene traza.", true); return; }
    State.syncActive();
    const list = this.pickSections();
    for (const s of list) {
      if (s.profile) continue;
      this.msg(`Leyendo el perfil de ${s.name}…`);
      const p = await App.readProfile(s.trace);
      if (stale()) return;
      if (!p) { if (s.id === State.secId) throw new Error("sin DEM para la sección"); continue; }
      s.profile = p;
      if (s.id === State.secId) State.profile = p;
    }
    // varios modelos sobre la misma traza: solo el activo, o sus planos se mezclan
    const at = Geo.tracePts(State.trace);
    const secs = list.filter((s) => s.profile && (s.id === State.secId || !Projection.sameTrace(at, Geo.tracePts(s.trace))));

    // recuadro: secciones + margen
    const Ls = View.frame.L, pad = clamp(Math.max(Number(State.prefs.corr) * 1.3, Ls * 0.14), 400, 15000);
    const bb = [Infinity, Infinity, -Infinity, -Infinity];
    for (const s of secs) {
      const q = bboxOf(Geo.tracePts(s.trace));
      bb[0] = Math.min(bb[0], q[0]); bb[1] = Math.min(bb[1], q[1]); bb[2] = Math.max(bb[2], q[2]); bb[3] = Math.max(bb[3], q[3]);
    }
    const lat0 = (bb[0] + bb[2]) / 2, lng0 = (bb[1] + bb[3]) / 2;
    const mx = 111320 * Math.cos(lat0 * Math.PI / 180), my = 110540;
    const w = (bb[3] - bb[1]) * mx + 2 * pad, h = (bb[2] - bb[0]) * my + 2 * pad;
    const key = [lat0.toFixed(6), lng0.toFixed(6), Math.round(w), Math.round(h), DEM.user ? DEM.user.name : ""].join("|");
    const fresh = !this.model || this.model.key !== key;
    if (fresh) {
      const m = await this.loadGrid({ key, lat0, lng0, mx, my, w, h }, stale);
      if (stale()) return;
      this.model = m;
      this.buildTerrain();
    }
    this.applySides();
    if (this.opt.tex == null) this.opt.tex = State.allFeats().some((f) => f.kind === "unit") ? "geo" : "cota";
    const act = State.secId;                                    // dentro de withSection, secId es la prestada
    this.secs = secs.map((s) => this.withSection(s, () => this.collect(s, s.id === act)));
    this.buildSections();
    this.buildOverlay();
    this.buildData();
    this.setVe(this.opt.ve, true);
    this.syncPanel();
    this.legend();
    this.msg("");
    const tk = State.secId + View.frame.pts.join(";");           // sección o traza nueva: se vuelve a encuadrar
    if (this.ctx.framed !== tk) { this.ctx.framed = tk; this.view("obl"); }
    this.draw();
    await this.paint(stale);
    if (!stale()) this.draw();
  },

  xy(lat, lng) { const m = this.model; return [(lng - m.lng0) * m.mx / 1000, (lat - m.lat0) * m.my / 1000]; },
  ll(x, y) { const m = this.model; return [m.lat0 + y * 1000 / m.my, m.lng0 + x * 1000 / m.mx]; },

  /** grilla de cotas (fila 0 al norte) leída de una vez sobre teselas decodificadas */
  async loadGrid(m, stale) {
    const small = matchMedia("(max-width:900px)").matches;
    const side = DEM.user ? 640 : small ? 560 : 900;
    m.cell = Math.max(Math.max(m.w, m.h) / side, DEM.user ? clamp(DEM.user.resM, 1, 15) : 14);
    m.nx = Math.max(8, Math.round(m.w / m.cell) + 1); m.ny = Math.max(8, Math.round(m.h / m.cell) + 1);
    const hw = m.w / 2 / m.mx, hh = m.h / 2 / m.my;
    m.b = L.latLngBounds([m.lat0 - hh, m.lng0 - hw], [m.lat0 + hh, m.lng0 + hw]);
    // zoom 13 (el que guarda «Zona») salvo modelos muy grandes
    m.z = DEM.Z;
    while (m.z > 9 && Zone.count(m.b, m.z) > 180) m.z--;
    this.msg(`Leyendo el relieve (${Zone.count(m.b, m.z)} teselas)…`);
    m.missing = await DEM.ensure(m.b, m.z);
    if (stale()) return null;
    const { nx, ny } = m, z = m.zg = new Float32Array(nx * ny);
    let lo = Infinity, hi = -Infinity;
    for (let j = 0; j < ny; j++) {
      const lat = m.lat0 + hh - 2 * hh * j / (ny - 1);
      for (let i = 0; i < nx; i++) {
        const v = DEM.sampleSync(lat, m.lng0 - hw + 2 * hw * i / (nx - 1), m.z);
        z[j * nx + i] = v == null ? NaN : v;
        if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
      }
    }
    if (hi === -Infinity) throw new Error("no hay relieve para esta zona (¿sin conexión?)");
    m.zmin = lo; m.zmax = hi;
    m.hs = V3Math.hillshade(z, nx, ny, m.cell);
    return m;
  },

  /** cota del relieve (m) en coordenadas de escena; null fuera o sin dato */
  zAtXY(x, y) {
    const m = this.model, fx = (x * 1000 / m.w + 0.5) * (m.nx - 1), fy = (0.5 - y * 1000 / m.h) * (m.ny - 1);
    if (fx < 0 || fy < 0 || fx > m.nx - 1 || fy > m.ny - 1) return null;
    const i = Math.min(m.nx - 2, Math.floor(fx)), j = Math.min(m.ny - 2, Math.floor(fy)), u = fx - i, v = fy - j, k = j * m.nx + i;
    const r = (m.zg[k] * (1 - u) + m.zg[k + 1] * u) * (1 - v) + (m.zg[k + m.nx] * (1 - u) + m.zg[k + m.nx + 1] * u) * v;
    return isFinite(r) ? r : null;
  },

  /* ================================ relieve =================================== */
  buildTerrain() {
    const T = this.T, m = this.model, c = this.ctx;
    this.empty(c.g.terrain);
    const max = matchMedia("(max-width:900px)").matches ? 280 : 450;
    const st = Math.max(1, Math.ceil(Math.max(m.nx, m.ny) / max));
    // la última fila y columna siempre entran, para cubrir el recuadro completo
    const axis = (n) => { const a = []; for (let i = 0; i < n - 1; i += st) a.push(i); a.push(n - 1); return a; };
    const ax = axis(m.nx), ay = axis(m.ny), a = ax.length, b = ay.length;
    const pos = new Float32Array(a * b * 3), uv = new Float32Array(a * b * 2);
    for (let j = 0; j < b; j++) for (let i = 0; i < a; i++) {
      const n = j * a + i, u = ax[i] / (m.nx - 1), v = ay[j] / (m.ny - 1), z = m.zg[ay[j] * m.nx + ax[i]];
      pos[3 * n] = (u - 0.5) * m.w / 1000; pos[3 * n + 1] = (0.5 - v) * m.h / 1000;
      pos[3 * n + 2] = (isFinite(z) ? z : m.zmin) / 1000;
      uv[2 * n] = u; uv[2 * n + 1] = 1 - v;
    }
    const idx = [], bad = (i, j) => !isFinite(m.zg[ay[j] * m.nx + ax[i]]);
    for (let j = 0; j < b - 1; j++) for (let i = 0; i < a - 1; i++) {
      if (bad(i, j) || bad(i + 1, j) || bad(i, j + 1) || bad(i + 1, j + 1)) continue;
      const p = j * a + i;
      idx.push(p, p + a, p + 1, p + 1, p + a, p + a + 1);
    }
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.BufferAttribute(pos, 3));
    g.setAttribute("uv", new T.BufferAttribute(uv, 2));
    g.setAttribute("tsec", new T.BufferAttribute(new Float32Array(a * b), 1));
    g.setIndex(idx);
    const mat = new T.MeshBasicMaterial({ color: 0x8a8f96, side: T.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    // corte: descarta el lado elegido de la traza; tsec = distancia con signo a la sección activa
    const uCut = this.uCut = { value: this.opt.cut };
    mat.onBeforeCompile = (s) => {
      s.uniforms.uCut = uCut;
      s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float tsec; varying float vT;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvT = tsec;");
      s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uCut; varying float vT;")
        .replace("#include <map_fragment>", "if (uCut * vT > 0.0) discard;\n#include <map_fragment>");
    };
    m.mesh = new T.Mesh(g, mat);
    c.g.terrain.add(m.mesh);
    this.applyAlpha();
    const ext = Math.max(m.w, m.h) / 1000;
    c.camera.near = ext * 0.004; c.camera.far = ext * 40; c.camera.updateProjectionMatrix();
    c.controls.minDistance = ext * 0.03; c.controls.maxDistance = ext * 8;
  },

  /** distancia con signo a la traza activa (+ a la izquierda de A→B), en km */
  side(x, y) { const q = this.ll(x, y); return Geo.toSection(View.frame, q[0], q[1]).t / 1000; },
  hidden(x, y) { return this.opt.cut !== 0 && this.side(x, y) * this.opt.cut > 0; },

  applySides() {
    const m = this.model, key = View.frame.pts.join(";");
    if (m.sideKey === key) return;
    m.sideKey = key;
    const p = m.mesh.geometry.attributes.position.array, t = m.mesh.geometry.attributes.tsec;
    for (let n = 0; n < t.count; n++) t.array[n] = this.side(p[3 * n], p[3 * n + 1]);
    t.needsUpdate = true;
  },

  applyAlpha() {
    const m = this.model;
    if (!m || !m.mesh) return;
    const mat = m.mesh.material, a = this.opt.alpha;
    mat.opacity = a; mat.transparent = a < 1; mat.depthWrite = a >= 1; mat.needsUpdate = true;
    m.mesh.visible = a > 0.02;
  },

  /* ---------- texturas ---------- */
  async paint(stale) {
    const m = this.model, mode = this.opt.tex;
    const key = mode + (mode === "geo" ? State.rev : "");
    if (m.texKey === key) return;
    let cv;
    if (mode === "sat") {
      cv = await this.satCanvas(stale);
      if (stale()) return;
      if (!cv) {
        toast("No se pudo descargar la imagen satelital: se muestra el relieve por cotas.", "bad", 4200);
        this.opt.tex = "cota"; this.syncPanel();
        return this.paint(stale);
      }
    } else cv = mode === "geo" ? this.geoCanvas() : this.reliefCanvas(true);
    const mat = m.mesh.material;
    if (mat.map) mat.map.dispose();
    mat.map = this.tex(cv); mat.color.set(0xffffff); mat.needsUpdate = true;
    m.texKey = key;
    this.msg("");
    this.legend();
  },

  tex(cv) {
    const T = this.T, t = new T.CanvasTexture(cv);
    t.colorSpace = T.SRGBColorSpace;
    t.minFilter = T.LinearMipmapLinearFilter; t.magFilter = T.LinearFilter;
    t.anisotropy = Math.min(8, this.ctx.renderer.capabilities.getMaxAnisotropy());
    return t;
  },

  /** sombreado solo o con bandas de cota (turbo × (0,62 + 0,38·hs), como en Paleo-DEM) */
  reliefCanvas(bands) {
    const m = this.model, cv = document.createElement("canvas");
    cv.width = m.nx; cv.height = m.ny;
    const c = cv.getContext("2d"), im = c.createImageData(m.nx, m.ny), d = im.data;
    const span = m.zmax - m.zmin, st = span > 2500 ? 100 : span > 600 ? 50 : 20;
    const z0 = Math.floor(m.zmin / st) * st, nb = Math.max(1, Math.ceil((m.zmax - z0) / st));
    const pal = Array.from({ length: nb }, (_, k) => V3Math.turbo(nb < 2 ? 0.5 : k / (nb - 1)));
    for (let k = 0; k < m.zg.length; k++) {
      const z = m.zg[k];
      if (!isFinite(z)) { d[4 * k + 3] = 0; continue; }
      const hs = clamp((m.hs[k] - 0.25) / 0.7, 0, 1) || 0;       // NaN junto a un hueco → 0
      const q = bands ? pal[clamp(Math.floor((z - z0) / st), 0, nb - 1)] : [235, 235, 232], f = bands ? 0.62 + 0.38 * hs : 0.4 + 0.6 * hs;
      d[4 * k] = q[0] * f; d[4 * k + 1] = q[1] * f; d[4 * k + 2] = q[2] * f; d[4 * k + 3] = 255;
    }
    c.putImageData(im, 0, 0);
    return cv;
  },

  /** mapa geológico (unidades visibles) multiplicado sobre el sombreado */
  geoCanvas() {
    const m = this.model, k = Math.min(3, 2048 / Math.max(m.nx, m.ny));
    const W = Math.round(m.nx * k), H = Math.round(m.ny * k);
    const N = m.b.getNorth(), S = m.b.getSouth(), O = m.b.getWest(), E = m.b.getEast();
    const X = (lng) => (lng - O) / (E - O) * W, Y = (lat) => (N - lat) / (N - S) * H;
    const mk = () => { const q = document.createElement("canvas"); q.width = W; q.height = H; return q; };
    const u = mk(), c = u.getContext("2d");
    c.fillStyle = "#fff"; c.fillRect(0, 0, W, H);
    for (const f of State.allFeats()) {
      if (f.kind !== "unit" || !this.inModel(f)) continue;
      c.beginPath();
      for (const r of f.rings || [f.pts]) { r.forEach((p, i) => (i ? c.lineTo(X(p[1]), Y(p[0])) : c.moveTo(X(p[1]), Y(p[0])))); c.closePath(); }
      c.fillStyle = f.color || "#9c8ac9"; c.fill("evenodd");
      c.strokeStyle = "rgba(20,24,30,.55)"; c.lineWidth = Math.max(0.7, k * 0.5); c.stroke();
    }
    const out = mk(), o = out.getContext("2d");
    o.imageSmoothingQuality = "high";
    o.drawImage(this.reliefCanvas(false), 0, 0, W, H);
    o.globalCompositeOperation = "multiply"; o.drawImage(u, 0, 0);
    return out;
  },

  /** ancho del modelo en píxeles Web Mercator al zoom z */
  mercW(z) { return (this.model.b.getEast() - this.model.b.getWest()) / 360 * 256 * 2 ** z; },

  /** Esri World Imagery en línea; Sentinel-2 (el que guarda «Zona») si falla o no hay red */
  async satCanvas(stale) {
    const m = this.model, cap = matchMedia("(max-width:900px)").matches ? 2048 : 4096;
    const N = m.b.getNorth(), S = m.b.getSouth(), O = m.b.getWest(), E = m.b.getEast(), asp = m.h / m.w;
    const run = async (src, zmax) => {
      let z = zmax;
      while (z > 9 && (Zone.count(m.b, z) > 220 || this.mercW(z) > cap * 1.4)) z--;
      const W = Math.round(Math.min(this.mercW(z), cap, cap / asp)), H = Math.round(W * asp), n = 2 ** z;
      const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
      const c = cv.getContext("2d"); c.fillStyle = "#4a5058"; c.fillRect(0, 0, W, H);
      const latOf = (ty) => Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) * 180 / Math.PI;
      const X = (tx) => (tx / n * 360 - 180 - O) / (E - O) * W, Y = (ty) => (N - latOf(ty)) / (N - S) * H;
      const r = Zone.ranges(m.b, z), jobs = [];
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) jobs.push([x, y]);
      const total = jobs.length; let done = 0, ok = 0;
      await Promise.all(Array.from({ length: 6 }, async () => {
        while (jobs.length && !stale()) {
          const [x, y] = jobs.shift();
          try {
            const q = await fetch(src(z, x, y), { mode: "cors", credentials: "omit" });
            const bl = q.ok ? await q.blob() : null;
            if (bl && bl.size > 100) {                       // sin red, el SW devuelve un GIF vacío de 43 bytes
              const bmp = await createImageBitmap(bl);
              c.drawImage(bmp, X(x), Y(y), X(x + 1) - X(x) + 0.5, Y(y + 1) - Y(y) + 0.5); bmp.close(); ok++;
            }
          } catch { /* tesela perdida */ }
          done++;
          if (!stale()) this.msg(`Imagen satelital: ${done}/${total}`);
        }
      }));
      return ok > total * 0.3 ? cv : null;
    };
    let cv = null;
    if (navigator.onLine) { cv = await run((z, x, y) => HOST.esri.replace("{z}", z).replace("{y}", y).replace("{x}", x), 18); this.satSrc = "Imagen © Esri, Maxar, Earthstar Geographics"; }
    if (!cv && !stale()) { cv = await run(S2_URL, 14); this.satSrc = "Sentinel-2 cloudless © EOX (CC BY-NC-SA 4.0)"; }
    return cv;
  },

  /* ================================ secciones ================================= */
  /** todo lo que el 2D dibuja de una sección, en (s, z); se llama con ella como activa */
  collect(sec, active) {
    const fr = View.frame, p = State.profile, Ls = fr.L;
    const zr = Math.max(200, p.vmax - p.vmin);
    const vlo = sec.zr ? sec.zr[0] : p.vmin - zr * 0.08 - (Number(State.prefs.depth) || 0);
    const topo = p.d.map((d, i) => [Math.min(d * 1000, Ls), p.z[i]]).filter((q) => q[1] != null);
    const o = { sec, fr, L: Ls, vlo, vhi: p.vmax + zr * 0.02, topo, active, lines: [], faults: [], dips: [], pts: [] };
    const zAt = (s) => Profile.zAt(s);
    const step = Math.max(10, Ls / 400);
    const split = (pts) => V3Math.splitByTopo(pts, zAt, Ls, vlo, step);
    for (const l of SecEdit.lines()) {
      if (l.pts.length < 2) continue;
      if (SecModel.isNew(l.kind)) { const st = SecModel.style(l); if (!l.eros && !st.over) o.lines.push({ color: st.color, w: st.w, dash: !!l.inferida, ...split(l.pts) }); continue; }
      o.lines.push({ color: l.kind === "fault" ? "#d93636" : l.kind === "guide" ? "#6d7784" : l.color || "#5d6874",
        w: l.kind === "fault" ? 3.4 : l.kind === "guide" ? 1.2 : 2.6, dash: l.kind === "guide", ...split(l.pts) });
    }
    if (o.active && SecEdit.preview) {          // vista previa cinemática
      const pv = SecEdit.preview;
      for (const pts of pv.lines) if (pts.length > 1) o.lines.push({ color: "#ff9f1c", w: 2.4, dash: true, ...split(pts) });
      if (pv.fault && pv.fault.length > 1) o.lines.push({ color: "#ff5a5a", w: 3, dash: true, ...split(pv.fault) });
    }
    for (const f of State.allFeats()) {
      const pr = f.kind === "unit" ? null : Profile.project(f);
      if (!pr || !pr.inside) continue;
      if (f.kind === "fault") {
        for (const x of pr.crosses) {
          const z = zAt(x.s);
          if (z == null) continue;
          const dir = f.dipdir != null ? f.dipdir : V3Math.dipDirFor(x.strike, x.side, x.az);
          o.faults.push({ f, s: x.s, ap: x.ap, dir, line: V3Math.faultLine(x.s, z, x.ap, x.side, vlo, Ls) });
        }
      } else if (f.lat != null) {
        const z = pr.z != null ? pr.z : zAt(pr.s);
        if (z == null) continue;
        const q = { f, s: pr.s, z, t: pr.t, via: pr.via };
        if (f.kind === "dip") {
          const side = Math.cos((f.dir - pr.seg.az) * Math.PI / 180) >= 0 ? 1 : -1;
          o.dips.push({ ...q, ap: Math.abs(pr.ap), side });
        } else o.pts.push(q);
      }
    }
    o.bands = unitBands(SecEdit.lines(), Ls, vlo, 300);
    o.runs = Profile.surface().runs.slice();
    o.canvas = this.sectionCanvas(o);
    return o;
  },

  /** cara de la sección: rellenos, figura análoga de fondo y banda de geología en superficie */
  sectionCanvas(o) {
    const W = 2048, H = clamp(Math.round(W * (o.vhi - o.vlo) / o.L), 256, 1024);
    const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
    const c = cv.getContext("2d");
    const g = { x0: 0, x1: W, y0: 0, y1: H, vlo: o.vlo, vhi: o.vhi, X: (s) => s / o.L * W, Y: (z) => (o.vhi - z) / (o.vhi - o.vlo) * H, xToS: (x) => x / W * o.L };
    c.fillStyle = "#d8d2c4"; c.fillRect(0, 0, W, H);
    Analogs.drawBg(c, g);
    SecEdit.drawFills(c, g);
    c.strokeStyle = "rgba(20,24,30,.16)"; c.lineWidth = 1;
    o.zstep = this.niceStep((o.vhi - o.vlo) / 5);
    for (let z = Math.ceil(o.vlo / o.zstep) * o.zstep; z < o.vhi; z += o.zstep) { c.beginPath(); c.moveTo(0, g.Y(z)); c.lineTo(W, g.Y(z)); c.stroke(); }
    const band = H * 0.022;
    for (const r of o.runs) {
      c.fillStyle = r.f.color || "#9c8ac9";
      for (let x = Math.floor(g.X(r.s0)); x < g.X(r.s1); x += 2) { const z = Profile.zAt(g.xToS(x + 1)); if (z != null) c.fillRect(x, g.Y(z) - 1, 2.5, band); }
    }
    return cv;
  },
  niceStep(v) { const e = 10 ** Math.floor(Math.log10(v)), f = v / e; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * e; },

  /** (s, z en m) de una sección → escena */
  P(o, s, z) { const q = Geo.atS(o.fr, s), p = this.xy(q[0], q[1]); return [p[0], p[1], z / 1000]; },

  /** segmentos [[p,q]…] como líneas de grosor constante en píxeles */
  fat(segs, color, w, o = {}) {
    if (!segs.length) return null;
    const T = this.T, a = new Float32Array(segs.length * 6);
    segs.forEach(([p, q], i) => { a.set(p, 6 * i); a.set(q, 6 * i + 3); });
    const g = new T.LineSegmentsGeometry().setPositions(a);
    const ext = Math.max(this.model.w, this.model.h) / 1000;
    const m = new T.LineMaterial({ color: new T.Color(color), linewidth: w, dashed: !!o.dash, dashSize: ext * 0.008, gapSize: ext * 0.005,
      transparent: o.alpha != null, opacity: o.alpha ?? 1 });
    const l = new T.LineSegments2(g, m);
    if (o.dash) {
      // la distancia del guion sigue a lo largo de la línea (computeLineDistances la reinicia por segmento)
      const d = new Float32Array(segs.length * 2); let s = 0;
      segs.forEach(([p, q], i) => {
        if (i && p !== segs[i - 1][1]) s = 0;
        d[2 * i] = s; s += Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]); d[2 * i + 1] = s;
      });
      l.computeLineDistances();
      g.attributes.instanceDistanceStart.data.array.set(d);
    }
    return l;
  },

  buildSections() {
    const T = this.T, G = this.ctx.g.secs;
    this.empty(G);
    const ext = Math.max(this.model.w, this.model.h) / 1000;
    for (const o of this.secs) {
      const g = new T.Group(); G.add(g);
      const n = o.topo.length, pos = new Float32Array(n * 6), uv = new Float32Array(n * 4), idx = [];
      o.topo.forEach(([s, z], i) => {
        const p = this.P(o, s, z);
        pos.set([p[0], p[1], p[2], p[0], p[1], o.vlo / 1000], 6 * i);
        uv.set([s / o.L, (z - o.vlo) / (o.vhi - o.vlo), s / o.L, 0], 4 * i);
        if (i) idx.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i, 2 * i - 1, 2 * i + 1);
      });
      const geo = new T.BufferGeometry();
      geo.setAttribute("position", new T.BufferAttribute(pos, 3)); geo.setAttribute("uv", new T.BufferAttribute(uv, 2)); geo.setIndex(idx);
      const mesh = new T.Mesh(geo, new T.MeshBasicMaterial({ map: this.tex(o.canvas), side: T.DoubleSide, transparent: !o.active, opacity: o.active ? 1 : 0.8,
        polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
      mesh.userData.section = o;
      o.mesh = mesh;
      g.add(mesh);
      const V = (q) => this.P(o, q[0], q[1]), add = (x) => x && g.add(x);
      const path = (a) => { const v = a.map(V); return v.slice(1).map((q, i) => [v[i], q]); };
      const segs = (a) => { let last = null, lv = null; return a.map(([p, q]) => { const u = p === last ? lv : V(p); last = q; lv = V(q); return [u, lv]; }); };
      const first = o.topo[0], end = o.topo[n - 1];
      add(this.fat(path(o.topo), o.active ? "#e8a33d" : "#8fb6e6", o.active ? 3.2 : 2.2));
      add(this.fat(path([first, [first[0], o.vlo], ...o.topo.map((q) => [q[0], o.vlo]), end]), "#8d98a5", 1.2));
      for (const l of o.lines) {
        add(this.fat(segs(l.below), l.color, l.w, { dash: l.dash }));
        if (this.opt.air) add(this.fat(segs(l.above), l.color, l.w * 0.7, { dash: true, alpha: 0.75 }));
      }
      for (const f of o.faults) add(this.fat(path(f.line), FAULT_COLOR[f.f.tipo] || "#d94f4f", 2.6, { dash: f.f.inferida }));
      if (this.opt.dips) {
        const r = ext * 1000 * 0.016;
        add(this.fat(o.dips.map((d) => {
          const a = d.ap * Math.PI / 180, t = Math.tan(a), at = (k) => { const s = clamp(d.s + k * r * Math.cos(a) * d.side, 0, o.L); return [s, d.z - (s - d.s) * d.side * t]; };
          return a > 1.57 ? [V([d.s, d.z + r / 2]), V([d.s, d.z - r])] : [V(at(-0.5)), V(at(1))];
        }), "#00806a", 3.4));
      }
      if (!this.opt.labels) continue;
      const nm = o.sec.name.split(/[–-]/).map((x) => x.trim()), two = nm.length === 2 && nm.every((x) => x && x.length < 5);
      const off = ext * 0.018 / Math.max(1, this.opt.ve), A = V(first), B = V(end), col = o.active ? "#ffd166" : "#a9c8ef";
      g.add(this.label(two ? nm[0] : shortName(o.sec.name) + (o.active ? " · A" : ""), [A[0], A[1], A[2] + off], { px: o.active || two ? 17 : 11, color: col }));
      if (two || o.active) g.add(this.label(two ? nm[1] : "B", [B[0], B[1], B[2] + off], { px: 17, color: col }));
      if (!o.active) continue;
      for (let z = Math.ceil(o.vlo / o.zstep) * o.zstep; z < first[1]; z += o.zstep) g.add(this.label(fmt(z + 0) + " m", V([0, z]), { px: 11, color: "#c7d0da", right: true }));
      const ks = this.niceStep(o.L / 6);
      for (let s = 0; s <= o.L + 1; s += ks) g.add(this.label(fmt(s / 1000, ks < 1000 ? 1 : 0) + " km", V([Math.min(s, o.L), o.vlo]), { px: 11, color: "#c7d0da", below: true }));
      for (const b of o.bands.slice(0, 24)) {
        // en la columna donde la unidad es más gruesa
        const h = b.poly.length / 2, low = (k) => Math.max(o.vlo, b.poly[b.poly.length - 1 - k][1]); let best = 0, bt = 0;
        for (let k = 0; k < h; k++) { const e = b.poly[k][1] - low(k); if (e > bt * 1.001) { bt = e; best = k; } }
        if (!bt) continue;                                       // toda bajo la base del dibujo
        g.add(this.label(String(b.unit).slice(0, 22), V([b.poly[best][0], (b.poly[best][1] + low(best)) / 2]), { px: 12, color: "#fff" }));
      }
    }
  },

  /* ================= líneas del mapa, planos de falla y datos ================= */
  inModel(f) {
    const b = f.bbox || (f.bbox = bboxOf(f.pts)), m = this.model.b;
    return !(b[2] < m.getSouth() || b[0] > m.getNorth() || b[3] < m.getWest() || b[1] > m.getEast());
  },

  /** polilínea [lat,lng] pegada al relieve: segmentos dentro del modelo (sin el lado cortado, salvo `all`) */
  drape(pts, all) {
    const m = this.model, big = Math.max(m.w, m.h), st = Math.max(m.cell * 1.5, big / 450) / 1000, lift = all ? 0 : big * 0.0009;
    const hw = m.w / 2000, hh = m.h / 2000, out = [];
    let prev = null, a = null;
    const put = (x, y) => {
      const z = Math.abs(x) > hw || Math.abs(y) > hh ? null : this.zAtXY(x, y);
      const q = z == null || (!all && this.hidden(x, y)) ? null : [x, y, (z + lift) / 1000];
      if (prev && q) out.push([prev, q]);
      prev = q;
    };
    for (const p of pts) {
      const b = this.xy(p[0], p[1]);
      // tramo completo a un mismo lado del recuadro: se salta sin muestrear
      const off = a && ((a[0] < -hw && b[0] < -hw) || (a[0] > hw && b[0] > hw) || (a[1] < -hh && b[1] < -hh) || (a[1] > hh && b[1] > hh));
      if (!a || off) put(b[0], b[1]);
      else {
        const n = Math.max(1, Math.min(4000, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / st)));
        for (let k = 1; k <= n; k++) put(a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n);
      }
      a = b;
    }
    return out;
  },

  buildOverlay() {
    const T = this.T, G = this.ctx.g.over, m = this.model;
    this.empty(G);
    if (this.opt.lines) {
      const by = new Map();
      for (const f of State.allFeats()) {
        if (!LINE_KINDS.has(f.kind) || !this.inModel(f)) continue;
        const st = View.lineStyle(f), k = st.color + "|" + st.weight + "|" + !!st.dashArray;
        if (!by.has(k)) by.set(k, { st, segs: [] });
        const q = by.get(k).segs;
        for (const x of this.drape(f.pts)) q.push(x);
      }
      for (const { st, segs } of by.values()) { const l = this.fat(segs, st.color, st.weight > 2 ? st.weight + 0.6 : st.weight * 0.8, { dash: !!st.dashArray }); if (l) G.add(l); }
    }
    if (!this.opt.faults) return;
    // plano: la traza en superficie llevada manteo abajo con dirección constante
    const seen = new Set(), maxH = Math.max(m.w, m.h) / 2000;
    for (const o of this.secs) for (const x of o.faults) {
      if (seen.has(x.f.id)) continue;
      seen.add(x.f.id);
      const segs = this.drape(x.f.pts, true);
      if (!segs.length) continue;
      const pos = new Float32Array(segs.length * 18);
      segs.forEach(([a, b], i) => {
        const a2 = V3Math.downDip(a, x.f.dip, x.dir, o.vlo / 1000, maxH), b2 = V3Math.downDip(b, x.f.dip, x.dir, o.vlo / 1000, maxH);
        pos.set([...a, ...a2, ...b, ...b, ...a2, ...b2], 18 * i);
      });
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.BufferAttribute(pos, 3));
      const me = new T.Mesh(g, new T.MeshBasicMaterial({ color: new T.Color(FAULT_COLOR[x.f.tipo] || "#d94f4f"), side: T.DoubleSide, transparent: true, opacity: 0.3, depthWrite: false }));
      me.userData.info = () => `<b>Falla ${esc(x.f.tipo || "")}</b>${x.f.inferida ? " (inferida)" : ""}<br>Manteo usado ${fmt(x.f.dip)}° hacia ${fmt(x.dir)}°
        · aparente ${fmt(x.ap)}° en ${esc(o.sec.name)}<br><i>El plano supone manteo constante en profundidad. Si la falla no traía manteo, es el valor que se le asignó al importarla o dibujarla.</i>${this.props(x.f)}`;
      G.add(me);
    }
  },

  props(f) {
    const r = Object.entries(f.props || {}).filter(([, v]) => v != null && v !== "" && typeof v !== "object").slice(0, 8);
    return r.length ? `<table>${r.map(([a, v]) => `<tr><td>${esc(a)}</td><td>${esc(String(v).slice(0, 60))}</td></tr>`).join("")}</table>` : "";
  },

  buildData() {
    const T = this.T, G = this.ctx.g.data, m = this.model;
    this.empty(G);
    const r = Math.max(m.w, m.h) / 1000 * 0.011;
    // proyección de cada dato: primero la sección activa
    const proj = new Map();
    for (const o of this.secs) for (const d of o.dips.concat(o.pts)) if (!proj.has(d.f)) proj.set(d.f, { o, d });
    const stems = [], rays = [], edge = { in: [], out: [] }, tri = { in: [], out: [] }, ref = { in: [], out: [] };
    const tags = [];
    let n = 0;
    for (const f of State.allFeats()) {
      if (f.lat == null || !(f.kind === "dip" ? this.opt.dips : this.opt.pts)) continue;
      const [x, y] = this.xy(f.lat, f.lng), zt = this.zAtXY(x, y);
      if (zt == null || ++n > 3000) continue;
      const k = proj.get(f), w = k ? "in" : "out";
      if (!k && this.hidden(x, y)) continue;                      // sin relieve debajo quedarían flotando
      const g0 = [x, y, (Projection.zOf(f) ?? zt) / 1000];
      if (f.kind === "dip") {
        // sobre un pie, para que el relieve no tape la tableta
        const c = [x, y, g0[2] + r * (0.7 * Math.sin(f.dip * Math.PI / 180) + 0.35)];
        const t = V3Math.tablet(c, f.dip, f.dir, r), q = t.corners;
        tri[w].push(...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3]); ref[w].push([f, k], [f, k]);
        for (let i = 0; i < 4; i++) edge[w].push([q[i], q[(i + 1) % 4]]);
        edge[w].push(t.tick); stems.push([g0, c]);
        if (k && this.opt.labels && tags.every((q) => Math.hypot(q[0] - x, q[1] - y) > r * 4)) { tags.push([x, y]); G.add(this.label(`${fmt(f.dip)}°/${String(Math.round(f.dir)).padStart(3, "0")}°`, [c[0], c[1], c[2] + r * 1.1], { px: 11, color: "#bdf5e2" })); }
      } else {
        const st = f.kind === "station";
        const s = this.label(st ? String(f.n ?? "★") : "●", [g0[0], g0[1], g0[2] + r * 0.3], { px: st ? 13 : 15, color: f.color || (KIND[f.kind] || {}).color });
        if (!k) s.material.opacity = 0.55;
        s.userData.info = () => this.dataInfo(f, k);
        G.add(s);
      }
      if (k && this.opt.proj) rays.push([g0, this.P(k.o, k.d.s, k.d.z)]);
    }
    const add = (x) => x && G.add(x);
    for (const w of ["in", "out"]) {
      if (!tri[w].length) continue;
      const g = new T.BufferGeometry();
      g.setAttribute("position", new T.Float32BufferAttribute(tri[w], 3));
      const me = new T.Mesh(g, new T.MeshBasicMaterial({ color: w === "in" ? 0x3fd0a4 : 0x8d98a5, side: T.DoubleSide, transparent: true, opacity: w === "in" ? 0.75 : 0.4 }));
      me.userData.info = (hit) => this.dataInfo(...ref[w][hit.faceIndex]);
      G.add(me);
      add(this.fat(edge[w], w === "in" ? "#eafff7" : "#aeb8c2", 1.4));
    }
    add(this.fat(stems, "#dfe6ec", 1));
    add(this.fat(rays, "#ffd166", 1.3, { dash: true, alpha: 0.85 }));
  },

  dataInfo(f, k) {
    const head = f.kind === "dip" ? `Manteo ${fmt(f.dip)}° hacia ${fmt(f.dir)}°` : f.kind === "station" ? `Estación ${esc(f.n ?? "")}` : `Contacto ${esc(f.nota || "")}`;
    const z = Projection.zOf(f);
    return `<b>${head}</b><br>${z == null ? "" : `Cota ${fmt(z)} m<br>`}` + (k
      ? `Proyectado a ${esc(k.o.sec.name)} en ${fmt(k.d.s / 1000, 2)} km, a ${fmt(Math.abs(k.d.t))} m de la sección (${{ perp: "perpendicular", rumbo: "por rumbo", eje: "por eje" }[k.d.via] || ""})` +
        (k.d.ap != null ? `<br>Manteo aparente ${fmt(k.d.ap, 1)}°` : "")
      : "<i>Fuera del corredor: no se proyecta a la sección.</i>") + this.props(f);
  },

  /* ================================= rótulos ================================== */
  label(text, p, o = {}) {
    const T = this.T, fs = 44, cv = document.createElement("canvas"), font = `700 ${fs}px "Segoe UI", system-ui, sans-serif`;
    let c = cv.getContext("2d");
    c.font = font;
    cv.width = Math.ceil(c.measureText(text).width) + 20; cv.height = fs + 20;
    c = cv.getContext("2d");
    c.font = font; c.textBaseline = "middle"; c.lineJoin = "round"; c.lineWidth = 9; c.strokeStyle = "rgba(13,17,23,.9)"; c.fillStyle = o.color || "#fff";
    c.strokeText(text, 10, cv.height / 2); c.fillText(text, 10, cv.height / 2);
    const t = new T.CanvasTexture(cv); t.colorSpace = T.SRGBColorSpace; t.minFilter = T.LinearFilter; t.generateMipmaps = false;
    const mat = new T.SpriteMaterial({ map: t, transparent: true, sizeAttenuation: false, depthWrite: false });
    // el rótulo se adelanta 4 % hacia la cámara solo en profundidad: no lo corta la superficie que rotula
    mat.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader.replace("gl_Position = projectionMatrix * mvPosition;",
        "gl_Position = projectionMatrix * mvPosition;\nvec4 near4 = projectionMatrix * vec4(mvPosition.xyz * 0.96, 1.0);\ngl_Position.z = near4.z / near4.w * gl_Position.w;");
    };
    const s = new T.Sprite(mat);
    s.position.set(p[0], p[1], p[2]);
    s.center.set(o.right ? 1.05 : 0.5, o.below ? 1.2 : 0.5);
    s.userData.px = [o.px * cv.width / fs, o.px * cv.height / fs];
    s.renderOrder = 5;
    this.sizeLabel(s); this.ctx.labels.push(s);
    return s;
  },
  sizeLabel(s) {
    const k = 2 * Math.tan(this.ctx.camera.fov * Math.PI / 360) / Math.max(1, $("v3d").clientHeight);
    s.scale.set(s.userData.px[0] * k, s.userData.px[1] * k, 1);
  },

  /* ============================ cámara e interacción ========================== */
  setVe(v, keep) {
    const c = this.ctx, old = c.world.scale.z;
    this.opt.ve = v; c.world.scale.z = v;
    if (!keep && old !== v) { const d = c.controls.target.z * (v / old - 1); c.controls.target.z += d; c.camera.position.z += d; c.controls.update(); }
    this.draw();
  },

  /** frente: perpendicular a la sección, con A a la izquierda como en el 2D */
  view(kind) {
    const c = this.ctx, o = this.secs.find((x) => x.active);
    if (!o) return;
    c.nav.para();
    const A = this.P(o, 0, 0), B = this.P(o, o.L, 0), len = Math.hypot(B[0] - A[0], B[1] - A[1]) || o.L / 1000, ve = this.opt.ve;
    const zt = (o.vhi + o.vlo) / 2000 * ve, hgt = (o.vhi - o.vlo) / 1000 * ve;
    const tv = Math.tan(c.camera.fov * Math.PI / 360), m = this.model;
    const flip = this.opt.cut > 0 ? -1 : 1;                       // si se quitó el lado izquierdo, se mira desde él
    const az = Math.atan2(B[1] - A[1], B[0] - A[0]) - flip * Math.PI / 2 + (kind === "obl" ? -0.5 : 0);
    const el = kind === "pla" ? 1.5697 : kind === "obl" ? 0.42 : 0.02;
    const W = kind === "fre" ? len : Math.max(len, m.w / 1000, m.h / 1000), H = kind === "fre" ? hgt : W * 0.62;
    const d = 1.18 * Math.max(W / 2 / (tv * c.free), H / 2 / tv);
    const t = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, kind === "fre" ? zt : zt + hgt * 0.15];
    c.controls.target.set(...t);
    c.camera.position.set(t[0] + d * Math.cos(el) * Math.cos(az), t[1] + d * Math.cos(el) * Math.sin(az), t[2] + d * Math.sin(el));
    c.controls.update();
    this.draw();
  },

  setCursor(s, z) {
    const c = this.ctx, o = this.secs.find((x) => x.active);
    if (!c || !o) return;
    if (!this.cur) c.g.cursor.add(this.cur = this.label("✛", [0, 0, 0], { px: 22, color: "#ffffff" }));
    this.cur.visible = s != null;
    if (this.cur.visible) this.cur.position.set(...this.P(o, s, z));
    this.draw();
  },

  ray(e) {
    const T = this.T, c = this.ctx, r = $("v3cv").getBoundingClientRect(), rc = new T.Raycaster();
    rc.setFromCamera(new T.Vector2((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2), c.camera);
    const objs = [];
    for (const g of [c.g.data, c.g.over]) g.traverse((x) => { if (x.userData.info) objs.push(x); });
    for (const o of this.secs) objs.push(o.mesh);
    if (this.model.mesh.visible) objs.push(this.model.mesh);
    const hits = rc.intersectObjects(objs, false);
    hits.forEach((h) => { h.local = c.world.worldToLocal(h.point.clone()); });
    const ok = hits.filter((h) => h.object !== this.model.mesh || !this.hidden(h.local.x, h.local.y));
    // un dato gana al relieve o a la sección que está casi a la misma distancia
    const d = ok.find((h) => h.object.parent === c.g.data);
    return d && d.distance < ok[0].distance * 1.02 ? d : ok[0];
  },

  pick(e) {
    const box = $("v3info"), h = this.ray(e);
    if (!h) { box.hidden = true; return; }
    const o = h.object.userData.section, p = h.local;
    let t;
    if (h.object.userData.info) t = h.object.userData.info(h);
    else if (o) {
      const s = h.uv.x * o.L, z = p.z * 1000, zt = this.withSection(o.sec, () => Profile.zAt(s));
      const b = o.bands.find((q) => pip(s, z, q.poly));
      t = `<b>Sección ${esc(o.sec.name)}</b><br>${fmt(s / 1000, 2)} km desde A · cota ${fmt(z)} m<br>${fmt(Math.max(0, zt - z))} m bajo el terreno` + (b ? `<br>Unidad interpretada: <b>${esc(b.unit)}</b>` : "");
    } else {
      const q = this.ll(p.x, p.y), u = Geo.utm(q[0], q[1]);
      const un = Profile.unitAt(q[0], q[1], State.allFeats().filter((f) => f.kind === "unit"));
      t = `<b>Terreno</b> · cota ${fmt(this.zAtXY(p.x, p.y))} m<br>${fmt(u.e)} E ${fmt(u.n)} N (UTM ${u.zone}${u.hemi})` + (un ? `<br>Unidad: <b>${esc(un.nombre)}</b>` : "");
    }
    box.innerHTML = `<button data-v="xinfo" aria-label="Cerrar ficha">✕</button>${t}`;
    box.hidden = false;
  },

  async png() {
    const c = this.ctx;
    c.renderer.render(c.scene, c.camera);
    const s = c.renderer.domElement, k = c.renderer.getPixelRatio(), bar = Math.round(24 * k);
    const cv = document.createElement("canvas"); cv.width = s.width; cv.height = s.height + bar;
    const x = cv.getContext("2d"); x.fillStyle = "#14181e"; x.fillRect(0, 0, cv.width, cv.height); x.drawImage(s, 0, 0);
    x.fillStyle = "#c7d0da"; x.font = `${Math.round(11 * k)}px "Segoe UI", sans-serif`;
    x.fillText(`Sección ${State.active().name} · exageración vertical ${fmt(this.opt.ve, 1)}× · ${DEM.label()}${this.opt.tex === "sat" ? " · " + this.satSrc : ""}`, 10 * k, s.height + 16 * k, cv.width - 20 * k);
    const b = await new Promise((r) => cv.toBlob(r, "image/png"));
    if (b) downloadBlob(b, Out.base() + "-3d.png"); else toast("No se pudo generar la imagen.", "bad");
  },

  /* ================================== panel =================================== */
  renderPanel() {
    const chk = (k, t, tip) => `<label title="${tip}"><input type="checkbox" data-o="${k}"> ${t}</label>`;
    const narrow = matchMedia("(max-width:900px)").matches;
    $("v3d").innerHTML = `<canvas id="v3cv" aria-label="Vista 3D de la sección: arrastra para desplazarte; con Mayús, para girar e inclinar"></canvas>
      <div id="v3panel" class="card${narrow ? " shut" : ""}">
        <div class="vh"><button data-v="shut" title="Mostrar u ocultar los controles" aria-label="Mostrar u ocultar los controles">☰</button><b>Sección en 3D</b>
          <button data-v="big" title="Pantalla completa" aria-label="Pantalla completa">⤢</button><button data-v="close" title="Volver al mapa" aria-label="Volver al mapa">✕</button></div>
        <div class="vb">
          <div class="seg" role="group" aria-label="Vista"><button data-cam="fre" title="Perpendicular a la sección">Frente</button><button data-cam="obl">Oblicua</button><button data-cam="pla">Planta</button></div>
          <div class="vr"><span>Exageración vertical</span><b id="v3ve"></b></div>
          <input type="range" id="v3rve" min="1" max="6" step="0.1" aria-label="Exageración vertical">
          <div class="tiny" id="v3venote"></div>
          <div class="ttl">Relieve</div>
          <div class="seg" role="group" aria-label="Textura del relieve"><button data-tex="cota">Cotas</button><button data-tex="sat">Satélite</button><button data-tex="geo" title="Unidades de las capas visibles">Geología</button></div>
          <div class="vr"><span>Opacidad</span><b id="v3al"></b></div>
          <input type="range" id="v3ral" min="0" max="1" step="0.05" aria-label="Opacidad del relieve">
          <div class="seg" role="group" aria-label="Corte del relieve"><button data-cut="0" title="Relieve a ambos lados">Completo</button><button data-cut="1"></button><button data-cut="-1"></button></div>
          <div class="ttl">Mostrar</div>
          <div class="chk">${chk("dips", "Manteos", "Cada tableta tiene el rumbo y manteo medidos")}${chk("pts", "Contactos y estaciones", "Puntos a su cota")}
            ${chk("proj", "Proyección a la sección", "Línea desde cada dato hasta donde cae en la sección")}${chk("lines", "Trazas del mapa", "Fallas, contactos, ejes y lineamientos sobre el relieve")}
            ${chk("faults", "Planos de falla", "Fallas que cruzan la sección, prolongadas con su manteo")}${chk("air", "Capas erosionadas", "Horizontes por encima del terreno")}
            ${chk("others", "Otras secciones", "Secciones cercanas del proyecto")}${chk("labels", "Rótulos", "Nombres, cotas y distancias")}</div>
          <div class="tiny" id="v3note"></div>
          <div id="v3leg"></div>
          <button class="full" data-v="png">Guardar imagen PNG</button>
        </div>
      </div>
      <div id="v3info" class="card" hidden></div>
      <div id="v3msg" class="card" role="status"></div>
      <div id="v3hint">Arrastrar: desplazar · rueda: acercar · Mayús + arrastrar: girar · clic: ver el dato</div>`;
    const root = $("v3d");
    root.onclick = (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const d = b.dataset;
      if (d.v === "close") return this.close();
      if (d.v === "shut") { $("v3panel").classList.toggle("shut"); if (this.ctx) { this.offset(); this.draw(); } }
      if (d.v === "big") document.body.classList.toggle("v3dbig");
      if (d.v === "xinfo") $("v3info").hidden = true;
      if (!this.ctx || !this.model || !this.secs.length) return;
      if (d.v === "png") this.png().catch((x) => this.fail(x));
      if (d.cam) this.view(d.cam);
      if (d.tex) { this.opt.tex = d.tex; this.schedule(); }
      if (d.cut) { this.opt.cut = Number(d.cut); this.uCut.value = this.opt.cut; this.buildOverlay(); this.buildData(); this.draw(); }
      if (d.tex || d.cut) { this.syncPanel(); this.savePrefs(); }
    };
    root.oninput = (e) => {
      const t = e.target;
      if (t.dataset.o) { this.opt[t.dataset.o] = t.checked; this.schedule(); }
      if (t.id === "v3rve") { if (this.ctx) this.setVe(Number(t.value)); else this.opt.ve = Number(t.value); }
      if (t.id === "v3ral") { this.opt.alpha = Number(t.value); this.applyAlpha(); this.draw(); }
      this.syncPanel(); this.savePrefs();
    };
    this.syncPanel();
  },

  syncPanel() {
    const o = this.opt;
    if (!$("v3panel")) return;
    $("v3ve").textContent = fmt(o.ve, 1) + "×"; $("v3rve").value = o.ve;
    $("v3venote").textContent = o.ve > 1.01 ? "Los manteos se ven más empinados que los reales." : "A 1× los manteos se ven con su ángulo real.";
    $("v3al").textContent = fmt(o.alpha * 100) + " %"; $("v3ral").value = o.alpha;
    $$("#v3panel [data-o]").forEach((x) => { x.checked = !!o[x.dataset.o]; });
    $$("#v3panel [data-tex]").forEach((x) => x.classList.toggle("on", x.dataset.tex === o.tex));
    $$("#v3panel [data-cut]").forEach((x) => x.classList.toggle("on", Number(x.dataset.cut) === o.cut));
    if (View.frame) {
      const p = View.frame.pts, az = Geo.bearing(p[0], p[p.length - 1]);
      const card = (a) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((a + 360) % 360) / 45) % 8];
      $$("#v3panel [data-cut]").forEach((x) => { const k = Number(x.dataset.cut); if (k) { x.textContent = `Sin lado ${card(az - k * 90)}`; x.title = "Quita el relieve de ese lado para ver la sección"; } });
    }
    const n = [];
    if (this.far && o.others) n.push(`${this.far} sección(es) lejana(s) no se muestran.`);
    if (this.model && this.model.missing) n.push(`Faltan ${this.model.missing} teselas del relieve.`);
    $("v3note").textContent = n.join(" ");
  },

  legend() {
    const el = $("v3leg"), m = this.model;
    if (!el) return;
    const u = new Map();
    for (const o of this.secs) { for (const b of o.bands) u.set(b.unit, b.color); for (const r of o.runs) if (!u.has(r.f.nombre)) u.set(r.f.nombre, r.f.color); }
    let h = "";
    if (this.opt.tex === "cota") {
      const g = Array.from({ length: 9 }, (_, i) => `rgb(${V3Math.turbo(i / 8)})`).join(",");
      h += `<div class="ttl">Cota (m s.n.m.)</div><div class="ramp" style="background:linear-gradient(90deg,${g})"></div><div class="vr tiny"><span>${fmt(m.zmin)}</span><span>${fmt(m.zmax)}</span></div>`;
    }
    if (u.size) h += `<div class="ttl">Unidades en la sección</div><div class="chips">${[...u].slice(0, 30).map(([n, c]) => `<span><i style="background:${esc(c || "#9c8ac9")}"></i>${esc(n)}</span>`).join("")}</div>`;
    if (this.opt.tex === "sat" && this.satSrc) h += `<div class="tiny">${esc(this.satSrc)}</div>`;
    el.innerHTML = h;
  },
};
