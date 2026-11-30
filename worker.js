import indexHtml from './index.html';
import stylesCss from './styles.css';
import appJs from './app.js';
import manifestJson from './manifest.webmanifest';
import swJs from './sw.js';
import icon192 from './icon-192.png';
import icon512 from './icon-512.png';
import appleIcon from './apple-touch-icon.png';
import { encryptPush, generateEcdhKeyPair, signVapidJwt, b64uDecode } from './webpush.mjs';
import { domainAllowed } from './auth-domains.mjs';

const TT = 'https://tt.sclnau.com.ua';
const TT_API = 'https://tt-api.sclnau.com.ua';

// Firebase-проєкт коледжу. Ці ідентифікатори публічні за своєю природою: ті самі,
// що вбудовані в офіційний застосунок EduPulse (Google OAuth-клієнт і web-ключ
// Firebase). Єдиний секрет у проекті — приватний ключ VAPID.
const GOOGLE_CLIENT_ID = '510124052044-i8hhrh7s4ijmfn0jstm2hktghp94pvup.apps.googleusercontent.com';
const FIREBASE_API_KEY = 'AIzaSyD2QDru_xQHFAZ1rad97jnUi-DEcnTR0Rw';
const FIREBASE_AUTH_DOMAIN = 'edupulse-main.firebaseapp.com';
const FIREBASE_PROJECT_ID = 'edupulse-main';
const FIREBASE_APP_NAME = '[DEFAULT]';
const WORKSPACE_DOMAIN = 'sclnau.com.ua';
const WP = 'https://sclnau.com.ua/wp-json/wp/v2';

// TT_URL — перевизначення бази старого PHP-сайту для локальних тестів.
function ttPhpBase(env) {
  return (env && env.TT_URL) || TT;
}

// TT_API_URL — перевизначення бази кабінету коледжу (mock у test/push.e2e.mjs).
function ttApiBase(env) {
  return (env && env.TT_API_URL) || TT_API;
}

// FIREBASE_API_URL — те саме для Firebase.
function firebaseBase(env) {
  return (env && env.FIREBASE_API_URL) || 'https://identitytoolkit.googleapis.com';
}


// Публічний ключ VAPID — він і так роздається браузерам. Приватний лежить у секреті
// воркера (VAPID_PRIVATE_KEY), його генерує scripts/gen-vapid-keys.mjs.
const VAPID_PUBLIC_KEY = 'BD9WRsrpsAahSZYjE3IOWnJCUpzY0l0jV_-HD6pyAwTz0uZSUnewbMc9N-JvMy3lRBc-TOoW4H-zzxLT2RSAd3o';
const VAPID_SUBJECT = 'mailto:admin@sclnau.com.ua';
const PUSH_PREFIX = 'sub:';
const PUSH_KEEP_ENTRIES = 2000;

function toText(v) {
  return typeof v === 'string' ? v : new TextDecoder().decode(v);
}

function toBytes(v) {
  if (typeof v === 'string') {
    const out = new Uint8Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v.charCodeAt(i) & 0xff;
    return out;
  }
  return v;
}

function hashOf(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const INDEX_HTML = toText(indexHtml);
const STYLES_CSS = toText(stylesCss);
const APP_JS = toText(appJs);
const MANIFEST = toText(manifestJson);
const SW_JS = toText(swJs);

// Версія = хеш вмісту. Змінюється разом із кодом, тому кеш у браузері та в service worker
// скидається сам, без ручного "?v=N".
const VERSION = hashOf(INDEX_HTML + APP_JS + STYLES_CSS + SW_JS + MANIFEST);

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function toApiDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
  return m ? m[3] + '.' + m[2] + '.' + m[1] : d;
}

function isSameOrigin(request, origin) {
  const o = request.headers.get('origin');
  return !o || o === origin;
}

// Сервер коледжу час від часу не відповідає на рівні з'єднання (не 5xx, а обрив).
// Без цього лову воркер падав би з 1101 і віддавав HTML замість JSON.
const UPSTREAM_DOWN = { error: 'Upstream unavailable', details: 'Сервер коледжу недоступний — спробуйте ще раз' };

async function passThrough(upstream, pathAndQuery, opts = {}) {
  const fetchOpts = Object.assign({}, opts);
  fetchOpts.headers = Object.assign({ 'user-agent': 'okhttp/4.12.0' }, opts.headers || {});
  let res;
  try {
    res = await fetch(upstream + pathAndQuery, fetchOpts);
  } catch (e) {
    return json(UPSTREAM_DOWN, 502);
  }
  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: {
      'content-type': res.headers.get('content-type') || 'application/json',
      'cache-control': res.ok ? 'public, max-age=60' : 'no-store',
    },
  });
}

// FastAPI віддає detail або рядком, або масивом помилок валідації (422).
// String(масив) дав би «[object Object]» просто в обличчя користувачу.
function apiDetail(data, fallback) {
  const d = data && data.detail;
  if (typeof d === 'string' && d) return d;
  if (Array.isArray(d)) {
    const msgs = d.map((e) => (e && e.msg) || '').filter(Boolean);
    if (msgs.length) return msgs.join('; ');
  }
  return fallback;
}

function assetHeaders(contentType, url) {
  const v = url.searchParams.get('v');
  const immutable = v && v === VERSION;
  return {
    'content-type': contentType,
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
  };
}

// --- Вхід через Google (Firebase) ---

let authConfig = null;
let authConfigAt = 0;

async function getAuthConfig(env) {
  // Кеш із строком життя: якщо кабінет лежав у момент першого запиту, запасні
  // значення не мають лишитися в ізоляті воркера назавжди.
  if (authConfig && Date.now() - authConfigAt < 10 * 60 * 1000) return authConfig;
  try {
    const res = await fetch(ttApiBase(env) + '/admin/auth/config');
    if (res.ok) {
      const data = await res.json();
      if (data && data.workspace_domain) {
        authConfig = data;
        authConfigAt = Date.now();
      }
    }
  } catch (e) { }
  if (!authConfig) authConfig = { google_client_id: GOOGLE_CLIENT_ID, workspace_domain: WORKSPACE_DOMAIN };
  return authConfig;
}

