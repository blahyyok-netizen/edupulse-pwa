# Як це працює і API коледжу

```
Браузер ──► Cloudflare Worker (ваш origin)
                ├──► tt.sclnau.com.ua      розклад, групи, контакти, реквізити (публічні)
                ├──► tt-api.sclnau.com.ua  кабінет коледжу: журнал за токеном, журнал і QR для батьків, налаштування входу
                ├──► identitytoolkit.googleapis.com  сесія Firebase коледжу
                ├──► sclnau.com.ua/wp-json     новини (WordPress REST)
                └──► KV                     підписки на push і знімки оцінок

Хронологія (двічі на годину) ──► журнал ──► порівняння зі знімком ──► push-сервіс (FCM/Mozilla)
```

Розклад, новини, контакти й реквізити воркер лише проксіює з публічних ендпоінтів коледжу. Журнал і вхід — лише за токеном самого користувача; POST-запити, які змінюють підписки на сповіщення, перевіряють `Origin`.

## API коледжу: повний перелік можливостей

Кабінет `tt-api.sclnau.com.ua` — це FastAPI з відкритою схемою `/openapi.json` («EduPulse Parent Mode API», v1.0.0): **39 шляхів, 41 операція**. Нижче — все, що він уміє, і що з цього бере застосунок.

**Батьківський режим**

| Операція | Доступ | Використовуємо |
|---|---|---|
| `POST /parent/qr/create` | токен студента | ні — QR генерує офіційний застосунок студента |
| `POST /parent/qr/activate` | публічний | так — `qr_token` (мін. 10 символів) → `parent_access_token` + `expires_in_seconds` |
| `GET /parent/journal` | батьківський токен | так |
| `GET /parent/schedule?date=` | батьківський токен | ні — схема відповіді порожня, перевірити без справжнього QR неможливо |
| `GET /parent/schedule/dates` | батьківський токен | ні — з тієї ж причини |
| `POST /parent/token/revoke` | публічний (токен у тілі) | так — «Відв'язати» |

**Студентський журнал і сесія**

| Операція | Доступ | Використовуємо |
|---|---|---|
| `GET /journal/me` | Firebase id-токен | так |
| `GET /workspace/profile` | токен | ні — віддає `exists`, `active`, `suspended`, `archived`, ПІБ, групу, роль; придатний, щоб завершувати сесію заблокованого акаунта |
| `GET /workspace/admin-status` | токен | ні |
| `POST /workspace/cache/invalidate` | токен | ні |
| `GET /admin/auth/config` | **публічний** | так — звідси беремо `google_client_id` і `workspace_domain` |

**Пристрої та сповіщення коледжу** (власна система коледжу, окрема від нашого web push)

| Операція | Доступ | Використовуємо |
|---|---|---|
| `POST /devices/register` | токен | ні — `token`, `role`, `target`, `schedule_mode`, `platform`, `app_version` |
| `POST /devices/unregister` | токен | ні |
| `GET /notifications/status` | **публічний** | ні — показує `enabled`, `last_run_at`, кількість токенів і результати останнього проходу |
| `POST /notifications/test` | токен | ні |
| `POST /notifications/receipts` | токен | ні — підтвердження `received`/`opened` |
| `POST /news/notify` | публічний, але з HMAC-SHA256 підписом | ні |
| `GET /health` | **публічний** | ні — стан кожного методу й залежностей (`database`, `schedule_api`, `journal_api`, `google_workspace`, `firebase`) |

У схемі є `PushAndroidPayload`, `PushApnsPayload` і **`PushWebpushPayload`** (`link`, `headers`, `data`) — тобто кабінет коледжу технічно вміє надсилати й веб-push, не лише Android/iOS. Ми цього не торкаємося: реєстрація пристрою потребує токена користувача й фактично означає підписати застосунок на розсилку коледжу.

**Адміністрування та аналітика** — `GET /admin/me`, `/admin/devices`, `/admin/notifications/history` (+ receipts), CRUD `/admin/notification-templates`, `POST /admin/notifications/send`, `POST /analytics/events` і 13 звітів `/admin/analytics/*` (огляд, часові ряди, функції, екрани, користувачі, таймлайн, помилки, воронка, частота, retention). Усе під bearer-токеном з роллю адміністратора. **Не використовуємо і не досліджуємо:** це чужі адмінські дані, а не можливості для студента чи батька.

**Публічні джерела поза кабінетом**

- `tt.sclnau.com.ua` (PHP): `/student/getGroups.php`, `/getScheduleDates.php`, `/student/GetStudent.php`, `/teacher/getTeacherList.php`, `/teacher/GetTeacher.php`, `/others/contacts.json`, `/others/payments.json` — усе беремо.
- `sclnau.com.ua/wp-json/wp/v2` — новини WordPress, беремо.
- `identitytoolkit.googleapis.com` — Firebase-проєкт коледжу `edupulse-main`: `accounts:lookup`, `accounts:refresh`, `/v1/projects` (перелік «Authorized domains»).

Дві особливості схеми, які ламають наївний клієнт:

1. `detail` у помилці — **рядок** для доменних помилок, але **масив** об'єктів `{type, loc, msg, input, ctx}` для `422`. `String(detail)` на масиві дає `[object Object]` просто в обличчя користувачу, тому воркер збирає `msg` з елементів.
2. Відповіді `GET /parent/schedule`, `/parent/schedule/dates` і низки адмінських звітів описані порожньою схемою `{}` — форма даних не задокументована, тож будувати на них UI навмання не можна.
