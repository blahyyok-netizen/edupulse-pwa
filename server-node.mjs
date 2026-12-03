// Локальний сервер для Termux/ARM: ті ж роути, що worker.js, але на чистому Node без workerd.
// Тільки Node stdlib. Push-підписка свідомо не підтримується (лишається на проді).
// Запуск: node server-node.mjs   (порт: PORT=8787)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  ttPhpBase, ttApiBase, toApiDate, escTg, kyivParts, normalizeJournal,
  getAuthConfig, firebaseAuthorizedDomains, firebaseLookup, jwtClaims,
  firebaseRefresh, firebaseSignInWithIdp, apiDetail,
  parentActivate, parentJournal, parentRevoke,
  checkTg, handleTgUpdate, tgAuthorized,
  FIREBASE_API_KEY, FIREBASE_AUTH_DOMAIN, FIREBASE_PROJECT_ID, FIREBASE_APP_NAME,
  WORKSPACE_DOMAIN, WP, VAPID_PUBLIC_KEY,
} from './tg-shared.mjs';
import { domainAllowed } from './auth-domains.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// --- .dev.vars ---
const env = { ...process.env };
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.dev.vars'), 'utf8').split('\n')) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*?)\s*$/.exec(line);
    if (m && !(m[1] in env)) env[m[1]] = m[2];
  }
} catch (e) {}

const PORT = Number(env.PORT || 8787);

// --- KV на файлі ---
const KV_PATH = path.join(ROOT, 'kv-local.json');
let kvData = {};
try { kvData = JSON.parse(fs.readFileSync(KV_PATH, 'utf8')); } catch (e) {}
function kvSave() {
  fs.writeFileSync(KV_PATH + '.tmp', JSON.stringify(kvData));
  fs.renameSync(KV_PATH + '.tmp', KV_PATH);
}
const kv = {
  get: async (k) => (k in kvData ? kvData[k] : null),
  put: async (k, v) => { kvData[k] = String(v); kvSave(); },
  delete: async (k) => { delete kvData[k]; kvSave(); },
  list: async ({ prefix, cursor } = {}) => {
    const keys = Object.keys(kvData).filter((k) => !prefix || k.startsWith(prefix)).map((name) => ({ name }));
    return { keys, list_complete: true, cursor: null };
  },
};
env.PUSH_SUBS = kv;

// --- Статика з хеш-версією, як у воркері ---
function hashOf(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
const T = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const BIN = (p) => fs.readFileSync(path.join(ROOT, p));
const INDEX_HTML = T('index.html');
const STYLES_CSS = T('styles.css');
const APP_JS = T('app.js');
const MANIFEST = T('manifest.webmanifest');
const SW_JS = T('sw.js');
const ICON192 = BIN('icon-192.png');
const ICON512 = BIN('icon-512.png');
const APPLE = BIN('apple-touch-icon.png');
const VERSION = hashOf(INDEX_HTML + APP_JS + STYLES_CSS + SW_JS + MANIFEST);

const CT = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  manifest: 'application/manifest+json; charset=utf-8',
  png: 'image/png',
};
function send(res, status, body, type, extra = {}) {
  res.writeHead(status, { 'content-type': type, ...extra });
  res.end(body);
}
const jres = (res, data, status = 200) => send(res, status, JSON.stringify(data), CT.json, { 'cache-control': 'no-store' });

function bodyJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