// Перелік доменів, з яких Firebase-проєкт дозволяє вхід. Той самий список
// Firebase бере в /v1/projects, коли iframe авторизації перевіряє, чи може
// сторінка, що його відкрила, отримати подію входу. Змінити цей список може
// лише адміністратор проєкту, тож ми його читаємо, а не підміняємо.
let domainCache = null;

async function firebaseAuthorizedDomains(env) {
  if (domainCache && Date.now() - domainCache.at < 60 * 1000) return domainCache.list;
  try {
    const res = await fetch(firebaseBase(env) + '/v1/projects?key=' + FIREBASE_API_KEY);
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.authorizedDomains) && data.authorizedDomains.length) {
        domainCache = { list: data.authorizedDomains, at: Date.now() };
        return domainCache.list;
      }
    }
  } catch (e) { }
  return domainCache ? domainCache.list : [];
}

// Перевірка токена на боці Firebase: відповідь приходить лише для справжнього
// токена цього проєкту (підпис перевіряє сам Firebase).
async function firebaseLookup(env, idToken) {
  const res = await fetch(firebaseBase(env) + '/v1/accounts:lookup?key=' + FIREBASE_API_KEY, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ idToken }),
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  const users = data && Array.isArray(data.users) ? data.users : [];
  return users[0] || null;
}

// Твердження токена без підпису — лише щоб дізнатися термін дії.
function jwtClaims(token) {
  try {
    const part = String(token).split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
  } catch (e) {
    return null;
  }
}

// Оновлення сесії: refresh-токен -> новий id-токен (живе до години).
async function firebaseRefresh(env, refreshToken) {
  return fetch(firebaseBase(env) + '/v1/accounts:refresh?key=' + FIREBASE_API_KEY, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  });
}

// Обмін коду, який Google віддав на зворотному адресі, на токен Firebase-проєкту
// коледжу. Так само робить Firebase SDK: postBody — це «code=…&providerId=…»,
// requestUri — адреса, на яку Google повернув код.
async function firebaseSignInWithIdp(env, postBody, requestUri, sessionId) {
  const payload = {
    postBody,
    requestUri: requestUri || ('https://' + FIREBASE_AUTH_DOMAIN + '/__/auth/handler'),
    returnSecureToken: true,
    returnIdpCredential: true,
  };
  if (sessionId) payload.sessionId = sessionId;
  const res = await fetch(firebaseBase(env) + '/v1/accounts:signInWithIdp?key=' + FIREBASE_API_KEY, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data || !data.idToken) return null;
  return {
    idToken: data.idToken,
    refreshToken: data.refreshToken || null,
    expiresIn: Number(data.expiresIn || 3600),
  };
}

// --- Журнал ---
//
// Кабінет коледжу (tt-api) не описує формат відповіді в OpenAPI, тож приводимо її
// до стабільної структури {journal: [...]}, яку вже вміє малювати застосунок.

function firstArray(obj, keys) {
  if (Array.isArray(obj)) return obj;
  if (!obj || typeof obj !== 'object') return [];
  for (const k of keys) if (Array.isArray(obj[k])) return obj[k];
  return [];
}

function markValue(entry) {
  const raw = entry.mark !== undefined ? entry.mark : entry.mark_value;
  if (raw !== null && raw !== undefined && typeof raw === 'object') {
    const v = raw.value !== undefined ? raw.value : raw.mark;
    return v === null || v === undefined || v === '' ? null : { value: String(v), comment: raw.comment || '' };
  }
  const v = raw !== undefined && raw !== null ? raw
    : entry.value !== undefined ? entry.value
    : entry.grade !== undefined ? entry.grade : null;
  return v === null || v === undefined || v === '' ? null : { value: String(v), comment: '' };
}

function normalizeJournal(data) {
  const disciplines = firstArray(data, ['journal', 'disciplines', 'subjects', 'items']);
  return {
    journal: disciplines.map((d) => {
      let sessions = firstArray(d, ['sessions', 'lessons', 'classes']);
      // Плоска структура: предмет одразу містить записи без обгортки «заняття».
      if (!sessions.length) {
        const flat = firstArray(d, ['entries', 'marks', 'records']);
        if (flat.length) sessions = [{ date: d.date || '', entries: flat }];
      }
      return {
        discipline_id: d.discipline_id !== undefined ? d.discipline_id : (d.id !== undefined ? d.id : null),
        discipline: d.discipline || d.discipline_name || d.name || d.title || 'Предмет',
        teacher: d.teacher || d.teacher_name || d.teacher_full_name || '',
        sessions: sessions.map((s) => ({
          date: s.date || s.date_str || s.lesson_date || '',
          pair_number: s.pair_number !== undefined ? s.pair_number : (s.pair !== undefined ? s.pair : (s.number !== undefined ? s.number : null)),
          entries: firstArray(s, ['entries', 'marks', 'records']).map((e) => ({
            number: e.number !== undefined ? e.number : null,
            kind: e.kind || e.kind_of || 'lesson',
            type: e.type || e.type_of || e.assessment_type || '',
            mark: markValue(e),
            topic: e.topic || '',
            homework: e.homework || '',
            self_study: e.self_study || '',
          })),
        })),
      };
    }),
  };
}

