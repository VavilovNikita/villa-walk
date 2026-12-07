"use strict";
/* Interface language: Russian (the language the code is written in), English, Thai. Loaded before every other script of a page.
   _t("русская строка") returns the string of the chosen language; the dictionary (i18n-dict.js) is keyed by the Russian text without its outer spaces, and a string
   that is not there stays Russian. The static text of the page is translated once, here. The choice is this browser's only; changing it reloads the page.
   What people typed (names of models, folders, textures, variants, routes) is never translated, and what is stored or compared (material names of the house) stays as it is. */
(() => {
const LANGS = { ru: "ru-RU", en: "en-GB", th: "th-TH" }, KEY = "villa.lang", HOTEL = "Отель — ";
let lang = "ru"; try { const v = localStorage.getItem(KEY); if (Object.hasOwn(LANGS, v)) lang = v; } catch {}
const dict = window.I18N_DICT || {}, col = lang === "th" ? 1 : 0;
function _t(s) {
  if (lang === "ru" || typeof s !== "string") return s;
  const [, head, body, tail] = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (Object.hasOwn(dict, body)) return head + dict[body][col] + tail;
  if (body.startsWith(HOTEL)) return head + (col ? "โรงแรม — " : "Hotel — ") + _t(body.slice(HOTEL.length).replace(/\.\d+$/, "")) + tail;
  return s;
}
function apply(root) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (/^(SCRIPT|STYLE)$/.test(n.parentNode.nodeName) || !/[А-Яа-яЁё]/.test(n.nodeValue)) continue;
    n.nodeValue = _t(n.nodeValue.replace(/\s+/g, " "));
  }
  for (const e of root.querySelectorAll("[title],[aria-label],[placeholder],[alt]"))
    for (const a of ["title", "aria-label", "placeholder", "alt"]) if (e.hasAttribute(a)) e.setAttribute(a, _t(e.getAttribute(a)));
}
window._t = _t;
window.I18n = { lang, locale: LANGS[lang] };
document.documentElement.lang = lang;
if (lang !== "ru") { apply(document.body); document.title = _t(document.title); }
/* The switch has to be found by someone who cannot read the page: a globe and the flag of the current language, and in the list each flag with the language's own name.
   The flags are drawn here (Windows has no flag emoji). */
const flag = body => '<svg class="flag" viewBox="0 0 30 20" aria-hidden="true">' + body + "</svg>";
const CHOICES = {
  ru: ["Русский", "RU", flag('<path fill="#fff" d="M0 0h30v20H0z"/><path fill="#0039a6" d="M0 6.67h30v6.66H0z"/><path fill="#d52b1e" d="M0 13.33h30V20H0z"/>')],
  en: ["English", "EN", flag('<path fill="#012169" d="M0 0h30v20H0z"/><path stroke="#fff" stroke-width="4" d="M0 0l30 20M30 0L0 20"/><path stroke="#c8102e" stroke-width="1.6" d="M0 0l30 20M30 0L0 20"/><path stroke="#fff" stroke-width="6.5" d="M15 0v20M0 10h30"/><path stroke="#c8102e" stroke-width="4" d="M15 0v20M0 10h30"/>')],
  th: ["ไทย", "TH", flag('<path fill="#a51931" d="M0 0h30v20H0z"/><path fill="#f4f5f8" d="M0 3.33h30v13.34H0z"/><path fill="#2d2a4a" d="M0 6.67h30v6.66H0z"/>')],
};
const GLOBE = '<svg class="globe" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.4 3.9 5.4 3.9 9S14.6 18.6 12 21c-2.6-2.4-3.9-5.4-3.9-9S9.4 5.4 12 3z"/></svg>';
const CSS = "#bLang{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;font-weight:600}" +
  "#bLang .globe{width:19px;height:19px;flex:none}.flag{width:21px;height:14px;flex:none;border-radius:2px;box-shadow:0 0 0 1px rgba(0,0,0,.22)}" +
  "#langMenu{position:fixed;z-index:60;display:flex;flex-direction:column;gap:2px;padding:5px;min-width:160px;background:var(--panel-solid);border:1px solid var(--line);border-radius:10px;box-shadow:0 6px 24px rgba(20,30,26,.25)}" +
  "#langMenu[hidden]{display:none}#langMenu button{display:flex;align-items:center;gap:10px;min-height:40px;border-color:transparent;background:transparent;text-align:left;font-size:15px}" +
  '#langMenu button[aria-checked="true"]{border-color:var(--accent);background:var(--accent-soft);font-weight:600}' +
  "@media (max-width:720px),(pointer:coarse){#bLang,#langMenu button{min-height:44px}}";
const btn = document.getElementById("bLang");
if (btn) {
  const style = document.createElement("style"); style.textContent = CSS; document.head.append(style);
  btn.innerHTML = GLOBE + CHOICES[lang][2] + "<span>" + CHOICES[lang][1] + "</span>";
  /* the list lives outside the top bar: on a phone the bar scrolls sideways and would cut it off */
  const menu = document.createElement("div"); menu.id = "langMenu"; menu.hidden = true; menu.setAttribute("role", "menu");
  for (const [code, [name, , svg]] of Object.entries(CHOICES)) {
    const item = document.createElement("button"); item.type = "button"; item.lang = code;
    item.setAttribute("role", "menuitemradio"); item.setAttribute("aria-checked", code === lang);
    item.innerHTML = svg + "<span>" + name + "</span>";
    item.onclick = () => { show(false); if (code === lang) return; try { localStorage.setItem(KEY, code); } catch {} location.reload(); };
    menu.append(item);
  }
  document.body.append(menu);
  const show = v => {
    menu.hidden = !v; btn.setAttribute("aria-expanded", v);
    if (!v) return;
    const b = btn.getBoundingClientRect(), body = document.body.getBoundingClientRect();
    menu.style.top = (b.bottom - body.top + 6) + "px";
    menu.style.left = Math.max(8, Math.min(b.left - body.left, body.width - menu.offsetWidth - 8)) + "px";
  };
  btn.onclick = () => show(menu.hidden);
  addEventListener("pointerdown", e => { if (!menu.contains(e.target) && !btn.contains(e.target)) show(false); }, true);
  addEventListener("keydown", e => { if (e.key === "Escape" && !menu.hidden) { e.stopImmediatePropagation(); show(false); btn.focus(); } }, true);
  addEventListener("resize", () => show(false));
}
})();
