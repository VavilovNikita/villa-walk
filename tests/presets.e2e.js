"use strict";
/* E2E: furniture variants (presets). Save the scene under a name -> change it -> apply: the items are the preset's, in a second open tab too (no reload),
   an automatic copy of what was there appears (the last 5 are kept); a model that left the library is skipped and counted; a viewer cannot write (403)
   but sees the list; two applies at once never leave a mixed scene; names are unique ignoring case, 50 at most; Ctrl+Z is emptied by an apply;
   the window (confirm, badge, viewer without buttons, full screen on a phone).
   Run: node tests/presets.e2e.js */
const assert = require("assert");
const WebSocket = require("ws");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);

(async () => {
  const h = await start("villa-presets-", { COMPRESS: "off" });
  try {
    const A = await h.upload(h.glbFile("a.glb", 0.5, 0.5, 0.5, [0.5, 0.5, 0.5]), "Модель А", null);
    const B = await h.upload(h.glbFile("b.glb", 0.6, 0.5, 0.5, [0.2, 0.5, 0.5]), "Модель Б", null);
    const items = async () => (await h.state()).items;
    const idsNow = async () => Object.keys(await items()).sort();
    const doc = (model, x, z) => ({ type: "model", model, x, y: 0, z, ry: 0 });
    /* a raw editor connection: the scene is written the way the client does it */
    const ws = new WebSocket(h.BASE.replace("http", "ws") + "/ws", { origin: h.BASE });
    await new Promise(r => ws.on("open", r)); ws.send(JSON.stringify({ t: "hello", name: "t", uid: "tuidxxxxxx", key: h.KEY }));
    await new Promise(r => ws.on("message", m => { if (JSON.parse(m).t === "welcome") r(); }));
    const send = m => ws.send(JSON.stringify(m));
    const put = async (entries) => { for (let i = 0; i < entries.length; i += 40) send({ t: "items.set", items: entries.slice(i, i + 40).map(([id, d]) => ({ id, doc: d })) }); await sleep(150); };
    const del = async ids => { send({ t: "items.delete", ids }); await sleep(150); };
    const P = (m, id, body, key = h.KEY) => h.api(m, "/api/presets" + (id ? "/" + id : ""), body, key);

    await put([["aaaaaa01", doc(A, 1, 1)], ["aaaaaa02", doc(A, 2, 2)], ["aaaaaa03", { type: "builtin", key: "sofa", x: 3, y: 0, z: 3, ry: 0 }]]);
    assert.deepStrictEqual(await idsNow(), ["aaaaaa01", "aaaaaa02", "aaaaaa03"]);

    /* ---- 1. rights: the list is open, everything else is the editor's ---- */
    assert.strictEqual((await P("POST", null, { name: "x" }, null)).status, 403, "save without the key");
    const saved = await (await P("POST", null, { name: "Вариант А" })).json(); const IDA = saved.id;
    assert.strictEqual(saved.preset.count, 3);
    assert.strictEqual((await P("PATCH", IDA, { name: "y" }, null)).status, 403);
    assert.strictEqual((await P("PATCH", IDA, { overwrite: true }, null)).status, 403);
    assert.strictEqual((await P("DELETE", IDA, undefined, null)).status, 403);
    assert.strictEqual((await P("POST", IDA + "/apply", {}, null)).status, 403);
    const list = await (await P("GET", null, undefined, null)).json();
    assert.strictEqual(list.presets.length, 1); assert.strictEqual(list.presets[0].name, "Вариант А"); assert.strictEqual(list.current, null);
    assert(!("items" in list.presets[0]), "the list carries no items");
    step("the list is open; save / rename / overwrite / delete / apply without the key are 403");

    /* ---- 2. apply: items as in the preset in both tabs, the auto copy, no reload ---- */
    const ed = await h.mkPage("editor", h.KEY), vw = await h.mkPage("viewer", null);
    for (const p of [ed, vw]) { await p.evaluate(() => { window.__mark = 1; }); await p.waitForFunction(() => window.__villaItem("aaaaaa01")); }
    send({ t: "item.set", id: "aaaaaa01", doc: doc(A, 9, 9) }); await del(["aaaaaa02"]); await put([["aaaaaa04", doc(B, 4, 4)]]);
    for (const p of [ed, vw]) await p.waitForFunction(() => window.__villaItem("aaaaaa04") && !window.__villaItem("aaaaaa02"));
    const before = await items();
    const ap = await (await P("POST", IDA + "/apply", {})).json();
    assert.deepStrictEqual([ap.ok, ap.applied, ap.skipped], [true, 3, 0]);
    assert.deepStrictEqual(await idsNow(), ["aaaaaa01", "aaaaaa02", "aaaaaa03"], "the scene is the preset's");
    assert.strictEqual((await items()).aaaaaa01.x, 1, "a moved item is back");
    for (const p of [ed, vw]) {
      await p.waitForFunction(() => window.__villaItem("aaaaaa02") && !window.__villaItem("aaaaaa04") && window.__villaItem("aaaaaa01").p[0] === 1);
      assert.strictEqual(await p.evaluate(() => window.__mark), 1, "the page was not reloaded");
    }
    const after = await (await P("GET", null, undefined, null)).json();
    const autos = after.presets.filter(p => p.auto);
    assert.strictEqual(autos.length, 1); assert.match(autos[0].name, /^Перед применением «Вариант А» · \d{1,2} \S+ \d{2}:\d{2}$/); assert.strictEqual(autos[0].count, 3);
    assert.strictEqual(after.current.id, IDA); assert.strictEqual(after.current.modified, false);
    assert.strictEqual(after.presets.filter(p => !p.auto).length, 1);
    /* the auto copy holds what was there (aaaaaa01 at 9,9 and the item of model B): applying it brings that back */
    assert.strictEqual((await (await P("POST", autos[0].id + "/apply", {})).json()).applied, 3);
    assert.strictEqual((await items()).aaaaaa01.x, 9); assert(before.aaaaaa04 && (await items()).aaaaaa04, "the item that was added is back from the auto copy");
    step("apply: the scene is the preset's, in the second tab too without a reload; an automatic copy of the previous scene is saved and can be applied back");

    /* ---- 3. the window: a viewer sees the list, the editor works through confirmations ---- */
    await P("POST", IDA + "/apply", {});   // back to the preset
    await vw.click("#bPresets"); await vw.waitForSelector("#presetsDlg .pr-row");
    const vbtns = await vw.locator("#presetsDlg button").allTextContents();
    for (const t of ["Применить", "Перезаписать", "Переименовать", "Удалить", "Сохранить", "Видео"]) assert(!vbtns.some(x => x.includes(t)), "a viewer has no «" + t + "» button: " + vbtns);
    assert(vbtns.includes("Скачать картинки моделей"), "a viewer can download the model pictures: " + vbtns);
    assert.strictEqual(await vw.locator("#presetsDlg .pr-save input").count(), 0, "no save form for a viewer");
    assert.match(await vw.locator("#presetsDlg .pr-row.cur .pr-badge").textContent(), /^применён$/);
    await vw.keyboard.press("Escape"); await vw.waitForSelector("#presetsDlg", { state: "detached" });
    step("a viewer sees the list and the «applied» mark, no buttons");

    /* the editor: applying through the window needs a confirmation naming the preset; errors stay beside the button */
    await put([["aaaaaa09", doc(B, 7, 7)]]);   // the scene differs from the preset now
    await ed.click("#bPresets"); await ed.waitForSelector("#presetsDlg .pr-row");
    await ed.waitForFunction(() => /изменено после применения/.test(document.querySelector("#presetsDlg .pr-row.cur .pr-badge")?.textContent || ""));
    await ed.locator("#presetsDlg .pr-row", { hasText: "Вариант А" }).first().getByText("Применить").click();
    await ed.waitForSelector("#sandboxDlg");
    const txt = await ed.locator("#sandboxDlg").textContent();
    assert(/«Вариант А»/.test(txt) && /Автосохранения/.test(txt) && /Ctrl\+Z/.test(txt), "the confirmation names the preset, the auto copy and Ctrl+Z: " + txt);
    await ed.locator("#sandboxDlg button.ghost").click(); await ed.waitForSelector("#sandboxDlg", { state: "detached" });
    assert((await idsNow()).includes("aaaaaa09"), "cancel in the confirmation applies nothing");
    await ed.locator("#presetsDlg .pr-row", { hasText: "Вариант А" }).first().getByText("Применить").click();
    await ed.waitForSelector("#sandboxDlg"); await ed.locator("#sandboxDlg button:not(.ghost)").click();
    await ed.waitForFunction(() => /Применён «Вариант А»: 3 предмета/.test(document.getElementById("toast").textContent));
    assert(!(await idsNow()).includes("aaaaaa09"));
    /* a duplicate name: the error is next to the button, the window stays */
    await ed.getByText("Сохранить текущую как…").click(); await ed.fill("#presetsDlg .pr-save input", "вариант   а"); await ed.locator("#presetsDlg .pr-save").getByText("Сохранить", { exact: true }).click();
    await ed.waitForSelector("#presetsDlg .pr-err"); assert.match(await ed.locator("#presetsDlg .pr-err").textContent(), /уже есть/);
    assert.strictEqual(await ed.locator("#presetsDlg").count(), 1);
    await ed.fill("#presetsDlg .pr-save input", "Без шкафа в спальне"); await ed.keyboard.press("Enter");
    await ed.waitForFunction(() => [...document.querySelectorAll("#presetsDlg .pr-name")].some(e => e.textContent === "Без шкафа в спальне"));
    await ed.keyboard.press("Escape"); await ed.waitForSelector("#presetsDlg", { state: "detached" });
    step("the editor's window: confirm with the name and a note about the auto copy, a duplicate name is an error beside the button, saving by Enter");

    /* ---- 4. Ctrl+Z does not reach across an apply ---- */
    await ed.evaluate(() => window.__villaSelectItems(["aaaaaa03"])); await ed.keyboard.press("Delete");
    await ed.waitForFunction(() => !window.__villaItem("aaaaaa03"));
    await P("POST", IDA + "/apply", {});   // the sofa is back by the apply
    await ed.waitForFunction(() => window.__villaItem("aaaaaa03"));
    await ed.evaluate(() => { document.getElementById("toast").hidden = true; });
    await ed.keyboard.press("Control+KeyZ"); await sleep(200);
    assert.match(await ed.locator("#toast").textContent(), /Нечего отменять/, "the undo queue was emptied by the apply");
    assert.strictEqual((await idsNow()).length, 3);
    step("an apply empties the undo queue: Ctrl+Z has nothing to undo");

    /* ---- 5. a model gone from the library: the item is skipped and counted ---- */
    await put([["aaaaaa06", doc(B, 6, 6)]]);
    const IDB = (await (await P("POST", null, { name: "С моделью Б" })).json()).id;
    assert.strictEqual((await h.api("DELETE", "/api/models/" + B)).status, 200);   // removes its items from the scene, the preset keeps its row
    const sk = await (await P("POST", IDB + "/apply", {})).json();
    assert.deepStrictEqual([sk.applied, sk.skipped], [3, 1], "one item belongs to a deleted model: " + JSON.stringify(sk));
    assert(!(await idsNow()).includes("aaaaaa06"));
    const cur = (await (await P("GET", null, undefined, null)).json()).current; assert.strictEqual(cur.modified, false, "the skipped item is not a difference");
    step("an item of a deleted model is skipped: {applied: 3, skipped: 1}");

    /* ---- 6. two applies at once: one preset's scene, never a mixture ---- */
    await del(await idsNow());
    await put(Array.from({ length: 60 }, (_, i) => ["bbbb" + String(i).padStart(4, "0"), doc(A, i, 0)]));
    const P1 = (await (await P("POST", null, { name: "Шестьдесят" })).json()).id;
    await del(await idsNow());
    await put(Array.from({ length: 55 }, (_, i) => ["cccc" + String(i).padStart(4, "0"), doc(A, 0, i)]));
    const P2 = (await (await P("POST", null, { name: "Пятьдесят пять" })).json()).id;
    for (let round = 0; round < 12; round++) {
      const rs = await Promise.all([P("POST", P1 + "/apply", {}), P("POST", P2 + "/apply", {}), P("POST", (round % 2 ? P1 : P2) + "/apply", {})]);
      assert(rs.every(r => r.status === 200));
      const ids = await idsNow(), p1 = ids.every(i => i.startsWith("bbbb")) && ids.length === 60, p2 = ids.every(i => i.startsWith("cccc")) && ids.length === 55;
      assert(p1 || p2, "round " + round + ": a mixed scene: " + ids.length + " items, " + ids.filter(i => i.startsWith("bbbb")).length + " of the first");
    }
    for (const p of [ed, vw]) await p.waitForFunction(() => window.__villaItem("cccc0000") ? !window.__villaItem("bbbb0000") : !!window.__villaItem("bbbb0000"));
    const last = await idsNow(), onPage = await ed.evaluate(ids => ids.filter(i => window.__villaItem(i)).length, last);
    assert.strictEqual(onPage, last.length, "the open tab holds exactly the scene the server holds");
    step("twelve rounds of three simultaneous applies: always exactly one preset's scene, on the server and in the open tab");

    /* ---- 7. auto copies: the last 5 only, outside the limit of 50; names unique ignoring case; 60 characters; 50 presets ---- */
    for (let i = 0; i < 8; i++) { await P("POST", P1 + "/apply", {}); await P("POST", P2 + "/apply", {}); }
    const L = (await (await P("GET", null, undefined, null)).json()).presets;
    assert.strictEqual(L.filter(p => p.auto).length, 5, "five automatic copies are kept");
    assert.strictEqual((await P("POST", null, { name: "  ШЕСТЬДЕСЯТ " })).status, 409);
    assert.strictEqual((await P("POST", null, { name: "" })).status, 400);
    assert.strictEqual((await P("POST", null, { name: "x".repeat(61) })).status, 400);
    assert.strictEqual((await P("POST", null, { name: "x".repeat(60) })).status, 200);
    assert.strictEqual((await P("PATCH", P2, { name: "шестьдесят" })).status, 409, "rename onto an existing name");
    assert.strictEqual((await P("PATCH", L.find(p => p.auto).id, { name: "q" })).status, 409, "an automatic copy is not renamed");
    const n0 = (await (await P("GET", null, undefined, null)).json()).presets.filter(p => !p.auto).length;
    for (let i = n0; i < 50; i++) assert.strictEqual((await P("POST", null, { name: "п" + i })).status, 200);
    assert.strictEqual((await P("POST", null, { name: "лишний" })).status, 409);
    assert.strictEqual((await (await P("GET", null, undefined, null)).json()).presets.filter(p => p.auto).length, 5, "the automatic ones are outside the 50");
    /* overwrite takes the server's current scene */
    const ow = await (await P("PATCH", P1, { overwrite: true })).json(); assert.strictEqual(ow.preset.count, 55);
    assert.strictEqual((await P("DELETE", P1)).status, 200); assert.strictEqual((await P("DELETE", P1)).status, 404);
    step("5 automatic copies kept (outside the 50); unique names ignoring case; 1–60 characters; 50 presets; overwrite takes the current scene; delete");

    /* ---- 8. a phone: the window fills the screen ---- */
    const ph = await h.mkPage("phone", h.KEY, { viewport: { width: 390, height: 780 }, touch: true });
    await ph.tap("#bPresets"); await ph.waitForSelector("#presetsDlg .presets-dlg");
    const box = await ph.locator("#presetsDlg .presets-dlg").boundingBox();
    assert(box.width >= 389 && box.height >= 779, "full screen on a phone: " + JSON.stringify(box));
    step("on a phone the window is full screen");

    /* the 409 of the duplicate-name check is the browser logging an expected refusal, not a page error */
    for (const p of [ed, vw, ph]) assert.deepStrictEqual(p.logs.filter(l => !/status of 409/.test(l)), [], "no console errors");
    ws.close();
    console.log("OK");
  } finally { await h.stop(); }
})().catch(e => { console.error(e); process.exit(1); });
