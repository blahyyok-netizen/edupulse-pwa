// TG cron: чек кожні 15 хв, пости тільки по факту. RED first.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
let failed = 0;
function check(name, actual, expected) {
  const ok = String(actual) === String(expected);
  if (!ok) failed++;
  console.log((ok ? 'OK   ' : 'FAIL ') + name);
  if (!ok) console.log('  очікувалося: ' + expected + '\n  отримано:   ' + actual);
}
function grab(name) {
  const re = new RegExp('\\n(?:async )?function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}');
  const found = re.exec(src);
  if (!found) { console.log('FAIL у worker.js немає функції ' + name); process.exit(1); }
  return found[0];
}
const consts = 'const TG_API = \'https://api.telegram.org\';\nconst TT = \'https://tt.sclnau.com.ua\';\nconst TT_API = \'https://tt-api.sclnau.com.ua\';\n';
const HELPERS = consts + ['escTg','tgJunk','tgTime','kyivParts','formatTgTable','tgSend','tgScheduleHash','sha256Hex','toApiDate','ttPhpBase','listKvKeys','tgFetchGroupSchedule','checkTg'].map(grab).join('\n');

const store = new Map();
const kv = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
  list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true, cursor: null }),
};
const sent = [];
let upstream = { ok: true, status: 200, body: { status: true, schedule: [] } };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('GetStudent.php')) {
    return { ok: upstream.ok, status: upstream.status, json: async () => upstream.body };
  }
  if (String(url).includes('/sendMessage')) { sent.push(JSON.parse(opts.body)); return { ok: true, status: 200 }; }
  return realFetch(url, opts);
};
const env = { TELEGRAM_BOT_TOKEN: 't', PUSH_SUBS: kv };
const run = new Function('env', 'nowMs', HELPERS + '\nreturn checkTg(env, nowMs);');
const KYIV_DAY = Date.parse('2026-11-30T10:00:00Z'); // Пн 12:00 Київ
const KYIV_NIGHT = Date.parse('2026-11-30T21:30:00Z'); // 23:30 Київ
const KYIV_MORNING = Date.parse('2026-12-01T05:05:00Z'); // 07:05 Київ 1 груд
await kv.put('tg:-100', JSON.stringify({ kind: 'g', key: 'К-12', addedAt: 1 }));

// 1. пар нема і не було — тихо, записів нема
upstream = { ok: true, status: 200, body: { status: true, schedule: [] } };
let r = await run(env, KYIV_DAY);
check('пусто — skipped', r.skipped > 0, true);
check('пусто — постів нема', sent.length, 0);
check('пусто — KV не пишемо', [...store.keys()].some((k) => k.startsWith('tgpost:')), false);

// 2. пари зʼявились — пост + запис
upstream = { ok: true, status: 200, body: { status: true, schedule: [{ pairNumber: 1, time: '8:00-9:00', subject: 'Матан', teacher: 'Іванова', room: '101' }] } };
r = await run(env, KYIV_DAY);
check('зʼявились — posted', r.posted, 1);
check('пост у чат', sent.length, 1);
check('хеш записано', [...store.keys()].some((k) => k.startsWith('tgpost:')), true);

// 3. той самий хеш — тихо
sent.length = 0;
r = await run(env, KYIV_DAY);
check('без змін — тихо', sent.length, 0);

// 3.5. 200 без масиву schedule — транзит, не скасування
upstream = { ok: true, status: 200, body: { status: true } };
sent.length = 0;
r = await run(env, KYIV_DAY);
check('битий 200 — тихо', sent.length, 0);
check('битий 200 — старий пост цілий', [...store.keys()].some((k) => k.startsWith('tgpost:')), true);

// 3.6. той самий набір в іншому порядку — не постимо
upstream = { ok: true, status: 200, body: { status: true, schedule: [{ pairNumber: 1, time: '8:00-9:00', subject: 'Матан', teacher: 'Іванова', room: '101' }] } };
sent.length = 0;
r = await run(env, KYIV_DAY);
check('той самий хеш — тихо', sent.length, 0);

// 3.7. reorder: дві пари навпаки — той самий зміст, поста нема
await kv.delete('tgpost:g:К-12:' + '2026-12-01');
upstream = { ok: true, status: 200, body: { status: true, schedule: [
  { pairNumber: 1, time: '8:00-9:00', subject: 'А', teacher: 'Т', room: '1' },
  { pairNumber: 2, time: '9:10-10:10', subject: 'Б', teacher: 'Т', room: '2' },
] } };
sent.length = 0;
r = await run(env, KYIV_DAY);
check('дві пари — posted', sent.length, 1);
upstream = { ok: true, status: 200, body: { status: true, schedule: [
  { pairNumber: 2, time: '9:10-10:10', subject: 'Б', teacher: 'Т', room: '2' },
  { pairNumber: 1, time: '8:00-9:00', subject: 'А', teacher: 'Т', room: '1' },
] } };
sent.length = 0;
r = await run(env, KYIV_DAY);
check('reorder — тихо', sent.length, 0);

// 3.8. старі ключі чистяться
await kv.put('tgpost:g:К-12:2026-11-20', JSON.stringify({ hash: 'old' }));
await kv.put('tgpending:g:К-12:2026-12-01', JSON.stringify({ hash: 'stale' }));
upstream = { ok: true, status: 200, body: { status: true, schedule: [{ pairNumber: 1, time: '8:00-9:00', subject: 'А', teacher: 'Т', room: '1' }] } };
sent.length = 0;
r = await run(env, KYIV_DAY);
check('старий tgpost видалено', (await kv.get('tgpost:g:К-12:2026-11-20')), null);

// 3.9. один битий запис не валить інших
await kv.put('tg:-bad', 'x');
const realGet = kv.get;
kv.get = async (k) => { if (k === 'tg:-bad') throw new Error('kv boom'); return realGet(k); };
upstream = { ok: true, status: 200, body: { status: true, schedule: [{ pairNumber: 7, time: '8:00-9:00', subject: 'Живий', teacher: 'Т', room: '1' }] } };
await kv.delete('tgpost:g:К-12:2026-12-01');
sent.length = 0;
r = await run(env, KYIV_DAY);
check('сусід posted попри битий запис', sent.length, 1);
await kv.delete('tg:-bad');
kv.get = realGet;

// 4. апстрим ліг — тихо, підписка жива
upstream = { ok: false, status: 502, body: null };
sent.length = 0;
r = await run(env, KYIV_DAY);
check('502 — тихо', sent.length, 0);
check('502 — підписка жива', (await kv.get('tg:-100')) !== null, true);

// 5. ніч: зміни копляться
upstream = { ok: true, status: 200, body: { status: true, schedule: [{ pairNumber: 9, time: '8:00-9:00', subject: 'Нічна', teacher: 'Т', room: '1' }] } };
sent.length = 0;
r = await run(env, KYIV_NIGHT);
check('ніч — не шлемо', sent.length, 0);
check('ніч — pending лежить', [...store.keys()].some((k) => k.startsWith('tgpending:')), true);

// 6. ранок: один пост з pending
sent.length = 0;
r = await run(env, KYIV_MORNING);
check('ранок — один пост', sent.length, 1);

console.log(failed ? '\n' + failed + ' перевірок впало' : '\nУсі перевірки пройдено');
process.exit(failed ? 1 : 0);
