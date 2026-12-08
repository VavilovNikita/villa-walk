"use strict";
/* E2E: paint scope "Эта поверхность": one flat face of a mesh. A fence (a box) gets one colour on its front, another on top, a third on the back; the rest keeps the
   material colour. Kept after a reload, undone with Ctrl+Z, a face wins over a later "this piece" paint.   Run: node tests/face.e2e.js */
const assert = require("assert"), fs = require("fs");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);

(async () => {
  const h = await start("villa-face-", { COMPRESS: "off" });
  try {
    const house = h.glbFile("house.glb", 4, 1.5, 0.4, [0.5, 0.5, 0.5]);   // the fence: x -2..2, y 0..1.5, z -0.2..0.2
    const fd = new FormData(); fd.append("file", new Blob([fs.readFileSync(house)]), "villa.glb");
    assert.strictEqual((await fetch(h.BASE + "/api/house", { method: "POST", body: fd, headers: { "x-edit-key": h.KEY } })).status, 200);
    const page = await h.mkPage("face", h.KEY);
    const skins = () => page.evaluate(() => window.__villaSkins());
    const view = async z => { await page.evaluate(z => window.__villaView([0, 4, z], [0, 0.75, 0]), z); await sleep(500); };
    const clickAt = async (x, y, z) => { const [sx, sy] = await page.evaluate(p => window.__villaScreen(...p), [x, y, z]); await page.mouse.click(sx, sy); await sleep(400); };
    for (let i = 0; i < 3; i++) await page.keyboard.press("KeyV");
    await page.keyboard.press("KeyQ"); await sleep(200);
    await view(5);
    await page.keyboard.press("Digit3"); await clickAt(0, 0.7, 0.2);
    await page.keyboard.press("Digit5"); await clickAt(0, 1.5, 0);
    await view(-5);
    await page.keyboard.press("Digit7"); await clickAt(0, 0.7, -0.2);
    let s = await skins();
    assert.strictEqual(s.length, 3, JSON.stringify(s));
    assert.deepStrictEqual(s.map(x => x.tris), [2, 2, 2], "a face is both triangles of a side, no more");
    assert.strictEqual(new Set(s.map(x => x.color)).size, 3);
    let parts = Object.values((await h.state()).parts);
    assert.strictEqual(parts.length, 3); assert(parts.every(p => p.key.startsWith("face:")), JSON.stringify(parts.map(p => p.key)));
    step("front, top and back painted in three colours: " + s.map(x => x.color).join(" "));

    await page.reload(); await page.waitForFunction(() => window.__villa && window.__villa().shownV && !document.getElementById("loading"), null, { timeout: 60000 }); await sleep(800);
    assert.deepStrictEqual((await skins()).map(x => x.color).sort(), s.map(x => x.color).sort());
    step("kept after a reload");

    /* the panel: a click selects, the button "Эта поверхность" is there and "Как было" takes the face's colour off */
    await view(5); await clickAt(0, 0.7, 0.2);
    await page.click("#ctx .scope button:has-text('Эта поверхность')"); await sleep(300);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.click("#ctx button:has-text('Как было')"); await sleep(400);
    assert.strictEqual((await skins()).length, 2);
    await page.keyboard.press("Control+KeyZ"); await sleep(400);
    assert.strictEqual((await skins()).length, 3);
    step("panel: reset of one face and undo");

    await page.click("#ctx .scope button:has-text('Этот кусок')"); await sleep(300);
    await page.click("#ctx button:has-text('Закрыть')");
    await page.keyboard.press("KeyQ"); await page.keyboard.press("Digit8"); await clickAt(0, 0.7, 0.2);
    s = await skins(); parts = Object.values((await h.state()).parts);
    assert.strictEqual(s.length, 3, "the faces stay over the piece colour"); assert(parts.some(p => p.key.startsWith("piece:")));
    assert.strictEqual(page.logs.filter(l => /PAGEERROR/.test(l)).length, 0, page.logs.join("\n"));
    step("\"this piece\" paints the rest, painted faces stay");
    console.log("face.e2e OK");
  } finally { await h.stop(); }
})().catch(e => { console.error(e); process.exit(1); });
