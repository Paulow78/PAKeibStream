/* ==========================================================================
   Keibstream Cinema OS — Universal NAS, Cloud, IPTV & Media Server Engine
   Supports: Companion Server, Local/Mounted NAS, WebDAV, Jellyfin, Emby,
             Plex, IPTV/M3U8, Google Drive, Direct MP4/HLS/MKV, TMDB
   ========================================================================== */

import { store } from './storage.js';

export const VIDEO_EXTENSIONS = new Set([
  'mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'ts', 'm2ts',
  'ogv', 'ogg', 'wmv', 'flv', 'mpg', 'mpeg', '3gp', 'm3u8', 'mpd'
]);

export function isVideoFilename(name = '') {
  const ext = name.split('.').pop().toLowerCase();
  return VIDEO_EXTENSIONS.has(ext);
}

/**
 * Clean movie/episode filename parser:
 * e.g. "Dune.Part.Two.2024.2160p.UHD.HDR.x265.mkv" ->
 *   { title: "Dune Part Two", year: 2024, quality: "4K", tags: ["4K","HDR","HEVC"], season: null, episode: null }
 */
export function parseMediaFilename(filename) {
  const base = filename.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  const clean = base.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();

  let season = null;
  let episode = null;
  const epMatch = clean.match(/\bS(\d{1,2})\s*E(\d{1,3})\b/i) || clean.match(/\b(\d{1,2})x(\d{2})\b/i);
  if (epMatch) {
    season = parseInt(epMatch[1], 10);
    episode = parseInt(epMatch[2], 10);
  }

  let year = null;
  const yearMatch = clean.match(/\b(19\d{2}|20\d{2})\b/);
  if (yearMatch) year = parseInt(yearMatch[1], 10);

  let quality = 'HD';
  const tags = [];
  if (/\b(2160p|4k|uhd)\b/i.test(clean)) { quality = '4K'; tags.push('4K'); }
  else if (/\b1080p\b/i.test(clean)) { quality = '1080p'; tags.push('1080p'); }
  else if (/\b720p\b/i.test(clean)) { quality = '720p'; tags.push('720p'); }

  if (/\b(hdr|hdr10|dv|dolby\s*vision)\b/i.test(clean)) tags.push('HDR');
  if (/\b(x265|h265|hevc)\b/i.test(clean)) tags.push('HEVC');
  if (/\b(atmos|dts|truehd|ac3|eac3)\b/i.test(clean)) tags.push('Surround');
  if (/\b(multi|vff|vfq|truefrench|french)\b/i.test(clean)) tags.push('VF / Multi');

  // Strip technical tokens after year/episode to get clean display title
  let title = clean
    .replace(/\bS\d{1,2}\s*E\d{1,3}\b.*$/i, '')
    .replace(/\b(19\d{2}|20\d{2})\b.*$/, '')
    .replace(/\b(2160p|1080p|720p|480p|4k|uhd|bluray|bdrip|webrip|web-dl|webdl|hdr|hdr10|x264|x265|hevc|h264|h265|multi|french|vff|truefrench|ac3|dts|aac)\b.*$/i, '')
    .replace(/[\[\(].*?[\]\)]/g, '')
    .replace(/[-–]+$/, '')
    .trim();

  if (!title) title = clean;

  return { title, year, season, episode, quality, tags };
}

/**
 * Detect media source type and extract clean stream/embed metadata from any URL or Drive ID.
 */
