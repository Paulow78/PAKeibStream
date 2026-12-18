#!/usr/bin/env node
/* ==========================================================================
   Keibstream — Serveur compagnon (Node.js pur, aucune dépendance)
   - Sert l'application web (PWA) sur le réseau local / NAS / Tailscale
   - Indexe les dossiers locaux et NAS (Synology, QNAP, TrueNAS, Unraid, SMB/NFS)
   - Lecture HTTP 206 (Range), affiches, sous-titres SRT -> WebVTT
   - Transcodage FFmpeg à la volée (MKV / AVI / HEVC / AC-3 -> MP4)
   - Sources WebDAV (identifiants gardés côté serveur)
   - DLNA / UPnP : diffusion vers les Smart TV + serveur multimédia intégré
   - Télécommande smartphone en temps réel (SSE)
   - Profils et points de reprise synchronisés entre appareils
   ========================================================================== */

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const { scanNasSource, stableId } = require('./scanner');
const {
  CAPABILITIES,
  readSubtitleAsVtt,
  decodeSubtitleBuffer,
  srtToWebVtt,
  probeMedia,
  extractEmbeddedSubtitle,
  streamTranscodedMp4
} = require('./transcoder');
const { browseWebDav, buildWebDavItems, proxyWebDavStream, fetchWebDavBuffer } = require('./webdav');
const dlna = require('./dlna');
const remoteHub = require('./remote-hub');
const { Security } = require('./security');
const { UserDataStore } = require('./userdata');

const pkg = require('../package.json');
const VERSION = pkg.version;

const PORT = Number(process.env.PORT || 8096);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'server-state.json');
const SERVER_NAME = process.env.SERVER_NAME || `Keibstream (${os.hostname()})`;
const SCAN_INTERVAL_MIN = Number(process.env.SCAN_INTERVAL_MINUTES ?? 60);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.ogv': 'video/ogg',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

// Fichiers de l'application servis publiquement (tout le reste — server/, tests/, .git… — est refusé)
const STATIC_FILES = new Set(['/index.html', '/manifest.webmanifest', '/sw.js', '/robots.txt']);
const STATIC_DIRS = ['/assets/', '/css/', '/js/'];

/* ------------------------------------------------------------------ */
/* État persistant du serveur                                          */
/* ------------------------------------------------------------------ */

const serverState = {
  uuid: crypto.randomUUID(),
  secret: crypto.randomBytes(32).toString('hex'),
  sources: [], // nas-folder: { id, name, type, path } | webdav: { id, name, type, url, username, password }
  items: [],
  scanning: false,
  lastScan: 0
};

const security = new Security({
  accessCode: process.env.ACCESS_CODE || '',
  allowedOrigins: process.env.ALLOWED_ORIGINS || ''
});

let userData = null;

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

/**
 * Sépare MEDIA_DIRS : ";" ou "," partout, ":" uniquement hors lettre de lecteur
 * Windows ("C:\Films;D:\Séries" et "/media/films:/media/series" fonctionnent).
 */
function splitMediaDirs(raw) {
  const out = [];
  for (const part of String(raw || '').split(/[;,]+/)) {
    const pieces = part.split(':');
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i].trim();
      // "C" suivi de "\Films" : lettre de lecteur Windows, on recolle
      if (/^[a-zA-Z]$/.test(piece) && i + 1 < pieces.length && /^[\\/]/.test(pieces[i + 1])) {
        out.push(`${piece}:${pieces[i + 1].trim()}`);
        i++;
      } else if (piece) {
        out.push(piece);
      }
    }
  }
  return out;
}

function loadServerState() {
  ensureDataDir();
  if (fs.existsSync(STATE_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (parsed.uuid) serverState.uuid = parsed.uuid;
      if (parsed.secret) serverState.secret = parsed.secret;
      if (Array.isArray(parsed.sources)) serverState.sources = parsed.sources.filter((s) => s && s.id && s.type);
    } catch (err) {
      console.error('[état] fichier illisible, il sera recréé :', err.message);
    }
  }
  security.secret = serverState.secret;

  for (const dirPath of splitMediaDirs(process.env.MEDIA_DIRS)) {
    const abs = path.resolve(dirPath);
    if (!fs.existsSync(abs)) {
      console.warn(`[MEDIA_DIRS] dossier introuvable, ignoré : ${abs}`);
      continue;
    }
    const exists = serverState.sources.some((s) => s.type === 'nas-folder' && path.resolve(s.path) === abs);
    if (!exists) {
      serverState.sources.push({
        id: 'env-' + crypto.createHash('sha1').update(abs).digest('hex').slice(0, 8),
        name: path.basename(abs) || 'Médias',
        type: 'nas-folder',
        path: abs,
        itemCount: 0,
        lastScan: 0
      });
    }
  }
  userData = new UserDataStore(DATA_DIR);
}

