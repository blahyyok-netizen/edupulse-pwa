# SDD ledger — plan: docs/superpowers/plans/2026-11-30-tg-schedule-bot.md
Task 1: complete (tests: node test/tg-table.test.mjs + npm test → PASS)
Task 2: complete (tests: tg-webhook + npm test → PASS)
Task 3: complete (tests: tg-cron + npm test PASS)
Task 4: complete (secrets set, deploy 06c833b1, webhook set+verified, live sendMessage to -5476071237 ok:true, README committed 4b6715c, pushed via backup, gh back on main)
Final: fixed TG_HELP <br> — test 'help без <br>' RED→GREEN, suite PASS
Final: fixed table truncation — tests 'довгий день влізає/обрізка позначена' RED→GREEN, suite PASS
Final: fixed empty-200 false cancellation — test 'битий 200 — тихо' RED→GREEN, suite PASS
Final: fixed /stop admin gate — test 'не-адмін не відписує' RED→GREEN, suite PASS
Final: fixed /group validation via tgGroups — test 'лівої групи нема' RED→GREEN, suite PASS
Final: fixed hash canonical sort — test 'reorder — тихо' RED→GREEN, suite PASS
Final: fixed old-key sweep + pend cleanup — test 'старий tgpost видалено' RED→GREEN, suite PASS
Final: fixed per-chat isolation — kv boom crash reproduced, RED→GREEN, suite PASS
Final: fixed cron gate + tgAuthorized — tests RED→GREEN, suite PASS
Ruling: upstream non-200 = transient skip, never auto-delete sub — cost if wrong: one stale sub vs losing all subs on one college outage
Ruling: /group@otherbot accepted as own command — cost if wrong: rare confusion in shared groups, harmless (admin-only anyway)
Ruling: worked on main, no worktree — established project practice, deploys from main
Final: minor (deferred): timing-safe secret compare
Final: minor (deferred): 405 vs 404 on wrong-method webhook
Final: minor (deferred): tgpost key normalization for exotic group names
Final: minor (deferred): creator-branch getChatMember untested (same path as admin)
Final: minor (deferred): upstream volatile fields could churn hash — projection limited to 7 stable fields
