"use strict";
/* "Выбрано": the mark on a library model, shared by everybody. A model row has picked: true and pickedAt only while it is marked.
   Setting and removing needs the edit key; the archive with the pictures of the marked models is open to every participant (the thumbnails already are).
     POST /api/models/pick {ids, picked}  -> one models.updated for all the rows that changed
     GET  /api/models/picked.zip          -> «Выбранные модели/<folders>/<name>.png» + список.csv (409 nothing_picked) */
const path = require("path"), fs = require("fs");
const { zipStored } = require("./zipwrite");

const MAX_PICK = 2000, MAX_NAME = 100, BATCH = 8;
const ROOT = "Выбранные модели";
const BANGKOK_MS = 7 * 3600 * 1000;   // UTC+7 all year round

/* a Date whose UTC fields read as the Bangkok wall clock */
const bangkok = t => new Date(t + BANGKOK_MS);
const two = n => String(n).padStart(2, "0");
const dayIso = d => d.getUTCFullYear() + "-" + two(d.getUTCMonth() + 1) + "-" + two(d.getUTCDate());
const dayTimeRu = d => two(d.getUTCDate()) + "." + two(d.getUTCMonth() + 1) + "." + d.getUTCFullYear() + " " + two(d.getUTCHours()) + ":" + two(d.getUTCMinutes());

/* the row with the mark set or removed; null if it already is that way (pickedAt is the time of the first marking) */
function withPick(doc, picked, now = Date.now()) {
  if (!!doc.picked === picked) return null;
  const next = { ...doc };
  if (picked) { next.picked = true; next.pickedAt = now; } else { delete next.picked; delete next.pickedAt; }
  return next;
}

/* one name of a path as Windows accepts it, at most `max` UTF-16 units: forbidden and control characters and a final dot or space become "_" */
function safeName(raw, max = MAX_NAME) {
  let s = String(raw).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]|\p{Surrogate}/gu, "_");
  s = s.slice(0, max).replace(/[\ud800-\udbff]$/, "").replace(/[. ]+$/, m => "_".repeat(m.length));
  /* CON, NUL, COM1 ... (with any extension) cannot be unpacked on Windows */
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])\s*(\.|$)/i.test(s)) s = "_" + s.slice(0, max - 1);
  return s || "_";
}

