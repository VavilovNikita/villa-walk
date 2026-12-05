#!/usr/bin/env node
"use strict";
/* Builds ONE house model for the site from the hotel export and the detailed villa:   node scripts/build-hotel.js --hotel <hotel.glb> --villa <villa.glb> --out <hotel.glb>
   The whole README section "Модель отеля" explains why. In short: everything saved in the database (items, presets, routes, the start point) is in the villa's own
   coordinates, so the HOTEL is moved into them (one rigid transform, baked into its nodes) and the villa file is inserted as it is: same meshes, same names, same vertices.

     1. check (or, with --fit, find) the transform hotel -> villa on the hotel's own copy of the villa (nodes "<villaPrefix>*"): mean / max / floor error
     2. bake the transform into the hotel's top-level nodes
     3. cut: the hotel's copy of the villa (its whole subtree) and, from the big ground planes listed in hotel.json, the triangles inside the villa's plot
     4. rename the hotel's materials / meshes that share a name with the villa ("Отель — " in front): a repaint of the villa is keyed by those names
     5. merge the villa document in, untouched
     6. write it with the same compression as the "house" mode of the site (server/compress-core.js: meshopt, nothing renamed or merged, no quantization)
     7. read the result back and compare every vertex of the villa with the source file

   hotel.json (next to this script) keeps the transform, so a new export of the hotel does not need it computed again, only checked (step 1 fails above the tolerance). */
const fs = require("fs");
const os = require("os");
const path = require("path");

const CFG_PATH = path.join(__dirname, "hotel.json");
const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf("--" + n); return i < 0 ? null : args[i + 1]; };
const flag = n => args.includes("--" + n);
const HOTEL = opt("hotel"), VILLA = opt("villa"), OUT = opt("out");
if (!HOTEL || !VILLA || (!OUT && !flag("fit"))) { console.error("usage: node scripts/build-hotel.js --hotel hotel_site.glb --villa villa.glb --out hotel.glb [--fit] [--config hotel.json]"); process.exit(2); }
const cfgFile = opt("config") || CFG_PATH;
const cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));

/* ---- 4x4 column-major helpers ---- */
const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
const apply = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
/* three.js rotation about Y by theta, then the translation */
function transformMatrix(t) {
  const th = t.rotateYDeg * Math.PI / 180, c = Math.round(Math.cos(th) * 1e12) / 1e12, s = Math.round(Math.sin(th) * 1e12) / 1e12, k = t.scale || 1;
  return [c * k, 0, -s * k, 0, 0, k, 0, 0, s * k, 0, c * k, 0, t.translate[0], t.translate[1], t.translate[2], 1];
}