export function analyzeMediaUrl(rawInput) {
  const raw = (rawInput || '').trim();
  if (!raw) return { sourceType: 'direct', url: '', playableUrl: '' };

  // Google Drive Folder
  if (/drive\.google\.com\/.*\/folders\/([a-zA-Z0-9_-]+)/.test(raw)) {
    return { sourceType: 'drive-folder', url: raw, playableUrl: raw };
  }

  // Google Drive File URL
  const driveFile = raw.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?id=)([a-zA-Z0-9_-]+)/);
  if (driveFile) {
    return {
      sourceType: 'drive',
      url: driveFile[1],
      playableUrl: `https://drive.google.com/file/d/${driveFile[1]}/preview`
    };
  }

  // Raw Google Drive ID (no protocol, >= 20 chars)
  if (!/^https?:\/\//i.test(raw) && !raw.startsWith('/') && /^[a-zA-Z0-9_-]{20,}$/.test(raw)) {
    return {
      sourceType: 'drive',
      url: raw,
      playableUrl: `https://drive.google.com/file/d/${raw}/preview`
    };
  }

  // YouTube
  const yt = raw.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/);
  if (yt) {
    return {
      sourceType: 'embed',
      url: raw,
      playableUrl: `https://www.youtube-nocookie.com/embed/${yt[1]}?autoplay=1&rel=0`
    };
  }

  // Vimeo
  const vimeo = raw.match(/vimeo\.com\/(\d+)/);
  if (vimeo) {
    return {
      sourceType: 'embed',
      url: raw,
      playableUrl: `https://player.vimeo.com/video/${vimeo[1]}?autoplay=1`
    };
  }

  // HLS Stream
  if (/\.m3u8(\?|$)/i.test(raw)) {
    return { sourceType: 'hls', url: raw, playableUrl: raw };
  }

  // MPEG-DASH
  if (/\.mpd(\?|$)/i.test(raw)) {
    return { sourceType: 'dash', url: raw, playableUrl: raw };
  }

  return { sourceType: 'direct', url: raw, playableUrl: raw };
}

/**
 * Generates a sleek minimalist SVG poster data URI for local/NAS items without cover art.
 */
