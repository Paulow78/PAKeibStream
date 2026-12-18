/* Tests d'intégration du serveur compagnon (sans code d'accès). */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

const { makeTempDirs, bootServer } = require('./helpers');

const tmp = makeTempDirs();
const films = path.join(tmp.media, 'Films');
const series = path.join(tmp.media, 'Séries', 'The Office', 'Saison 2');
fs.mkdirSync(films, { recursive: true });
fs.mkdirSync(series, { recursive: true });

const sampleBytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_KEIBSTREAM_TEST_STREAM');
const moviePath = path.join(films, 'Interstellar.2014.2160p.UHD.HDR.x265.mp4');
fs.writeFileSync(moviePath, sampleBytes);
// Sous-titres en Windows-1252 (accents)
fs.writeFileSync(
  path.join(films, 'Interstellar.2014.2160p.UHD.HDR.x265.fr.srt'),
  Buffer.concat([Buffer.from('1\n00:00:01,000 --> 00:00:04,500\nBient'), Buffer.from([0xf4]), Buffer.from('t l'), Buffer.from([0xe0]), Buffer.from('-bas.\n')])
);
fs.writeFileSync(path.join(films, 'poster.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
fs.writeFileSync(path.join(series, 'The.Office.S02E01.mkv'), 'ep1');
fs.writeFileSync(path.join(series, 'The.Office.S02E02.mkv'), 'ep2');
fs.writeFileSync(path.join(tmp.media, 'Films', 'Interstellar.sample.mkv'), 'x'); // échantillon ignoré

let baseUrl;
let mod;

async function json(res) {
  const body = await res.json();
  return { status: res.status, body };
}

function post(urlPath, body) {
  return fetch(`${baseUrl}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

/* ---- Faux serveur WebDAV (PROPFIND + Basic Auth + Range) ---- */
function startFakeWebDav() {
  const files = {
    '/dav/videos/Le.Grand.Bleu.1988.1080p.mkv': Buffer.from('GRAND_BLEU_BYTES_0123456789'),
    '/dav/videos/Le.Grand.Bleu.1988.1080p.fr.srt': Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nÇa va ?\n'),
    '/dav/videos/Docs/Planete.Terre.2006.720p.mp4': Buffer.from('PLANETE')
  };
  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== 'Basic ' + Buffer.from('paul:s3cret').toString('base64')) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic' });
      res.end();
      return;
    }
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (req.method === 'PROPFIND') {
      const dir = p.endsWith('/') ? p : p + '/';
      const children = new Set();
      for (const f of Object.keys(files)) {
        if (!f.startsWith(dir)) continue;
        const rest = f.slice(dir.length);
        children.add(rest.includes('/') ? dir + rest.split('/')[0] + '/' : f);
      }
      const resp = (href, isDir, size) => `<d:response><d:href>${encodeURI(href)}</d:href><d:propstat><d:prop>${isDir ? '<d:resourcetype><d:collection/></d:resourcetype>' : `<d:resourcetype/><d:getcontentlength>${size}</d:getcontentlength>`}</d:prop></d:propstat></d:response>`;
      const body = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${resp(dir, true)}${[...children].map((c) => resp(c, c.endsWith('/'), files[c] ? files[c].length : 0)).join('')}</d:multistatus>`;
      res.writeHead(207, { 'Content-Type': 'application/xml' });
      res.end(body);
      return;
    }
    const buf = files[p];
    if (!buf) { res.writeHead(404); res.end(); return; }
    const m = (req.headers.range || '').match(/bytes=(\d+)-(\d*)/);
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Number(m[2]) : buf.length - 1;
      res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': end - start + 1, 'Content-Type': 'video/x-matroska' });
      res.end(buf.subarray(start, end + 1));
    } else {
      res.writeHead(200, { 'Content-Length': buf.length });
      res.end(buf);
    }
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

/* ---- Fausse TV DLNA (description UPnP + AVTransport SOAP) ---- */
function startFakeTv() {
  const received = [];
  const srv = http.createServer((req, res) => {
    if (req.url === '/dmr') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(`<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>
        <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
        <friendlyName>TV Salon (test)</friendlyName><manufacturer>Samsung</manufacturer><UDN>uuid:fake-tv-1</UDN>
        <serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>upnp/control/AVTransport1</controlURL></service>
        <service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/upnp/control/RenderingControl1</controlURL></service></serviceList>
      </device></root>`);
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      received.push({ url: req.url, action: req.headers.soapaction, body });
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end('<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body/></s:Envelope>');
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, received })));
}

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