async function main() {
  const { NodeIO, Logger } = require("@gltf-transform/core");
  const { ALL_EXTENSIONS } = require("@gltf-transform/extensions");
  const { MeshoptDecoder, MeshoptEncoder } = await import("meshoptimizer");
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.WARN)).registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder, "meshopt.encoder": MeshoptEncoder });

  /* world-space vertices of every mesh node, by node name */
  function worldVerts(doc) {
    const map = new Map();
    for (const n of doc.getRoot().listNodes()) {
      const me = n.getMesh(); if (!me) continue;
      const W = n.getWorldMatrix(), out = [];
      for (const p of me.listPrimitives()) { const pos = p.getAttribute("POSITION"), v = [0, 0, 0]; for (let i = 0; i < pos.getCount(); i++) { pos.getElement(i, v); out.push(apply(W, v)); } }
      map.set(n.getName(), out);
    }
    return map;
  }
  const triCount = me => me.listPrimitives().reduce((s, p) => s + ((p.getIndices() || p.getAttribute("POSITION")).getCount() / 3), 0);

  console.log("reading", HOTEL, "and", VILLA);
  const hotel = await io.read(HOTEL), villa = await io.read(VILLA);
  const villaV = worldVerts(villa), hotelV = worldVerts(hotel);

  /* ---- 1. the transform ---- */
  const wallRe = /стен|Пол|пол|Перегородка|Полустенка|Фасад/i, skipRe = /Море|Газон/;
  const refPairs = () => [...villaV].filter(([name]) => wallRe.test(name) && !skipRe.test(name) && hotelV.has(cfg.villaPrefix + name)).map(([name, vs]) => ({ name, vs, hs: hotelV.get(cfg.villaPrefix + name) }));
  function measure(M, pairs) {
    const d = [], dyFloor = [];
    for (const { name, vs, hs } of pairs) for (const p of vs) {
      const q = apply(M, p); /* villa -> hotel space is M^-1; we compare in hotel space: so M here is villa->hotel */
      let best = 1e18, bh = null; for (const r of hs) { const e = (r[0] - q[0]) ** 2 + (r[1] - q[1]) ** 2 + (r[2] - q[2]) ** 2; if (e < best) { best = e; bh = r; } }
      d.push(Math.sqrt(best)); if (/пол|Пол/.test(name)) dyFloor.push(Math.abs(bh[1] - q[1]));
    }
    const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
    return { meshes: pairs.length, vertices: d.length, mean: mean(d), max: Math.max(0, ...d), floorMean: mean(dyFloor), floorMax: Math.max(0, ...dyFloor) };
  }
  /* villa -> hotel from the baked hotel -> villa matrix (rigid, uniform scale): the hotel's own copy of the villa is compared through it */
  function invMat(m) { const k2 = m[0] * m[0] + m[2] * m[2]; const o = I4(); o[0] = m[0] / k2; o[2] = m[8] / k2; o[8] = m[2] / k2; o[10] = m[10] / k2; o[5] = 1 / m[5]; o[1] = o[3] = o[4] = o[6] = o[7] = o[9] = o[11] = 0;
    o[12] = -(o[0] * m[12] + o[4] * m[13] + o[8] * m[14]); o[13] = -(o[1] * m[12] + o[5] * m[13] + o[9] * m[14]); o[14] = -(o[2] * m[12] + o[6] * m[13] + o[10] * m[14]); return o; }

  const pairs = refPairs();
  if (flag("fit")) {
    if (!pairs.length) throw new Error("no nodes named " + cfg.villaPrefix + "* in the hotel to fit against");
    /* coarse: the four rotations about the vertical, translation from the median of the box centres; fine: translation + angle by least squares on the nearest vertices */
    const box = vs => { const mn = [1e18, 1e18, 1e18], mx = [-1e18, -1e18, -1e18]; for (const v of vs) for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], v[i]); mx[i] = Math.max(mx[i], v[i]); } return [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2]; };
    let best = null;
    for (const deg of [0, 90, 180, 270]) {
      const R = transformMatrix({ rotateYDeg: deg, translate: [0, 0, 0] }), d = pairs.map(p => { const a = apply(R, box(p.vs)), b = box(p.hs); return [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; });
      const med = i => d.map(x => x[i]).sort((a, b) => a - b)[d.length >> 1], t = [med(0), med(1), med(2)];
      const err = d.map(x => Math.hypot(x[0] - t[0], x[1] - t[1], x[2] - t[2])).sort((a, b) => a - b)[d.length >> 1];
      if (!best || err < best.err) best = { deg, t, err };
    }
    let deg = best.deg, th = deg * Math.PI / 180, t = best.t.slice();
    for (let it = 0; it < 6; it++) {
      const M = transformMatrix({ rotateYDeg: (th * 180) / Math.PI, translate: t }); let dx = 0, dy = 0, dz = 0, n = 0; const rows = [];
      for (const { vs, hs } of pairs) for (const p of vs) { const q = apply(M, p); let b = 1e18, bh = null; for (const r of hs) { const e = (r[0] - q[0]) ** 2 + (r[1] - q[1]) ** 2 + (r[2] - q[2]) ** 2; if (e < b) { b = e; bh = r; } } rows.push([q, bh]); dx += bh[0] - q[0]; dy += bh[1] - q[1]; dz += bh[2] - q[2]; n++; }
      dx /= n; dy /= n; dz /= n; let num = 0, den = 0;
      for (const [q, r] of rows) { const ux = q[0] - t[0], uz = q[2] - t[2], ex = r[0] - q[0] - dx, ez = r[2] - q[2] - dz; num += uz * ex - ux * ez; den += ux * ux + uz * uz; }
      t = [t[0] + dx, t[1] + dy, t[2] + dz]; th += num / den;
    }
    const r5 = x => Math.round(x * 1e5) / 1e5;
    /* cfg.transform is hotel -> villa: the inverse of the fitted villa -> hotel (rotation about Y is exact in 90-degree steps) */
    const fitted = transformMatrix({ rotateYDeg: (th * 180) / Math.PI, translate: t }), back = invMat(fitted);
    const ang = Math.atan2(-back[2], back[0]) * 180 / Math.PI;
    cfg.transform = { rotateYDeg: r5(ang), translate: [r5(back[12]), r5(back[13]), r5(back[14])], scale: 1 };
    cfg.fit = { ...Object.fromEntries(Object.entries(measure(fitted, pairs)).map(([k, v]) => [k, typeof v === "number" ? +v.toPrecision(4) : v])), measuredOn: path.basename(HOTEL) };
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + "\n");
    console.log("fitted transform (hotel -> villa):", JSON.stringify(cfg.transform), "\nerror:", JSON.stringify(cfg.fit));
    if (!OUT) return;
  }

  const Mhv = transformMatrix(cfg.transform);   // hotel -> villa
  if (pairs.length) {
    const e = measure(invMat(Mhv), pairs);
    console.log(`transform check on the hotel's own copy of the villa (${cfg.villaPrefix}*): ${e.meshes} wall/floor meshes, ${e.vertices} vertices` +
      `\n  walls: mean ${(e.mean * 1000).toFixed(3)} mm, max ${(e.max * 1000).toFixed(3)} mm;  floor height: mean ${(e.floorMean * 1000).toFixed(3)} mm, max ${(e.floorMax * 1000).toFixed(3)} mm`);
    if (e.mean > cfg.tolerance.meanM || e.max > cfg.tolerance.maxM) throw new Error("the villa in this export no longer lines up with hotel.json (" + (e.max * 100).toFixed(1) + " cm): run with --fit and look at what changed");
  } else if (!flag("trust")) throw new Error("no nodes named " + cfg.villaPrefix + "* in this export, so the transform cannot be checked (--trust to build with hotel.json as it is)");
  const sc = Math.abs(Math.hypot(Mhv[0], Mhv[2]) - 1); if (sc > 0.005) throw new Error("scale is not 1:1");
  console.log("transform hotel -> villa: rotate", cfg.transform.rotateYDeg, "deg about the vertical, then move", cfg.transform.translate.join(", "), "m, scale", cfg.transform.scale || 1);

  /* ---- 2. bake it into the hotel's top-level nodes ---- */
  const hScene = hotel.getRoot().listScenes()[0];
  for (const n of hScene.listChildren()) n.setMatrix(mul(Mhv, n.getMatrix()));

  /* ---- 3. cut ---- */
  const report = { cut: [], clipped: [], renamed: { materials: [], nodes: [] } };
  const allNodes = n => [n, ...n.listChildren().flatMap(allNodes)];
  const doomed = new Set();
  for (const n of hotel.getRoot().listNodes()) if (n.getName().startsWith(cfg.villaPrefix)) for (const d of allNodes(n)) doomed.add(d);
  let cutTris = 0;
  for (const n of doomed) { if (n.getMesh()) { cutTris += triCount(n.getMesh()); report.cut.push(n.getName()); } }
  for (const n of doomed) n.dispose();
  console.log(`cut: ${report.cut.length} meshes (${cutTris} triangles) of the hotel's copy of the villa: ${cfg.villaPrefix}*`);

  const [x0, x1] = cfg.plot.x, [z0, z1] = cfg.plot.z, EPS = 1e-9;
  const clipHalf = (poly, f) => { /* keep f(v) >= 0 */
    const out = []; for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b);
      if (fa >= 0) out.push(a);
      if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push(a.map((x, k) => x + (b[k] - x) * t)); } }
    return out; };
  const planes = [v => x0 - v[0], v => v[0] - x1, v => z0 - v[2], v => v[2] - z1];   // each: >= 0 on the OUTSIDE of one side of the plot
  const subtractPlot = tri => { const pieces = []; let rest = tri; for (const f of planes) { const outside = clipHalf(rest, f); if (outside.length >= 3) pieces.push(outside); rest = clipHalf(rest, v => -f(v)); if (rest.length < 3) break; } return pieces; };
  const polyArea = p => { let a = 0; for (let i = 1; i < p.length - 1; i++) { const u = [p[i][0] - p[0][0], p[i][1] - p[0][1], p[i][2] - p[0][2]], w = [p[i + 1][0] - p[0][0], p[i + 1][1] - p[0][1], p[i + 1][2] - p[0][2]]; a += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2; } return a; };
  const buffer = hotel.getRoot().listBuffers()[0];
  for (const n of hotel.getRoot().listNodes()) {
    if (!cfg.groundCut.includes(n.getName()) || !n.getMesh()) continue;
    const W = n.getWorldMatrix(); let before = 0, after = 0;
    for (const prim of n.getMesh().listPrimitives()) {
      const names = prim.listSemantics(), idx = prim.getIndices(), cnt = (idx || prim.getAttribute("POSITION")).getCount();
      const attrs = names.map(s => prim.getAttribute(s)), sizes = attrs.map(a => a.getElementSize());
      const vert = i => { const out = []; attrs.forEach((a, k) => { const e = Array(sizes[k]).fill(0); a.getElement(i, e); if (names[k] === "POSITION") out.push(...apply(W, e)); else if (names[k] === "NORMAL") { const r = [W[0] * e[0] + W[4] * e[1] + W[8] * e[2], W[1] * e[0] + W[5] * e[1] + W[9] * e[2], W[2] * e[0] + W[6] * e[1] + W[10] * e[2]], l = Math.hypot(...r) || 1; out.push(r[0] / l, r[1] / l, r[2] / l); } else out.push(...e); }); return out; };
      const outV = []; before += cnt / 3;
      for (let t = 0; t < cnt; t += 3) {
        const tri = [0, 1, 2].map(k => vert(idx ? idx.getScalar(t + k) : t + k));
        for (const poly of subtractPlot(tri)) { if (polyArea(poly) < EPS) continue; for (let k = 1; k < poly.length - 1; k++) { outV.push(poly[0], poly[k], poly[k + 1]); after++; } }
      }
      /* the vertices are in world (= villa) space now: the node goes back to the identity */
      let off = 0;
      names.forEach((s, k) => { const old = attrs[k], arr = new Float32Array(outV.length * sizes[k]); outV.forEach((v, i) => { for (let c = 0; c < sizes[k]; c++) arr[i * sizes[k] + c] = v[off + c]; });
        prim.setAttribute(s, hotel.createAccessor().setType(old.getType()).setArray(arr).setBuffer(buffer)); off += sizes[k]; });
      prim.setIndices(null);
    }
    n.setMatrix(I4());
    report.clipped.push({ name: n.getName(), before, after });
    console.log(`ground cut: "${n.getName()}" ${before} -> ${after} triangles (the villa's plot x ${x0}..${x1}, z ${z0}..${z1} left empty)`);
  }
  /* what else of the hotel stands inside the plot: reported, never removed */
  const stray = [];
  for (const n of hotel.getRoot().listNodes()) { if (!n.getMesh() || cfg.groundCut.includes(n.getName())) continue;
    const W = n.getWorldMatrix(); let mn = [1e18, 1e18], mx = [-1e18, -1e18];
    for (const p of n.getMesh().listPrimitives()) { const pos = p.getAttribute("POSITION"), v = [0, 0, 0]; for (let i = 0; i < pos.getCount(); i++) { pos.getElement(i, v); const q = apply(W, v); mn = [Math.min(mn[0], q[0]), Math.min(mn[1], q[2])]; mx = [Math.max(mx[0], q[0]), Math.max(mx[1], q[2])]; } }
    if (mx[0] > x0 + 0.01 && mn[0] < x1 - 0.01 && mx[1] > z0 + 0.01 && mn[1] < z1 - 0.01) stray.push(n.getName()); }
  console.log("hotel meshes still overlapping the villa's plot (left as they are):", stray.length ? stray.join(", ") : "none");

  /* ---- 4. rename what shares a name with the villa ---- */
  const P = cfg.renamePrefix;
  const villaMats = new Set(villa.getRoot().listMaterials().map(m => m.getName()));
  const groupOf = s => s.replace(/_\d+$/, "") || s;
  const villaPieces = new Set(), villaGroups = new Set();
  for (const n of villa.getRoot().listNodes()) { if (!n.getMesh()) continue; villaPieces.add(n.getName()); villaGroups.add(groupOf(n.getName())); if (n.getMesh().getName()) villaPieces.add(n.getMesh().getName()); }
  for (const m of hotel.getRoot().listMaterials()) if (villaMats.has(m.getName())) { report.renamed.materials.push(m.getName()); m.setName(P + m.getName()); }
  /* the name the viewer sees (GLTFLoader): a node with one primitive is the mesh, named after the NODE; with several, a group of meshes named after the mesh DATA */
  for (const n of hotel.getRoot().listNodes()) {
    const me = n.getMesh(); if (!me) continue;
    const seen = me.listPrimitives().length > 1 ? [me.getName(), n.getName()] : [n.getName()];
    if (!seen.some(s => s && (villaPieces.has(s) || villaGroups.has(groupOf(s)) || villaPieces.has(groupOf(s))))) continue;
    report.renamed.nodes.push(n.getName());
    me.setName(P + (me.getName() || n.getName())); n.setName(P + n.getName());
  }
  console.log(`renamed with "${P}": ${report.renamed.materials.length} materials, ${report.renamed.nodes.length} meshes`);
  console.log("  materials that had the villa's names:", report.renamed.materials.join(" | "));
  console.log("  meshes that had the villa's names:", report.renamed.nodes.join(" | ") || "none");

  /* optional (--merge-hotel): the hotel's own meshes joined by material - about 100 draw calls instead of 1900, for phones. Not the default: names of hotel parts are lost
     (the hotel could then only be repainted by material). The villa is merged in AFTER this and is never touched by it. */
  if (flag("merge-hotel")) {
    const { flatten, join } = require("@gltf-transform/functions"), before = hotel.getRoot().listNodes().filter(n => n.getMesh()).length;
    await hotel.transform(flatten(), join({ keepNamed: false }));
    console.log("--merge-hotel: the hotel's meshes", before, "->", hotel.getRoot().listNodes().filter(n => n.getMesh()).length);
  }

  /* ---- 5. the villa goes in as it is ---- */
  const { mergeDocuments } = require("@gltf-transform/functions");
  const villaScene = villa.getRoot().listScenes()[0], map = mergeDocuments(hotel, villa), vScene = map.get(villaScene);
  const villaTop = vScene.listChildren(); for (const c of villaTop) hScene.addChild(c);
  vScene.dispose();
  /* the villa's own buffers/accessors came along with merge; the hotel's cut meshes leave unused ones behind: pruned by the compressor below */
  const dup = new Map(); for (const n of hotel.getRoot().listNodes()) dup.set(n.getName(), (dup.get(n.getName()) || 0) + 1);
  const dups = [...dup].filter(([k, v]) => k && v > 1); if (dups.length) console.log("names used by more than one node (hotel's own, as exported):", dups.length, "e.g.", dups.slice(0, 5).map(d => d[0] + "×" + d[1]).join(", "));
  console.log(`scene: ${hScene.listChildren().length} top-level nodes (${villaTop.length} of them the villa)`);

  /* ---- 6. write: plain, then the site's own "house" compression ---- */
  const tmp = path.join(os.tmpdir(), "hotel-build-" + process.pid + ".glb");
  const { compress } = require("../server/compress-core.js");
  const plain = new NodeIO().setLogger(new Logger(Logger.Verbosity.WARN)).registerExtensions(ALL_EXTENSIONS);
  await hotel.transform(require("@gltf-transform/functions").unpartition());   // one buffer, as the viewer's loader and the plain GLB writer want
  fs.writeFileSync(tmp, await plain.writeBinary(hotel));
  const stat = await compress(tmp, OUT, "house"); fs.unlinkSync(tmp);
  console.log(`written ${OUT}: ${(fs.statSync(OUT).size / 1048576).toFixed(2)} MB, ${stat.trisLite} triangles`);

  /* ---- 7. the villa in the file must be the villa ---- */
  const outV = worldVerts(await io.read(OUT));
  let worst = 0, n = 0, missing = [];
  for (const [name, vs] of villaV) { const o = outV.get(name); if (!o || o.length !== vs.length) { missing.push(name); continue; }
    /* the encoder may reorder vertices: compare as sets, by nearest vertex */
    for (const p of vs) { let b = 1e18; for (const q of o) { const e = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2; if (e < b) b = e; if (b === 0) break; } worst = Math.max(worst, Math.sqrt(b)); n++; } }
  console.log(`villa vertices compared with the source file: ${n}, largest shift ${(worst * 1000).toFixed(4)} mm, meshes missing or changed in size: ${missing.length}`);
  if (missing.length || worst > 0.001) throw new Error("the villa in the output differs from the source (" + (worst * 1000).toFixed(3) + " mm, " + missing.length + " missing)");
  fs.writeFileSync(OUT.replace(/\.glb$/i, "") + ".build.json", JSON.stringify({ transform: cfg.transform, fit: cfg.fit, cut: { meshes: report.cut.length, triangles: cutTris }, clipped: report.clipped, renamed: report.renamed, villaMaxShiftMm: worst * 1000 }, null, 1));
}
main().catch(e => { console.error("FAILED:", e.message); process.exit(1); });
