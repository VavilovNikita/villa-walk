"use strict";
/* E2E: the transform gizmo in Walk mode. Free mouse and touch behave as in Orbit (a press on a handle drags it, never asks for pointer lock,
   never turns the view, never walks the player); with the mouse captured the crosshair lights a handle, a click holds it, mouse movement moves a
   virtual pointer while the view stays still, release saves once (one Ctrl+Z, presence for others), losing the lock cancels.
   Run: node tests/walkgizmo.e2e.js */
const assert = require("assert");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

(async () => {
  const h = await start("villa-walkgiz-");
  try {
    const editor = await h.mkPage("editor", h.KEY), viewer = await h.mkPage("viewer", null);
    const item = (p, id) => p.evaluate(i => window.__villaItem(i), id);
    const gz = () => editor.evaluate(() => window.__villaGizmo());
    const cam = () => editor.evaluate(() => window.__villaCam());
    const serverItem = async id => (await h.state()).items[id];
    await editor.evaluate(() => Sync.commitItem("walkgiz001", { type: "builtin", key: "sofa", x: 12, y: 0, z: 0, by: "editor", at: Date.now() }));
    await editor.waitForFunction(() => window.__villa().items >= 1); await viewer.waitForFunction(() => window.__villa().items >= 1);
    await editor.click("#mWalk"); await editor.waitForFunction(() => window.__villa().mode === "walk");
    const aim = (yaw, pitch) => editor.evaluate(([y, p]) => window.__villaWalkAim(12, 4, y, p), [yaw, pitch]);
    await aim(0); await editor.evaluate(() => window.__villaSelectItems(["walkgiz001"])); await sleep(500);
    let g = await gz(); assert(g.visible && g.enabled && g.mode === "translate", "the gizmo is shown in Walk for the selected item: " + JSON.stringify(g));
    assert.strictEqual(await editor.evaluate(() => !!document.pointerLockElement), false, "mouse is free");
    assert.match(await editor.locator("#hint").textContent(), /гизмо/i, "the hint mentions the gizmo");
    step("Walk, item selected: the gizmo is shown");

    /* find where the X handle is on screen by hovering (the free mouse hovers like in Orbit) */
    const scan = async name => {
      const [px, py] = await editor.evaluate(() => window.__villaScreen(12, 0, 0));
      for (const dy of [0, -10, 10, -20, 20, -30, 30, -45, 45]) for (let dx = -300; dx <= 300; dx += 6) {
        await editor.mouse.move(px + dx, py + dy); if ((await gz()).axis === name) return [px + dx, py + dy];
      }
      return null;
    };
    const hx = await scan("X"); assert(hx, "an X handle is found on the screen"); await editor.mouse.move(5, 790);

    /* control: W walks when nothing is held */
    const c0 = await cam(); await editor.keyboard.down("w"); await sleep(700); await editor.keyboard.up("w");
    const c1 = await cam(); const walked = Math.hypot(c1.pos[0] - c0.pos[0], c1.pos[2] - c0.pos[2]);
    assert(walked > 0.05, "control: W walks the player: " + walked); await aim(0); await sleep(200);

    /* 1. free mouse: drag the X handle */
    const hx1 = await scan("X"); assert(hx1);
    const cs = await cam(); await editor.mouse.move(hx1[0], hx1[1]); await sleep(80); assert.strictEqual((await gz()).axis, "X");
    await editor.mouse.down(); await sleep(50);
    assert.strictEqual(await editor.evaluate(() => !!document.pointerLockElement), false, "pressing a handle does not ask for pointer lock");
    await editor.keyboard.down("w"); await editor.keyboard.down("d");
    await editor.mouse.move(hx1[0] + 90, hx1[1] + 6, { steps: 10 }); await sleep(400);
    const mid = await item(editor, "walkgiz001"), cm = await cam();
    assert(Math.abs(mid.p[0] - 12) > 0.3 && near(mid.p[2], 0, 1e-6), "the handle drags the item along X: " + mid.p);
    assert(near(cm.yaw, cs.yaw, 1e-9) && near(cm.pitch, cs.pitch, 1e-9), "the view did not turn");
    assert(Math.hypot(cm.pos[0] - cs.pos[0], cm.pos[2] - cs.pos[2]) < 1e-6, "W / D did not walk the player while the handle is held: " + cm.pos + " vs " + cs.pos);
    assert.strictEqual((await serverItem("walkgiz001")).x, 12, "nothing stored while dragging");
    await viewer.waitForFunction(() => Math.abs(window.__villaItem("walkgiz001").p[0] - 12) > 0.3, null, { timeout: 5000 });
    assert.strictEqual((await item(viewer, "walkgiz001")).doc.x, 12, "the other participant sees it live (xf presence), saved document unchanged");
    await editor.mouse.up(); await editor.keyboard.up("w"); await editor.keyboard.up("d");
    await editor.waitForFunction(() => Math.abs(window.__villaItem("walkgiz001").doc.x - 12) > 0.3);
    await viewer.waitForFunction(() => Math.abs(window.__villaItem("walkgiz001").doc.x - 12) > 0.3, null, { timeout: 5000 });
    const xFree = (await serverItem("walkgiz001")).x; assert(Math.abs(xFree - 12) > 0.3, "saved on release");
    assert.strictEqual(await editor.evaluate(() => !!document.pointerLockElement), false, "still no pointer lock after the release");
    await editor.keyboard.press("Control+z"); await editor.waitForFunction(() => window.__villaItem("walkgiz001").doc.x === 12);
    await sleep(300); assert.strictEqual((await serverItem("walkgiz001")).x, 12, "one Ctrl+Z undoes the whole drag");
    step("free mouse: handle drag in Walk — item moves live (also for the other participant), no lock, view and player still, saved once, one Ctrl+Z");

    /* 2. captured mouse */
    await aim(0); await sleep(150);
    await editor.mouse.click(640, 200); await sleep(300);   // an empty spot: the click only takes the mouse
    assert.strictEqual((await cam()).locked, true, "the mouse is captured");
    assert.strictEqual(await editor.evaluate(() => window.__villaItem("walkgiz001").sel.length), 1, "item still selected");
    /* turn the view so the crosshair lies on the X handle: the handle's screen spot (found with the free mouse above) -> angles */
    const camNow = await cam(), W = 1280, Hh = 800, f = (Hh / 2) / Math.tan(camNow.fov * Math.PI / 360);
    const yawT = camNow.yaw - Math.atan((hx1[0] - W / 2) / f), pitchT = camNow.pitch + Math.atan((Hh / 2 - hx1[1]) / f);
    let found = false;
    for (let k = 0; k < 40 && !found; k++) {
      for (const [dyaw, dpit] of [[0, 0], [0.004 * k, 0], [-0.004 * k, 0], [0, 0.004 * k], [0, -0.004 * k]]) {
        await aim(yawT + dyaw, pitchT + dpit); await sleep(60);
        if ((await gz()).axis === "X") { found = true; break; }
      }
    }
    assert(found, "the handle under the crosshair lights up (axis X) while the mouse is captured");
    const cl = await cam();
    await editor.mouse.down(); await sleep(60);
    assert.strictEqual((await gz()).dragging, true, "a click on the lit handle starts the drag");
    await editor.keyboard.down("w");
    await editor.mouse.move(640 + 160, 400 + 12, { steps: 8 }); await sleep(300);
    const lm = await item(editor, "walkgiz001"), cl2 = await cam();
    assert(Math.abs(lm.p[0] - 12) > 0.3 && near(lm.p[2], 0, 1e-6), "mouse movement drags the handle: " + lm.p);
    assert(near(cl2.yaw, cl.yaw, 1e-9) && near(cl2.pitch, cl.pitch, 1e-9), "the view stands still while the handle is held");
    assert(Math.hypot(cl2.pos[0] - cl.pos[0], cl2.pos[2] - cl.pos[2]) < 1e-6, "W does not walk the player while the handle is held");
    assert.strictEqual(await editor.evaluate(() => !document.getElementById("gizCursor").hidden), true, "the virtual pointer is drawn");
    assert.strictEqual((await serverItem("walkgiz001")).x, 12, "nothing stored while dragging");
    await viewer.waitForFunction(() => Math.abs(window.__villaItem("walkgiz001").p[0] - 12) > 0.3, null, { timeout: 5000 });
    await editor.mouse.up(); await editor.keyboard.up("w");
    await editor.waitForFunction(() => Math.abs(window.__villaItem("walkgiz001").doc.x - 12) > 0.3);
    assert((await cam()).locked, "the mouse is still captured after the release");
    assert.strictEqual(await editor.evaluate(() => document.getElementById("gizCursor").hidden), true, "virtual pointer hidden again");
    await sleep(300); assert(Math.abs((await serverItem("walkgiz001")).x - 12) > 0.3, "saved on release");
    await editor.keyboard.press("Control+z"); await editor.waitForFunction(() => window.__villaItem("walkgiz001").doc.x === 12);
    step("captured mouse: the crosshair lights the handle, click + mouse movement drags it, the view stands still, release saves once, one Ctrl+Z");

    /* losing the lock in the middle of a drag cancels it */
    await aim(yawT, pitchT); await sleep(200);
    let ok = false; for (const [dyaw, dpit] of [[0, 0], [0.01, 0], [-0.01, 0], [0, 0.01], [0, -0.01]]) { await aim(yawT + dyaw, pitchT + dpit); await sleep(80); if ((await gz()).axis === "X") { ok = true; break; } }
    assert(ok, "handle under the crosshair again");
    await editor.mouse.down(); await editor.mouse.move(640 + 120, 400, { steps: 6 }); await sleep(200);
    assert(Math.abs((await item(editor, "walkgiz001")).p[0] - 12) > 0.2, "mid-drag");
    await editor.evaluate(() => document.exitPointerLock()); await sleep(300);
    await editor.mouse.up(); await sleep(300);
    const after = await item(editor, "walkgiz001"); assert(after.p[0] === 12 && after.doc.x === 12 && (await serverItem("walkgiz001")).x === 12, "Esc (lock lost) cancelled the drag, nothing saved: " + after.p);
    assert.strictEqual((await gz()).dragging, false);
    step("losing the pointer lock mid-drag cancels it");

    /* 3. touch (a phone): the same as the free mouse, never turns the view */
    await editor.context().close(); await viewer.context().close();   // three software-GL pages at once crash the browser
    const phone = await h.mkPage("phone", h.KEY, { touch: true, viewport: { width: 412, height: 800 } });
    await phone.waitForFunction(() => window.__villa().items >= 1);
    await phone.click("#mWalk"); await phone.waitForFunction(() => window.__villa().mode === "walk");
    await phone.evaluate(() => { window.__villaWalkAim(12, 4, 0, -0.6); window.__villaSelectItems(["walkgiz001"]); }); await sleep(500);   // look down: the item lands above the bottom sheet of the item panel
    const pg = () => phone.evaluate(() => window.__villaGizmo());
    assert((await pg()).visible, "the gizmo is shown on the phone in Walk");
    const cdp = await phone.context().newCDPSession(phone);
    const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
    /* where the handle is: hover finds it (a touch tap on the empty scene would select something else); then the finger goes there */
    const [qx, qy] = await phone.evaluate(() => window.__villaScreen(12, 0, 0));
    let th = null;
    for (const dy of [0, -8, 8, -16, 16, -24, 24, -36, 36]) { for (let dx = -170; dx <= 170 && !th; dx += 4) {
      if ((await phone.evaluate(([x, y]) => document.elementFromPoint(x, y).tagName === "CANVAS" && window.__villaGizmoAt(x, y), [qx + dx, qy + dy])) === "X") th = [qx + dx, qy + dy];
    } if (th) break; }
    assert(th, "a touch on the X handle is recognised: pivot at " + qx + "," + qy + " covered by " + await phone.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e.tagName + "#" + e.id + "." + e.className; }, [qx, qy]) + " ctx rect " + await phone.evaluate(() => JSON.stringify(document.getElementById("ctx").getBoundingClientRect())) + " " + JSON.stringify(await pg()));
    await phone.waitForFunction(() => window.__villaItem("walkgiz001").doc.x === 12, null, { timeout: 5000 });
    const pc0 = await phone.evaluate(() => window.__villaCam());
    await touch("touchStart", th[0], th[1]); for (let i = 1; i <= 8; i++) { await touch("touchMove", th[0] + i * 8, th[1] + i); await sleep(20); }
    await sleep(200);
    const tp = await phone.evaluate(() => window.__villaItem("walkgiz001").p), pc1 = await phone.evaluate(() => window.__villaCam());
    assert(Math.abs(tp[0] - 12) > 0.2, "a finger drags the handle: " + tp);
    assert(near(pc1.yaw, pc0.yaw, 1e-9) && near(pc1.pitch, pc0.pitch, 1e-9), "the view did not turn under the finger");
    await touch("touchEnd");
    await phone.waitForFunction(() => Math.abs(window.__villaItem("walkgiz001").doc.x - 12) > 0.2);
    step("phone: a finger on a handle drags it in Walk, the view does not turn");

    for (const p of h.pages) { const bad = p.logs.filter(l => /PAGEERROR|TypeError|ReferenceError/.test(l)); assert.strictEqual(bad.length, 0, "no page errors: " + bad.join(" | ")); }
    console.log("\nALL OK");
  } catch (e) {
    console.error("\nFAILED:", e && e.stack || e);
    for (const [i, p] of h.pages.entries()) if (p.logs.length) console.error("page " + i + " log:", p.logs.slice(-8).join("\n  "));
    process.exitCode = 1;
  } finally { await h.stop(); }
})();
