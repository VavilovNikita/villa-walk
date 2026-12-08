"use strict";
/* The hotel's underground utilities as a layer over the house (README "Коммуникации"). window.Utilities.
   - public/utilities/hotel_utilities.glb is fetched on the first switch-on only. It comes from the same .blend as the hotel export, so it stands with exactly the transform
     of scripts/hotel.json (TRANSFORM below: if a --fit ever rewrites hotel.json, change it here too).
   - While the layer is on, the house and the furniture are see-through. Nothing of theirs is changed for good: the materials are made translucent just before a frame is drawn
     (scene.onBeforeRender) and put back right after it (scene.onAfterRender), so paint, textures, picking and a model update never meet the "ghost" values.
   - The state is this screen's only: nothing is sent, saved or remembered. */
(() => {
const TRANSFORM = { rotateYDeg: -90, translate: [-19.7, 0, -87.8], scale: 1 };
const FILE = "/utilities/hotel_utilities.glb";
const GHOST_GROUND = 0.25, GHOST_BUILDING = 0.3;
const BACKDROP = 0x1b2a33;   // behind the see-through house instead of the sky: thin pipes read against it
/* the ground and the paving, by the names the viewer sees (GLTFLoader turns spaces of a node name into "_") */
const GROUND = /^(?:Участок_газон|Окрестности|Соседние_участки|Пол_зона_ресторана|Терр2_|Вилла_\d+_двор)|[Дд]орожк|[Гг]азон/;
const NETS = {
  water: { name: _t("Водопровод"), color: 0x1f8fff, light: 0x7cc0ff },
  sewer: { name: _t("Канализация"), color: 0xc4691c, light: 0xe8a566 },
  storm: { name: _t("Ливнёвка"), color: 0x10cfc0, light: 0x8cf0e6 },
};
/* node of the file -> its network, what it is, how deep it lies (metres below the ground). `fitting`: drawn in the lighter shade of the network */
const NODES = {
  "Водопровод_трубы": ["water", _t("Труба"), _t("глубина ≈ 0,5 м")],
  "Водомер": ["water", _t("Водомер"), _t("глубина до ≈ 0,6 м"), true],
  "Насос": ["water", _t("Насос"), _t("глубина до ≈ 0,6 м"), true],
  "Канализация_трубы": ["sewer", _t("Труба"), _t("глубина ≈ 0,9 м")],
  "Септики": ["sewer", _t("Септик"), _t("от 0,35 до 2,2 м")],
  "Септики_люки": ["sewer", _t("Люк септика"), _t("на уровне земли"), true],
  "Очистное_сооружение": ["sewer", _t("Очистное сооружение"), _t("от 0,3 до 2,6 м")],
  "Очистное_люки": ["sewer", _t("Люк очистного"), _t("на уровне земли"), true],
  "Жироуловитель": ["sewer", _t("Жироуловитель"), _t("глубина до ≈ 1,0 м"), true],
  "Ливнёвка_трубы": ["storm", _t("Труба"), _t("глубина ≈ 0,6 м")],
  "Ливнёвка_колодцы": ["storm", _t("Колодец"), _t("глубина до ≈ 0,9 м"), true],
  "Ливнёвка_решётки": ["storm", _t("Решётка"), _t("на уровне земли"), true],
};

function create({ THREE, scene, renderer, camera, loader, url, house, items, toast, onChange, topView }) {
  const $ = id => document.getElementById(id);
  const btn = $("bUtil"), panel = $("utilPanel"), tip = $("utilTip"), state = $("utilState");
  const shown = { water: true, sewer: true, storm: true };
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let on = false, group = null, loading = null, parts = [], hoverT = 0, tipPinned = false;

  /* ---- the see-through house ---- */
  let ghostRoot = null, ghostMeshes = [];   // [mesh, isGround] of the house on screen
  const saved = new Map();                  // material -> [transparent, opacity, depthWrite] for the length of one frame
  function indexGhost() {
    ghostRoot = house(); ghostMeshes = [];
    if (!ghostRoot) return;
    ghostRoot.traverse(o => {
      if (!o.isMesh) return;
      let ground = false; for (let p = o; p && p !== ghostRoot && !ground; p = p.parent) ground = GROUND.test(p.name);
      ghostMeshes.push([o, ground]);
    });
  }
  function ghost(material, opacity) {
    for (const m of Array.isArray(material) ? material : [material]) {
      if (saved.has(m)) continue;
      saved.set(m, [m.transparent, m.opacity, m.depthWrite]);
      m.transparent = true; m.opacity = Math.min(m.opacity, opacity); m.depthWrite = false;
    }
  }
  function unghost() { if (sky) { scene.background = sky; sky = null; } for (const [m, [t, o, d]] of saved) { m.transparent = t; m.opacity = o; m.depthWrite = d; } saved.clear(); }
  const backdrop = new THREE.Color(BACKDROP).convertSRGBToLinear();
  let sky = null;
  scene.onBeforeRender = () => {
    if (!on) return;
    unghost();   // a frame that threw must not leave its values behind to be taken for the real ones
    if (house() !== ghostRoot) indexGhost();
    /* the ground first: a material shared with a building keeps the ground's value */
    const look = (o, opacity) => { ghost(o.material, opacity); for (const s of o.userData.skins || []) ghost(s.material, opacity); };   // a painted face is a skin over the mesh (faces.js)
    for (const [o, g] of ghostMeshes) if (g) look(o, GHOST_GROUND);
    for (const [o, g] of ghostMeshes) if (!g) look(o, GHOST_BUILDING);
    items.traverse(o => { if (o.isMesh) ghost(o.material, GHOST_BUILDING); });
    sky = scene.background; scene.background = backdrop;
  };
  scene.onAfterRender = unghost;

  /* ---- the pipes ---- */
  function load() {
    if (loading) return loading;
    state.textContent = _t("Загружаю схему…"); state.hidden = false;
    loading = new Promise((res, rej) => loader.load(url(FILE), res, undefined, rej)).then(gltf => {
      const g = gltf.scene, mats = new Map();
      g.traverse(o => {
        if (!o.isMesh) return;
        let n = o; while (n && !NODES[n.name]) n = n.parent;
        const info = n && NODES[n.name], net = info ? info[0] : null;
        if (!net) { console.warn("Коммуникации: неизвестный узел «" + o.name + "»"); o.visible = false; return; }
        const hex = info[3] ? NETS[net].light : NETS[net].color;
        let m = mats.get(hex);
        if (!m) {
          m = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0, side: THREE.DoubleSide, fog: false });
          m.color.setHex(hex).convertSRGBToLinear(); m.emissive.copy(m.color); m.emissiveIntensity = 0.55;
          m.transparent = true;   // drawn in the same pass as the see-through house, after it (renderOrder), so it is never washed out by it
          mats.set(hex, m);
        }
        o.material = m; o.renderOrder = 20; o.castShadow = o.receiveShadow = false;
        parts.push({ mesh: o, net, what: info[1], depth: info[2] });
      });
      g.rotation.y = TRANSFORM.rotateYDeg * Math.PI / 180; g.position.fromArray(TRANSFORM.translate); g.scale.setScalar(TRANSFORM.scale);
      g.updateMatrixWorld(true);
      g.visible = on; group = g; scene.add(g); applyNets(); state.hidden = true;
    }).catch(err => { loading = null; state.hidden = true; throw err; });
    return loading;
  }
  function applyNets() { for (const p of parts) p.mesh.visible = shown[p.net]; }

  /* ---- switching ---- */
  function place() {
    if (!on) return;
    const t = $("top").getBoundingClientRect(), b = btn.getBoundingClientRect(), body = document.body.getBoundingClientRect();
    panel.style.top = (t.bottom - body.top + 6) + "px";
    panel.style.left = Math.max(12, Math.min(b.left - body.left, body.width - panel.offsetWidth - 12)) + "px";
  }
  function set(v) {
    v = !!v; if (v === on) return;
    on = v; btn.setAttribute("aria-pressed", on); panel.hidden = !on; document.body.classList.toggle("util-on", on);
    if (group) group.visible = on;
    if (!on) { unghost(); hideTip(); state.hidden = true; }
    place(); onChange(on);
    if (on) load().catch(err => { console.error(err); toast(_t("Не удалось загрузить схему коммуникаций.")); set(false); });
  }
  btn.onclick = () => set(!on);
  addEventListener("resize", place);
  $("top").addEventListener("scroll", place);
  for (const k of Object.keys(NETS)) {
    const box = $("util-" + k);
    box.checked = true;   // a browser may bring back the box of the previous visit: the layer remembers nothing
    box.onchange = () => { shown[k] = box.checked; applyNets(); hideTip(); };
  }
  $("bUtilTop").onclick = () => topView(group ? new THREE.Box3().setFromObject(group) : null);

  /* ---- what is under the pointer ---- */
  const OFFSETS = [[0, 0], [5, 0], [-5, 0], [0, 5], [0, -5], [9, 9], [-9, 9], [9, -9], [-9, -9]];   // pixels: a pipe seen from far above is a thin line
  function pick(x, y) {
    if (!on || !group) return null;
    const r = renderer.domElement.getBoundingClientRect(), list = parts.filter(p => p.mesh.visible).map(p => p.mesh);
    for (const [dx, dy] of OFFSETS) {
      ndc.set(((x + dx - r.left) / r.width) * 2 - 1, -((y + dy - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const h = ray.intersectObjects(list, false)[0];
      if (h) return parts.find(p => p.mesh === h.object);
    }
    return null;
  }
  function hideTip() { tip.hidden = true; tipPinned = false; }
  function showTip(p, x, y) {
    tip.textContent = "";
    const a = document.createElement("b"); a.textContent = NETS[p.net].name + " · " + p.what;
    const d = document.createElement("span"); d.textContent = p.depth;
    tip.append(a, d); tip.style.borderColor = "#" + NETS[p.net].color.toString(16).padStart(6, "0");
    const body = document.body.getBoundingClientRect(); tip.hidden = false;
    tip.style.left = Math.max(8, Math.min(x - body.left + 14, body.width - tip.offsetWidth - 8)) + "px";
    tip.style.top = Math.max(8, y - body.top - tip.offsetHeight - 10) + "px";
  }
  /* x, y: client pixels. A hover follows the mouse (at most every 40 ms); a click / tap keeps the tip until the next one */
  function hover(x, y) {
    if (!on || tipPinned) return;
    const now = performance.now(); if (now - hoverT < 40) return; hoverT = now;
    const p = pick(x, y); if (p) showTip(p, x, y); else tip.hidden = true;
  }
  function click(x, y) {
    if (!on) return false;
    const p = pick(x, y);
    if (p) { showTip(p, x, y); tipPinned = true; } else hideTip();
    return !!p;
  }
  renderer.domElement.addEventListener("pointerleave", () => { if (!tipPinned) tip.hidden = true; });
  /* the view changes under a pinned tip: it would point at nothing */
  renderer.domElement.addEventListener("wheel", hideTip, { passive: true, capture: true });
  renderer.domElement.addEventListener("pointerdown", hideTip, true);

  return {
    on: () => on, set, hover, click,
    /* the file lies in the hotel's coordinates: with the single-villa model there is nothing to show it under */
    available(hotel) { btn.hidden = !hotel; if (!hotel) set(false); ghostRoot = null; place(); },
    /* test hook (read only) */
    debug: () => ({ on, loaded: !!group, visible: !!(group && group.visible), nets: { ...shown },
      parts: parts.map(p => ({ name: p.mesh.name, net: p.net, visible: p.mesh.visible, box: (b => [b.min.toArray(), b.max.toArray()])(new THREE.Box3().setFromObject(p.mesh)) })) }),
  };
}
window.Utilities = { create, TRANSFORM, GROUND };
})();
