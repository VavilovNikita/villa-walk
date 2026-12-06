/* Floors and roofs of every building of the house model, found from the geometry when the model is loaded (nothing is listed by name for one particular model).
   Window.Levels. Used by app.js for the top-view switch "Всё видно / Крыши / 1 этаж / 2 этаж".

   1. Buildings. Meshes are grouped by the prefix of their name ("Вилла_01_…", "Спа_2_…", "Главный корпус · 2 этаж · …"; in the hotel model everything that stands wholly on the
      villa's plot is one group, the villa itself), and each group falls apart into connected pieces (touching footprints): a gazebo that shares a name prefix with another one
      far away is a building of its own. Ground, sea, plants and context larger than 70 m are not part of any building.
   2. Floors of a building, by its own heights (a slope and different base levels need nothing special): the area of upward-facing triangles per height. The lowest big
      one is the ground floor; a higher one is a floor only if it is at least 2.4 m above the previous one, has 2.5 m of building above it and walls rising over it
      (so a flat roof, a ceiling under a pitched roof and a terrace edge are not floors).
   3. The top of the walls of the top floor: the height where the most vertical wall area ends (wall faces stop at the wall top; a pitched roof, a fascia and a chimney do not
      compete with the walls of a floor). Everything from there up is the roof.
   4. Cut heights per building, like an architect's plan: CUT (1.3 m) above the floor of each storey, and the wall top. A mesh that crosses a cut is cut into pieces along it
      (a merged "all facade walls" mesh of a main building, a door, a window), a mesh that does not belongs to the piece of the building it stands in. Pieces, bottom to top:
      0..n-1 = up to the cut of storey 1..n (storey k with its walls to 1.3 m, the floors and ceilings of the storeys below), n = the rest of the top storey's walls, n+1 = the roof.
      The slab between two storeys is under the cut of the lower one only by its top: a cut just under the next floor (the first version) went INTO a 0.3 m slab and left its lower half as a lid.
   Hiding: "roofs" hides the roof (n+1) of every building; "f1" everything above the first piece, "f2" above the second (a one-floor building has no cuts: both hide its roof).
   Items belong to the storey whose floor they stand on (their base, so a table is whole even if it is higher than the cut); on the roof they belong to the roof. */
