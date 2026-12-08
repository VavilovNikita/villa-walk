/* "Эта поверхность": one flat face of a mesh = the connected triangles that lie in one plane (a side of a fence, its top). Window.Faces.
   The pool is every mesh of one name and material (a mesh cut along the floor lines by levels.js is several meshes: the face goes on across the cut).
   A face is known by its content, not by triangle numbers, so it survives a reload, the cuts and a new export of an unchanged part:
   key = "face:<hash of material|mesh name>:<normal ×100>:<plane offset, cm>:<lowest corner, cm>" (world coordinates). */
(() => {
"use strict";
const hash = s => { let h = 5381; for (const c of s) h = ((h * 33) ^ c.codePointAt(0)) >>> 0; return h.toString(16); };
const nameHash = o => hash(o.userData.matName + "|" + o.name);
const SAME_NORMAL = 0.9998, SAME_PLANE = 0.002;   // about 1 degree, 2 mm

/* {faces: Map key -> [[mesh, [triangle numbers]]], of: Map mesh -> array triangle number -> key} */
function analyse(THREE, pool) {
  const tris = [], edges = new Map(), v = new THREE.Vector3(), ab = new THREE.Vector3(), ac = new THREE.Vector3();
  const pid = p => Math.round(p.x * 1000) + "," + Math.round(p.y * 1000) + "," + Math.round(p.z * 1000);
  for (const mesh of pool) {
    mesh.updateWorldMatrix(true, false);
    const g = mesh.geometry, pos = g.attributes.position, count = g.index ? g.index.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const p = [0, 1, 2].map(k => v.fromBufferAttribute(pos, g.index ? g.index.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld).clone());
      const n = new THREE.Vector3().crossVectors(ab.subVectors(p[1], p[0]), ac.subVectors(p[2], p[0])), area = n.length();
      const t = { mesh, i: i / 3, p, area, n: area > 1e-10 ? n.divideScalar(area) : null, ids: p.map(pid), face: null };
      tris.push(t);
      if (!t.n) continue;
      for (let k = 0; k < 3; k++) { const a = t.ids[k], b = t.ids[(k + 1) % 3], e = a < b ? a + "|" + b : b + "|" + a; (edges.get(e) || edges.set(e, []).get(e)).push(t); }
    }
  }
  const faces = new Map(), of = new Map(pool.map(m => [m, []]));
  for (const seed of tris) {
    if (seed.face || !seed.n) continue;
    const members = [seed], d = seed.n.dot(seed.p[0]); seed.face = members;
    for (let q = 0; q < members.length; q++) {
      const t = members[q];
      for (let k = 0; k < 3; k++) {
        const a = t.ids[k], b = t.ids[(k + 1) % 3];
        for (const o of edges.get(a < b ? a + "|" + b : b + "|" + a)) {
          if (o.face || o.n.dot(seed.n) < SAME_NORMAL || o.p.some(p => Math.abs(seed.n.dot(p) - d) > SAME_PLANE)) continue;
          o.face = members; members.push(o);
        }
      }
    }
    const big = members.reduce((a, t) => t.area > a.area ? t : a), min = new THREE.Vector3(Infinity, Infinity, Infinity);
    for (const t of members) for (const p of t.p) min.min(p);
    const r = x => Math.round(x) || 0;   // never "-0"
    const key = "face:" + nameHash(seed.mesh) + ":" + big.n.toArray().map(x => r(x * 100)).join(",") + ":" + r(big.n.dot(big.p[0]) * 100) + ":" + min.toArray().map(x => r(x * 100)).join(",");
    const byMesh = faces.get(key) || faces.set(key, []).get(key);
    for (const t of members) {
      let e = byMesh.find(x => x[0] === t.mesh); if (!e) byMesh.push(e = [t.mesh, []]);
      e[1].push(t.i); of.get(t.mesh)[t.i] = key;
    }
  }
  return { faces, of };
}

/* for one house on screen: faces are worked out per name on demand and kept */
function create(THREE, meshes) {
  let pools = null; const done = new Map();
  const get = h => {
    if (!pools) { pools = new Map(); for (const m of meshes) { const k = nameHash(m); (pools.get(k) || pools.set(k, []).get(k)).push(m); } }
    let a = done.get(h); if (!a) { const p = pools.get(h); if (!p) return null; done.set(h, a = analyse(THREE, p)); }
    return a;
  };
  return {
    keyAt: (mesh, tri) => (tri == null ? null : get(nameHash(mesh))?.of.get(mesh)?.[tri] || null),
    find: key => get(String(key).split(":")[1])?.faces.get(key) || null,
  };
}

/* the triangles of a face as a thin skin: a child of the mesh (moves and hides with it), never picked by a ray */
function skin(THREE, mesh, tris) {
  const src = mesh.geometry, geo = new THREE.BufferGeometry(), idx = [];
  for (const t of tris) for (let k = 0; k < 3; k++) idx.push(src.index ? src.index.getX(t * 3 + k) : t * 3 + k);
  for (const name of ["position", "normal", "uv", "uv2", "color"]) {
    const at = src.attributes[name]; if (!at) continue;
    const out = new Float32Array(idx.length * at.itemSize), get = ["getX", "getY", "getZ", "getW"];
    idx.forEach((v, i) => { for (let k = 0; k < at.itemSize; k++) out[i * at.itemSize + k] = at[get[k]](v); });
    geo.setAttribute(name, new THREE.BufferAttribute(out, at.itemSize));
  }
  const m = new THREE.Mesh(geo, mesh.material);
  m.raycast = () => {}; m.receiveShadow = mesh.receiveShadow; m.renderOrder = mesh.renderOrder;
  return m;
}
window.Faces = { create, skin };
})();
