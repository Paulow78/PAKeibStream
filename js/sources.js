/* ==========================================================================
   Keibstream — Sources vidéo
   Serveur compagnon (NAS / Docker), WebDAV, Jellyfin / Emby, Plex,
   IPTV M3U, Google Drive, liens directs, dossiers locaux, fiches TMDB.
   ========================================================================== */

import { store } from './storage.js';
import { parseFilename, detectLang, crossBasename } from './parse.js';
import { safeUrl, safeImageUrl, hashString, debounce, subtitleFileToVttUrl } from './util.js';

export { parseFilename as parseMediaFilename };

export const VIDEO_EXTENSIONS = new Set([
  'mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'ts', 'm2ts', 'mts',
  'ogv', 'wmv', 'flv', 'mpg', 'mpeg', '3gp', 'm3u8', 'mpd'
]);
const SUBTITLE_EXTENSIONS = new Set(['srt', 'vtt']);

function extOf(name = '') {
  const m = String(name).toLowerCase().match(/\.([a-z0-9]{1,5})$/);
  return m ? m[1] : '';
}

export function isVideoFilename(name = '') {
  return VIDEO_EXTENSIONS.has(extOf(name));
}

/** Nom de série : titre analysé, ou le nom du dossier parent si le fichier ne dit rien. */
function seriesNameFor(meta, relativePath = '') {
  if (meta.season == null) return '';
  if (meta.title && !/^(e|ep|episode)?\s*\d+$/i.test(meta.title)) return meta.title;
  const parts = String(relativePath).split(/[\\/]/).filter(Boolean);
  for (let i = parts.length - 2; i >= 0; i--) {
    if (!/^(s|saison|season)\s*\d+$/i.test(parts[i])) return parts[i];
  }
  return meta.title || 'Série';
}

function episodeTitle(series, meta) {
  const code = `S${String(meta.season).padStart(2, '0')}E${String(meta.episode ?? 0).padStart(2, '0')}`;
  return `${series} — ${code}`;
}

/** Fiche commune pour un fichier vidéo trouvé dans une source. */
function itemFromFilename(fileName, { relativePath = '', id, sourceId, sourceType, sourceName, tag }) {
  const meta = parseFilename(fileName);
  const series = seriesNameFor(meta, relativePath || fileName);
  return {
    id,
    title: series ? episodeTitle(series, meta) : meta.title,
    year: meta.year,
    season: meta.season,
    episode: meta.episode,
    series,
    quality: meta.quality,
    tags: [tag, ...meta.tags].filter(Boolean),
    category: series ? 'Séries' : 'Films',
    sourceType,
    sourceId,
    sourceName,
    fileName: crossBasename(fileName)
  };
}

/**
 * Reconnaît le type d'un lien collé : Drive, YouTube, Vimeo, HLS, DASH ou vidéo directe.
 * Les schémas dangereux (javascript:, data:…) sont refusés.
 */
export function analyzeMediaUrl(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) return { sourceType: 'direct', url: '', playableUrl: '' };

  if (/drive\.google\.com\/.*\/folders\/([a-zA-Z0-9_-]+)/.test(raw)) {
    return { sourceType: 'drive-folder', url: raw, playableUrl: raw };
  }

  const driveFile = raw.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([a-zA-Z0-9_-]+)/);
  if (driveFile) {
    return { sourceType: 'drive', url: driveFile[1], playableUrl: `https://drive.google.com/file/d/${driveFile[1]}/preview` };
  }

  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw) && !raw.includes('/') && /^[a-zA-Z0-9_-]{20,}$/.test(raw)) {
    return { sourceType: 'drive', url: raw, playableUrl: `https://drive.google.com/file/d/${raw}/preview` };
  }

  const yt = raw.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (yt) {
    return { sourceType: 'embed', url: raw, playableUrl: `https://www.youtube-nocookie.com/embed/${yt[1]}?autoplay=1&rel=0` };
  }

  const vimeo = raw.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (vimeo) {
    return { sourceType: 'embed', url: raw, playableUrl: `https://player.vimeo.com/video/${vimeo[1]}?autoplay=1` };
  }

  const safe = safeUrl(raw, { allowBlob: false });
  if (!safe) return { sourceType: 'invalid', url: '', playableUrl: '' };

  if (/\.m3u8(\?|#|$)/i.test(safe)) return { sourceType: 'hls', url: safe, playableUrl: safe };
  if (/\.mpd(\?|#|$)/i.test(safe)) return { sourceType: 'dash', url: safe, playableUrl: safe };
  return { sourceType: 'direct', url: safe, playableUrl: safe };
}

/** Affiche générée (SVG) pour les vidéos sans jaquette. */
export function generatePosterDataUri(title = 'Keibstream', subtitle = 'Vidéo', seed = 0) {
  const palettes = [
    ['#161b26', '#2a2015', '#e0a44b'],
    ['#141c24', '#162836', '#56a8e8'],
    ['#1c171b', '#2f1d1d', '#d97757'],
    ['#141e1b', '#1b2e28', '#52b788'],
    ['#1a1a22', '#262432', '#c8b273']
  ];
  let hash = seed;
  const t = String(title || 'Keibstream');
  for (let i = 0; i < t.length; i++) hash = ((hash << 5) - hash) + t.charCodeAt(i);
  const [c1, c2, acc] = palettes[Math.abs(hash) % palettes.length];
  const xml = (s) => s.replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[m]));

  // Titre sur deux lignes au maximum
  const words = t.split(/\s+/);
  const lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if ((cur + ' ' + w).trim().length > 20 && cur) {
      if (lines.length === 2) { lines[1] = (lines[1] + ' ' + w).slice(0, 19).trim() + '…'; break; }
      lines.push(w);
    } else {
      lines[lines.length - 1] = (cur + ' ' + w).trim();
    }
  }
  const startY = lines.length === 2 ? 452 : 482;
  const titleSvg = lines.map((l, i) => `<text x="42" y="${startY + i * 30}" fill="#f5f3ee" font-family="system-ui,sans-serif" font-size="24" font-weight="700">${xml(l)}</text>`).join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600">
    <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs>
    <rect width="400" height="600" fill="url(#bg)"/>
    <circle cx="310" cy="120" r="140" fill="${acc}" opacity="0.1"/>
    <rect x="28" y="28" width="344" height="544" rx="14" fill="none" stroke="${acc}" stroke-opacity="0.24" stroke-width="1.5"/>
    <polygon points="182,220 238,255 182,290" fill="${acc}" opacity="0.85"/>
    ${titleSvg}
    <text x="42" y="526" fill="${acc}" font-family="system-ui,sans-serif" font-size="14" font-weight="600" letter-spacing="1.4">${xml(String(subtitle).slice(0, 26).toUpperCase())}</text>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** Capture une image d'une vidéo locale pour servir de jaquette. */
export function captureLocalVideoThumbnail(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    let done = false;

    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ poster: '', duration: 0 }), 4500);

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? Math.floor(video.duration) : 0;
      video.onseeked = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 400;
          canvas.height = 600;
          const ctx = canvas.getContext('2d');
          const vw = video.videoWidth || 1280;
          const vh = video.videoHeight || 720;
          const scale = Math.max(400 / vw, 600 / vh);
          ctx.drawImage(video, (400 - vw * scale) / 2, (600 - vh * scale) / 2, vw * scale, vh * scale);
          finish({ poster: canvas.toDataURL('image/jpeg', 0.72), duration });
        } catch {
          finish({ poster: '', duration });
        }
      };
      video.currentTime = duration > 15 ? Math.min(duration * 0.18, 60) : 0.5;
    };
    video.onerror = () => finish({ poster: '', duration: 0 });
    video.src = url;
  });
}

