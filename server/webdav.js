/* ==========================================================================
   Keibstream Server — Pure Node.js WebDAV PROPFIND Browser & Range Proxy
   Enables CORS-free Synology, QNAP, Nextcloud, OwnCloud & Freebox streaming
   ========================================================================== */

const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');
const path = require('node:path');
const { VIDEO_EXTS } = require('./scanner');

function requestRaw(targetUrl, { method = 'GET', headers = {}, body = null } = {}) {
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
        rejectUnauthorized: false // Allow self-signed local NAS certificates
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.setTimeout(12000, () => req.destroy(new Error('WebDAV timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function extractHrefsFromPropfind(xml) {
  const out = [];
  const regex = /<(?:[a-zA-Z0-9_-]+:)?href[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/gi;
  let m;
  while ((m = regex.exec(xml)) !== null) {
    out.push(m[1].trim());
  }
  return out;
}

async function browseWebDav({ url, username = '', password = '', depth = 1 }) {
  const cleanUrl = String(url || '').trim();
  const parsed = new URL(cleanUrl);
  const headers = {
    Depth: String(Math.min(2, Math.max(1, Number(depth) || 1))),
    'Content-Type': 'application/xml; charset=utf-8'
  };
  if (username) {
    headers.Authorization = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
  }

  const propBody = '<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:displayname/><D:getcontentlength/><D:resourcetype/></D:prop></D:propfind>';
  const res = await requestRaw(cleanUrl, { method: 'PROPFIND', headers, body: propBody });
  if (res.status !== 207 && res.status !== 200) {
    throw new Error(`WebDAV a répondu HTTP ${res.status}`);
  }

  const hrefs = extractHrefsFromPropfind(res.body);
  const files = [];
  const seen = new Set();

  for (const rawHref of hrefs) {
    let absUrl;
    try {
      absUrl = new URL(rawHref, parsed.origin).toString();
    } catch {
      continue;
    }
    if (seen.has(absUrl)) continue;
    seen.add(absUrl);

    const decodedName = decodeURIComponent(new URL(absUrl).pathname.split('/').filter(Boolean).pop() || '');
    const ext = path.extname(decodedName).toLowerCase();
    if (VIDEO_EXTS.has(ext)) {
      files.push({ name: decodedName, url: absUrl });
    }
  }

  return files;
}

function proxyWebDavStream({ url, username = '', password = '' }, clientReq, clientRes) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    clientRes.writeHead(400, { 'Content-Type': 'application/json' });
    clientRes.end(JSON.stringify({ error: 'URL WebDAV invalide' }));
    return;
  }

  const lib = parsed.protocol === 'https:' ? https : http;
  const headers = {};
  if (clientReq.headers.range) headers.Range = clientReq.headers.range;
  if (username) {
    headers.Authorization = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
  }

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
      const outHeaders = {
        'Content-Type': upRes.headers['content-type'] || 'video/mp4',
        'Accept-Ranges': upRes.headers['accept-ranges'] || 'bytes',
        'Access-Control-Allow-Origin': '*'
      };
      if (upRes.headers['content-length']) outHeaders['Content-Length'] = upRes.headers['content-length'];
      if (upRes.headers['content-range']) outHeaders['Content-Range'] = upRes.headers['content-range'];

      clientRes.writeHead(upRes.statusCode || 200, outHeaders);
      upRes.pipe(clientRes);
    }
  );

  upstream.on('error', (err) => {
    if (!clientRes.headersSent) {
      clientRes.writeHead(502, { 'Content-Type': 'application/json' });
      clientRes.end(JSON.stringify({ error: 'Erreur proxy WebDAV : ' + err.message }));
    }
  });

  clientReq.on('close', () => upstream.destroy());
  upstream.end();
}

module.exports = {
  browseWebDav,
  proxyWebDavStream
};
