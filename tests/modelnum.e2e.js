"use strict";
/* E2E: the number of a model inside its folder (`num`). Stored in the document, given only by the server, max+1 in the folder (the root has its own),
   kept when the file is replaced, new at the end of the target folder when moved (a batch in the order of its numbers), not renumbered by a delete,
   handed out once to two simultaneous uploads, put on old models once at start-up by upload time; shown on the card, in the "i" window and in the search.
   Run: node tests/modelnum.e2e.js */
const assert = require("assert"), path = require("path"), fs = require("fs"), { spawn } = require("child_process");
const { start, sleep } = require("./helpers/harness");
const { zipStored } = require("../server/zipwrite");
const step = m => console.log("• " + m);

(async () => {
  const LEG = { f: "aaaaaaaaaaaaaaaa", names: ["r1", "r2", "r3", "f1", "f2", "f3"] };
  const h = await start("villa-modelnum-", { COMPRESS: "off" }, DATA => {
    /* models written by the previous version: no `num`, in the root and in a folder; one of them already numbered */
    const Database = require("better-sqlite3"), db = new Database(path.join(DATA, "villa.db"));
    db.exec("CREATE TABLE IF NOT EXISTS docs(coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(coll,id))");
    const put = (c, id, d) => db.prepare("INSERT INTO docs(coll,id,data) VALUES(?,?,?)").run(c, id, JSON.stringify(d));
    put("folders", LEG.f, { name: "Старая папка", parent: null, order: 0, by: "x", at: 1 });
    const mk = (id, name, at, folder, extra = {}) => put("models", id, { name, file: "0123456789abcdef.orig.glb", sizeBytes: 100, by: "x", at, thumb: null, thumbAt: null, folder, ...extra });
    mk("legr1000000000a1", "r1", 300, null); mk("legr2000000000a2", "r2", 100, null); mk("legr3000000000a3", "r3", 200, null);
    mk("legf1000000000a4", "f1", 50, LEG.f); mk("legf2000000000a5", "f2", 10, LEG.f); mk("legf3000000000a6", "f3", 999, LEG.f, { num: 5 });
    db.close();
  });
  try {
    const numOf = async id => { const m = (await h.state()).models[id]; assert(m, "model " + id + " exists"); return m.num; };
    const numsIn = async folder => Object.fromEntries(Object.entries((await h.state()).models).filter(([, m]) => (m.folder || null) === folder).map(([id, m]) => [m.name, m.num]));

    /* ---- 1. start-up numbering of old models ---- */
    assert.deepStrictEqual(await numsIn(null), { r2: 1, r3: 2, r1: 3 }, "root: by upload time, from 1");
    assert.deepStrictEqual(await numsIn(LEG.f), { f3: 5, f2: 6, f1: 7 }, "folder: the existing number stays, the others follow by upload time");
    const snap = JSON.stringify((await h.state()).models);
    h.srv.kill(); await sleep(500);
    const srv2 = spawn("node", ["server/index.js"], { cwd: h.ROOT, env: { ...process.env, PORT: String(h.PORT), DATA_DIR: h.DATA, EDIT_KEY: h.KEY, HOST: "127.0.0.1", COMPRESS: "off" }, stdio: "ignore" });
    h.srv = srv2; for (let i = 0; i < 60; i++) { try { if ((await fetch(h.BASE + "/api/health")).ok) break; } catch {} await sleep(200); }
    assert.strictEqual(JSON.stringify((await h.state()).models), snap, "a second start changes nothing");
    step("old models are numbered once at start-up by upload time inside each folder; a second start is a no-op");
    /* the counters begin at the current maximum of each folder (a database from before the counters), and are written once */
    const Db = require("better-sqlite3"), counters = () => { const d = new Db(path.join(h.DATA, "villa.db"), { readonly: true }); try { return Object.fromEntries(d.prepare("SELECT id, data FROM docs WHERE coll='meta' AND id LIKE 'modelnum:%'").all().map(r => [r.id, JSON.parse(r.data).n])); } finally { d.close(); } };
    assert.deepStrictEqual(counters(), { "modelnum:root": 3, ["modelnum:" + LEG.f]: 7 }, "counters start at each folder's current maximum: " + JSON.stringify(counters()));
    step("first start with this version: every folder's counter = its current maximum");

    /* ---- 2. new models: max + 1 in the folder, the root has its own count ---- */
    const g = (n, c = [0.5, 0.5, 0.5]) => h.glbFile("m" + n + ".glb", 0.3 + n / 1000, 0.3, 0.3, c);
    const up = (n, name, folder, qs) => h.upload(g(n), name, folder, qs);
    const a1 = await up(1, "Новая в корне", null); assert.strictEqual(await numOf(a1), 4);
    const a2 = await up(2, "Новая в папке", LEG.f); assert.strictEqual(await numOf(a2), 8);
    const a3 = await up(3, "Ещё в корне", null); assert.strictEqual(await numOf(a3), 5);
    step("an upload gets the next number of its folder; the root counts on its own");

    /* two simultaneous uploads into one folder never share a number */
    const par = await Promise.all([10, 11, 12, 13, 14, 15].map(n => h.upload(g(n), "Пар " + n, LEG.f, "", "parallel" + n)));   // six editors at once
    const pn = (await Promise.all(par.map(numOf))).sort((x, y) => x - y);
    assert.deepStrictEqual(pn, [9, 10, 11, 12, 13, 14], "six parallel uploads: six different consecutive numbers: " + pn);
    step("six uploads at once into one folder: six different numbers");

    /* replacing the file keeps the number */
    const before = await numOf(a2);
    const rep = await h.upload(g(2, [0.9, 0.1, 0.1]), "Новая в папке", LEG.f, "?replace=" + a2); assert.strictEqual(rep, a2);
    assert.strictEqual(await numOf(a2), before, "replaced file: same number");
    /* a delete leaves a gap and renumbers nobody */
    const sizesBefore = await numsIn(null);
    assert.strictEqual((await h.api("DELETE", "/api/models/legr3000000000a3")).status, 200);
    const after = await numsIn(null); delete sizesBefore.r3;
    assert.deepStrictEqual(after, sizesBefore, "the others keep their numbers after a delete");
    step("a replaced file keeps its number; deleting a model renumbers nobody");

    /* ---- 3. moves: the end of the target folder, a batch in the order of its numbers in the old folder ---- */
    const F = await (await h.api("POST", "/api/folders", { name: "Куда" })).json(); const T = F.id;
    const root = (await h.state()).models; const idByName = n => Object.keys(root).find(i => root[i].name === n);
    const [x1, x2, x3] = ["r2", "r1", "Новая в корне"].map(idByName);   // numbers 1, 3, 4
    const mv = await h.api("POST", "/api/models/move", { ids: [x3, x1, x2], folder: T }); assert.strictEqual((await mv.json()).moved, 3);
    assert.deepStrictEqual([await numOf(x1), await numOf(x2), await numOf(x3)], [1, 2, 3], "moved in the order of their old numbers (1, 3, 4), not the order sent");
    const one = await up(4, "Следом", T); assert.strictEqual(await numOf(one), 4);
    assert.strictEqual((await (await h.api("POST", "/api/models/move", { ids: [x1], folder: T })).json()).moved, 0, "already there: nothing moves");
    assert.strictEqual(await numOf(x1), 1, "and the number stays");
    /* PATCH with another folder */
    const pr = await h.api("PATCH", "/api/models/" + a3, { folder: T }); assert.strictEqual(pr.status, 200); assert.strictEqual(await numOf(a3), 5);
    assert.strictEqual((await h.api("PATCH", "/api/models/" + a3, { name: "Ещё в корне!" })).status, 200); assert.strictEqual(await numOf(a3), 5, "a rename keeps it");
    /* delete the folder, models go to the root (the end of its numbers) in the order of their numbers here */
    /* the root is empty now, but its counter remembers the highest number it handed out (5, to a3): the models continue from there, not from 1 */
    const rootBefore = Math.max(5, ...Object.values(await numsIn(null)));
    assert.strictEqual((await h.api("DELETE", "/api/folders/" + T + "?mode=move")).status, 200);
    const back = [x1, x2, x3, one, a3]; const nn = await Promise.all(back.map(numOf));
    assert.deepStrictEqual(nn, [1, 2, 3, 4, 5].map(k => rootBefore + k), "folder deleted: its models follow in the root in their old order: " + nn);
    step("moving (batch, PATCH, folder deleted with «move») puts models at the end of the target folder in the order of their old numbers; a rename keeps the number");

    /* a client cannot choose a number */
    await h.api("PATCH", "/api/models/" + a1, { num: 99 }).catch(() => {}); assert.notStrictEqual(await numOf(a1), 99);

    /* ---- 4. a .zip: the models inside it are numbered too ---- */
    const zbuf = zipStored([0, 1, 2].map(i => ({ name: "Из архива/z" + i + ".glb", data: fs.readFileSync(g(20 + i)) })), new Date());
    const fd = new FormData(); fd.append("file", new Blob([zbuf]), "pack.zip");
    const zr = await fetch(h.BASE + "/api/models/zip?dup=copy", { method: "POST", body: fd, headers: { "x-edit-key": h.KEY } }); assert.strictEqual(zr.status, 202);
    const job = (await zr.json()).id;
    for (let i = 0; i < 100; i++) { const j = await (await h.api("GET", "/api/jobs/" + job)).json(); if (j.done >= 3) break; await sleep(200); }
    const st = await h.state(), zf = Object.keys(st.folders).find(i => st.folders[i].name === "Из архива");
    assert.deepStrictEqual(Object.values(await numsIn(zf)).sort(), [1, 2, 3], "zip: 1, 2, 3 in the folder it created");
    step("models from a .zip are numbered inside the folder they land in");

    /* ---- 4b. a number is never given twice: the counter only grows ---- */
    const CF = (await (await h.api("POST", "/api/folders", { name: "Счётчик" })).json()).id;
    const c1 = await up(50, "c1", CF), c2 = await up(51, "c2", CF), c3 = await up(52, "c3", CF);
    assert.deepStrictEqual([await numOf(c1), await numOf(c2), await numOf(c3)], [1, 2, 3]);
    assert.strictEqual((await h.api("DELETE", "/api/models/" + c3)).status, 200);   // the one with the biggest number
    const c4 = await up(53, "c4", CF); assert.strictEqual(await numOf(c4), 4, "the number of the deleted model with the largest number is not handed out again");
    assert.strictEqual((await h.api("DELETE", "/api/models/" + c4)).status, 200);
    assert.strictEqual((await h.api("DELETE", "/api/models/" + c1)).status, 200); assert.strictEqual((await h.api("DELETE", "/api/models/" + c2)).status, 200);
    h.srv.kill(); await sleep(500);
    h.srv = spawn("node", ["server/index.js"], { cwd: h.ROOT, env: { ...process.env, PORT: String(h.PORT), DATA_DIR: h.DATA, EDIT_KEY: h.KEY, HOST: "127.0.0.1", COMPRESS: "off" }, stdio: "ignore" });
    for (let i = 0; i < 60; i++) { try { if ((await fetch(h.BASE + "/api/health")).ok) break; } catch {} await sleep(200); }
    const c5 = await up(54, "c5", CF); assert.strictEqual(await numOf(c5), 5, "the folder is empty and the server was restarted: numbering still continues");
    /* a move takes numbers from the target's counter too: the model with the target's largest number was deleted, the moved one does not reuse it */
    const mover = await up(55, "mover", null);
    assert.strictEqual((await h.api("DELETE", "/api/models/" + c5)).status, 200);
    assert.strictEqual((await h.api("POST", "/api/models/move", { ids: [mover], folder: CF })).status, 200);
    assert.strictEqual(await numOf(mover), 6, "moved into a folder whose top number was deleted: the next one");
    /* the root counts on its own, and a deleted folder's counter goes with it */
    assert.strictEqual((await h.api("DELETE", "/api/folders/" + CF + "?mode=models")).status, 200);
    assert(!("modelnum:" + CF in counters()), "a deleted folder leaves no counter behind");
    step("the counter of a folder only grows: deleting the largest number, emptying the folder, restarting and moving in never reuse a number; a deleted folder's counter is removed");

    /* ---- 5. screens: the card, the search, the sort, the «i» window ---- */
    const viewer = await h.mkPage("viewer", null), editor = await h.mkPage("editor", h.KEY);
    for (const p of [viewer, editor]) await p.waitForFunction(() => document.querySelectorAll("#libList .card").length > 0);
    await editor.evaluate(() => document.getElementById("libSearch").focus());
    const search = async (p, q) => { await p.fill("#libSearch", q); await sleep(150); return p.evaluate(() => [...document.querySelectorAll("#libList .card:not(.fcard)")].map(c => ({ name: c.querySelector(".cn").textContent, num: c.querySelector(".cnum")?.textContent, path: c.querySelector(".cp")?.textContent }))); };
    /* a model with number 12 in the root (the folder-less models run from 1 .. ) */
    const lot = Object.values((await h.state()).models).filter(m => m.folder === LEG.f && m.num === 12); assert.strictEqual(lot.length, 1, "one model is number 12 in the old folder");
    const name12 = lot[0].name;
    await up(40, "Шкаф 12", null);   // a name with 12 in it, in the root
    for (const q of ["12", "#12", "№12"]) {
      const r = await search(editor, q), names = r.map(x => x.name);
      assert(names.includes(name12), q + " finds the model with that number: " + names);
      assert(names.includes("Шкаф 12"), q + " also finds the name with 12 in it: " + names);
      const hit = r.find(x => x.name === name12); assert(hit.num === "№12" && /Старая папка/.test(hit.path) && /№12/.test(hit.path), "number and path next to the found model: " + JSON.stringify(hit));
    }
    assert.strictEqual((await search(viewer, "№12")).some(x => x.name === name12), true, "a viewer finds it as well");
    assert.deepStrictEqual((await search(editor, "№9999")).length, 0);
    await editor.fill("#libSearch", ""); await sleep(150);
    step("search: 12, #12 and №12 find the model with that number in any folder (path and number shown) plus names containing 12");

    /* the card: the number is mono, bottom-left, and does not cover the mark (top-left) or the «i» (top-right) */
    await editor.evaluate(f => { document.querySelector('#libList .fcard[data-folder="' + f + '"] .card-main').click(); }, LEG.f);
    await editor.waitForFunction(() => document.querySelectorAll("#libList .card:not(.fcard) .cnum").length > 3);
    const geo = await editor.evaluate(() => { const c = document.querySelector("#libList .card:not(.fcard)"), r = e => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; };
      return { num: r(c.querySelector(".cnum")), mark: r(c.querySelector(".card-pick")), info: r(c.querySelector(".card-i")), font: getComputedStyle(c.querySelector(".cnum")).fontFamily }; });
    const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    assert(!hit(geo.num, geo.mark) && !hit(geo.num, geo.info), "the number badge covers neither the mark nor the i: " + JSON.stringify(geo));
    assert(/mono/i.test(geo.font), "monospaced: " + geo.font);
    await viewer.fill("#libSearch", ""); await sleep(150);
    await viewer.evaluate(f => { document.querySelector('#libList .fcard[data-folder="' + f + '"] .card-main').click(); }, LEG.f);
    await viewer.waitForFunction(() => document.querySelectorAll("#libList .card:not(.fcard) .cnum").length > 3);
    /* sort by number */
    await editor.selectOption("#libSort", "num"); await sleep(200);
    const order = await editor.evaluate(() => [...document.querySelectorAll("#libList .card:not(.fcard) .cnum")].map(e => +e.textContent.replace(/\D/g, "")));
    assert.deepStrictEqual(order, [...order].sort((a, b) => a - b), "sorted by number: " + order); assert(order.length > 8);
    await editor.selectOption("#libSort", "new");
    /* live: a move changes the badge for everybody without a reload */
    step("the card shows №N in mono type, covers neither the mark nor the i; the sort «По номеру» orders by it");

    /* the «i» window */
    await editor.locator('#libList .card:not(.fcard) .card-i').first().click(); await editor.waitForSelector("#pv .pv-num");
    assert.match(await editor.locator("#pv .pv-num").textContent(), /^Номер в папке: №\d+$/);
    await editor.keyboard.press("Escape");
    step("the «i» window names the number");

    /* a move reaches an open page by itself: the badge changes */
    const mid = Object.entries((await h.state()).models).find(([, m]) => m.folder === LEG.f && m.name === name12)[0];
    const cardNum = () => editor.evaluate(n => { const c = [...document.querySelectorAll("#libList .card:not(.fcard)")].find(x => x.querySelector(".cn").textContent === n); return c ? c.querySelector(".cnum").textContent : null; }, name12);
    assert.strictEqual(await cardNum(), "№12");
    await h.api("PATCH", "/api/models/" + mid, { folder: null });
    await editor.waitForFunction(n => ![...document.querySelectorAll("#libList .card:not(.fcard)")].some(x => x.querySelector(".cn").textContent === n), name12);
    await editor.evaluate(() => document.querySelector(".crumb").click());
    await editor.waitForFunction(n => [...document.querySelectorAll("#libList .card:not(.fcard)")].some(x => x.querySelector(".cn").textContent === n), name12);
    assert.notStrictEqual(await cardNum(), "№12", "after the move the card shows its new number: " + await cardNum());
    step("a move is seen by an open page: the card shows the new number");

    for (const p of h.pages) { const bad = p.logs.filter(l => /PAGEERROR|TypeError|ReferenceError/.test(l)); assert.strictEqual(bad.length, 0, "no page errors: " + bad.join(" | ")); }
    console.log("\nALL OK");
  } catch (e) {
    console.error("\nFAILED:", e && e.stack || e);
    for (const [i, p] of h.pages.entries()) if (p.logs.length) console.error("page " + i + " log:", p.logs.slice(-8).join("\n  "));
    process.exitCode = 1;
  } finally { await h.stop(); }
})();