// Свой журнал за токеном користувача.
async function fetchMyJournal(env, token) {
  try {
    const res = await fetch(ttApiBase(env) + '/journal/me', {
      headers: { authorization: 'Bearer ' + token, 'user-agent': 'okhttp/4.12.0' },
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data ? normalizeJournal(data) : null;
  } catch (e) {
    return null;
  }
}

// --- Батьківський доступ ---
//
// Коледж сам зробив цей шлях: студент у своєму застосунку генерує QR
// (`/parent/qr/create` — під його токеном), а батько той QR активує. Активація
// публічна й не потребує входу Google, тож працює з будь-якого домену і на
// будь-якому телефоні, включно з iPhone. Саме токен і є згода студента: без
// його коду чужого журналу не існує.

async function parentActivate(env, code) {
  const res = await fetch(ttApiBase(env) + '/parent/qr/activate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'okhttp/4.12.0' },
    body: JSON.stringify({ qr_token: code }),
  }).catch(() => null);
  if (!res) return { error: 'Сервер коледжу недоступний', status: 502 };
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // 422 = кабінет не прийняв рядок (у схемі qr_token має minLength 10).
    const known = {
      404: 'Коду такого немає — сгенеруйте новий QR (він короткоживучий)',
      410: 'Термін дії коду минув — сгенеруйте новий QR',
      422: 'Код із QR неповний або пошкоджений — вставте весь рядок цілком',
    };
    return { error: known[res.status] || apiDetail(data, 'Не вдалося активувати код'), status: res.status };
  }
  if (!data || !data.parent_access_token) return { error: 'Сервер не повернув доступ', status: 502 };
  return { token: data.parent_access_token, expiresIn: Number(data.expires_in_seconds || 0) || null };
}

async function parentJournal(env, token) {
  const res = await fetch(ttApiBase(env) + '/parent/journal', {
    headers: { authorization: 'Bearer ' + token, 'user-agent': 'okhttp/4.12.0' },
  }).catch(() => null);
  if (!res) return { status: 0 };
  if (!res.ok) return { status: res.status };
  const data = await res.json().catch(() => null);
  return { status: 200, journal: data ? normalizeJournal(data) : null };
}

// Використовується хронологією: тут достатньо «є журнал / немає журналу».
async function fetchParentJournal(env, token) {
  return (await parentJournal(env, token)).journal || null;
}

async function parentRevoke(env, token) {
  const res = await fetch(ttApiBase(env) + '/parent/token/revoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'okhttp/4.12.0' },
    body: JSON.stringify({ parent_access_token: token }),
  }).catch(() => null);
  return !!res && res.ok;
}

// --- Сповіщення (Web Push) ---

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function listKvKeys(kv, prefix) {
  const names = [];
  let cursor;
  do {
    const res = await kv.list({ prefix, cursor });
    for (const k of res.keys) names.push(k.name);
    cursor = res.list_complete ? null : res.cursor;
  } while (cursor);
  return names;
}

// Сесія підписника: id-токен протухає за годину, тож тримаємо в KV і refresh-токен,
// і оновлений id-токен. Батьківський доступ — окрема гілка: там токен видає сам
// кабінет і він не оновлюється, бо батько не входить через Google.
// null = сервер тимчасово недоступний (підписку лишаємо), {dead:true} = доступ
// справді закінчився (запис можна видаляти).
async function sessionFor(env, sub) {
  if (sub.parentToken) {
    if (sub.parentExpires && sub.parentExpires <= Date.now()) return { dead: true };
    return { token: sub.parentToken, changed: false, parent: true };
  }
  if (sub.idToken && sub.idTokenExpires && sub.idTokenExpires > Date.now() + 60000) {
    return { token: sub.idToken, refreshToken: sub.refreshToken, changed: false };
  }
  if (!sub.refreshToken) return { dead: true };
  const res = await firebaseRefresh(env, sub.refreshToken).catch(() => null);
  if (!res) return null;
  // 400 від Firebase = refresh-токен відкликаний або прострочений. Інші збої
  // (5xx, обрив мережі) сесію не вбивають — інакше одна аварія Google знищила б
  // усі підписки.
  if (res.status === 400) return { dead: true };
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data || !data.id_token) return null;
  sub.idToken = data.id_token;
  sub.idTokenExpires = Date.now() + (Number(data.expires_in || 3600) - 60) * 1000;
  if (data.refresh_token) sub.refreshToken = data.refresh_token;
  return { token: sub.idToken, refreshToken: sub.refreshToken, changed: true };
}

// Карта оцінок журналу: ключ заняття -> підпис його записів.
// Порядок записів у відповіді API не гарантований, тому підпис будуємо з відсортованих
// частин — інакше одна й та сама пара щоразу виглядала б як «нова оцінка».
const FS = '\u001f';
const RS = '\u001e';
// Формат ключа знімка. Назва предмета в ключі обов'язкова: кабінет може не дати
// discipline_id, і тоді два різні предмети з тією самою датою злиплися б в один
// запис, а сповіщення назвало б чужий предмет.
const MARKS_V = 2;

function collectMarks(journal) {
  const marks = {};
  const meta = {};
  const disciplines = journal && Array.isArray(journal.journal) ? journal.journal : [];
  disciplines.forEach((d) => {
    const sessions = Array.isArray(d.sessions) ? d.sessions : [];
    sessions.forEach((s) => {
      const entries = Array.isArray(s.entries) ? s.entries : [];
      const parts = entries.map((e) => [
        e.number == null ? '' : String(e.number),
        e.kind || '',
        e.type || '',
        e.mark && e.mark.value ? String(e.mark.value) : '',
      ].join(FS)).sort();
      const key = [s.date || '', d.discipline_id ?? '', d.discipline || '', s.pair_number ?? ''].join('|');
      marks[key] = marks[key] ? marks[key].split(RS).concat(parts).sort().join(RS) : parts.join(RS);
      meta[key] = { discipline: d.discipline || 'Предмет', date: s.date || '', pair: s.pair_number };
    });
  });
  return { marks, meta };
}

// Лишаємо останні N записів (ключ починається з дати, тож порядок — хронологічний).
// Важливо не різати за «сьогодні»: у семестрі журнал може не оновлюватись місяцями,
// і тоді знімок спорожніє, а перша перевірка пришле купу «нових» оцінок.
function pruneMarks(marks) {
  const keys = Object.keys(marks).sort();
  if (keys.length <= PUSH_KEEP_ENTRIES) return marks;
  const out = {};
  for (const k of keys.slice(keys.length - PUSH_KEEP_ENTRIES)) out[k] = marks[k];
  return out;
}

