// Нормалізатор журналу (shared з воркером).
import { normalizeJournal } from '../tg-shared.mjs';

let failed = 0;
function check(name, actual, expected) {
  const ok = String(actual) === String(expected);
  if (!ok) failed++;
  console.log((ok ? 'OK   ' : 'FAIL ') + name);
  if (!ok) console.log('  очікувалося: ' + expected + '\n  отримано:   ' + actual);
}
const j = normalizeJournal({ disciplines: [{ discipline: 'Мат', teacher: 'Т', sessions: [{ date: '2026-12-01', pair_number: 1, entries: [
  { kind: 'lesson', mark: { value: '5', comment: 'молодець' } },
  { kind: 'assessment', mark: 'нб' },
] }] }] });
check('предмет', j.journal[0].discipline, 'Мат');
check('оцінка', j.journal[0].sessions[0].entries[0].mark.value, '5');
check('комент', j.journal[0].sessions[0].entries[0].mark.comment, 'молодець');
check('нб як є', j.journal[0].sessions[0].entries[1].mark.value, 'нб');
const flat = normalizeJournal({ journal: [{ discipline_name: 'Фіз', entries: [{ mark_value: '4' }] }] });
check('плоска структура', flat.journal[0].sessions.length, 1);
check('mark_value', flat.journal[0].sessions[0].entries[0].mark.value, '4');
console.log(failed ? '\n' + failed + ' перевірок впало' : '\nУсі перевірки пройдено');
process.exit(failed ? 1 : 0);
