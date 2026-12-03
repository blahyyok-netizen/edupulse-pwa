// Node-адаптер для Termux: ті ж роути, що воркер, без workerd. RED first.
import { spawn } from 'node:child_process';

const PORT = 18799;
const BASE = 'http://127.0.0.1:' + PORT;
let failed = 0;
function check(name, actual, expected) {
  const ok = String(actual) === String(expected);
  if (!ok) failed++;
  console.log((ok ? 'OK   ' : 'FAIL ') + name);
  if (!ok) console.log('  очікувалося: ' + expected + '\n  отримано:   ' + actual);
}
const srv = spawn('node', ['server-node.mjs'], {
  cwd: new URL('..', import.meta.url),
  env: { ...process.env, PORT: String(PORT), TG_WEBHOOK_SECRET: 'test-secret' },
});
await new Promise((res, rej) => {
  const to = setTimeout(() => rej(new Error('no ready')), 15000);
  srv.stdout.on('data', (d) => { if (String(d).includes('READY')) { clearTimeout(to); res(); } });
  srv.stderr.on('data', () => {});
});
srv.on('error', () => {});
try {
  let r = await fetch(BASE + '/');
  check('головна 200 html', r.status === 200 && (r.headers.get('content-type') || '').includes('html'), true);
  r = await fetch(BASE + '/api/groups');
  const g = await r.json().catch(() => null);
  check('групи є', !!(g && Array.isArray(g.groups) && g.groups.length), true);
  r = await fetch(BASE + '/api/tg/webhook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check('вебхук без секрету — 403', r.status, 403);
  r = await fetch(BASE + '/api/tg/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'test-secret' }, body: JSON.stringify({ message: { chat: { id: 1, type: 'private' }, from: { id: 1 }, text: '/help' } }) });
  check('вебхук зі секретом — 200', r.status === 200, true);
} finally {
  srv.kill();
}
console.log(failed ? '\n' + failed + ' перевірок впало' : '\nУсі перевірки пройдено');
process.exit(failed ? 1 : 0);
