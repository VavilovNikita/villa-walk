"use strict";
/* Camera routes for the demo video: key points the camera flies through. Collection `routes` in the docs table:
   {name, points: [{p: [x,y,z], t: [x,y,z], dur, hold, roof}], fov, by, byName, at}. A route belongs to no preset: one route can be filmed with several variants.
   p = where the camera is, t = what it looks at, dur = seconds to the next point (the last point's is ignored), hold = seconds standing on the point,
   roof = roof shown near that point. The list is open to everybody; everything else needs the edit key (403). The server only checks the numbers; walls are the
   author's business (the window warns). */
const crypto = require("crypto");
const MAX_ROUTES = 30, MAX_POINTS = 50, NAME_MAX = 60;
const COORD = 200, DUR_MIN = 0.5, DUR_MAX = 60, HOLD_MAX = 30, FOV_MIN = 30, FOV_MAX = 90;

function createRoutes({ app, getDoc, putDoc, del, collection, broadcast, keyOk, idOk, ID, clean, isObj }) {
  const newId = () => crypto.randomBytes(8).toString("hex");
  const forbid = (req, reply) => { if (keyOk(req.headers["x-edit-key"])) return false; reply.code(403).send({ error: "forbidden" }); return true; };
  const uidOf = req => clean(req.headers["x-uid"], 32).replace(/[^A-Za-z0-9]/g, "") || "editor";
  const nameOfEditor = req => { let n = ""; try { n = decodeURIComponent(String(req.headers["x-name"] || "")); } catch {} return clean(n, 60); };
  const norm = s => String(s).replace(/\s+/g, " ").trim().toLowerCase();
  const fin = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  const vec = v => Array.isArray(v) && v.length === 3 && v.every(x => fin(x, -COORD, COORD));
  const r3 = v => Math.round(v * 1000) / 1000;

  /* the points as they are stored, or null when anything is off */
  function points(list) {
    if (!Array.isArray(list) || list.length < 2 || list.length > MAX_POINTS) return null;
    const out = [];
    for (const e of list) {
      if (!isObj(e) || !vec(e.p) || !vec(e.t) || !fin(e.dur, DUR_MIN, DUR_MAX) || !fin(e.hold, 0, HOLD_MAX) || typeof e.roof !== "boolean") return null;
      if (e.p.every((x, i) => x === e.t[i])) return null;   // looking at itself: no direction
      out.push({ p: e.p.map(r3), t: e.t.map(r3), dur: r3(e.dur), hold: r3(e.hold), roof: e.roof });
    }
    return out;
  }
  const out = (id, d) => ({ id, ...d });
  const all = () => Object.entries(collection("routes")).map(([id, d]) => out(id, d)).sort((a, b) => (b.at || 0) - (a.at || 0));

  app.get("/api/routes", async (req, reply) => { reply.header("Cache-Control", "no-store"); return { routes: all() }; });

  app.post("/api/routes", async (req, reply) => {
    if (forbid(req, reply)) return;
    const b = isObj(req.body) ? req.body : {}, name = clean(b.name, NAME_MAX + 1), pts = points(b.points), fov = b.fov === undefined ? 60 : b.fov;
    if (!name || name.length > NAME_MAX || !pts || !fin(fov, FOV_MIN, FOV_MAX)) return reply.code(400).send({ error: "invalid" });
    const list = all();
    if (list.length >= MAX_ROUTES) return reply.code(409).send({ error: "too_many_routes" });
    if (list.some(r => norm(r.name) === norm(name))) return reply.code(409).send({ error: "name_taken" });
    const id = newId(), doc = { name, points: pts, fov, by: uidOf(req), byName: nameOfEditor(req), at: Date.now() };
    putDoc("routes", id, doc);
    broadcast({ t: "route.added", id, doc }); return { ok: true, id, doc };
  });

  app.patch("/api/routes/:id", async (req, reply) => {
    if (forbid(req, reply)) return;
    const { id } = req.params, b = isObj(req.body) ? req.body : {};
    if (!idOk(id, ID)) return reply.code(404).send({ error: "not_found" });
    const d = getDoc("routes", id); if (!d) return reply.code(404).send({ error: "not_found" });
    const next = { ...d };
    if (b.name !== undefined) {
      const name = clean(b.name, NAME_MAX + 1); if (!name || name.length > NAME_MAX) return reply.code(400).send({ error: "invalid" });
      if (all().some(r => r.id !== id && norm(r.name) === norm(name))) return reply.code(409).send({ error: "name_taken" });
      next.name = name;
    }
    if (b.points !== undefined) { const pts = points(b.points); if (!pts) return reply.code(400).send({ error: "invalid" }); next.points = pts; }
    if (b.fov !== undefined) { if (!fin(b.fov, FOV_MIN, FOV_MAX)) return reply.code(400).send({ error: "invalid" }); next.fov = b.fov; }
    if (b.name === undefined && b.points === undefined && b.fov === undefined) return reply.code(400).send({ error: "invalid" });
    next.by = uidOf(req); next.byName = nameOfEditor(req); next.at = Date.now();
    putDoc("routes", id, next);
    broadcast({ t: "route.updated", id, doc: next }); return { ok: true, doc: next };
  });

  app.delete("/api/routes/:id", async (req, reply) => {
    if (forbid(req, reply)) return;
    const { id } = req.params;
    if (!idOk(id, ID) || !getDoc("routes", id)) return reply.code(404).send({ error: "not_found" });
    del("routes", id); broadcast({ t: "route.deleted", id }); return { ok: true };
  });
}
module.exports = { createRoutes, MAX_ROUTES, MAX_POINTS };