export function generatePosterDataUri(title = 'Keibstream', subtitle = 'NAS / Vidéo', seed = 0) {
  const palettes = [
    ['#161b26', '#2a2015', '#e0a44b'],
    ['#141c24', '#162836', '#56a8e8'],
    ['#1c171b', '#2f1d1d', '#d97757'],
    ['#141e1b', '#1b2e28', '#52b788'],
    ['#1a1a22', '#262432', '#c8b273']
  ];
  let hash = seed;
  for (let i = 0; i < title.length; i++) hash = ((hash << 5) - hash) + title.charCodeAt(i);
  const [c1, c2, acc] = palettes[Math.abs(hash) % palettes.length];

  const cleanTitle = String(title).length > 24 ? String(title).slice(0, 23).trim() + '…' : String(title);
  const safeTitle = cleanTitle.replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));
  const safeSub = String(subtitle).slice(0, 24).replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${c1}"/>
        <stop offset="100%" stop-color="${c2}"/>
      </linearGradient>
    </defs>
    <rect width="400" height="600" fill="url(#bg)"/>
    <circle cx="310" cy="120" r="140" fill="${acc}" opacity="0.1"/>
    <rect x="28" y="28" width="344" height="544" rx="14" fill="none" stroke="${acc}" stroke-opacity="0.24" stroke-width="1.5"/>
    <polygon points="182,220 238,255 182,290" fill="${acc}" opacity="0.85"/>
    <text x="42" y="482" fill="#f5f3ee" font-family="system-ui,sans-serif" font-size="22" font-weight="700">${safeTitle}</text>
    <text x="42" y="516" fill="${acc}" font-family="system-ui,sans-serif" font-size="14" font-weight="600" letter-spacing="1.4">${safeSub.toUpperCase()}</text>
  </svg>`;

  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/**
 * Capture a crisp frame thumbnail from a local Video File object via offscreen canvas.
 */
export function captureLocalVideoThumbnail(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    const cleanup = () => {
      video.src = '';
      URL.revokeObjectURL(url);
    };

    const timer = setTimeout(() => { cleanup(); resolve({ poster: '', duration: 0 }); }, 4500);

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? Math.floor(video.duration) : 0;
      const seekTo = duration > 15 ? Math.min(duration * 0.18, 60) : 0.5;
      video.currentTime = seekTo;

      video.onseeked = () => {
        clearTimeout(timer);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 400;
          canvas.height = 600;
          const ctx = canvas.getContext('2d');
          const vw = video.videoWidth || 1280;
          const vh = video.videoHeight || 720;
          const scale = Math.max(400 / vw, 600 / vh);
          const sw = vw * scale;
          const sh = vh * scale;
          ctx.drawImage(video, (400 - sw) / 2, (600 - sh) / 2, sw, sh);
          const poster = canvas.toDataURL('image/jpeg', 0.72);
          cleanup();
          resolve({ poster, duration });
        } catch {
          cleanup();
          resolve({ poster: '', duration });
        }
      };
    };

    video.onerror = () => {
      clearTimeout(timer);
      cleanup();
      resolve({ poster: '', duration: 0 });
    };

    video.src = url;
  });
}

/* ==========================================================================
   Keibstream Companion Server Connector (NAS / Docker / LAN / Tailscale)
   ========================================================================== */

export class CompanionServerClient {
  constructor() {
    this.connected = false;
    this.baseUrl = '';
    this.info = null;
  }

  getCandidateUrl() {
    const configured = (store.settings.serverUrl || '').trim().replace(/\/+$/, '');
    if (configured) return configured;
    // If opened via http(s) on LAN / localhost / NAS (not GitHub Pages), probe same origin
    if (
      window.location.protocol.startsWith('http') &&
      !window.location.hostname.endsWith('github.io')
    ) {
      return window.location.origin;
    }
    return '';
  }

  async checkHealth(customUrl = '') {
    const base = (customUrl || this.getCandidateUrl()).replace(/\/+$/, '');
    if (!base) {
      this.connected = false;
      this.info = null;
      return null;
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3200);
      const res = await fetch(`${base}/api/health`, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data && data.app === 'keibstream-server') {
        this.connected = true;
        this.baseUrl = base;
        this.info = data;
        return data;
      }
    } catch {
      // Server unavailable — standalone PWA mode continues seamlessly
    }
    this.connected = false;
    this.info = null;
    return null;
  }

  apiUrl(path) {
    return `${this.baseUrl}${path}`;
  }

  async syncFromServer() {
    if (!this.connected) return 0;
    const res = await fetch(this.apiUrl('/api/library'));
    if (!res.ok) throw new Error('Impossible de lire la bibliothèque du serveur');
    const data = await res.json();
    const serverItems = (data.items || []).map((item) => ({
      ...item,
      sourceType: item.sourceType || 'nas',
      streamUrl: item.streamPath ? this.apiUrl(item.streamPath) : item.streamUrl,
      transcodeUrl: item.transcodePath ? this.apiUrl(item.transcodePath) : item.transcodeUrl,
      poster: item.posterPath ? this.apiUrl(item.posterPath) : (item.poster || generatePosterDataUri(item.title, item.sourceName || 'NAS')),
      subtitles: (item.subtitles || []).map((s) => ({
        ...s,
        url: s.path ? this.apiUrl(s.path) : s.url
      }))
    }));
    if (serverItems.length) {
      await store.upsertMany(serverItems);
    }
    return serverItems.length;
  }

  async addNasFolderSource(name, folderPath) {
    if (!this.connected) throw new Error('Connectez d’abord un serveur compagnon Keibstream (Docker / NAS)');
    const res = await fetch(this.apiUrl('/api/sources'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, type: 'nas-folder', path: folderPath })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Échec d’ajout du dossier NAS');
    await this.syncFromServer();
    return data;
  }

  async rescanServer() {
    if (!this.connected) throw new Error('Serveur compagnon non connecté');
    const res = await fetch(this.apiUrl('/api/sources/scan'), { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erreur de scan NAS');
    await this.syncFromServer();
    return data;
  }

  async getServerSources() {
    if (!this.connected) return [];
    const res = await fetch(this.apiUrl('/api/sources'));
    if (!res.ok) return [];
    const data = await res.json();
    return data.sources || [];
  }

  async deleteServerSource(sourceId) {
    if (!this.connected) return;
    await fetch(this.apiUrl(`/api/sources/${encodeURIComponent(sourceId)}`), { method: 'DELETE' });
    await store.removeSource(sourceId, true);
  }
}

export const companion = new CompanionServerClient();

/* ==========================================================================
   WebDAV Scanner (Synology, QNAP, Nextcloud, OwnCloud, Freebox, kDrive)
   ========================================================================== */

export async function scanWebDavSource({ name, url, username = '', password = '' }) {
  const cleanUrl = url.trim().replace(/\/+$/, '');
  if (!cleanUrl) throw new Error('URL WebDAV requise');

  const sourceId = 'webdav-' + Date.now().toString(36);
  let files = [];

  if (companion.connected) {
    // Use Companion Server WebDAV proxy (zero CORS issues, Range streaming supported!)
    const res = await fetch(companion.apiUrl('/api/webdav/browse'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: cleanUrl, username, password, depth: 2 })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erreur WebDAV serveur');
    files = (data.files || []).map((f) => ({
      name: f.name,
      streamUrl: companion.apiUrl(`/api/webdav/stream?url=${encodeURIComponent(f.url)}&u=${encodeURIComponent(username)}&p=${encodeURIComponent(password)}`)
    }));
  } else {
    // Direct browser PROPFIND (works when NAS/Nextcloud allows CORS)
    const headers = { Depth: '1', 'Content-Type': 'application/xml' };
    if (username) headers.Authorization = 'Basic ' + btoa(`${username}:${password}`);
    const res = await fetch(cleanUrl, { method: 'PROPFIND', headers });
    if (!res.ok && res.status !== 207) {
      throw new Error(`WebDAV HTTP ${res.status}. Astuce : activez CORS sur votre NAS ou passez par le serveur Docker Keibstream.`);
    }
    const xmlText = await res.text();
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const responses = Array.from(doc.getElementsByTagNameNS('*', 'response'));
    const origin = new URL(cleanUrl).origin;

    for (const r of responses) {
      const hrefEl = r.getElementsByTagNameNS('*', 'href')[0];
      if (!hrefEl) continue;
      const href = decodeURIComponent(hrefEl.textContent.trim());
      const fileName = href.split('/').filter(Boolean).pop() || '';
      if (!isVideoFilename(fileName)) continue;
      const absUrl = href.startsWith('http') ? href : origin + (href.startsWith('/') ? href : '/' + href);
      files.push({ name: fileName, streamUrl: absUrl });
    }
  }

  const items = files.map((f, idx) => {
    const meta = parseMediaFilename(f.name);
    return {
      id: `${sourceId}-${idx}`,
      title: meta.title,
      year: meta.year,
      season: meta.season,
      episode: meta.episode,
      quality: meta.quality,
      tags: ['WebDAV', ...meta.tags],
      category: meta.season ? 'Séries' : 'Autre',
      sourceType: 'webdav',
      sourceId,
      url: f.streamUrl,
      streamUrl: f.streamUrl,
      poster: generatePosterDataUri(meta.title, name || 'WebDAV', idx),
      synopsis: `Diffusé en direct depuis votre serveur WebDAV (${name || cleanUrl}).`
    };
  });

  await store.addSource({
    id: sourceId,
    name: name || 'NAS WebDAV',
    type: 'webdav',
    config: { url: cleanUrl, username },
    itemCount: items.length
  });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/* ==========================================================================
   Jellyfin / Emby Server Importer
   ========================================================================== */

export async function connectJellyfinSource({ name, serverUrl, apiKey, userId = '' }) {
  const base = serverUrl.trim().replace(/\/+$/, '');
  if (!base || !apiKey) throw new Error('URL serveur Jellyfin/Emby et clé API requis');

  const headers = {
    'X-Emby-Token': apiKey.trim(),
    'X-MediaBrowser-Token': apiKey.trim(),
    Accept: 'application/json'
  };

  let uid = userId.trim();
  if (!uid) {
    const usersRes = await fetch(`${base}/Users`, { headers });
    if (!usersRes.ok) throw new Error(`Impossible de joindre Jellyfin/Emby (HTTP ${usersRes.status})`);
    const users = await usersRes.json();
    if (!users.length) throw new Error('Aucun utilisateur trouvé sur le serveur');
    uid = users[0].Id;
  }

  const itemsRes = await fetch(
    `${base}/Users/${encodeURIComponent(uid)}/Items?IncludeItemTypes=Movie,Episode&Recursive=true&Fields=Overview,Genres,ProductionYear,RunTimeTicks,CommunityRating&Limit=250`,
    { headers }
  );
  if (!itemsRes.ok) throw new Error(`Échec lecture catalogue Jellyfin (HTTP ${itemsRes.status})`);
  const payload = await itemsRes.json();
  const sourceId = 'jf-' + Date.now().toString(36);

  const items = (payload.Items || []).map((entry) => {
    const streamUrl = `${base}/Videos/${entry.Id}/stream?static=true&api_key=${encodeURIComponent(apiKey.trim())}`;
    const posterUrl = entry.ImageTags && entry.ImageTags.Primary
      ? `${base}/Items/${entry.Id}/Images/Primary?fillWidth=480&quality=88&api_key=${encodeURIComponent(apiKey.trim())}`
      : generatePosterDataUri(entry.Name, 'Jellyfin');

    return {
      id: `${sourceId}-${entry.Id}`,
      title: entry.SeriesName ? `${entry.SeriesName} — ${entry.Name}` : entry.Name,
      year: entry.ProductionYear || null,
      duration: entry.RunTimeTicks ? Math.floor(entry.RunTimeTicks / 10000000) : 0,
      category: (entry.Genres && entry.Genres[0]) || 'Autre',
      tags: ['Jellyfin', entry.Type === 'Episode' ? 'Série' : 'Film'],
      saga: entry.SeriesName || '',
      season: entry.ParentIndexNumber || null,
      episode: entry.IndexNumber || null,
      quality: 'HD',
      rating: entry.CommunityRating ? Number(entry.CommunityRating.toFixed(1)) : null,
      sourceType: 'jellyfin',
      sourceId,
      url: streamUrl,
      streamUrl,
      poster: posterUrl,
      backdrop: posterUrl,
      synopsis: entry.Overview || `Diffusé depuis ${name || 'Jellyfin / Emby'}.`
    };
  });

  await store.addSource({
    id: sourceId,
    name: name || 'Jellyfin / Emby',
    type: 'jellyfin',
    config: { serverUrl: base, userId: uid },
    itemCount: items.length
  });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/* ==========================================================================
   Plex Media Server Importer
   ========================================================================== */

export async function connectPlexSource({ name, serverUrl, token }) {
  const base = serverUrl.trim().replace(/\/+$/, '');
  const tk = token.trim();
  if (!base || !tk) throw new Error('URL serveur Plex et X-Plex-Token requis');

  const secRes = await fetch(`${base}/library/sections?X-Plex-Token=${encodeURIComponent(tk)}`, {
    headers: { Accept: 'application/json' }
  });
  if (!secRes.ok) throw new Error(`Plex inaccessible (HTTP ${secRes.status})`);
  const secData = await secRes.json();
  const sections = (secData.MediaContainer && secData.MediaContainer.Directory) || [];
  const videoSections = sections.filter((s) => s.type === 'movie' || s.type === 'show');

  const sourceId = 'plex-' + Date.now().toString(36);
  const items = [];

  for (const sec of videoSections) {
    const r = await fetch(`${base}/library/sections/${sec.key}/all?X-Plex-Token=${encodeURIComponent(tk)}`, {
      headers: { Accept: 'application/json' }
    });
    if (!r.ok) continue;
    const data = await r.json();
    const list = (data.MediaContainer && data.MediaContainer.Metadata) || [];
    for (const m of list) {
      const part = m.Media && m.Media[0] && m.Media[0].Part && m.Media[0].Part[0];
      if (!part || !part.key) continue;
      const streamUrl = `${base}${part.key}?X-Plex-Token=${encodeURIComponent(tk)}`;
      const poster = m.thumb
        ? `${base}${m.thumb}?X-Plex-Token=${encodeURIComponent(tk)}`
        : generatePosterDataUri(m.title, 'Plex');
      items.push({
        id: `${sourceId}-${m.ratingKey}`,
        title: m.title,
        year: m.year || null,
        duration: m.duration ? Math.floor(m.duration / 1000) : 0,
        category: (m.Genre && m.Genre[0] && m.Genre[0].tag) || 'Autre',
        tags: ['Plex', m.Media[0].videoResolution ? `${m.Media[0].videoResolution}p` : 'HD'],
        quality: m.Media[0].videoResolution === '4k' ? '4K' : '1080p',
        rating: m.rating || null,
        sourceType: 'plex',
        sourceId,
        url: streamUrl,
        streamUrl,
        poster,
        backdrop: m.art ? `${base}${m.art}?X-Plex-Token=${encodeURIComponent(tk)}` : poster,
        synopsis: m.summary || `Diffusé depuis votre serveur Plex (${name || base}).`
      });
    }
  }

  await store.addSource({
    id: sourceId,
    name: name || 'Plex Media Server',
    type: 'plex',
    config: { serverUrl: base },
    itemCount: items.length
  });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/* ==========================================================================
   IPTV / M3U & M3U8 Playlist Parser & Importer
   ========================================================================== */

export function parseM3U(text, sourceId = 'iptv', sourceName = 'IPTV') {
  const lines = text.split(/\r?\n/);
  const items = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const titleMatch = line.match(/,(.*)$/);
      current = {
        title: (titleMatch ? titleMatch[1] : 'Flux IPTV').trim(),
        poster: logoMatch ? logoMatch[1] : '',
        group: groupMatch ? groupMatch[1].trim() : 'IPTV / Direct'
      };
    } else if (!line.startsWith('#') && /^https?:\/\//i.test(line)) {
      const title = (current && current.title) || line.split('/').pop() || 'Chaîne IPTV';
      const isHls = /\.m3u8(\?|$)/i.test(line);
      items.push({
        id: `${sourceId}-${items.length}`,
        title,
        year: null,
        duration: 0,
        category: 'IPTV / Direct',
        tags: ['IPTV', (current && current.group) || (isHls ? 'HLS' : 'Flux')],
        quality: 'LIVE',
        sourceType: isHls ? 'hls' : 'direct',
        sourceId,
        url: line,
        streamUrl: line,
        poster: (current && current.poster) || generatePosterDataUri(title, sourceName, items.length),
        synopsis: `Flux issu de la playlist ${sourceName}${current && current.group ? ` — ${current.group}` : ''}.`
      });
      current = null;
    }
  }
  return items;
}

export async function importM3UFromUrl({ name, url }) {
  const cleanUrl = url.trim();
  if (!cleanUrl) throw new Error('URL de playlist M3U / M3U8 requise');

  let text = '';
  if (companion.connected) {
    const res = await fetch(companion.apiUrl(`/api/proxy/m3u?url=${encodeURIComponent(cleanUrl)}`));
    if (!res.ok) throw new Error(`Impossible de charger la playlist (HTTP ${res.status})`);
    text = await res.text();
  } else {
    const res = await fetch(cleanUrl);
    if (!res.ok) throw new Error(`Playlist inaccessible (HTTP ${res.status})`);
    text = await res.text();
  }

  return importM3UText(name || 'Playlist IPTV', text, cleanUrl);
}

export async function importM3UText(name, text, url = '') {
  const sourceId = 'iptv-' + Date.now().toString(36);
  const items = parseM3U(text, sourceId, name);
  if (!items.length) throw new Error('Aucun flux vidéo valide trouvé dans ce fichier M3U');

  await store.addSource({
    id: sourceId,
    name: name || 'Playlist IPTV',
    type: 'iptv',
    config: { url },
    itemCount: items.length
  });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/**
 * Generate a universal #EXTM3U playlist of the user's playable library
 * (ready for VLC, Kodi, Infuse, Smart TVs, Freebox, Android TV).
 */
export function buildLibraryM3U(items) {
  const lines = ['#EXTM3U x-tvg-url=""'];
  for (const item of items) {
    const url = resolveStreamUrl(item);
    if (!url || url.startsWith('blob:') || item.sourceType === 'drive-folder') continue;
    const logo = item.poster && item.poster.startsWith('http') ? ` tvg-logo="${item.poster}"` : '';
    const group = ` group-title="${(item.category || 'Keibstream').replace(/"/g, '')}"`;
    lines.push(`#EXTINF:-1${logo}${group},${item.title}${item.year ? ` (${item.year})` : ''}`);
    lines.push(url);
  }
  return lines.join('\n') + '\n';
}

