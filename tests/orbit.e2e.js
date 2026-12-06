"use strict";
/* E2E: the orbit centre ("Обзор") - always on the ground under it, zoom that does not stop, a centre set by hand (double click), and the pyramid roof of the sala hidden in "Крыши".
   Run: node tests/orbit.e2e.js */
const assert = require("assert");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);

(async () => {
  const h = await start("villa-orbit-", { COMPRESS: "off" });
  try {
    const M = await h.upload(h.glbFile("m.glb", 0.5, 0.5, 0.5, [0.5, 0.5, 0.5]), "Модель", null);
    const WebSocket = require("ws");
    const ws = new WebSocket(h.BASE.replace("http", "ws") + "/ws", { origin: h.BASE });
    await new Promise(x => ws.on("open", x)); ws.send(JSON.stringify({ t: "hello", name: "t", uid: "tuidxxxxxx", key: h.KEY }));
    await new Promise(x => ws.on("message", m => { if (JSON.parse(m).t === "welcome") x(); }));
    ws.send(JSON.stringify({ t: "items.set", items: [{ id: "cccccc01", doc: { type: "model", model: M, x: 3, y: 0.1, z: 1, ry: 0 } }] })); await sleep(400);
    const page = await h.mkPage("orbit", h.KEY, { viewport: { width: 1280, height: 800 } });
    await page.waitForFunction(() => window.__villa().items === 1); await sleep(500);
    const orb = () => page.evaluate(() => window.__villaOrbit());
    const ground = (x, z) => page.evaluate(([x, z]) => window.__villaGround(x, z), [x, z]);
    const panDrag = async (dx, dy) => { await page.mouse.move(640, 400); await page.mouse.down({ button: "right" }); await page.mouse.move(640 + dx, 400 + dy, { steps: 8 }); await page.mouse.up({ button: "right" }); await sleep(700); };

    /* ---- the centre stays on the floor / the ground while panning ---- */
    let o = await orb(); assert.strictEqual(o.pan, false, "panning is horizontal");
    await page.evaluate(() => window.__villaView([4.65, 6, 9], [4.65, 0, 2]));
    for (const [dx, dy] of [[0, -200], [0, 260], [150, 100], [-300, -150], [0, -300]]) {
      await panDrag(dx, dy); o = await orb();
      const g = await ground(o.target[0], o.target[2]);
      assert(Math.abs(o.target[1] - g) < 0.02, "the centre lies on the surface under it: y " + o.target[1].toFixed(3) + " vs " + g.toFixed(3) + " at pan " + [dx, dy]);
    }
    step("after panning (several directions) the centre's height is the floor/ground height under it");

    /* ---- zoom: keeps coming closer, then the camera goes on forward ---- */
    await page.evaluate(() => window.__villaView([4.65, 8, 10], [4.65, 0, 2])); await page.mouse.move(640, 400);
    let prev = (await orb()).dist; const seen = [];
    for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, -200); await sleep(40); o = await orb(); seen.push(o.dist); assert(o.dist <= prev + 0.6, "does not back off while zooming in (the centre settling on the floor moves it a little)"); prev = o.dist; }
    assert(o.dist < 0.6 && o.dist >= 0.49, "comes to the minimum 0.5 m: " + o.dist.toFixed(2));
    const p0 = o.pos.slice();
    for (let i = 0; i < 20; i++) { await page.mouse.wheel(0, -200); await sleep(40); }
    o = await orb(); const moved = Math.hypot(o.pos[0] - p0[0], o.pos[2] - p0[2]);
    assert(moved > 0.5, "the camera went on forward after the minimum: " + moved.toFixed(2) + " m");
    assert(Math.abs(o.dist - 0.5) < 0.05, "the distance to the centre stays at the minimum");
    const g2 = await ground(o.target[0], o.target[2]); assert(Math.abs(o.target[1] - g2) < 0.05, "the centre went along and is on the surface again");
    step("zoom reaches 0.5 m and then keeps moving forward, the centre goes along on the ground");

    /* ---- a double click on a wall puts the centre on that wall ---- */
    await page.evaluate(() => window.__villaView([4.65, 3, 9], [4.65, 0.5, 1]));
    await sleep(300);
    let wall = null;
    scan: for (let y = 200; y < 700; y += 20) for (let x = 150; x < 1130; x += 20) {
      const k = await page.evaluate(([x, y]) => window.__villaPick(x, y), [x, y]);
      if (k && !k.item && k.p[1] > 0.8 && /стен/i.test(k.mat || k.name || "")) { wall = { x, y, k }; break scan; }
    }
    assert(wall, "a wall is on the screen");
    await page.mouse.dblclick(wall.x, wall.y); await sleep(800);
    o = await orb();
    assert(Math.hypot(o.target[0] - wall.k.p[0], o.target[1] - wall.k.p[1], o.target[2] - wall.k.p[2]) < 0.05, "the centre is the point on the wall: " + JSON.stringify(o.target) + " vs " + JSON.stringify(wall.k.p));
    assert.strictEqual(o.manual, true, "a hand-placed centre stays (not pulled down)");
    await sleep(500); assert(Math.abs((await orb()).target[1] - wall.k.p[1]) < 0.05, "…and stays up on the wall");
    step("double click on a wall: the centre is exactly there and stays");
    await panDrag(0, -120); o = await orb();
    assert(Math.abs(o.target[1] - await ground(o.target[0], o.target[2])) < 0.02, "panning brings the rule back");
    await page.mouse.move(640, 400);

    /* ---- the double click on an item keeps selecting and dragging working ---- */
    await page.evaluate(() => window.__villaView([4.65, 8, 8], [3, 0, 1])); await sleep(300);
    const sp = await page.evaluate(() => window.__villaScreen(3, 0.3, 1));
    const hit = await page.evaluate(([x, y]) => window.__villaPick(x, y), sp); assert(hit && hit.item === "cccccc01", "the item is under the point: " + JSON.stringify(hit));
    await page.mouse.dblclick(sp[0], sp[1]); await sleep(900);
    assert.deepStrictEqual((await page.evaluate(() => window.__villaItem("cccccc01"))).sel, ["cccccc01"], "the item is selected after the double click");
    o = await orb(); assert(Math.hypot(o.target[0] - hit.p[0], o.target[1] - hit.p[1], o.target[2] - hit.p[2]) < 0.1, "the centre is on the item: " + JSON.stringify([o.target, hit.p, o.manual]));
    const before = (await page.evaluate(() => window.__villaItem("cccccc01"))).p;
    const sp2 = await page.evaluate(() => window.__villaScreen(3, 0.3, 1));
    await page.mouse.move(sp2[0], sp2[1]); await page.mouse.down(); await page.mouse.move(sp2[0] + 90, sp2[1] + 40, { steps: 8 }); await page.mouse.up(); await sleep(500);
    const after = (await page.evaluate(() => window.__villaItem("cccccc01"))).p;
    assert(Math.hypot(after[0] - before[0], after[2] - before[2]) > 0.2, "the item still drags after a double click: " + JSON.stringify([before, after]));
    step("double click on an item: it stays selected, the centre is on it, dragging still works");

    /* ---- the touch button ---- */
    assert(await page.isVisible("#bCenter"), "the Center button is in the bar");
    assert((await page.locator("#bCenter").boundingBox()).height > 20);
    await page.click("#bCenter"); assert.strictEqual(await page.getAttribute("#bCenter", "aria-pressed"), "true");
    await page.evaluate(() => window.__villaView([4.65, 8, 10], [4.65, 0, 2])); await sleep(200);
    const sp3 = await page.evaluate(() => window.__villaScreen(6, 0, 0));
    await page.mouse.click(sp3[0], sp3[1]); await sleep(800);
    o = await orb(); assert(Math.abs(o.target[0] - 6) < 0.3 && Math.abs(o.target[2] - 0) < 0.3, "the next tap placed the centre: " + JSON.stringify(o.target));
    assert.strictEqual(await page.getAttribute("#bCenter", "aria-pressed"), "false", "the button is released");
    assert.deepStrictEqual((await page.evaluate(() => window.__villaItem("cccccc01"))).sel, ["cccccc01"], "that tap did not change the selection");
    step("«Центр» button: the next tap puts the centre");

    /* ---- the sala's roof is hidden in the roof view ---- */
    await page.evaluate(() => { const s = document.getElementById("selView"); s.value = "roofs"; s.dispatchEvent(new Event("change")); }); await sleep(300);
    const tex = await page.evaluate(() => window.__villaTex().meshes.map(m => [m.name, m.box[0][1]])), mv = await page.evaluate(() => window.__villaMeshes());
    const salaRoof = tex.map((m, i) => ({ n: m[0], lo: m[1], vis: mv[i].visible })).filter(m => /^Сала/.test(m.n) && m.lo > 2.12);
    assert(salaRoof.length > 0 && salaRoof.every(m => !m.vis), "the sala's roof pieces are hidden in «Крыши»: " + JSON.stringify(salaRoof));
    step("«Крыши» hides the sala's roof (" + salaRoof.length + " pieces)");
    assert.strictEqual(page.logs.filter(l => /PAGEERROR/.test(l)).length, 0, page.logs.join("\n"));
    console.log("orbit.e2e OK");
  } finally { await h.stop(); }
})().catch(e => { console.error(e); process.exit(1); });
