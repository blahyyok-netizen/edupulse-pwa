// Спільна логіка Telegram-бота: воркер (Cloudflare) і server-node.mjs (Termux) юзають одне й те саме.
// Тільки веб-стандарти: fetch, Intl, WebCrypto. Жодних привʼязок до рантайму.
export const TG_API = 'https://api.telegram.org';

export const TT = 'https://tt.sclnau.com.ua';
export const TT_API = 'https://tt-api.sclnau.com.ua';

export function ttPhpBase(env) {
  return (env && env.TT_URL) || TT;
}

export function ttApiBase(env) {
  return (env && env.TT_API_URL) || TT_API;
}

export function toApiDate(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
  return m ? m[3] + '.' + m[2] + '.' + m[1] : d;
}

export function escTg(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export const TG_WD = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export const TG_MON = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

export function tgHeadDate(dateISO) {
  const d = new Date((dateISO || '') + 'T00:00:00Z');
  if (isNaN(d)) return String(dateISO || '');
  return TG_WD[d.getUTCDay()] + ', ' + d.getUTCDate() + ' ' + TG_MON[d.getUTCMonth()];
}

export function tgJunk(v) {
  const t = String(v || '').trim();
  return !t || /^[-—–.·*…]+$/.test(t);
}

export function tgTime(t) {
  return String(t || '').replace(/-/g, '\u2013').replace(/\b(\d):/g, '0$1:');
}

export function kyivParts(nowMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: 'numeric', hour12: false,
  }).formatToParts(new Date(nowMs));
  const get = (t) => (parts.find((x) => x.type === t) || {}).value || '';
  return { hour: Number(get('hour')) % 24, dateISO: get('year') + '-' + get('month') + '-' + get('day') };
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function tgScheduleHash(schedule) {
  const canon = (Array.isArray(schedule) ? schedule : []).map((x) => [
    x.pairNumber ?? '', x.time || '', x.subject || '',
    x.teacher || '', x.room || '', x.group || '',
    x.isReplacement ? 1 : 0,
  ]).sort((a, b) => ('' + a.join('|') < '' + b.join('|') ? -1 : 1));
  return sha256Hex(JSON.stringify(canon));
}

export function formatTgTable(data, label, dateISO) {
  const head = '<b>' + escTg(label || '') + ' \u00b7 ' + escTg(tgHeadDate(dateISO)) + '</b>';
  const list = (data && Array.isArray(data.schedule) ? data.schedule : []).slice()
    .sort((a, b) => (a.pairNumber || 0) - (b.pairNumber || 0));
  if (!list.length) return head + '\nпар немає';
  let blocks = list.map((x, i) => {
    const n = (x.pairNumber !== null && x.pairNumber !== undefined && String(x.pairNumber).trim() !== '') ? x.pairNumber : (i + 1);
    const meta = [];
    if (!tgJunk(x.teacher)) meta.push(x.teacher);
    if (!tgJunk(x.room)) meta.push('ауд. ' + x.room);
    const where = meta.length ? meta.join(' \u00b7 ') : 'Кабінет не уточнено';
    const rep = x.isReplacement ? ' \u00b7 <i>заміна</i>' : '';
    return '<b>' + n + ' \u00b7 ' + tgTime(x.time) + '</b> \u2014 ' + escTg(x.subject || '—') + rep + '\n<i>' + escTg(where) + '</i>';
  });
  let tail = '';
  while (blocks.length > 1 && (blocks.join('\n\n').length > 3800)) blocks.pop();
  if (blocks.length < list.length) tail = '\n\n\u2026 (ще ' + (list.length - blocks.length) + ' пар)';
  return head + '\n\n' + blocks.join('\n\n') + tail;
}

export async function listKvKeys(kv, prefix) {
  const names = [];
  let cursor;
  do {
    const res = await kv.list({ prefix, cursor });
    for (const k of res.keys) names.push(k.name);
    cursor = res.list_complete ? null : res.cursor;
  } while (cursor);
  return names;
}