(() => {
"use strict";
const BIN = 0.05, MARGIN = 0.3, HUGE = 70, MIN_FLOOR_GAP = 2.4, HEADROOM = 2.5, CUT = 1.3, FALLBACK_STOREY = 2.2;
const L = {};

/* the small table of what the rules cannot know (see README "Крыши и этажи"): groups that are scenery, not buildings */
L.NOT_BUILDINGS = new Set(["Ограда", "Водопад", "Фонтан", "Подпорная", "Окрестности", "Участок", "Море", "Терр2", "Дорога", "Насыпь", "Парковка"]);
/* what the rules cannot find: the wall top of a MULTI-floor group by its name prefix (empty: the main building is found on its own; one-floor buildings need none) */
L.OVERRIDES = {};
const SKIP_MAT = new Set(["Море", "Газон", "Растения"]);

const keyOfName = n => { const t = String(n || "").replace(/^Отель — /, "").split(/_| · /); return t[0] + (t[1] && /^\d+$/.test(t[1]) ? "_" + t[1] : ""); };

/* world-space positions (Float32Array xyz) and triangle index list of a mesh */
function worldGeometry(THREE, m, toRoot) {
  const g = m.geometry, pa = g.attributes.position, n = pa.count, e = toRoot.elements, pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
    pos[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12]; pos[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; pos[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  let idx = g.index ? g.index.array : null;
  if (!idx) { idx = new Uint32Array(n); for (let i = 0; i < n; i++) idx[i] = i; }
  return { pos, idx };
}

/* [bin, area] pairs of a Map, ascending */
const sorted = h => [...h.entries()].sort((a, b) => a[0] - b[0]);
/* groups of bins closer than gap bins: [{y, area}] */
function peaks(h, gap) {
  const out = []; let cur = null;
  for (const [b, a] of sorted(h)) {
    if (cur && b - cur.last <= gap) { cur.area += a; cur.ys += b * a; cur.last = b; if (a > cur.best[1]) cur.best = [b, a]; }
    else { cur = { area: a, ys: b * a, last: b, best: [b, a] }; out.push(cur); }
  }
  return out.map(p => ({ y: p.best[0] * BIN, area: p.area }));
}

/* analysis of one building: {box, y0, floors:[y…], planes:[y…], n, top} or null when it has nothing above its first floor */
function analyseBuilding(THREE, members, geoms, keyHint) {
  const box = { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9, y0: 1e9, y1: -1e9 };
  for (const o of members) { const b = o.bb; box.x0 = Math.min(box.x0, b.min.x); box.x1 = Math.max(box.x1, b.max.x); box.z0 = Math.min(box.z0, b.min.z); box.z1 = Math.max(box.z1, b.max.z); box.y0 = Math.min(box.y0, b.min.y); box.y1 = Math.max(box.y1, b.max.y); }
  if (box.y1 - box.y0 < 2.0) { analyseBuilding.why = "low"; return null; }
  const FA = Math.max(1, (box.x1 - box.x0) * (box.z1 - box.z0)), up = new Map(), vert = new Map();
  for (const o of members) {
    const { pos, idx } = geoms(o);
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz); if (len < 1e-9) continue;
      const area = len / 2, cy = ny / len;
      if (cy > 0.85) { const k = Math.round((pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3 / BIN); up.set(k, (up.get(k) || 0) + area); }
      else if (Math.abs(cy) < 0.25) { const k = Math.round(Math.max(pos[a + 1], pos[b + 1], pos[c + 1]) / BIN); vert.set(k, (vert.get(k) || 0) + area); }
    }
  }
  const vertArea = (lo, hi) => { let s = 0; for (const [k, a] of vert) { const y = k * BIN; if (y > lo && y <= hi) s += a; } return s; };
  const minA = Math.max(8, 0.12 * FA), cand = peaks(up, 2).filter(p => p.area >= minA);
  let first = cand[0] || peaks(up, 2).sort((a, b) => b.area - a.area)[0];
  const y0 = first && first.y <= box.y0 + 0.6 ? first.y : box.y0, floors = [y0];
  for (const p of cand) {
    if (p.y < floors[floors.length - 1] + MIN_FLOOR_GAP || box.y1 - p.y < HEADROOM) continue;
    if (vertArea(p.y + 1.8, p.y + 4.2) < Math.max(6, 0.04 * FA)) continue;
    floors.push(p.y);
  }
  /* one floor: the roof is every wide thing (both sides over half a metre: a roof, a ceiling, a canopy, a soffit, a pergola) that starts at least 1.5 m over the floor; walls
     (thin) stay, whatever their height. A building has no common "roof line" of its own: a restaurant is a pavilion, a kitchen and a toilet block of three different heights */
  if (floors.length === 1) {
    if (!members.some(o => isRoofMesh(o.bb, y0))) { analyseBuilding.why = "no roof piece"; return null; }
    return { box, y0, floors, planes: [], n: 1, top: null };
  }
  /* the top of the walls of the top floor: the strongest end of vertical wall area in its storey */
  const topFloor = floors[floors.length - 1], win = peaks(vert, 1).filter(p => p.y >= topFloor + 1.5 && p.y <= topFloor + 4.5), strongest = win.reduce((a, p) => Math.max(a, p.area), 0);
  /* the highest end of wall area that is a real share of the strongest one: a low fence round a courtyard ends lower, a fascia or a chimney is a sliver */
  const hi = win.filter(p => p.area >= 0.35 * strongest).pop(); let top = hi ? hi.y : topFloor + FALLBACK_STOREY;
  if (box.y1 < top + 0.25) { analyseBuilding.why = "no roof: top " + top.toFixed(2) + " y1 " + box.y1.toFixed(2) + " win " + win.map(p => p.y.toFixed(2) + ":" + p.area.toFixed(0)).join(" "); return null; }   // nothing rises over the walls: no roof, nothing to hide
  const ov = L.OVERRIDES[keyHint]; if (ov && ov.top != null && ov.top > topFloor + 1 && ov.top < box.y1) top = ov.top;
  const planes = floors.map(f => f + CUT); planes.push(top);
  return { box, y0, floors, planes, n: floors.length, top };
}

/* Sutherland-Hodgman against the plane y = p: {lo, hi} polygons of vertices (Float32Array of stride S) */
function clipPoly(poly, p, S) {
  const lo = [], hi = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], da = a[1] - p, db = b[1] - p;
    if (da <= 0) lo.push(a); if (da >= 0) hi.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) { const t = da / (da - db), v = new Float32Array(S); for (let k = 0; k < S; k++) v[k] = a[k] + (b[k] - a[k]) * t; lo.push(v); hi.push(v); }
  }
  return { lo, hi };
}

