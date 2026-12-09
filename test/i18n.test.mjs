// The three translations stay complete and consistent with the code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveLang, setup, t, tn } from '../i18n.js';

const root = new URL('../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const LANGS = ['en', 'uk', 'fr'];
const msgs = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(read(`_locales/${l}/messages.json`))]));
const CATS = ['zero', 'one', 'two', 'few', 'many', 'other'];
const PLURAL = new RegExp(`^(.+)_(${CATS.join('|')})$`);
const subs = (s) => [...new Set(s.match(/\$\d/g) || [])].sort().join();

// key -> placeholders, with plural variants folded into their base key
function shape(m) {
  const plain = {}, plural = {};
  for (const [k, v] of Object.entries(m)) {
    const p = k.match(PLURAL);
    if (p) (plural[p[1]] ??= {})[p[2]] = v.message; else plain[k] = v.message;
  }
  return { plain, plural };
}

test('every language has every key, every plural form and the same placeholders', () => {
  const en = shape(msgs.en);
  for (const l of LANGS) {
    const m = shape(msgs[l]);
    assert.deepEqual(Object.keys(m.plain).sort(), Object.keys(en.plain).sort(), `${l}: plain keys`);
    assert.deepEqual(Object.keys(m.plural).sort(), Object.keys(en.plural).sort(), `${l}: plural keys`);
    for (const [k, v] of Object.entries(m.plain)) assert.equal(subs(v), subs(en.plain[k]), `${l}.${k}`);
    const needed = new Intl.PluralRules(l).resolvedOptions().pluralCategories;
    for (const [k, forms] of Object.entries(m.plural)) {
      for (const c of needed) {
        if (c === 'many' && l === 'fr' && !forms.many) continue; // falls back to "other"
        assert.ok(forms[c] ?? forms.other, `${l}.${k}_${c}`);
      }
      for (const [c, v] of Object.entries(forms)) assert.equal(subs(v), subs(en.plural[k].other), `${l}.${k}_${c}`);
    }
  }
});

test('every key the code uses exists', () => {
  const en = shape(msgs.en);
  const code = ['recap.js', 'popup.js', 'badge.js'].map(read).join('\n');
  const html = ['recap.html', 'popup.html'].map(read).join('\n');
  const used = [
    ...[...code.matchAll(/\bt\('([A-Za-z0-9]+)'/g)].map((x) => x[1]),
    ...[...code.matchAll(/getMessage\('([A-Za-z0-9]+)'/g)].map((x) => x[1]),
    ...[...html.matchAll(/data-i18n(?:-[a-z-]+)?="([A-Za-z0-9]+)"/g)].map((x) => x[1]),
  ];
  for (const k of used) assert.ok(k in en.plain, `missing ${k}`);
  const plural = [...code.matchAll(/\btn\((?:[^,]*\? )?'([A-Za-z0-9]+)'(?: : '([A-Za-z0-9]+)')?/g)].flatMap((x) => x.slice(1).filter(Boolean));
  assert.ok(plural.length > 10);
  for (const k of plural) assert.ok(k in en.plural, `missing plural ${k}`);
  const manifest = read('manifest.json');
  for (const [, k] of manifest.matchAll(/__MSG_([A-Za-z0-9]+)__/g)) assert.ok(k in en.plain, `manifest ${k}`);
});

test('plural forms and substitutions', () => {
  setup('uk', msgs.uk, msgs.en);
  assert.deepEqual([1, 2, 5, 11, 21, 24, 1.5].map((n) => tn('nPlays', n)),
    ['1 прослуховування', '2 прослуховування', '5 прослуховувань', '11 прослуховувань', '21 прослуховування', '24 прослуховування', '1,5 прослуховування']);
  assert.deepEqual([1, 3, 7].map((n) => tn('nDays', n)), ['1 день', '3 дні', '7 днів']);
  assert.equal(tn('heroHours', 25, t('periodYear', '2026')), 'годин музики у 2026 році');
  setup('fr', msgs.fr, msgs.en);
  assert.deepEqual([0, 1, 2].map((n) => tn('nPlays', n)), ['0 écoute', '1 écoute', '2 écoutes']);
  assert.equal(t('percent', '8'), '8 %');
  setup('en', msgs.en);
  assert.equal(tn('nPlays', 1), '1 play');
  assert.equal(tn('nPlays', 1234), '1,234 plays');
  assert.equal(t('noSuchKey'), 'noSuchKey');
});

test('language choice', () => {
  assert.equal(resolveLang('auto', 'uk-UA'), 'uk');
  assert.equal(resolveLang('auto', 'fr'), 'fr');
  assert.equal(resolveLang('auto', 'de-DE'), 'en');
  assert.equal(resolveLang('fr', 'uk'), 'fr');
  assert.equal(resolveLang('xx', 'fr-CA'), 'fr');
});
