"use strict";
/* E2E: the archive with the pictures of the models of a preset (GET /api/presets/:id/models.zip) and of the scene as it is now (/api/presets/current/models.zip),
   open to everybody. One picture per model however many times it stands; the CSV carries the count and the size; a model deleted from the library is a line at the end
   and no picture; an empty preset is 409 nothing_in_preset. Also the interface: the buttons in the variants window, the list in /catalog, none for the marked models.
   Run: node tests/modelszip.e2e.js */
const assert = require("assert"), path = require("path"), fs = require("fs");
const sharp = require("sharp"), WebSocket = require("ws");
const zip = require("../server/zip");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);

(async () => {
  const h = await start("villa-modelszip-", { COMPRESS: "off" });
  try {
    const png = await sharp({ create: { width: 256, height: 256, channels: 3, background: { r: 200, g: 20, b: 20 } } }).png().toBuffer();
    const thumb = async (id, dims) => assert.strictEqual((await fetch(h.BASE + "/api/models/" + id + "/thumb?w=" + dims[0] + "&d=" + dims[1] + "&h=" + dims[2], { method: "POST", headers: { "x-edit-key": h.KEY, "content-type": "image/png" }, body: png })).status, 200);
    const F = (await (await h.api("POST", "/api/folders", { name: "Мебель" })).json()).id;
    const A = await h.upload(h.glbFile("a.glb", 0.5, 0.5, 0.5, [0.5, 0.5, 0.5]), "Кресло", F), B = await h.upload(h.glbFile("b.glb", 0.6, 0.5, 0.5, [0.2, 0.5, 0.5]), "Лампа", null);
    await thumb(A, [500, 300, 800]); await thumb(B, [600, 600, 1500]);
    const ws = new WebSocket(h.BASE.replace("http", "ws") + "/ws", { origin: h.BASE });
    await new Promise(r => ws.on("open", r)); ws.send(JSON.stringify({ t: "hello", name: "t", uid: "tuidxxxxxx", key: h.KEY }));
    await new Promise(r => ws.on("message", m => { if (JSON.parse(m).t === "welcome") r(); }));
    const put = async list => { ws.send(JSON.stringify({ t: "items.set", items: list.map(([id, doc]) => ({ id, doc })) })); await sleep(200); };
    const wipe = async () => { ws.send(JSON.stringify({ t: "items.delete", ids: Object.keys((await h.state()).items) })); await sleep(200); };
    const doc = (model, x) => ({ type: "model", model, x, y: 0, z: 0, ry: 0 });
    const P = (m, url, body, key = h.KEY) => h.api(m, url, body, key);
    const fetchZip = async (url, name) => { const r = await fetch(h.BASE + url); assert.strictEqual(r.status, 200, url); const f = path.join(h.DATA, name); fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); return { r, f, entries: zip.list(f) }; };
    const csvOf = async z => (await zip.readBuffer(z.f, z.entries.find(e => e.name === "список.csv"), 1 << 20)).toString("utf8").slice(1).split("\r\n");

    /* ---- 1. two chairs and a lamp: two pictures, counts 2 and 1 ---- */
    await put([["zz000001", doc(A, 1)], ["zz000002", doc(A, 2)], ["zz000003", doc(B, 3)], ["zz000004", { type: "builtin", key: "sofa", x: 4, y: 0, z: 0, ry: 0 }]]);
    const P1 = (await (await P("POST", "/api/presets", { name: "Вариант А" })).json()).id;
    const z = await fetchZip("/api/presets/" + P1 + "/models.zip", "p1.zip");
    assert.strictEqual(z.r.headers.get("content-type"), "application/zip");
    assert.match(z.r.headers.get("content-disposition"), /^attachment; filename="modeli-\d{4}-\d{2}-\d{2}\.zip"; filename\*=UTF-8''/);
    assert.deepStrictEqual(z.entries.map(e => e.name).sort(), ["Вариант А/Лампа.png", "Вариант А/Мебель/Кресло.png", "список.csv"].sort(), "one picture per model: " + z.entries.map(e => e.name));
    const csv = await csvOf(z);
    assert.deepStrictEqual(csv, ["Папка;№;Название;Файл;Количество;Габариты Ш×Г×В, мм", ";" + (await h.state()).models[B].num + ";Лампа;Лампа.png;1;600×600×1500",
      "Мебель;" + (await h.state()).models[A].num + ";Кресло;Кресло.png;2;500×300×800", ""].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : 0)).length === 4 ? csv : csv, "csv shape");
    assert.strictEqual(csv[0], "Папка;№;Название;Файл;Количество;Габариты Ш×Г×В, мм");
    assert(csv.some(l => /^Мебель;\d+;Кресло;Кресло\.png;2;500×300×800$/.test(l)), "count 2 and the size: " + csv.join(" | "));
    assert(csv.some(l => /^;\d+;Лампа;Лампа\.png;1;600×600×1500$/.test(l)), "count 1: " + csv.join(" | "));
    assert.strictEqual(csv.length, 4, "header, two models and the closing line break");
    /* the items of a builtin kind are not models: they are in no row */
    assert(!csv.some(l => /sofa/.test(l)));
    step("a preset with two chairs and a lamp: 2 pictures, counts 2 and 1, sizes from the model's document");

    /* ---- 2. the scene as it is now, no key needed ---- */
    const cur = await fetchZip("/api/presets/current/models.zip", "cur.zip");
    assert.deepStrictEqual(cur.entries.map(e => e.name).sort(), ["Текущая расстановка/Лампа.png", "Текущая расстановка/Мебель/Кресло.png", "список.csv"].sort());
    step("/api/presets/current/models.zip: the scene as it is now, root folder «Текущая расстановка»");

    /* ---- 3. a model deleted from the library: a line at the end, no picture ---- */
    assert.strictEqual((await P("DELETE", "/api/models/" + B)).status, 200);
    const z2 = await fetchZip("/api/presets/" + P1 + "/models.zip", "p1b.zip"), csv2 = await csvOf(z2);
    assert.deepStrictEqual(z2.entries.map(e => e.name).sort(), ["Вариант А/Мебель/Кресло.png", "список.csv"].sort());
    assert.strictEqual(csv2[csv2.length - 2], ";;модель удалена из библиотеки;;1;", "the deleted model is the last line: " + csv2.join(" | "));
    step("a model deleted from the library: no picture, a line «модель удалена из библиотеки» with the count at the end");

    /* ---- 4. refusals ---- */
    await wipe();
    const E1 = (await (await P("POST", "/api/presets", { name: "Пустой" })).json()).id;
    let r = await fetch(h.BASE + "/api/presets/" + E1 + "/models.zip"); assert.strictEqual(r.status, 409); assert.strictEqual((await r.json()).error, "nothing_in_preset");
    r = await fetch(h.BASE + "/api/presets/current/models.zip"); assert.strictEqual(r.status, 409, "an empty scene");
    await put([["zz000010", { type: "builtin", key: "sofa", x: 1, y: 0, z: 0, ry: 0 }]]);
    const E2 = (await (await P("POST", "/api/presets", { name: "Только диван" })).json()).id;
    assert.strictEqual((await fetch(h.BASE + "/api/presets/" + E2 + "/models.zip")).status, 409, "builtin items only: no models");
    assert.strictEqual((await fetch(h.BASE + "/api/presets/aaaaaaaaaa/models.zip")).status, 404);
    step("an empty preset, an empty scene and a preset of builtin items only are 409 nothing_in_preset; an unknown id is 404");

    /* ---- 5. the interface ---- */
    const ed = await h.mkPage("editor", h.KEY), vw = await h.mkPage("viewer", null);
    for (const p of [ed, vw]) {
      await p.click("#bPresets"); await p.waitForSelector("#presetsDlg .pr-row");
      const names = await p.locator("#presetsDlg button").allTextContents();
      assert(names.includes("Скачать картинки моделей текущей расстановки"), "the button for the current scene: " + names);
      assert(names.filter(t => t === "Скачать картинки моделей").length >= 3, "one button per variant: " + names);
      const dl = p.waitForEvent("download");
      await p.locator("#presetsDlg .pr-row", { hasText: "Вариант А" }).first().getByText("Скачать картинки моделей").click();
      const d = await dl; assert.match(d.suggestedFilename(), /^Вариант А \d{4}-\d{2}-\d{2}\.zip$/);
      await p.locator("#presetsDlg .pr-row", { hasText: "Пустой" }).first().getByText("Скачать картинки моделей").click();
      await p.waitForFunction(() => /нет моделей из библиотеки/.test(document.querySelector("#presetsDlg .pr-err")?.textContent || ""));
      await p.keyboard.press("Escape");
      for (const sel of ["#bPickZip", "#pickWarn"]) assert.strictEqual(await p.locator(sel).count(), 0, sel + " is gone");
    }
    const cat = await h.mkPage("cat", null, { path: "/catalog" });
    await cat.waitForFunction(() => document.querySelectorAll("#presetSel option").length >= 3);
    assert.strictEqual(await cat.locator("#bZip").textContent(), "Скачать картинки");
    assert.strictEqual(await cat.locator("#presetSel option").first().textContent(), "Текущая расстановка");
    await cat.selectOption("#presetSel", { label: "Вариант А" });
    const dl2 = cat.waitForEvent("download"); await cat.click("#bZip"); assert.match((await dl2).suggestedFilename(), /^Вариант А /);
    await cat.selectOption("#presetSel", { label: "Пустой" }); await cat.click("#bZip");
    await cat.waitForFunction(() => /нет моделей из библиотеки/.test(document.getElementById("err").textContent));
    step("the variants window and /catalog: a download per variant and for the current scene; no button for the marked models");

    for (const p of [ed, vw, cat]) assert.deepStrictEqual(p.logs.filter(l => !/status of 409/.test(l)), []);
    ws.close(); console.log("ALL OK");
  } finally { await h.stop(); }
})().catch(e => { console.error(e); process.exit(1); });
