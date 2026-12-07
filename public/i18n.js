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
const sel = document.getElementById("selLang");
if (sel) {
  sel.value = lang;
  sel.onchange = () => { try { localStorage.setItem(KEY, sel.value); } catch {} location.reload(); };
}
})();