async function pass(url, res, apiDateKeys) {
  try {
    const r = await fetch(url);
    const text = await r.text();
    send(res, r.status, text, r.headers.get('content-type') || CT.json,
      { 'cache-control': r.ok ? 'public, max-age=60' : 'no-store' });
  } catch (e) {
    jres(res, { error: 'Upstream unavailable' }, 502);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const { pathname } = url;
    const origin = 'http://localhost:' + PORT;
    const isSameOrigin = () => { const o = req.headers.origin; return !o || o === origin; };

    if (pathname === '/') return send(res, 200, INDEX_HTML.replaceAll('__VERSION__', VERSION), CT.html, { 'cache-control': 'no-cache' });
    if (pathname === '/styles.css') {
      const v = url.searchParams.get('v');
      return send(res, 200, STYLES_CSS, CT.css, { 'cache-control': v === VERSION ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' });
    }
    if (pathname === '/app.js') {
      const v = url.searchParams.get('v');
      return send(res, 200, APP_JS.replaceAll('__VERSION__', VERSION), CT.js, { 'cache-control': v === VERSION ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' });
    }
    if (pathname === '/sw.js') return send(res, 200, SW_JS.replaceAll('__VERSION__', VERSION), CT.js, { 'cache-control': 'no-cache' });
    if (pathname === '/manifest.webmanifest') return send(res, 200, MANIFEST, CT.manifest, { 'cache-control': 'public, max-age=3600' });
    if (pathname === '/icon-192.png') return send(res, 200, ICON192, CT.png, { 'cache-control': 'public, max-age=86400' });
    if (pathname === '/icon-512.png') return send(res, 200, ICON512, CT.png, { 'cache-control': 'public, max-age=86400' });
    if (pathname === '/apple-touch-icon.png') return send(res, 200, APPLE, CT.png, { 'cache-control': 'public, max-age=86400' });

    if (pathname.startsWith('/api/')) {
      const q = url.searchParams.toString();
      if (pathname === '/api/groups') return pass(ttPhpBase(env) + '/student/getGroups.php', res);
      if (pathname === '/api/dates') return pass(ttPhpBase(env) + '/getScheduleDates.php', res);
      if (pathname === '/api/schedule') {
        const p = new URLSearchParams(q);
        if (p.get('date')) p.set('date', toApiDate(p.get('date')));
        return pass(ttPhpBase(env) + '/student/GetStudent.php' + (p.toString() ? '?' + p.toString() : ''), res);
      }
      if (pathname === '/api/teachers') return pass(ttPhpBase(env) + '/teacher/getTeacherList.php', res);
      if (pathname === '/api/teacher-schedule') {
        const p = new URLSearchParams(q);
        if (p.get('date')) p.set('date', toApiDate(p.get('date')));
        return pass(ttPhpBase(env) + '/teacher/GetTeacher.php' + (p.toString() ? '?' + p.toString() : ''), res);
      }
      if (pathname === '/api/contacts') return pass(ttPhpBase(env) + '/others/contacts.json', res);
      if (pathname === '/api/payments') return pass(ttPhpBase(env) + '/others/payments.json', res);
      if (pathname === '/api/news') return pass(WP + '/posts' + (q ? '?' + q : ''), res);
      if (pathname === '/api/push/key') return jres(res, { publicKey: VAPID_PUBLIC_KEY });
      if (pathname === '/api/tg/webhook' && req.method === 'POST') {
        if (!tgAuthorized(env, req.headers['x-telegram-bot-api-secret-token'] || '')) return jres(res, { error: 'Forbidden' }, 403);
        const update = await bodyJson(req);
        try { await handleTgUpdate(env, update); } catch (e) {}
        return jres(res, { ok: true });
      }
      if (pathname === '/api/config') {
        const cfg = await getAuthConfig(env);
        const domains = await firebaseAuthorizedDomains(env);
        return jres(res, {
          firebase: {
            apiKey: FIREBASE_API_KEY, authDomain: FIREBASE_AUTH_DOMAIN,
            projectId: FIREBASE_PROJECT_ID, appName: '[DEFAULT]',
            handlerOrigin: 'https://' + FIREBASE_AUTH_DOMAIN,
            authorizedDomains: domains, originAllowed: domainAllowed(url.hostname, domains),
          },
          workspaceDomain: (cfg && cfg.workspace_domain) || WORKSPACE_DOMAIN,
        });
      }
      if (pathname === '/api/auth' && req.method === 'POST') {
        if (!isSameOrigin()) return jres(res, { error: 'Origin not allowed' }, 403);
        const body = await bodyJson(req);
        let idToken = body.idToken || null, refreshToken = body.refreshToken || null, expiresIn = 0;
        if (!idToken && body.postBody) {
          const ex = await firebaseSignInWithIdp(env, body.postBody, body.urlResponse, body.sessionId);
          if (!ex) return jres(res, { error: 'Auth failed' }, 401);
          idToken = ex.idToken; refreshToken = ex.refreshToken; expiresIn = ex.expiresIn;
        }
        if (!idToken) return jres(res, { error: 'idToken required' }, 400);
        const user = await firebaseLookup(env, idToken);
        if (!user) return jres(res, { error: 'Auth failed' }, 401);
        const claims = jwtClaims(idToken);
        if (claims && claims.aud && claims.aud !== FIREBASE_PROJECT_ID) return jres(res, { error: 'Auth failed' }, 401);
        const email = (user.email || '').toLowerCase();
        if (!email) return jres(res, { error: 'Auth failed' }, 401);
        const ttl = expiresIn || (claims && claims.exp ? Math.max(60, claims.exp - Math.floor(Date.now() / 1000)) : 3600);
        return jres(res, { idToken, refreshToken: refreshToken || null, expiresIn: ttl, email: user.email || null });
      }
      if (pathname === '/api/refresh' && req.method === 'POST') {
        if (!isSameOrigin()) return jres(res, { error: 'Origin not allowed' }, 403);
        const body = await bodyJson(req);
        if (!body || !body.refreshToken) return jres(res, { error: 'refreshToken required' }, 400);
        const r2 = await firebaseRefresh(env, body.refreshToken).catch(() => null);
        if (!r2) return jres(res, { error: 'Upstream unavailable' }, 502);
        const data = await r2.json().catch(() => null);
        if (!r2.ok || !data) return jres(res, { error: 'Refresh failed' }, r2.status || 500);
        return jres(res, { idToken: data.id_token, refreshToken: data.refresh_token, expiresIn: data.expires_in });
      }
      if (pathname === '/api/journal') {
        const auth = req.headers.authorization || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (!token) return jres(res, { error: 'Sign in required' }, 401);
        try {
          const r2 = await fetch(ttApiBase(env) + '/journal/me', { headers: { authorization: 'Bearer ' + token, 'user-agent': 'okhttp/4.12.0' } });
          if (!r2) return jres(res, { error: 'Journal unavailable' }, 502);
          if (r2.status === 401) return jres(res, { error: 'Sign in required' }, 401);
          if (r2.status === 403) return jres(res, { error: 'Journal not allowed' }, 403);
          const data = await r2.json().catch(() => null);
          if (!r2.ok || !data) return jres(res, { error: 'Journal unavailable' }, 502);
          return jres(res, normalizeJournal(data));
        } catch (e) { return jres(res, { error: 'Journal unavailable' }, 502); }
      }
      if (pathname === '/api/parent/activate' && req.method === 'POST') {
        if (!isSameOrigin()) return jres(res, { error: 'Origin not allowed' }, 403);
        const body = await bodyJson(req);
        const code = String((body && body.code) || '').trim();
        if (!code) return jres(res, { error: 'Code required' }, 400);
        const r2 = await parentActivate(env, code);
        if (r2.error) return jres(res, { error: r2.error }, r2.status || 400);
        return jres(res, { token: r2.token, expiresIn: r2.expiresIn });
      }
      if (pathname === '/api/parent/journal') {
        const auth = req.headers.authorization || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (!token) return jres(res, { error: 'Sign in required' }, 401);
        const r2 = await parentJournal(env, token);
        if (r2.status === 401 || r2.status === 403) return jres(res, { error: 'Access expired' }, 401);
        if (r2.status === 0 || r2.status !== 200 || !r2.journal) return jres(res, { error: 'Journal unavailable' }, 502);
        return jres(res, r2.journal);
      }
      if (pathname === '/api/parent/revoke' && req.method === 'POST') {
        if (!isSameOrigin()) return jres(res, { error: 'Origin not allowed' }, 403);
        const auth = req.headers.authorization || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (!token) return jres(res, { error: 'Sign in required' }, 401);
        const ok = await parentRevoke(env, token);
        return jres(res, { ok });
      }
      return jres(res, { error: 'Not found' }, 404);
    }
    return send(res, 200, INDEX_HTML.replaceAll('__VERSION__', VERSION), CT.html, { 'cache-control': 'no-cache' });
  } catch (e) {
    try { jres(res, { error: 'Server error' }, 500); } catch (e2) {}
  }
});

server.listen(PORT, () => console.log('READY on http://localhost:' + PORT));

// TG-крона кожні 15 хв (на телефоні — поки процес живий).
setInterval(() => { checkTgSafe(); }, 15 * 60 * 1000);
async function checkTgSafe() {
  try {
    const { checkTg } = await import('./tg-shared.mjs');
    await checkTg(env, Date.now());
  } catch (e) {}
}
