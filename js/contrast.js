"use strict";
/* =============================================================================
   contrast.js — modelos estructurales en sección y su comparación
   -----------------------------------------------------------------------------
   SecModel   puro (también `require` en Node): estilos de los tipos de línea,
              línea ondulada de discordancia, unidad en un punto, lectura del
              formato «perfiles-secciones/1».
   Contrast   vista a pantalla completa: secciones apiladas a la misma escala
              horizontal y vertical, o superpuestas; todas en (s, z) reales.
   Una sección puede traer, además de `lines`:
     polys  [{unit, color, rings:[[[s,z]…],huecos…], eros}]  unidades cerradas
     marks  {C1:[s,z]…}  · claves {tramo: texto} · grupo · nota · zr:[zmin,zmax]
   ========================================================================== */
const SecModel = {
  KIND: {
    horizon: "Horizonte", fault: "Falla", guide: "Guía", contact: "Contacto",
    unconformity: "Discordancia", bedding: "Estratificación", form: "Capa proyectada",
  },
  /** estilo por tipo: color, ancho (px), dash, casing (borde claro) y ondulado */
  style(l) {
    const inf = !!l.inferida;
    switch (l.kind) {
      case "fault": return { color: l.color || "#d3202f", w: 2.6, dash: inf ? [8, 4] : null, casing: true };
      case "unconformity": return { color: "#111418", w: 1.8, dash: inf ? [7, 4] : null, wavy: true, casing: true };
      case "contact": return { color: "#1d2126", w: 1, dash: inf ? [6, 4] : null };
      case "bedding": return { color: "#1d2126", w: 0.6, dash: inf ? [4, 3] : null, alpha: 0.6 };
      case "form": return { color: "#7d8894", w: 1, dash: [5, 4], over: true };
      default: return null;
    }
  },
  isNew: (k) => k === "contact" || k === "unconformity" || k === "bedding" || k === "form",

  /** sinusoide sobre una polilínea en píxeles: símbolo de discordancia */
  wavy(px, amp = 2.4, wl = 11) {
    const out = [];
    let acc = 0;
    for (let i = 0; i < px.length - 1; i++) {
      const [x0, y0] = px[i], dx = px[i + 1][0] - x0, dy = px[i + 1][1] - y0, L = Math.hypot(dx, dy);
      if (!L) continue;
      const n = Math.max(1, Math.ceil(L / 1.5));
      for (let k = i ? 1 : 0; k <= n; k++) {
        const u = k / n, a = amp * Math.sin((acc + L * u) / wl * 2 * Math.PI);
        out.push([x0 + dx * u - dy / L * a, y0 + dy * u + dx / L * a]);
      }
      acc += L;
    }
    return out;
  },

  inRing(s, z, r) {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if ((r[i][1] > z) !== (r[j][1] > z) && s < (r[j][0] - r[i][0]) * (z - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
    }
    return c;
  },
  /** polígono (con huecos) que contiene (s, z) */
  polyAt(polys, s, z) {
    return (polys || []).find((p) => p.rings.reduce((c, r) => c !== this.inRing(s, z, r), false)) || null;
  },
  zAt(p, s) {
    const km = s / 1000, d = p.d;
    if (km <= d[0]) return p.z[0];
    for (let i = 1; i < d.length; i++) if (d[i] >= km) {
      const a = p.z[i - 1], b = p.z[i];
      return a == null || b == null ? (a ?? b) : a + (b - a) * (km - d[i - 1]) / (d[i] - d[i - 1] || 1);
    }
    return p.z[p.z.length - 1];
  },

  /** puntos de una línea bajo el relieve, con el cruce interpolado */
  below(pts, prof) {
    const f = (q) => q[1] - this.zAt(prof, q[0]), out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], fa = f(a);
      if (fa <= 0) out.push(a);
      const b = pts[i + 1]; if (!b) break;
      if ((fa <= 0) !== (f(b) <= 0)) {
        let lo = 0, hi = 1;
        for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2, q = [a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m]; if ((f(q) <= 0) === (fa <= 0)) lo = m; else hi = m; }
        out.push([a[0] + (b[0] - a[0]) * lo, a[1] + (b[1] - a[1]) * lo]);
      }
    }
    return out;
  },

  /** valida el archivo; devuelve las secciones listas para State.sections */
  parse(o) {
    if (!o || o.formato !== "perfiles-secciones/1" || !Array.isArray(o.sections)) throw new Error("no es un archivo de secciones de Perfiles geológicos");
    const num = (q) => Array.isArray(q) && isFinite(q[0]) && isFinite(q[1]);
    return o.sections.map((x, i) => {
      if (!x.trace || !Array.isArray(x.trace.pts) || x.trace.pts.length < 2 || !x.trace.pts.every(num)) throw new Error(`la sección ${i + 1} no trae traza`);
      if (!x.profile || !Array.isArray(x.profile.d) || x.profile.d.length !== (x.profile.z || []).length) throw new Error(`la sección ${i + 1} no trae relieve`);
      return { ...x, id: x.id || "m" + i, name: x.name || `Modelo ${i + 1}`,
        lines: (x.lines || []).filter((l) => Array.isArray(l.pts) && l.pts.length > 1 && l.pts.every(num)),
        polys: (x.polys || []).filter((p) => Array.isArray(p.rings) && p.rings.length && p.rings.every((r) => r.length > 2 && r.every(num))),
        fuente: x.fuente || o.fuente || "" };
    });
  },

  /** desplazamiento (m) de cada sección para dibujarlas alineadas.
   *  mode: "inicio" | "geo" (posición a lo largo del azimut común) | clave de `marks` */
  offsets(secs, mode) {
    if (mode === "geo") {
      const A = secs.map((s) => s.trace.pts[0]), k = 111195, c = Math.cos(A[0][0] * Math.PI / 180);
      const p = secs[0].trace.pts, q = p[p.length - 1];
      let ux = (q[1] - p[0][1]) * c, uy = q[0] - p[0][0]; const L = Math.hypot(ux, uy); ux /= L; uy /= L;
      const v = A.map((a) => ((a[1] - A[0][1]) * c * ux + (a[0] - A[0][0]) * uy) * k), m = Math.min(...v);
      return v.map((x) => x - m);
    }
    if (mode && mode !== "inicio") {
      const m = secs.map((s) => (s.marks && s.marks[mode] ? s.marks[mode][0] : null)), mx = Math.max(0, ...m.filter((v) => v != null));
      return m.map((v) => (v == null ? 0 : mx - v));
    }
    return secs.map(() => 0);
  },
};

