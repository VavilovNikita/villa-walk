"use strict";
/* E2E: the "Выбрано" mark - set by the editor, seen live by everybody, one message for a bulk change, the filter, and the archive with the pictures
   of the marked models. Starts the main server and a training one (/train) on temp data dirs with a random key (never printed).
   Run: node tests/pick.e2e.js   (needs playwright-core + a chromium) */
const path = require("path"), fs = require("fs"), os = require("os"), crypto = require("crypto"), assert = require("assert"), zlib = require("zlib");
const { spawn } = require("child_process");
const { chromium } = require("playwright-core");
const sharp = require("sharp");
const zip = require("../server/zip");
const { zipStored } = require("../server/zipwrite");
const { safeName } = require("../server/picked");
const { buildGlb } = require("./helpers/bigglb");

const ROOT = path.join(__dirname, "..");
const PORT = 4000 + Math.floor(Math.random() * 40) * 2, BASE = "http://127.0.0.1:" + PORT, TRAIN = "http://127.0.0.1:" + (PORT + 1) + "/train";
const KEY = crypto.randomBytes(24).toString("hex");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "villa-pick-"));
const DATA = path.join(TMP, "main");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const step = m => console.log("• " + m);
async function until(fn, what, ms = 30000) { const t0 = Date.now(); for (;;) { const r = await fn(); if (r) return r; if (Date.now() - t0 > ms) throw new Error("timeout: " + what); await sleep(100); } }
const state = async () => (await fetch(BASE + "/api/state")).json();
const api = async (method, p, body, key = KEY) => {
  const r = await fetch(BASE + p, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(key ? { "x-edit-key": key } : {}) } });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const bangkok = t => new Date(t + 7 * 3600 * 1000);
const two = n => String(n).padStart(2, "0");
const ruTime = t => { const d = bangkok(t); return `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`; };

