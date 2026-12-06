"use strict";
/* E2E: the hotel model (scripts/build-hotel.js, README "Модель отеля") on a small stand-in: a "villa" (floor, wall, roof) and a "hotel" that holds a copy of it
   (Вилла_09_*, moved and turned) plus a neighbouring building with a second floor and a roof, wearing the SAME material names as the villa.
   - the build puts the villa in as it is and renames the neighbour's materials ("Отель — "), and cuts the ground under the villa
   - a repaint of the villa's material changes the villa only
   - the roof button hides the villa's roof, not the neighbour's second floor or roof
   - a preset applied on the hotel model puts the items where the single-villa model put them, and the floor under the walker is the same
   Run: node tests/hotel.e2e.js */
const assert = require("assert"), fs = require("fs"), path = require("path");
const { spawnSync } = require("child_process");
const WebSocket = require("ws");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);

/* ---- tiny glTF documents: boxes with a translation and a scale, like the real villa file ---- */
async function makeDoc(parts, outPath) {
  const { Document, NodeIO } = require("@gltf-transform/core");
  const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene("s"), mats = new Map();
  const P = [], N = [], I = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
  for (const [n, u, v] of faces) { const b = P.length / 3; for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { P.push((n[0] + u[0] * a + v[0] * c) / 2, (n[1] + u[1] * a + v[1] * c) / 2, (n[2] + u[2] * a + v[2] * c) / 2); N.push(...n); } I.push(b, b + 1, b + 2, b, b + 2, b + 3); }
  const pos = doc.createAccessor().setType("VEC3").setArray(new Float32Array(P)).setBuffer(buf), nor = doc.createAccessor().setType("VEC3").setArray(new Float32Array(N)).setBuffer(buf), idx = doc.createAccessor().setType("SCALAR").setArray(new Uint16Array(I)).setBuffer(buf);
  const parents = new Map();
  for (const p of parts) {
    if (p.root) { const r = doc.createNode(p.name); scene.addChild(r); parents.set(p.name, r); continue; }
    if (!mats.has(p.mat)) mats.set(p.mat, doc.createMaterial(p.mat).setBaseColorFactor([0.5, 0.5, 0.5, 1]));
    const prim = doc.createPrimitive().setAttribute("POSITION", pos).setAttribute("NORMAL", nor).setIndices(idx).setMaterial(mats.get(p.mat));
    const node = doc.createNode(p.name).setMesh(doc.createMesh(p.name).addPrimitive(prim)).setTranslation(p.t).setScale(p.s);
    (p.parent ? parents.get(p.parent) : scene).addChild(node);
  }
  await new NodeIO().write(outPath, doc);
}
/* villa coordinates: floor, back wall, roof (min y > 2.12 -> a roof part), lawn-like ground under it */
const VILLA = [
  { name: "Пол_гостиная", mat: "Гостиная — пол", t: [4.65, -0.05, -3], s: [9.3, 0.1, 6] },
  { name: "Задняя_стена_гостиная_0", mat: "Фасад — стены", t: [4.65, 1.1, -6.7], s: [9.3, 2.2, 0.1] },
  { name: "Крыша_нижний_скат", mat: "Крыша — черепица", t: [4.65, 3.0, -3], s: [10, 0.5, 8] },
];
/* villa -> hotel: rotate +90 degrees about the vertical, then move by (87.8, 0, -19.7): X = zv + 87.8, Z = -xv - 19.7 (hotel.json holds the inverse) */
const toHotel = p => ({ ...p, t: [p.t[2] + 87.8, p.t[1], -p.t[0] - 19.7], s: [p.s[2], p.s[1], p.s[0]] });
const HOTEL = [
  { name: "Вилла_09_корень", root: true },
  ...VILLA.map(p => ({ ...toHotel(p), name: "Вилла_09_" + p.name, parent: "Вилла_09_корень" })),
  /* a two-storey neighbour: floors (tops of the slabs) at 0 and 3.4, walls 0..3.4 and 3.4..6.7, a roof at 7.1..7.7 */
  { name: "Сосед_пол1", mat: "Гостиная — пол", t: [83, -0.05, -42], s: [6, 0.1, 3] },
  { name: "Сосед_пол2", mat: "Гостиная — пол", t: [83, 3.25, -42], s: [6, 0.3, 3] },   // the slab between the storeys: 0.3 m thick, its top is the second floor
  { name: "Сосед_этаж1_стена", mat: "Фасад — стены", t: [83, 1.7, -43.5], s: [6, 3.4, 0.2] },
  { name: "Сосед_этаж2_стена", mat: "Фасад — стены", t: [83, 5.05, -43.5], s: [6, 3.3, 0.2] },
  { name: "Сосед_крыша", mat: "Крыша — черепица", t: [83, 7.4, -42], s: [7, 0.6, 4] },
  { name: "Участок_газон", mat: "Газон", t: [88, -0.005, -24], s: [40, 0.01, 40] },
];

