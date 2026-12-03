"use strict";
/* The number of a model inside its folder (`num`, an integer >= 1, stored in the model's document). It is stored, not counted on the fly: a number
   given to somebody ("model 12 in Sinks") must point to the same model tomorrow. Deleting a model leaves a gap and renumbers nobody.
   The root (no folder) is a folder of its own. Only the server assigns numbers, in the same synchronous step / transaction that writes the model,
   so two uploads into one folder cannot get the same number.
     new model (upload, zip, copy)     -> the folder's counter + 1            (replacing a file keeps the number: the row is the same)
     moved to another folder           -> the end of the target folder, a batch in the order of its numbers in the old folder
     start-up                          -> models without num are numbered by upload time (`at`) inside each folder; a no-op once all have one
   A number is never handed out twice: every folder (and the root) has a counter that only grows, docs(meta, "modelnum:<folder id | root>") = {n}.
   It is the last number given, raised to the folder's largest number whenever that is higher (so a database from before the counters starts at its
   current maximum), which means deleting the model with the biggest number does not free it. A deleted folder's counter goes with it. */
function createModelNum({ collection, getDoc, putDoc, transaction, del }) {
  const same = (a, b) => (a || null) === (b || null);
  const maxIn = (folder, docs = Object.values(collection("models"))) => docs.reduce((m, d) => same(d.folder, folder) && Number.isInteger(d.num) && d.num > m ? d.num : m, 0);
  const key = folder => "modelnum:" + (folder || "root");
  const counter = folder => { const c = getDoc("meta", key(folder)); return c && Number.isInteger(c.n) ? c.n : 0; };
  /* the last number given in the folder, never below its largest existing number; the caller writes it back (setCounter) after taking numbers */
  const top = (folder, docs) => Math.max(counter(folder), maxIn(folder, docs));
  const setCounter = (folder, n) => putDoc("meta", key(folder), { n });
  /* the caller runs this in the same synchronous step as the write of the model it numbers */
  const next = folder => { const n = top(folder) + 1; setCounter(folder, n); return n; };
  const forget = folder => { if (folder) del("meta", key(folder)); };

  /* ids -> the rows moved into `folder` (those already there are left alone): [[id, newDoc]], written. The caller announces them. */
  function moveInto(ids, folder) {
    return transaction(() => {
      const rows = [...new Set(ids)].map(id => [id, getDoc("models", id)]).filter(([, d]) => d && !same(d.folder, folder));
      rows.sort((a, b) => (Number.isInteger(a[1].num) ? a[1].num : Infinity) - (Number.isInteger(b[1].num) ? b[1].num : Infinity) || (a[1].at || 0) - (b[1].at || 0) || (a[0] < b[0] ? -1 : 1));
      let n = top(folder); const out = [];
      for (const [id, d] of rows) { const doc = { ...d, folder: folder || null, num: ++n }; putDoc("models", id, doc); out.push([id, doc]); }
      if (rows.length) setCounter(folder, n);
      return out;
    });
  }

  /* once per start: give a number to every model that has none, inside each folder by upload time (then id). Idempotent. Returns how many were numbered. */
  function seed() {
    return transaction(() => {
      const all = Object.entries(collection("models")), byFolder = new Map();
      for (const e of all) { const k = e[1].folder || null; (byFolder.get(k) || byFolder.set(k, []).get(k)).push(e); }
      let n = 0;
      for (const [folder, rows] of byFolder) {
        const todo = rows.filter(([, d]) => !(Number.isInteger(d.num) && d.num >= 1)).sort((a, b) => (a[1].at || 0) - (b[1].at || 0) || (a[0] < b[0] ? -1 : 1));
        let last = top(folder, rows.map(r => r[1]));
        for (const [id, d] of todo) { putDoc("models", id, { ...d, num: ++last }); n++; }
        if (last > counter(folder)) setCounter(folder, last);   // the first start of this version: the counter begins at the current maximum
      }
      return n;
    });
  }
  return { next, moveInto, seed, forget };
}
module.exports = { createModelNum };