/* cuts a mesh along the planes: [{level, geometry}] with the geometry in root space (non-indexed) */
function sliceMesh(THREE, m, toRoot, planes) {
  const g = m.geometry, names = ["position", "normal", "uv", "uv2", "color"].filter(n => g.attributes[n]), sizes = names.map(n => g.attributes[n].itemSize), S = sizes.reduce((a, b) => a + b, 0);
  const nm = new THREE.Matrix3().getNormalMatrix(toRoot), e = toRoot.elements, ne = nm.elements;
  const vertex = i => {
    const v = new Float32Array(S); let o = 0;
    names.forEach((n, ai) => {
      const at = g.attributes[n], k = sizes[ai];
      if (n === "position") { const x = at.getX(i), y = at.getY(i), z = at.getZ(i); v[o] = e[0] * x + e[4] * y + e[8] * z + e[12]; v[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; v[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]; }
      else if (n === "normal") { const x = at.getX(i), y = at.getY(i), z = at.getZ(i), a = ne[0] * x + ne[3] * y + ne[6] * z, b = ne[1] * x + ne[4] * y + ne[7] * z, c = ne[2] * x + ne[5] * y + ne[8] * z, l = Math.hypot(a, b, c) || 1; v[o] = a / l; v[o + 1] = b / l; v[o + 2] = c / l; }
      else { v[o] = at.getX(i); if (k > 1) v[o + 1] = at.getY(i); if (k > 2) v[o + 2] = at.getZ(i); if (k > 3) v[o + 3] = at.getW(i); }
      o += k;
    });
    return v;
  };
  const buckets = planes.map(() => []).concat([[]]), cnt = g.index ? g.index.count : g.attributes.position.count, id = i => g.index ? g.index.getX(i) : i;
  for (let t = 0; t < cnt; t += 3) {
    let cur = [vertex(id(t)), vertex(id(t + 1)), vertex(id(t + 2))];
    for (let k = 0; k < planes.length && cur.length >= 3; k++) {
      let mn = 1e9, mx = -1e9; for (const v of cur) { mn = Math.min(mn, v[1]); mx = Math.max(mx, v[1]); }
      if (mx <= planes[k]) { buckets[k].push(cur); cur = null; break; }
      if (mn >= planes[k]) continue;
      const { lo, hi } = clipPoly(cur, planes[k], S); if (lo.length >= 3) buckets[k].push(lo); cur = hi;
    }
    if (cur && cur.length >= 3) buckets[planes.length].push(cur);
  }
  const out = [];
  buckets.forEach((polys, level) => {
    const tris = []; for (const p of polys) for (let i = 1; i + 1 < p.length; i++) tris.push(p[0], p[i], p[i + 1]);
    if (!tris.length) return;
    const geo = new THREE.BufferGeometry(); let o = 0;
    names.forEach((n, ai) => { const k = sizes[ai], arr = new Float32Array(tris.length * k); tris.forEach((v, i) => { for (let j = 0; j < k; j++) arr[i * k + j] = v[o + j]; }); geo.setAttribute(n, new THREE.BufferAttribute(arr, k)); o += k; });
    geo.computeBoundingBox(); geo.computeBoundingSphere();
    out.push({ level, geometry: geo });
  });
  return out;
}

const isRoofMesh = (bb, y0) => bb.min.y >= y0 + 1.5 && bb.max.x - bb.min.x > 0.5 && bb.max.z - bb.min.z > 0.5;
/* piece of a whole mesh that is not cut: by its middle against the cuts. A flat wide thing in the upper part of the top storey (a ceiling, a soffit, a canopy) is the roof's */
function levelOfMesh(bb, planes) {
  const n = planes.length - 1, mid = (bb.min.y + bb.max.y) / 2, h = bb.max.y - bb.min.y, wide = (bb.max.x - bb.min.x) > 0.5 && (bb.max.z - bb.min.z) > 0.5;
  let lv = 0; for (let k = 0; k < planes.length; k++) if (mid >= planes[k]) lv = k + 1;
  if (lv === n && h <= 0.4 && wide) lv = n + 1;
  return lv;
}
const crosses = (bb, p) => bb.min.y < p - 0.05 && bb.max.y > p + 0.25 && p - bb.min.y >= 0.25 && (bb.max.y - bb.min.y) > 0.5;

/* opts: {THREE, hotel, plot:{x0,x1,z0,z1}, matKey(name), add(mesh) called for a piece, replace(orig, pieces)} -> model */
L.build = (root, o) => {
  const THREE = o.THREE; root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert(), meshes = [];
  root.traverse(m => { if (m.isMesh && m.geometry && m.geometry.attributes.position && !Array.isArray(m.material)) meshes.push(m); });
  const infos = [];
  for (const m of meshes) {
    const bb = new THREE.Box3().setFromObject(m);
    if (SKIP_MAT.has(o.matKey(m.material.name || "")) || bb.max.x - bb.min.x > HUGE || bb.max.z - bb.min.z > HUGE) continue;
    const inPlot = !o.hotel || (o.plot && bb.min.x >= o.plot.x0 && bb.max.x <= o.plot.x1 && bb.min.z >= o.plot.z0 && bb.max.z <= o.plot.z1);
    const key = o.hotel ? (inPlot ? "villa" : keyOfName(m.name)) : "villa";
    if (L.NOT_BUILDINGS.has(key)) continue;
    infos.push({ m, bb, key });
  }
  /* connected pieces of every group */
  const byKey = new Map(); for (const i of infos) (byKey.get(i.key) || byKey.set(i.key, []).get(i.key)).push(i);
  const cache = new Map(), geoms = i => cache.get(i.m) || cache.set(i.m, worldGeometry(THREE, i.m, new THREE.Matrix4().multiplyMatrices(inv, i.m.matrixWorld))).get(i.m);
  const buildings = [], groups = [];
  L.log = [];
  const boxOf = ms => { const b = { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9 }; for (const i of ms) { b.x0 = Math.min(b.x0, i.bb.min.x); b.x1 = Math.max(b.x1, i.bb.max.x); b.z0 = Math.min(b.z0, i.bb.min.z); b.z1 = Math.max(b.z1, i.bb.max.z); } return b; };
  const area = b => (b.x1 - b.x0) * (b.z1 - b.z0), ymin = ms => ms.reduce((a, i) => Math.min(a, i.bb.min.y), 1e9), ymax = ms => ms.reduce((a, i) => Math.max(a, i.bb.max.y), -1e9);
  for (const [key, list] of byKey) {
    const par = list.map((_, i) => i), find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i].bb, b = list[j].bb;
      if (a.min.x <= b.max.x + MARGIN && b.min.x <= a.max.x + MARGIN && a.min.z <= b.max.z + MARGIN && b.min.z <= a.max.z + MARGIN) par[find(i)] = find(j);
    }
    const comps = new Map(); list.forEach((x, i) => { const r = find(i); (comps.get(r) || comps.set(r, []).get(r)).push(x); });
    for (const members of comps.values()) groups.push({ key, members, box: boxOf(members) });
  }
  /* a piece that lies inside the footprint of a bigger building (a balcony, a gazebo of a villa) is part of that building */
  groups.sort((a, b) => area(b.box) - area(a.box));
  const roots = [];
  for (const g of groups) {
    const gy = ymax(g.members), gy0 = ymin(g.members);
    /* a wing with a floor and a roof of its own is its own building (its own levels); only what has none - a balcony, a porch - joins the host */
    const own = analyseBuilding(THREE, g.members, geoms, g.key);
    const host = own ? null : roots.find(r => ymax(r.members) - ymin(r.members) >= 2 && gy0 >= ymin(r.members) - 0.5 && gy <= ymax(r.members) + 0.5 && (() => { const ix = Math.min(r.box.x1, g.box.x1) - Math.max(r.box.x0, g.box.x0), iz = Math.min(r.box.z1, g.box.z1) - Math.max(r.box.z0, g.box.z0); return ix > 0 && iz > 0 && ix * iz >= 0.9 * area(g.box); })());
    if (host) { host.members.push(...g.members); host.box = boxOf(host.members); host.merged = (host.merged || 0) + 1; } else roots.push({ ...g, members: [...g.members] });
  }
  for (const g of roots) {
    const a = analyseBuilding(THREE, g.members, geoms, g.key);
    L.log.push({ key: g.key, box: [g.box.x0, g.box.x1, g.box.z0, g.box.z1].map(v => +v.toFixed(1)), n: g.members.length, merged: g.merged || 0, ok: !!a, why: a ? "" : analyseBuilding.why });
    if (!a) continue;
    a.key = g.key; a.members = g.members; a.id = buildings.length; buildings.push(a);
  }
  /* levels: whole meshes get one, those crossing a cut are cut */
  const lv = new Map(), pieces = [];
  for (const b of buildings) {
    for (const i of b.members) {
      const bb = i.bb, cross = b.planes.some(p => crosses(bb, p));
      /* our own detailed villa has had its roof rule since the first version (everything above 2.12 m except the sala): ceilings, fans and window heads go with the roof, as before */
      if (b.n === 1 && b.key === "villa") { lv.set(i.m, { b: b.id, l: bb.min.y > 2.12 && !/^Сала/.test(i.m.name) ? 1 : 0 }); continue; }
      if (b.n === 1) { lv.set(i.m, { b: b.id, l: isRoofMesh(bb, b.y0) ? 1 : 0 }); continue; }
      if (!cross) { lv.set(i.m, { b: b.id, l: levelOfMesh(bb, b.planes) }); continue; }
      const toRoot = new THREE.Matrix4().multiplyMatrices(inv, i.m.matrixWorld);
      const parts = sliceMesh(THREE, i.m, toRoot, b.planes).map(({ level, geometry }) => {
        const p = new THREE.Mesh(geometry, i.m.material); p.name = i.m.name; p.userData = Object.assign({}, i.m.userData); p.castShadow = i.m.castShadow; p.receiveShadow = i.m.receiveShadow; p.renderOrder = i.m.renderOrder;
        root.add(p); lv.set(p, { b: b.id, l: level }); return p;
      });
      pieces.push({ orig: i.m, parts });
    }
  }
  for (const p of pieces) { p.orig.visible = false; p.orig.userData.sliced = true; }
  /* the model of the whole thing */
  return { buildings: buildings.map(b => ({ id: b.id, key: b.key, box: b.box, y0: b.y0, floors: b.floors, planes: b.planes, n: b.n, top: b.top })), levels: lv, pieces };
};