/* ==========================================================================
   Serveur compagnon Keibstream (NAS / Docker / réseau local / Tailscale)
   ========================================================================== */

export class CompanionServerClient {
  constructor() {
    this.connected = false; // serveur joignable ET accès accordé
    this.reachable = false; // serveur joignable (peut demander un code)
    this.authRequired = false;
    this.baseUrl = '';
    this.info = null;
    this.lastError = '';
    this.listeners = new Set();
    this.syncing = false;
    this.pushUserDataSoon = debounce(() => this.pushUserData().catch(() => {}), 2500);
    store.subscribe((events) => {
      if (events.includes('dirty') && this.connected && store.settings.syncEnabled !== false) this.pushUserDataSoon();
    });
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    for (const fn of this.listeners) {
      try { fn(this); } catch (err) { console.error(err); }
    }
  }

  getCandidateUrl() {
    const configured = String(store.settings.serverUrl || '').trim().replace(/\/+$/, '');
    if (configured) return configured;
    // Application ouverte depuis le serveur lui-même (pas depuis GitHub Pages)
    if (location.protocol.startsWith('http') && !location.hostname.endsWith('github.io')) {
      return location.origin;
    }
    return '';
  }

  headers(extra = {}) {
    const h = { ...extra };
    if (store.settings.serverToken) h['X-Keibstream-Token'] = store.settings.serverToken;
    return h;
  }

  apiUrl(path) {
    return `${this.baseUrl}${path}`;
  }

