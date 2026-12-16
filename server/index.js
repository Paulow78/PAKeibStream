#!/usr/bin/env node
/* ==========================================================================
   Keibstream Companion Media Server (Zero-Dependency Pure Node.js)
   - Serves the Universal PWA Frontend on LAN / NAS / Tailscale
   - Scans local & NAS folders (Synology, QNAP, TrueNAS, Unraid, SMB/NFS)
   - HTTP 206 Partial Content Range Video Streaming + Poster & Subtitles
   - FFmpeg On-the-Fly Transcoding (MKV/AVI/HEVC -> MP4)
   - WebDAV PROPFIND & Range Streaming Proxy (zero CORS errors)
   - Real DLNA/UPnP Smart TV Discovery + SOAP Casting + UPnP MediaServer
   - Real-Time TV Receiver & Smartphone Remote Control (SSE)
   ========================================================================== */

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const { scanNasSource } = require('./scanner');
const { CAPABILITIES, readSubtitleAsVtt, streamTranscodedMp4 } = require('./transcoder');
const { browseWebDav, proxyWebDavStream } = require('./webdav');
const {
  discoverDlnaDevices,
  getCachedDevices,
  castUrlToDlna,
  controlDlnaDevice,
  buildMediaServerDeviceXml,
  buildContentDirectoryBrowseResponse
} = require('./dlna');
const remoteHub = require('./remote-hub');

const PORT = Number(process.env.PORT || 8096);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'server-state.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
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
  '.ogv': 'video/ogg',
  '.vtt': 'text/vtt; charset=utf-8',
  '.m3u': 'audio/x-mpegurl; charset=utf-8',
  '.m3u8': 'application/vnd.apple.mpegurl'
};

/* --- Persistent Server State --- */
const serverState = {
  uuid: crypto.randomUUID(),
  sources: [], // [{ id, name, type: 'nas-folder', path, itemCount, lastScan }]
  items: []    // scanned items with filePath
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadServerState() {
  ensureDataDir();
  if (fs.existsSync(STATE_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      if (parsed.uuid) serverState.uuid = parsed.uuid;
      if (Array.isArray(parsed.sources)) serverState.sources = parsed.sources;
    } catch { /* ignore corrupted state */ }
  }

  // Auto-register MEDIA_DIRS from Docker / NAS env (colon or comma separated)
  const envDirs = (process.env.MEDIA_DIRS || '')
    .split(/[:,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const dirPath of envDirs) {
    const abs = path.resolve(dirPath);
    if (!fs.existsSync(abs)) continue;
    const exists = serverState.sources.some((s) => path.resolve(s.path) === abs);
    if (!exists) {
      serverState.sources.push({
        id: 'env-' + crypto.createHash('sha1').update(abs).digest('hex').slice(0, 8),
        name: path.basename(abs) || 'NAS Media',
        type: 'nas-folder',
        path: abs,
        itemCount: 0,
        lastScan: 0
      });
    }
  }
}

function saveServerState() {
  ensureDataDir();
  fs.writeFileSync(
    STATE_FILE,
    JSON.stringify({ uuid: serverState.uuid, sources: serverState.sources }, null, 2)
  );
}

function scanAllSources() {
  const all = [];
  for (const src of serverState.sources) {
    try {
      const scanned = scanNasSource(src);
      src.itemCount = scanned.length;
      src.lastScan = Date.now();
      all.push(...scanned);
    } catch (err) {
      src.error = err.message;
    }
  }
  serverState.items = all;
  saveServerState();
  return all;
}

function getLanUrls(port = PORT) {
  const ifaces = os.networkInterfaces();
  const urls = [];
  for (const list of Object.values(ifaces)) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(`http://${addr.address}:${port}`);
      }
    }
  }
  if (!urls.length) urls.push(`http://127.0.0.1:${port}`);
  return urls;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Range, Authorization'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload trop volumineux'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const txt = Buffer.concat(chunks).toString('utf8');
        resolve(txt ? JSON.parse(txt) : {});
      } catch {
        reject(new Error('JSON invalide'));
      }
    });
    req.on('error', reject);
  });
}

