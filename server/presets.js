"use strict";
/* Furniture presets ("Варианты расстановки"): the whole set of items saved under a name, switched back and forth to compare the villa's furnishing.
   Collection `presets` in the docs table: {name, items: {id: doc}, count, by, byName, at, updatedAt, auto?}; docs(meta, "preset-current") = {id, at, by}.
   - Only the items are in a preset (model, position, rotation, scale, colour/finish/texture of the item itself). Paint, parts, swatches, the house and the
     model library are not, and applying leaves them alone.
   - The snapshot is taken by the server from its own database, never sent by a client.
   - Applying is one SQLite transaction on the server (the scene is never half replaced): the current items are saved as an automatic preset
     ("Перед применением «X» · 3 дек 14:05", the last AUTO_KEEP are kept, they do not count towards MAX_PRESETS), every item is deleted and the preset's
     items are written. Items whose model is gone from the library are skipped and counted. better-sqlite3 is synchronous, so two applies at once
     run one after the other: the scene is always one preset's, never a mixture.
   - Everything that changes anything needs the edit key (403); the list is open to everybody. */
const crypto = require("crypto");
const { safeName, bangkok, dayIso } = require("./picked");
const MAX_PRESETS = 50, AUTO_KEEP = 5, NAME_MAX = 60;
const TZ = process.env.PRESET_TZ || "Asia/Bangkok";

