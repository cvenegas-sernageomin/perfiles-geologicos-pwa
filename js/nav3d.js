"use strict";
/* Navegación 3D como en Google Earth, sobre OrbitControls: arrastrar desplaza, rueda o botón derecho acercan,
   Mayús + arrastrar o rueda apretada giran e inclinan; con dos dedos se acerca, gira e inclina. Mismo código en
   mapocho-agua (nav3d.ts) y perfiles-geologicos (nav3d.js). Reemplaza métodos internos de OrbitControls
   (_panUp, _handle…): revisarlos si se actualiza Three.js. */
/* o = {ctl, cam, canvas, caja, punto(e) → Vector3 del terreno o null, dibuja(), inicio(), ocupado?(), antes?(), vertical?, rotulos?} */
function navegar3d(o) {
  const { ctl: k, cam, canvas: cv, caja, punto, dibuja, inicio, ocupado = () => false, antes = () => {}, vertical = true, rotulos = ['2D', '3D'] } = o;
  let anim = 0, toma = null, arrastre = false;
  const quieto = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* Valores de THREE.MOUSE (0 girar, 1 zoom, 2 desplazar) y THREE.TOUCH (1 desplazar, 3 zoom y girar). Mayús o Ctrl + izquierdo gira. */
  Object.assign(k.mouseButtons, { LEFT: 2, MIDDLE: 0, RIGHT: 1 }); Object.assign(k.touches, { ONE: 1, TWO: 3 });
  k.zoomToCursor = true; k.keyPanSpeed = 40; k.listenToKeyEvents(cv);
  cv.tabIndex = 0; cv.style.cursor = ''; cv.classList.add('nav3d-cv');
  // se desplaza sobre el terreno; casi de perfil, en el plano de la pantalla, para poder subir y bajar
  const plano = () => { k.screenSpacePanning = vertical && Math.abs(Math.PI / 2 - k.getPolarAngle()) < 0.35; };
  for (const t of ['pointerdown', 'wheel', 'keydown']) cv.addEventListener(t, plano, { capture: true, passive: true });
  const sube = k._panUp;
  k._panUp = (d, m) => sube.call(k, k.screenSpacePanning ? d : d / Math.max(0.3, Math.abs(Math.cos(k.getPolarAngle()))), m);

  /* Al arrastrar, el punto tomado del terreno queda bajo el cursor. */
  const enPlano = (e, z) => {
    const r = cv.getBoundingClientRect(), v = cam.position.clone().set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2, 0.5).unproject(cam).sub(cam.position).normalize();
    const t = (z - cam.position.z) / v.z;
    return t > 0 && t < 4 * k.getDistance() ? v.multiplyScalar(t).add(cam.position) : null;   // cerca del horizonte se iría muy lejos
  };
  cv.addEventListener('pointerdown', (e) => { toma = k.screenSpacePanning ? null : punto(e); cv.focus({ preventScroll: true }); });
  for (const h of ['_handleMouseMovePan', '_handleTouchMovePan']) {
    const orig = k[h];
    k[h] = (e) => {
      const p = toma && enPlano(e, toma.z);
      if (!p) { orig.call(k, e); return; }
      const v = toma.clone().sub(p); k.target.add(v); cam.position.add(v); cam.updateMatrixWorld(); k._panStart.set(e.clientX, e.clientY); k.update(); dibuja();
    };
  }
  /* Botón derecho: hacia abajo acerca, hacia arriba aleja, en torno al punto donde se apretó. */
  k._handleMouseDownDolly = (e) => { k._updateZoomParameters(e.clientX, e.clientY); k._dollyStart.set(e.clientX, e.clientY); };
  k._handleMouseMoveDolly = (e) => {
    const y = e.clientY - k._dollyStart.y; k._dollyStart.set(e.clientX, e.clientY);
    if (y) { k[y > 0 ? '_dollyIn' : '_dollyOut'](0.99 ** Math.abs(y)); k.update(); }
  };
  k.addEventListener('start', () => { anim = 0; });
  cv.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  let ocup = false;   // al apretar: el doble clic que termina un trazo llega aquí con el trazo ya cerrado
  cv.addEventListener('pointerdown', () => { ocup = ocupado(); }, true);
  cv.addEventListener('dblclick', (e) => { const p = !ocup && !ocupado() && punto(e); if (p) ir({ zoom: 0.5, en: p }); });
  cv.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const f = { n: () => ir({ az: 0 }), u: () => ir({ phi: 0.001 }), r: () => { anim = 0; inicio(); }, '+': () => ir({ zoom: 0.6 }), '-': () => ir({ zoom: 1.67 }) }[e.key.toLowerCase()];
    if (f) { e.preventDefault(); f(); }
  });
  /* Dos dedos que rotan entre sí giran el modelo. */
  const ded = new Map(), ang = () => { const [a, b] = [...ded.values()]; return Math.atan2(b[1] - a[1], b[0] - a[0]); };
  cv.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') ded.set(e.pointerId, [e.clientX, e.clientY]); });
  cv.addEventListener('pointermove', (e) => {
    if (!ded.has(e.pointerId)) return;
    const dos = ded.size === 2, a = dos && ang(); ded.set(e.pointerId, [e.clientX, e.clientY]);
    if (dos) { const g = ang() - a; k.rotateLeft(-Math.atan2(Math.sin(g), Math.cos(g))); }
  });
  for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, (e) => ded.delete(e.pointerId));

  /* Brújula, 2D/3D y zoom en pantalla */
  const nav = document.createElement('div');
  nav.className = 'nav3d'; nav.setAttribute('role', 'group'); nav.setAttribute('aria-label', 'Navegación 3D');
  nav.innerHTML = '<button type="button" class="bru" title="Clic: norte arriba. Arrastrar: girar e inclinar" aria-label="Brújula: norte arriba"><svg viewBox="-20 -20 40 40" width="36" height="36" aria-hidden="true"><path d="M0-18 5 0H-5Z" fill="#C0392B"/><path d="M0 18 5 0H-5Z" fill="#8a8f94"/></svg></button><button type="button" class="inc" title="Ver desde arriba o en perspectiva"></button><button type="button" class="zz" title="Acercar" aria-label="Acercar">+</button><button type="button" class="zz" title="Alejar" aria-label="Alejar">−</button>';
  nav.ctl = k; caja.append(nav);   // nav.ctl: para revisar la cámara en las pruebas
  const [bru, inc, mas, menos] = nav.children;
  inc.onclick = () => ir({ phi: k.getPolarAngle() < 0.05 ? Math.PI / 2 - 0.5 : 0.001 });
  mas.onclick = () => ir({ zoom: 0.6 }); menos.onclick = () => ir({ zoom: 1.67 });
  bru.onclick = () => { if (!arrastre) ir({ az: 0 }); arrastre = false; };
  let p0 = null;
  bru.addEventListener('pointerdown', (e) => { p0 = [e.clientX, e.clientY]; arrastre = false; bru.setPointerCapture(e.pointerId); });
  bru.addEventListener('pointermove', (e) => {
    if (!p0 || (!arrastre && Math.hypot(e.clientX - p0[0], e.clientY - p0[1]) < 5)) return;
    if (!arrastre) { arrastre = true; anim = 0; antes(); }
    k._rotateLeft((e.clientX - p0[0]) * 0.012); k.rotateUp((e.clientY - p0[1]) * 0.008); p0 = [e.clientX, e.clientY]; dibuja();
  });
  for (const t of ['pointerup', 'pointercancel']) bru.addEventListener(t, () => { p0 = null; });

  /** Lleva la cámara a otro azimut (az), inclinación (phi, desde la vertical) o distancia (zoom, en torno a `en`). */
  function ir({ az, phi, zoom = 1, en }) {
    antes(); k._sphericalDelta.set(0, 0, 0); k._panOffset.set(0, 0, 0);
    const t0 = k.target.clone(), a0 = k.getAzimuthalAngle(), f0 = k.getPolarAngle(), r0 = k.getDistance(), id = anim = {}, ini = performance.now(), ms = quieto() ? 1 : 300;
    const da = az == null ? 0 : Math.atan2(Math.sin(az - a0), Math.cos(az - a0)), df = phi == null ? 0 : Math.min(k.maxPolarAngle, phi) - f0, z = Math.min(k.maxDistance, Math.max(k.minDistance, r0 * zoom)) / r0;
    const paso = () => {
      if (anim !== id || !cv.isConnected) return;
      const u = Math.min(1, (performance.now() - ini) / ms), s = u * (2 - u), q = z ** s, a = a0 + da * s, f = f0 + df * s, r = r0 * q;
      if (en) k.target.copy(en).lerp(t0, q);
      cam.position.set(k.target.x + r * Math.sin(f) * Math.sin(a), k.target.y - r * Math.sin(f) * Math.cos(a), k.target.z + r * Math.cos(f));
      k.update(); dibuja();
      if (u < 1) requestAnimationFrame(paso); else anim = 0;
    };
    paso();
  }
  return {
    ir, para() { anim = 0; },
    pinta() { bru.firstChild.style.transform = `rotate(${k.getAzimuthalAngle()}rad)`; const t = rotulos[k.getPolarAngle() < 0.05 ? 1 : 0]; if (inc.textContent !== t) inc.textContent = t; },
  };
}