function pushText(change) {
  const m = change.meta;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(m.date) ? m.date.slice(8) + '.' + m.date.slice(5, 7) : '';
  const pair = m.pair ? ', ' + m.pair + ' пара' : '';
  // «нб» і «нбп» — це відсутність, а не оцінка (так їх пояснює застосунок коледжу).
  const v = String(change.value).toLowerCase();
  const mark = v === 'нб' ? 'не був' : v === 'нбп' ? 'не був з поважної причини' : 'оцінка ' + change.value;
  const what = m.kind === 'assessment' ? (m.type || 'оцінювання') : '';
  return m.discipline + (date ? ' (' + date + pair + ')' : '') + ' — ' + mark + (what ? ', ' + what : '');
}

async function sendPush(env, sub, payload, keyPair) {
  const priv = env && env.VAPID_PRIVATE_KEY;
  if (!priv) return { ok: false, status: 0, error: 'no vapid key' };
  let audience;
  try {
    audience = new URL(sub.endpoint).origin;
  } catch (e) {
    return { ok: false, status: 0, error: 'bad endpoint' };
  }
  const token = await signVapidJwt({
    privateKeyRaw: b64uDecode(priv),
    publicKeyRaw: b64uDecode(VAPID_PUBLIC_KEY),
    audience,
    subject: VAPID_SUBJECT,
  });
  const body = await encryptPush({
    plaintext: JSON.stringify(payload),
    p256dh: sub.p256dh,
    auth: sub.auth,
    keyPair,
  });
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      authorization: 'vapid t=' + token + ', k=' + VAPID_PUBLIC_KEY,
      ttl: '43200',
      urgency: 'normal',
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      'content-length': String(body.length),
      'crypto-key': 'dh=' + sub.p256dh,
    },
    body,
  });
  return { ok: res.ok, status: res.status };
}

// Порівняння знімків: ключі сортуємо, бо порядок об'єктів залежить від порядку
// відповіді API, а значення вже відсортовано під час збору.
function snapshotEq(a, b) {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return false;
    if (a[ka[i]] !== b[kb[i]]) return false;
  }
  return true;
}

// Перевіряє журнал одного підписника і надсилає сповіщення про нові оцінки.
async function checkSubscription(env, sub, keyPair, journal) {
  const { marks, meta } = collectMarks(journal);
  const prev = sub.marks || {};
  const prevCount = Object.keys(prev).length;
  const newCount = Object.keys(marks).length;

  // Знімок старого формату: ключі інші, тож різниця була б суцільною.
  // Перезбираємо його мовчки — інакше всі підписники отримали б лавину сповіщень.
  if (sub.marksV !== MARKS_V) {
    sub.marks = pruneMarks(marks);
    sub.marksV = MARKS_V;
    return { dead: false, changed: true, notify: false };
  }
  // Базового знімка ще немає — зберігаємо його мовчки, без сповіщень.
  if (!prevCount) {
    sub.marks = pruneMarks(marks);
    return { dead: false, changed: true, notify: false };
  }
  // Сервер віддав менше занять, ніж було в знімку — відповідь обрізана.
  // Ігноруємо такий цикл, інакше наступного разу «зайві» оцінки
  // виглядатимуть як нові й прийдуть фальшиві сповіщення.
  if (newCount < prevCount) return { dead: false, changed: false, notify: false };

  const changes = [];
  for (const key of Object.keys(marks)) {
    const before = (prev[key] || '').split(RS).filter(Boolean);
    if (before.join(RS) === marks[key]) continue;
    const seen = new Set(before);
    for (const part of marks[key].split(RS).filter(Boolean)) {
      if (seen.has(part)) continue;
      const fields = part.split(FS);
      const value = fields[3] || '';
      if (!value) continue;
      changes.push({
        key,
        value,
        meta: Object.assign({}, meta[key], { kind: fields[1], type: fields[2] }),
      });
    }
  }
  if (changes.length) {
    const payload = {
      title: changes.length === 1 ? 'Новий запис у журналі' : 'Нові записи в журналі: ' + changes.length,
      body: changes.slice(0, 3).map(pushText).join('\n') + (changes.length > 3 ? '\n…' : ''),
      url: sub.parentToken ? '/#/parent' : '/#/journal',
      tag: 'journal',
    };
    const res = await sendPush(env, sub, payload, keyPair);
    if (res.status === 404 || res.status === 410) return { dead: true };
  }
  const next = pruneMarks(marks);
  const changed = !snapshotEq(prev, next);
  sub.marks = next;
  return { dead: false, changed, notify: changes.length > 0 };
}


// --- Telegram-бот розкладу ---
//
// Один пост на завтра в підписані чати, чек кожні 15 хв, пости тільки по факту змін.
// Токен — секрет воркера TELEGRAM_BOT_TOKEN, у репо його нема.
const TG_API = 'https://api.telegram.org';

function escTg(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Київський час без ручних +2/+3: DST рахує сам Intl.
function kyivParts(nowMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: 'numeric', hour12: false,
  }).formatToParts(new Date(nowMs));
  const get = (t) => (parts.find((x) => x.type === t) || {}).value || '';
  return { hour: Number(get('hour')) % 24, dateISO: get('year') + '-' + get('month') + '-' + get('day') };
}

function tgJunk(v) {
  const t = String(v || '').trim();
  return !t || /^[-—–.·*…]+$/.test(t);
}

function tgTime(t) {
  return String(t || '').replace(/-/g, '\u2013').replace(/\b(\d):/g, '0$1:');
}

// Таблиця — моноширинний блок, HTML-режим Телеграма. Порожній день — короткий рядок,
// рішення мовчати приймає крон, а не форматер.
const TG_WD = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

function tgHeadDate(dateISO) {
  const d = new Date((dateISO || '') + 'T00:00:00Z');
  if (isNaN(d)) return String(dateISO || '');
  return TG_WD[d.getUTCDay()] + ' ' + String(d.getUTCDate()).padStart(2, '0') + '.' + String(d.getUTCMonth() + 1).padStart(2, '0');
}