export async function tgSend(env, chatId, html) {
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

export const TG_HELP = 'Розклад у чат: один пост на завтра + зміни.\n\n/group К-12 — підписати цей чат\n/today — розклад на сьогодні\n/tomorrow — розклад на завтра\n/stop — відписати\n/help — це повідомлення';

export async function tgIsAdmin(env, chatId, userId) {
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

export function tgAuthorized(env, secret) {
  return !!(env && env.TG_WEBHOOK_SECRET && secret && secret === env.TG_WEBHOOK_SECRET);
}

export async function tgGroups(env) {
  const res = await fetch(ttPhpBase(env) + '/student/getGroups.php', {
    headers: { 'user-agent': 'okhttp/4.12.0' },
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data || !Array.isArray(data.groups)) return null;
  return data.groups.flatMap((d) => (d.groups || []).map((g) => String(g)));
}

export async function handleTgUpdate(env, update) {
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
      await tgSend(env, chatId, 'Підписати може адмін чату.');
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

export async function tgFetchGroupSchedule(env, group, dateApi) {
  const res = await fetch(ttPhpBase(env) + '/student/GetStudent.php?group=' + encodeURIComponent(group) + '&date=' + encodeURIComponent(dateApi), {
    headers: { 'user-agent': 'okhttp/4.12.0' },
  }).catch(() => null);
  if (!res || !res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data || !Array.isArray(data.schedule)) return null;
  return data;
}

export async function checkTg(env, nowMs) {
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

export function firstArray(obj, keys) {
  if (Array.isArray(obj)) return obj;
  if (!obj || typeof obj !== 'object') return [];
  for (const k of keys) if (Array.isArray(obj[k])) return obj[k];
  return [];
}
export function markValue(entry) {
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
export function normalizeJournal(data) {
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

export function apiDetail(data, fallback) {
  const d = data && data.detail;
  if (typeof d === 'string' && d) return d;
  if (Array.isArray(d)) {
    const msgs = d.map((e) => (e && e.msg) || '').filter(Boolean);
    if (msgs.length) return msgs.join('; ');
  }
  return fallback;
}
export function jwtClaims(token) {
  try {
    const part = String(token).split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
  } catch (e) {
    return null;
  }
}
export function firebaseBase(env) {
  return (env && env.FIREBASE_API_URL) || 'https://identitytoolkit.googleapis.com';
}
export async function firebaseRefresh(env, refreshToken) {
  return fetch(firebaseBase(env) + '/v1/accounts:refresh?key=' + FIREBASE_API_KEY, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  });
}
export async function firebaseSignInWithIdp(env, postBody, requestUri, sessionId) {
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
export async function firebaseLookup(env, idToken) {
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
export async function getAuthConfig(env) {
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
export async function firebaseAuthorizedDomains(env) {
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
export async function fetchMyJournal(env, token) {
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
export async function parentActivate(env, code) {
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
export async function parentJournal(env, token) {
  const res = await fetch(ttApiBase(env) + '/parent/journal', {
    headers: { authorization: 'Bearer ' + token, 'user-agent': 'okhttp/4.12.0' },
  }).catch(() => null);
  if (!res) return { status: 0 };
  if (!res.ok) return { status: res.status };
  const data = await res.json().catch(() => null);
  return { status: 200, journal: data ? normalizeJournal(data) : null };
}
export async function fetchParentJournal(env, token) {
  return (await parentJournal(env, token)).journal || null;
}
export async function parentRevoke(env, token) {
  const res = await fetch(ttApiBase(env) + '/parent/token/revoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'okhttp/4.12.0' },
    body: JSON.stringify({ parent_access_token: token }),
  }).catch(() => null);
  return !!res && res.ok;
}
export let authConfig = null;
export let authConfigAt = 0;
export let domainCache = null;

export const GOOGLE_CLIENT_ID = '510124052044-i8hhrh7s4ijmfn0jstm2hktghp94pvup.apps.googleusercontent.com';
export const FIREBASE_API_KEY = 'AIzaSyD2QDru_xQHFAZ1rad97jnUi-DEcnTR0Rw';
export const FIREBASE_AUTH_DOMAIN = 'edupulse-main.firebaseapp.com';
export const FIREBASE_PROJECT_ID = 'edupulse-main';
export const FIREBASE_APP_NAME = '[DEFAULT]';
export const WORKSPACE_DOMAIN = 'sclnau.com.ua';
export const WP = 'https://sclnau.com.ua/wp-json/wp/v2';
export const VAPID_PUBLIC_KEY = 'BD9WRsrpsAahSZYjE3IOWnJCUpzY0l0jV_-HD6pyAwTz0uZSUnewbMc9N-JvMy3lRBc-TOoW4H-zzxLT2RSAd3o';
export const VAPID_SUBJECT = 'mailto:admin@sclnau.com.ua';
