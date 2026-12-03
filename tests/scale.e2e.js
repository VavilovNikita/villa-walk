"use strict";
/* E2E: scale with the proportion lock (item panel). Lock closed: every axis (typed value, wheel, Ctrl+wheel, size field) moves all three
   axes in one proportion and all three fields show it at once; lock open: only the own axis changes, the others stay exactly as they are
   in the item now. Rapid wheel steps and the server's echo must not roll values back; the series is one Ctrl+Z.
   Run: node tests/scale.e2e.js */
const assert = require("assert");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

(async () => {
  const h = await start("villa-scale-");
  try {
    const editor = await h.mkPage("editor", h.KEY, { delayEcho: 350 });   // echoes of our own writes come back late: they must not roll newer steps back
    const item = id => editor.evaluate(i => window.__villaItem(i), id);
    const put = (id, doc) => editor.evaluate(([i, d]) => Sync.commitItem(i, Object.assign({ type: "builtin", key: "sofa", by: "editor", at: Date.now() }, d)), [id, doc]);
    await put("scaleitem1", { x: 4, y: 0, z: 0, sx: 1, sy: 1, sz: 1 });
    await editor.waitForFunction(() => window.__villa().items >= 1);
    await editor.evaluate(() => window.__villaSelectItems(["scaleitem1"]));
    const field = l => editor.locator('#ctx input[aria-label="' + l + '"]');
    /* UI axes: X = sx, Y (forward) = sz, Z (up) = sy; everything below is in document order [sx, sy, sz] */
    const shown = async () => [await field("Масштаб X").inputValue(), await field("Масштаб Z").inputValue(), await field("Масштаб Y").inputValue()].map(parseFloat);
    const server = async () => { const s = (await h.state()).items.scaleitem1; return [s.sx, s.sy, s.sz]; };
    const local = async () => { const d = (await item("scaleitem1")).doc; return [d.sx, d.sy, d.sz]; };
    const settle = async () => { await sleep(700); };   // server echoes have come back
    const same = (a, b, e = 1e-3) => a.every((v, i) => near(v, b[i], e));

    assert.strictEqual(await editor.locator(".xf-lock").getAttribute("aria-pressed"), "true", "lock is closed by default");

    /* 5 wheel steps over X, as fast as the mouse goes, lock closed */
    await field("Масштаб X").hover();
    for (let i = 0; i < 5; i++) await editor.mouse.wheel(0, -100);
    await editor.waitForFunction(() => Math.abs(window.__villaItem("scaleitem1").doc.sx - 1.25) < 1e-6);
    await settle();
    let l = await local(), s = await server(), f = await shown();
    assert(near(l[0], 1.25) && near(l[1], 1.25) && near(l[2], 1.25), "lock closed, wheel on X: all axes in the item: " + l);
    assert(same(f, l), "all three fields show the item: " + f + " vs " + l);
    assert(same(s, l), "server has what the fields show: " + s + " vs " + l);
    step("lock closed, five wheel steps on X: X, Y, Z grew in one proportion in the item, in the fields and on the server");

    /* open the lock, one step on Y: X and Z stay exactly 1.25 */
    await editor.click(".xf-lock");
    await field("Масштаб Y").hover(); await editor.mouse.wheel(0, -100);
    await editor.waitForFunction(() => Math.abs(window.__villaItem("scaleitem1").doc.sz - 1.3) < 1e-6);
    await settle();
    l = await local(); s = await server(); f = await shown();
    assert(near(l[0], 1.25) && near(l[1], 1.25) && near(l[2], 1.3), "lock open, wheel on Y: only Y changed: " + l);
    assert(same(f, l) && same(s, l), "fields and server agree: " + f + " / " + s);
    step("lock open, one step on Y: X and Z stayed as they were");

    /* then X again, unlocked: Y keeps its 1.3 */
    await field("Масштаб X").hover(); await editor.mouse.wheel(0, -100); await editor.mouse.wheel(0, -100);
    await editor.waitForFunction(() => Math.abs(window.__villaItem("scaleitem1").doc.sx - 1.35) < 1e-6);
    await settle();
    l = await local(); assert(near(l[0], 1.35) && near(l[1], 1.25) && near(l[2], 1.3), "unlocked X steps leave Y and Z alone: " + l);

    /* typed value and Ctrl+wheel with the lock closed; a mirrored axis keeps its sign */
    await editor.click(".xf-lock");
    await editor.click('#ctx button:has-text("Отразить X")');
    await settle();
    l = await local(); assert(l[0] < 0, "mirrored X");
    await field("Масштаб Z").fill("2"); await field("Масштаб Z").blur();
    await editor.waitForFunction(() => window.__villaItem("scaleitem1").doc.sy === 2);
    await settle();
    l = await local(); f = await shown();
    const k = 2 / 1.25;
    assert(near(l[0], -1.35 * k, 1e-4) && near(l[1], 2) && near(l[2], 1.3 * k, 1e-4), "typed Z with the lock closed: all in proportion, X still mirrored: " + l);
    assert(same(f, l) && same(await server(), l), "fields and server follow: " + f);
    await field("Масштаб X").hover(); await editor.keyboard.down("Control"); await editor.mouse.wheel(0, -100); await editor.keyboard.up("Control");
    await settle();
    const l2 = await local(); assert(near(l2[1] / l[1], l2[0] / l[0], 1e-4) && near(l2[2] / l[2], l2[1] / l[1], 1e-4) && l2[1] > l[1], "Ctrl+wheel keeps the proportion: " + l + " -> " + l2);
    assert(same(await shown(), l2), "fields follow Ctrl+wheel");
    step("typed value and Ctrl+wheel with the lock closed keep the proportion and the mirror; fields follow");

    /* the size fields use the same path */
    const w0 = parseFloat(await field("Габарит Ш, мм").inputValue()), before = await local();
    await field("Габарит Ш, мм").fill(String(Math.round(w0 * 2))); await field("Габарит Ш, мм").blur();
    await sleep(900);
    const after = await local();
    assert(near(after[0] / before[0], 2, 0.02) && near(after[1] / before[1], 2, 0.02) && near(after[2] / before[2], 2, 0.02), "size field with the lock closed scales all axes: " + before + " -> " + after);
    assert(same(await shown(), after), "fields follow the size field");
    step("size field goes through the same path");

    /* the series of wheel steps is one undo step */
    await editor.evaluate(() => window.__villaSelectItems(["scaleitem1"]));
    await editor.click('#ctx button:has-text("Сбросить масштаб")'); await settle();
    await field("Масштаб X").hover();
    for (let i = 0; i < 5; i++) await editor.mouse.wheel(0, -100);
    await settle();
    assert(near((await local())[0], 1.25), "five steps made");
    await editor.keyboard.press("Control+z");
    await editor.waitForFunction(() => window.__villaItem("scaleitem1").doc.sx === 1);
    await settle();
    l = await local(); assert(same(l, [1, 1, 1]) && same(await server(), [1, 1, 1]), "one Ctrl+Z undid the whole series: " + l);
    assert(same(await shown(), [1, 1, 1]), "fields show the undone state");
    step("a series of wheel steps is one Ctrl+Z");

    const bad = editor.logs.filter(x => /PAGEERROR|TypeError|ReferenceError/.test(x)); assert.strictEqual(bad.length, 0, "no page errors: " + bad.join(" | "));
    console.log("\nALL OK");
  } catch (e) {
    console.error("\nFAILED:", e && e.stack || e);
    for (const [i, p] of h.pages.entries()) if (p.logs.length) console.error("page " + i + " log:", p.logs.slice(-8).join("\n  "));
    process.exitCode = 1;
  } finally { await h.stop(); }
})();
