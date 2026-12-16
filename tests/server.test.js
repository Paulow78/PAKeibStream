const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { parseFilename } = require('../server/scanner');
const { srtToWebVtt } = require('../server/transcoder');

// Isolate server DATA_DIR to temp directory before loading server/index.js
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'keibstream-test-'));
const tmpMedia = path.join(tmpRoot, 'nas-films');
const tmpData = path.join(tmpRoot, 'data');
fs.mkdirSync(tmpMedia, { recursive: true });
fs.mkdirSync(tmpData, { recursive: true });

// Create mock NAS movie, adjacent SRT subtitle, and poster
const sampleMoviePath = path.join(tmpMedia, 'Interstellar.2014.2160p.UHD.HDR.x265.mp4');
const sampleBytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_KEIBSTREAM_TEST_STREAM');
fs.writeFileSync(sampleMoviePath, sampleBytes);
fs.writeFileSync(
  path.join(tmpMedia, 'Interstellar.2014.2160p.UHD.HDR.x265.fr.srt'),
  '1\n00:00:01,000 --> 00:00:04,500\nBienvenue sur Keibstream NAS.\n'
);
fs.writeFileSync(path.join(tmpMedia, 'poster.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

process.env.DATA_DIR = tmpData;
process.env.MEDIA_DIRS = '';

const { startServer } = require('../server/index');

let server;
let baseUrl;
let scannedItemId;

describe('Keibstream Server & NAS Core', () => {
  before(async () => {
    server = await startServer(0, '127.0.0.1');
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(() => {
    if (server) server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('parses movie & TV episode filenames accurately', () => {
    const m = parseFilename('Dune.Part.Two.2024.2160p.UHD.HDR.x265.mkv');
    assert.equal(m.title, 'Dune Part Two');
    assert.equal(m.year, 2024);
    assert.equal(m.quality, '4K');
    assert.ok(m.tags.includes('HDR'));
    assert.ok(m.tags.includes('HEVC'));

    const ep = parseFilename('Andor.S01E06.1080p.WEB-DL.mkv');
    assert.equal(ep.title, 'Andor');
    assert.equal(ep.season, 1);
    assert.equal(ep.episode, 6);
    assert.equal(ep.quality, '1080p');
  });

  it('converts SRT subtitles into valid WebVTT', () => {
    const vtt = srtToWebVtt('1\r\n00:01:02,340 --> 00:01:05,780\r\nBonjour TV!\r\n');
    assert.ok(vtt.startsWith('WEBVTT'));
    assert.ok(vtt.includes('00:01:02.340 --> 00:01:05.780'));
    assert.ok(vtt.includes('Bonjour TV!'));
  });

  it('serves health endpoint and PWA frontend shell', async () => {
    const hRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(hRes.status, 200);
    const health = await hRes.json();
    assert.equal(health.app, 'keibstream-server');
    assert.ok(Array.isArray(health.lanUrls) && health.lanUrls.length > 0);

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Keibstream'));

    const manRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manRes.status, 200);
    const man = await manRes.json();
    assert.equal(man.short_name, 'Keibstream');
  });

  it('blocks static access to /server internals (security guard)', async () => {
    const res = await fetch(`${baseUrl}/server/index.js`);
    assert.equal(res.status, 403);
  });

  it('indexes a NAS folder, streams HTTP 206 Range bytes, serves VTT subtitles & M3U playlist', async () => {
    const addRes = await fetch(`${baseUrl}/api/sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test NAS', path: tmpMedia })
    });
    assert.equal(addRes.status, 201);
    const added = await addRes.json();
    assert.equal(added.scanned, 1);

    const libRes = await fetch(`${baseUrl}/api/library`);
    const lib = await libRes.json();
    assert.equal(lib.items.length, 1);
    const item = lib.items[0];
    scannedItemId = item.id;
    assert.equal(item.title, 'Interstellar');
    assert.equal(item.year, 2014);
    assert.equal(item.quality, '4K');
    assert.equal(item.subtitles.length, 1);
    assert.ok(item.posterPath.startsWith('/api/poster/'));

    // HTTP 206 Partial Content Range streaming
    const rangeRes = await fetch(`${baseUrl}${item.streamPath}`, {
      headers: { Range: 'bytes=0-15' }
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-15/${sampleBytes.length}`);
    const chunk = await rangeRes.text();
    assert.equal(chunk, sampleBytes.subarray(0, 16).toString('utf8'));

    // Converted VTT subtitle endpoint
    const subRes = await fetch(`${baseUrl}${item.subtitles[0].path}`);
    assert.equal(subRes.status, 200);
    const vttText = await subRes.text();
    assert.ok(vttText.startsWith('WEBVTT'));
    assert.ok(vttText.includes('00:00:01.000 --> 00:00:04.500'));

    // Poster image
    const posterRes = await fetch(`${baseUrl}${item.posterPath}`);
    assert.equal(posterRes.status, 200);

    // M3U playlist export
    const m3uRes = await fetch(`${baseUrl}/api/playlist.m3u`);
    assert.equal(m3uRes.status, 200);
    const m3u = await m3uRes.text();
    assert.ok(m3u.startsWith('#EXTM3U'));
    assert.ok(m3u.includes('Interstellar (2014)'));
  });

  it('serves UPnP/DLNA MediaServer device XML and ContentDirectory Browse', async () => {
    const devRes = await fetch(`${baseUrl}/dlna/device.xml`);
    assert.equal(devRes.status, 200);
    const devXml = await devRes.text();
    assert.ok(devXml.includes('Keibstream NAS Media Server'));

    const cdsRes = await fetch(`${baseUrl}/dlna/cds/control`, { method: 'POST', body: '' });
    assert.equal(cdsRes.status, 200);
    const cdsXml = await cdsRes.text();
    assert.ok(cdsXml.includes('Interstellar'));
    assert.ok(cdsXml.includes(scannedItemId));
  });

  it('delivers real-time TV remote commands over SSE pairing hub', async () => {
    const sessRes = await fetch(`${baseUrl}/api/remote/session`, { method: 'POST' });
    assert.equal(sessRes.status, 201);
    const { code } = await sessRes.json();
    assert.equal(code.length, 6);

    const received = await new Promise((resolve, reject) => {
      const sseReq = http.get(`${baseUrl}/api/remote/events/${code}?role=receiver`, (sseRes) => {
        let buf = '';
        sseRes.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (buf.includes('"kind":"connected"')) {
            // Now send a remote play command from smartphone
            fetch(`${baseUrl}/api/remote/command/${code}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ type: 'seekDelta', delta: 15 })
            }).catch(reject);
          }
          if (buf.includes('"kind":"command"')) {
            sseReq.destroy();
            resolve(buf);
          }
        });
      });
      sseReq.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
      setTimeout(() => { sseReq.destroy(); reject(new Error('SSE timeout')); }, 4000);
    });

    assert.ok(received.includes('"type":"seekDelta"'));
    assert.ok(received.includes('"delta":15'));
  });
});