function formatTgTable(data, label, dateISO) {
  const head = '<b>' + escTg(label || '') + ' \u00b7 ' + escTg(tgHeadDate(dateISO)) + '</b>';
  const list = (data && Array.isArray(data.schedule) ? data.schedule : []).slice()
    .sort((a, b) => (a.pairNumber || 0) - (b.pairNumber || 0));
  if (!list.length) return head + '\nпар немає';
  const div = '\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500';
  let blocks = list.map((x, i) => {
    const n = (x.pairNumber !== null && x.pairNumber !== undefined && String(x.pairNumber).trim() !== '') ? x.pairNumber : (i + 1);
    const meta = [];
    if (!tgJunk(x.teacher)) meta.push(x.teacher);
    if (!tgJunk(x.room)) meta.push('ауд. ' + x.room);
    const where = meta.length ? meta.join(' \u00b7 ') : 'Кабінет не уточнено';
    const rep = x.isReplacement ? ' [ЗАМІНА]' : '';
    return n + ' \u00b7 ' + tgTime(x.time) + ' \u00b7 ' + (x.subject || '—') + rep + '\n   ' + where;
  });
  let tail = '';
  while (blocks.length > 1 && (blocks.join('\n' + div + '\n').length > 3800)) blocks.pop();
  if (blocks.length < list.length) tail = '\n' + div + '\n\u2026 (ще ' + (list.length - blocks.length) + ' пар)';
  return head + '\n<pre>' + escTg(blocks.join('\n' + div + '\n') + tail) + '</pre>';
}


async function tgSend(env, chatId, html) {
  const token = env && env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, status: 0, error: 'no token' };
  const res = await fetch(TG_API + '/bot' + token + '/sendMessage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: 'HTML' }),
  }).catch(() => null);
  if (!res) return { ok: false, status: 0, error: 'network' };
  return { ok: res.ok, status: res.status };
}

const TG_HELP = 'Розклад у чат: один пост на завтра + зміни.\n\n/group К-12 — підписати цей чат\n/today — розклад на сьогодні\n/tomorrow — розклад на завтра\n/stop — відписати\n/help — це повідомлення';

async function tgIsAdmin(env, chatId, userId) {
  const token = env && env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;
  const res = await fetch(TG_API + '/bot' + token + '/getChatMember', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, user_id: userId }),
  }).catch(() => null);
  if (!res) return false;
  const d = await res.json().catch(() => null);
  const st = d && d.result && d.result.status;
  return st === 'administrator' || st === 'creator';
}

