"use strict";
/* E2E: handing a colour / a model to another editor ("Передать").
   - from /catalog a model goes into the hands of an editor walking the villa; a click puts it, the item is stored
   - a colour from the catalog's colour section becomes the receiver's brush colour, tool Q is on, a click on a wall paints with it
   - a receiver who is busy (an existing item is being dragged) is not interrupted: a bar offers it, "Взять" works once the item is dropped
   - the protocol: a viewer can neither send (forbidden) nor receive; a recipient that is not online gets delivered 0; the sender's own tab is not a target, another tab of the same uid is
   - nothing is stored on the server
   Run: node tests/handoff.e2e.js */
const assert = require("assert");
const WebSocket = require("ws");
const { start, sleep } = require("./helpers/harness");
const step = m => console.log("• " + m);

(async () => {
  const h = await start("villa-handoff-", { COMPRESS: "off" });
  try {
    const M = await h.upload(h.glbFile("sofa.glb", 1.6, 0.8, 0.9, [0.6, 0.4, 0.3]), "Диван", null);
    const N = await h.upload(h.glbFile("chair.glb", 0.5, 0.9, 0.5, [0.3, 0.4, 0.6]), "Кресло", null);
    
    /* ---- raw protocol ---- */
    const open = async (uid, key, page) => {
      const ws = new WebSocket(h.BASE.replace("http", "ws") + "/ws", { origin: h.BASE }); ws.got = [];
      ws.on("message", m => { const j = JSON.parse(m); ws.got.push(j); });
      await new Promise(x => ws.on("open", x)); ws.send(JSON.stringify({ t: "hello", name: uid, uid, key, page }));
      await new Promise(x => { const t = setInterval(() => { if (ws.got.some(g => g.t === "welcome")) { clearInterval(t); x(); } }, 20); });
      ws.say = m => ws.send(JSON.stringify(m)); ws.last = t => ws.got.filter(g => g.t === t).pop();
      return ws;
    };
    const ed1 = await open("rawedit01", h.KEY), ed2 = await open("rawedit02", h.KEY), ed2b = await open("rawedit02", h.KEY), view = await open("rawview01", undefined), cat = await open("rawcatal01", h.KEY, "catalog");
    ed1.say({ t: "handoff", to: "rawedit02", kind: "color", color: "#a1b2c3", finish: "matte", ref: "r1" }); await sleep(300);
    const m2 = ed2.last("handoff"), m2b = ed2b.last("handoff");
    assert(m2 && m2b && m2.color === "#a1b2c3" && m2.finish === "matte" && m2.from.uid === "rawedit01" && m2.from.name === "rawedit01", "both tabs of the receiver get it, from is the connection's");
    assert.strictEqual(ed1.last("handoff.result").delivered, 2, "delivered to 2 tabs");
    assert(!ed1.last("handoff"), "the sender's own tab gets nothing");
    ed1.say({ t: "handoff", to: "rawedit01", kind: "model", model: M, ref: "r2", from: { uid: "forged", name: "x" } }); await sleep(300);
    assert.strictEqual(ed1.last("handoff.result").delivered, 0, "to yourself with no other tab: nobody");
    ed2.say({ t: "handoff", to: "rawedit02", kind: "model", model: M, ref: "r3" }); await sleep(300);
    assert(ed2b.got.filter(g => g.t === "handoff").length === 2 && ed2.got.filter(g => g.t === "handoff").length === 1, "another tab of the same person gets it, the sending tab does not");
    ed1.say({ t: "handoff", to: "nobodyhere1", kind: "model", model: M, ref: "r4" }); await sleep(200);
    assert.strictEqual(ed1.last("handoff.result").delivered, 0, "offline recipient: delivered 0");
    ed1.say({ t: "handoff", to: "rawview01", kind: "model", model: M, ref: "r5" }); await sleep(200);
    assert.strictEqual(ed1.last("handoff.result").delivered, 0, "a viewer receives nothing"); assert(!view.last("handoff"));
    view.say({ t: "handoff", to: "rawedit01", kind: "color", color: "#112233", ref: "r6" }); await sleep(200);
    assert(view.got.some(g => g.t === "error" && g.code === "forbidden" && g.ref === "handoff"), "a viewer cannot send"); assert(!ed1.got.some(g => g.t === "handoff"), "…and nothing arrived");
    ed1.say({ t: "handoff", to: "rawcatal01", kind: "model", model: M, ref: "r7" }); await sleep(200);
    assert.strictEqual(ed1.last("handoff.result").delivered, 0, "a catalog tab is not a target");
    for (const bad of [{ kind: "color", color: "red" }, { kind: "color", color: "#112233", finish: "shiny" }, { kind: "model", model: "zzzzzzzzzz" }, { kind: "tex", tex: { builtin: "nope" } }, { kind: "other" }]) {
      const n = ed1.got.filter(g => g.t === "error").length; ed1.say({ t: "handoff", to: "rawedit02", ref: "bad", ...bad }); await sleep(150);
      assert.strictEqual(ed1.got.filter(g => g.t === "error").length, n + 1, "refused: " + JSON.stringify(bad));
    }
    ed1.say({ t: "handoff", to: "rawedit02", kind: "tex", tex: { builtin: "tile600" }, ref: "r8" }); await sleep(200);
    assert.strictEqual(ed2.last("handoff").tex.builtin, "tile600", "a texture goes through the same check as paint");
    const peers = ed1.last("peers").list; assert(peers.find(p => p.uid === "rawcatal01").page === "catalog" && peers.find(p => p.uid === "rawview01").edit === false && peers.find(p => p.uid === "rawedit01").edit === true, "peers carry edit and page");
    assert(!JSON.stringify(peers).includes(h.KEY), "the key is nowhere");
    for (const w of [ed1, ed2, ed2b, view, cat]) w.close();
    step("protocol: delivery to every tab of the person except the sender's, viewers neither send nor receive, nobody online → 0, bad payloads refused, peers carry edit/page");

    /* ---- the pages ---- */
    const alice = await h.mkPage("alice", h.KEY, { path: "/catalog" }), bob = await h.mkPage("bob", h.KEY);
    await alice.waitForFunction(() => window.__catalog && window.__catalog().models === 2);
    await alice.waitForFunction(() => window.Handoff && window.Handoff.candidates().length === 1, null, { timeout: 15000 });
    assert.strictEqual(await alice.inputValue(".ho-sel select"), "bobuidxxxxxx", "the only editor on the villa is chosen by itself");
    assert(await bob.evaluate(() => [...document.querySelectorAll("#people .chip")].some(c => /alice · в каталоге/.test(c.textContent))), "the villa lists Alice as «в каталоге»");
    assert.strictEqual(await bob.evaluate(() => 1), 1);
    const card = id => alice.locator('.card[data-id="' + id + '"] .ho-btn');
    const cbox = await card(M).boundingBox(); assert(cbox && cbox.height >= 28);

    /* model: catalog -> a walker */
    await bob.click("#mWalk"); await sleep(300);
    await card(M).click();
    await bob.waitForFunction(m => window.__villa().placing && window.__villa().placing.model === m, M, { timeout: 8000 });
    assert.strictEqual(await bob.evaluate(() => window.__villa().mode), "walk", "the mode did not change");
    assert(/Алиса|alice/i.test(await bob.locator("#toast").textContent()) || /alice/.test(await bob.locator("#toast").textContent()), "toast names the sender: " + await bob.locator("#toast").textContent());
    await alice.waitForFunction(() => /Передано: bob/.test(document.getElementById("hoMsg").textContent), null, { timeout: 5000 });
    await bob.evaluate(() => window.__villaWalkAim(4, 2, 0, -0.6)); await sleep(300);
    await bob.mouse.move(640, 400); await bob.mouse.click(640, 400); await sleep(800);
    let items = Object.values((await h.state()).items).filter(i => i.model === M);
    assert.strictEqual(items.length, 1, "the click put the sofa: " + JSON.stringify((await h.state()).items));
    assert.strictEqual(await bob.evaluate(() => window.__villa().placing), null);
    step("model: from the catalog card into a walker's hands, one click puts it, it is stored");

    /* colour: the catalog's colour section */
    await alice.click("#bColor"); await alice.waitForSelector(".pk-hex", { state: "visible" });
    await alice.fill(".pk-hex", "#a1b2c3"); await alice.press(".pk-hex", "Enter");
    await alice.click('.pk-fin button:has-text("Сатин")');
    await alice.click("#bSendColor");
    await bob.waitForFunction(() => window.__villa().brushColor === "#a1b2c3" && window.__villa().tool === "paint", null, { timeout: 8000 });
    assert.strictEqual(await bob.evaluate(() => window.__villa().brushFinish), "satin");
    assert(/#A1B2C3 · сатин/.test(await bob.locator("#toast").textContent()), "toast: " + await bob.locator("#toast").textContent());
    assert(await bob.locator("#toast .toast-act").isVisible(), "an undo button in the toast");
    await bob.evaluate(() => document.getElementById("mOrbit").click()); await sleep(300);
    const wall = await bob.evaluate(() => { const r = document.querySelector("#stage canvas").getBoundingClientRect(); for (let y = r.top + 60; y < r.bottom - 40; y += 24) for (let x = r.left + 60; x < r.right - 60; x += 24) { const e = document.elementFromPoint(x, y); if (!e || e.tagName !== "CANVAS") continue; const p = window.__villaPick(x, y); if (p && p.mat && !p.item && /стен/i.test(p.mat)) return { x, y, mat: p.mat }; } return null; });
    assert(wall, "a wall is on the screen");
    await bob.mouse.click(wall.x, wall.y); await sleep(700);
    const col = await bob.evaluate(m => window.__villa().colors[m], wall.mat);
    assert.strictEqual(col, "#a1b2c3", "the wall took the colour: " + col);
    step("colour: becomes the brush colour with its finish, tool Q is on, a click on a wall paints it (" + wall.mat + ")");
    /* undo through the toast */
    await alice.fill(".pk-hex", "#334455"); await alice.press(".pk-hex", "Enter"); await alice.click("#bSendColor");
    await bob.waitForFunction(() => window.__villa().brushColor === "#334455", null, { timeout: 8000 }); await sleep(300);
    await bob.evaluate(() => { document.querySelector("#toast .toast-act")?.click(); });
    assert.strictEqual(await bob.evaluate(() => window.__villa().brushColor), "#a1b2c3", "«Вернуть прежний» restores the slot");
    await alice.click("#bColor");

    /* a busy receiver: an existing item is held with the mouse */
    await alice.evaluate(() => 0);
    const iid = Object.keys((await h.state()).items)[0];
    const [sx, sy] = await bob.evaluate(i => { const it = window.__villaItem(i); return window.__villaScreen(it.p[0], it.p[1] + 0.4, it.p[2]); }, iid);
    await bob.evaluate(([x, z]) => window.__villaView([x + 2, 5, z + 4], [x, 0.4, z]), (await bob.evaluate(i => window.__villaItem(i).p, iid)).filter((_, k) => k !== 1));
    await sleep(300);
    const [ix, iy] = await bob.evaluate(i => { const it = window.__villaItem(i); return window.__villaScreen(it.p[0], it.p[1] + 0.4, it.p[2]); }, iid);
    await bob.keyboard.press("Escape"); await bob.mouse.move(ix, iy); await bob.mouse.down(); await bob.mouse.move(ix + 25, iy + 6, { steps: 4 }); await sleep(200);
    await card(N).click(); await sleep(700);
    assert.strictEqual(await bob.evaluate(() => window.__villa().handBar), true, "a bar waits");
    assert.strictEqual(await bob.evaluate(() => window.__villa().placing), null, "nothing was put in the hands");
    assert(/Кресло/.test(await bob.locator("#handBar").textContent()), await bob.locator("#handBar").textContent());
    await alice.locator('.card[data-id="' + M + '"] .ho-btn').click(); await sleep(500);
    assert(/Диван/.test(await bob.locator("#handBar").textContent()) && !/Кресло/.test(await bob.locator("#handBar").textContent()), "only the newest offer is kept");
    await bob.mouse.up(); await sleep(600);
    assert.strictEqual(await bob.evaluate(() => window.__villa().handBar), true, "the bar stays after the drop");
    await bob.click("#handBar .primary"); await sleep(300);
    assert.strictEqual(await bob.evaluate(() => window.__villa().placing && window.__villa().placing.model), M, "Взять puts the sofa in the hands");
    assert.strictEqual(await bob.evaluate(() => window.__villa().handBar), false);
    step("busy receiver: the drag went on, a bar showed only the newest offer, «Взять» took it after the drop");

    /* yourself in another tab */
    const alice2 = await h.mkPage("alice", h.KEY);
    await alice.waitForFunction(() => window.Handoff.candidates().length === 2, null, { timeout: 10000 });
    await alice.selectOption(".ho-sel select", "aliceuidxxxxxx");
    await card(N).click(); await sleep(700);
    assert.strictEqual(await alice2.evaluate(() => window.__villa().placing && window.__villa().placing.model), N, "the other tab got it");
    assert.strictEqual(await alice.evaluate(() => localStorage.getItem("villa.handoffTo")), "aliceuidxxxxxx", "the choice is kept");
    /* the receiver leaves: the button goes dead with a hint */
    await bob.close(); await alice2.close();
    await alice.waitForFunction(() => window.Handoff.candidates().length === 0, null, { timeout: 10000 });
    assert(await card(M).isDisabled(), "disabled with nobody to hand to"); assert(/никого нет в сети|получатель/i.test(await card(M).getAttribute("title")), await card(M).getAttribute("title"));
    step("self: another tab of the same person gets it, the sending tab does not; nobody online → buttons disabled with a hint");

    const fin = await h.state(); assert(!/handoff|a1b2c3.*"swatches"/.test(JSON.stringify({ ...fin, paint: 0, models: 0 })), "nothing of a handover is stored");
    assert.deepStrictEqual(Object.keys(fin.paint).length, 1, "only the one wall painted by hand"); assert.strictEqual(Object.keys(fin.items).length, 1, "only the one sofa put by hand"); assert.deepStrictEqual(fin.swatches.colors, []);
    for (const p of [alice, bob, alice2]) assert.strictEqual(p.logs.filter(l => /PAGEERROR/.test(l)).length, 0, p.logs.join("\n"));
    console.log("handoff.e2e OK");
  } finally { await h.stop(); }
})().catch(e => { console.error(e); process.exit(1); });
