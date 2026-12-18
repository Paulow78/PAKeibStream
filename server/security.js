/* ==========================================================================
   Keibstream Server — Sécurité
   - CORS restreint (même origine + origines autorisées via ALLOWED_ORIGINS)
   - Code d'accès optionnel (ACCESS_CODE) avec jeton de session (cookie)
   - Liens média signés (HMAC) pour les TV DLNA / lecteurs externes
   ========================================================================== */

const crypto = require('node:crypto');

const COOKIE_NAME = 'ks_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 jours

function parseOrigins(raw) {
  return String(raw || '')
    .split(/[\s,]+/)
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

class Security {
  constructor({ accessCode = '', allowedOrigins = '', secret = '' } = {}) {
    this.accessCode = String(accessCode || '');
    this.allowedOrigins = new Set(parseOrigins(allowedOrigins));
    this.secret = secret || crypto.randomBytes(32).toString('hex');
    this.sessions = new Map(); // token -> expiresAt
    this.failures = new Map(); // ip -> { count, until }
  }

  get enabled() {
    return Boolean(this.accessCode);
  }

  /* ---------- Origines ---------- */

  /**
   * Une origine est autorisée si elle correspond à l'hôte du serveur
   * (même origine) ou si elle figure dans ALLOWED_ORIGINS.
   */
  isOriginAllowed(req) {
    const origin = req.headers.origin;
    if (!origin) return true; // requêtes non-navigateur (curl, TV, VLC) ou même origine en GET
    if (origin === 'null') return false;
    const clean = origin.replace(/\/+$/, '');
    if (this.allowedOrigins.has('*') || this.allowedOrigins.has(clean)) return true;
    try {
      const o = new URL(clean);
      return o.host === req.headers.host;
    } catch {
      return false;
    }
  }

  corsHeaders(req) {
    const origin = req.headers.origin;
    if (!origin || !this.isOriginAllowed(req)) return {};
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Range, Authorization, X-Keibstream-Token',
      'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, X-Keibstream-Start',
      Vary: 'Origin'
    };
  }

  /* ---------- Code d'accès & sessions ---------- */

  safeEqual(a, b) {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  }

  isRateLimited(ip) {
    const entry = this.failures.get(ip);
    return Boolean(entry && entry.until > Date.now());
  }

  registerFailure(ip) {
    const entry = this.failures.get(ip) || { count: 0, until: 0 };
    entry.count += 1;
    if (entry.count >= 5) {
      entry.until = Date.now() + 60 * 1000; // 1 minute de blocage après 5 essais
      entry.count = 0;
    }
    this.failures.set(ip, entry);
  }

  login(code, ip = '') {
    if (!this.enabled) return { ok: true, token: '' };
    if (this.isRateLimited(ip)) return { ok: false, status: 429, error: 'Trop de tentatives. Réessayez dans une minute.' };
    if (!this.safeEqual(code, this.accessCode)) {
      this.registerFailure(ip);
      return { ok: false, status: 401, error: 'Code d’accès incorrect' };
    }
    this.failures.delete(ip);
    const token = crypto.randomBytes(24).toString('base64url');
    this.sessions.set(token, Date.now() + SESSION_TTL_MS);
    return { ok: true, token };
  }

  logout(token) {
    if (token) this.sessions.delete(token);
  }

  readToken(req, url) {
    const header = req.headers['x-keibstream-token'];
    if (header) return String(header);
    const auth = req.headers.authorization || '';
    if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
    const cookies = String(req.headers.cookie || '').split(';');
    for (const c of cookies) {
      const [k, ...rest] = c.trim().split('=');
      if (k === COOKIE_NAME) return decodeURIComponent(rest.join('='));
    }
    if (url && url.searchParams.get('token')) return url.searchParams.get('token');
    return '';
  }

  isAuthenticated(req, url) {
    if (!this.enabled) return true;
    const token = this.readToken(req, url);
    if (!token) return false;
    const exp = this.sessions.get(token);
    if (!exp) return false;
    if (exp < Date.now()) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  sessionCookie(token, req) {
    const secure = req.socket && req.socket.encrypted ? '; Secure' : '';
    return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`;
  }

  clearCookie() {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
  }

  /* ---------- Liens média signés ---------- */

  signMedia(id) {
    return crypto.createHmac('sha256', this.secret).update(String(id)).digest('base64url').slice(0, 22);
  }

  verifyMedia(id, sig) {
    if (!sig) return false;
    return this.safeEqual(this.signMedia(id), sig);
  }

  /** Ajoute la signature ?k= à un chemin média quand le code d'accès est actif. */
  withSignature(pathname, id) {
    if (!this.enabled || !pathname) return pathname;
    const sep = pathname.includes('?') ? '&' : '?';
    return `${pathname}${sep}k=${this.signMedia(id)}`;
  }
}

module.exports = { Security, COOKIE_NAME };