(async () => {
  const h = await start("villa-hotel-", { COMPRESS: "off" });
  try {
    const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "hotel-fix-"));
    const vf = path.join(dir, "villa.glb"), hf = path.join(dir, "hotel_site.glb"), out = path.join(dir, "hotel.glb"), cfg = path.join(dir, "hotel.json");
    await makeDoc(VILLA, vf); await makeDoc(HOTEL, hf);
    const real = JSON.parse(fs.readFileSync(path.join(h.ROOT, "scripts", "hotel.json"), "utf8")); delete real.fit;
    fs.writeFileSync(cfg, JSON.stringify(real));
    const r = spawnSync("node", ["scripts/build-hotel.js", "--hotel", hf, "--villa", vf, "--out", out, "--config", cfg], { cwd: h.ROOT, encoding: "utf8" });
    assert.strictEqual(r.status, 0, "build: " + r.stdout + r.stderr);
    assert(/largest shift 0\.0000 mm/.test(r.stdout), "the villa's vertices are exactly where they were\n" + r.stdout);
    assert(/ground cut: "Участок_газон"/.test(r.stdout), "the ground under the villa is cut");
    step("build: the villa lines up (0 error), ground cut, villa vertices unchanged");

    const upload = async f => { const fd = new FormData(); fd.append("file", new Blob([fs.readFileSync(f)]), "villa.glb"); const x = await fetch(h.BASE + "/api/house", { method: "POST", body: fd, headers: { "x-edit-key": h.KEY } }); assert.strictEqual(x.status, 200); };
    const ws = new WebSocket(h.BASE.replace("http", "ws") + "/ws", { origin: h.BASE });
    await new Promise(x => ws.on("open", x)); ws.send(JSON.stringify({ t: "hello", name: "t", uid: "tuidxxxxxx", key: h.KEY }));
    await new Promise(x => ws.on("message", m => { if (JSON.parse(m).t === "welcome") x(); }));
    const send = m => ws.send(JSON.stringify(m));

    /* ---- the single villa: items, a preset, where things stand ---- */
    await upload(vf);
    const M = await h.upload(h.glbFile("m.glb", 0.5, 0.5, 0.5, [0.5, 0.5, 0.5]), "Модель", null);
    const spots = { aaaaaa01: [2, 0, -3], aaaaaa02: [7, 0, -4.5], aaaaaa03: [5, 0.4, -1] };
    send({ t: "items.set", items: Object.entries(spots).map(([id, p]) => ({ id, doc: { type: "model", model: M, x: p[0], y: p[1], z: p[2], ry: 0.3 } })) }); await sleep(300);
    const saved = await (await h.api("POST", "/api/presets", { name: "Расстановка" })).json();
    const itemsBefore = JSON.stringify((await h.state()).items);
    const look = async page => page.evaluate(ids => ids.map(id => window.__villaItem(id).p.map(v => +v.toFixed(4))), Object.keys(spots));
    const floorY = async page => { await page.click("#mWalk"); await page.evaluate(() => window.__villaWalkAim(3.5, -3, 0, 0)); await sleep(1500); return page.evaluate(() => +window.__villa().walkY.toFixed(3)); };
    let page = await h.mkPage("single");
    await page.waitForFunction(n => window.__villa().items === n, Object.keys(spots).length); await sleep(500);
    const posSingle = await look(page), floorSingle = await floorY(page);
    assert.strictEqual(page.logs.filter(l => /PAGEERROR/.test(l)).length, 0);
    await page.close();
    step("single villa: items " + JSON.stringify(posSingle[0]) + "…, walker height " + floorSingle);

    /* ---- the hotel model ---- */
    await upload(out);
    page = await h.mkPage("hotel");
    await page.waitForFunction(() => window.__villa().colors && "Отель — Фасад — стены" in window.__villa().colors, null, { timeout: 30000 });
    const colors0 = await page.evaluate(() => window.__villa().colors);
    assert("Фасад — стены" in colors0 && "Отель — Фасад — стены" in colors0 && "Отель — Крыша — черепица" in colors0, "the neighbour's materials are renamed: " + Object.keys(colors0));
    const names = await page.evaluate(() => window.__villaMeshes().map(m => m.name));
    for (const n of ["Пол_гостиная", "Задняя_стена_гостиная_0", "Крыша_нижний_скат", "Сосед_этаж2_стена"]) assert(names.includes(n), "mesh " + n + " present");
    assert(!names.some(n => /^Вилла_09_/.test(n)), "the hotel's copy of the villa is gone");
    step("the villa keeps its names; the neighbour's same-named materials carry the prefix; the hotel's copy of the villa is cut");

    /* repaint: the villa's wall material, "all like this" */
    const hash = s => { let x = 5381; for (const c of s) x = ((x * 33) ^ c.codePointAt(0)) >>> 0; return x.toString(16); };
    send({ t: "paint.set", id: "m" + hash("Фасад — стены"), doc: { name: "Фасад — стены", color: "#ff0000", finish: null } }); await sleep(600);
    const colors1 = await page.evaluate(() => window.__villa().colors);
    const rgb = c => [1, 3, 5].map(i => parseInt(c.substr(i, 2), 16)); const [rr, gg, bb] = rgb(colors1["Фасад — стены"]);
    assert(rr >= 253 && gg <= 3 && bb <= 3, "the villa's wall is red: " + colors1["Фасад — стены"]);
    assert.strictEqual(colors1["Отель — Фасад — стены"], colors0["Отель — Фасад — стены"], "the neighbour's wall is not repainted");
    step("a repaint of «Фасад — стены» changes the villa only");

    /* the top-view switch: roofs of every building, then a floor at a time, per building */
    const vis = async () => { const o = {}; for (const m of await page.evaluate(() => window.__villaMeshes())) o[m.name] = o[m.name] || m.visible; return o; };   // a cut mesh is several pieces: shown if any piece is
    const view = async w => { await page.evaluate(x => { const el = document.getElementById("selView"); el.value = x; el.dispatchEvent(new Event("change")); }, w); await sleep(300); };
    const itemVis = async id => (await page.evaluate(i => window.__villaItem(i), id)).visible;
    const FURN = { f1: "bbbbbb01", f2: "bbbbbb02" };
    send({ t: "items.set", items: [{ id: FURN.f1, doc: { type: "model", model: M, x: 22.3, y: 0, z: -4.8, ry: 0 } }, { id: FURN.f2, doc: { type: "model", model: M, x: 22.3, y: 3.4, z: -4.8, ry: 0 } }] }); await sleep(500);
    await page.evaluate(() => window.__villaView([22.3, 30, -4.2], [22.3, 0, -4.8])); await sleep(300);
    const lev = await page.evaluate(() => window.__villaLevels());
    const nb = lev.buildings.find(b => b.n === 2);
    assert(nb, "the neighbour is found as a two-floor building: " + JSON.stringify(lev.buildings.map(b => [b.key, b.n])));
    assert(lev.buildings.some(b => b.n === 1), "the villa is a one-floor building next to it (levels are per building)");
    await view("all"); let v = await vis();
    assert(v["Крыша_нижний_скат"] && v["Сосед_этаж2_стена"] && v["Сосед_крыша"], "«Всё видно» shows everything");
    await view("roofs"); v = await vis();
    assert.strictEqual(v["Крыша_нижний_скат"], false, "the villa's roof is hidden");
    assert.strictEqual(v["Сосед_крыша"], false, "the neighbour's roof is hidden");
    assert(v["Сосед_этаж2_стена"] && v["Сосед_пол2"] && v["Задняя_стена_гостиная_0"], "walls and floors stay");
    assert(await itemVis(FURN.f2) && await itemVis(FURN.f1), "furniture stays");
    step("«Крыши» hides the roofs of both buildings");
    /* what is visible and where: the opaque things of the neighbour above the cut (floor + 1.3 m) of the shown storey must be gone */
    const above = async limit => (await page.evaluate(() => { const t = window.__villaTex().meshes, m = window.__villaMeshes(); return t.map((x, i) => ({ n: x.name, lo: x.box[0][1], hi: x.box[1][1], vis: m[i].visible, x0: x.box[0][0], x1: x.box[1][0] })); }))
      .filter(x => x.vis && /^Сосед/.test(x.n) && x.hi > limit + 0.01 && x.lo >= limit - 0.01).map(x => x.n);
    const top = async x => page.evaluate(([x, y]) => window.__villaPick(x, y), await page.evaluate(([a, b, c]) => window.__villaScreen(a, b, c), x));
    await view("f1"); v = await vis();
    assert.deepStrictEqual(await above(1.3), [], "nothing of the neighbour stands over the cut of the first storey");
    for (const z of [-6, -5.4, -3.8]) { const h = await top([23, 0, z]); assert(h && h.name === "Сосед_пол1", "a ray from above lands on the first-floor floor (z " + z + "): " + JSON.stringify(h)); }
    assert.strictEqual(v["Сосед_этаж2_стена"], false, "second floor walls hidden");
    assert.strictEqual(v["Сосед_пол2"], false, "second floor slab hidden");
    assert(v["Сосед_этаж1_стена"] && v["Сосед_пол1"], "first floor stays");
    assert(v["Задняя_стена_гостиная_0"] && v["Пол_гостиная"] && !v["Крыша_нижний_скат"], "the one-floor villa keeps its walls and loses its roof");
    assert.strictEqual(await itemVis(FURN.f2), false, "furniture on the second floor is hidden");
    assert.strictEqual(await itemVis(FURN.f1), true, "furniture on the first floor stays");
    step("«1 этаж»: the second floor and what stands on it are hidden, per building");
    /* a click goes through what is hidden to the first-floor floor */
    const [sx, sy] = await page.evaluate(() => window.__villaScreen(22.3, 0, -4.2));
    const hit = await page.evaluate(([x, y]) => window.__villaPick(x, y), [sx, sy]);
    assert(hit && hit.name === "Сосед_пол1", "the click lands on the first-floor floor: " + JSON.stringify(hit));
    step("a click through the hidden floors hits the first-floor floor");
    await view("f2"); v = await vis();
    assert.deepStrictEqual(await above(3.4 + 1.3), [], "nothing of the neighbour stands over the cut of the second storey");
    for (const z of [-6, -5.4, -3.8]) { const h = await top([23, 3.4, z]); assert(h && h.name === "Сосед_пол2", "a ray from above lands on the second-floor floor (z " + z + "): " + JSON.stringify(h)); }
    assert(Object.entries(v).some(([k, on]) => on && /Сосед_этаж2_стена/.test(k)), "the walls of the second storey stand to the cut");
    assert(v["Сосед_этаж2_стена"] && v["Сосед_пол2"] && v["Сосед_этаж1_стена"], "both floors shown");
    assert.strictEqual(v["Сосед_крыша"], false, "only the roof is hidden");
    assert(await itemVis(FURN.f2), "second-floor furniture shown");
    const hit2 = await page.evaluate(([x, y]) => window.__villaPick(x, y), await page.evaluate(() => window.__villaScreen(22.3, 3.4, -4.2)));
    assert(hit2 && hit2.name === "Сосед_пол2", "the click lands on the second floor: " + JSON.stringify(hit2));
    step("«2 этаж» hides only the roof");
    /* the orbit camera comes close: from the top view to under a metre of the first-floor floor (the old limit left it tens of metres away) */
    await view("f1"); await page.evaluate(() => document.getElementById("bTop").click()); await sleep(300);
    await page.evaluate(() => window.__villaView([22.3, 30, -4.2], [22.3, 0, -4.8])); await page.mouse.move(640, 400);
    for (let i = 0; i < 45; i++) { await page.mouse.wheel(0, -250); await sleep(40); }
    const near = await page.evaluate(() => window.__villaOrbit());
    assert(near.dist < 1, "the camera is within a metre of its centre: " + near.dist.toFixed(2));
    assert(near.pos[1] - await page.evaluate(([x, z]) => window.__villaGround(x, z), [near.pos[0], near.pos[2]]) < 1, "…and within a metre of the floor");
    step("the orbit camera comes closer than 1 m to the floor");
    await view("f2");
    await page.click("#mWalk"); await sleep(300); v = await vis();
    assert(v["Крыша_нижний_скат"] && v["Сосед_этаж2_стена"] && v["Сосед_крыша"] && await itemVis(FURN.f2), "walk mode shows everything");
    const casters = Object.fromEntries((await page.evaluate(() => window.__villaMeshes())).map(m => [m.name, m.cast]));
    assert(casters["Крыша_нижний_скат"] && !casters["Сосед_крыша"], "only the villa casts shadows");
    step("walk mode shows everything; only the villa casts shadows");
    await page.click("#mOrbit").catch(() => page.evaluate(() => document.getElementById("mOrbit").click())); await sleep(300); v = await vis();
    assert.strictEqual(v["Сосед_крыша"], false, "leaving walk returns to the chosen view");
    assert.strictEqual(await page.evaluate(() => document.getElementById("selView").value), "f2", "…and the switch shows it");
    step("leaving walk returns to the chosen view");

    /* preset: apply -> the same items in the same places, the same floor */
    const ap = await h.api("POST", "/api/presets/" + saved.id + "/apply", {}); assert.strictEqual(ap.status, 200);
    await sleep(800);
    assert.strictEqual(JSON.stringify((await h.state()).items).replace(/"at":\d+/g, ""), itemsBefore.replace(/"at":\d+/g, ""), "stored items identical after the apply");
    const posHotel = await look(page);
    assert.deepStrictEqual(posHotel, posSingle, "items stand where they stood");
    const floorHotel = await floorY(page);
    assert.strictEqual(floorHotel, floorSingle, "the floor under the walker is the same");
    assert.strictEqual(page.logs.filter(l => /PAGEERROR/.test(l)).length, 0, page.logs.join("\n"));
    step("preset applied on the hotel model: same items, same places, same floor (" + floorHotel + ")");
    console.log("hotel.e2e OK");
  } finally { await h.stop(); }
})().catch(e => { console.error(e); process.exit(1); });