function saveServerState() {
  ensureDataDir();
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({
    uuid: serverState.uuid,
    secret: serverState.secret,
    sources: serverState.sources.map(({ error, ...s }) => s)
  }, null, 2), { mode: 0o600 }); // contient les identifiants WebDAV
  fs.renameSync(tmp, STATE_FILE);
}

async function scanSource(src) {
  if (src.type === 'nas-folder') return scanNasSource(src);
  if (src.type === 'webdav') {
    const browse = await browseWebDav({ url: src.url, username: src.username, password: src.password });
    return buildWebDavItems(src, browse);
  }
  return [];
}

let scanPromise = null;
function scanAllSources() {
  if (scanPromise) return scanPromise;
  serverState.scanning = true;
  scanPromise = (async () => {
    const all = [];
    const previous = new Map(serverState.items.map((i) => [i.id, i]));
    for (const src of serverState.sources) {
      try {
        const scanned = await scanSource(src);
        src.itemCount = scanned.length;
        src.lastScan = Date.now();
        delete src.error;
        all.push(...scanned);
      } catch (err) {
        src.error = err.message;
        // Garde les éléments déjà connus si la source est momentanément injoignable
        all.push(...serverState.items.filter((i) => i.sourceId === src.id));
      }
    }
    // Conserve la date d'ajout d'origine
    for (const item of all) {
      const prev = previous.get(item.id);
      if (prev && prev.addedAt && item.sourceType === 'webdav') item.addedAt = prev.addedAt;
    }
    serverState.items = all;
    serverState.lastScan = Date.now();
    saveServerState();
    return all;
  })().finally(() => {
    serverState.scanning = false;
    scanPromise = null;
  });
  return scanPromise;
}

function findItem(id) {
  return serverState.items.find((i) => i.id === id) || null;
}

function findSource(id) {
  return serverState.sources.find((s) => s.id === id) || null;
}

/* ------------------------------------------------------------------ */
/* Réseau                                                              */
/* ------------------------------------------------------------------ */

function getLanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push({ name, address: addr.address, netmask: addr.netmask });
    }
  }
  // Interfaces Docker/VPN en dernier
  out.sort((a, b) => (/^(docker|br-|veth|virbr|vmnet|utun|tailscale|zt)/.test(a.name) - /^(docker|br-|veth|virbr|vmnet|utun|tailscale|zt)/.test(b.name)));
  return out;
}

function getLanUrls(port) {
  const urls = getLanAddresses().map((a) => `http://${a.address}:${port}`);
  if (!urls.length) urls.push(`http://127.0.0.1:${port}`);
  return urls;
}

function actualPort() {
  const addr = server.address();
  return (addr && addr.port) || PORT;
}

/** URL de base vue depuis le réseau (PUBLIC_URL > IP LAN > hôte de la requête). */
function publicBase(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const host = req && req.headers.host;
  if (host && !/^(localhost|127\.|\[::1\])/.test(host)) return `http://${host}`;
  return getLanUrls(actualPort())[0];
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, n) => ((acc << 8) + Number(n)) >>> 0, 0);
}

/** Choisit l'IP locale dans le même sous-réseau qu'une TV (réponses SSDP). */
function lanUrlFor(remoteAddress) {
  const port = actualPort();
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  const addrs = getLanAddresses();
  if (remoteAddress && /^\d+\.\d+\.\d+\.\d+$/.test(remoteAddress)) {
    const r = ipv4ToInt(remoteAddress);
    const match = addrs.find((a) => {
      const mask = ipv4ToInt(a.netmask);
      return (ipv4ToInt(a.address) & mask) === (r & mask);
    });
    if (match) return `http://${match.address}:${port}`;
  }
  return addrs.length ? `http://${addrs[0].address}:${port}` : `http://127.0.0.1:${port}`;
}

/* ------------------------------------------------------------------ */
/* Réponses HTTP                                                       */
/* ------------------------------------------------------------------ */

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin'
};

function sendJson(req, res, status, payload, extra = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...BASE_HEADERS,
    ...security.corsHeaders(req),
    ...extra
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function sendText(req, res, status, text, contentType, extra = {}) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text),
    ...BASE_HEADERS,
    ...security.corsHeaders(req),
    ...extra
  });
  res.end(req.method === 'HEAD' ? undefined : text);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new HttpError(413, 'Données trop volumineuses'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes) {
  const buf = await readBody(req, maxBytes);
  const txt = buf.toString('utf8');
  if (!txt) return {};
  try {
    return JSON.parse(txt);
  } catch {
    throw new HttpError(400, 'JSON invalide');
  }
}

/**
 * Analyse un en-tête Range. Gère "bytes=0-499", "bytes=500-", "bytes=-500".
 * Renvoie null si absent, false si non satisfaisable, sinon { start, end }.
 */
function parseRange(header, size) {
  if (!header) return null;
  const m = String(header).match(/^bytes=(\d*)-(\d*)/);
  if (!m || (m[1] === '' && m[2] === '')) return false;
  let start;
  let end;
  if (m[1] === '') {
    const suffix = parseInt(m[2], 10);
    if (!suffix) return false;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? size - 1 : Math.min(parseInt(m[2], 10), size - 1);
  }
  if (start >= size || start > end) return false;
  return { start, end };
}

