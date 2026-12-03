"use strict";
/* Shared boilerplate for the newer e2e tests: its own server on a temp data dir with a random key (never printed), a headless chromium,
   an editor page and a viewer page, a tiny box .glb maker and REST helpers. */
const path = require("path"), fs = require("fs"), os = require("os"), crypto = require("crypto");
const { spawn } = require("child_process");
const { chromium } = require("playwright-core");

const sleep = ms => new Promise(r => setTimeout(r, ms));

function boxGlb(sx, sy, sz, rgb) {
  const P = [], N = [], I = [];
  const faces = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
                 [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]]];
  faces.forEach(([n, u, v], f) => {
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      P.push((n[0] + u[0] * a + v[0] * b) * sx / 2, (n[1] + u[1] * a + v[1] * b) * sy / 2 + sy / 2, (n[2] + u[2] * a + v[2] * b) * sz / 2); N.push(...n);
    }
    I.push(f * 4, f * 4 + 1, f * 4 + 2, f * 4, f * 4 + 2, f * 4 + 3);
  });
  const pos = Buffer.from(new Float32Array(P).buffer), nor = Buffer.from(new Float32Array(N).buffer), idx = Buffer.from(new Uint16Array(I).buffer);
  const bin = Buffer.concat([pos, nor, idx]);
  const json = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [...rgb, 1], metallicFactor: 0, roughnessFactor: 0.8 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.length }, { buffer: 0, byteOffset: pos.length, byteLength: nor.length }, { buffer: 0, byteOffset: pos.length + nor.length, byteLength: idx.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-sx / 2, 0, -sz / 2], max: [sx / 2, sy, sz / 2] },
                { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" }, { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" }] };
  let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - js.length % 4) % 4, 0x20)]);
  const head = Buffer.alloc(12); head.write("glTF"); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bin.length, 8);
  const ch = (len, type) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.write(type, 4, "latin1"); return b; };
  return Buffer.concat([head, ch(js.length, "JSON"), js, ch(bin.length, "BIN\0"), bin]);
}

/* before(DATA): runs on the empty data dir before the server starts (rows written straight into the database) */
async function start(prefix, extraEnv = {}, before) {
  const ROOT = path.join(__dirname, "..", "..");
  const PORT = 3400 + Math.floor(Math.random() * 500), BASE = "http://127.0.0.1:" + PORT;
  const KEY = crypto.randomBytes(24).toString("hex");
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (before) await before(DATA);
  const srv = spawn("node", ["server/index.js"], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DATA_DIR: DATA, EDIT_KEY: KEY, HOST: "127.0.0.1", ...extraEnv }, stdio: "ignore" });
  const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const pages = [];
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + "/api/health")).ok) break; } catch {} await sleep(200); }
  const state = async () => (await fetch(BASE + "/api/state")).json();
  const api = (method, url, body, key = KEY) => fetch(BASE + url, { method, headers: { ...(key ? { "x-edit-key": key } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const glbFile = (name, ...a) => { const f = path.join(DATA, name); fs.writeFileSync(f, boxGlb(...a)); return f; };
  async function upload(file, name, folder, qs = "", uid) {
    const fd = new FormData(); fd.append("name", name); if (folder) fd.append("folder", folder); fd.append("file", new Blob([fs.readFileSync(file)]), path.basename(file));
    const r = await fetch(BASE + "/api/models" + qs, { method: "POST", body: fd, headers: { "x-edit-key": KEY, ...(uid ? { "x-uid": uid } : {}) } }); return (await r.json()).id;   // the server lets one editor (x-uid) upload two files at a time
  }
  /* path: "/" for the villa, "/catalog" for the catalog page; opts.touch emulates a phone */
  async function mkPage(name, key, opts = {}) {
    const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1280, height: 800 }, ...(opts.touch ? { hasTouch: true, isMobile: true } : {}) });
    /* opts.delayEcho: ms the server's item.set / items.set messages are held back (the echo of our own writes arrives late) */
    if (opts.delayEcho) await ctx.routeWebSocket(/\/ws/, ws => {
      const server = ws.connectToServer(); ws.onMessage(m => server.send(m));
      server.onMessage(m => { const t = typeof m === "string" ? m : m.toString(); if (/"t":"items?\.set"/.test(t)) setTimeout(() => ws.send(m), opts.delayEcho); else ws.send(m); });
    });
    const page = await ctx.newPage(); pages.push(page); page.logs = [];
    page.on("console", m => { if (m.type() === "error") page.logs.push(m.text()); }); page.on("pageerror", e => page.logs.push("PAGEERROR " + e.message));
    page.on("dialog", d => { page.logs.push("PAGEERROR native dialog: " + d.message()); d.dismiss(); });
    await page.addInitScript(p => localStorage.setItem("villa.profile", p), JSON.stringify({ uid: name + "uidxxxxxx", name, color: "#2f6f62" }));
    await page.goto(BASE + (opts.path || "/") + (key ? "?k=" + key : ""));
    if (!opts.path || opts.path === "/") await page.waitForFunction(() => window.__villa && window.__villa().shownV && !document.getElementById("loading"), null, { timeout: 60000 });
    return page;
  }
  const stop = async () => { await browser.close(); srv.kill(); try { fs.rmSync(DATA, { recursive: true, force: true }); } catch {} };
  return { ROOT, PORT, BASE, KEY, DATA, srv, browser, pages, state, api, glbFile, upload, mkPage, stop, sleep };
}
module.exports = { start, boxGlb, sleep };