/* is piece l of building b hidden in this view? view: all | roofs | f1 | f2. Pieces: see the top of the file (a one-floor building: 0 = everything, 1 = roof) */
L.hidden = (b, l, view) => {
  if (!b || view === "all") return false;
  if (b.n === 1) return l >= 1;
  if (view === "roofs") return l >= b.n + 1;
  if (view === "f1") return l >= 1;
  if (view === "f2") return l >= 2;
  return false;
};
/* the building and piece of a point (an item): inside a footprint and not below its floor; the storey whose floor it stands on, the roof above the wall top */
L.levelAt = (model, x, y, z) => {
  let best = null;
  for (const b of model.buildings) {
    if (x < b.box.x0 || x > b.box.x1 || z < b.box.z0 || z > b.box.z1 || y < b.y0 - 0.6) continue;
    if (!best || (b.box.x1 - b.box.x0) * (b.box.z1 - b.box.z0) < (best.box.x1 - best.box.x0) * (best.box.z1 - best.box.z0)) best = b;
  }
  if (!best) return null;
  if (best.n === 1) return { b: best, l: 0 };
  let l = 0; for (let k = 1; k < best.floors.length; k++) if (y >= best.floors[k] - 0.3) l = k;
  if (y >= best.top) l = best.n + 1;
  return { b: best, l };
};
window.Levels = L;
})();