async function tgGroups(env) {
  const res = await fetch(ttPhpBase(env) + '/student/getGroups.php', {
    headers: { 'user-agent': 'okhttp/4.12.0' },
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data || !Array.isArray(data.groups)) return null;
  return data.groups.flatMap((d) => (d.groups || []).map((g) => String(g)));
}

function tgAuthorized(env, secret) {
  return !!(env && env.TG_WEBHOOK_SECRET && secret && secret === env.TG_WEBHOOK_SECRET);
}

async function handleTgUpdate(env, update) {
  const msg = update && update.message;
  if (!msg || typeof msg.text !== 'string') return { handled: false };
  const chat = msg.chat || {};
  const chatId = chat.id;
  if (chatId === undefined || chatId === null) return { handled: false };
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const text = msg.text.trim();
  const userId = msg.from && msg.from.id;
  const kv = env && env.PUSH_SUBS;
  if (/^\/(start|help)(@\S+)?(\s|$)/.test(text)) {
    await tgSend(env, chatId, TG_HELP);
    return { handled: true };
  }
  const gm = text.match(/^\/group(@\S+)?\s+([\s\S]+)$/);
  if (gm) {
    const key = gm[2].trim().slice(0, 80);
    if (!key) {
      await tgSend(env, chatId, 'Вкажи групу: /group К-12');
      return { handled: true };
    }
    if (isGroup && !(await tgIsAdmin(env, chatId, userId))) {
      await tgSend(env, chatId, 'Підписку ставить адмін чату.');
      return { handled: true };
    }
    const known = await tgGroups(env);
    if (known && !known.some((g) => g.toLowerCase() === key.toLowerCase())) {
      await tgSend(env, chatId, 'Такої групи не знайшов. Перевір назву.');
      return { handled: true };
    }
    if (kv) await kv.put('tg:' + chatId, JSON.stringify({ kind: 'g', key, addedAt: Date.now() }));
    await tgSend(env, chatId, 'Стежу за <b>' + escTg(key) + '</b>. Розклад на завтра кину сюди, як тільки він з\u02bcявиться, зміни — теж.');
    return { handled: true };
  }
  if (/^\/group(@\S+)?\s*$/.test(text)) {
    await tgSend(env, chatId, 'Вкажи групу: /group К-12');
    return { handled: true };
  }
  const tm = text.match(/^\/(today|tomorrow)(@\S+)?(\s|$)/);
  if (tm) {
    let sub = null;
    if (kv) { try { sub = JSON.parse(await kv.get('tg:' + chatId)); } catch (e) {} }
    if (!sub || !sub.key) {
      await tgSend(env, chatId, 'Спочатку підпиши чат: /group К-12');
      return { handled: true };
    }
    const { dateISO } = kyivParts(Date.now());
    let target = dateISO;
    if (tm[1] === 'tomorrow') {
      const d = new Date(dateISO + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + 1);
      target = d.toISOString().slice(0, 10);
    }
    const data = await tgFetchGroupSchedule(env, sub.key, toApiDate(target));
    if (!data) { await tgSend(env, chatId, 'Коледж не відповідає. Спробуй пізніше.'); return { handled: true }; }
    await tgSend(env, chatId, formatTgTable(data, sub.key, target));
    return { handled: true };
  }
  if (/^\/(stop)(@\S+)?(\s|$)/.test(text)) {
    if (isGroup && !(await tgIsAdmin(env, chatId, userId))) {
      await tgSend(env, chatId, 'Відписати може адмін чату.');
      return { handled: true };
    }
    if (kv) await kv.delete('tg:' + chatId);
    await tgSend(env, chatId, 'Відписав. Постів більше не буде.');
    return { handled: true };
  }
  return { handled: false };
}

async function tgScheduleHash(schedule) {
  const canon = (Array.isArray(schedule) ? schedule : []).map((x) => [
    x.pairNumber ?? '', x.time || '', x.subject || '',
    x.teacher || '', x.room || '', x.group || '',
    x.isReplacement ? 1 : 0,
  ]).sort((a, b) => ('' + a.join('|') < '' + b.join('|') ? -1 : 1));
  return sha256Hex(JSON.stringify(canon));
}

// Хронологія ТГ: чек розкладу на завтра кожні 15 хв, пости тільки по факту.
// Тихі години 23:00–07:00 за Києвом: зміни копляться в tgpending, вранці йдуть одним постом.
async function tgFetchGroupSchedule(env, group, dateApi) {
  const res = await fetch(ttPhpBase(env) + '/student/GetStudent.php?group=' + encodeURIComponent(group) + '&date=' + encodeURIComponent(dateApi), {
    headers: { 'user-agent': 'okhttp/4.12.0' },
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data || !Array.isArray(data.schedule)) return null;
  return data;
}

async function checkTg(env, nowMs) {
  const out = { checked: 0, posted: 0, skipped: 0 };
  const kv = env && env.PUSH_SUBS;
  if (!kv) return out;
  const { hour, dateISO } = kyivParts(nowMs || Date.now());
  const td = new Date(dateISO + 'T00:00:00Z');
  td.setUTCDate(td.getUTCDate() + 1);
  const tomorrow = td.toISOString().slice(0, 10);
  const quiet = hour >= 23 || hour < 7;
  try {
    const olds = await listKvKeys(kv, 'tgpost:');
    let n = 0;
    for (const k of olds) {
      if (n >= 10) break;
      if (k.length >= 10 && k.slice(-10) < tomorrow) { await kv.delete(k); n++; }
    }
  } catch (e) {}
  const names = await listKvKeys(kv, 'tg:');
  for (const name of names) {
    try {
    const raw = await kv.get(name);
    if (!raw) continue;
    let sub;
    try { sub = JSON.parse(raw); } catch (e) { continue; }
    if (!sub || sub.kind !== 'g' || !sub.key) continue;
    const chatId = name.slice(3);
    out.checked++;
    const data = await tgFetchGroupSchedule(env, sub.key, toApiDate(tomorrow));
    if (!data) { out.skipped++; continue; }
    const list = Array.isArray(data.schedule) ? data.schedule : [];
    const postKey = 'tgpost:g:' + sub.key + ':' + tomorrow;
    const pendKey = 'tgpending:g:' + sub.key + ':' + tomorrow;
    if (!list.length) {
      if (await kv.get(pendKey)) await kv.delete(pendKey);
      const prev = await kv.get(postKey);
      if (prev && !quiet) {
        const s = await tgSend(env, chatId, '<b>' + escTg(sub.key) + ' \u00b7 ' + escTg(tomorrow) + '</b>\nПари скасовано.');
        if (s.ok) { out.posted++; await kv.delete(postKey); }
        else out.skipped++;
      } else out.skipped++;
      continue;
    }
    const hash = await tgScheduleHash(list);
    const prevRaw = await kv.get(postKey);
    let prevHash = null;
    try { prevHash = prevRaw ? JSON.parse(prevRaw).hash : null; } catch (e) {}
    if (prevHash === hash) {
      if (await kv.get(pendKey)) await kv.delete(pendKey);
      out.skipped++;
      continue;
    }
    if (quiet) {
      await kv.put(pendKey, JSON.stringify({ hash }));
      out.skipped++;
      continue;
    }
    const s = await tgSend(env, chatId, formatTgTable(data, sub.key, tomorrow));
    if (!s.ok) { out.skipped++; continue; }
    out.posted++;
    await kv.put(postKey, JSON.stringify({ hash, postedAt: Date.now() }));
    if (await kv.get(pendKey)) await kv.delete(pendKey);
    } catch (e) { out.skipped++; continue; }
  }
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const origin = url.origin;

    if (pathname.startsWith('/api/')) {
      const q = url.searchParams.toString();

      if (pathname === '/api/tg/webhook' && request.method === 'POST') {
        const secret = request.headers.get('x-telegram-bot-api-secret-token') || '';
        if (!tgAuthorized(env, secret)) return json({ error: 'Forbidden' }, 403);
        let update = null;
        try { update = await request.json(); } catch { return json({ ok: false }, 400); }
        try { await handleTgUpdate(env, update); } catch (e) {}
        return json({ ok: true });
      }

      if (pathname === '/api/push/key') {
        return json({ publicKey: VAPID_PUBLIC_KEY });
      }

      if (pathname === '/api/push/subscribe' && request.method === 'POST') {
        if (!isSameOrigin(request, origin)) return json({ error: 'Origin not allowed', details: 'Запит не з нашого домену' }, 403);
        if (!env.PUSH_SUBS) return json({ error: 'Push is not configured', details: 'Сповіщення не налаштовані' }, 503);
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ error: 'Bad request', details: 'Некоректний запит' }, 400);
        }
        const sub = body && body.subscription;
        if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
          return json({ error: 'Invalid subscription', details: 'Підписка некоректна' }, 400);
        }
        const refreshToken = String(body.refreshToken || '').trim();
        const parentToken = String(body.parentToken || '').trim();
        if (!refreshToken && !parentToken) return json({ error: 'Sign in required', details: 'Спершу увійдіть' }, 401);
        const id = await sha256Hex(sub.endpoint);
        const record = {
          endpoint: sub.endpoint,
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
          email: String(body.email || '').trim(),
          refreshToken: refreshToken || null,
          idToken: null,
          idTokenExpires: 0,
          parentToken: parentToken || null,
          parentExpires: parentToken ? Number(body.parentExpires || 0) || 0 : 0,
          createdAt: Date.now(),
          marksV: MARKS_V,
          marks: {},
        };
        // Базовий знімок журналу: щоб перша перевірка не повідомила про всю історію.
        const session = await sessionFor(env, record);
        if (session && session.dead) {
          return json({
            error: 'Session expired',
            details: parentToken ? 'Доступ завершився — потрібен новий QR' : 'Сесія недійсна — увійдіть знову',
          }, 401);
        }
        if (session) {
          const journal = session.parent
            ? await fetchParentJournal(env, session.token)
            : await fetchMyJournal(env, session.token);
          if (journal) record.marks = pruneMarks(collectMarks(journal).marks);
        }
        await env.PUSH_SUBS.put(PUSH_PREFIX + id, JSON.stringify(record));
        return json({ ok: true, id });
      }

      if (pathname === '/api/push/unsubscribe' && request.method === 'POST') {
        if (!isSameOrigin(request, origin)) return json({ error: 'Origin not allowed', details: 'Запит не з нашого домену' }, 403);
        if (!env.PUSH_SUBS) return json({ error: 'Push is not configured', details: 'Сповіщення не налаштовані' }, 503);
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ error: 'Bad request', details: 'Некоректний запит' }, 400);
        }
        const endpoint = body && body.endpoint;
        if (!endpoint) return json({ error: 'endpoint required', details: 'Не вказано підписку' }, 400);
        const id = await sha256Hex(endpoint);
        await env.PUSH_SUBS.delete(PUSH_PREFIX + id);
        return json({ ok: true });
      }

      if (pathname === '/api/groups') {
        return passThrough(ttPhpBase(env), '/student/getGroups.php');
      }
      if (pathname === '/api/dates') {
        return passThrough(ttPhpBase(env), '/getScheduleDates.php');
      }
      if (pathname === '/api/schedule') {
        const p = new URLSearchParams(q);
        if (p.get('date')) p.set('date', toApiDate(p.get('date')));
        return passThrough(ttPhpBase(env), '/student/GetStudent.php' + (p.toString() ? '?' + p.toString() : ''));
      }
      if (pathname === '/api/teachers') {
        return passThrough(ttPhpBase(env), '/teacher/getTeacherList.php');
      }
      if (pathname === '/api/teacher-schedule') {
        const p = new URLSearchParams(q);
        if (p.get('date')) p.set('date', toApiDate(p.get('date')));
        return passThrough(ttPhpBase(env), '/teacher/GetTeacher.php' + (p.toString() ? '?' + p.toString() : ''));
      }
      if (pathname === '/api/contacts') {
        return passThrough(ttPhpBase(env), '/others/contacts.json');
      }
      if (pathname === '/api/payments') {
        return passThrough(ttPhpBase(env), '/others/payments.json');
      }
      if (pathname === '/api/config') {
        const cfg = await getAuthConfig(env);
        const domains = await firebaseAuthorizedDomains(env);
        return json({
          firebase: {
            apiKey: FIREBASE_API_KEY,
            authDomain: FIREBASE_AUTH_DOMAIN,
            projectId: FIREBASE_PROJECT_ID,
            appName: FIREBASE_APP_NAME,
            handlerOrigin: 'https://' + FIREBASE_AUTH_DOMAIN,
            authorizedDomains: domains,
            originAllowed: domainAllowed(url.hostname, domains),
          },
          workspaceDomain: cfg.workspace_domain || WORKSPACE_DOMAIN,
        });
      }
      if (pathname === '/api/auth' && request.method === 'POST') {
        if (!isSameOrigin(request, origin)) return json({ error: 'Origin not allowed', details: 'Запит не з нашого домену' }, 403);
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ error: 'Bad request', details: 'Некоректний запит' }, 400);
        }
        if (!body) return json({ error: 'Bad request', details: 'Некоректний запит' }, 400);

        // Google повернув код на callback Firebase-обробника — міняємо його на
        // токен проєкту коледжу (те саме робить Firebase SDK).
        let idToken = body.idToken || null;
        let refreshToken = body.refreshToken || null;
        let expiresIn = 0;
        if (!idToken && body.postBody) {
          const exchanged = await firebaseSignInWithIdp(env, body.postBody, body.urlResponse, body.sessionId);
          if (!exchanged) return json({ error: 'Auth failed', details: 'Не вдалося обміняти код на токен' }, 401);
          idToken = exchanged.idToken;
          refreshToken = exchanged.refreshToken;
          expiresIn = exchanged.expiresIn;
        }
        if (!idToken) return json({ error: 'idToken required', details: 'Немає токена входу' }, 400);
        // Токен випустив Firebase-проєкт коледжу — той самий, що й в офіційному
        // застосунку. Кабінет приймає саме такі токени, а кого саме показувати —
        // вирішує вже сам кабінет (він знає, чи це студент, чи батько).
        const user = await firebaseLookup(env, idToken);
        if (!user) return json({ error: 'Auth failed', details: 'Невірний токен' }, 401);
        const claims = jwtClaims(idToken);
        if (claims && claims.aud && claims.aud !== FIREBASE_PROJECT_ID) {
          return json({ error: 'Auth failed', details: 'Токен не від цього проєкту' }, 401);
        }
        const email = (user.email || '').toLowerCase();
        if (!email) return json({ error: 'Auth failed', details: 'Акаунт без пошти' }, 401);
        const ttl = expiresIn || (claims && claims.exp
          ? Math.max(60, claims.exp - Math.floor(Date.now() / 1000))
          : 3600);
        return json({
          idToken,
          refreshToken: refreshToken || null,
          expiresIn: ttl,
          email: user.email || null,
          displayName: user.displayName || null,
          photoUrl: user.photoUrl || null,
          localId: user.localId || null,
        });
      }
      if (pathname === '/api/refresh' && request.method === 'POST') {
        if (!isSameOrigin(request, origin)) return json({ error: 'Origin not allowed', details: 'Запит не з нашого домену' }, 403);
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ error: 'Bad request', details: 'Некоректний запит' }, 400);
        }
        if (!body || !body.refreshToken) return json({ error: 'refreshToken required', details: 'Немає refresh-токена' }, 400);
        const res = await firebaseRefresh(env, body.refreshToken).catch(() => null);
        if (!res) return json(UPSTREAM_DOWN, 502);
        const data = await res.json().catch(() => null);
        if (!res.ok || !data) return json({ error: 'Refresh failed', details: 'Не вдалося оновити сесію' }, res.status || 500);
        return json({
          idToken: data.id_token,
          refreshToken: data.refresh_token,
          expiresIn: data.expires_in,
          userId: data.user_id,
        });
      }
      if (pathname === '/api/journal') {
        const auth = request.headers.get('authorization') || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (!token) return json({ error: 'Sign in required', details: 'Спершу увійдіть' }, 401);
        const res = await fetch(ttApiBase(env) + '/journal/me', {
          headers: { authorization: 'Bearer ' + token, 'user-agent': 'okhttp/4.12.0' },
        }).catch(() => null);
        if (!res) return json(UPSTREAM_DOWN, 502);
        if (res.status === 401) return json({ error: 'Sign in required', details: 'Сесія завершилась — увійдіть знову' }, 401);
        if (res.status === 403) return json({ error: 'Journal not allowed', details: 'Цей акаунт не має доступу до журналу' }, 403);
        const data = await res.json().catch(() => null);
        if (!res.ok || !data) return json({ error: 'Journal unavailable', details: 'Сервер журналу недоступний' }, 502);
        return json(normalizeJournal(data));
      }
      if (pathname === '/api/parent/activate' && request.method === 'POST') {
        if (!isSameOrigin(request, origin)) return json({ error: 'Origin not allowed', details: 'Запит не з нашого домену' }, 403);
        let body;
        try {
          body = await request.json();
        } catch {
          return json({ error: 'Bad request', details: 'Некоректний запит' }, 400);
        }
        const code = String((body && body.code) || '').trim();
        if (!code) return json({ error: 'Code required', details: 'Немає коду з QR' }, 400);
        const r = await parentActivate(env, code);
        if (r.error) return json({ error: r.error, details: r.error }, r.status || 400);
        return json({ token: r.token, expiresIn: r.expiresIn });
      }
      if (pathname === '/api/parent/journal') {
        const auth = request.headers.get('authorization') || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (!token) return json({ error: 'Sign in required', details: 'Спершу відскануйте QR' }, 401);
        const r = await parentJournal(env, token);
        if (r.status === 401 || r.status === 403) return json({ error: 'Access expired', details: 'Доступ завершився — потрібен новий QR' }, 401);
        if (r.status === 0 || r.status !== 200 || !r.journal) return json({ error: 'Journal unavailable', details: 'Сервер журналу недоступний' }, 502);
        return json(r.journal);
      }
      if (pathname === '/api/parent/revoke' && request.method === 'POST') {
        if (!isSameOrigin(request, origin)) return json({ error: 'Origin not allowed', details: 'Запит не з нашого домену' }, 403);
        const auth = request.headers.get('authorization') || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (!token) return json({ error: 'Sign in required', details: 'Немає доступу' }, 401);
        const ok = await parentRevoke(env, token);
        return json({ ok });
      }
      if (pathname === '/api/news') {
        return passThrough(WP, '/posts' + (q ? '?' + q : ''));
      }
      if (pathname.startsWith('/api/news/')) {
        const id = pathname.split('/')[3];
        return passThrough(WP, `/posts/${encodeURIComponent(id)}` + (q ? '?' + q : ''));
      }

      return json({ error: 'Not found' }, 404);
    }

    if (pathname === '/manifest.webmanifest') {
      return new Response(MANIFEST, { headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    if (pathname === '/sw.js') {
      const body = SW_JS.replace(/__VERSION__/g, () => VERSION);
      return new Response(body, {
        headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-cache' },
      });
    }
    if (pathname === '/icon-192.png') {
      return new Response(toBytes(icon192), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
    }
    if (pathname === '/icon-512.png') {
      return new Response(toBytes(icon512), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
    }
    if (pathname === '/apple-touch-icon.png') {
      return new Response(toBytes(appleIcon), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
    }
    if (pathname === '/styles.css') {
      return new Response(STYLES_CSS, { headers: assetHeaders('text/css; charset=utf-8', url) });
    }
    if (pathname === '/app.js') {
      return new Response(APP_JS, { headers: assetHeaders('application/javascript; charset=utf-8', url) });
    }

    const html = INDEX_HTML.replace(/__VERSION__/g, () => VERSION);
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
  },

  // Хронологія: перевіряє журнал підписників і шле сповіщення про нові оцінки.
  async scheduled(event, env, ctx) {
    if (!env.PUSH_SUBS) return;
    try { if (!event.cron || event.cron === '*/15 * * * *') await checkTg(env, Date.now()); } catch (e) {}
    const names = await listKvKeys(env.PUSH_SUBS, PUSH_PREFIX);
    if (!names.length) return;

    const keyPair = await generateEcdhKeyPair();

    for (const name of names) {
      const raw = await env.PUSH_SUBS.get(name);
      if (!raw) continue;
      let sub;
      try {
        sub = JSON.parse(raw);
      } catch (e) {
        continue;
      }
      try {
        const session = await sessionFor(env, sub);
        // Доступ справді закінчився — запис нічого вже не перевірить, а місце в KV
        // і квоту списку витрачає щопівгодини.
        if (session && session.dead) {
          await env.PUSH_SUBS.delete(name);
          continue;
        }
        if (!session) continue;
        let journal;
        if (session.parent) {
          const r = await parentJournal(env, session.token);
          if (r.status === 401 || r.status === 403) {
            await env.PUSH_SUBS.delete(name);
            continue;
          }
          journal = r.journal;
        } else {
          journal = await fetchMyJournal(env, session.token);
        }
        if (!journal) continue;
        const res = await checkSubscription(env, sub, keyPair, journal);
        if (res.dead) {
          await env.PUSH_SUBS.delete(name);
          continue;
        }
        // Пишемо в KV лише коли знімок справді змінився: безкоштовний
        // тариф дає 1000 записів на добу, а хронологія бігає двічі на годину.
        if (res.changed || session.changed) await env.PUSH_SUBS.put(name, JSON.stringify(sub));
      } catch (e) { }
    }
  },
};