function streamFileWithRange(filePath, req, res) {
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { error: 'Fichier introuvable' });
    return;
  }
  const stat = fs.statSync(filePath);
  const size = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const range = req.headers.range;

  const baseHeaders = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=3600'
  };

  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (!match) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    const start = match[1] ? parseInt(match[1], 10) : 0;
    const end = match[2] ? Math.min(parseInt(match[2], 10), size - 1) : Math.min(start + 4 * 1024 * 1024 - 1, size - 1);
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }

    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...baseHeaders, 'Content-Length': size });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  }
}

function sanitizeClientItem(item) {
  return {
    id: item.id,
    title: item.title,
    year: item.year,
    season: item.season,
    episode: item.episode,
    quality: item.quality,
    tags: item.tags,
    category: item.category,
    sourceType: item.sourceType,
    sourceId: item.sourceId,
    sourceName: item.sourceName,
    fileSize: item.fileSize,
    streamPath: item.streamPath,
    transcodePath: item.transcodePath,
    posterPath: item.posterPath,
    subtitles: (item.subtitles || []).map(({ label, lang, path: p }) => ({ label, lang, path: p })),
    synopsis: item.synopsis,
    addedAt: item.addedAt
  };
}

function serveStaticFrontend(pathname, req, res) {
  const rel = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  const full = path.resolve(PUBLIC_ROOT, '.' + rel);

  // Strict traversal guard + block exposing /server internals as static files
  if (!full.startsWith(PUBLIC_ROOT) || full.startsWith(path.join(PUBLIC_ROOT, 'server'))) {
    sendJson(res, 403, { error: 'Accès interdit' });
    return;
  }

  let target = full;
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }
  if (!fs.existsSync(target)) {
    sendJson(res, 404, { error: 'Ressource introuvable' });
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(target);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Cache-Control': (ext === '.html' || ext === '.js' || ext === '.css') ? 'no-cache' : 'public, max-age=86400'
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(target).pipe(res);
}

function fetchRemoteText(targetUrl) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(targetUrl, { timeout: 10000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchRemoteText(new URL(res.headers.location, targetUrl).toString()).then(resolve, reject);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });
}