  /** Appel à l'API du serveur ; lève une erreur lisible en cas d'échec. */
  async request(path, { method = 'GET', body, timeout = 30000, raw = false } = {}) {
    if (!this.baseUrl) throw new Error('Aucun serveur Keibstream configuré');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res;
    try {
      res = await fetch(this.apiUrl(path), {
        method,
        credentials: 'include',
        headers: this.headers(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal
      });
    } catch (err) {
      throw new Error(err.name === 'AbortError' ? 'Le serveur ne répond pas (délai dépassé)' : 'Serveur injoignable');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401) {
      this.connected = false;
      this.authRequired = true;
      this.notify();
    }
    if (raw) {
      if (!res.ok) throw new Error(`Erreur du serveur (HTTP ${res.status})`);
      return res;
    }
    let data = {};
    try { data = await res.json(); } catch { /* réponse vide */ }
    if (!res.ok) throw new Error(data.error || `Erreur du serveur (HTTP ${res.status})`);
    return data;
  }

  async checkHealth(customUrl = '') {
    const base = String(customUrl || this.getCandidateUrl()).trim().replace(/\/+$/, '');
    const previous = this.connected;
    if (!base) {
      this.connected = this.reachable = false;
      this.info = null;
      if (previous) this.notify();
      return null;
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${base}/api/health`, { credentials: 'include', headers: this.headers(), signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data && data.app === 'keibstream-server') {
        this.baseUrl = base;
        this.reachable = true;
        this.authRequired = Boolean(data.authRequired);
        this.connected = !data.authRequired || Boolean(data.authenticated);
        this.info = data;
        this.lastError = '';
        this.notify();
        return data;
      }
      throw new Error('Ce n’est pas un serveur Keibstream');
    } catch (err) {
      this.lastError = err.name === 'AbortError' ? 'Délai dépassé' : err.message;
    }
    this.connected = this.reachable = false;
    this.info = null;
    this.notify();
    return null;
  }

  async login(code) {
    const data = await this.request('/api/auth/login', { method: 'POST', body: { code: String(code || '').trim() } });
    await store.updateSettings({ serverToken: data.token || '' });
    await this.checkHealth(this.baseUrl);
    return this.connected;
  }

  async logout() {
    try { await this.request('/api/auth/logout', { method: 'POST' }); } catch { /* déjà déconnecté */ }
    await store.updateSettings({ serverToken: '' });
    await this.checkHealth(this.baseUrl);
  }

  /** Transforme une fiche du serveur en fiche de l'application (URL absolues). */
  mapServerItem(item) {
    const abs = (p) => (p ? this.apiUrl(p) : '');
    return {
      ...item,
      sourceType: item.sourceType || 'nas',
      url: abs(item.streamPath),
      streamUrl: abs(item.streamPath),
      transcodeUrl: abs(item.transcodePath),
      poster: item.posterPath ? abs(item.posterPath) : generatePosterDataUri(item.series || item.title, item.sourceName || 'NAS'),
      backdrop: item.posterPath ? abs(item.posterPath) : '',
      subtitles: (item.subtitles || []).map((s) => ({ label: s.label, lang: s.lang, forced: s.forced, url: abs(s.path) }))
    };
  }

  async syncFromServer() {
    if (!this.connected || this.syncing) return 0;
    this.syncing = true;
    try {
      const data = await this.request('/api/library');
      const serverItems = (data.items || []).map((i) => this.mapServerItem(i));
      await store.replaceServerItems(serverItems);
      await store.setServerSources(data.sources || []);
      if (store.settings.syncEnabled !== false) await this.pullUserData().catch(() => {});
      return serverItems.length;
    } finally {
      this.syncing = false;
    }
  }

  async addNasFolderSource(name, folderPath) {
    if (!this.connected) throw new Error('Connectez d’abord le serveur Keibstream (NAS / Docker)');
    const data = await this.request('/api/sources', { method: 'POST', body: { name, type: 'nas-folder', path: folderPath }, timeout: 300000 });
    await this.syncFromServer();
    return data;
  }

  async addWebDavSource({ name, url, username, password }) {
    const data = await this.request('/api/webdav/sources', { method: 'POST', body: { name, url, username, password }, timeout: 300000 });
    await this.syncFromServer();
    return data;
  }

  async rescanServer() {
    if (!this.connected) throw new Error('Serveur Keibstream non connecté');
    const data = await this.request('/api/sources/scan', { method: 'POST', timeout: 600000 });
    await this.syncFromServer();
    return data;
  }

  async deleteServerSource(sourceId) {
    if (!this.connected) throw new Error('Serveur Keibstream non connecté');
    await this.request(`/api/sources/${encodeURIComponent(sourceId)}`, { method: 'DELETE' });
    await store.removeSource(sourceId, true);
  }

  async getMediaInfo(itemId) {
    if (!this.connected) return null;
    try {
      const data = await this.request(`/api/media/${encodeURIComponent(itemId)}/info`, { timeout: 20000 });
      return {
        ...data,
        embeddedSubtitles: (data.embeddedSubtitles || []).map((s) => ({ ...s, url: this.apiUrl(s.path) }))
      };
    } catch {
      return null;
    }
  }

  playlistUrl() {
    return this.apiUrl('/api/playlist.m3u');
  }

  async downloadPlaylist() {
    const res = await this.request('/api/playlist.m3u', { raw: true });
    return res.text();
  }

  /* ---- Profils, reprises et favoris partagés entre appareils ---- */

  async pullUserData() {
    if (!this.connected) return;
    const data = await this.request('/api/userdata', { timeout: 15000 });
    await store.applySyncData(data);
    // Envoie aussi ce que cet appareil sait et que le serveur n'a pas encore
    await this.pushUserData();
  }

  async pushUserData() {
    if (!this.connected || store.settings.syncEnabled === false) return;
    const payload = store.buildSyncPayload();
    store.dirty.clear();
    const merged = await this.request('/api/userdata', { method: 'POST', body: payload, timeout: 20000 });
    await store.applySyncData(merged);
  }

  /* ---- DLNA ---- */

  async dlnaDevices() {
    return (await this.request('/api/dlna/devices')).devices || [];
  }

  async dlnaDiscover() {
    return (await this.request('/api/dlna/discover', { method: 'POST', timeout: 15000 })).devices || [];
  }

  async dlnaAdd(location) {
    return this.request('/api/dlna/add', { method: 'POST', body: { location }, timeout: 15000 });
  }

  async dlnaCast(payload) {
    return this.request('/api/dlna/cast', { method: 'POST', body: payload, timeout: 20000 });
  }

  async dlnaControl(deviceId, action, value) {
    return this.request('/api/dlna/control', { method: 'POST', body: { deviceId, action, value }, timeout: 10000 });
  }
}

export const companion = new CompanionServerClient();

/* ==========================================================================
   WebDAV (Synology, QNAP, Nextcloud, ownCloud, Freebox, kDrive…)
   ========================================================================== */

function parseMultistatusXml(xmlText, baseUrl) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const out = [];
  for (const r of Array.from(doc.getElementsByTagNameNS('*', 'response'))) {
    const hrefEl = r.getElementsByTagNameNS('*', 'href')[0];
    if (!hrefEl) continue;
    const href = hrefEl.textContent.trim();
    const isDir = r.getElementsByTagNameNS('*', 'collection').length > 0;
    let abs;
    try { abs = new URL(href, baseUrl).href; } catch { continue; }
    const sizeEl = r.getElementsByTagNameNS('*', 'getcontentlength')[0];
    out.push({ href: abs, isDir, size: sizeEl ? Number(sizeEl.textContent) || 0 : 0 });
  }
  return out;
}

/** Parcours WebDAV directement depuis le navigateur (le NAS doit autoriser CORS). */
async function browseWebDavDirect(rootUrl, authHeader, maxDepth = 3, maxFiles = 2000) {
  const root = rootUrl.endsWith('/') ? rootUrl : rootUrl + '/';
  const files = [];
  const subs = [];
  const queue = [{ url: root, depth: 0 }];
  const seen = new Set();
  while (queue.length && files.length < maxFiles) {
    const { url, depth } = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    const headers = { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' };
    if (authHeader) headers.Authorization = authHeader;
    const res = await fetch(url, {
      method: 'PROPFIND',
      headers,
      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>'
    });
    if (res.status !== 207 && !res.ok) {
      if (depth === 0) throw new Error(`WebDAV HTTP ${res.status}${res.status === 401 ? ' : identifiants refusés' : ''}`);
      continue;
    }
    for (const entry of parseMultistatusXml(await res.text(), url)) {
      if (!entry.href.startsWith(root) || entry.href === url) continue;
      const name = decodeURIComponent(entry.href.replace(/\/$/, '').split('/').pop() || '');
      if (entry.isDir) {
        if (depth + 1 <= maxDepth && !/^(\.|@eaDir|#recycle)/i.test(name)) queue.push({ url: entry.href, depth: depth + 1 });
      } else if (isVideoFilename(name) && !/\bsample\b/i.test(name)) {
        files.push({ name, url: entry.href, size: entry.size, rel: decodeURIComponent(entry.href.slice(root.length)) });
      } else if (SUBTITLE_EXTENSIONS.has(extOf(name))) {
        subs.push({ name, url: entry.href });
      }
    }
  }
  return { files, subs };
}

export async function scanWebDavSource({ name, url, username = '', password = '' }) {
  const cleanUrl = String(url || '').trim();
  if (!/^https?:\/\//i.test(cleanUrl)) throw new Error('Adresse WebDAV invalide (elle doit commencer par http:// ou https://)');

  // Avec le serveur : identifiants gardés côté serveur, lecture par le serveur (Range, pas de CORS)
  if (companion.connected) {
    const data = await companion.addWebDavSource({ name, url: cleanUrl, username, password });
    return data.scanned || 0;
  }

  if (username) {
    throw new Error('Un WebDAV protégé par mot de passe nécessite le serveur Keibstream : le navigateur ne peut pas lire une vidéo protégée sans exposer le mot de passe.');
  }

  const sourceId = 'webdav-' + hashString(cleanUrl);
  const { files, subs } = await browseWebDavDirect(cleanUrl, '');
  const items = files.map((f, idx) => {
    const base = f.name.replace(/\.[^.]+$/, '');
    const subtitles = subs
      .filter((s) => s.name.startsWith(base + '.') || s.name.startsWith(base + '_'))
      .map((s) => {
        const suffix = s.name.slice(base.length).replace(/\.(srt|vtt)$/i, '');
        const lang = detectLang(suffix);
        return { label: lang ? lang.toUpperCase() : 'Sous-titres', lang, url: s.url, needsConversion: /\.srt$/i.test(s.name) };
      });
    const item = itemFromFilename(f.name, { relativePath: f.rel, id: 'wd-' + hashString(f.url), sourceId, sourceType: 'webdav-direct', sourceName: name || 'WebDAV', tag: 'WebDAV' });
    return {
      ...item,
      url: f.url,
      streamUrl: f.url,
      fileSize: f.size,
      subtitles,
      poster: generatePosterDataUri(item.series || item.title, name || 'WebDAV', idx),
      synopsis: ''
    };
  });

  await store.addSource({ id: sourceId, name: name || 'WebDAV', type: 'webdav', config: { url: cleanUrl }, itemCount: items.length });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/* ==========================================================================
   Jellyfin / Emby
   ========================================================================== */

export async function connectJellyfinSource({ name, serverUrl, apiKey, userId = '' }) {
  const base = String(serverUrl || '').trim().replace(/\/+$/, '');
  const key = String(apiKey || '').trim();
  if (!/^https?:\/\//i.test(base) || !key) throw new Error('Adresse du serveur Jellyfin / Emby (http…) et clé API requises');

  const headers = {
    'X-Emby-Token': key,
    'X-MediaBrowser-Token': key,
    Authorization: `MediaBrowser Client="Keibstream", Device="Navigateur", DeviceId="keibstream-web", Version="4.0.0", Token="${key}"`,
    Accept: 'application/json'
  };

  let uid = String(userId || '').trim();
  if (!uid) {
    const usersRes = await fetch(`${base}/Users`, { headers });
    if (!usersRes.ok) throw new Error(`Impossible de joindre Jellyfin / Emby (HTTP ${usersRes.status})`);
    const users = await usersRes.json();
    if (!Array.isArray(users) || !users.length) throw new Error('Aucun utilisateur trouvé sur le serveur');
    uid = (users.find((u) => u.Policy && u.Policy.IsAdministrator) || users[0]).Id;
  }

  const fields = 'Overview,Genres,ProductionYear,RunTimeTicks,CommunityRating,MediaStreams';
  const pageSize = 500;
  const all = [];
  for (let start = 0; start < 20000; start += pageSize) {
    const res = await fetch(
      `${base}/Users/${encodeURIComponent(uid)}/Items?IncludeItemTypes=Movie,Episode&Recursive=true&Fields=${fields}&SortBy=SortName&StartIndex=${start}&Limit=${pageSize}`,
      { headers }
    );
    if (!res.ok) throw new Error(`Lecture du catalogue Jellyfin impossible (HTTP ${res.status})`);
    const payload = await res.json();
    const batch = payload.Items || [];
    all.push(...batch);
    if (batch.length < pageSize || all.length >= (payload.TotalRecordCount || 0)) break;
  }

  const sourceId = 'jf-' + hashString(base + '|' + uid);
  const k = encodeURIComponent(key);
  const items = all.map((entry) => {
    const streamUrl = `${base}/Videos/${entry.Id}/stream?static=true&api_key=${k}`;
    const poster = entry.ImageTags && entry.ImageTags.Primary
      ? `${base}/Items/${entry.Id}/Images/Primary?fillWidth=480&quality=88&api_key=${k}`
      : (entry.SeriesId ? `${base}/Items/${entry.SeriesId}/Images/Primary?fillWidth=480&quality=88&api_key=${k}` : generatePosterDataUri(entry.SeriesName || entry.Name, 'Jellyfin'));
    const backdrop = entry.BackdropImageTags && entry.BackdropImageTags.length
      ? `${base}/Items/${entry.Id}/Images/Backdrop?fillWidth=1280&quality=80&api_key=${k}`
      : poster;
    const subtitles = (entry.MediaStreams || [])
      .filter((s) => s.Type === 'Subtitle' && (s.IsTextSubtitleStream || /srt|subrip|vtt|ass/i.test(s.Codec || '')))
      .map((s) => ({
        label: s.DisplayTitle || s.Language || `Piste ${s.Index}`,
        lang: (s.Language || '').slice(0, 2),
        url: `${base}/Videos/${entry.Id}/${entry.Id}/Subtitles/${s.Index}/0/Stream.vtt?api_key=${k}`
      }));
    const isEpisode = entry.Type === 'Episode';
    return {
      id: `${sourceId}-${entry.Id}`,
      title: isEpisode && entry.SeriesName
        ? `${entry.SeriesName} — S${String(entry.ParentIndexNumber || 0).padStart(2, '0')}E${String(entry.IndexNumber || 0).padStart(2, '0')}${entry.Name ? ' · ' + entry.Name : ''}`
        : entry.Name,
      year: entry.ProductionYear || null,
      duration: entry.RunTimeTicks ? Math.floor(entry.RunTimeTicks / 10000000) : 0,
      category: isEpisode ? 'Séries' : ((entry.Genres && entry.Genres[0]) || 'Films'),
      tags: ['Jellyfin', ...(entry.Genres || []).slice(0, 2)],
      series: isEpisode ? entry.SeriesName || '' : '',
      season: isEpisode ? entry.ParentIndexNumber ?? null : null,
      episode: isEpisode ? entry.IndexNumber ?? null : null,
      quality: 'HD',
      rating: entry.CommunityRating ? Number(entry.CommunityRating.toFixed(1)) : null,
      sourceType: 'jellyfin',
      sourceId,
      sourceName: name || 'Jellyfin',
      url: streamUrl,
      streamUrl,
      // Jellyfin sait transcoder lui-même en HLS quand le navigateur ne lit pas le fichier
      fallbackUrl: `${base}/Videos/${entry.Id}/master.m3u8?MediaSourceId=${entry.Id}&VideoCodec=h264&AudioCodec=aac&api_key=${k}`,
      subtitles,
      poster,
      backdrop,
      synopsis: entry.Overview || ''
    };
  });

  await store.addSource({
    id: sourceId,
    name: name || 'Jellyfin / Emby',
    type: 'jellyfin',
    config: { serverUrl: base, userId: uid, apiKey: key },
    itemCount: items.length
  });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/* ==========================================================================
   Plex Media Server
   ========================================================================== */

export async function connectPlexSource({ name, serverUrl, token }) {
  const base = String(serverUrl || '').trim().replace(/\/+$/, '');
  const tk = String(token || '').trim();
  if (!/^https?:\/\//i.test(base) || !tk) throw new Error('Adresse du serveur Plex (http…) et jeton X-Plex-Token requis');
  const q = `X-Plex-Token=${encodeURIComponent(tk)}`;
  const get = async (path) => {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetch(`${base}${path}${sep}${q}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`Plex inaccessible (HTTP ${res.status})`);
    return res.json();
  };

  const secData = await get('/library/sections');
  const sections = ((secData.MediaContainer && secData.MediaContainer.Directory) || []).filter((s) => s.type === 'movie' || s.type === 'show');
  const sourceId = 'plex-' + hashString(base);
  const items = [];

  for (const sec of sections) {
    // type=4 : épisodes d'une bibliothèque de séries ; type=1 : films
    const typeParam = sec.type === 'show' ? 4 : 1;
    let data;
    try {
      data = await get(`/library/sections/${sec.key}/all?type=${typeParam}&X-Plex-Container-Start=0&X-Plex-Container-Size=5000`);
    } catch {
      continue;
    }
    for (const m of (data.MediaContainer && data.MediaContainer.Metadata) || []) {
      const media = m.Media && m.Media[0];
      const part = media && media.Part && media.Part[0];
      if (!part || !part.key) continue;
      const streamUrl = `${base}${part.key}?${q}`;
      const thumb = m.thumb || m.grandparentThumb;
      const poster = thumb ? `${base}${thumb}?${q}` : generatePosterDataUri(m.grandparentTitle || m.title, 'Plex');
      const isEpisode = m.type === 'episode';
      const res = String(media.videoResolution || '').toLowerCase();
      items.push({
        id: `${sourceId}-${m.ratingKey}`,
        title: isEpisode
          ? `${m.grandparentTitle} — S${String(m.parentIndex || 0).padStart(2, '0')}E${String(m.index || 0).padStart(2, '0')}${m.title ? ' · ' + m.title : ''}`
          : m.title,
        year: m.year || null,
        duration: m.duration ? Math.floor(m.duration / 1000) : 0,
        category: isEpisode ? 'Séries' : ((m.Genre && m.Genre[0] && m.Genre[0].tag) || 'Films'),
        tags: ['Plex', res ? (res === '4k' ? '4K' : `${res}p`) : 'HD'],
        series: isEpisode ? m.grandparentTitle || '' : '',
        season: isEpisode ? m.parentIndex ?? null : null,
        episode: isEpisode ? m.index ?? null : null,
        quality: res === '4k' ? '4K' : res === '1080' ? '1080p' : res === '720' ? '720p' : 'HD',
        rating: m.rating || m.audienceRating || null,
        sourceType: 'plex',
        sourceId,
        sourceName: name || 'Plex',
        url: streamUrl,
        streamUrl,
        poster,
        backdrop: m.art ? `${base}${m.art}?${q}` : poster,
        synopsis: m.summary || ''
      });
    }
  }

  await store.addSource({
    id: sourceId,
    name: name || 'Plex Media Server',
    type: 'plex',
    config: { serverUrl: base, token: tk },
    itemCount: items.length
  });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/* ==========================================================================
   IPTV / playlists M3U et M3U8
   ========================================================================== */

export function parseM3U(text, sourceId = 'iptv', sourceName = 'IPTV') {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const items = [];
  const seen = new Set();
  let current = null;
  let group = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      const attr = (n) => {
        const m = line.match(new RegExp(`${n}="([^"]*)"`, 'i'));
        return m ? m[1].trim() : '';
      };
      const durMatch = line.match(/^#EXTINF:\s*(-?\d+(?:\.\d+)?)/i);
      // Le titre suit la première virgule hors guillemets (il peut lui-même contenir des virgules)
      let title = '';
      let inQuote = false;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '"') inQuote = !inQuote;
        else if (line[i] === ',' && !inQuote) { title = line.slice(i + 1); break; }
      }
      current = {
        title: (title || attr('tvg-name') || '').trim().slice(0, 200),
        poster: safeUrl(attr('tvg-logo'), { allowBlob: false }),
        group: (attr('group-title') || group).slice(0, 80),
        duration: durMatch ? Math.max(0, Math.floor(Number(durMatch[1]))) : 0
      };
    } else if (line.startsWith('#EXTGRP:')) {
      group = line.slice(8).trim().slice(0, 80);
      if (current && !current.group) current.group = group;
    } else if (!line.startsWith('#')) {
      const url = safeUrl(line, { allowBlob: false });
      if (!/^https?:\/\//i.test(url) || seen.has(url)) { current = null; continue; }
      seen.add(url);
      const fallbackTitle = decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() || '') || 'Chaîne IPTV';
      const title = (current && current.title) || fallbackTitle;
      const isHls = /\.m3u8(\?|$)/i.test(url);
      const isVod = Boolean(current && current.duration > 0) || /\.(mp4|mkv|avi|mov|webm)(\?|$)/i.test(url);
      const meta = isVod ? parseFilename(title) : null;
      items.push({
        id: `${sourceId}-${hashString(url)}`,
        title: meta && meta.year ? meta.title : title,
        year: meta ? meta.year : null,
        duration: (current && current.duration) || 0,
        category: isVod ? 'Films' : 'IPTV / Direct',
        tags: ['IPTV', (current && current.group) || (isHls ? 'HLS' : 'Flux')].filter(Boolean),
        quality: isVod ? (meta ? meta.quality : 'HD') : 'LIVE',
        sourceType: isHls ? 'hls' : 'direct',
        sourceId,
        sourceName,
        url,
        streamUrl: url,
        poster: (current && current.poster) || generatePosterDataUri(title, sourceName, items.length),
        synopsis: current && current.group ? `${sourceName} — ${current.group}` : ''
      });
      current = null;
    }
  }
  return items;
}