/* ==========================================================================
   Local Disk & Mounted NAS Drive Folder Scanner (File System Access API)
   ========================================================================== */

async function collectFilesFromDirectoryHandle(dirHandle, pathPrefix = '', out = [], maxFiles = 300) {
  for await (const entry of dirHandle.values()) {
    if (out.length >= maxFiles) break;
    if (entry.kind === 'file' && isVideoFilename(entry.name)) {
      const file = await entry.getFile();
      out.push({ file, relativePath: pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name });
    } else if (entry.kind === 'directory' && !entry.name.startsWith('.')) {
      await collectFilesFromDirectoryHandle(entry, pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name, out, maxFiles);
    }
  }
  return out;
}

export async function pickLocalNasFolder() {
  if (!('showDirectoryPicker' in window)) {
    throw new Error('UNSUPPORTED_DIR_PICKER');
  }
  const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
  const sourceId = 'localdir-' + Date.now().toString(36);
  await store.saveDirectoryHandle(sourceId, dirHandle);

  const collected = await collectFilesFromDirectoryHandle(dirHandle);
  if (!collected.length) throw new Error('Aucun fichier vidéo trouvé dans ce dossier');

  return registerLocalFiles(collected, sourceId, dirHandle.name);
}

export async function rescanSavedLocalFolder(source) {
  const handle = await store.getDirectoryHandle(source.id);
  if (!handle) throw new Error('Autorisation expirée — veuillez resélectionner ce dossier');
  const perm = await handle.requestPermission({ mode: 'read' });
  if (perm !== 'granted') throw new Error('Accès au dossier refusé');
  const collected = await collectFilesFromDirectoryHandle(handle);
  return registerLocalFiles(collected, source.id, source.name);
}

