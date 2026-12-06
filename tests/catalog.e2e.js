"use strict";
/* E2E: the catalog page /catalog - no house, no websocket, no villa.glb; tree with counts, search with numbers, sort, picked filter, big viewer with
   neighbours, the pick mark for the editor only, phone width. Run: node tests/catalog.e2e.js */
const assert = require("assert");
const { start } = require("./helpers/harness");
const step = m => console.log("• " + m);

(async () => {
  const h = await start("villa-catalog-", { COMPRESS: "off" });
  try {
    const f = (await (await h.api("POST", "/api/folders", { name: "Мебель" })).json()).id;
    const g = (n, c) => h.glbFile("c" + n + ".glb", 0.3 + n / 100, 0.4, 0.5, c);
    const a = await h.upload(g(1, [0.8, 0.2, 0.2]), "Стул", f, "", "u1");
    const b = await h.upload(g(2, [0.2, 0.8, 0.2]), "Стол", f, "", "u2");
    const c = await h.upload(g(3, [0.2, 0.2, 0.8]), "Лампа 12", null, "", "u3");
    assert(a && b && c, "uploaded");

    const reqs = [], sockets = [];
    const open = async (key, opts) => {
      const p = await h.mkPage("cat", key, { path: "/catalog", ...opts });
      p.on("request", r => reqs.push(r.url())); p.on("websocket", w => sockets.push(w.url()));
      await p.reload(); await p.waitForFunction(() => window.__catalog && window.__catalog().models === 3, null, { timeout: 30000 });
      return p;
    };
    const ed = await open(h.KEY);
    assert.strictEqual(sockets.length, 1, "an editor connects one websocket (the handoff: «Передать»), nothing else"); assert(!reqs.some(u => /villa\.glb/.test(u)), "villa.glb not loaded");
    assert(!reqs.some(u => /\/api\/state/.test(u)), "light /api/catalog, not /api/state");
    assert.strictEqual(await ed.locator("#grid .card").count(), 3, "all models in the root view? (root shows whole tree)");
    step("loads without house, scene or websocket");

    const tree = await ed.locator("#tree .tn").allInnerTexts();
    assert(tree.some(t => /Все модели\s*3/.test(t)) && tree.some(t => /Мебель\s*2/.test(t)), "tree counts: " + tree.join("|"));
    await ed.locator('#tree .tn[data-folder="' + f + '"]').click();
    assert.strictEqual(await ed.locator("#grid .card").count(), 2, "folder filter");
    assert.deepStrictEqual((await ed.locator("#grid .cnum").allInnerTexts()).sort(), ["№1", "№2"], "numbers shown");
    step("tree with counts, folder filter, №");

    await ed.fill("#q", "№1");
    const hits = await ed.locator("#grid .card").count();
    assert(hits >= 1, "search by number finds across folders"); assert(/Поиск по всем папкам/.test(await ed.locator("#note").innerText()), "search note");
    await ed.fill("#q", "12");
    assert((await ed.locator("#grid .card .cn").allInnerTexts()).includes("Лампа 12"), "name containing 12");
    await ed.fill("#q", "");

    await ed.locator('#tree .tn[data-folder="all"]').click();
    await ed.locator('#grid .card[data-id="' + a + '"] button[aria-pressed]').click();
    await ed.waitForFunction(() => window.__catalog().viewer, null, { timeout: 30000 });
    assert.strictEqual(await ed.locator("#dTitle").innerText(), "Стул");
    const meta = await ed.locator("#dMeta").innerText(); assert(/№/.test(meta) && /Мебель/.test(meta) && /мм/.test(meta) && /КБ/.test(meta), "meta: " + meta);
    const before = await ed.evaluate(() => window.__catalog().cur);
    await ed.keyboard.press("ArrowLeft");   // newest first: the oldest model is last, so ← is the neighbour
    assert.notStrictEqual(await ed.evaluate(() => window.__catalog().cur), before, "← moves to the neighbour");
    await ed.keyboard.press("ArrowRight");
    assert.strictEqual(await ed.evaluate(() => window.__catalog().cur), before, "→ goes back");
    step("search with numbers, viewer, neighbours");

    await ed.locator("#pickBox").check();
    await ed.waitForFunction(id => document.querySelector('#grid .card[data-id="' + id + '"]').classList.contains("picked"), a);
    assert.strictEqual((await h.state()).models[a].picked, true, "picked saved on the server");
    await ed.locator("#bPick").click();
    assert.strictEqual(await ed.locator("#grid .card").count(), 1, "only picked");
    assert.strictEqual((await ed.locator("#bZip").innerText()).trim(), "Скачать картинки", "the zip button no longer counts marked models: it downloads a variant");
    await ed.locator("#bPick").click();
    step("pick mark by the editor, only-picked filter");

    const vw = await open(null);
    await vw.locator('#grid .card[data-id="' + a + '"] button[aria-pressed]').click();
    assert(await vw.locator("#pickRow").isHidden(), "no checkbox without the key"); assert(await vw.locator("#pickLine").isVisible(), "read-only 'picked' line");
    assert.strictEqual((await h.api("POST", "/api/models/pick", { ids: [b], picked: true }, null)).status, 403, "server refuses without the key");
    const home = await vw.locator("a[href]").evaluateAll(l => l.map(x => x.getAttribute("href")));
    assert(home.some(x => /^\/(\?|$)/.test(x)), "link back to the villa: " + home.join(","));
    step("viewer without the key: view only");

    const ph = await open(h.KEY, { touch: true, viewport: { width: 390, height: 780 } });
    assert(await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no horizontal scroll on a phone");
    await ph.locator('#grid .card[data-id="' + a + '"] button[aria-pressed]').click();
    const box = await ph.locator("#detail").boundingBox(); assert(box.width >= 380 && box.height >= 700, "viewer is full screen on a phone: " + JSON.stringify(box));
    await ph.locator("#dClose").click(); assert(await ph.locator("#detail").isHidden(), "closes");
    step("phone width");

    const stateHtml = await (await fetch(h.BASE + "/catalog?k=zz")).text();
    assert(!/<script(?![^>]*\bsrc=)[^>]*>[^<]/.test(stateHtml), "no inline scripts");
    for (const p of h.pages) assert.deepStrictEqual(p.logs, [], "no console errors: " + p.logs.join(" | "));
    console.log("OK");
  } catch (e) { console.error(e); process.exitCode = 1; } finally { await h.stop(); }
})();
