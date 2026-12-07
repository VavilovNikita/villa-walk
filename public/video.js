/* Demo video: a camera route (key points) flown over the villa with the furniture of one variant, recorded by this browser (canvas.captureStream + MediaRecorder).
   Exposes window.Video.create(hooks). The window is a floating panel (the scene stays visible: the points are taken from the live view).
   Nothing is uploaded: the file is saved through a blob: link. The route is shared (server/routes.js), the variant is shown on this screen only (app.js: variant view). */
(() => {
"use strict";

/* ---------------- the route: a path through the points, the same maths for the preview and the recording ---------------- */
const MIN_DUR = 0.5, MAX_DUR = 60, MAX_HOLD = 30;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
/* the speed is eased only where the route begins and ends, not at every point: the first segment starts slowly and the last one arrives slowly,
   the cubic keeps the speed equal to a constant-speed segment where it joins (2u^2 - u^3: slope 0 at 0 and 1 at 1) */
const easeIn = u => 2 * u * u - u * u * u, easeOut = u => 1 - easeIn(1 - u), smooth = u => u * u * (3 - 2 * u);
function ease(i, n, u) { const first = i === 0, last = i === n - 2; return first && last ? smooth(u) : first ? easeIn(u) : last ? easeOut(u) : u; }

function makeTrack(THREE, route) {
  const pts = route.points, n = pts.length, V = a => new THREE.Vector3(a[0], a[1], a[2]);
  const cp = new THREE.CatmullRomCurve3(pts.map(p => V(p.p)), false, "centripetal"), ct = new THREE.CatmullRomCurve3(pts.map(p => V(p.t)), false, "centripetal");
  const dur = i => clamp(+pts[i].dur || 4, MIN_DUR, MAX_DUR), hold = i => clamp(+pts[i].hold || 0, 0, MAX_HOLD);
  let total = 0; for (let i = 0; i < n; i++) { total += hold(i); if (i < n - 1) total += dur(i); }
  const P = new THREE.Vector3(), T = new THREE.Vector3();
  /* the state at T seconds: position, target, whether the roof shows, the index of the nearest point */
  function at(time) {
    const t = clamp(time, 0, total); let acc = 0, seg = n - 2, u = 1;
    for (let i = 0; i < n; i++) {
      if (t < acc + hold(i)) { if (i === n - 1) { seg = n - 2; u = 1; } else { seg = i; u = 0; } break; }
      acc += hold(i);
      if (i < n - 1) { if (t < acc + dur(i)) { seg = i; u = (t - acc) / dur(i); break; } acc += dur(i); }
    }
    const k = (seg + ease(seg, n, u)) / (n - 1);
    cp.getPoint(k, P); ct.getPoint(k, T);
    return { p: P, t: T, roof: u < 0.5 ? pts[seg].roof : pts[seg + 1].roof };
  }
  /* sample of the camera's way for the "through a wall" check */
  const samples = (seg, m = 20) => { const out = []; for (let j = 0; j <= m; j++) out.push(cp.getPoint((seg + ease(seg, n, j / m)) / (n - 1))); return out; };
  return { total, at, samples, n };
}

const pickMime = () => {
  if (typeof MediaRecorder === "undefined") return null;
  for (const m of ["video/mp4;codecs=avc1.640034", "video/mp4;codecs=avc1.42E01E", "video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {}
  }
  return null;
};
const extOf = mime => /mp4/.test(mime) ? "mp4" : "webm";
const fileSafe = s => String(s).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_").replace(/[. ]+$/, "_").slice(0, 80) || "_";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmtSec = s => { const m = Math.floor(s / 60); return (m ? m + _t(" мин ") : "") + (Math.round((s - m * 60) * 10) / 10) + _t(" с"); };

function create(h) {
  const { THREE, el, toast, Sync } = h, $ = id => document.getElementById(id);
  const recMime = pickMime(), canvas = h.renderer.domElement;
  const recReason = h.isTouch ? _t("Запись видео — на компьютере: на телефоне не хватит памяти для кадров такого размера, а MediaRecorder в мобильных браузерах записывает холст нестабильно. Маршрут можно посмотреть.")
    : typeof MediaRecorder === "undefined" || !canvas.captureStream || !recMime ? _t("Этот браузер не умеет записывать видео с холста с подходящим кодеком (нужен свежий Chrome, Edge или Firefox). Маршрут можно посмотреть.") : "";
  const canRecord = !recReason;

  const routes = new Map();   // id -> doc
  let cur = { id: null, name: "", fov: 60, points: [] }, dirty = false, variantId = "current", presetList = [];
  let ui = { err: "", busy: false, progress: "", info: "", warn: [], res: "1920x1080", fps: 30, roofMode: "points" }, panel = null, cancel = false, previewing = false;

  /* ---------------- data ---------------- */
  async function loadRoutes() { try { const r = await fetch(Env.url("/api/routes"), { cache: "no-store" }); if (r.ok) { routes.clear(); for (const x of (await r.json()).routes) routes.set(x.id, x); } } catch (e) { console.warn("routes", e); } }
  async function loadPresets() { try { presetList = (await Sync.presets()).presets; } catch {} }
  const api = (m, url, body) => fetch(Env.url(url), { method: m, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "x-edit-key": Sync.key(), "x-uid": Sync.profile.uid, "x-name": encodeURIComponent(Sync.profile.name || ""), ...(body === undefined ? {} : { "content-type": "application/json" }) } })
    .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || "http " + r.status); e.code = j.error || String(r.status); throw e; } return j; });
  const ERR = { forbidden: _t("Менять маршруты может только редактор."), name_taken: _t("Маршрут с таким названием уже есть."), too_many_routes: _t("Можно хранить не больше 30 маршрутов."), invalid: _t("Название 1–60 символов; точек от 2 до 50; секунды и поля камеры в допустимых пределах."), not_found: _t("Этого маршрута уже нет.") };
  const errText = e => ERR[e && e.code] || _t("Не получилось (") + ((e && e.message) || _t("ошибка")) + ").";

  Sync.on("route.added", m => { routes.set(m.id, { id: m.id, ...m.doc }); render(); });
  Sync.on("route.updated", m => { routes.set(m.id, { id: m.id, ...m.doc }); render(); });
  Sync.on("route.deleted", m => { routes.delete(m.id); if (cur.id === m.id) { cur.id = null; dirty = true; } render(); });

  /* ---------------- walls: does the camera's way between two points go through the house? ---------------- */
  const ray = new THREE.Raycaster();
  function warnings() {
    const out = [];
    if (cur.points.length < 2) return out;
    const tr = makeTrack(THREE, cur);
    for (let s = 0; s < cur.points.length - 1; s++) {
      const sm = tr.samples(s); let hit = false;
      for (let j = 0; j < sm.length - 1 && !hit; j++) {
        const d = sm[j + 1].clone().sub(sm[j]), len = d.length(); if (len < 1e-4) continue;
        ray.set(sm[j], d.normalize()); ray.far = len;
        if (ray.intersectObjects(h.solids(), false).length) hit = true;
      }
      if (hit) out.push(_t("Отрезок ") + (s + 1) + " → " + (s + 2) + _t(" проходит сквозь стену"));
    }
    return out;
  }
  let warnTimer = 0;
  const recheck = () => { clearTimeout(warnTimer); warnTimer = setTimeout(() => { try { ui.warn = warnings(); } catch (e) { ui.warn = []; } render(); }, 350); };

  /* ---------------- playing a route on the screen / into a file ---------------- */
  function saveView() { return { pos: h.camera.position.clone(), quat: h.camera.quaternion.clone(), fov: h.camera.fov, aspect: h.camera.aspect, tgt: h.orbit.target.clone(), roof: h.getRoof(), orbitOn: h.orbit.enabled }; }
  function restoreView(v) { h.camera.position.copy(v.pos); h.camera.quaternion.copy(v.quat); h.camera.fov = v.fov; h.camera.aspect = v.aspect; h.camera.updateProjectionMatrix(); h.orbit.target.copy(v.tgt); if (h.orbit.jumped) h.orbit.jumped(); h.orbit.enabled = v.orbitOn; h.setRoof(v.roof); }
  function pose(tr, time, roofMode) {
    const s = tr.at(time);
    h.camera.position.copy(s.p); h.camera.up.set(0, 1, 0); h.camera.lookAt(s.t);
    h.setRoof(roofMode === "on" ? true : roofMode === "off" ? false : s.roof);
  }
  const validRoute = () => cur.points.length >= 2;

  async function preview() {
    if (previewing || ui.busy || !validRoute()) return;
    previewing = true; cancel = false;
    const view = saveView(); h.clean(); h.suspend(true); h.hidePeers();
    h.camera.fov = cur.fov; h.camera.updateProjectionMatrix(); h.orbit.enabled = false;
    if (panel) panel.style.display = "none";
    const hint = el("div", { class: "vd-hint panel", role: "status", text: _t("Просмотр маршрута · Esc — остановить") }); document.body.append(hint);
    const stop = e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel = true; } };
    document.addEventListener("keydown", stop, true);
    const tr = makeTrack(THREE, cur), t0 = performance.now();
    try {
      await new Promise(res => {
        const step = () => {
          const T = (performance.now() - t0) / 1000;
          if (cancel || T >= tr.total) return res();
          pose(tr, T, ui.roofMode); h.frame(); h.renderer.render(h.scene, h.camera); requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    } finally {
      document.removeEventListener("keydown", stop, true); hint.remove();
      restoreView(view); h.suspend(false); previewing = false; if (panel) panel.style.display = ""; render();
    }
  }

  /* how long one frame takes here: the slowest of a few renders of the first pose, the pixels read back so the GPU has really finished */
  function renderMs(tr, roofMode) {
    const gl = h.renderer.getContext(), buf = new Uint8Array(4), ts = [];
    pose(tr, 0, roofMode);
    for (let i = 0; i < 6; i++) { const a = performance.now(); h.frame(); h.renderer.render(h.scene, h.camera); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, buf); ts.push(performance.now() - a); }
    ts.splice(0, 2); return Math.max(...ts);
  }

  /* One frame at a time with a fixed step of 1/fps in the route's time (so the motion is even), and each frame is handed to the recorder at 1/fps of real time as well:
     MediaRecorder stamps frames with the wall clock, so pacing them is what makes the file as long as the route. A machine that cannot draw a frame within 1/fps would
     stretch the file, so the frame rate is lowered first (60 -> 30 -> 24 -> 15 -> 10) to what this machine sustains, and the window says so. A hidden tab pauses the recorder
     (a pause is left out of the file's timeline) and goes on when it is visible again. */
  async function record() {
    if (ui.busy || previewing || !validRoute() || !canRecord) return;
    const [W, H] = ui.res.split("x").map(Number); let fps = +ui.fps;
    ui.busy = true; ui.err = ""; ui.info = ""; ui.progress = _t("Загружаю модели варианта…"); cancel = false; render();
    const view = saveView(), size = { pr: h.renderer.getPixelRatio(), w: canvas.width, h: canvas.height };
    let rec = null, aborted = null;
    const onHidden = () => { if (!rec) return; try { if (document.hidden && rec.state === "recording") rec.pause(); else if (!document.hidden && rec.state === "paused") rec.resume(); } catch {} };
    try {
      await h.loaded();
      h.clean(); h.suspend(true); h.hidePeers();
      h.renderer.setPixelRatio(1); h.renderer.setSize(W, H, false);
      h.camera.aspect = W / H; h.camera.fov = cur.fov; h.camera.updateProjectionMatrix(); h.orbit.enabled = false;
      const tr = makeTrack(THREE, cur), ms = renderMs(tr, ui.roofMode);
      const wanted = fps; for (const f of [fps, 60, 30, 24, 15, 10]) { if (f <= wanted && ms * 1.3 < 1000 / f) { fps = f; break; } fps = 10; }
      const dt = 1 / fps, M = Math.ceil(tr.total * fps - 1e-9) + 1;
      const stream = canvas.captureStream(0), track = stream.getVideoTracks()[0], chunks = [];
      const bps = clamp(Math.round(W * H * fps * 0.1), 2e6, 45e6);
      rec = new MediaRecorder(stream, { mimeType: recMime, videoBitsPerSecond: bps });
      rec.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onerror = e => { aborted = (e && e.error && e.error.message) || _t("ошибка записи"); cancel = true; };
      document.addEventListener("visibilitychange", onHidden);
      const stopped = new Promise(res => { rec.onstop = res; });
      pose(tr, 0, ui.roofMode); h.frame(); h.renderer.render(h.scene, h.camera); track.requestFrame();
      rec.start(1000);
      let t0 = performance.now(), paused = 0;
      for (let k = 0; k < M && !cancel; k++) {
        if (document.hidden) { const a = performance.now(); while (document.hidden && !cancel) await sleep(200); paused += performance.now() - a; }
        pose(tr, Math.min(k * dt, tr.total), ui.roofMode); h.frame(); h.renderer.render(h.scene, h.camera); track.requestFrame();
        ui.progress = _t("Кадр ") + (k + 1) + _t(" из ") + M; if (k % 3 === 0 || k === M - 1) render();
        const wait = t0 + paused + (k + 1) * dt * 1000 - performance.now();
        await sleep(Math.max(0, wait));
      }
      await sleep(Math.max(150, dt * 2000));   // the last frame reaches the encoder
      if (rec.state !== "inactive") rec.stop();
      await stopped; rec = null; document.removeEventListener("visibilitychange", onHidden);
      if (cancel && !aborted) { ui.info = _t("Запись отменена."); return null; }
      if (aborted) throw new Error(aborted);
      const blob = new Blob(chunks, { type: recMime.split(";")[0] });
      if (!blob.size) throw new Error(_t("файл получился пустым"));
      const vname = variantId === "current" ? _t("Текущая расстановка") : (presetList.find(p => p.id === variantId) || {}).name || _t("вариант");
      const name = "villa-" + fileSafe(vname) + "-" + new Date().toISOString().slice(0, 10) + "." + extOf(recMime);
      const url = URL.createObjectURL(blob), a = el("a", { href: url, download: name, hidden: "" }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 120000);
      ui.info = _t("Готово: ") + name + " (" + (blob.size / 1048576).toFixed(1) + _t(" МБ, ") + fmtSec(tr.total) + ", " + fps + _t(" к/с, ") + extOf(recMime).toUpperCase() + ")." + (fps !== wanted ? _t(" Этот компьютер не успевает рисовать ") + wanted + _t(" к/с, записано ") + fps + "." : "");
      return { blob, mime: recMime, fps, frames: M, seconds: tr.total, name };
    } catch (e) {
      console.warn("video", e);
      ui.err = e && /memory|alloc/i.test(String(e.message || e.name)) ? _t("Не хватило памяти. Выберите меньшее разрешение или более короткий маршрут.") : _t("Не удалось записать: ") + ((e && e.message) || _t("ошибка")) + ".";
      return null;
    } finally {
      document.removeEventListener("visibilitychange", onHidden);
      try { if (rec && rec.state !== "inactive") rec.stop(); } catch {}
      h.renderer.setPixelRatio(size.pr); h.renderer.setSize(innerWidth, innerHeight - (Env.sandbox ? 26 : 0)); restoreView(view);
      h.camera.aspect = innerWidth / (innerHeight - (Env.sandbox ? 26 : 0)); h.camera.updateProjectionMatrix();
      h.suspend(false); ui.busy = false; ui.progress = ""; render();
    }
  }

  /* ---------------- points ---------------- */
  const r2 = v => Math.round(v * 100) / 100;
  function addPoint() {
    const v = h.currentView(); if (!v) return;
    if (cur.points.length >= 50) { ui.err = _t("Не больше 50 точек."); render(); return; }
    cur.points.push({ p: v.p.map(r2), t: v.t.map(r2), dur: 4, hold: 0, roof: v.roof }); changed();
  }
  function changed() { dirty = true; ui.err = ""; recheck(); render(); }
  const move = (i, d) => { const j = i + d; if (j < 0 || j >= cur.points.length) return; [cur.points[i], cur.points[j]] = [cur.points[j], cur.points[i]]; changed(); };

  async function saveRoute() {
    const name = (panel.querySelector("#vdName").value || "").trim();
    if (!name || name.length > 60) { ui.err = ERR.invalid; render(); return; }
    cur.name = name; ui.busy = true; ui.err = ""; render();
    try {
      const body = { name, points: cur.points, fov: cur.fov };
      if (cur.id) { const r = await api("PATCH", "/api/routes/" + cur.id, body); routes.set(cur.id, { id: cur.id, ...r.doc }); }
      else { const r = await api("POST", "/api/routes", body); cur.id = r.id; routes.set(r.id, { id: r.id, ...r.doc }); }
      dirty = false; ui.info = _t("Маршрут «") + name + _t("» сохранён.");
    } catch (e) { ui.err = errText(e); }
    ui.busy = false; render();
  }
  async function deleteRoute() {
    if (!cur.id) return; ui.busy = true; ui.err = ""; render();
    try { await api("DELETE", "/api/routes/" + cur.id); routes.delete(cur.id); cur = { id: null, name: "", fov: 60, points: [] }; dirty = false; ui.warn = []; }
    catch (e) { ui.err = errText(e); }
    ui.busy = false; render();
  }
  function chooseRoute(id) {
    if (!id) { cur = { id: null, name: "", fov: 60, points: [] }; dirty = false; ui.warn = []; return render(); }
    const r = routes.get(id); if (!r) return;
    cur = { id, name: r.name, fov: r.fov || 60, points: r.points.map(p => ({ p: [...p.p], t: [...p.t], dur: p.dur, hold: p.hold, roof: p.roof })) };
    dirty = false; ui.err = ""; recheck(); render();
  }

  /* ---------------- variant view ---------------- */
  async function chooseVariant(id) {
    variantId = id; ui.err = "";
    if (id === "current") { h.exitVariant(); return render(); }
    ui.busy = true; ui.info = _t("Загружаю вариант…"); render();
    try {
      const r = await fetch(Env.url("/api/presets/") + encodeURIComponent(id), { cache: "no-store" });
      if (!r.ok) throw Object.assign(new Error("http " + r.status), { code: r.status === 404 ? "not_found" : "http" });
      const d = await r.json(), res = await h.enterVariant(d);
      ui.info = _t("Вариант «") + d.name + _t("» показан только у вас: ") + res.applied + _t(" предм.") + (res.skipped ? ", " + res.skipped + _t(" пропущено — их моделей больше нет в библиотеке") : "") + ".";
    } catch (e) { ui.err = e.code === "not_found" ? _t("Этого варианта уже нет (его удалили).") : _t("Не удалось загрузить вариант."); variantId = "current"; h.exitVariant(); }
    ui.busy = false; render();
  }

  /* ---------------- the panel ---------------- */
  function close() {
    if (ui.busy || previewing) return;
    if (panel) { panel.remove(); panel = null; }
    document.body.classList.remove("video-open"); h.exitVariant(); variantId = "current";
  }
  async function open(opts) {
    if (!Sync.canEdit) return;
    if (panel) { if (opts && opts.presetId) await chooseVariant(opts.presetId), render(); return; }
    panel = el("div", { id: "videoPanel", class: "panel", role: "dialog", "aria-label": _t("Демо-видео") }); document.body.append(panel);
    document.body.classList.add("video-open");
    render(); await Promise.all([loadRoutes(), loadPresets()]); render();
    if (opts && opts.presetId) await chooseVariant(opts.presetId);
  }
  function render() {
    if (!panel) return;
    const keep = document.activeElement && document.activeElement.id, scroll = panel.scrollTop;
    panel.textContent = "";
    const b = (text, fn, cls = "", extra = {}) => el("button", { text, class: cls, on: { click: fn }, ...extra });
    const lock = ui.busy || previewing;
    panel.append(el("div", { class: "vd-head" }, el("h2", { text: _t("Демо-видео") }), b(_t("Закрыть"), close, "ghost")));
    panel.append(el("div", { class: "meta", text: _t("Пролёт камеры по вилле. Вариант показывается только у вас, общая сцена не меняется. Видео собирается в этом браузере и не загружается на сервер.") }));
    /* variant */
    const vs = el("select", { id: "vdVariant", "aria-label": _t("Вариант расстановки") }), opt = (v, t) => { const o = el("option", { value: v, text: t }); if (v === variantId) o.selected = true; return o; };
    vs.append(opt("current", _t("Текущая расстановка")));
    for (const p of presetList.filter(p => !p.auto)) vs.append(opt(p.id, p.name));
    const autos = presetList.filter(p => p.auto); if (autos.length) { const g = el("optgroup", { label: _t("Автосохранения") }); for (const p of autos) g.append(opt(p.id, p.name)); vs.append(g); }
    vs.onchange = () => chooseVariant(vs.value); vs.disabled = lock;
    panel.append(el("label", { class: "vd-row" }, el("span", { text: _t("Вариант") }), vs));
    /* route */
    const rs = el("select", { id: "vdRoute", "aria-label": _t("Маршрут") }); rs.append(el("option", { value: "", text: cur.id ? _t("Новый маршрут") : (cur.points.length ? _t("Новый маршрут (не сохранён)") : _t("Новый маршрут")) }));
    for (const r of [...routes.values()].sort((a, b) => (a.name || "").localeCompare(b.name || "", "ru"))) { const o = el("option", { value: r.id, text: r.name }); if (r.id === cur.id) o.selected = true; rs.append(o); }
    rs.onchange = () => chooseRoute(rs.value); rs.disabled = lock;
    panel.append(el("label", { class: "vd-row" }, el("span", { text: _t("Маршрут") }), rs));
    const nm = el("input", { id: "vdName", type: "text", maxlength: "60", placeholder: _t("Название маршрута"), "aria-label": _t("Название маршрута") }); nm.value = cur.name; nm.disabled = lock;
    nm.oninput = () => { cur.name = nm.value; dirty = true; };
    panel.append(el("div", { class: "vd-row" }, nm, b(cur.id ? _t("Сохранить") : _t("Сохранить маршрут"), saveRoute, "", { disabled: lock || cur.points.length < 2 ? "" : null }), cur.id ? b(_t("Удалить"), deleteRoute, "ghost danger", lock ? { disabled: "" } : {}) : null));
    const fovI = el("input", { id: "vdFov", type: "number", min: "30", max: "90", step: "5", "aria-label": _t("Угол обзора") }); fovI.value = cur.fov; fovI.disabled = lock;
    fovI.onchange = () => { cur.fov = clamp(+fovI.value || 60, 30, 90); dirty = true; render(); };
    panel.append(el("label", { class: "vd-row" }, el("span", { text: _t("Угол обзора, °") }), fovI));
    /* points */
    const list = el("div", { class: "vd-points" });
    cur.points.forEach((p, i) => {
      const dur = el("input", { type: "number", min: String(MIN_DUR), max: String(MAX_DUR), step: "0.5", "aria-label": _t("Секунд до следующей точки") }); dur.value = p.dur; dur.disabled = lock || i === cur.points.length - 1;
      dur.onchange = () => { p.dur = clamp(+dur.value || 4, MIN_DUR, MAX_DUR); changed(); };
      const hold = el("input", { type: "number", min: "0", max: String(MAX_HOLD), step: "0.5", "aria-label": _t("Пауза на точке, с") }); hold.value = p.hold; hold.disabled = lock;
      hold.onchange = () => { p.hold = clamp(+hold.value || 0, 0, MAX_HOLD); changed(); };
      const roof = el("input", { type: "checkbox", "aria-label": _t("Крыша") }); roof.checked = p.roof; roof.disabled = lock; roof.onchange = () => { p.roof = roof.checked; changed(); };
      list.append(el("div", { class: "vd-pt" },
        el("div", { class: "vd-pt-h" }, el("b", { text: _t("Точка ") + (i + 1) }), el("span", { class: "meta", text: p.p.map(x => x.toFixed(1)).join(", ") })),
        el("div", { class: "vd-pt-f" }, el("label", {}, el("span", { text: i < cur.points.length - 1 ? _t("→ следующей, с") : _t("последняя") }), dur), el("label", {}, el("span", { text: _t("пауза, с") }), hold), el("label", { class: "vd-roof" }, roof, el("span", { text: _t("крыша") }))),
        el("div", { class: "vd-pt-b" }, b("↑", () => move(i, -1), "ghost", { "aria-label": _t("Выше"), ...(lock || i === 0 ? { disabled: "" } : {}) }), b("↓", () => move(i, 1), "ghost", { "aria-label": _t("Ниже"), ...(lock || i === cur.points.length - 1 ? { disabled: "" } : {}) }),
          b(_t("Перейти"), () => h.goTo(p), "ghost", lock ? { disabled: "" } : {}), b(_t("Заменить текущим видом"), () => { const v = h.currentView(); Object.assign(p, { p: v.p.map(r2), t: v.t.map(r2), roof: v.roof }); changed(); }, "ghost", lock ? { disabled: "" } : {}),
          b(_t("Удалить"), () => { cur.points.splice(i, 1); changed(); }, "ghost danger", lock ? { disabled: "" } : {}))));
    });
    if (!cur.points.length) list.append(el("div", { class: "meta", text: _t("Поставьте камеру (в «Обзоре» или в «Прогулке») и нажмите «Добавить точку». Нужно минимум две.") }));
    panel.append(list, el("div", { class: "vd-row" }, b(_t("Добавить точку"), addPoint, "", lock ? { disabled: "" } : {})));
    for (const w of ui.warn) panel.append(el("div", { class: "vd-warn", role: "alert", text: "⚠ " + w + _t(". Камера пройдёт сквозь стену.") }));
    /* settings */
    const sel = (id, label, val, opts, on) => { const s = el("select", { id, "aria-label": label }); for (const [v, t] of opts) { const o = el("option", { value: v, text: t }); if (String(v) === String(val)) o.selected = true; s.append(o); } s.onchange = () => on(s.value); s.disabled = lock; return el("label", { class: "vd-row" }, el("span", { text: label }), s); };
    panel.append(sel("vdRes", _t("Разрешение"), ui.res, [["1280x720", "1280×720"], ["1920x1080", "1920×1080"], ["2560x1440", "2560×1440"]], v => { ui.res = v; }),
      sel("vdFps", _t("Кадров в секунду"), ui.fps, [[30, "30"], [60, "60"]], v => { ui.fps = +v; }),
      sel("vdRoof", _t("Крыша"), ui.roofMode, [["points", _t("По точкам")], ["on", _t("С крышей")], ["off", _t("Без крыши")]], v => { ui.roofMode = v; }));
    const total = validRoute() ? makeTrack(THREE, cur).total : 0;
    panel.append(el("div", { class: "meta", id: "vdTotal", text: _t("Длительность: ") + (validRoute() ? fmtSec(total) : "—") }));
    panel.append(el("div", { class: "vd-row vd-go" }, b(_t("Просмотреть"), preview, "", lock || !validRoute() ? { disabled: "", id: "vdPreview" } : { id: "vdPreview" }),
      canRecord ? b(_t("Записать"), record, "primary", lock || !validRoute() ? { disabled: "", id: "vdRecord" } : { id: "vdRecord" }) : null,
      ui.busy && ui.progress ? b(_t("Отмена"), () => { cancel = true; }, "ghost", { id: "vdCancel" }) : null));
    if (!canRecord) panel.append(el("div", { class: "meta", id: "vdWhy", text: recReason }));
    if (ui.progress) panel.append(el("div", { class: "meta", id: "vdProgress", role: "status", text: ui.progress }));
    if (ui.info) panel.append(el("div", { class: "meta", id: "vdInfo", role: "status", text: ui.info }));
    if (ui.err) panel.append(el("div", { class: "vd-err", id: "vdErr", role: "alert", text: ui.err }));
    if (keep) { const t = panel.querySelector("#" + keep); if (t) t.focus(); }
    panel.scrollTop = scroll;
  }

  return { open, close, isOpen: () => !!panel, canRecord, recMime,
    /* for the tests and the console: record / play the working route without the panel's buttons */
    _set(route, o) { cur = { id: null, name: route.name || "", fov: route.fov || 60, points: route.points }; Object.assign(ui, o || {}); return makeTrack(THREE, cur).total; },
    _record: record, _preview: preview, _tracks: () => makeTrack(THREE, cur) };
}
window.Video = { create, makeTrack, pickMime };
})();
