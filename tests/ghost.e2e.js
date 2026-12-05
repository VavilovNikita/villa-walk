"use strict";
/* E2E: "Сквозь стены" in the walk (key N, button, on by default, kept in localStorage).
   A small house: a floor (top at 0.5 m, ends at x = 10), a wall at x = 5 and a closed gate (two leaves) in a fence at x = 12.
   On: the walker goes through the wall and the gate, eye height stays EYE above the floor and, past the end of the floor, stays where it was (no drop to 0).
   Off: the wall and the gate stop it, as before. The choice survives a reload and is not in the database.
   Run: node tests/ghost.e2e.js */
const assert = require("assert"), fs = require("fs"), path = require("path"), os = require("os");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);

async function makeHouse(outPath) {
  const { Document, NodeIO } = require("@gltf-transform/core");
  const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene("s");
  const P = [], N = [], I = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
  for (const [n, u, v] of faces) { const b = P.length / 3; for (const [a, c] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { P.push((n[0] + u[0] * a + v[0] * c) / 2, (n[1] + u[1] * a + v[1] * c) / 2, (n[2] + u[2] * a + v[2] * c) / 2); N.push(...n); } I.push(b, b + 1, b + 2, b, b + 2, b + 3); }
  const acc = (t, a) => doc.createAccessor().setType(t).setArray(a).setBuffer(buf), pos = acc("VEC3", new Float32Array(P)), nor = acc("VEC3", new Float32Array(N)), idx = acc("SCALAR", new Uint16Array(I));
  const mats = {}; const mat = n => mats[n] || (mats[n] = doc.createMaterial(n).setBaseColorFactor([0.6, 0.6, 0.6, 1]));
  const box = (name, m, t, s) => scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(doc.createPrimitive().setAttribute("POSITION", pos).setAttribute("NORMAL", nor).setIndices(idx).setMaterial(mat(m)))).setTranslation(t).setScale(s));
  box("Пол", "Гостиная — пол", [2.5, 0.25, 0], [25, 0.5, 20]);                 // x -10 .. 15, top y 0.5; the second floor below ends at x = 10 (see Пол_край)
  box("Стена", "Фасад — стены", [5, 1.75, 0], [0.2, 2.5, 10]);
  box("Забор", "Ограда", [12, 1.4, -4], [0.2, 1.8, 7]); box("Забор_2", "Ограда", [12, 1.4, 4], [0.2, 1.8, 7]);
  box("Калитка_створка_1", "Сала — дерево", [12, 1.4, -0.26], [0.1, 1.8, 0.5]); box("Калитка_створка_2", "Сала — дерево", [12, 1.4, 0.26], [0.1, 1.8, 0.5]);
  await new NodeIO().write(outPath, doc);
}

(async () => {
  const h = await start("villa-ghost-", { COMPRESS: "off" });
  try {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ghost-")), "house.glb"); await makeHouse(f);
    const fd = new FormData(); fd.append("file", new Blob([fs.readFileSync(f)]), "villa.glb");
    assert.strictEqual((await fetch(h.BASE + "/api/house", { method: "POST", body: fd, headers: { "x-edit-key": h.KEY } })).status, 200);
    const page = await h.mkPage("ghost");
    const cam = () => page.evaluate(() => window.__villaCam().pos);
    const pressed = () => page.getAttribute("#bGhost", "aria-pressed");
    assert.strictEqual(await page.isVisible("#bGhost"), false, "the switch is only in the walk");
    await page.click("#mWalk"); await sleep(200);
    assert(await page.isVisible("#bGhost"), "the switch shows in the walk");
    assert.strictEqual(await pressed(), "true", "on by default");
    const box = await page.locator("#bGhost").boundingBox(); assert(box.height > 20);
    const run = async (x, ms, z = 0) => { await page.evaluate(([x, z]) => window.__villaWalkAim(x, z, -Math.PI / 2, 0), [x, z]); await sleep(500); await page.keyboard.down("KeyW"); await page.keyboard.down("ShiftLeft"); await sleep(ms); await page.keyboard.up("ShiftLeft"); await page.keyboard.up("KeyW"); await sleep(300); return cam(); };

    /* ---- on ---- */
    let p = await run(3, 3500);
    assert(p[0] > 13, "through the wall and the fence line: x = " + p[0].toFixed(2));
    assert(Math.abs(p[1] - 2.1) < 0.05 || Math.abs(p[1] - 2.1) < 0.05, "eye height over the floor (0.5 + 1.6), past the end of the floor too: y = " + p[1].toFixed(2));
    step("on: through the wall and the gate (x " + p[0].toFixed(1) + "), eye height " + p[1].toFixed(2));

    /* ---- off, by the key ---- */
    await page.keyboard.press("KeyN"); await sleep(200);
    assert.strictEqual(await pressed(), "false", "N switches it off");
    p = await run(3, 3000); assert(p[0] < 4.9, "the wall stops the walker: x = " + p[0].toFixed(2));
    p = await run(8, 3000, -4); assert(p[0] < 11.8 && p[0] > 8.5, "the fence stops the walker: x = " + p[0].toFixed(2));
    step("off (N): the wall stops at x " + p[0].toFixed(1) + " and so does the fence");

    /* ---- kept ---- */
    await page.reload(); await page.waitForFunction(() => window.__villa && window.__villa().shownV && !document.getElementById("loading"), null, { timeout: 60000 });
    await page.click("#mWalk"); await sleep(200);
    assert.strictEqual(await pressed(), "false", "stays off after a reload");
    assert.strictEqual(await page.evaluate(() => localStorage.getItem("villa.ghost")), "0");
    await page.click("#bGhost"); await sleep(200); assert.strictEqual(await pressed(), "true", "the button switches it on");
    await page.reload(); await page.waitForFunction(() => window.__villa && window.__villa().shownV && !document.getElementById("loading"), null, { timeout: 60000 });
    await page.click("#mWalk"); await sleep(200); assert.strictEqual(await pressed(), "true", "stays on after a reload");
    const st = JSON.stringify(await h.state()); assert(!/ghost/i.test(st), "nothing in the database");
    assert.strictEqual(page.logs.filter(l => /PAGEERROR/.test(l)).length, 0, page.logs.join("\n"));
    step("the choice survives a reload (this browser only); nothing in the database");
    console.log("ghost.e2e OK");
  } finally { await h.stop(); }
})().catch(e => { console.error(e); process.exit(1); });
