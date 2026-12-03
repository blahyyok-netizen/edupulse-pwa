// TG webhook: підписка чату на групу.
import { TG_HELP, tgAuthorized, escTg, tgGroups, tgJunk, tgTime, formatTgTable, tgSend, tgIsAdmin, kyivParts, toApiDate, tgFetchGroupSchedule, handleTgUpdate } from '../tg-shared.mjs';

const src = '';
let failed = 0;
function check(name, actual, expected) {
  const ok = String(actual) === String(expected);
  if (!ok) failed++;
  console.log((ok ? 'OK   ' : 'FAIL ') + name);
  if (!ok) console.log('  очікувалося: ' + expected + '\n  отримано:   ' + actual);
}

// --- test doubles ---
const store = new Map();
const kv = {
  get: async (k) => (store.has(k) ? store.get(k) : null),
  put: async (k, v) => { store.set(k, v); },
  delete: async (k) => { store.delete(k); },
};
const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('/getChatMember')) {
    const body = JSON.parse(opts.body);
    const admin = body.chat_id === -5476071237 && body.user_id === 1;
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { status: admin ? 'administrator' : 'member' } }) };
  }
  if (String(url).includes('/sendMessage')) {
    sent.push(JSON.parse(opts.body));
    return { ok: true, status: 200 };
  }
  if (String(url).includes('getGroups.php')) {
    return { ok: true, status: 200, json: async () => ({ groups: [{ faculty: 'Ф', groups: ['К-12'] }] }) };
  }
  if (String(url).includes('GetStudent.php')) {
    return { ok: true, status: 200, json: async () => ({ status: true, schedule: [{ pairNumber: 1, time: '8:00-9:00', subject: 'Матан', teacher: 'Іванова', room: '101' }] }) };
  }
  return realFetch(url, opts);
};
const env = { TELEGRAM_BOT_TOKEN: 'test-token', PUSH_SUBS: kv };
const run = (env, update) => handleTgUpdate(env, update);
const msg = (chatId, chatType, userId, text) => ({ message: { chat: { id: chatId, type: chatType }, from: { id: userId }, text } });

let r = await run(env, msg(-5476071237, 'group', 1, '/group К-12'));
check('адмін підписав', r.handled, true);
check('запис у KV', await kv.get('tg:-5476071237') !== null, true);
check('підтвердження в чат', sent.length > 0, true);
check('без часу в тексті', sent.some((m) => m.text.includes('15:00')), false);
check('про завтра', sent.some((m) => m.text.includes('завтра')), true);

sent.length = 0;
r = await run(env, msg(-999, 'group', 7, '/group К-12'));
check('не-адміна відхилено', (await kv.get('tg:-999')) === null, true);

r = await run(env, msg(111, 'private', 111, '/group К-12'));
check('в особистих без перевірки', (await kv.get('tg:111')) !== null, true);

sent.length = 0;
r = await run(env, msg(111, 'private', 111, '/group К-99'));
check('лівої групи нема — запису нема', (await kv.get('tg:111')) === null || JSON.parse(await kv.get('tg:111')).key !== 'К-99', true);
r = await run(env, msg(111, 'private', 111, '/group'));
check('без аргументу — підказка, запис цілий', (await kv.get('tg:111')) !== null, true);

sent.length = 0;
r = await run(env, msg(-5476071237, 'group', 7, '/stop'));
check('не-адмін не відписує', (await kv.get('tg:-5476071237')) !== null, true);
r = await run(env, msg(-5476071237, 'group', 1, '/stop'));
check('адмін відписує', (await kv.get('tg:-5476071237')) === null, true);

r = await run(env, { edited_message: { chat: { id: 1 }, text: 'x' } });
check('лівий апдейт ігнор', r.handled, false);

r = await run(env, msg(111, 'private', 111, '/start'));
check('/start — help', r.handled, true);
check('help без <br>', sent.some((m) => m.text.includes('<br>')), false);

const authFn = (env, secret) => tgAuthorized(env, secret);
check('чужий секрет — ні', authFn({ TG_WEBHOOK_SECRET: 's' }, 'x'), false);
check('без секрету — ні', authFn({}, 'x'), false);
check('свій — так', authFn({ TG_WEBHOOK_SECRET: 's' }, 's'), true);

sent.length = 0;
r = await run(env, msg(111, 'private', 111, '/today'));
check('/today — пост із сьогоднішнім розкладом', sent.some((m) => m.text.includes('Матан')), true);
await kv.delete('tg:111');
sent.length = 0;
r = await run(env, msg(111, 'private', 111, '/today'));
check('/today без підписки — підказка', sent.some((m) => m.text.includes('/group')), true);

await run(env, msg(111, 'private', 111, '/group К-12'));
sent.length = 0;
r = await run(env, msg(111, 'private', 111, '/tomorrow'));
check('/tomorrow — пост', sent.some((m) => m.text.includes('Матан')), true);

console.log(failed ? '\n' + failed + ' перевірок впало' : '\nУсі перевірки пройдено');
process.exit(failed ? 1 : 0);
