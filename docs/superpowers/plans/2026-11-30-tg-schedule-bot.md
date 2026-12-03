# TG-бот розкладу Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Бот у чатах постить таблицю пар на завтра, чек кожні 15 хв, пости тільки по факту змін.

**Architecture:** Все на цьому ж воркері: webhook `POST /api/tg/webhook` приймає апдейти Телеграма, підписки лежать у KV `PUSH_SUBS` з префіксом `tg:`, крон кожні 15 хв звіряє хеш завтрашнього розкладу з останнім постом.

**Tech Stack:** Cloudflare Workers (існуючий worker.js), Telegram Bot API (sendMessage/getChatMember/setWebhook), KV, HTML-форматування Телеграма.

**Spec:** `docs/superpowers/specs/2026-11-30-tg-schedule-bot-design.md`

## Global Constraints

- Токен бота тільки в секреті воркера TELEGRAM_BOT_TOKEN, ніколи в репо.
- Webhook звіряє заголовок X-Telegram-Bot-Api-Secret-Token з секретом TG_WEBHOOK_SECRET.
- Пост тільки по факту: зʼявились пари або змінився хеш; порожній день — мовчати.
- Тихі години 23:00–07:00 за Києвом: зміни копляться, один пост о 07:00.
- Київський час тільки через timeZone 'Europe/Kyiv', ніяких ручних +2/+3.
- KV-запис tgpost тільки коли хеш змінився.
- /group в груповому чаті приймається тільки від адміна чату (getChatMember: administrator/creator).

## Review Focus

- Апдейт без message (edited_message, callback_query) — ігнорувати мовчки, 200 OK.
- /group з неіснуючою групою — відповісти помилкою, в KV не писати.
- Група перейменована/видалена на боці коледжу — наступний чек шле «групу не знайдено» один раз і знімає підписку.
- Telegram 429/flood — не ретраїти в циклі, лишити на наступний тік крона.
- Пара без часу/аудиторії — форматер не ламається, рядок все одно рівний.

---

### Task 1: TG-база: відправка, київський час, форматер таблиці

**Files:**
- Modify: `worker.js` (додати секцію --- TG --- перед export default: TG_API, tgSend, kyivParts, formatTgTable, sha256Hex вже є — перевикористати)
- Test: `test/tg-table.test.mjs`

**Interfaces:**
- Consumes: sha256Hex(text) — вже є в worker.js; дані розкладу того ж формату що drawSchedule (status/schedule[]/progress ігнор).
- Produces: tgSend(env, chatId, html) -> {ok, status}; kyivParts(nowMs) -> {hour, dateISO, ymd}; formatTgTable(data, label, dateISO) -> string (HTML, <b><code>, довжина < 4000); tgHash(data) -> hex.

- [ ] **Step 1: Write the failing test**
  test/tg-table.test.mjs витягує formatTgTable з worker.js через regex + new Function (як qr-token.test.mjs): порожній schedule -> «пар немає»; 2 пари з isReplacement -> є рядок ЗАМІНА; час 8:00-9:00 -> 08:00–9:00; junk '---' викладача -> 'Кабінет не уточнено'; довжина < 4000.
- [ ] **Step 2: Run test to verify it fails**
  Run: `node test/tg-table.test.mjs` Expected: FAIL (функції нема в worker.js)
- [ ] **Step 3: Implement tgSend + kyivParts + formatTgTable + tgHash in worker.js**
- [ ] **Step 4: Run test to verify it passes**
  Run: `node test/tg-table.test.mjs && npm test` Expected: PASS все
- [ ] **Step 5: Commit**
  `git add test/tg-table.test.mjs worker.js && git commit -m "feat(tg): table formatter and sender"`

### Task 2: Webhook і команди підписки

**Files:**
- Modify: `worker.js` (handleTgUpdate + роут POST /api/tg/webhook з перевіркою секрету)
- Test: `test/tg-webhook.test.mjs`

