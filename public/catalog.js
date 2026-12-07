/* The model catalog page (/catalog): tree of folders, grid of cards, a big 3D view of the chosen model. View only - except the "Выбрано" mark, which an editor
   (the key kept by sync.js, ?k= works here too) changes through the same POST /api/models/pick the villa page uses. No house, no scene. A visitor without the
   editor's key opens no websocket at all; an editor's page connects as a "catalog" peer (the "Здесь" list says "в каталоге", no avatar) only to hand a model or a
   colour over to somebody walking the villa ("Передать", handoff.js). Loading and showing a model is modelview.js, shared with the villa page. */
(() => {
"use strict";
const $ = id => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) { if (v === null || v === undefined) continue; if (k === "text") e.textContent = v; else e.setAttribute(k, v); } e.append(...kids.filter(Boolean)); return e; };
const MV = window.ModelView, ls = k => { try { return localStorage.getItem(Env.ls(k)); } catch { return null; } }, lsSet = (k, v) => { try { localStorage.setItem(Env.ls(k), v); } catch {} };
const ru = (a, b) => String(a).localeCompare(String(b), "ru");

const models = new Map(), folders = new Map();
let edit = false, folder = null, query = "", sortBy = "new", pickOnly = false, cur = null, mv = null, shown = null, loadedOnce = false, bg = ls("villa.catbg") === "gray" ? "gray" : "white";
$("sort").value = ["new", "name", "num"].includes(ls("villa.catsort")) ? ls("villa.catsort") : "new"; sortBy = $("sort").value;

/* ---------------- folders ---------------- */
const folderOf = m => folders.has(m.folder) ? m.folder : null;
const kids = id => [...folders.entries()].filter(([, f]) => (f.parent || null) === id).sort((a, b) => ((a[1].order || 0) - (b[1].order || 0)) || ru(a[1].name, b[1].name)).map(([k]) => k);
const subtree = id => { const out = [id]; for (let i = 0; i < out.length; i++) out.push(...kids(out[i])); return out; };
const chain = id => { const c = []; for (let f = id; f && folders.has(f) && c.length < 10; f = folders.get(f).parent) c.unshift(f); return c; };
const pathOf = id => id ? chain(id).map(f => folders.get(f).name).join(" › ") : _t("Все модели");
const count = id => { if (id === "all") return models.size; const set = new Set(subtree(id)); let n = 0; for (const m of models.values()) if (set.has(folderOf(m))) n++; return n; };
const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return n + " " + (I18n.lang !== "ru" ? (n === 1 ? a : c) : (m > 10 && m < 20) ? c : k === 1 ? a : (k >= 2 && k <= 4) ? b : c); };

/* ---------------- the list ---------------- */
const searching = () => !!query.trim() || pickOnly;
function visible() {
  const set = !searching() && folder ? new Set(subtree(folder)) : null;
  const list = [...models.entries()].filter(([, m]) => MV.matches(m, query) && (!pickOnly || m.picked) && (!set || set.has(folderOf(m))));
  const byNum = (a, b) => (a[1].num ?? 1e9) - (b[1].num ?? 1e9) || (a[1].at || 0) - (b[1].at || 0);
  list.sort(sortBy === "name" ? (a, b) => ru(a[1].name, b[1].name) || byNum(a, b)
    : sortBy === "num" ? (a, b) => ru(pathOf(folderOf(a[1])), pathOf(folderOf(b[1]))) || byNum(a, b)
    : (a, b) => (b[1].at || 0) - (a[1].at || 0));
  return list.map(([id]) => id);
}
let list = [];

function renderTree() {
  const t = $("tree"); t.textContent = ""; t.append(el("span", { class: "label", text: _t("Папки") }));
  const node = (id, label, depth, n) => {
    const key = id || "all", b = el("button", { class: "tn", "aria-current": String((folder || "all") === key && !searching()), "data-folder": key, style: "padding-left:" + (6 + depth * 14) + "px" }, el("span", { class: "nm", text: label }), el("span", { class: "ct mono", text: String(n) }));
    b.onclick = () => { folder = id; query = ""; $("q").value = ""; pickOnly = false; document.body.classList.remove("tree-open"); $("bTree").setAttribute("aria-expanded", "false"); render(); };
    t.append(b);
  };
  node(null, _t("Все модели"), 0, count("all"));
  const walk = (parent, depth) => { for (const id of kids(parent)) { node(id, folders.get(id).name, depth, count(id)); walk(id, depth + 1); } };
  walk(null, 1);
}