function streamFileWithRange(filePath, req, res, { cache = 'private, max-age=3600' } = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('not a file');
  } catch {
    sendJson(req, res, 404, { error: 'Fichier introuvable sur le serveur (déplacé ou supprimé ?)' });
    return;
  }
  const size = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache,
    'Last-Modified': stat.mtime.toUTCString(),
    // DLNA : indique aux TV que la lecture en continu et le déplacement sont possibles
    'transferMode.dlna.org': 'Streaming',
    'contentFeatures.dlna.org': 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000',
    ...BASE_HEADERS,
    ...security.corsHeaders(req)
  };

  const range = parseRange(req.headers.range, size);
  if (range === false) {
    res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
    res.end();
    return;
  }

  const pipe = (opts) => {
    const stream = fs.createReadStream(filePath, opts);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };

  if (range) {
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Content-Length': range.end - range.start + 1
    });
    if (req.method === 'HEAD') { res.end(); return; }
    pipe({ start: range.start, end: range.end });
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': size });
    if (req.method === 'HEAD') { res.end(); return; }
    pipe({});
  }
}

/* ------------------------------------------------------------------ */
/* Bibliothèque côté client                                            */
/* ------------------------------------------------------------------ */

function signed(pathname, id) {
  return security.withSignature(pathname, id);
}

function sanitizeClientItem(item) {
  return {
    id: item.id,
    title: item.title,
    year: item.year,
    season: item.season,
    episode: item.episode,
    series: item.series || '',
    quality: item.quality,
    tags: item.tags,
    category: item.category,
    sourceType: item.sourceType,
    sourceId: item.sourceId,
    sourceName: item.sourceName,
    fileSize: item.fileSize,
    fileName: item.fileName || '',
    ext: item.ext || '',
    streamPath: signed(item.streamPath, item.id),
    transcodePath: item.transcodePath && CAPABILITIES.ffmpeg ? signed(item.transcodePath, item.id) : '',
    posterPath: item.posterPath ? signed(item.posterPath, item.id) : '',
    subtitles: (item.subtitles || []).map(({ label, lang, forced, path: p }) => ({ label, lang, forced: Boolean(forced), path: signed(p, item.id) })),
    synopsis: item.synopsis,
    addedAt: item.addedAt
  };
}

function publicSource(src) {
  const { password, username, ...rest } = src;
  return { ...rest, hasCredentials: Boolean(username) };
}

/* ------------------------------------------------------------------ */
/* Application web statique                                            */
/* ------------------------------------------------------------------ */

function serveStaticFrontend(pathname, req, res) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    sendJson(req, res, 400, { error: 'Chemin invalide' });
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.includes('\0') || rel.includes('..') || rel.includes('/.')) {
    sendJson(req, res, 403, { error: 'Accès interdit' });
    return;
  }

  const allowed = STATIC_FILES.has(rel) || STATIC_DIRS.some((d) => rel.startsWith(d));
  // Routes de l'application (#/… ou chemins sans extension) -> index.html
  if (!allowed) {
    if (!path.extname(rel) && req.method === 'GET' && !rel.startsWith('/api/')) {
      rel = '/index.html';
    } else {
      sendJson(req, res, 404, { error: 'Ressource introuvable' });
      return;
    }
  }

  const full = path.join(PUBLIC_ROOT, rel);
  if (!full.startsWith(PUBLIC_ROOT + path.sep)) {
    sendJson(req, res, 403, { error: 'Accès interdit' });
    return;
  }

  let stat;
  try {
    stat = fs.statSync(full);
    if (!stat.isFile()) throw new Error('dir');
  } catch {
    sendJson(req, res, 404, { error: 'Ressource introuvable' });
    return;
  }

  const ext = path.extname(full).toLowerCase();
  // Vidéo et audio de l'appli (démo) : requêtes partielles pour pouvoir avancer dans la lecture
  if (['.mp4', '.webm', '.m4v'].includes(ext)) {
    streamFileWithRange(full, req, res, { cache: 'public, max-age=604800' });
    return;
  }
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const isCode = ['.html', '.js', '.css', '.webmanifest', '.json'].includes(ext);
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': isCode ? 'no-cache' : 'public, max-age=604800',
    ETag: etag,
    ...BASE_HEADERS
  };
  if (ext === '.html') headers['X-Frame-Options'] = 'SAMEORIGIN';
  if (rel === '/sw.js') headers['Service-Worker-Allowed'] = '/';

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(full).pipe(res);
}

/* ------------------------------------------------------------------ */
/* Proxy M3U (IPTV) — réservé aux utilisateurs authentifiés            */
/* ------------------------------------------------------------------ */