**Interfaces:**
- Consumes: tgSend з Task 1; KV env.PUSH_SUBS (ключі tg:<chat_id> -> {kind:'g'|'t', key, addedAt}).
- Produces: handleTgUpdate(env, update) -> {handled:boolean, reply?:string}.

- [ ] **Step 1: Write the failing test**
  Мок-env {PUSH_SUBS: Map-based, TG tokens}: /start -> help-текст; /group без аргументу -> підказка; /group К-12 (адмін) -> запис tg:123 + підтвердження; /group від не-адміна в групі -> відмова без запису; /stop -> видалення; лівий апдейт без message -> {handled:false}.
- [ ] **Step 2: Run test to verify it fails**
  Run: `node test/tg-webhook.test.mjs` Expected: FAIL
- [ ] **Step 3: Implement handleTgUpdate + роут; адмінство через getChatMember (group/supergroup), в особистих — без перевірки**
- [ ] **Step 4: Run test to verify it passes**
  Run: `node test/tg-webhook.test.mjs && npm test` Expected: PASS
- [ ] **Step 5: Commit**
  `git add test/tg-webhook.test.mjs worker.js && git commit -m "feat(tg): webhook and subscriptions"`

### Task 3: Крон кожні 15 хв + тихі години

**Files:**
- Modify: `worker.js` (checkTg(env): перелік tg:*, tomorrow за Києвом, fetch розкладу тим же passThrough-шляхом що /api/schedule, hash, пости), `wrangler.toml` (додати */15 тригер, лишити існуючі)
- Test: `test/tg-cron.test.mjs`

**Interfaces:**
- Consumes: tgSend, kyivParts, formatTgTable, tgHash з Task 1; записи tg: з Task 2.
- Produces: checkTg(env) -> {checked, posted, skipped}.

- [ ] **Step 1: Write the failing test**
  Сценарії на моках: пар не було і нема -> skipped, KV не пишеться; зʼявились -> posted + KV tgpost записано; хеш той самий -> skipped без запису; хеш інший -> posted апдейт; ніч 23–07 -> нічого не шлеться, прапорець pending; 07:00 з pending -> один пост.
- [ ] **Step 2: Run test to verify it fails**
  Run: `node test/tg-cron.test.mjs` Expected: FAIL
- [ ] **Step 3: Implement checkTg + виклик з scheduled() поруч з push-перевірками; тихі години через kyivParts**
- [ ] **Step 4: Run test to verify it passes**
  Run: `node test/tg-cron.test.mjs && npm test` Expected: PASS
- [ ] **Step 5: Commit**
  `git add test/tg-cron.test.mjs worker.js wrangler.toml && git commit -m "feat(tg): 15m cron with quiet hours"`

### Task 4: Секрети, webhook, деплой

**Files:**
- Modify: `wrangler.toml` (перевірка), `README.md` (розділ про бота: команди, хто налаштовує)

- [ ] **Step 1: Згенерувати TG_WEBHOOK_SECRET і покласти обидва секрети**
  Run: `npx wrangler secret put TG_WEBHOOK_SECRET` (значення — рандом 32 hex). TELEGRAM_BOT_TOKEN вже лежить.
- [ ] **Step 2: Deploy**
  Run: `npx wrangler deploy` Expected: CURRENT Version ID новий
- [ ] **Step 3: Поставити webhook**
  Run: curl POST https://api.telegram.org/bot<TOKEN>/setWebhook {url: https://edupulse-pwa.olehnana1236.workers.dev/api/tg/webhook, secret_token, allowed_updates: [message]} Expected: {"ok":true}
- [ ] **Step 4: Жива перевірка**
  В тестовому чаті: /start -> help; /group К-12 -> підтвердження. Expected: обидві відповіді приходять.
- [ ] **Step 5: Push + commit доки**
  `git add README.md && git commit -m "docs(tg): bot setup" && git push origin main`
