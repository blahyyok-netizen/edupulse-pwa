import re

p = 'worker.js'
s = open(p, encoding='utf-8').read()
blocks = []
for name in ['apiDetail', 'jwtClaims', 'firebaseBase', 'firebaseRefresh', 'firebaseSignInWithIdp',
             'firebaseLookup', 'getAuthConfig', 'firebaseAuthorizedDomains',
             'fetchMyJournal', 'parentActivate', 'parentJournal', 'fetchParentJournal', 'parentRevoke']:
    kind = 'async function ' if ('async function ' + name) in s else 'function '
    m = re.search(r'\n' + kind + name + r'\([^)]*\) \{[\s\S]*?\n\}', s)
    assert m, name
    blocks.append(m.group(0))
for name in ['authConfig', 'authConfigAt', 'domainCache']:
    m = re.search(r'\nlet ' + name + r'[^;]*;', s)
    assert m, name
    blocks.append(m.group(0))
for b in blocks:
    assert s.count(b) == 1, b[:60]
    s = s.replace(b, '')
old = "import { checkTg, handleTgUpdate, tgAuthorized, firstArray, markValue, normalizeJournal } from './tg-shared.mjs';"
new = ("import { checkTg, handleTgUpdate, tgAuthorized, firstArray, markValue, normalizeJournal, "
       "apiDetail, jwtClaims, firebaseBase, firebaseRefresh, firebaseSignInWithIdp, firebaseLookup, "
       "getAuthConfig, firebaseAuthorizedDomains, fetchMyJournal, parentActivate, parentJournal, "
       "fetchParentJournal, parentRevoke } from './tg-shared.mjs';")
assert old in s
s = s.replace(old, new)
open(p, 'w', encoding='utf-8').write(s)
q = open('tg-shared.mjs', encoding='utf-8').read()
outs = []
for b in blocks:
    b = b.strip()
    outs.append(('export ' if b.startswith('function') or b.startswith('async') else 'export ') + b)
q += '\n' + '\n'.join(outs) + '\n'
open('tg-shared.mjs', 'w', encoding='utf-8').write(q)
print('moved', len(blocks))