export async function importM3UFromUrl({ name, url }) {
  const cleanUrl = String(url || '').trim();
  if (!/^https?:\/\//i.test(cleanUrl)) throw new Error('Adresse de playlist M3U / M3U8 invalide (http:// ou https://)');

  let text = '';
  if (companion.connected) {
    const res = await companion.request(`/api/proxy/m3u?url=${encodeURIComponent(cleanUrl)}`, { raw: true, timeout: 60000 });
    text = await res.text();
  } else {
    let res;
    try {
      res = await fetch(cleanUrl);
    } catch {
      throw new Error('Playlist inaccessible depuis le navigateur (CORS). Passez par le serveur Keibstream ou importez le fichier .m3u.');
    }
    if (!res.ok) throw new Error(`Playlist inaccessible (HTTP ${res.status})`);
    text = await res.text();
  }
  return importM3UText(name || 'Playlist IPTV', text, cleanUrl);
}

export async function importM3UText(name, text, url = '') {
  const sourceId = 'iptv-' + hashString(url || name || String(Date.now()));
  const items = parseM3U(text, sourceId, name || 'IPTV');
  if (!items.length) throw new Error('Aucun flux vidéo valide trouvé dans ce fichier M3U');
  await store.addSource({ id: sourceId, name: name || 'Playlist IPTV', type: 'iptv', config: { url }, itemCount: items.length });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/** Playlist #EXTM3U de la bibliothèque (VLC, Kodi, Infuse, TV connectées…). */
export function buildLibraryM3U(items) {
  const clean = (s) => String(s || '').replace(/[\r\n"]+/g, ' ').trim();
  const lines = ['#EXTM3U'];
  for (const item of items) {
    let url = resolveStreamUrl(item);
    if (!url || url.startsWith('blob:') || ['drive-folder', 'embed', 'drive'].includes(item.sourceType)) continue;
    try { url = new URL(url, location.href).href; } catch { continue; }
    const logo = /^https?:\/\//.test(item.poster || '') ? ` tvg-logo="${clean(item.poster)}"` : '';
    const group = ` group-title="${clean(item.series || item.category || 'Keibstream').replace(/,/g, ' ')}"`;
    lines.push(`#EXTINF:${item.duration || -1}${logo}${group},${clean(item.title)}${item.year ? ` (${item.year})` : ''}`);
    lines.push(url);
  }
  return lines.join('\n') + '\n';
}

/* ==========================================================================
   Dossiers locaux et disques réseau montés (File System Access API)
   ========================================================================== */

async function collectFilesFromDirectoryHandle(dirHandle, pathPrefix = '', out = { videos: [], subs: [] }, maxFiles = 1500, depth = 0) {
  if (depth > 6) return out;
  for await (const entry of dirHandle.values()) {
    if (out.videos.length >= maxFiles) break;
    const rel = pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name;
    if (entry.kind === 'file') {
      if (isVideoFilename(entry.name) && !/\bsample\b/i.test(entry.name)) out.videos.push({ file: await entry.getFile(), relativePath: rel });
      else if (SUBTITLE_EXTENSIONS.has(extOf(entry.name))) out.subs.push({ file: await entry.getFile(), relativePath: rel });
    } else if (entry.kind === 'directory' && !/^(\.|@eaDir|#recycle|\$RECYCLE)/i.test(entry.name)) {
      await collectFilesFromDirectoryHandle(entry, rel, out, maxFiles, depth + 1);
    }
  }
  return out;
}

export async function pickLocalNasFolder() {
  if (!('showDirectoryPicker' in window)) throw new Error('UNSUPPORTED_DIR_PICKER');
  const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
  const sourceId = 'localdir-' + hashString(dirHandle.name + Date.now());
  await store.saveDirectoryHandle(sourceId, dirHandle);
  const collected = await collectFilesFromDirectoryHandle(dirHandle);
  if (!collected.videos.length) throw new Error('Aucun fichier vidéo trouvé dans ce dossier');
  return registerLocalFiles(collected, sourceId, dirHandle.name);
}

export async function rescanSavedLocalFolder(source) {
  const handle = await store.getDirectoryHandle(source.id);
  if (!handle) throw new Error('Autorisation expirée : resélectionnez ce dossier');
  const perm = await handle.requestPermission({ mode: 'read' });
  if (perm !== 'granted') throw new Error('Accès au dossier refusé');
  const collected = await collectFilesFromDirectoryHandle(handle);
  return registerLocalFiles(collected, source.id, source.name);
}

export async function importLocalFileList(fileList, sourceName = 'Fichiers locaux') {
  const all = Array.from(fileList || []);
  const collected = {
    videos: all.filter((f) => isVideoFilename(f.name)).map((file) => ({ file, relativePath: file.webkitRelativePath || file.name })),
    subs: all.filter((f) => SUBTITLE_EXTENSIONS.has(extOf(f.name))).map((file) => ({ file, relativePath: file.webkitRelativePath || file.name }))
  };
  if (!collected.videos.length) throw new Error('Aucun fichier vidéo pris en charge sélectionné');
  const sourceId = 'local-' + hashString(sourceName + (collected.videos[0].relativePath || ''));
  return registerLocalFiles(collected, sourceId, sourceName);
}

async function registerLocalFiles({ videos, subs = [] }, sourceId, folderName) {
  const items = [];
  for (let idx = 0; idx < videos.length; idx++) {
    const { file, relativePath } = videos[idx];
    // Identifiant stable : la reprise de lecture survit à un nouvel import du même dossier
    const id = 'lf-' + hashString(`${relativePath}|${file.size}`);
    const prev = store.localFileMap.get(id);
    if (prev && prev.objectUrl) URL.revokeObjectURL(prev.objectUrl);
    const objectUrl = URL.createObjectURL(file);

    // Sous-titres à côté de la vidéo : "Film.fr.srt", "Film.srt"…
    const dir = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/') + 1) : '';
    const baseName = file.name.replace(/\.[^.]+$/, '');
    const subtitles = [];
    for (const s of subs) {
      const sDir = s.relativePath.includes('/') ? s.relativePath.slice(0, s.relativePath.lastIndexOf('/') + 1) : '';
      if (sDir !== dir || !s.file.name.startsWith(baseName)) continue;
      const suffix = s.file.name.slice(baseName.length).replace(/\.(srt|vtt)$/i, '');
      if (suffix && !/^[._\-\s]/.test(suffix)) continue;
      try {
        const lang = detectLang(suffix);
        subtitles.push({ label: lang ? lang.toUpperCase() : 'Sous-titres', lang, url: await subtitleFileToVttUrl(s.file), local: true });
      } catch { /* sous-titre illisible ignoré */ }
    }
    store.localFileMap.set(id, { file, objectUrl, subtitles });

    let thumb = { poster: '', duration: 0 };
    const existing = store.items.find((i) => i.id === id);
    if (idx < 24 && !(existing && existing.poster && existing.poster.startsWith('data:image/jpeg'))) {
      thumb = await captureLocalVideoThumbnail(file);
    }
    const base = itemFromFilename(file.name, { relativePath, id, sourceId, sourceType: 'local-file', sourceName: folderName, tag: 'Local' });
    items.push({
      ...base,
      duration: thumb.duration || (existing && existing.duration) || 0,
      url: objectUrl,
      streamUrl: objectUrl,
      subtitles,
      fileSize: file.size,
      poster: thumb.poster || (existing && existing.poster) || generatePosterDataUri(base.series || base.title, folderName, idx),
      synopsis: ''
    });
  }

  await store.addSource({ id: sourceId, name: folderName, type: 'local-folder', config: { folderName }, itemCount: items.length });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/* ==========================================================================
   Fiches automatiques TMDB (en français)
   ========================================================================== */

export async function enrichItemWithTmdb(item) {
  const key = String(store.settings.tmdbApiKey || '').trim();
  if (!key) throw new Error('Ajoutez votre clé API TMDB gratuite dans Réglages pour compléter les fiches');

  const search = item.series || item.title.replace(/\s+—\s+S\d+E\d+.*$/, '');
  const type = item.series ? 'tv' : 'multi';
  const yearParam = item.year && !item.series ? `&year=${item.year}` : '';
  const auth = key.length > 60 ? { headers: { Authorization: `Bearer ${key}` } } : {};
  const keyParam = key.length > 60 ? '' : `api_key=${encodeURIComponent(key)}&`;
  const res = await fetch(`https://api.themoviedb.org/3/search/${type}?${keyParam}language=fr-FR&query=${encodeURIComponent(search)}${yearParam}`, auth);
  if (!res.ok) throw new Error(`TMDB HTTP ${res.status} : vérifiez votre clé API`);
  const data = await res.json();
  const match = (data.results || []).find((r) => type === 'tv' || r.media_type === 'movie' || r.media_type === 'tv');
  if (!match) throw new Error(`Aucun résultat TMDB pour « ${search} »`);

  const patch = {
    year: item.series ? item.year : (Number((match.release_date || match.first_air_date || '').slice(0, 4)) || item.year),
    synopsis: match.overview || item.synopsis,
    rating: match.vote_average ? Number(match.vote_average.toFixed(1)) : item.rating,
    poster: match.poster_path ? `https://image.tmdb.org/t/p/w500${match.poster_path}` : item.poster,
    backdrop: match.backdrop_path ? `https://image.tmdb.org/t/p/w1280${match.backdrop_path}` : item.backdrop
  };
  if (!item.series) patch.title = match.title || match.name || item.title;
  return store.updateItem(item.id, patch);
}

/* ==========================================================================
   Adresse de lecture et formats
   ========================================================================== */

export function resolveStreamUrl(item, { preferTranscode = false, quality = '720p', start = 0, audio = null } = {}) {
  if (!item) return '';

  if (item.sourceType === 'local-file') {
    const entry = store.localFileMap.get(item.id);
    return entry ? entry.objectUrl : '';
  }

  if (preferTranscode && item.transcodeUrl) {
    const params = new URLSearchParams();
    params.set('quality', quality || '720p');
    if (start > 0) params.set('start', String(Math.floor(start)));
    if (audio !== null && audio !== undefined) params.set('audio', String(audio));
    const sep = item.transcodeUrl.includes('?') ? '&' : '?';
    return `${item.transcodeUrl}${sep}${params}`;
  }

  if (item.sourceType === 'drive') {
    const id = String(item.url || '').replace(/^.*\/d\/([^/?#]+).*$/, '$1');
    return `https://drive.google.com/file/d/${encodeURIComponent(id)}/preview`;
  }

  return safeUrl(item.streamUrl || item.url || '');
}

/** La vidéo se lit dans la balise <video> (et non dans un lecteur intégré Drive / YouTube). */
export function isNativeVideoItem(item) {
  if (!item) return false;
  return !['drive', 'drive-folder', 'embed'].includes(item.sourceType);
}

/** Vidéo locale dont le fichier n'est plus accessible (application rechargée). */
export function isLocalFileMissing(item) {
  return Boolean(item && item.sourceType === 'local-file' && !store.localFileMap.has(item.id));
}

export function posterFor(item) {
  return safeImageUrl(item && item.poster) || generatePosterDataUri(item ? (item.series || item.title) : 'Keibstream', item ? (item.sourceName || item.category || '') : '');
}

export function formatBytes(bytes = 0) {
  if (!bytes) return '0 Ko';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i >= 2 ? 1 : 0).replace('.', ',')} ${units[i]}`;
}

export function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')}`;
  if (m > 0) return `${m} min`;
  return `${s % 60} s`;
}

export function formatTimecode(seconds = 0) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}