/* a cell Excel would read as a formula gets an apostrophe in front */
const csvCell = v => { let s = String(v); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = "'" + s; return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

/* The archive of model pictures, shared by every route that offers one (the marked models, a preset, the current scene): the pictures of the given models in the
   folders of the library under a root folder, plus список.csv. rows: [{id, doc, chain, folder, name, ...}] already sorted; spec: {root, header, cells(row, file) -> [..], tail: [[..]]}. */
function createArchive({ UPLOADS, collection }) {
  const chainOf = (id, folders) => { const c = []; for (let f = id; f && folders[f] && c.length < 10; f = folders[f].parent) c.unshift(String(folders[f].name)); return c; };

  /* the preview as a PNG on white; null when there is none or it cannot be read. The file is read here, not by sharp: a redrawn preview keeps its name. */
  async function picture(doc, log) {
    if (!doc.thumb) return null;
    try { return await require("sharp")(await fs.promises.readFile(path.join(UPLOADS, path.basename(doc.thumb)))).flatten({ background: "#ffffff" }).png().toBuffer(); }
    catch (e) { log.warn("models.zip: the preview " + path.basename(doc.thumb) + " cannot be read: " + (e && e.code || "bad image")); return null; }
  }

  /* [[id, extra fields]] -> rows of the list: only models that exist, by folder path, then by name */
  function rowsFor(entries) {
    const folders = collection("folders"), models = collection("models");
    const ru = (a, b) => a.localeCompare(b, "ru");
    return entries.filter(([id]) => models[id])
      .map(([id, extra]) => { const d = models[id], chain = chainOf(d.folder, folders); return { id, doc: d, chain, folder: chain.join("/"), name: String(d.name || "Модель"), ...extra }; })
      .sort((a, b) => ru(a.folder, b.folder) || ru(a.name, b.name) || (a.doc.at || 0) - (b.doc.at || 0) || ru(a.id, b.id));
  }

  async function build(rows, spec, now, log) {
    const root = safeName(spec.root);
    const dirs = rows.map(r => [root, ...r.chain.map(n => safeName(n))].join("/"));
    /* Windows ignores case, so two names that differ only in case are the same name; a folder takes its name too */
    const taken = new Set();
    for (const d of dirs) { const parts = d.split("/"); for (let i = 1; i <= parts.length; i++) taken.add(parts.slice(0, i).join("/").toLowerCase()); }
    const pictures = [];
    for (let i = 0; i < rows.length; i += BATCH) pictures.push(...await Promise.all(rows.slice(i, i + BATCH).map(r => picture(r.doc, log))));
    const entries = [], lines = [spec.header];
    rows.forEach((r, i) => {
      let file = "нет превью";
      if (pictures[i]) {
        for (let n = 1; ; n++) {
          const suffix = (n > 1 ? " (" + n + ")" : "") + ".png";
          file = safeName(r.name, MAX_NAME - suffix.length) + suffix;
          if (!taken.has((dirs[i] + "/" + file).toLowerCase())) break;
        }
        taken.add((dirs[i] + "/" + file).toLowerCase());
        entries.push({ name: dirs[i] + "/" + file, data: pictures[i] });
      }
      lines.push(spec.cells(r, file));
    });
    for (const t of spec.tail || []) lines.push(t);
    const csv = "\ufeff" + lines.map(l => l.map(csvCell).join(";")).join("\r\n") + "\r\n";
    entries.push({ name: "список.csv", data: Buffer.from(csv, "utf8") });
    return zipStored(entries, now);
  }
  return { rowsFor, build };
}

function createPicked({ app, UPLOADS, getDoc, putDoc, collection, transaction, broadcast, modelOut, forbidden, idOk, ID, isObj }) {
  const archive = createArchive({ UPLOADS, collection });
  app.post("/api/models/pick", async (req, reply) => {
    if (forbidden(req, reply)) return;
    const b = isObj(req.body) ? req.body : {};
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > MAX_PICK || !b.ids.every(i => idOk(i, ID)) || typeof b.picked !== "boolean") return reply.code(400).send({ error: "invalid" });
    const docs = transaction(() => {
      const out = [], now = Date.now();
      for (const id of new Set(b.ids)) {
        const d = getDoc("models", id), next = d && withPick(d, b.picked, now); if (!next) continue;
        putDoc("models", id, next); out.push({ id, doc: modelOut(next) });
      }
      return out;
    });
    if (docs.length) broadcast({ t: "models.updated", docs });
    return { ok: true, changed: docs.length, docs };
  });

  const spec = { root: ROOT, header: ["Папка", "№", "Название", "Файл", "Отмечено"],
    cells: (r, file) => [r.folder, Number.isInteger(r.doc.num) ? r.doc.num : "", r.name, file, r.doc.pickedAt ? dayTimeRu(bangkok(r.doc.pickedAt)) : ""] };
  const rowsOf = () => archive.rowsFor(Object.entries(collection("models")).filter(([, d]) => d.picked === true).map(([id]) => [id, {}]));

  /* DEPRECATED: the interface no longer offers it (the archive is built from a preset now, see server/presets.js); kept for old clients and scripts */
  app.get("/api/models/picked.zip", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const rows = rowsOf();
    if (!rows.length) return reply.code(409).send({ error: "nothing_picked" });
    const now = bangkok(Date.now()), file = "vybrannye-modeli-" + dayIso(now) + ".zip";
    let zip;
    try { zip = await archive.build(rows, spec, now, req.log); }
    catch (e) { if (e.code === "too_large") return reply.code(413).send({ error: "too_large" }); throw e; }
    return reply.header("Content-Type", "application/zip")
      .header("Content-Disposition", "attachment; filename=\"" + file + "\"; filename*=UTF-8''" + encodeURIComponent(file))
      .send(zip);
  });
}

module.exports = { createPicked, createArchive, withPick, safeName, csvCell, bangkok, dayIso, MAX_PICK };