(async () => {
  const start = (port, data, extra) => spawn("node", ["server/index.js"], { cwd: ROOT, env: { ...process.env, PORT: String(port), DATA_DIR: data, EDIT_KEY: KEY, HOST: "127.0.0.1", COMPRESS: "off", BASE_PATH: "", SANDBOX: "", ...extra }, stdio: "ignore" });
  const servers = [start(PORT, DATA), start(PORT + 1, path.join(TMP, "train"), { BASE_PATH: "/train", SANDBOX: "1" })];
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const pages = [];
  try {
    for (const u of [BASE, TRAIN]) await until(async () => { try { return (await fetch(u + "/api/health")).ok; } catch { return false; } }, "server " + u);

    /* ---- the writer's limits and the names ---- */
    assert.throws(() => zipStored(Array.from({ length: 65535 }, (_, i) => ({ name: "f" + i, data: Buffer.alloc(0) }))), e => e.code === "too_large");
    assert(zipStored(Array.from({ length: 65534 }, (_, i) => ({ name: "f" + i, data: Buffer.alloc(0) }))).length > 0);
    assert.throws(() => zipStored([{ name: "huge", data: { length: 0xffffffff } }]), e => e.code === "too_large");
    assert.strictEqual(safeName('a\\b/c:d*e?f"g<h>i|j\u0001k'), "a_b_c_d_e_f_g_h_i_j_k");
    assert.deepStrictEqual(["Стол. ", "..", "CON", "com1.старый", "Консоль"].map(n => safeName(n)), ["Стол__", "__", "_CON", "_com1.старый", "Консоль"]);
    assert.strictEqual(safeName("я".repeat(200), 96).length, 96);
    step("zip writer refuses what would need zip64; names are made safe for Windows");

    /* ---- the library ---- */
    const ensure = async p => (await api("POST", "/api/folders/ensure", { parent: null, path: p })).json.id;
    const sinks = await ensure(["Санузел", "Раковины"]), decor = await ensure(["Декор"]), kitchen = await ensure(["Кухня: остров."]);
    const glb = path.join(TMP, "m.glb"); await buildGlb(glb, { tris: 200, tex: 32, name: "m" });
    /* a header that passes the server, a body no browser can read: this one never gets a preview */
    const broken = Buffer.alloc(64, 0x7b); broken.write("glTF"); broken.writeUInt32LE(2, 4); broken.writeUInt32LE(64, 8);
    const preview = await sharp({ create: { width: 256, height: 256, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 100, height: 100, channels: 4, background: { r: 200, g: 40, b: 40, alpha: 1 } } }, left: 78, top: 78 }]).png().toBuffer();
    const upload = async (name, folder, body, replace) => {
      const fd = new FormData(); fd.append("name", name); if (folder) fd.append("folder", folder); fd.append("file", new Blob([body || fs.readFileSync(glb)]), "m.glb");
      const r = await fetch(BASE + "/api/models" + (replace ? "?replace=" + replace : ""), { method: "POST", body: fd, headers: { "x-edit-key": KEY } });
      assert.strictEqual(r.status, 200, name); return (await r.json()).id;
    };
    const mk = async (name, folder, body) => {
      const id = await upload(name, folder, body);
      if (!body) assert.strictEqual((await fetch(`${BASE}/api/models/${id}/thumb`, { method: "POST", body: preview, headers: { "x-edit-key": KEY, "content-type": "image/png" } })).status, 200);
      return id;
    };
    const A = await mk("Раковина", sinks), B = await mk("Раковина", sinks), C = await mk("раковина", sinks), D = await mk("Стол: белый?", null),
      E = await mk("Без превью", decor, broken), F = await mk("Не выбрана", null), G = await mk("NUL", kitchen), H = await mk("=1+1; пример", null);

    /* ---- nothing marked ---- */
    for (const u of [BASE, TRAIN]) {
      const r = await fetch(u + "/api/models/picked.zip");
      assert.strictEqual(r.status, 409, u); assert.deepStrictEqual(await r.json(), { error: "nothing_picked" }); assert.strictEqual(r.headers.get("cache-control"), "no-store");
    }
    step("nothing marked: 409 nothing_picked, in the main environment and under /train");

    const open = async (name, key, ctxOpts) => {
      const ctx = await browser.newContext(ctxOpts || { viewport: { width: 1280, height: 800 } }); const page = await ctx.newPage(); pages.push(page);
      page.logs = []; page.frames_ = [];
      page.on("console", m => page.logs.push(m.text())); page.on("pageerror", e => page.logs.push("PAGEERROR " + e.message));
      page.on("dialog", d => { page.logs.push("PAGEERROR native dialog: " + d.message()); d.dismiss(); });
      page.on("websocket", ws => ws.on("framereceived", f => { try { page.frames_.push(JSON.parse(f.payload)); } catch {} }));
      await page.addInitScript(p => localStorage.setItem("villa.profile", p), JSON.stringify({ uid: name + "uidxxxxxx", name, color: "#2f6f62" }));
      await page.goto(BASE + "/" + (key ? "?k=" + key : ""));
      await ready(page);
      return page;
    };
    const ready = page => page.waitForFunction(() => window.__villa && window.__villa().shownV && !document.getElementById("loading") && document.querySelector("#libList .card"), null, { timeout: 60000 });
    const card = (page, name) => page.locator("#libList .card:not(.fcard)").filter({ has: page.locator(".cn", { hasText: new RegExp("^" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$") }) });
    const text = (page, sel) => page.locator(sel).textContent();
    const countIs = (page, n) => page.waitForFunction(n => document.getElementById("pickCount").textContent === "Выбрано: " + n, n);
    const pickedNow = async () => Object.entries((await state()).models).filter(([, m]) => m.picked).map(([id]) => id).sort();

    const editor = await open("editor", KEY), second = await open("second", KEY), viewer = await open("viewer", null);
    for (const p of [second, viewer]) await p.evaluate(() => { window.__noReload = 1; });
    await countIs(viewer, 0);
    assert(await viewer.locator("#bPickZip").isDisabled() && await editor.locator("#bPickZip").isDisabled(), "nothing to download");
    assert.strictEqual(await text(viewer, "#bPickZip"), "Скачать изображения (0)");
    assert(!(await viewer.locator("#bPickClear").isVisible()) && await editor.locator("#bPickClear").isVisible() && await editor.locator("#bPickClear").isDisabled());

    /* ---- 1. the editor marks one model ---- */
    const dBox = card(editor, "Стол: белый?").locator(".card-pick");
    assert.strictEqual(await dBox.getAttribute("aria-checked"), "false");
    await dBox.click();
    await card(second, "Стол: белый?").locator('.card-pick[aria-checked="true"]').waitFor();
    await countIs(second, 1); await countIs(viewer, 1);
    assert(await card(viewer, "Стол: белый?").locator(".card-ok").isVisible() && !(await card(viewer, "Не выбрана").locator(".card-ok").isVisible()), "the viewer sees the badge only on the marked one");
    assert.match(await card(viewer, "Стол: белый?").getAttribute("class"), /picked/);
    assert.strictEqual(await viewer.locator(".card-pick").count(), 0, "no checkbox for a viewer");
    for (const p of [second, viewer]) assert.strictEqual(await p.evaluate(() => window.__noReload), 1, "not reloaded");
    let m = (await state()).models[D]; assert(m.picked === true && m.pickedAt > 0, JSON.stringify(m));
    /* the click neither opened nor started placing the model: a click on the scene drops nothing */
    assert.strictEqual(await editor.locator("#pv").count(), 0);
    await editor.mouse.click(760, 420); await sleep(400);
    assert.strictEqual(Object.keys((await state()).items || {}).length, 0, "nothing was being placed");
    /* a drag that starts on the checkbox moves nothing into a folder */
    const from = await dBox.boundingBox(), to = await editor.locator(`.fcard[data-folder="${decor}"]`).boundingBox();
    await editor.mouse.move(from.x + from.width / 2, from.y + from.height / 2); await editor.mouse.down();
    await editor.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    assert.strictEqual(await editor.locator(".drag-ghost").count(), 0, "no drag from the checkbox");
    await editor.mouse.up(); await sleep(300);
    assert.strictEqual((await state()).models[D].folder, null);
    await editor.reload(); await ready(editor);
    await card(editor, "Стол: белый?").locator('.card-pick[aria-checked="true"]').waitFor(); await countIs(editor, 1);
    step("marked by a checkbox: no placing, no drag; the second tab and the viewer saw it live; it survives a reload");

    /* ---- 2. rights and validation ---- */
    assert.strictEqual((await api("PATCH", "/api/models/" + F, { picked: true }, null)).status, 403);
    assert.strictEqual((await api("PATCH", "/api/models/" + F, { picked: true }, "wrong-key-wrong-key")).status, 403);
    assert.strictEqual((await api("POST", "/api/models/pick", { ids: [F], picked: true }, null)).status, 403);
    assert.strictEqual(await viewer.evaluate(async id => { try { await Sync.pickModels([id], true); return "accepted"; } catch (e) { return e.code; } }, F), "forbidden");
    for (const v of ["true", 1, null]) assert.strictEqual((await api("PATCH", "/api/models/" + F, { picked: v })).status, 400, "PATCH " + v);
    assert.strictEqual((await api("PATCH", "/api/models/" + F, { picked: "yes", name: "другое имя" })).status, 400);
    for (const b of [{ ids: [F] }, { ids: [F], picked: "true" }, { ids: [], picked: true }, { ids: F, picked: true }, { ids: [1], picked: true }, { ids: Array(2001).fill("ffffffffffffffff"), picked: true }])
      assert.strictEqual((await api("POST", "/api/models/pick", b)).status, 400, JSON.stringify(b).slice(0, 80));
    let r = await api("POST", "/api/models/pick", { ids: Array(2000).fill("ffffffffffffffff"), picked: true });
    assert(r.status === 200 && r.json.changed === 0, "2000 unknown ids are skipped: " + JSON.stringify(r.json));
    assert.deepStrictEqual(await pickedNow(), [D]); assert.strictEqual((await state()).models[F].name, "Не выбрана");
    /* the same value again: nothing written, nothing announced */
    await sleep(300); const seen = viewer.frames_.length, at = (await state()).models[D].pickedAt;
    assert.strictEqual((await api("PATCH", "/api/models/" + D, { picked: true })).status, 200);
    assert.strictEqual((await api("POST", "/api/models/pick", { ids: [D], picked: true })).json.changed, 0);
    assert.strictEqual((await api("PATCH", "/api/models/" + F, { picked: false })).status, 200);
    await sleep(500);
    assert.strictEqual(viewer.frames_.slice(seen).filter(f => /^models?\.updated$/.test(f.t)).length, 0, "no message for no change");
    assert.strictEqual((await state()).models[D].pickedAt, at);
    step("without the key 403; wrong types 400; unknown ids skipped; an unchanged value writes and sends nothing");

    /* ---- 3. several models at once: one message ---- */
    await editor.fill("#libSearch", "раковина");
    for (const i of [0, 1]) await editor.locator("#libList .card:not(.fcard) .card-main").nth(i).click({ modifiers: ["Shift"] });
    assert.match(await text(editor, ".selbar"), /Выделено: 2 модели/);
    let mark = viewer.frames_.length;
    await editor.click('.selbar button:has-text("Отметить выбранными")');
    await countIs(viewer, 3);
    await sleep(400);
    let got = viewer.frames_.slice(mark).filter(f => /^models?\.updated$/.test(f.t));
    assert(got.length === 1 && got[0].t === "models.updated" && got[0].docs.length === 2 && got[0].docs.every(d => d.id && d.doc.picked), JSON.stringify(got).slice(0, 300));
    assert.strictEqual(await editor.locator(".selbar").count(), 0, "the selection is cleared");
    for (const i of [0, 1]) await editor.locator("#libList .card:not(.fcard) .card-main").nth(i).click({ modifiers: ["Shift"] });
    await editor.click('.selbar button:has-text("Снять отметку")'); await countIs(viewer, 1);
    await editor.fill("#libSearch", "");
    mark = viewer.frames_.length;
    r = await api("POST", "/api/models/pick", { ids: [A, B, C, D, E, G, H, "ffffffffffffffff"], picked: true });
    assert(r.status === 200 && r.json.changed === 6, JSON.stringify(r.json).slice(0, 200));
    await countIs(viewer, 7); await countIs(editor, 7);
    step("«Отметить выбранными» / «Снять отметку»: one models.updated for the whole batch");

    /* ---- 4. the filter ---- */
    const cpText = t => t.replace(/^№\d+ · /, "");   // the path line starts with the model's number since the numbering feature
    await viewer.click("#bPickOnly");
    assert.strictEqual(await viewer.locator("#libList .card:not(.fcard)").count(), 7);
    assert.strictEqual(await viewer.locator("#libList .fcard").count(), 0);
    assert.strictEqual(cpText(await card(viewer, "NUL").locator(".cp").textContent()), "Кухня: остров.");
    assert.strictEqual(cpText(await card(viewer, "раковина").locator(".cp").textContent()), "Санузел › Раковины");
    assert.strictEqual(cpText(await card(viewer, "Стол: белый?").locator(".cp").textContent()), "Все модели");
    await viewer.fill("#libSearch", "nul"); assert.strictEqual(await viewer.locator("#libList .card:not(.fcard)").count(), 1); await viewer.fill("#libSearch", "");
    assert.strictEqual(await text(viewer, "#pickWarn"), "У 1 модели нет превью — её не будет в архиве, только в списке.");
    assert.match(await text(editor, "#pickWarn"), /^У 1 модели нет превью.*«i» → «Обновить превью»\.$/);
    await editor.click("#bPickOnly");
    await card(editor, "NUL").locator(".card-pick").click();
    await editor.waitForFunction(() => document.querySelectorAll("#libList .card:not(.fcard)").length === 6);
    await viewer.waitForFunction(() => document.querySelectorAll("#libList .card:not(.fcard)").length === 6);
    await api("PATCH", "/api/models/" + G, { picked: true });
    await viewer.waitForFunction(() => document.querySelectorAll("#libList .card:not(.fcard)").length === 7);
    await editor.click("#bPickOnly");
    step("filter: marked models of every folder with their path, follows the changes; models without a preview are announced");

    /* ---- 5. the «i» window ---- */
    await viewer.locator("#libList .card:not(.fcard)").filter({ hasText: "NUL" }).locator(".card-i").click();
    await viewer.locator("#pv .pv-picked").waitFor();
    assert.strictEqual(await viewer.locator("#pv #pvPick").isVisible(), false, "no switch for a viewer");
    await card(editor, "Стол: белый?").waitFor();
    await editor.click("#bPickOnly"); await card(editor, "NUL").locator(".card-i").click();
    assert(await editor.locator("#pvPick").isChecked() && !(await editor.locator("#pv .pv-picked").isVisible()));
    await editor.locator("#pvPick").click();
    await viewer.locator("#pv .pv-picked").waitFor({ state: "hidden" }); assert(!(await state()).models[G].picked);
    await editor.locator("#pvPick").click(); await viewer.locator("#pv .pv-picked").waitFor();
    await editor.keyboard.press("Escape"); await viewer.keyboard.press("Escape"); await editor.click("#bPickOnly"); await countIs(viewer, 7);
    step("the «i» window: a switch for the editor, a line for a viewer, live");

    /* ---- 6. the viewer downloads; the button's states ---- */
    const ZIP_URL = /\/api\/models\/picked\.zip/;
    const failWith = async (handler, expected) => { await viewer.route(ZIP_URL, handler); await viewer.click("#bPickZip"); await viewer.waitForFunction(t => document.getElementById("pickErr").textContent === t, expected); await viewer.unroute(ZIP_URL); };
    await failWith(rt => rt.fulfill({ status: 409, contentType: "application/json", body: '{"error":"nothing_picked"}' }), "Ничего не выбрано");
    await failWith(rt => rt.abort("connectionreset"), "Не удалось скачать, попробуйте ещё раз");
    await viewer.route(ZIP_URL, async rt => { await sleep(900); await rt.continue(); });
    const dl = viewer.waitForEvent("download");
    await viewer.click("#bPickZip");
    assert.strictEqual(await text(viewer, "#bPickZip"), "Готовлю архив…"); assert(await viewer.locator("#bPickZip").isDisabled());
    assert(!(await viewer.locator("#pickErr").isVisible()), "the old error is gone");
    const download = await dl; await viewer.unroute(ZIP_URL);
    const today = bangkok(Date.now()).toISOString().slice(0, 10);
    assert.strictEqual(download.suggestedFilename(), `vybrannye-modeli-${today}.zip`);
    const file = path.join(TMP, "dl.zip"); await download.saveAs(file);
    await viewer.waitForFunction(() => document.getElementById("bPickZip").textContent === "Скачать изображения (7)" && !document.getElementById("bPickZip").disabled);
    const head = await fetch(BASE + "/api/models/picked.zip");
    assert.strictEqual(head.headers.get("content-disposition"), `attachment; filename="vybrannye-modeli-${today}.zip"; filename*=UTF-8''vybrannye-modeli-${today}.zip`);
    assert.strictEqual(head.headers.get("content-type"), "application/zip"); assert.strictEqual(head.headers.get("cache-control"), "no-store");
    step("a viewer downloads vybrannye-modeli-<date>.zip; busy, 409 and a broken connection are said next to the button");

    /* ---- 7. the archive ---- */
    const entries = zip.list(file), names = entries.map(e => e.name);
    const R = "Выбранные модели/";
    assert.deepStrictEqual([...names].sort(), [
      R + "=1+1; пример.png", R + "Кухня_ остров_/_NUL.png", R + "Санузел/Раковины/раковина.png", R + "Санузел/Раковины/Раковина (2).png", R + "Санузел/Раковины/Раковина (3).png",
      R + "Стол_ белый_.png", "список.csv"].sort(), "only the marked models that have a preview: " + names);
    assert.strictEqual(new Set(names.map(n => n.toLowerCase())).size, names.length);
    for (const e of entries) {
      assert.strictEqual(e.method, 0, "stored");
      const data = await zip.readBuffer(file, e, 10 << 20);
      if (zlib.crc32) { const raw = fs.readFileSync(file); assert.strictEqual(raw.readUInt32LE(e.off + 14), zlib.crc32(data), "crc of " + e.name); assert(raw.readUInt16LE(e.off + 6) & 0x800, "utf-8 flag"); }
      if (!e.name.endsWith(".png")) continue;
      assert(data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "png signature");
      const meta = await sharp(data).metadata(); assert(meta.format === "png" && meta.width === 256 && meta.height === 256 && !meta.hasAlpha, JSON.stringify(meta));
      const px = await sharp(data).raw().toBuffer(); assert.deepStrictEqual([...px.subarray(0, 3)], [255, 255, 255], "white background");
      const mid = (128 * 256 + 128) * meta.channels; assert(px[mid] > 150 && px[mid + 1] < 100, "the picture is there");
    }
    const csv = await zip.readBuffer(file, entries.find(e => e.name === "список.csv"), 1 << 20);
    assert.deepStrictEqual([...csv.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM");
    const st = await state(), t = id => ruTime(st.models[id].pickedAt);
    const n = id => { assert(Number.isInteger(st.models[id].num) && st.models[id].num >= 1, "every model has a number"); return st.models[id].num; };
    assert.deepStrictEqual(csv.toString("utf8").slice(1).split("\r\n"), [
      "Папка;№;Название;Файл;Отмечено",
      `;${n(H)};"'=1+1; пример";"'=1+1; пример.png";${t(H)}`,
      `;${n(D)};Стол: белый?;Стол_ белый_.png;${t(D)}`,
      `Декор;${n(E)};Без превью;нет превью;${t(E)}`,
      `Кухня: остров.;${n(G)};NUL;_NUL.png;${t(G)}`,
      `Санузел/Раковины;${n(C)};раковина;раковина.png;${t(C)}`,
      `Санузел/Раковины;${n(A)};Раковина;Раковина (2).png;${t(A)}`,
      `Санузел/Раковины;${n(B)};Раковина;Раковина (3).png;${t(B)}`,
      "",
    ]);
    step("archive: only marked models, folder paths, (2)/(3), cleaned names, 256 px PNG on white; список.csv with BOM, Bangkok times, «нет превью»");

    /* ---- 8. a replaced file keeps the mark ---- */
    const before = (await state()).models[C];
    await upload("раковина", sinks, null, C);
    const after = (await state()).models[C];
    assert(after.picked === true && after.pickedAt === before.pickedAt && after.origFile !== before.origFile, JSON.stringify(after));
    step("replacing a model's file keeps the mark and its time");

    /* ---- 9. «Снять все отметки» ---- */
    await countIs(editor, 7);
    await editor.click("#bPickClear");
    assert.match(await text(editor, ".pv-dlg"), /у 7 моделей.*Ctrl\+Z/);
    assert.strictEqual(await editor.evaluate(() => document.activeElement.textContent), "Отмена", "Enter does not confirm");
    await editor.keyboard.press("Enter"); await editor.locator(".pv-dlg").waitFor({ state: "detached" }); await sleep(300);
    assert.strictEqual((await pickedNow()).length, 7, "cancelled: nothing changed");
    await sleep(500); mark = viewer.frames_.length;
    await editor.click("#bPickClear"); await editor.click('.pv-dlg button:has-text("Снять (7)")');
    await countIs(viewer, 0); await countIs(second, 0); await sleep(400);
    got = viewer.frames_.slice(mark).filter(f => /^models?\.updated$/.test(f.t));
    assert(got.length === 1 && got[0].t === "models.updated" && got[0].docs.length === 7, JSON.stringify(got.map(f => f.t)));
    await editor.keyboard.press("Control+z"); await sleep(400);
    const rows = Object.values((await state()).models);
    assert(rows.every(x => x.picked === false && !("pickedAt" in x)), "all unmarked, Ctrl+Z brings nothing back");
    assert(await viewer.locator("#bPickZip").isDisabled() && (await viewer.locator("#libList .card:not(.fcard)").count()) === 0, "the filter is empty");
    assert.match(await text(viewer, "#libList"), /Ничего не выбрано/);
    assert.strictEqual((await fetch(BASE + "/api/models/picked.zip")).status, 409);
    step("«Снять все отметки»: asks with the number, one message, no undo");

    /* ---- 10. a phone ---- */
    const phone = await open("phone", KEY, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    await phone.tap("#libClose");
    const box = async sel => phone.locator(sel).first().boundingBox();
    const target = card(phone, "Стол: белый?").locator(".card-pick");
    await target.scrollIntoViewIfNeeded(); await target.tap(); await countIs(phone, 1);
    const b = await target.boundingBox(); assert(b.width >= 44 && b.height >= 44, "checkbox " + JSON.stringify(b));
    for (const sel of ["#bPickOnly", "#bPickZip", "#bPickClear"]) { const x = await box(sel); assert(x.height >= 44, sel + " " + x.height); assert(x.x >= 0 && x.x + x.width <= 390, sel + " fits"); }
    assert((await box("#bPickClear")).y >= (await box("#bPickOnly")).y + 44, "the panel wraps to a second row");
    await card(phone, "Не выбрана").locator(".card-main").waitFor();
    await card(phone, "Стол: белый?").locator(".card-i").tap(); await phone.locator("#pvPick").waitFor();
    assert((await box("#pv .pv-pick")).height >= 44);
    if (process.env.SHOTS) { await phone.keyboard.press("Escape"); await phone.screenshot({ path: path.join(process.env.SHOTS, "pick-phone.png") }); await editor.screenshot({ path: path.join(process.env.SHOTS, "pick-desktop.png") }); }
    step("phone: checkbox and buttons are at least 44 px, the panel wraps");

    const errs = pages.flatMap(p => p.logs).filter(l => l.startsWith("PAGEERROR"));
    assert.deepStrictEqual(errs, [], errs.join("\n"));
    console.log("ALL OK");
  } catch (e) {
    console.error("FAIL:", e && e.stack || e);
    for (const p of pages) console.error("page log:", p.logs.filter(l => !/GL Driver/.test(l)).slice(-4).join(" || ").slice(0, 300));
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {}); servers.forEach(p => p.kill("SIGKILL")); await sleep(400);
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
    process.exit(process.exitCode || 0);
  }
})();