function card(id) {
  const m = models.get(id), thumb = el("div", { class: "thumb" }), src = MV.thumbSrc(m);
  if (src) { const im = el("img", { alt: "", width: "256", height: "256", loading: "lazy", decoding: "async", src }); im.onerror = () => { im.replaceWith(el("div", { class: "ph", text: _t("Нет превью") })); }; thumb.append(im); } else thumb.append(el("div", { class: "ph", text: _t("Нет превью") }));
  if (MV.numText(m)) thumb.append(el("span", { class: "cnum mono", text: MV.numText(m), title: _t("Номер модели в папке") }));
  const showPath = searching() || !folder || folderOf(m) !== folder;
  const hb = Handoff.button(() => ({ kind: "model", model: id }), { text: _t("Передать") }), ho = el("div", { class: "ho-row" }, hb);
  const b = el("button", { title: _t("Открыть"), "data-id": id, "aria-pressed": String(cur === id) }, thumb, el("b", { class: "cn", text: m.name || _t("Модель") }), el("span", { class: "mono cd", text: MV.fmtDims(m.dims) }), showPath ? el("span", { class: "cp", text: pathOf(folderOf(m)), title: pathOf(folderOf(m)) }) : null);
  b.onclick = () => select(id);
  return el("div", { class: "card" + (m.picked ? " picked" : "") + (cur === id ? " cur" : ""), "data-id": id }, b, ho, m.picked ? el("span", { class: "ok", role: "img", "aria-label": _t("Выбрано"), title: _t("Выбрано"), text: "✓" }) : null);
}

function renderGrid() {
  list = visible(); const g = $("grid"); g.textContent = "";
  for (const id of list) g.append(card(id));
  $("note").textContent = pickOnly ? _t("Только выбранные, по всем папкам · ") + plural(list.length, _t("модель"), _t("модели"), _t("моделей"))
    : query.trim() ? _t("Поиск по всем папкам · ") + plural(list.length, _t("модель"), _t("модели"), _t("моделей"))
    : pathOf(folder) + " · " + plural(list.length, _t("модель"), _t("модели"), _t("моделей"));
  if (!list.length) g.append(el("div", { class: "empty", text: !models.size ? _t("В библиотеке пока нет моделей.") : searching() ? (pickOnly && !query.trim() ? _t("Ничего не выбрано.") : _t("Ничего не найдено.")) : _t("В этой папке пока пусто.") }));
}
function renderBar() {
  $("bPick").setAttribute("aria-pressed", String(pickOnly)); $("bZip").textContent = zipBusy ? _t("Готовлю архив…") : _t("Скачать картинки"); $("bZip").disabled = zipBusy; $("presetSel").disabled = zipBusy;
}
function render() { renderTree(); renderGrid(); renderBar(); }

