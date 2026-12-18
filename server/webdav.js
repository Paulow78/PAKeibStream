/* ==========================================================================
   Keibstream Server — Client WebDAV (PROPFIND) & proxy de lecture
   Synology, QNAP, Nextcloud, OwnCloud, Freebox, kDrive…
   Les identifiants restent sur le serveur : ils ne transitent jamais dans les URL.
   ========================================================================== */

const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');
const path = require('node:path');
const { VIDEO_EXTS, stableId, parseFilename } = require('./scanner');

const SUB_EXTS = new Set(['.srt', '.vtt']);

function authHeader(username, password) {
  if (!username) return {};
  return { Authorization: 'Basic ' + Buffer.from(`${username}:${password || ''}`).toString('base64') };
}

function requestRaw(targetUrl, { method = 'GET', headers = {}, body = null, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        headers,
        rejectUnauthorized: false // certificats auto-signés des NAS locaux
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > 20 * 1024 * 1024) { req.destroy(new Error('Réponse WebDAV trop volumineuse')); return; }
          chunks.push(c);
        });
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, raw, body: raw.toString('utf8') });
        });
      }
    );
    req.setTimeout(timeout, () => req.destroy(new Error('Délai WebDAV dépassé')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function decodeXmlEntities(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

/** Découpe une réponse multistatus en entrées { href, isDir, size }. */
function parseMultistatus(xml) {
  const out = [];
  const respRe = /<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;
  let m;
  while ((m = respRe.exec(xml)) !== null) {
    const block = m[1];
    const hrefMatch = block.match(/<(?:[\w-]+:)?href[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?href>/i);
    if (!hrefMatch) continue;
    const isDir = /<(?:[\w-]+:)?collection\s*\/?>/i.test(block);
    const sizeMatch = block.match(/<(?:[\w-]+:)?getcontentlength[^>]*>(\d+)</i);
    out.push({ href: decodeXmlEntities(hrefMatch[1].trim()), isDir, size: sizeMatch ? Number(sizeMatch[1]) : 0 });
  }
  return out;
}

const PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:displayname/><D:getcontentlength/><D:resourcetype/></D:prop></D:propfind>';

async function propfind(url, creds) {
  const res = await requestRaw(url, {
    method: 'PROPFIND',
    headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8', ...authHeader(creds.username, creds.password) },
    body: PROPFIND_BODY
  });
  if (res.status === 401) throw new Error('WebDAV : identifiant ou mot de passe refusé (HTTP 401)');
  if (res.status !== 207 && res.status !== 200) throw new Error(`WebDAV a répondu HTTP ${res.status}`);
  return parseMultistatus(res.body);
}

/**
 * Parcourt récursivement un partage WebDAV (Depth: 1 à chaque niveau, plus
 * compatible que Depth: infinity souvent désactivé sur les NAS).
 */
async function browseWebDav({ url, username = '', password = '', maxDepth = 4, maxFiles = 3000 }) {
  const root = new URL(String(url || '').trim());
  if (!/^https?:$/.test(root.protocol)) throw new Error('URL WebDAV invalide (http:// ou https:// attendu)');
  if (!root.pathname.endsWith('/')) root.pathname += '/';
  const creds = { username, password };
  const files = [];
  const subtitles = [];
  const visited = new Set();
  const queue = [{ url: root.toString(), depth: 0 }];

  while (queue.length && files.length < maxFiles) {
    const { url: dirUrl, depth } = queue.shift();
    if (visited.has(dirUrl)) continue;
    visited.add(dirUrl);
    let entries;
    try {
      entries = await propfind(dirUrl, creds);
    } catch (err) {
      if (depth === 0) throw err;
      continue;
    }
    for (const entry of entries) {
      let abs;
      try { abs = new URL(entry.href, dirUrl); } catch { continue; }
      if (abs.origin !== root.origin || !abs.pathname.startsWith(root.pathname)) continue; // reste dans le partage
      const absStr = abs.toString();
      if (entry.isDir) {
        const norm = absStr.endsWith('/') ? absStr : absStr + '/';
        if (norm !== dirUrl && depth < maxDepth && !visited.has(norm)) queue.push({ url: norm, depth: depth + 1 });
        continue;
      }
      let name;
      try { name = decodeURIComponent(abs.pathname.split('/').filter(Boolean).pop() || ''); } catch { continue; }
      if (name.startsWith('.')) continue;
      const ext = path.extname(name).toLowerCase();
      let rel;
      try { rel = decodeURIComponent(abs.pathname.slice(root.pathname.length)); } catch { rel = name; }
      if (VIDEO_EXTS.has(ext)) files.push({ name, rel, url: absStr, size: entry.size });
      else if (SUB_EXTS.has(ext)) subtitles.push({ name, url: absStr });
    }
  }
  return { files, subtitles };
}

/** Transforme le résultat d'un parcours WebDAV en éléments de bibliothèque. */
function buildWebDavItems(source, browse) {
  return browse.files.map((f) => {
    const id = stableId('webdav:' + f.url);
    const meta = parseFilename(f.name);
    const base = f.name.replace(/\.[^.]+$/, '').toLowerCase();
    const isEpisode = meta.season !== null && meta.episode !== null;
    const subs = browse.subtitles
      .filter((s) => s.name.toLowerCase().startsWith(base))
      .map((s, idx) => ({ label: s.name.slice(base.length).replace(/^[._-]+/, '').replace(/\.[^.]+$/, '').toUpperCase() || 'Sous-titres', lang: 'fr', remoteUrl: s.url, path: `/api/subtitles/${id}/${idx}.vtt` }));
    return {
      id,
      title: isEpisode ? `${meta.title} — S${String(meta.season).padStart(2, '0')}E${String(meta.episode).padStart(2, '0')}` : meta.title,
      year: meta.year,
      season: meta.season,
      episode: meta.episode,
      series: isEpisode ? meta.title : '',
      quality: meta.quality,
      tags: ['WebDAV', ...meta.tags],
      category: isEpisode ? 'Séries' : 'Films',
      sourceType: 'webdav',
      sourceId: source.id,
      sourceName: source.name,
      remoteUrl: f.url,
      fileSize: f.size || 0,
      ext: path.extname(f.name).toLowerCase(),
      streamPath: `/api/stream/${id}`,
      transcodePath: '',
      posterPath: '',
      subtitles: subs,
      synopsis: '',
      fileName: f.rel,
      addedAt: Date.now()
    };
  });
}

/** Proxy de lecture avec Range, vers une URL connue d'une source enregistrée. */
function proxyWebDavStream({ url, username = '', password = '' }, clientReq, clientRes, extraHeaders = {}, redirects = 0) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    clientRes.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
    clientRes.end(JSON.stringify({ error: 'URL WebDAV invalide' }));
    return;
  }

  const lib = parsed.protocol === 'https:' ? https : http;
  const headers = { ...authHeader(username, password) };
  if (clientReq.headers.range) headers.Range = clientReq.headers.range;

  const upstream = lib.request(
    {
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: clientReq.method === 'HEAD' ? 'HEAD' : 'GET',
      headers,
      rejectUnauthorized: false
    },
    (upRes) => {
      // Redirection interne au même serveur (Nextcloud, Synology)
      if ([301, 302, 307, 308].includes(upRes.statusCode) && upRes.headers.location && redirects < 3) {
        upRes.resume();
        const next = new URL(upRes.headers.location, url);
        if (next.origin === parsed.origin) {
          proxyWebDavStream({ url: next.toString(), username, password }, clientReq, clientRes, extraHeaders, redirects + 1);
          return;
        }
      }
      const outHeaders = {
        'Content-Type': upRes.headers['content-type'] || 'video/mp4',
        'Accept-Ranges': upRes.headers['accept-ranges'] || 'bytes',
        'Cache-Control': 'private, max-age=3600',
        ...extraHeaders
      };
      if (upRes.headers['content-length']) outHeaders['Content-Length'] = upRes.headers['content-length'];
      if (upRes.headers['content-range']) outHeaders['Content-Range'] = upRes.headers['content-range'];
      clientRes.writeHead(upRes.statusCode || 200, outHeaders);
      upRes.pipe(clientRes);
    }
  );

  upstream.setTimeout(30000, () => upstream.destroy(new Error('délai dépassé')));
  upstream.on('error', (err) => {
    if (!clientRes.headersSent) {
      clientRes.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
      clientRes.end(JSON.stringify({ error: 'Erreur proxy WebDAV : ' + err.message }));
    } else {
      clientRes.destroy();
    }
  });

  clientRes.on('close', () => upstream.destroy());
  upstream.end();
}

async function fetchWebDavBuffer(url, creds) {
  const res = await requestRaw(url, { headers: authHeader(creds.username, creds.password) });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return res.raw;
}

module.exports = {
  parseMultistatus,
  browseWebDav,
  buildWebDavItems,
  proxyWebDavStream,
  fetchWebDavBuffer
};
