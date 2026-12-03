import re

p = 'worker.js'
s = open(p, encoding='utf-8').read()
blocks = []
for name in ['firstArray', 'markValue', 'normalizeJournal']:
    m = re.search(r'\nfunction ' + name + r'\([^)]*\) \{[\s\S]*?\n\}', s)
    assert m, name
    blocks.append(m.group(0))
for b in blocks:
    assert s.count(b) == 1
    s = s.replace(b, '')
old = "import { checkTg, handleTgUpdate, tgAuthorized } from './tg-shared.mjs';"
new = "import { checkTg, handleTgUpdate, tgAuthorized, firstArray, markValue, normalizeJournal } from './tg-shared.mjs';"
assert old in s
s = s.replace(old, new)
open(p, 'w', encoding='utf-8').write(s)
q = open('tg-shared.mjs', encoding='utf-8').read()
q += '\n' + '\n'.join('export ' + b.strip() for b in blocks) + '\n'
open('tg-shared.mjs', 'w', encoding='utf-8').write(q)
print('moved', len(blocks))
