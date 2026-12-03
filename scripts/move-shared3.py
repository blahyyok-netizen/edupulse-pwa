import re

p = 'worker.js'
s = open(p, encoding='utf-8').read()
names = ['GOOGLE_CLIENT_ID', 'FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_PROJECT_ID',
         'FIREBASE_APP_NAME', 'WORKSPACE_DOMAIN', 'WP', 'VAPID_PUBLIC_KEY', 'VAPID_SUBJECT']
blocks = []
for name in names:
    m = re.search(r"\nconst " + name + r" = [^;]+;", s)
    assert m, name
    blocks.append(m.group(0))
for b in blocks:
    assert s.count(b) == 1, b[:60]
    s = s.replace(b, '')
old = "fetchParentJournal, parentRevoke } from './tg-shared.mjs';"
new = ("fetchParentJournal, parentRevoke, GOOGLE_CLIENT_ID, FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, "
       "FIREBASE_PROJECT_ID, FIREBASE_APP_NAME, WORKSPACE_DOMAIN, WP, VAPID_PUBLIC_KEY, VAPID_SUBJECT } from './tg-shared.mjs';")
assert old in s
s = s.replace(old, new)
open(p, 'w', encoding='utf-8').write(s)
q = open('tg-shared.mjs', encoding='utf-8').read()
q += '\n' + '\n'.join('export ' + b.strip() for b in blocks) + '\n'
open('tg-shared.mjs', 'w', encoding='utf-8').write(q)
print('moved consts', len(blocks))
