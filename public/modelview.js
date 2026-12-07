/* Shared by the villa page (app.js: library, "i" window) and the catalog page (catalog.js): loading a library model and showing it in a 3D viewer.
   Needs base.js (Env), three, GLTFLoader, meshopt_decoder, OrbitControls and thumbs.js. Exposes window.ModelView. */
(() => {
"use strict";

/* ---------------- loading ---------------- */
const loader = new THREE.GLTFLoader();
if (window.MeshoptDecoder) loader.setMeshoptDecoder(window.MeshoptDecoder);   // compressed models (EXT_meshopt_compression)

/* download with progress (fetch + ReadableStream); the file name is unique and served immutable, so the browser cache keeps it after the first time */
async function fetchBuf(url, onProg, total) {
  const r = await fetch(url); if (!r.ok) throw new Error("http " + r.status);
  const len = +r.headers.get("content-length") || total || 0;
  if (!r.body || !r.body.getReader) { const b = await r.arrayBuffer(); onProg && onProg(1, b.byteLength, b.byteLength); return b; }
  const rd = r.body.getReader(), parts = []; let got = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; if (onProg) onProg(len ? Math.min(1, got / len) : 0, got, len); }
  const out = new Uint8Array(got); let o = 0; for (const c of parts) { out.set(c, o); o += c.length; }
  return out.buffer;
}
/* A compressed model keeps its vertex positions as normalised integers (KHR_mesh_quantization). The GPU un-normalises them, but three r128's CPU side (raycast, Box3, bounding spheres)
   reads the raw integers, so a click missed the model and its size was wrong. Positions become plain floats (the node's own scale already restores the real size). */
const NORM_DIV = { Int16Array: 32767, Uint16Array: 65535, Int8Array: 127, Uint8Array: 255 };
function unquantize(root) {
  root.traverse(o => {
    if (!o.isMesh || !o.geometry) return;
    const g = o.geometry, p = g.attributes.position; if (!p || !p.normalized) return;
    const arr = p.isInterleavedBufferAttribute ? p.data.array : p.array, div = NORM_DIV[arr.constructor.name]; if (!div) return;
    const f = new Float32Array(p.count * 3), signed = arr.constructor.name[0] === "I";
    for (let i = 0; i < p.count; i++) { f[i * 3] = p.getX(i) / div; f[i * 3 + 1] = p.getY(i) / div; f[i * 3 + 2] = p.getZ(i) / div; }
    if (signed) for (let i = 0; i < f.length; i++) if (f[i] < -1) f[i] = -1;
    g.setAttribute("position", new THREE.BufferAttribute(f, 3));
    g.boundingBox = null; g.boundingSphere = null;
  });
  return root;
}
const parseGltf = buf => new Promise((res, rej) => loader.parse(buf, Env.url("/uploads/"), g => { unquantize(g.scene); res(g); }, rej));
const loadGltfProgress = (url, onProg, total) => fetchBuf(url, onProg, total).then(parseGltf);

/* uploaded models: normalise units / pivot (mm, cm -> m; origin at bottom centre) */
function normalizeModel(root) {
  const bb = new THREE.Box3().setFromObject(root), sz = new THREE.Vector3(), c = new THREE.Vector3(); bb.getSize(sz); bb.getCenter(c);
  let k = 1; const mx = Math.max(sz.x, sz.y, sz.z); if (mx > 60) k = 0.001; else if (mx > 6) k = 0.01;
  const wrap = new THREE.Group(); root.position.set(-c.x, -bb.min.y, -c.z); const inner = new THREE.Group(); inner.add(root); inner.scale.setScalar(k); wrap.add(inner);
  return wrap;
}
/* what the participants download: the compressed copy unless the editor chose the original (or none exists yet) */
const servedSize = m => !m ? 0 : (m.liteFile && !m.useOrig ? m.sizeLite : (m.sizeOrig || m.sizeBytes)) || 0;
/* own copy of a model, never shared with the scene: the caller disposes it */
const loadFresh = (m, onProg) => loadGltfProgress(Env.url("/uploads/") + m.file, onProg || null, servedSize(m)).then(g => normalizeModel(g.scene));

/* ---------------- words ---------------- */
const fmtDims = d => d ? d.join("×") + _t(" мм") : _t("— мм");
const fmtSize = b => b < 1048576 ? Math.max(1, Math.round((b || 0) / 1024)) + _t(" КБ") : (b / 1048576).toFixed(1) + _t(" МБ");
const mmOf = sz => [Math.round(sz.x * 1000), Math.round(sz.z * 1000), Math.round(sz.y * 1000)];
const thumbSrc = m => m.thumb ? Env.url("/uploads/") + m.thumb + "?t=" + (m.thumbAt || 0) : null;
/* "№12"; nothing for a model without a number */
const numText = m => m && Number.isInteger(m.num) && m.num >= 1 ? "№" + m.num : "";

/* ---------------- search ---------------- */
/* "12", "#12", "№12", "N12", "no 12": the number asked for, or null when the query is ordinary text */
const numQuery = q => { const m = /^\s*(?:#|№|n|no\.?|nº)?\s*(\d{1,6})\s*$/i.exec(String(q || "")); return m ? +m[1] : null; };
/* does the model answer the query: ordinary text is looked for in the name; "12", "#12" and "№12" find the model with that number (in any folder)
   and the models with 12 in their name */
function matches(m, q) {
  q = String(q || "").trim().toLowerCase(); if (!q) return true;
  const name = String(m.name || _t("Модель")).toLowerCase(), n = numQuery(q);
  return n !== null ? m.num === n || name.includes(String(n)) : name.includes(q);
}

/* ---------------- the 3D viewer ---------------- */
/* mount(view, load, opts) puts a WebGL viewer into `view` (a sized element) and shows the object `load()` returns (a detached Object3D).
   Returns {show(load), resetView(), setBackground(css|null), dispose(), controls, renderer, canvas, st, obj}.
   opts: autoRotate (default true), canvasClass, onLoaded(m), onError(e). The object is never shared: it is disposed when replaced or on dispose(). */
function mount(view, load, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.outputEncoding = THREE.sRGBEncoding; renderer.setClearColor(0, 0);
  const cam = new THREE.PerspectiveCamera(35, 1, 0.01, 500), cv = renderer.domElement;
  cv.className = opts.canvasClass || "pv-cv"; cv.setAttribute("aria-label", _t("3D-предпросмотр"));
  const m = { renderer, cam, canvas: cv, controls: null, st: null, obj: null, raf: 0, dead: false };
  const fit = () => { const w = view.clientWidth, h = view.clientHeight; if (w && h) { renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); } };
  const ro = new ResizeObserver(fit); ro.observe(view);
  const c = m.controls = new THREE.OrbitControls(cam, cv); c.enableDamping = true; c.dampingFactor = 0.08; c.autoRotate = opts.autoRotate !== false; c.autoRotateSpeed = 1.2; c.enablePan = false;
  c.addEventListener("start", () => { c.autoRotate = false; });
  let token = 0;
  const release = () => { cancelAnimationFrame(m.raf); m.raf = 0; if (m.st) { m.st.remove(); m.st = null; } if (m.obj) { Thumbs.disposeObject(m.obj); m.obj = null; } };
  m.resetView = () => {
    if (!m.st) return;
    const r = Math.max(m.st.size.length() / 2, 0.05), ce = m.st.center;
    cam.position.set(ce.x + r * 2.6 * Math.sin(0.61) * Math.cos(0.5), ce.y + r * 2.6 * Math.sin(0.5), ce.z + r * 2.6 * Math.cos(0.61) * Math.cos(0.5));
    c.target.copy(ce); c.minDistance = r * 0.8; c.maxDistance = r * 8; cam.near = r / 50; cam.far = r * 40; cam.updateProjectionMatrix();
    c.autoRotate = opts.autoRotate !== false; c.update();
  };
  m.setBackground = css => { view.style.background = css || ""; };
  m.show = async fn => {
    const t = ++token; release();
    const note = document.createElement("div"); note.className = "pv-load"; note.textContent = _t("Загружаю модель…"); view.textContent = ""; view.append(note);
    let obj;
    try { obj = await fn(); }
    catch (e) { console.warn(e); if (t === token && !m.dead) { note.textContent = _t("Не удалось загрузить модель."); opts.onError && opts.onError(e); } return; }
    if (t !== token || m.dead) { Thumbs.disposeObject(obj); return; }
    m.obj = obj; m.st = Thumbs.stage(obj);
    m.resetView(); view.textContent = ""; view.append(cv); fit();
    const loop = () => { if (t !== token || m.dead) return; m.raf = requestAnimationFrame(loop); c.update(); renderer.render(m.st.scene, cam); };
    loop();
    opts.onLoaded && opts.onLoaded(m);
  };
  m.dispose = () => { m.dead = true; token++; release(); ro.disconnect(); c.dispose(); renderer.dispose(); renderer.forceContextLoss && renderer.forceContextLoss(); };
  if (load) m.show(load);
  return m;
}

window.ModelView = { loader, fetchBuf, unquantize, parseGltf, loadGltfProgress, normalizeModel, servedSize, loadFresh, fmtDims, fmtSize, mmOf, thumbSrc, numText, numQuery, matches, mount };
})();
