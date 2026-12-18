/* Code d'accès optionnel (ACCESS_CODE) : sessions, liens signés, limitation des essais. */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTempDirs, bootServer } = require('./helpers');

const tmp = makeTempDirs('keibstream-sec-');
fs.writeFileSync(path.join(tmp.media, 'Amelie.2001.1080p.mp4'), Buffer.from('AMELIE_TEST_BYTES'));

let baseUrl;
let mod;

describe('Code d’accès', () => {
  before(async () => {
    ({ mod, baseUrl } = await bootServer({ DATA_DIR: tmp.data, ACCESS_CODE: '4821', MEDIA_DIRS: tmp.media, DLNA_SERVER: '' }));
  });

  after(async () => {
    await mod.stopServer();
    tmp.cleanup();
  });

  it('health indique qu’un code est requis sans rien dévoiler', async () => {
    const body = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(body.authRequired, true);
    assert.equal(body.authenticated, false);
    assert.equal(body.lanUrls, undefined);
    assert.equal(body.hostname, undefined);
  });

  it('bloque l’API, les vidéos et le DLNA sans code', async () => {
    assert.equal((await fetch(`${baseUrl}/api/library`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/userdata`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/stream/nas-00000000000000`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/dlna/device.xml`)).status, 404, 'DLNA désactivé par défaut avec un code');
    // L'application elle-même reste accessible (écran de connexion)
    assert.equal((await fetch(`${baseUrl}/`)).status, 200);
  });

  it('refuse un mauvais code puis limite les essais', async () => {
    const tryCode = (code) => fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
    for (let i = 0; i < 5; i++) assert.equal((await tryCode('0000')).status, 401);
    const blocked = await tryCode('4821');
    assert.equal(blocked.status, 429, 'bloqué une minute après 5 erreurs, même avec le bon code');
    // Débloque pour la suite du test
    mod.security.failures.clear();
  });

  it('ouvre une session avec le bon code (cookie + jeton)', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: '4821' }) });
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie');
    assert.match(cookie, /ks_session=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    const { token } = await res.json();
    assert.ok(token.length > 20);

    const lib = await fetch(`${baseUrl}/api/library`, { headers: { Cookie: cookie.split(';')[0] } });
    assert.equal(lib.status, 200);
    const data = await lib.json();
    assert.equal(data.items.length, 1);
    const item = data.items[0];
    assert.match(item.streamPath, /\?k=[\w-]{22}$/, 'liens média signés');

    // Le lien signé fonctionne sans session (TV DLNA, VLC)…
    const signedRes = await fetch(`${baseUrl}${item.streamPath}`, { headers: { Range: 'bytes=0-5' } });
    assert.equal(signedRes.status, 206);
    assert.equal(await signedRes.text(), 'AMELIE');
    // …mais pas une signature falsifiée ni celle d'un autre média
    assert.equal((await fetch(`${baseUrl}/api/stream/${item.id}?k=AAAAAAAAAAAAAAAAAAAAAA`)).status, 401);

    // Jeton en en-tête (application ouverte depuis un autre site autorisé)
    const viaHeader = await fetch(`${baseUrl}/api/library`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(viaHeader.status, 200);

    // Déconnexion
    await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    assert.equal((await fetch(`${baseUrl}/api/library`, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  });
});

describe('Origines autorisées', () => {
  it('accepte une origine listée dans ALLOWED_ORIGINS', () => {
    const { Security } = require('../server/security');
    const sec = new Security({ allowedOrigins: 'https://paulow78.github.io, http://tv.local:8080/' });
    const req = (origin, host = '192.168.1.10:8096') => ({ headers: { origin, host } });
    assert.equal(sec.isOriginAllowed(req('https://paulow78.github.io')), true);
    assert.equal(sec.isOriginAllowed(req('http://tv.local:8080')), true);
    assert.equal(sec.isOriginAllowed(req('http://192.168.1.10:8096')), true, 'même origine');
    assert.equal(sec.isOriginAllowed(req('https://evil.example')), false);
    assert.equal(sec.isOriginAllowed(req('null')), false);
    assert.equal(sec.corsHeaders(req('https://paulow78.github.io'))['Access-Control-Allow-Origin'], 'https://paulow78.github.io');
  });

  it('découpe MEDIA_DIRS en gardant les lettres de lecteur Windows', () => {
    const { splitMediaDirs } = require('../server/index');
    assert.deepEqual(splitMediaDirs('/media/films:/media/series'), ['/media/films', '/media/series']);
    assert.deepEqual(splitMediaDirs('C:\\Films;D:\\Séries'), ['C:\\Films', 'D:\\Séries']);
    assert.deepEqual(splitMediaDirs('C:\\Films,/mnt/nas'), ['C:\\Films', '/mnt/nas']);
  });
});