function createPresets({ app, db, getDoc, putDoc, del, collection, broadcast, keyOk, idOk, ID, clean, isObj, itemOut, MAX_ITEMS, archive }) {
  const newId = () => crypto.randomBytes(8).toString("hex");
  const forbid = (req, reply) => { if (keyOk(req.headers["x-edit-key"])) return false; reply.code(403).send({ error: "forbidden" }); return true; };
  const uidOf = req => clean(req.headers["x-uid"], 32).replace(/[^A-Za-z0-9]/g, "") || "editor";
  const nameOfEditor = req => { let n = ""; try { n = decodeURIComponent(String(req.headers["x-name"] || "")); } catch {} return clean(n, 60); };
  const norm = s => String(s).replace(/\s+/g, " ").trim().toLowerCase();

  /* the rows without their items (json_remove: the list never parses thousands of items in JS) */
  const listRows = db.prepare("SELECT id, json_remove(data, '$.items') AS data FROM docs WHERE coll = 'presets'");
  const brief = (id, d) => ({ id, name: d.name, count: d.count | 0, by: d.by || "", byName: d.byName || "", at: d.at || 0, updatedAt: d.updatedAt || d.at || 0, auto: !!d.auto });
  const briefs = () => listRows.all().map(r => brief(r.id, JSON.parse(r.data))).sort((a, b) => b.at - a.at);

  /* the items that do not belong to a preset as it is now: a model that left the library cannot come back, so it is not a difference */
  const reachable = items => Object.fromEntries(Object.entries(items).filter(([, d]) => d.type !== "model" || getDoc("models", d.model)));
  const stable = v => Array.isArray(v) ? "[" + v.map(stable).join(",") + "]" : v && typeof v === "object" ? "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}" : JSON.stringify(v);
  /* "changed since it was applied": the scene's items are no longer exactly the ones the preset wrote (any move, add, delete or repaint changes `at` or the set) */
  function modifiedSince(preset) {
    const now = collection("items"), want = reachable(preset.items);
    const a = Object.keys(now), b = Object.keys(want);
    if (a.length !== b.length) return true;
    return a.some(id => !want[id] || stable(now[id]) !== stable(want[id]));
  }
  function current() {
    const c = getDoc("meta", "preset-current"); if (!c) return null;
    const p = getDoc("presets", c.id); if (!p) return null;
    return { id: c.id, at: c.at, by: c.by, name: p.name, modified: modifiedSince(p) };
  }

  const stamp = ms => {
    const d = new Date(ms), day = d.toLocaleString("ru-RU", { day: "numeric", month: "short", timeZone: TZ }).replace(/\./g, "").trim();
    return day + " " + d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ });
  };

  app.get("/api/presets", async (req, reply) => { reply.header("Cache-Control", "no-store"); return { presets: briefs(), current: current() }; });

  /* one preset with its items (open to everybody, like the list): the video window shows it on the viewer's own screen without applying it for anybody */
  app.get("/api/presets/:id", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { id } = req.params, d = idOk(id, ID) && getDoc("presets", id);
    if (!d) return reply.code(404).send({ error: "not_found" });
    return { ...brief(id, d), items: Object.fromEntries(Object.entries(d.items).map(([k, v]) => [k, itemOut(v)])) };
  });

  /* The pictures of the models a preset (or the scene as it is now) uses: «<name>/<library folders>/<model>.png» + список.csv with how many of each stand there.
     One picture per model however many times it stands; a model deleted from the library gets a line at the end of the list and no picture.
     Open to everybody (the thumbnails already are); the archive itself is server/picked.js's createArchive. */
  async function sendModelsZip(req, reply, name, itemsDoc) {
    reply.header("Cache-Control", "no-store");
    const count = new Map();
    for (const d of Object.values(itemsDoc)) if (d && d.type === "model" && typeof d.model === "string") count.set(d.model, (count.get(d.model) || 0) + 1);
    if (!count.size) return reply.code(409).send({ error: "nothing_in_preset" });
    const rows = archive.rowsFor([...count].map(([id, n]) => [id, { n }]));
    const gone = [...count].filter(([id]) => !getDoc("models", id));
    const spec = { root: name, header: ["Папка", "№", "Название", "Файл", "Количество", "Габариты Ш×Г×В, мм"],
      cells: (r, file) => [r.folder, Number.isInteger(r.doc.num) ? r.doc.num : "", r.name, file, r.n, Array.isArray(r.doc.dims) && r.doc.dims.length === 3 ? r.doc.dims.join("×") : ""],
      tail: gone.map(([, n]) => ["", "", "модель удалена из библиотеки", "", n, ""]) };
    const now = bangkok(Date.now()), file = "modeli-" + dayIso(now) + ".zip", pretty = safeName(name) + " " + dayIso(now) + ".zip";
    let zip;
    try { zip = await archive.build(rows, spec, now, req.log); }
    catch (e) { if (e.code === "too_large") return reply.code(413).send({ error: "too_large" }); throw e; }
    return reply.header("Content-Type", "application/zip")
      .header("Content-Disposition", "attachment; filename=\"" + file + "\"; filename*=UTF-8''" + encodeURIComponent(pretty))
      .send(zip);
  }
  /* declared before the :id route; "current" is the scene as it is now */
  app.get("/api/presets/current/models.zip", async (req, reply) => sendModelsZip(req, reply, "Текущая расстановка", collection("items")));
  app.get("/api/presets/:id/models.zip", async (req, reply) => {
    const { id } = req.params, d = idOk(id, ID) && getDoc("presets", id);
    if (!d) return reply.code(404).send({ error: "not_found" });
    return sendModelsZip(req, reply, d.name, d.items);
  });

  app.post("/api/presets", async (req, reply) => {
    if (forbid(req, reply)) return;
    const b = isObj(req.body) ? req.body : {}, name = clean(b.name, NAME_MAX + 1);
    if (!name || name.length > NAME_MAX) return reply.code(400).send({ error: "invalid" });
    const r = db.transaction(() => {
      const all = briefs().filter(p => !p.auto);
      if (all.length >= MAX_PRESETS) return { code: 409, error: "too_many_presets" };
      if (all.some(p => norm(p.name) === norm(name))) return { code: 409, error: "name_taken" };
      const items = collection("items"), now = Date.now(), id = newId();
      const doc = { name, items, count: Object.keys(items).length, by: uidOf(req), byName: nameOfEditor(req), at: now, updatedAt: now };
      putDoc("presets", id, doc);
      return { id, preset: brief(id, doc) };
    })();
    if (r.error) return reply.code(r.code).send({ error: r.error });
    broadcast({ t: "preset.added", id: r.id, preset: r.preset });
    return { ok: true, id: r.id, preset: r.preset };
  });

  /* {name?} renames, {overwrite: true} replaces the preset's items with the scene's current ones (both allowed together) */
  app.patch("/api/presets/:id", async (req, reply) => {
    if (forbid(req, reply)) return;
    const { id } = req.params, b = isObj(req.body) ? req.body : {};
    if (!idOk(id, ID)) return reply.code(404).send({ error: "not_found" });
    const hasName = b.name !== undefined, over = b.overwrite === true;
    if (b.overwrite !== undefined && typeof b.overwrite !== "boolean") return reply.code(400).send({ error: "invalid" });
    if (!hasName && !over) return reply.code(400).send({ error: "invalid" });
    let name; if (hasName) { name = clean(b.name, NAME_MAX + 1); if (!name || name.length > NAME_MAX) return reply.code(400).send({ error: "invalid" }); }
    const r = db.transaction(() => {
      const d = getDoc("presets", id); if (!d) return { code: 404, error: "not_found" };
      if (d.auto) return { code: 409, error: "auto_preset" };   // an automatic save is a safety copy: it is applied or deleted, not edited
      if (hasName && briefs().some(p => p.id !== id && !p.auto && norm(p.name) === norm(name))) return { code: 409, error: "name_taken" };
      const now = Date.now(), next = { ...d, updatedAt: now };
      if (hasName) next.name = name;
      if (over) { const items = collection("items"); Object.assign(next, { items, count: Object.keys(items).length, by: uidOf(req), byName: nameOfEditor(req), at: now }); }
      putDoc("presets", id, next);
      return { preset: brief(id, next) };
    })();
    if (r.error) return reply.code(r.code).send({ error: r.error });
    broadcast({ t: "preset.updated", id, preset: r.preset });
    return { ok: true, preset: r.preset };
  });

  app.delete("/api/presets/:id", async (req, reply) => {
    if (forbid(req, reply)) return;
    const { id } = req.params;
    if (!idOk(id, ID) || !getDoc("presets", id)) return reply.code(404).send({ error: "not_found" });
    db.transaction(() => { del("presets", id); const c = getDoc("meta", "preset-current"); if (c && c.id === id) del("meta", "preset-current"); })();
    broadcast({ t: "preset.deleted", id });
    return { ok: true };
  });

  app.post("/api/presets/:id/apply", async (req, reply) => {
    if (forbid(req, reply)) return;
    const { id } = req.params;
    if (!idOk(id, ID)) return reply.code(404).send({ error: "not_found" });
    const by = uidOf(req), byName = nameOfEditor(req);
    const out = db.transaction(() => {
      const p = getDoc("presets", id); if (!p) return { code: 404, error: "not_found" };
      const added = [], removed = [], now = Date.now();
      const before = collection("items");
      /* the way back: what is on the scene now, unless the scene is empty (nothing to lose, and an empty copy would only push a real one out of the last five) */
      if (Object.keys(before).length) {
        const aid = newId(), name = "Перед применением «" + p.name + "» · " + stamp(now);
        const doc = { name, items: before, count: Object.keys(before).length, by, byName, at: now, updatedAt: now, auto: true };
        putDoc("presets", aid, doc); added.push(brief(aid, doc));
        const autos = briefs().filter(x => x.auto).sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
        for (const old of autos.slice(AUTO_KEEP)) { del("presets", old.id); removed.push(old.id); }
      }
      let skipped = 0; const next = {};
      for (const [iid, d] of Object.entries(p.items)) {
        if (d.type === "model" && !getDoc("models", d.model)) { skipped++; continue; }
        if (Object.keys(next).length >= MAX_ITEMS) { skipped++; continue; }
        next[iid] = d;
      }
      db.prepare("DELETE FROM docs WHERE coll = 'items'").run();
      for (const [iid, d] of Object.entries(next)) putDoc("items", iid, d);
      const cur = { id, at: now, by }; putDoc("meta", "preset-current", cur);
      return { applied: Object.keys(next).length, skipped, next, cur, added, removed, name: p.name, autoId: added.length ? added[0].id : null };
    })();
    if (out.error) return reply.code(out.code).send({ error: out.error });
    for (const aid of out.removed) broadcast({ t: "preset.deleted", id: aid });
    for (const a of out.added) broadcast({ t: "preset.added", id: a.id, preset: a });
    /* the items are sent as the state endpoint reads them (itemOut); the client replaces its scene in place */
    broadcast({ t: "items.replaced", items: Object.fromEntries(Object.entries(out.next).map(([k, d]) => [k, itemOut(d)])), preset: { id, name: out.name, at: out.cur.at, by, applied: out.applied, skipped: out.skipped } });
    return { ok: true, applied: out.applied, skipped: out.skipped, auto: out.autoId, name: out.name };
  });

  return { clear: () => { db.prepare("DELETE FROM docs WHERE coll = 'presets'").run(); del("meta", "preset-current"); } };
}
module.exports = { createPresets, MAX_PRESETS, AUTO_KEEP };
