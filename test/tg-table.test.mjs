// TG-бот: форматер таблиці, київський час, відправка. RED first.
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
  const re = new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}');
  const found = re.exec(src);
  if (!found) { console.log('FAIL у worker.js немає функції ' + name); process.exit(1); }
  return found[0];
}
const HELPERS = 'const TG_WD = [\'нд\',\'пн\',\'вт\',\'ср\',\'чт\',\'пт\',\'сб\'];\nconst TG_MON = [\'січня\',\'лютого\',\'березня\',\'квітня\',\'травня\',\'червня\',\'липня\',\'серпня\',\'вересня\',\'жовтня\',\'листопада\',\'грудня\'];\n' + grab('tgHeadDate') + '\n' + grab('escTg') + '\n' + grab('tgJunk') + '\n' + grab('tgTime') + '\n';

// formatTgTable
const fmtSrc = HELPERS + grab('formatTgTable');
const formatTgTable = new Function('data', 'label', 'dateISO', fmtSrc + '\nreturn formatTgTable(data, label, dateISO);');

const two = { status: true, schedule: [
  { pairNumber: 2, time: '9:10-10:10', subject: 'Історія', teacher: 'Лагодич В.Ю.', room: '76' },
  { pairNumber: 3, time: '10:50-11:50', subject: 'Здача заліків', teacher: '---', room: '---', isReplacement: true },
]};
const html = formatTgTable(two, 'К-12', '2026-12-01');
check('є назва групи', html.includes('К-12'), true);
check('є дата', html.includes('1 грудня'), true);
check('час з тире', html.includes('09:10'), true);
check('заміна тихо', html.includes('заміна'), true);
check('без крику', html.includes('ЗАМІНА'), false);
check('прочерк кабінету замінено', html.includes('Кабінет не уточнено'), true);
check('немає сирих ---', html.includes('---'), false);
check('порожній день', formatTgTable({ status: true, schedule: [] }, 'К-12', '2026-12-06').includes('пар немає'), true);
check('довжина < 4000', formatTgTable(two, 'К-12', '2026-12-01').length < 4000, true);

const big = { status: true, schedule: Array.from({ length: 60 }, (_, i) => ({ pairNumber: i + 1, time: '8:00-22:00', subject: 'Дуже довга назва предмета номер ' + (i + 1) + ' з хвостом', teacher: 'Професор Довгопрізвищенко', room: '101' })) };
const bigHtml = formatTgTable(big, 'К-12', '2026-12-01');
check('довгий день влізає', bigHtml.length <= 4000, true);
check('обрізка позначена', bigHtml.includes('…'), true);

check('без моно-блоку', formatTgTable(two, 'К-12', '2026-12-01').includes('<pre>'), false);
check('день тижня', formatTgTable(two, 'К-12', '2026-12-01').includes('вт'), true);
check('дата словами', formatTgTable(two, 'К-12', '2026-12-01').includes('1 грудня'), true);
check('без лінійок', formatTgTable(two, 'К-12', '2026-12-01').includes('\u2500'), false);
check('мета з нового рядка', formatTgTable(two, 'К-12', '2026-12-01').includes('\n'), true);

// kyivParts
const kySrc = grab('kyivParts');
const kyivParts = new Function('nowMs', kySrc + '\nreturn kyivParts(nowMs);');
const winter = kyivParts(Date.parse('2026-11-30T12:00:00Z'));
check('зима Київ +2', winter.hour, 14);
check('зима дата', winter.dateISO, '2026-11-30');
const summer = kyivParts(Date.parse('2026-07-01T12:00:00Z'));
check('літо Київ +3', summer.hour, 15);

console.log(failed ? '\n' + failed + ' перевірок впало' : '\nУсі перевірки пройдено');
process.exit(failed ? 1 : 0);