describe('Serveur compagnon Keibstream', () => {
  let dav;
  let tv;

  before(async () => {
    ({ mod, baseUrl } = await bootServer({ DATA_DIR: tmp.data, ACCESS_CODE: '' }));
    dav = await startFakeWebDav();
    tv = await startFakeTv();
  });

  after(async () => {
    await mod.stopServer();
    dav.close();
    tv.srv.close();
    tmp.cleanup();
  });

  it('répond sur /api/health et sert l’application', async () => {
    const { status, body } = await json(await fetch(`${baseUrl}/api/health`));
    assert.equal(status, 200);
    assert.equal(body.app, 'keibstream-server');
    assert.equal(body.version, require('../package.json').version);
    assert.equal(body.authRequired, false);
    assert.ok(body.lanUrls.length > 0);

    const html = await (await fetch(`${baseUrl}/`)).text();
    assert.ok(html.includes('Keibstream'));
    const man = await (await fetch(`${baseUrl}/manifest.webmanifest`)).json();
    assert.equal(man.short_name, 'Keibstream');
    // Les routes de l'application renvoient index.html
    const route = await fetch(`${baseUrl}/library`);
    assert.equal(route.status, 200);
  });

  it('ne sert que les fichiers de l’application (pas le code serveur ni .git)', async () => {
    for (const p of ['/server/index.js', '/package.json', '/tests/server.test.js', '/.git/config', '/js/../server/index.js', '/server/data/server-state.json']) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.ok([403, 404].includes(res.status), `${p} -> ${res.status}`);
    }
    // Requête brute (sans normalisation par fetch) : remontée de dossier encodée
    const raw = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port: new URL(baseUrl).port, path: '/%2e%2e/%2e%2e/etc/passwd' }, (r) => {
        let b = '';
        r.on('data', (c) => { b += c; });
        r.on('end', () => resolve({ status: r.statusCode, body: b }));
      });
    });
    assert.ok(!raw.body.includes('root:'), 'aucune lecture hors du dossier de l’application');
    assert.ok(raw.status !== 200 || raw.body.includes('<!DOCTYPE html>'), 'au pire, la page de l’application');
    const ok = await fetch(`${baseUrl}/js/app.js`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /javascript/);
  });

  it('sert la vidéo de démo par plages (pour pouvoir avancer dans la lecture)', async () => {
    const res = await fetch(`${baseUrl}/assets/demo/keibstream-demo.mp4`, { headers: { Range: 'bytes=0-99' } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('accept-ranges'), 'bytes');
    assert.match(res.headers.get('content-range'), /^bytes 0-99\/\d+$/);
    assert.equal((await res.arrayBuffer()).byteLength, 100);
    const vendor = await fetch(`${baseUrl}/assets/vendor/hls.min.js`, { method: 'HEAD' });
    assert.equal(vendor.status, 200);
  });

  it('refuse les requêtes venant d’un autre site (CORS / CSRF)', async () => {
    const res = await fetch(`${baseUrl}/api/sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://site-malveillant.example' },
      body: JSON.stringify({ path: tmp.media })
    });
    assert.equal(res.status, 403);
    const get = await fetch(`${baseUrl}/api/library`, { headers: { Origin: 'https://site-malveillant.example' } });
    assert.equal(get.headers.get('access-control-allow-origin'), null);
    const pre = await fetch(`${baseUrl}/api/sources`, { method: 'OPTIONS', headers: { Origin: 'https://site-malveillant.example' } });
    assert.equal(pre.status, 403);
  });

  it('refuse d’indexer la racine du disque', async () => {
    const res = await post('/api/sources', { name: 'Racine', path: '/' });
    assert.equal(res.status, 400);
  });

  it('indexe un dossier : films, séries, sous-titres, affiche', async () => {
    const add = await json(await post('/api/sources', { name: 'NAS Test', path: tmp.media }));
    assert.equal(add.status, 201);
    assert.equal(add.body.scanned, 3, 'le fichier « sample » est ignoré');

    const dup = await post('/api/sources', { name: 'Encore', path: tmp.media });
    assert.equal(dup.status, 409);

    const { body: lib } = await json(await fetch(`${baseUrl}/api/library`));
    const movie = lib.items.find((i) => i.title === 'Interstellar');
    assert.ok(movie);
    assert.equal(movie.year, 2014);
    assert.equal(movie.quality, '4K');
    assert.equal(movie.category, 'Films');
    assert.equal(movie.subtitles.length, 1);
    assert.equal(movie.subtitles[0].lang, 'fr');
    assert.ok(movie.posterPath.startsWith('/api/poster/'));
    assert.equal(movie.filePath, undefined, 'le chemin disque n’est pas exposé');

    const eps = lib.items.filter((i) => i.series === 'The Office').sort((a, b) => a.episode - b.episode);
    assert.equal(eps.length, 2);
    assert.equal(eps[0].season, 2);
    assert.equal(eps[0].category, 'Séries');
    assert.equal(eps[0].title, 'The Office — S02E01');
  });

  it('diffuse en HTTP 206 (plages normales, ouvertes et suffixes)', async () => {
    const { body: lib } = await json(await fetch(`${baseUrl}/api/library`));
    const movie = lib.items.find((i) => i.title === 'Interstellar');

    const r1 = await fetch(`${baseUrl}${movie.streamPath}`, { headers: { Range: 'bytes=0-15' } });
    assert.equal(r1.status, 206);
    assert.equal(r1.headers.get('content-range'), `bytes 0-15/${sampleBytes.length}`);
    assert.equal(await r1.text(), sampleBytes.subarray(0, 16).toString());

    const r2 = await fetch(`${baseUrl}${movie.streamPath}`, { headers: { Range: 'bytes=-5' } });
    assert.equal(r2.status, 206);
    assert.equal(await r2.text(), sampleBytes.subarray(-5).toString());

    const r3 = await fetch(`${baseUrl}${movie.streamPath}`, { headers: { Range: 'bytes=50-' } });
    assert.equal(r3.status, 206);
    assert.equal(await r3.text(), sampleBytes.subarray(50).toString());

    const r4 = await fetch(`${baseUrl}${movie.streamPath}`, { headers: { Range: 'bytes=9999-' } });
    assert.equal(r4.status, 416);

    const full = await fetch(`${baseUrl}${movie.streamPath}`);
    assert.equal(full.status, 200);
    assert.equal(Number(full.headers.get('content-length')), sampleBytes.length);
    await full.arrayBuffer();
  });

  it('convertit les sous-titres en WebVTT sans perdre les accents', async () => {
    const { body: lib } = await json(await fetch(`${baseUrl}/api/library`));
    const movie = lib.items.find((i) => i.title === 'Interstellar');
    const res = await fetch(`${baseUrl}${movie.subtitles[0].path}`);
    assert.equal(res.status, 200);
    const vtt = await res.text();
    assert.ok(vtt.startsWith('WEBVTT'));
    assert.ok(vtt.includes('00:00:01.000 --> 00:00:04.500'));
    assert.ok(vtt.includes('Bientôt là-bas.'), vtt);

    const poster = await fetch(`${baseUrl}${movie.posterPath}`);
    assert.equal(poster.status, 200);
    assert.equal(poster.headers.get('content-type'), 'image/jpeg');
  });

  it('exporte une playlist M3U propre', async () => {
    const m3u = await (await fetch(`${baseUrl}/api/playlist.m3u`)).text();
    assert.ok(m3u.startsWith('#EXTM3U'));
    assert.ok(m3u.includes('Interstellar (2014)'));
    assert.ok(m3u.includes('group-title="The Office"'));
  });

  it('ajoute une source WebDAV sans mettre le mot de passe dans les URL', async () => {
    const davUrl = `http://127.0.0.1:${dav.address().port}/dav/videos/`;
    const bad = await post('/api/webdav/sources', { name: 'NAS', url: davUrl, username: 'paul', password: 'faux' });
    assert.equal(bad.status, 500);
    assert.match((await bad.json()).error, /401/);

    const add = await json(await post('/api/webdav/sources', { name: 'Synology', url: davUrl, username: 'paul', password: 's3cret' }));
    assert.equal(add.status, 201);
    assert.equal(add.body.scanned, 2, 'parcours récursif des sous-dossiers');
    assert.equal(add.body.source.password, undefined);
    assert.equal(add.body.source.username, undefined);
    assert.equal(add.body.source.hasCredentials, true);

    const libRes = await fetch(`${baseUrl}/api/library`);
    const libText = await libRes.text();
    assert.ok(!libText.includes('s3cret'), 'le mot de passe n’apparaît jamais dans la bibliothèque');
    const lib = JSON.parse(libText);
    const bleu = lib.items.find((i) => i.title === 'Le Grand Bleu');
    assert.ok(bleu);
    assert.equal(bleu.year, 1988);
    assert.ok(!bleu.streamPath.includes('dav'));

    const r = await fetch(`${baseUrl}${bleu.streamPath}`, { headers: { Range: 'bytes=0-9' } });
    assert.equal(r.status, 206);
    assert.equal(await r.text(), 'GRAND_BLEU');

    const sub = await fetch(`${baseUrl}${bleu.subtitles[0].path}`);
    assert.ok((await sub.text()).includes('Ça va ?'));

    // Le fichier d'état est privé (0600) car il contient les identifiants
    const mode = fs.statSync(path.join(tmp.data, 'server-state.json')).mode & 0o777;
    assert.equal(mode, 0o600);
  });

  it('l’ancien relais WebDAV ouvert n’existe plus', async () => {
    const res = await fetch(`${baseUrl}/api/webdav/stream?url=${encodeURIComponent('http://127.0.0.1:1/')}&u=a&p=b`);
    assert.equal(res.status, 404);
  });

  it('sert le serveur multimédia DLNA (description + navigation par dossiers)', async () => {
    const dev = await (await fetch(`${baseUrl}/dlna/device.xml`)).text();
    assert.ok(dev.includes('urn:schemas-upnp-org:device:MediaServer:1'));
    const scpd = await fetch(`${baseUrl}/dlna/cds.xml`);
    assert.equal(scpd.status, 200);

    const browse = (objectId, flag = 'BrowseDirectChildren') => fetch(`${baseUrl}/dlna/cds/control`, {
      method: 'POST',
      headers: { SOAPACTION: '"urn:schemas-upnp-org:service:ContentDirectory:1#Browse"', 'Content-Type': 'text/xml' },
      body: `<s:Envelope><s:Body><u:Browse><ObjectID>${objectId}</ObjectID><BrowseFlag>${flag}</BrowseFlag><StartingIndex>0</StartingIndex><RequestedCount>0</RequestedCount></u:Browse></s:Body></s:Envelope>`
    }).then((r) => r.text());

    const root = await browse('0');
    assert.ok(root.includes('Films') && root.includes('S&amp;#233;ries') === false);
    assert.ok(root.includes('&lt;container id=&quot;films&quot;'));
    const filmsXml = await browse('films');
    assert.ok(filmsXml.includes('Interstellar'));
    const seriesXml = await browse('series');
    assert.ok(seriesXml.includes('The Office'));
    const seriesId = seriesXml.match(/container id=&quot;(series-[a-f0-9]+)&quot;/)[1];
    const eps = await browse(seriesId);
    assert.ok(eps.includes('S02E01') && eps.includes('S02E02'));
  });

  it('ajoute une TV par son adresse et lui envoie un film (DLNA)', async () => {
    const location = `http://127.0.0.1:${tv.srv.address().port}/dmr`;
    const add = await json(await post('/api/dlna/add', { location }));
    assert.equal(add.status, 201);
    assert.equal(add.body.device.name, 'TV Salon (test)');

    const { body: lib } = await json(await fetch(`${baseUrl}/api/library`));
    const movie = lib.items.find((i) => i.title === 'Interstellar');
    const cast = await json(await post('/api/dlna/cast', { deviceId: add.body.device.id, itemId: movie.id, title: movie.title }));
    assert.equal(cast.status, 200, JSON.stringify(cast.body));
    const actions = tv.received.map((r) => r.action);
    assert.ok(actions.some((a) => a.includes('SetAVTransportURI')));
    assert.ok(actions.some((a) => a.includes('#Play')));
    const setUri = tv.received.find((r) => r.action.includes('SetAVTransportURI'));
    assert.ok(setUri.body.includes(`/api/stream/${movie.id}`));
    assert.equal(setUri.url, '/upnp/control/AVTransport1', 'URL de contrôle relative résolue');

    const seek = await post('/api/dlna/control', { deviceId: add.body.device.id, action: 'seek', value: 125 });
    assert.equal(seek.status, 200);
    assert.ok(tv.received.at(-1).body.includes('00:02:05'));
  });

  it('télécommande : appairage, commandes et état en temps réel (SSE)', async () => {
    const { status, body } = await json(await fetch(`${baseUrl}/api/remote/session`, { method: 'POST' }));
    assert.equal(status, 201);
    const { code } = body;
    assert.match(code, /^[A-Z2-9]{6}$/);

    const unknown = await fetch(`${baseUrl}/api/remote/command/ZZZZZZ`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"type":"toggle"}' });
    assert.equal(unknown.status, 404);

    const received = await new Promise((resolve, reject) => {
      const sseReq = http.get(`${baseUrl}/api/remote/events/${code}?role=receiver`, (sseRes) => {
        let buf = '';
        sseRes.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (buf.includes('"kind":"connected"') && !buf.includes('sent')) {
            buf += 'sent';
            post(`/api/remote/command/${code}`, { type: 'seekDelta', delta: 15 }).catch(reject);
          }
          if (buf.includes('"kind":"command"')) {
            sseReq.destroy();
            resolve(buf);
          }
        });
      });
      sseReq.on('error', (err) => { if (err.code !== 'ECONNRESET') reject(err); });
      setTimeout(() => { sseReq.destroy(); reject(new Error('SSE : délai dépassé')); }, 4000);
    });
    assert.ok(received.includes('"type":"seekDelta"'));
    assert.ok(received.includes('"delta":15'));

    const st = await post(`/api/remote/state/${code}`, { title: 'Interstellar', paused: false, evil: 'x' });
    assert.equal(st.status, 200);
  });

  it('synchronise profils et points de reprise (la modification la plus récente gagne)', async () => {
    const t0 = Date.now();
    const first = await json(await post('/api/userdata', {
      profiles: { paul: { id: 'paul', name: 'Paul', color: '#E0A44B', updatedAt: t0 } },
      progress: { paul: { 'nas-1': { currentTime: 600, duration: 6000, percent: 10, updatedAt: t0 } } },
      favorites: { paul: { 'nas-1': { value: true, updatedAt: t0 } } },
      edits: { 'nas-1': { title: 'Mon titre', updatedAt: t0 } }
    }));
    assert.equal(first.status, 200);
    assert.equal(first.body.progress.paul['nas-1'].currentTime, 600);

    // Un autre appareil envoie une donnée plus ancienne : ignorée
    const older = await json(await post('/api/userdata', {
      progress: { paul: { 'nas-1': { currentTime: 100, duration: 6000, percent: 2, updatedAt: t0 - 5000 } } }
    }));
    assert.equal(older.body.progress.paul['nas-1'].currentTime, 600);

    // Plus récente : appliquée
    const newer = await json(await post('/api/userdata', {
      progress: { paul: { 'nas-1': { currentTime: 1200, duration: 6000, percent: 20, updatedAt: t0 + 5000 } } }
    }));
    assert.equal(newer.body.progress.paul['nas-1'].currentTime, 1200);

    const got = await json(await fetch(`${baseUrl}/api/userdata`));
    assert.equal(got.body.edits['nas-1'].title, 'Mon titre');
    assert.equal(got.body.favorites.paul['nas-1'].value, true);
  });

  it('supprime une source et ses vidéos', async () => {
    const { body } = await json(await fetch(`${baseUrl}/api/sources`));
    const webdav = body.sources.find((s) => s.type === 'webdav');
    const del = await fetch(`${baseUrl}/api/sources/${webdav.id}`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    const { body: lib } = await json(await fetch(`${baseUrl}/api/library`));
    assert.ok(!lib.items.some((i) => i.sourceType === 'webdav'));
  });

  it('transcode réellement un MKV HEVC + AC-3 avec FFmpeg', { skip: !hasFfmpeg && 'FFmpeg absent' }, async () => {
    const mkv = path.join(films, 'Test.Conversion.2020.1080p.x265.mkv');
    const gen = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
      '-f', 'lavfi', '-i', 'sine=frequency=880:duration=6',
      '-map', '0:v', '-map', '1:a', '-map', '2:a',
      '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error',
      '-c:a', 'ac3', '-metadata:s:a:0', 'language=fre', '-metadata:s:a:1', 'language=eng',
      mkv
    ]);
    assert.equal(gen.status, 0, gen.stderr && gen.stderr.toString());

    await post('/api/sources/scan', {});
    const { body: lib } = await json(await fetch(`${baseUrl}/api/library`));
    const item = lib.items.find((i) => i.title === 'Test Conversion');
    assert.ok(item, 'fichier MKV indexé');
    assert.ok(item.transcodePath);

    // Analyse des pistes
    const info = await json(await fetch(`${baseUrl}/api/media/${item.id}/info`));
    assert.equal(info.body.info.video.codec, 'hevc');
    assert.equal(info.body.info.audio.length, 2);
    assert.equal(info.body.info.audio[1].lang, 'eng');
    assert.equal(info.body.info.browserSafe, false);

    // Conversion de la 2e piste audio à partir de 2 s
    const res = await fetch(`${baseUrl}${item.transcodePath}?quality=480p&start=2&audio=1`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
    const out = Buffer.from(await res.arrayBuffer());
    assert.ok(out.length > 10000, `sortie MP4 trop petite (${out.length} octets)`);
    assert.equal(out.subarray(4, 8).toString(), 'ftyp');

    const outFile = path.join(tmp.root, 'out.mp4');
    fs.writeFileSync(outFile, out);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,height', '-of', 'json', outFile], { encoding: 'utf8' });
    const streams = JSON.parse(probe.stdout).streams;
    assert.equal(streams.find((s) => s.codec_name === 'h264').height, 360, 'pas d’agrandissement au-delà de la source');
    assert.ok(streams.some((s) => s.codec_name === 'aac'));
    const dur = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', outFile], { encoding: 'utf8' });
    assert.ok(Math.abs(Number(dur.stdout) - 4) < 0.6, `durée ${dur.stdout} ≈ 4 s (départ à 2 s)`);
  });
});