export async function importLocalFileList(fileList, sourceName = 'Fichiers locaux') {
  const collected = Array.from(fileList || [])
    .filter((f) => isVideoFilename(f.name))
    .map((file) => ({ file, relativePath: file.webkitRelativePath || file.name }));
  if (!collected.length) throw new Error('Aucun fichier vidéo pris en charge sélectionné');
  const sourceId = 'local-' + Date.now().toString(36);
  return registerLocalFiles(collected, sourceId, sourceName);
}

async function registerLocalFiles(collected, sourceId, folderName) {
  const items = [];
  for (let idx = 0; idx < collected.length; idx++) {
    const { file, relativePath } = collected[idx];
    const meta = parseMediaFilename(file.name);
    const id = `${sourceId}-${idx}`;
    const objectUrl = URL.createObjectURL(file);
    store.localFileMap.set(id, { file, objectUrl });

    // Capture quick frame thumbnail for first 24 items to stay snappy
    let thumb = { poster: '', duration: 0 };
    if (idx < 24) {
      thumb = await captureLocalVideoThumbnail(file);
    }

    items.push({
      id,
      title: meta.title,
      year: meta.year,
      duration: thumb.duration,
      season: meta.season,
      episode: meta.episode,
      quality: meta.quality,
      tags: ['Local / NAS', ...meta.tags],
      category: meta.season ? 'Séries' : 'Autre',
      sourceType: 'local-file',
      sourceId,
      url: objectUrl,
      streamUrl: objectUrl,
      poster: thumb.poster || generatePosterDataUri(meta.title, folderName, idx),
      synopsis: `Fichier local / disque monté : ${relativePath} (${formatBytes(file.size)}).`
    });
  }

  await store.addSource({
    id: sourceId,
    name: folderName,
    type: 'local-folder',
    config: { folderName },
    itemCount: items.length
  });
  await store.upsertMany(items, sourceId);
  return items.length;
}

