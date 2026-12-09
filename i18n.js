// Translations live in _locales/<lang>/messages.json, the WebExtension format,
// so the manifest's name and description come from the same files. Pages use
// this module instead of browser.i18n because it can switch language (the
// choice on the recap page, saved in localStorage; "auto" follows Firefox) and
// it knows plurals: a key with variants key_one, key_few, key_many, key_other
// picks one by the language's rules (Intl.PluralRules). "$1", "$2" are
// substitutions; for plurals $1 is the formatted number.

export const LANGS = { en: 'English', uk: 'Українська', fr: 'Français' };
export let lang = 'en';
let dict = {};
let base = {};
let rules = new Intl.PluralRules('en');
let numbers = new Intl.NumberFormat('en');

export const chosenLang = () => localStorage.getItem('lang') || 'auto';

export function resolveLang(pref = chosenLang(), ui = browser.i18n?.getUILanguage?.() || navigator.language) {
  if (pref !== 'auto' && LANGS[pref]) return pref;
  const code = String(ui || 'en').toLowerCase().split(/[-_]/)[0];
  return LANGS[code] ? code : 'en';
}

async function messages(code) {
  const res = await fetch(browser.runtime.getURL(`_locales/${code}/messages.json`));
  return res.json();
}

export async function initI18n() {
  lang = resolveLang();
  base = await messages('en');
  dict = lang === 'en' ? base : await messages(lang).catch(() => base);
  setup(lang, dict, base);
  document.documentElement.lang = lang;
  translateDom(document);
}

// Also the entry point for tests, with messages already loaded.
export function setup(code, d, b = d) {
  lang = code;
  dict = d;
  base = b;
  rules = new Intl.PluralRules(code);
  numbers = new Intl.NumberFormat(code);
}

const fill = (msg, args) => msg.replace(/\$(\d)/g, (_, i) => String(args[i - 1] ?? ''));

export function t(key, ...args) {
  return fill(dict[key]?.message ?? base[key]?.message ?? key, args);
}

export function tn(key, n, ...args) {
  const cat = rules.select(n);
  let msg = dict[`${key}_${cat}`]?.message ?? dict[`${key}_other`]?.message;
  if (msg == null) msg = base[`${key}_${n === 1 ? 'one' : 'other'}`]?.message ?? key;
  return fill(msg, [numbers.format(n), ...args]);
}

export const num = (n) => numbers.format(n);

// <x data-i18n="key">, and data-i18n-placeholder / -aria-label / -title for attributes.
export function translateDom(root) {
  for (const e of root.querySelectorAll('[data-i18n]')) e.textContent = t(e.dataset.i18n);
  for (const attr of ['placeholder', 'aria-label', 'title']) {
    for (const e of root.querySelectorAll(`[data-i18n-${attr}]`)) e.setAttribute(attr, t(e.getAttribute(`data-i18n-${attr}`)));
  }
}