/* ---------------- the chosen model ---------------- */
const NS = "pv-" ; void NS;
function select(id) {
  if (!models.has(id)) return;
  cur = id; history.replaceState(null, "", "#" + id);
  $("main").classList.add("open"); $("detail").hidden = false;
  if (!mv) { mv = MV.mount($("view"), null, { canvasClass: "cv" }); applyBg(); }
  const m = models.get(id); shown = id;
  mv.show(() => MV.loadFresh(m)).then(() => { if (shown === id) fillMeta(); });
  fillDetail();
  document.querySelectorAll("#grid .card").forEach(c => { const on = c.dataset.id === id; c.classList.toggle("cur", on); c.firstChild.setAttribute("aria-pressed", String(on)); });
  if (colorMode) setColorMode(false);
  const c = document.querySelector('#grid .card[data-id="' + id + '"]'); if (c && c.scrollIntoView) c.scrollIntoView({ block: "nearest" });
}
function closeDetail() {
  cur = null; shown = null; history.replaceState(null, "", location.pathname + location.search);
  $("main").classList.remove("open"); $("detail").hidden = true;
  if (mv) { mv.dispose(); mv = null; $("view").textContent = ""; }
  document.querySelectorAll("#grid .card.cur").forEach(c => { c.classList.remove("cur"); c.firstChild.setAttribute("aria-pressed", "false"); });
}
function fillDetail() {
  const m = models.get(cur); if (!m) return;
  $("dTitle").textContent = m.name || _t("Модель");
  const rows = [["№", MV.numText(m) || "—"], [_t("Папка"), pathOf(folderOf(m))], [_t("Габариты Ш×Г×В"), MV.fmtDims(m.dims)], [_t("Файл"), MV.fmtSize(MV.servedSize(m))]];
  const dl = $("dMeta"); dl.textContent = "";
  rows.forEach(([k, v], i) => dl.append(el("dt", { text: k }), el("dd", { class: i === 0 || i === 2 ? "mono" : "", text: v })));
  $("pickBox").checked = !!m.picked; $("pickRow").hidden = !edit; $("pickLine").hidden = edit || !m.picked;
  const dh = $("hoDetail"); dh.textContent = ""; dh.append(Handoff.button(() => cur && { kind: "model", model: cur }, { text: _t("Передать модель"), cls: "big" })); dh.hidden = false;
  const k = list.indexOf(cur); $("bPrev").disabled = k <= 0; $("bNext").disabled = k < 0 || k >= list.length - 1;
}
/* the real size of a model that has no stored one (never had a preview): measured from the loaded object */
function fillMeta() { const m = models.get(cur); if (!m || m.dims || !mv || !mv.st) return; const dd = $("dMeta").querySelectorAll("dd")[2]; if (dd) dd.textContent = MV.fmtDims(MV.mmOf(mv.st.size)); }
function applyBg() { $("bgWhite").setAttribute("aria-pressed", String(bg === "white")); $("bgGray").setAttribute("aria-pressed", String(bg === "gray")); if (mv) mv.setBackground(bg === "gray" ? "#8d8d8d" : "#ffffff"); const v = $("view"); v.style.background = bg === "gray" ? "#8d8d8d" : "#ffffff"; }
function step(d) { const k = list.indexOf(cur), n = list[k + d]; if (k >= 0 && n) select(n); }
$("bPrev").onclick = () => step(-1); $("bNext").onclick = () => step(1);
$("dClose").onclick = closeDetail;
$("bReset").onclick = () => mv && mv.resetView();
$("bgWhite").onclick = () => { bg = "white"; lsSet("villa.catbg", bg); applyBg(); };
$("bgGray").onclick = () => { bg = "gray"; lsSet("villa.catbg", bg); applyBg(); };
$("pickBox").onchange = async () => {
  const id = cur, box = $("pickBox"), want = box.checked; box.disabled = true;
  try { const r = await Sync.pickModels([id], want); for (const { id: i, doc } of (r && r.docs) || []) if (models.has(i)) models.set(i, doc); $("dMsg").textContent = ""; }
  catch (e) { box.checked = !want; $("dMsg").textContent = e && e.code === "forbidden" ? _t("Менять отметку может только редактор.") : _t("Не удалось изменить отметку."); }
  box.disabled = false; if (models.has(id)) { const m = models.get(id); box.checked = !!m.picked; } renderGrid(); renderBar(); if (cur) fillDetail();
};

/* ---------------- handing over: the colour section ---------------- */
let colorMode = false, cpick = null, cvColor = "#c4a97a", cvFinish = null;
function paintColor() { $("cvSw").style.background = cvColor; $("cvHex").textContent = cvColor.toUpperCase(); const f = Picker.FINISHES.find(x => x[0] === cvFinish); $("cvFin").textContent = _t("Фактура: ") + (cvFinish ? f[1].toLowerCase() : _t("как есть")); }
function setColorMode(on) {
  colorMode = !!on && (edit || Sync.canEdit); $("bColor").setAttribute("aria-pressed", String(colorMode));
  $("colorView").hidden = !colorMode; $("grid").hidden = colorMode; $("note").hidden = colorMode;
  if (colorMode) {
    if (cur) closeDetail();
    if (!cpick) { cpick = Picker.create({ color: cvColor, finish: cvFinish, showFinish: true, onInput: h => { cvColor = h; paintColor(); }, onChange: ({ color, finish }) => { cvColor = color; cvFinish = finish; paintColor(); } }); $("cvPick").append(cpick.el); }
    paintColor();
  }
}
$("bColor").onclick = () => setColorMode(!colorMode);
$("bSendColor").onclick = async () => { const r = await Handoff.send({ kind: "color", color: cvColor, finish: cvFinish }); if (r && r.delivered) Picker.addRecent(cvColor); };
Handoff.say = m => { const e = $("hoMsg"); e.textContent = m; clearTimeout(Handoff.t); Handoff.t = setTimeout(() => { e.textContent = ""; }, 6000); };
Handoff.btns.add($("bSendColor"));
if (Sync.key()) { $("hoSlot").append(Handoff.mountSelect()); Sync.page = "catalog"; Sync.connect(); Sync.on("welcome", () => { $("bColor").hidden = !Sync.canEdit; if (!Sync.canEdit && colorMode) setColorMode(false); }); }