function fetchRemoteText(targetUrl, redirects = 0) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(targetUrl); } catch { reject(new HttpError(400, 'URL invalide')); return; }
    if (!/^https?:$/.test(parsed.protocol)) { reject(new HttpError(400, 'Seules les URL http(s) sont acceptées')); return; }
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(parsed, { timeout: 15000, headers: { 'User-Agent': `Keibstream/${VERSION}` } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 3) { reject(new HttpError(502, 'Trop de redirections')); return; }
        fetchRemoteText(new URL(res.headers.location, targetUrl).toString(), redirects + 1).then(resolve, reject);
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 15 * 1024 * 1024) { req.destroy(new HttpError(413, 'Playlist trop volumineuse (15 Mo max)')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new HttpError(504, 'La playlist ne répond pas')));
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------ */
/* Routeur                                                             */
/* ------------------------------------------------------------------ */

function clientIp(req) {
  return req.socket.remoteAddress || '';
}

/** Les routes média acceptent une session OU un lien signé (?k=) pour les TV / lecteurs externes. */
function canAccessMedia(req, url, id) {
  return security.isAuthenticated(req, url) || security.verifyMedia(id, url.searchParams.get('k'));
}

function dlnaServerEnabled() {
  const flag = process.env.DLNA_SERVER;
  if (flag === '0' || flag === 'false') return false;
  if (flag === '1' || flag === 'true') return true;
  return !security.enabled; // désactivé par défaut quand un code d'accès protège la bibliothèque
}

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/{2,}/g, '/');
  const method = req.method;

  if (method === 'OPTIONS') {
    const cors = security.corsHeaders(req);
    res.writeHead(Object.keys(cors).length ? 204 : 403, { ...cors, 'Access-Control-Max-Age': '600' });
    res.end();
    return;
  }

  // Protection CSRF : une requête qui modifie l'état doit venir d'une origine autorisée
  const mutating = !['GET', 'HEAD'].includes(method);
  if (mutating && !pathname.startsWith('/dlna/') && !security.isOriginAllowed(req)) {
    sendJson(req, res, 403, { error: 'Origine non autorisée. Ajoutez-la à ALLOWED_ORIGINS sur le serveur.' });
    return;
  }

  // ---- Routes publiques ----
  if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
    const authed = security.isAuthenticated(req, url);
    const base = {
      app: 'keibstream-server',
      version: VERSION,
      name: SERVER_NAME,
      authRequired: security.enabled,
      authenticated: authed
    };
    if (!authed) return sendJson(req, res, 200, base);
    return sendJson(req, res, 200, {
      ...base,
      hostname: os.hostname(),
      platform: `${os.platform()} ${os.arch()}`,
      node: process.versions.node,
      uptimeSec: Math.floor(process.uptime()),
      ffmpeg: CAPABILITIES.ffmpeg,
      ffprobe: CAPABILITIES.ffprobe,
      sourcesCount: serverState.sources.length,
      itemsCount: serverState.items.length,
      scanning: serverState.scanning,
      lastScan: serverState.lastScan,
      dlnaServer: dlnaServerEnabled(),
      lanUrls: getLanUrls(actualPort()),
      publicUrl: publicBase(req)
    });
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const body = await readJsonBody(req, 4096);
    const result = security.login(String(body.code || ''), clientIp(req));
    if (!result.ok) return sendJson(req, res, result.status, { error: result.error });
    const extra = security.enabled ? { 'Set-Cookie': security.sessionCookie(result.token, req) } : {};
    return sendJson(req, res, 200, { ok: true, token: result.token, authRequired: security.enabled }, extra);
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    security.logout(security.readToken(req, url));
    return sendJson(req, res, 200, { ok: true }, { 'Set-Cookie': security.clearCookie() });
  }

  // ---- Médias (session ou lien signé) ----
  const streamMatch = pathname.match(/^\/api\/stream\/([\w-]+)$/);
  if (streamMatch && (method === 'GET' || method === 'HEAD')) {
    const id = streamMatch[1];
    if (!canAccessMedia(req, url, id)) return sendJson(req, res, 401, { error: 'Accès refusé' });
    const item = findItem(id);
    if (!item) return sendJson(req, res, 404, { error: 'Média introuvable (relancez un scan)' });
    if (item.sourceType === 'webdav') {
      const src = findSource(item.sourceId);
      if (!src) return sendJson(req, res, 404, { error: 'Source WebDAV supprimée' });
      return proxyWebDavStream({ url: item.remoteUrl, username: src.username, password: src.password }, req, res, { ...BASE_HEADERS, ...security.corsHeaders(req) });
    }
    return streamFileWithRange(item.filePath, req, res);
  }

  const posterMatch = pathname.match(/^\/api\/poster\/([\w-]+)$/);
  if (posterMatch && (method === 'GET' || method === 'HEAD')) {
    const id = posterMatch[1];
    if (!canAccessMedia(req, url, id)) return sendJson(req, res, 401, { error: 'Accès refusé' });
    const item = findItem(id);
    if (!item || !item.posterFile) return sendJson(req, res, 404, { error: 'Affiche introuvable' });
    return streamFileWithRange(item.posterFile, req, res, { cache: 'private, max-age=86400' });
  }

  const embSubMatch = pathname.match(/^\/api\/subtitles\/([\w-]+)\/embedded\/(\d+)\.vtt$/);
  if (embSubMatch && method === 'GET') {
    const id = embSubMatch[1];
    if (!canAccessMedia(req, url, id)) return sendJson(req, res, 401, { error: 'Accès refusé' });
    const item = findItem(id);
    if (!item || !item.filePath) return sendJson(req, res, 404, { error: 'Média introuvable' });
    for (const [k, v] of Object.entries({ ...BASE_HEADERS, ...security.corsHeaders(req) })) res.setHeader(k, v);
    return extractEmbeddedSubtitle(item.filePath, Number(embSubMatch[2]), res);
  }

  const subMatch = pathname.match(/^\/api\/subtitles\/([\w-]+)\/(\d+)\.vtt$/);
  if (subMatch && method === 'GET') {
    const id = subMatch[1];
    if (!canAccessMedia(req, url, id)) return sendJson(req, res, 401, { error: 'Accès refusé' });
    const item = findItem(id);
    const sub = item && item.subtitles && item.subtitles[Number(subMatch[2])];
    if (!sub) return sendJson(req, res, 404, { error: 'Sous-titres introuvables' });
    let vtt;
    if (sub.remoteUrl) {
      const src = findSource(item.sourceId);
      const buf = await fetchWebDavBuffer(sub.remoteUrl, src || {});
      vtt = srtToWebVtt(decodeSubtitleBuffer(buf));
    } else {
      if (!fs.existsSync(sub.filePath)) return sendJson(req, res, 404, { error: 'Fichier de sous-titres introuvable' });
      vtt = readSubtitleAsVtt(sub.filePath);
    }
    return sendText(req, res, 200, vtt, 'text/vtt; charset=utf-8', { 'Cache-Control': 'private, max-age=600' });
  }

  const transMatch = pathname.match(/^\/api\/transcode\/([\w-]+)\/stream\.mp4$/);
  if (transMatch && (method === 'GET' || method === 'HEAD')) {
    const id = transMatch[1];
    if (!canAccessMedia(req, url, id)) return sendJson(req, res, 401, { error: 'Accès refusé' });
    const item = findItem(id);
    if (!item || !item.filePath) return sendJson(req, res, 404, { error: 'Média introuvable' });
    if (method === 'HEAD') {
      res.writeHead(CAPABILITIES.ffmpeg ? 200 : 501, { 'Content-Type': 'video/mp4', ...security.corsHeaders(req) });
      res.end();
      return;
    }
    return streamTranscodedMp4(item.filePath, {
      quality: url.searchParams.get('quality') || '1080p',
      startSeconds: Number(url.searchParams.get('start') || 0),
      audioIndex: Number(url.searchParams.get('audio') || 0)
    }, req, res, { ...BASE_HEADERS, ...security.corsHeaders(req) });
  }

  // ---- Serveur multimédia DLNA intégré (pour les TV du réseau local) ----
  if (pathname.startsWith('/dlna/')) {
    if (!dlnaServerEnabled()) return sendJson(req, res, 404, { error: 'Serveur DLNA désactivé' });
    const base = lanUrlFor(clientIp(req).replace(/^::ffff:/, ''));
    const xmlType = 'text/xml; charset="utf-8"';
    if (pathname === '/dlna/device.xml') return sendText(req, res, 200, dlna.buildMediaServerDeviceXml(serverState.uuid, base, SERVER_NAME), xmlType);
    if (pathname === '/dlna/cds.xml') return sendText(req, res, 200, dlna.CDS_SCPD_XML, xmlType);
    if (pathname === '/dlna/cm.xml') return sendText(req, res, 200, dlna.CM_SCPD_XML, xmlType);
    if (pathname === '/dlna/cds/control' && method === 'POST') {
      const body = (await readBody(req, 256 * 1024)).toString('utf8');
      const action = String(req.headers.soapaction || '').replace(/"/g, '').split('#')[1] || (body.includes('Browse') ? 'Browse' : '');
      if (action === 'GetSystemUpdateID') return sendText(req, res, 200, dlna.buildSimpleSoapResponse('ContentDirectory', action, '<Id>1</Id>'), xmlType);
      if (action === 'GetSearchCapabilities') return sendText(req, res, 200, dlna.buildSimpleSoapResponse('ContentDirectory', action, '<SearchCaps></SearchCaps>'), xmlType);
      if (action === 'GetSortCapabilities') return sendText(req, res, 200, dlna.buildSimpleSoapResponse('ContentDirectory', action, '<SortCaps></SortCaps>'), xmlType);
      const urlFor = (item, kind) => `${base}${signed(kind === 'poster' ? item.posterPath : item.streamPath, item.id)}`;
      return sendText(req, res, 200, dlna.buildContentDirectoryBrowseResponse(serverState.items, urlFor, body), xmlType);
    }
    if (pathname === '/dlna/cm/control' && method === 'POST') {
      const body = (await readBody(req, 64 * 1024)).toString('utf8');
      if (body.includes('GetProtocolInfo')) {
        return sendText(req, res, 200, dlna.buildSimpleSoapResponse('ConnectionManager', 'GetProtocolInfo', '<Source>http-get:*:video/mp4:*,http-get:*:video/x-matroska:*,http-get:*:video/x-msvideo:*,http-get:*:video/webm:*</Source><Sink></Sink>'), xmlType);
      }
      return sendText(req, res, 200, dlna.buildSimpleSoapResponse('ConnectionManager', 'GetCurrentConnectionIDs', '<ConnectionIDs>0</ConnectionIDs>'), xmlType);
    }
    if (/\/event$/.test(pathname)) {
      res.writeHead(200, { SID: `uuid:${serverState.uuid}`, TIMEOUT: 'Second-1800' });
      res.end();
      return;
    }
    return sendJson(req, res, 404, { error: 'Ressource DLNA inconnue' });
  }

  // ---- À partir d'ici : authentification requise pour toute l'API ----
  if (pathname.startsWith('/api/')) {
    if (!security.isAuthenticated(req, url)) {
      return sendJson(req, res, 401, { error: 'Code d’accès requis', authRequired: true });
    }
    return handleApi(req, res, url, pathname, method);
  }

  return serveStaticFrontend(pathname, req, res);
}