/* ==========================================================================
   Optional TMDB Metadata Auto-Enrichment (French locale)
   ========================================================================== */

export async function enrichItemWithTmdb(item) {
  const key = (store.settings.tmdbApiKey || '').trim();
  if (!key) throw new Error('Ajoutez votre clé API TMDB gratuite dans Réglages pour enrichir les fiches');

  const query = encodeURIComponent(item.title);
  const yearParam = item.year ? `&year=${item.year}` : '';
  const url = `https://api.themoviedb.org/3/search/multi?api_key=${encodeURIComponent(key)}&language=fr-FR&query=${query}${yearParam}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`TMDB HTTP ${res.status} — vérifiez votre clé API`);
  const data = await res.json();
  const match = (data.results || []).find((r) => r.media_type === 'movie' || r.media_type === 'tv');
  if (!match) throw new Error(`Aucun résultat TMDB pour "${item.title}"`);

  const patch = {
    title: match.title || match.name || item.title,
    year: Number(((match.release_date || match.first_air_date || '').slice(0, 4))) || item.year,
    synopsis: match.overview || item.synopsis,
    rating: match.vote_average ? Number(match.vote_average.toFixed(1)) : item.rating,
    poster: match.poster_path ? `https://image.tmdb.org/t/p/w500${match.poster_path}` : item.poster,
    backdrop: match.backdrop_path ? `https://image.tmdb.org/t/p/w1280${match.backdrop_path}` : item.backdrop
  };
  return store.updateItem(item.id, patch);
}