/* ---------------- toolbar ---------------- */
$("q").oninput = e => { query = e.target.value; renderTree(); renderGrid(); if (cur) fillDetail(); };
$("sort").onchange = e => { sortBy = e.target.value; lsSet("villa.catsort", sortBy); renderGrid(); if (cur) fillDetail(); };
$("bPick").onclick = () => { pickOnly = !pickOnly; render(); if (cur) fillDetail(); };
$("bTree").onclick = () => { const o = document.body.classList.toggle("tree-open"); $("bTree").setAttribute("aria-expanded", String(o)); };
let zipBusy = false;
$("bZip").onclick = async () => {
  if (zipBusy) return; zipBusy = true; $("err").hidden = true; renderBar();
  try { const { blob, name } = await Sync.modelsZip($("presetSel").value || "current"), url = URL.createObjectURL(blob), a = el("a", { href: url, download: name, hidden: "" }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
  catch (e) { $("err").textContent = e.code === "nothing_in_preset" ? _t("В этой расстановке нет моделей из библиотеки.") : e.code === "not_found" ? _t("Этого варианта уже нет, список обновлён.") : e.code === "too_large" ? _t("Архив слишком большой для скачивания.") : _t("Не удалось скачать, попробуйте ещё раз"); $("err").hidden = false; }
  zipBusy = false; renderBar();
  if ($("err").textContent.startsWith(_t("Этого варианта уже нет, список обновлён."))) loadPresets();
};
/* the variants of the layouts (open list): the picture archive is built from the one chosen here; the automatic copies are not offered */
async function loadPresets() {
  try {
    const keep = $("presetSel").value, { presets } = await Sync.presets(), sel = $("presetSel");
    sel.textContent = ""; sel.append(el("option", { value: "current", text: _t("Текущая расстановка") }));
    for (const p of presets.filter(p => !p.auto)) sel.append(el("option", { value: p.id, text: p.name }));
    if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
  } catch (e) { console.warn("presets", e); }
}
loadPresets();
document.addEventListener("visibilitychange", () => { if (!document.hidden) loadPresets(); });
$("bRefresh").addEventListener("click", loadPresets);
addEventListener("keydown", e => {
  if (e.target.closest && e.target.closest("input,select,textarea")) { if (e.key === "Escape" && e.target.id === "q") { e.target.value = ""; query = ""; renderTree(); renderGrid(); } return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "ArrowRight") { e.preventDefault(); step(1); } else if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); }
  else if (e.key === "Escape" && cur) closeDetail();
});

/* ---------------- data ---------------- */
async function load(manual) {
  if (manual) $("bRefresh").disabled = true;
  try {
    const d = await Sync.catalog(); $("err").hidden = true;
    models.clear(); folders.clear();
    for (const [id, m] of Object.entries(d.models || {})) if (m && typeof m.file === "string") models.set(id, m);
    for (const [id, f] of Object.entries(d.folders || {})) if (f && typeof f.name === "string") folders.set(id, f);
    edit = !!d.edit; if (folder && !folders.has(folder)) folder = null;
    render();
    if (cur) { if (models.has(cur)) { const sameFile = shown === cur; fillDetail(); if (!sameFile) select(cur); } else closeDetail(); }
    else if (!loadedOnce) { const h = decodeURIComponent(location.hash.slice(1)); if (h && models.has(h)) select(h); }
    loadedOnce = true;
  } catch (e) { console.warn(e); $("err").textContent = _t("Не удалось загрузить список."); $("err").hidden = false; }
  $("bRefresh").disabled = false;
}
$("bRefresh").onclick = () => load(true);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && loadedOnce) load(false); });
load(false);
/* test hook (read only) */
window.__catalog = () => ({ cur, folder, query, models: models.size, list: list.slice(), edit, viewer: !!(mv && mv.obj) });
})();