async function handleApi(req, res, url, pathname, method) {
  // Bibliothèque
  if (pathname === '/api/library' && method === 'GET') {
    return sendJson(req, res, 200, {
      items: serverState.items.map(sanitizeClientItem),
      sources: serverState.sources.map(publicSource),
      scanning: serverState.scanning,
      lastScan: serverState.lastScan
    });
  }

  const infoMatch = pathname.match(/^\/api\/media\/([\w-]+)\/info$/);
  if (infoMatch && method === 'GET') {
    const item = findItem(infoMatch[1]);
    if (!item) return sendJson(req, res, 404, { error: 'Média introuvable' });
    const info = item.filePath ? await probeMedia(item.filePath) : null;
    return sendJson(req, res, 200, {
      id: item.id,
      ffmpeg: CAPABILITIES.ffmpeg,
      info,
      embeddedSubtitles: info ? info.subtitles.filter((s) => s.text).map((s) => ({
        ...s,
        path: signed(`/api/subtitles/${item.id}/embedded/${s.index}.vtt`, item.id)
      })) : []
    });
  }

  // Sources
  if (pathname === '/api/sources' && method === 'GET') {
    return sendJson(req, res, 200, { sources: serverState.sources.map(publicSource) });
  }

  if (pathname === '/api/sources' && method === 'POST') {
    const body = await readJsonBody(req);
    const rawPath = String(body.path || '').trim();
    if (!rawPath) return sendJson(req, res, 400, { error: 'Chemin de dossier requis' });
    const resolved = path.resolve(rawPath);
    if (resolved === path.parse(resolved).root) return sendJson(req, res, 400, { error: 'Indexer la racine du disque n’est pas autorisé : choisissez un dossier de vidéos.' });
    if (resolved === DATA_DIR || resolved.startsWith(DATA_DIR + path.sep)) return sendJson(req, res, 400, { error: 'Ce dossier est réservé au serveur' });
    const roots = splitMediaDirs(process.env.MEDIA_ROOTS).map((r) => path.resolve(r));
    if (roots.length && !roots.some((r) => resolved === r || resolved.startsWith(r + path.sep))) {
      return sendJson(req, res, 403, { error: `Dossier hors des emplacements autorisés (${roots.join(', ')})` });
    }
    let st;
    try { st = fs.statSync(resolved); } catch { st = null; }
    if (!st || !st.isDirectory()) return sendJson(req, res, 400, { error: `Dossier introuvable sur le serveur : ${resolved}` });
    if (serverState.sources.some((s) => s.type === 'nas-folder' && path.resolve(s.path) === resolved)) {
      return sendJson(req, res, 409, { error: 'Ce dossier est déjà indexé' });
    }
    const source = {
      id: 'nas-' + crypto.randomBytes(5).toString('hex'),
      name: String(body.name || path.basename(resolved) || 'Dossier').trim().slice(0, 80),
      type: 'nas-folder',
      path: resolved,
      itemCount: 0,
      lastScan: 0
    };
    serverState.sources.push(source);
    await scanAllSources();
    return sendJson(req, res, 201, { source: publicSource(source), scanned: source.itemCount });
  }

  if (pathname === '/api/webdav/sources' && method === 'POST') {
    const body = await readJsonBody(req);
    const target = String(body.url || '').trim();
    if (!/^https?:\/\//i.test(target)) return sendJson(req, res, 400, { error: 'URL WebDAV invalide (http:// ou https://)' });
    const source = {
      id: 'webdav-' + crypto.randomBytes(5).toString('hex'),
      name: String(body.name || new URL(target).hostname).trim().slice(0, 80),
      type: 'webdav',
      url: target,
      username: String(body.username || ''),
      password: String(body.password || ''),
      itemCount: 0,
      lastScan: 0
    };
    // Vérifie la connexion avant d'enregistrer
    const browse = await browseWebDav({ url: source.url, username: source.username, password: source.password });
    const items = buildWebDavItems(source, browse);
    source.itemCount = items.length;
    source.lastScan = Date.now();
    serverState.sources.push(source);
    serverState.items.push(...items);
    saveServerState();
    return sendJson(req, res, 201, { source: publicSource(source), scanned: items.length });
  }

  if (pathname === '/api/sources/scan' && method === 'POST') {
    const items = await scanAllSources();
    return sendJson(req, res, 200, { ok: true, totalItems: items.length, sources: serverState.sources.map(publicSource) });
  }

  const delSrcMatch = pathname.match(/^\/api\/sources\/([\w-]+)$/);
  if (delSrcMatch && method === 'DELETE') {
    const id = delSrcMatch[1];
    const before = serverState.sources.length;
    serverState.sources = serverState.sources.filter((s) => s.id !== id);
    if (serverState.sources.length === before) return sendJson(req, res, 404, { error: 'Source inconnue' });
    serverState.items = serverState.items.filter((i) => i.sourceId !== id);
    saveServerState();
    return sendJson(req, res, 200, { ok: true });
  }

  // IPTV / M3U
  if (pathname === '/api/proxy/m3u' && method === 'GET') {
    const target = url.searchParams.get('url') || '';
    const fetched = await fetchRemoteText(target);
    if (fetched.status >= 400) return sendJson(req, res, 502, { error: `La playlist a répondu HTTP ${fetched.status}` });
    if (!/#EXTM3U|#EXTINF|^https?:\/\//m.test(fetched.text.slice(0, 200000))) {
      return sendJson(req, res, 422, { error: 'Le fichier téléchargé n’est pas une playlist M3U' });
    }
    return sendText(req, res, 200, fetched.text, 'text/plain; charset=utf-8');
  }

  if (pathname === '/api/playlist.m3u' && method === 'GET') {
    const base = publicBase(req);
    const clean = (s) => String(s || '').replace(/[\r\n,"]+/g, ' ').trim();
    const lines = ['#EXTM3U'];
    for (const item of serverState.items) {
      const logo = item.posterPath ? ` tvg-logo="${base}${signed(item.posterPath, item.id)}"` : '';
      lines.push(`#EXTINF:-1${logo} group-title="${clean(item.series || item.category || 'Keibstream')}",${clean(item.title)}${item.year ? ` (${item.year})` : ''}`);
      lines.push(`${base}${security.enabled ? signed(item.streamPath, item.id) : item.streamPath}`);
    }
    return sendText(req, res, 200, lines.join('\n') + '\n', 'audio/x-mpegurl; charset=utf-8', {
      'Content-Disposition': 'attachment; filename="keibstream.m3u"'
    });
  }

  // DLNA : diffusion vers les TV
  if (pathname === '/api/dlna/devices' && method === 'GET') {
    return sendJson(req, res, 200, { devices: dlna.getCachedDevices() });
  }

  if (pathname === '/api/dlna/discover' && method === 'POST') {
    const devices = await dlna.discoverDlnaDevices(2500);
    return sendJson(req, res, 200, { devices });
  }

  if (pathname === '/api/dlna/add' && method === 'POST') {
    const body = await readJsonBody(req, 4096);
    const device = await dlna.addDeviceByLocation(body.location);
    return sendJson(req, res, 201, { device, devices: dlna.getCachedDevices() });
  }

  if (pathname === '/api/dlna/cast' && method === 'POST') {
    const body = await readJsonBody(req);
    let mediaUrl = String(body.url || '');
    let mimeType = 'video/mp4';
    // Média du serveur : on construit nous-mêmes une URL signée joignable par la TV
    if (body.itemId) {
      const item = findItem(String(body.itemId));
      if (!item) return sendJson(req, res, 404, { error: 'Média introuvable' });
      const dev = dlna.getCachedDevices().find((d) => d.id === body.deviceId);
      const base = lanUrlFor(dev && dev.host);
      const useTranscode = Boolean(body.transcode) && item.transcodePath && CAPABILITIES.ffmpeg;
      mediaUrl = base + signed(useTranscode ? item.transcodePath : item.streamPath, item.id);
      mimeType = useTranscode ? 'video/mp4' : dlna.mimeForItem(item);
    }
    if (!/^https?:\/\//i.test(mediaUrl)) return sendJson(req, res, 400, { error: 'Ce média n’a pas d’adresse réseau lisible par une TV' });
    const result = await dlna.castUrlToDlna(String(body.deviceId || ''), { url: mediaUrl, title: String(body.title || 'Keibstream'), mimeType });
    return sendJson(req, res, 200, result);
  }

  if (pathname === '/api/dlna/control' && method === 'POST') {
    const body = await readJsonBody(req);
    await dlna.controlDlnaDevice(String(body.deviceId || ''), String(body.action || ''), body.value);
    return sendJson(req, res, 200, { ok: true });
  }

  // Télécommande
  if (pathname === '/api/remote/session' && method === 'POST') {
    return sendJson(req, res, 201, { ...remoteHub.createSession(), pairBase: publicBase(req) });
  }

  const sseMatch = pathname.match(/^\/api\/remote\/events\/([A-Za-z0-9]+)$/);
  if (sseMatch && method === 'GET') {
    return remoteHub.attachSseClient(sseMatch[1], url.searchParams.get('role'), req, res, { ...BASE_HEADERS, ...security.corsHeaders(req) });
  }

  const cmdMatch = pathname.match(/^\/api\/remote\/command\/([A-Za-z0-9]+)$/);
  if (cmdMatch && method === 'POST') {
    const result = remoteHub.pushCommand(cmdMatch[1], await readJsonBody(req, 128 * 1024));
    return sendJson(req, res, result.ok ? 200 : result.status, result);
  }

  const stMatch = pathname.match(/^\/api\/remote\/state\/([A-Za-z0-9]+)$/);
  if (stMatch && method === 'POST') {
    const result = remoteHub.pushState(stMatch[1], await readJsonBody(req, 16 * 1024));
    return sendJson(req, res, result.ok ? 200 : result.status, result);
  }

  const existsMatch = pathname.match(/^\/api\/remote\/exists\/([A-Za-z0-9]+)$/);
  if (existsMatch && method === 'GET') {
    return sendJson(req, res, 200, { exists: remoteHub.sessionExists(existsMatch[1]) });
  }

  // Profils & reprise synchronisés
  if (pathname === '/api/userdata' && method === 'GET') {
    return sendJson(req, res, 200, userData.get());
  }
  if (pathname === '/api/userdata' && (method === 'POST' || method === 'PUT')) {
    const merged = userData.merge(await readJsonBody(req, 8 * 1024 * 1024));
    return sendJson(req, res, 200, merged);
  }

  return sendJson(req, res, 404, { error: 'Point d’accès API inconnu' });
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error('[erreur]', req.method, req.url.split('?')[0], err.message);
    if (!res.headersSent) sendJson(req, res, status, { error: err.message || 'Erreur interne du serveur' });
    else res.destroy();
  });
});
server.keepAliveTimeout = 65000;

let scanTimer = null;

async function startServer(port = PORT, host = HOST) {
  loadServerState();
  await scanAllSources();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });

  const p = actualPort();
  if (SCAN_INTERVAL_MIN > 0) {
    scanTimer = setInterval(() => scanAllSources().catch(() => {}), SCAN_INTERVAL_MIN * 60 * 1000);
    scanTimer.unref();
  }
  const announce = process.env.DLNA_ANNOUNCE !== '0' && dlnaServerEnabled() && host !== '127.0.0.1';
  if (announce) {
    dlna.startSsdpAnnouncer({ uuid: serverState.uuid, getLocation: (addr) => `${lanUrlFor(addr)}/dlna/device.xml` });
  }

  if (process.env.QUIET !== '1') {
    const urls = getLanUrls(p);
    console.log('');
    console.log(`  Keibstream ${VERSION} — serveur compagnon`);
    console.log(`  • Sur cet appareil : http://localhost:${p}`);
    console.log(`  • Sur le réseau    : ${urls[0]}`);
    console.log(`  • Mode TV          : ${urls[0]}/?mode=tv`);
    console.log(`  • Playlist M3U     : ${urls[0]}/api/playlist.m3u`);
    console.log(`  • Code d’accès     : ${security.enabled ? 'activé' : 'désactivé (définissez ACCESS_CODE pour protéger l’accès)'}`);
    console.log(`  • FFmpeg           : ${CAPABILITIES.ffmpeg ? 'disponible (conversion MKV/HEVC active)' : 'absent (lecture directe uniquement)'}`);
    console.log(`  • DLNA             : ${announce ? 'serveur multimédia annoncé sur le réseau' : 'serveur multimédia non annoncé'}`);
    console.log(`  • Bibliothèque     : ${serverState.items.length} vidéo(s) dans ${serverState.sources.length} source(s)`);
    console.log('');
  }
  return server;
}

function stopServer() {
  clearInterval(scanTimer);
  dlna.stopSsdpAnnouncer();
  if (userData) userData.saveNow();
  return new Promise((resolve) => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => resolve());
  });
}

if (require.main === module) {
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 22) {
    console.error(`Keibstream nécessite Node.js 22 ou plus récent (version actuelle : ${process.versions.node}).`);
    process.exit(1);
  }
  startServer().catch((err) => {
    console.error('Démarrage impossible :', err.message);
    process.exit(1);
  });
  const shutdown = () => stopServer().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { server, startServer, stopServer, scanAllSources, serverState, splitMediaDirs, parseRange, security, stableId };
