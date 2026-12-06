/* "Передать": the sender's side of handing a colour / a model / a texture to another editor (the villa page and /catalog share it). Needs Sync.
   Who can receive: editors that have the villa open (Sync.peers(): edit && page "villa"), grouped by uid, never this very tab. Yourself in another tab counts.
   The choice is kept per browser (the receiver's uid); with exactly one candidate it is chosen by itself. Nothing is stored on the server. */
(() => {
"use strict";
const KEY = "villa.handoffTo";
const get = () => { try { return localStorage.getItem(Env.ls(KEY)) || ""; } catch { return ""; } };
const set = v => { try { localStorage.setItem(Env.ls(KEY), v); } catch {} };
const H = { say: m => console.log(m), sel: new Set(), btns: new Set() };

/* [{uid, name, color, tabs, self}] - the editors who can take a handover right now */
H.candidates = () => {
  const by = new Map(), me = Sync.profile.uid;
  for (const p of Sync.peers()) {
    if (!p.edit || p.page !== "villa" || p.sameTab || !p.uid) continue;
    const c = by.get(p.uid) || { uid: p.uid, name: p.name || "Гость", color: p.color, tabs: 0, self: p.uid === me };
    c.tabs++; by.set(p.uid, c);
  }
  return [...by.values()].sort((a, b) => (b.self ? 1 : 0) - (a.self ? 1 : 0) || String(a.name).localeCompare(String(b.name), "ru"));
};
const label = c => c.self ? "Я — в другой вкладке" + (c.tabs > 1 ? " (" + c.tabs + ")" : "") : c.name + (c.tabs > 1 ? " (" + c.tabs + " вкладки)" : "");
/* the uid to send to: the remembered one if still here, else the only candidate, else null */
H.current = () => {
  const list = H.candidates(), want = get();
  if (want && list.some(c => c.uid === want)) return want;
  return list.length === 1 ? list[0].uid : null;
};
H.currentName = () => { const u = H.current(), c = H.candidates().find(c => c.uid === u); return c ? (c.self ? "себе в другую вкладку" : c.name) : ""; };
H.ready = () => !!(Sync.canEdit && Sync.online && H.current());
H.why = () => !Sync.canEdit ? "Передавать может только редактор" : !Sync.online ? "Нет связи с сервером"
  : !H.candidates().length ? "Никого нет в сети: передавать некому — получатель должен открыть виллу с ключом редактора" : "Выберите, кому передавать";

H.refresh = () => {
  for (const b of [...H.btns]) { if (!b.isConnected) { H.btns.delete(b); continue; } const ok = H.ready(); b.hidden = !Sync.canEdit; b.disabled = !ok; b.title = ok ? "Передать: " + H.currentName() : H.why(); }
  for (const s of [...H.sel]) { if (!s.box.isConnected) { H.sel.delete(s); continue; } s.box.hidden = !Sync.canEdit; fill(s); }
};
function fill(s) {
  const list = H.candidates(), cur = H.current(), sel = s.select;
  sel.textContent = "";
  if (!list.length) { const o = document.createElement("option"); o.value = ""; o.textContent = "никого в сети"; sel.append(o); sel.disabled = true; sel.title = H.why(); return; }
  sel.disabled = false; sel.title = "Кому передавать";
  if (list.length > 1 && !cur) { const o = document.createElement("option"); o.value = ""; o.textContent = "выберите…"; sel.append(o); }
  for (const c of list) { const o = document.createElement("option"); o.value = c.uid; o.textContent = label(c); sel.append(o); }
  sel.value = cur || "";
}
/* "Передавать: [имя ▾]" - returns the element to put somewhere; hidden for a viewer */
H.mountSelect = () => {
  const box = document.createElement("label"); box.className = "ho-sel";
  const t = document.createElement("span"); t.textContent = "Передавать:";
  const select = document.createElement("select"); select.setAttribute("aria-label", "Кому передавать");
  select.onchange = () => { if (select.value) { set(select.value); } H.refresh(); };
  box.append(t, select); const s = { box, select }; H.sel.add(s); fill(s); box.hidden = !Sync.canEdit;
  return box;
};
/* a "Передать" button; payload() -> {kind, ...fields} is asked at the click */
H.button = (payload, opts = {}) => {
  const b = document.createElement("button"); b.type = "button"; b.className = "ho-btn" + (opts.cls ? " " + opts.cls : ""); b.textContent = opts.text || "Передать";
  b.onclick = async e => { e.stopPropagation(); e.preventDefault(); const p = payload(); if (p) H.send(p); };
  H.btns.add(b); b.hidden = !Sync.canEdit; b.disabled = !H.ready(); b.title = b.disabled ? H.why() : "Передать: " + H.currentName();
  return b;
};
/* p: {kind, color, finish | model | tex}. Tells the outcome through H.say */
H.send = async p => {
  const to = H.current(); if (!to) { H.say(H.why()); return null; }
  const name = H.currentName(), { kind, ...rest } = p;
  try {
    const r = await Sync.handoff(to, kind, rest);
    H.say(r.delivered ? "Передано: " + name + (r.delivered > 1 ? " (открыто вкладок: " + r.delivered + ")" : "") : "Получатель не в сети: передача не доставлена");
    return r;
  } catch (e) { H.say(e.code === "forbidden" ? "Передавать может только редактор" : e.code === "offline" ? "Нет связи с сервером" : e.code === "timeout" ? "Сервер не ответил, передача не подтверждена" : "Сервер не принял передачу"); return null; }
};
Sync.on("peers", () => H.refresh()); Sync.on("welcome", () => H.refresh()); Sync.on("status", () => H.refresh());
window.Handoff = H;
})();
