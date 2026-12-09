// The debug log: buffered writes, a size cap, cleanup and the text format.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../log.js', import.meta.url), 'utf8');
const ctx = vm.createContext({ Math, Date, Array, String, JSON, Object, Error, Promise });
vm.runInContext(src, ctx);
const Log = ctx.YTMLog;
const quiet = { debug() {}, warn() {}, error() {} };
const DAY = 86_400_000;

function setup() {
  let now = 1.8e12;
  const timers = [];
  const store = {};
  const storage = { set: (o) => (Object.assign(store, structuredClone(o)), Promise.resolve()) };
  const log = Log.create('test', {
    tag: 'abcd', storage, now: () => now, console: quiet, version: '9.9.9',
    setTimeout: (f, ms) => timers.push({ at: now + ms, f })
  });
  const advance = (ms) => {
    now += ms;
    for (const t of timers) if (t.f && t.at <= now) { const f = t.f; t.f = null; f(); }
  };
  return { log, store, advance };
}

test('info is written after a pause, problems at once', () => {
  const { log, store, advance } = setup();
  log.info('a', { x: 1 });
  log.info('b');
  assert.deepEqual(store, {});
  advance(5000);
  assert.equal(store[log.key].src, 'test');
  assert.equal(store[log.key].v, '9.9.9');
  assert.deepEqual(store[log.key].e.map((e) => e.slice(1)), [['info', 'a', { x: 1 }], ['info', 'b']]);
  log.error('c', new Error('boom'));
  const last = store[log.key].e.at(-1);
  assert.equal(last[1], 'error');
  assert.equal(last[3].message, 'boom');
  assert.match(last[3].stack, /boom/);
  assert.ok(log.key.endsWith('-abcd'));
});

test('keeps only the newest entries', () => {
  const { log, store } = setup();
  for (let i = 0; i < Log.MAX + 20; i++) log.info('n', i);
  log.flush();
  const e = store[log.key].e;
  assert.equal(e.length, Log.MAX);
  assert.equal(e[0][3], 20);
});

test('old and surplus logs are removed', () => {
  const now = 1.8e12;
  const all = { 'p:x': { s: 1 }, 'l:old': { e: [[now - 8 * DAY, 'info', 'x']] }, 'l:new': { e: [[now - DAY, 'info', 'x']] } };
  for (let i = 0; i < Log.MAX_KEYS + 3; i++) all['l:k' + i] = { e: [[now - 2 * DAY - i * 1000, 'info', 'x']] };
  const stale = Log.staleKeys(all, now);
  assert.ok(stale.includes('l:old'));
  assert.ok(!stale.includes('l:new'));
  assert.ok(!stale.includes('p:x'));
  assert.ok(!stale.includes('l:k0'));
  assert.equal(stale.length, 1 + 4); // l:old, plus the 4 oldest past the limit
});

test('text format merges every log by time', () => {
  const t0 = new Date(2026, 11, 9, 14, 3, 12, 345).getTime();
  const text = Log.format({
    'l:1-aaaa': { src: 'content', v: '0.1.2', e: [[t0, 'info', 'play start', { id: 'A' }], [t0 + 2000, 'warn', 'odd']] },
    'l:2-bbbb': { src: 'recap', e: [[t0 + 1000, 'error', 'import failed', { message: 'x' }]] },
    'p:zz': { s: 1 }
  }, ['# header']);
  assert.equal(text, [
    '# header',
    '2026-12-09 14:03:12.345       [content aaaa v0.1.2] play start {"id":"A"}',
    '2026-12-09 14:03:13.345 ERROR [recap bbbb] import failed {"message":"x"}',
    '2026-12-09 14:03:14.345 WARN  [content aaaa v0.1.2] odd',
    ''
  ].join('\n'));
});