/* --- Main HTTP Request Router --- */
async function handleRequest(req, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Range, Authorization'
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  try {
    // 1. Health & Server Metadata
    if (pathname === '/api/health' && req.method === 'GET') {
      const actualPort = server.address()?.port || PORT;
      return sendJson(res, 200, {
        app: 'keibstream-server',
        version: '3.0.0',
        hostname: os.hostname(),
        platform: `${os.platform()} ${os.arch()}`,
        uptimeSec: Math.floor(process.uptime()),
        ffmpeg: CAPABILITIES.ffmpeg,
        ffprobe: CAPABILITIES.ffprobe,
        sourcesCount: serverState.sources.length,
        itemsCount: serverState.items.length,
        lanUrls: getLanUrls(actualPort)
      });
    }

    // 2. Scanned Library
    if (pathname === '/api/library' && req.method === 'GET') {
      return sendJson(res, 200, {
        items: serverState.items.map(sanitizeClientItem),
        sources: serverState.sources
      });
    }

    // 3. NAS Folder Sources Management
    if (pathname === '/api/sources' && req.method === 'GET') {
      return sendJson(res, 200, { sources: serverState.sources });
    }

    if (pathname === '/api/sources' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!body.path) return sendJson(res, 400, { error: 'Chemin de dossier requis' });
      const resolved = path.resolve(body.path);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        return sendJson(res, 400, { error: `Dossier introuvable : ${resolved}` });
      }
      const source = {
        id: 'nas-' + Date.now().toString(36),
        name: (body.name || path.basename(resolved) || 'NAS').trim(),
        type: 'nas-folder',
        path: resolved,
        itemCount: 0,
        lastScan: Date.now()
      };
      serverState.sources.push(source);
      const scanned = scanNasSource(source);
      source.itemCount = scanned.length;
      scanAllSources();
      return sendJson(res, 201, { source, scanned: scanned.length });
    }

    if (pathname === '/api/sources/scan' && req.method === 'POST') {
      const items = scanAllSources();
      return sendJson(res, 200, { ok: true, totalItems: items.length, sources: serverState.sources });
    }

    const delSrcMatch = pathname.match(/^\/api\/sources\/([^/]+)$/);
    if (delSrcMatch && req.method === 'DELETE') {
      const id = decodeURIComponent(delSrcMatch[1]);
      serverState.sources = serverState.sources.filter((s) => s.id !== id);
      scanAllSources();
      return sendJson(res, 200, { ok: true });
    }

    // 4. Direct HTTP 206 Range Media Streaming
    const streamMatch = pathname.match(/^\/api\/stream\/([^/]+)$/);
    if (streamMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const item = serverState.items.find((i) => i.id === decodeURIComponent(streamMatch[1]));
      if (!item) return sendJson(res, 404, { error: 'Média introuvable' });
      return streamFileWithRange(item.filePath, req, res);
    }

    // 5. Adjacent Poster Image
    const posterMatch = pathname.match(/^\/api\/poster\/([^/]+)$/);
    if (posterMatch && req.method === 'GET') {
      const item = serverState.items.find((i) => i.id === decodeURIComponent(posterMatch[1]));
      if (!item || !item.posterFile) return sendJson(res, 404, { error: 'Affiche introuvable' });
      return streamFileWithRange(item.posterFile, req, res);
    }

    // 6. Subtitles (.srt -> .vtt on-the-fly)
    const subMatch = pathname.match(/^\/api\/subtitles\/([^/]+)\/(\d+)\.vtt$/);
    if (subMatch && req.method === 'GET') {
      const item = serverState.items.find((i) => i.id === decodeURIComponent(subMatch[1]));
      const sub = item && item.subtitles && item.subtitles[Number(subMatch[2])];
      if (!sub || !fs.existsSync(sub.filePath)) return sendJson(res, 404, { error: 'Sous-titres introuvables' });
      const vtt = readSubtitleAsVtt(sub.filePath);
      res.writeHead(200, {
        'Content-Type': 'text/vtt; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(vtt);
      return;
    }

    // 7. FFmpeg On-the-Fly Transcoding
    const transMatch = pathname.match(/^\/api\/transcode\/([^/]+)\/stream\.mp4$/);
    if (transMatch && req.method === 'GET') {
      const item = serverState.items.find((i) => i.id === decodeURIComponent(transMatch[1]));
      if (!item) return sendJson(res, 404, { error: 'Média introuvable' });
      const quality = parsedUrl.searchParams.get('quality') || '1080p';
      const startSeconds = Number(parsedUrl.searchParams.get('start') || 0);
      return streamTranscodedMp4(item.filePath, { quality, startSeconds }, req, res);
    }

    // 8. WebDAV Browser & Range Streaming Proxy
    if (pathname === '/api/webdav/browse' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const files = await browseWebDav(body);
      return sendJson(res, 200, { files });
    }

    if (pathname === '/api/webdav/stream' && (req.method === 'GET' || req.method === 'HEAD')) {
      return proxyWebDavStream(
        {
          url: parsedUrl.searchParams.get('url') || '',
          username: parsedUrl.searchParams.get('u') || '',
          password: parsedUrl.searchParams.get('p') || ''
        },
        req,
        res
      );
    }

    // 9. IPTV / M3U Proxy & Full NAS M3U Playlist Export
    if (pathname === '/api/proxy/m3u' && req.method === 'GET') {
      const target = parsedUrl.searchParams.get('url');
      if (!target || !/^https?:\/\//i.test(target)) return sendJson(res, 400, { error: 'URL M3U invalide' });
      const fetched = await fetchRemoteText(target);
      res.writeHead(fetched.status || 200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(fetched.text);
      return;
    }

    if (pathname === '/api/playlist.m3u' && req.method === 'GET') {
      const actualPort = server.address()?.port || PORT;
      const base = getLanUrls(actualPort)[0];
      const lines = ['#EXTM3U'];
      for (const item of serverState.items) {
        lines.push(`#EXTINF:-1 group-title="${item.category || 'NAS'}",${item.title}${item.year ? ` (${item.year})` : ''}`);
        lines.push(`${base}${item.streamPath}`);
      }
      res.writeHead(200, {
        'Content-Type': 'audio/x-mpegurl; charset=utf-8',
        'Content-Disposition': 'attachment; filename="keibstream-nas.m3u"',
        'Access-Control-Allow-Origin': '*'
      });
      res.end(lines.join('\n') + '\n');
      return;
    }

    // 10. DLNA / UPnP Smart TV Discovery & SOAP Casting
    if (pathname === '/api/dlna/devices' && req.method === 'GET') {
      return sendJson(res, 200, { devices: getCachedDevices() });
    }

    if (pathname === '/api/dlna/discover' && req.method === 'POST') {
      const devices = await discoverDlnaDevices(2500);
      return sendJson(res, 200, { devices });
    }

    if (pathname === '/api/dlna/cast' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await castUrlToDlna(body.deviceId, { url: body.url, title: body.title });
      return sendJson(res, 200, result);
    }

    if (pathname === '/api/dlna/control' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const result = await controlDlnaDevice(body.deviceId, body.action, body.value);
      return sendJson(res, 200, { ok: true, result });
    }

    // Built-in UPnP MediaServer XML endpoints (Smart TV native DLNA browsing)
    if (pathname === '/dlna/device.xml') {
      const actualPort = server.address()?.port || PORT;
      const xml = buildMediaServerDeviceXml(serverState.uuid, getLanUrls(actualPort)[0]);
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    if (pathname === '/dlna/cds/control' && req.method === 'POST') {
      const actualPort = server.address()?.port || PORT;
      const xml = buildContentDirectoryBrowseResponse(serverState.items, getLanUrls(actualPort)[0]);
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    // 11. Real-Time TV Receiver & Smartphone Remote Control Hub (SSE)
    if (pathname === '/api/remote/session' && req.method === 'POST') {
      return sendJson(res, 201, remoteHub.createSession());
    }

    const sseMatch = pathname.match(/^\/api\/remote\/events\/([^/]+)$/);
    if (sseMatch && req.method === 'GET') {
      const role = parsedUrl.searchParams.get('role') || 'receiver';
      return remoteHub.attachSseClient(decodeURIComponent(sseMatch[1]), role, req, res);
    }

    const cmdMatch = pathname.match(/^\/api\/remote\/command\/([^/]+)$/);
    if (cmdMatch && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, remoteHub.pushCommand(decodeURIComponent(cmdMatch[1]), body));
    }

    const stMatch = pathname.match(/^\/api\/remote\/state\/([^/]+)$/);
    if (stMatch && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, remoteHub.pushState(decodeURIComponent(stMatch[1]), body));
    }

    // 12. Static Universal PWA Frontend
    return serveStaticFrontend(pathname, req, res);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 500, { error: err.message || 'Erreur interne serveur' });
    }
  }
}

const server = http.createServer(handleRequest);

function startServer(port = PORT, host = HOST) {
  loadServerState();
  scanAllSources();
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      const urls = getLanUrls(actualPort);
      console.log('');
      console.log('╔══════════════════════════════════════════════════════════════╗');
      console.log('║          KEIBSTREAM CINEMA OS — SERVEUR COMPAGNON NAS       ║');
      console.log('╚══════════════════════════════════════════════════════════════╝');
      console.log(`  • Local       : http://localhost:${actualPort}`);
      console.log(`  • Réseau LAN  : ${urls[0]}`);
      console.log(`  • Mode TV     : ${urls[0]}/?mode=tv`);
      console.log(`  • Playlist TV : ${urls[0]}/api/playlist.m3u`);
      console.log(`  • DLNA XML    : ${urls[0]}/dlna/device.xml`);
      console.log(`  • FFmpeg      : ${CAPABILITIES.ffmpeg ? 'Actif (Transcodage prêt)' : 'Absent (Direct Play)'}`);
      console.log(`  • Médias NAS  : ${serverState.items.length} fichier(s) indexé(s)`);
      console.log('');
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer();
}

module.exports = { server, startServer, scanAllSources, serverState };