/* ==========================================================================
   Playback URL Resolver & Helpers
   ========================================================================== */

export function resolveStreamUrl(item, { preferTranscode = false, quality = 'auto' } = {}) {
  if (!item) return '';

  // Session local file map
  if (item.sourceType === 'local-file') {
    const entry = store.localFileMap.get(item.id);
    if (entry) return entry.objectUrl;
    return item.streamUrl || item.url || '';
  }

  // NAS server transcoding when requested or needed
  if (preferTranscode && item.transcodeUrl) {
    const sep = item.transcodeUrl.includes('?') ? '&' : '?';
    return `${item.transcodeUrl}${sep}quality=${encodeURIComponent(quality)}`;
  }

  if (item.streamUrl) return item.streamUrl;

  if (item.sourceType === 'drive') {
    const id = item.url.replace(/^.*\/d\/([^/]+).*$/, '$1');
    return `https://drive.google.com/file/d/${id}/preview`;
  }

  return item.url || '';
}

export function isNativeVideoItem(item) {
  if (!item) return false;
  return !['drive', 'drive-folder', 'embed'].includes(item.sourceType);
}

export function formatBytes(bytes = 0) {
  if (!bytes) return '0 Ko';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

export function formatDuration(seconds = 0) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m} min`;
  return `${sec}s`;
}

export function formatTimecode(seconds = 0) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}