const Contrast = {
  o: { grupo: "", align: "geo", modo: "apilado", ve: 1, tam: 1, capas: true, eros: false, nombres: true, off: {} },
  // un color por modelo en el modo superpuesto (distinguibles entre sí con daltonismo: paleta Okabe-Ito)
  PAL: ["#0072b2", "#d55e00", "#009e73", "#cc79a7", "#8a6d00", "#3aa0d8", "#000000", "#7a3fb0"],

  all() { State.syncActive(); return State.sections.filter((s) => s.trace && s.profile && ((s.lines || []).length || (s.polys || []).length)); },
  grupos() { return [...new Set(this.all().map((s) => s.grupo || "Otras secciones"))]; },
  secs() { return this.all().filter((s) => (s.grupo || "Otras secciones") === this.o.grupo); },
  shown() { return this.secs().filter((s) => !this.o.off[s.id]); },

  /** unidades de una sección: polígonos propios o bandas entre horizontes */
  polysOf(s) {
    if (s.polys && s.polys.length) return s.polys;
    const pr = State.profile;
    State.profile = s.profile;
    try { return unitBands(s.lines || [], s.profile.d[s.profile.d.length - 1] * 1000, s.profile.vmin - (Number(State.prefs.depth) || 0), 400).map((b) => ({ unit: b.unit, color: b.color, rings: [b.poly] })); }
    finally { State.profile = pr; }
  },

  /** rango vertical útil de una sección: con o sin lo erosionado */
  range(s) {
    const p = s.profile, ex = s.zr || [p.vmin - (Number(State.prefs.depth) || 0), p.vmax + 300];
    return [ex[0], this.o.eros ? Math.max(ex[1], p.vmax + 150) : p.vmax + 350];
  },

  /** dibuja una sección; X,Y ya incluyen el desplazamiento. col = color único (superpuesto) */
  drawSec(s, X, Y, id, col) {
    const o = this.o, d = (pts) => pts.map((q, i) => `${i ? "L" : "M"}${X(q[0]).toFixed(1)},${Y(q[1]).toFixed(1)}`).join("");
    const out = [], topo = s.profile.d.map((k, i) => [k * 1000, s.profile.z[i]]).filter((q) => q[1] != null);
    const L = topo[topo.length - 1][0], lo = this.range(s)[0];
    const clip = `<clipPath id="ct${id}"><path d="${d(topo)}L${X(L).toFixed(1)},${Y(lo).toFixed(1)}L${X(0).toFixed(1)},${Y(lo).toFixed(1)}Z"/></clipPath>`;
    if (!col) for (const p of this.polysOf(s)) {
      if (p.eros && !o.eros) continue;
      out.push(`<path d="${p.rings.map((r) => d(r) + "Z").join("")}" fill="${p.color || "#9c8ac9"}" fill-rule="evenodd" fill-opacity="${p.eros ? 0.32 : 1}"${p.eros ? "" : ` stroke="${p.color || "#9c8ac9"}" stroke-width="0.6"`}><title>${xesc(p.unit)}${p.eros ? " (erosionada)" : ""}</title></path>`);
    }
    const order = { form: 0, guide: 0, bedding: 1, contact: 2, horizon: 3, unconformity: 4, fault: 5 };
    const names = [];
    for (const l of (s.lines || []).slice().sort((a, b) => (order[a.kind] ?? 2) - (order[b.kind] ?? 2))) {
      if (col && (l.kind === "bedding" || l.kind === "form" || l.kind === "guide" || l.eros)) continue;
      if (l.kind === "bedding" && !o.capas) continue;
      if ((l.eros || l.kind === "form") && !o.eros) continue;
      const st = SecModel.style(l) || { color: l.kind === "guide" ? "#8d98a5" : "#222", w: l.kind === "guide" ? 0.8 : 1.4, dash: l.kind === "guide" ? [5, 4] : null };
      const px = l.pts.map((q) => [X(q[0]), Y(q[1])]);
      const path = (st.wavy ? SecModel.wavy(px) : px).map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)},${q[1].toFixed(1)}`).join("");
      const tip = `<title>${xesc([SecModel.KIND[l.kind], l.name || l.unit, l.tipo, l.inferida ? "inferida" : "", l.nota].filter(Boolean).join(" · "))}</title>`;
      const c = col || st.color, w = col ? (l.kind === "fault" ? 2.6 : l.kind === "unconformity" ? 1.8 : 0.9) : st.w;
      const at = `fill="none" stroke-linejoin="round"${st.dash ? ` stroke-dasharray="${st.dash.join(",")}"` : ""}`;
      const a = l.eros ? 0.5 : col && l.kind === "contact" ? 0.55 : st.alpha || 1;
      const g = [];
      if (st.casing) g.push(`<path d="${path}" fill="none" stroke="#fff" stroke-width="${w + 2}" stroke-opacity="${col ? 0.8 : 0.65}"/>`);
      g.push(`<path d="${path}" ${at} stroke="${c}" stroke-width="${w}" stroke-opacity="${a}"/>`);
      // lo que sigue sobre el relieve (fallas, discordancias): tenue y segmentado
      if (!col && o.eros && (l.kind === "fault" || l.kind === "unconformity" || l.kind === "horizon")) out.push(`<path d="${path}" fill="none" stroke="${c}" stroke-width="1" stroke-dasharray="3,4" stroke-opacity=".5"/>`);
      out.push(l.eros || st.over ? `<g>${tip}${g.join("")}</g>` : `<g clip-path="url(#ct${id})">${tip}${g.join("")}</g>`);
      if (!col && o.nombres && l.kind === "fault") names.push(l);
    }
    out.push(`<path d="${d(topo)}" fill="none" stroke="${col || "#000"}" stroke-width="${col ? 1 : 1.4}"${col ? ' stroke-opacity=".7"' : ""}/>`);
    // nombres de fallas: sobre su punto más alto, sin pisarse
    const used = [];
    const text = (x, y, t, o2 = "") => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" stroke="#fff" stroke-width="3" paint-order="stroke" ${o2}>${xesc(t)}</text>`;
    const place = (x, y, t, fs) => {
      const w = t.length * fs * 0.54;
      for (let k = 0; k < 12 && used.some((u) => Math.abs(u[0] - x) < (u[2] + w) / 2 + 3 && Math.abs(u[1] - y) < fs + 1); k++) y -= fs + 1;
      used.push([x, y, w]); return y;
    };
    if (!col) {
      for (const [k, q] of Object.entries(s.marks || {})) { const x = X(q[0]), yt = Y(SecModel.zAt(s.profile, q[0])), y = place(x, yt - 9, k, 11); out.push(`<path d="M${x.toFixed(1)},${(yt - 6).toFixed(1)}v5" stroke="#000"/>` + text(x, y, k, 'font-size="11" font-weight="700" fill="#000"')); }
      for (const l of names) {
        if (/\bs\/n\b/.test(l.name || "")) continue;  // sin nombre en la figura: no se rotula
        // con lo erosionado oculto, el nombre va donde la falla corta el relieve
        const t = String(l.name || "falla"), vis = o.eros ? l.pts : SecModel.below(l.pts, s.profile);
        if (!vis.length) continue;
        const top = vis.reduce((a, b) => (b[1] > a[1] ? b : a));
        const zt = SecModel.zAt(s.profile, top[0]), near = top[1] > zt - 500;
        const x = X(top[0]), y = place(x, Y(near ? Math.max(zt, top[1]) : top[1]) - 8, t, 9.5);
        out.push(text(x, y, t, 'font-size="9.5" fill="#a3131f"'));
      }
    }
    return clip + out.join("");
  },

  /** SVG completo de la vista actual (ancho en px) */
  svg(W) {
    const S = this.shown(), o = this.o;
    if (!S.length) return "";
    const off = SecModel.offsets(S, o.align), len = S.map((s) => s.profile.d[s.profile.d.length - 1] * 1000);
    const pl = 48, pr = 14, smax = Math.max(...S.map((_, i) => off[i] + len[i])), k = (W - pl - pr) / smax, kz = k * o.ve;
    const out = [], geo = [];
    let y = 6;
    const axes = (s0, L, zlo, zhi, X, Y) => {
      const step = zhi - zlo > 6000 ? 2000 : 1000, a = [];
      for (let z = Math.ceil(zlo / step) * step; z <= zhi; z += step) a.push(`<path d="M${X(0).toFixed(1)},${Y(z).toFixed(1)}H${X(L).toFixed(1)}" stroke="#d9dde2" stroke-width=".7"/><text x="${(X(0) - 5).toFixed(1)}" y="${(Y(z) + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#555">${fmt(z || 0)}</text>`);
      return a.join("");
    };
    const kmAxis = (L, X, yb) => { let t = `<path d="M${X(0).toFixed(1)},${yb}H${X(L).toFixed(1)}" stroke="#555"/>`; const kk = k * 1000, st = kk >= 28 ? 1 : kk >= 14 ? 2 : kk >= 6 ? 5 : kk >= 3 ? 10 : 20; for (let d = 0; d * 1000 <= L; d += st) t += `<path d="M${X(d * 1000).toFixed(1)},${yb}v4" stroke="#555"/><text x="${X(d * 1000).toFixed(1)}" y="${yb + 13}" text-anchor="middle" font-size="9" fill="#555">${d}${d + st > L / 1000 ? " km" : ""}</text>`; return t; };
    if (o.modo === "superpuesto") {
      const R = S.map((s) => { const r = this.range(s); return [r[0], s.profile.vmax + 350]; }), lo = Math.min(...R.map((r) => r[0])), hi = Math.max(...R.map((r) => r[1]));
      const Y = (z) => y + 6 + (hi - z) * kz, H = (hi - lo) * kz, X0 = (s) => pl + s * k;
      out.push(axes(0, smax, lo, hi, X0, Y));
      S.forEach((s, i) => { const X = (v) => pl + (v + off[i]) * k; out.push(`<g data-sec="${xesc(s.id)}">${this.drawSec(s, X, Y, i, this.colorOf(s))}</g>`); geo.push({ s, off: off[i], Y, lo, hi, y0: y, y1: y + H + 6 }); });
      out.push(kmAxis(smax, X0, y + H + 10)); y += H + 34;
    } else {
      S.forEach((s, i) => {
        const [lo, hi] = this.range(s), top = y + 24, Y = (z) => top + (hi - z) * kz, X = (v) => pl + (v + off[i]) * k, H = (hi - lo) * kz;
        out.push(`<g data-sec="${xesc(s.id)}"><text x="6" y="${y + 13}" font-size="13" font-weight="700" fill="#111">${xesc(s.name)}</text>${axes(0, len[i], lo, hi, X, Y)}${this.drawSec(s, X, Y, i)}${kmAxis(len[i], X, top + H + 3)}</g>`);
        geo.push({ s, off: off[i], Y, lo, hi, y0: y, y1: top + H + 18, top });
        y = top + H + 30;
      });
    }
    this.geo = { list: geo, pl, k, H: y, W, kz };
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Math.ceil(y)}" viewBox="0 0 ${W} ${Math.ceil(y)}" font-family="Arial, Helvetica, sans-serif"><rect width="100%" height="100%" fill="#fff"/>${out.join("")}</svg>`;
  },
  colorOf(s) { const i = this.secs().indexOf(s); return this.PAL[i % this.PAL.length]; },

  legend() {
    const u = new Map(), S = this.shown();
    if (this.o.modo !== "superpuesto") for (const s of S) for (const p of this.polysOf(s)) if (!p.eros || this.o.eros) u.set(p.unit, p.color);
    const ks = new Set(S.flatMap((s) => (s.lines || []).map((l) => l.kind)));
    const ln = (d, c, w, dash) => `<svg width="28" height="10"><path d="${d}" fill="none" stroke="${c}" stroke-width="${w}"${dash ? ` stroke-dasharray="${dash}"` : ""}/></svg>`;
    const wave = "M1,5" + Array.from({ length: 26 }, (_, i) => `L${i + 2},${(5 + 2.4 * Math.sin((i + 1) / 9 * 2 * Math.PI)).toFixed(1)}`).join("");
    const it = [];
    for (const [n, c] of u) it.push(`<span><i style="background:${c}"></i>${esc(n)}</span>`);
    if (this.o.modo !== "superpuesto") {
      if (ks.has("fault")) it.push(`<span>${ln("M1,5H27", "#d3202f", 2.6)}Falla</span><span>${ln("M1,5H27", "#d3202f", 2.6, "7,4")}Falla inferida</span>`);
      if (ks.has("unconformity")) it.push(`<span>${ln(wave, "#111", 1.8)}Discordancia, disconformidad o paraconformidad</span>`);
      if (ks.has("contact")) it.push(`<span>${ln("M1,5H27", "#1d2126", 1)}Contacto</span>`);
      if (ks.has("bedding") && this.o.capas) it.push(`<span>${ln("M1,5H27", "#1d2126", 0.6)}Estratificación</span>`);
      if (this.o.eros) it.push(`<span><i style="background:#0005"></i>Tono pálido o línea segmentada gris: proyección erosionada</span>`);
    } else it.push(`<span>${ln("M1,5H27", "#333", 2.6)}Falla</span><span>${ln(wave, "#333", 1.8)}Discordancia, disconformidad o paraconformidad</span><span>${ln("M1,5H27", "#333", 0.9)}Contacto</span>`);
    return it.join("");
  },

  table() {
    const S = this.shown().filter((s) => s.claves);
    if (!S.length) return "";
    const cols = [];
    for (const s of S.slice().sort((a, b) => Object.keys(b.claves).length - Object.keys(a.claves).length)) for (const k of Object.keys(s.claves)) if (!cols.includes(k)) cols.push(k);
    return `<h3>Qué propone cada modelo</h3><div class="ctw"><table><tr><th>Modelo</th>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>
      ${S.map((s) => `<tr><th>${esc(s.name)}</th>${cols.map((c) => `<td>${esc(s.claves[c] || "—")}</td>`).join("")}</tr>`).join("")}</table></div>`;
  },
  notes() {
    const S = this.shown(), f = [...new Set(S.map((s) => s.fuente).filter(Boolean))], g = new Map();
    for (const s of S) if (s.nota) g.set(s.nota, (g.get(s.nota) || []).concat(s.name));
    return g.size || f.length ? `<h3>Fuente y calibración</h3>${[...g].map(([n, w]) => `<p><b>${esc(w.join(", "))}:</b> ${esc(n)}</p>`).join("")}${f.map((x) => `<p>${esc(x)}</p>`).join("")}` : "";
  },

  /* ---------- vista ---------- */
  open() {
    const gs = this.grupos();
    if (!gs.length) { toast("No hay secciones interpretadas que contrastar: dibuja horizontes o fallas, o importa un archivo de secciones.", "bad", 5000); return; }
    const a = State.active();
    this.o.grupo = a && gs.includes(a.grupo || "Otras secciones") && this.all().includes(a) ? a.grupo || "Otras secciones" : gs[0];
    let el = $("contrast");
    if (!el) {
      el = document.createElement("div"); el.id = "contrast"; document.body.appendChild(el);
      el.innerHTML = `<div class="cbar"><b>Contrastar modelos</b>
          <select id="ctG" title="Grupo de secciones"></select>
          <span class="seg" id="ctM"><button data-m="apilado">Apilados</button><button data-m="superpuesto">Superpuestos</button></span>
          <label>Alinear por <select id="ctA"></select></label>
          <label>Exageración <select id="ctV"><option value="1">1×</option><option value="1.5">1,5×</option><option value="2">2×</option></select></label>
          <label>Tamaño <select id="ctZ"><option value="1">ajustado</option><option value="0.7">70 %</option><option value="0.5">50 %</option><option value="1.6">160 %</option></select></label>
          <label><input type="checkbox" id="ctB" checked> Estratificación</label>
          <label><input type="checkbox" id="ctE"> Erosionado</label>
          <label><input type="checkbox" id="ctN" checked> Nombres</label>
          <span class="sp"></span><button id="ctS">⤓ SVG</button><button id="ctP">⤓ PNG</button><button id="ctX" aria-label="Cerrar">✕ Cerrar</button></div>
        <div id="ctC" class="chips"></div><div id="ctL" class="leg"></div><div id="ctR" class="read" aria-live="off"></div>
        <div id="ctBody"><div id="ctF"></div><div id="ctT"></div></div>`;
      $("ctG").onchange = (e) => { this.o.grupo = e.target.value; this.render(true); };
      $("ctA").onchange = (e) => { this.o.align = e.target.value; this.render(); };
      $("ctV").onchange = (e) => { this.o.ve = Number(e.target.value); this.render(); };
      $("ctZ").onchange = (e) => { this.o.tam = Number(e.target.value); this.render(); };
      $("ctB").onchange = (e) => { this.o.capas = e.target.checked; this.render(); };
      $("ctE").onchange = (e) => { this.o.eros = e.target.checked; this.render(); };
      $("ctN").onchange = (e) => { this.o.nombres = e.target.checked; this.render(); };
      $("ctM").onclick = (e) => { const b = e.target.closest("button"); if (b) { this.o.modo = b.dataset.m; this.render(); } };
      $("ctC").onclick = (e) => {
        const b = e.target.closest("button"); if (!b) return;
        if (b.dataset.todo) {
          const S = this.secs(), k = S.find((s) => s.id === State.secId) || S[0];
          for (const s of S) this.o.off[s.id] = b.dataset.todo === "0" && s !== k;
          this.render(); return;
        }
        const id = b.dataset.id;
        if (!this.o.off[id] && this.shown().length === 1) { toast("Deja al menos un modelo visible."); return; }
        this.o.off[id] = !this.o.off[id]; this.render();
      };
      $("ctX").onclick = () => this.close();
      $("ctS").onclick = () => downloadBlob(new Blob([this.sheet()], { type: "image/svg+xml" }), this.fname() + ".svg");
      $("ctP").onclick = () => this.png();
      $("ctF").addEventListener("pointermove", (e) => this.move(e));
      $("ctF").addEventListener("pointerdown", (e) => this.move(e));
      $("ctF").addEventListener("pointerleave", () => this.leave());
      window.addEventListener("resize", debounce(() => { if (!el.hidden) this.render(); }, 150));
      document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !el.hidden) this.close(); });
    }
    el.hidden = false; this.render(true); $("ctX").focus();
  },
  close() { $("contrast").hidden = true; },

  render(groupChanged) {
    const gs = this.grupos(), secs = this.secs();
    $("ctG").innerHTML = gs.map((g) => `<option${g === this.o.grupo ? " selected" : ""}>${esc(g)}</option>`).join("");
    const marks = [...new Set(secs.flatMap((s) => Object.keys(s.marks || {})))].filter((m) => secs.every((s) => s.marks && s.marks[m]));
    if (!["inicio", "geo", ...marks].includes(this.o.align)) this.o.align = "geo";
    $("ctA").innerHTML = [["geo", "posición geográfica"], ["inicio", "inicio de la sección"], ...marks.map((m) => [m, `contacto ${m}`])].map(([v, t]) => `<option value="${esc(v)}"${v === this.o.align ? " selected" : ""}>${esc(t)}</option>`).join("");
    $$("#ctM button").forEach((b) => b.classList.toggle("on", b.dataset.m === this.o.modo));
    const over = this.o.modo === "superpuesto";
    for (const id of ["ctB", "ctE", "ctN"]) $(id).disabled = over;
    $("ctC").innerHTML = (secs.length > 4 ? `<button class="todo" data-todo="1">Todas</button><button class="todo" data-todo="0">Solo la activa</button>` : "") + secs.map((s) => `<button data-id="${esc(s.id)}" aria-pressed="${!this.o.off[s.id]}">${over ? `<i style="background:${this.colorOf(s)}"></i>` : ""}${esc(s.name)}</button>`).join("");
    $("ctL").innerHTML = this.legend();
    this.leave();
    $("ctF").innerHTML = this.svg(Math.round(Math.max(560, $("ctBody").clientWidth - 44) * this.o.tam)) + `<div id="ctLine" hidden></div>`;
    $("ctT").innerHTML = this.table() + this.notes();
    if (groupChanged) $("ctBody").scrollTop = 0;
  },

  /** la misma posición (distancia y cota) leída en todos los modelos */
  move(e) {
    const G = this.geo; if (!G) return;
    const r = $("ctF").querySelector("svg").getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const over = this.o.modo === "superpuesto", h = G.list.find((q) => y >= q.y0 && y <= q.y1) || null;
    const s = (x - G.pl) / G.k;
    if (!h || s < 0) { this.leave(); return; }
    const z = h.hi - (y - (over ? h.y0 + 6 : h.top)) / G.kz;
    const ln = $("ctLine"); ln.hidden = false; ln.style.left = x + "px"; ln.style.height = G.H + "px";
    $("ctR").innerHTML = this.readAt(s, z);
  },
  readAt(s, z) {
    return `<b>${fmt(s / 1000, 2)} km · cota ${fmt(z)} m</b>` + this.geo.list.map((q) => {
      const t = s - q.off, L = q.s.profile.d[q.s.profile.d.length - 1] * 1000;
      const p = t < 0 || t > L ? null : SecModel.polyAt(this.polysOf(q.s), t, z);
      const what = t < 0 || t > L ? "fuera de la sección" : p ? p.unit + (p.eros ? ", erosionada" : "") : z > SecModel.zAt(q.s.profile, t) ? "sobre el relieve" : "sin interpretar";
      return `<span>${p ? `<i style="background:${p.color}"></i>` : ""}<b>${esc(q.s.name)}</b> ${esc(what)}</span>`;
    }).join("");
  },
  leave() { const l = $("ctLine"); if (l) l.hidden = true; $("ctR").innerHTML = `<span>Pasa el cursor sobre una sección para leer la misma posición y cota en todos los modelos.</span>`; },

  fname() { return ("contraste_" + this.o.grupo + "_" + this.o.modo).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w-]+/g, "_"); },
  /** lámina: secciones + leyenda, para exportar */
  sheet() {
    const W = 1400, body = this.svg(W), G = this.geo, u = new Map(), over = this.o.modo === "superpuesto";
    if (!over) { for (const s of this.shown()) for (const p of this.polysOf(s)) u.set(p.unit, p.color); }
    else for (const s of this.shown()) u.set(s.name, this.colorOf(s));
    const it = [...u], n = 4, H = Math.ceil(it.length / n) * 18 + 70, y0 = Math.ceil(G.H);
    const f = [...new Set(this.shown().map((s) => s.fuente).filter(Boolean))].join(" ");
    const leg = it.map(([t, c], i) => `<g transform="translate(${20 + (i % n) * 340},${y0 + 24 + Math.floor(i / n) * 18})"><rect width="18" height="11" fill="${c}" stroke="#000" stroke-width=".4"/><text x="25" y="10" font-size="12">${xesc(t)}</text></g>`).join("");
    const yk = y0 + H - 36;
    const wave = SecModel.wavy([[150, yk], [178, yk]]).map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)},${q[1].toFixed(1)}`).join("");
    const keys = `<g font-size="12"><path d="M20,${yk}h28" stroke="${over ? "#333" : "#d3202f"}" stroke-width="2.6"/><text x="54" y="${yk + 4}">Falla</text><path d="${wave}" fill="none" stroke="#111" stroke-width="1.8"/><text x="184" y="${yk + 4}">Discordancia, disconformidad o paraconformidad</text><text x="520" y="${yk + 4}">Línea segmentada: inferida · Exageración vertical ${fmt(this.o.ve, 1)}×</text></g>`;
    const out = body.replace(/<svg ([^>]*?)height="\d+" viewBox="[^"]*"/, `<svg $1height="${y0 + H}" viewBox="0 0 ${W} ${y0 + H}"`)
      .replace(/<\/svg>$/, `${leg}${keys}<text x="20" y="${y0 + H - 10}" font-size="10" fill="#555">${xesc(f)}</text></svg>`);
    this.render();
    return out;
  },
  png() {
    const img = new Image(), url = URL.createObjectURL(new Blob([this.sheet()], { type: "image/svg+xml" }));
    img.onload = () => {
      const k = Math.min(2, 16000 / img.height), cv = document.createElement("canvas");
      cv.width = img.width * k; cv.height = img.height * k;
      cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height); URL.revokeObjectURL(url);
      cv.toBlob((b) => (b ? downloadBlob(b, this.fname() + ".png") : toast("No pude crear el PNG: exporta el SVG.", "bad")), "image/png");
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast("No pude crear el PNG: exporta el SVG.", "bad"); };
    img.src = url;
  },
};

if (typeof module !== "undefined") module.exports = SecModel;
