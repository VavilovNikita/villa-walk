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
  { name: "Сосед_этаж1_стена", mat: "Фасад — стены", t: [83, 1.7, -42], s: [6, 3.4, 0.2] },
  { name: "Сосед_этаж2_стена", mat: "Фасад — стены", t: [83, 5.1, -42], s: [6, 3.3, 0.2] },
  { name: "Сосед_крыша", mat: "Крыша — черепица", t: [83, 7.4, -42], s: [7, 0.6, 3] },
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

    /* roof button: walk mode shows the roof, the button hides the villa's */
    await page.click("#mWalk"); await sleep(300);
    const vis = async () => Object.fromEntries((await page.evaluate(() => window.__villaMeshes())).map(m => [m.name, m.visible]));
    let v = await vis(); assert(v["Крыша_нижний_скат"] && v["Сосед_этаж2_стена"] && v["Сосед_крыша"], "roofs shown in walk mode");
    await page.click("#bRoof"); await sleep(300); v = await vis();
    assert.strictEqual(v["Крыша_нижний_скат"], false, "the villa's roof is hidden");
    assert.strictEqual(v["Сосед_этаж2_стена"], true, "the neighbour's second floor stays");
    assert.strictEqual(v["Сосед_крыша"], true, "the neighbour's roof stays");
    assert.strictEqual(v["Задняя_стена_гостиная_0"], true, "the villa's wall stays");
    const casters = Object.fromEntries((await page.evaluate(() => window.__villaMeshes())).map(m => [m.name, m.cast]));
    assert(casters["Крыша_нижний_скат"] && !casters["Сосед_крыша"], "only the villa casts shadows");
    step("the roof button hides the villa's roof and nothing of the neighbour; only the villa casts shadows");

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
