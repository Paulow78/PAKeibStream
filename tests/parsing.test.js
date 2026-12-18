const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { parseFilename, detectLang, crossBasename } = require('../server/scanner');
const { srtToWebVtt, decodeSubtitleBuffer, buildTranscodeArgs } = require('../server/transcoder');
const { parseMultistatus } = require('../server/webdav');

describe('Analyse des noms de fichiers', () => {
  const cases = [
    ['Dune.Part.Two.2024.2160p.UHD.HDR.x265.mkv', { title: 'Dune Part Two', year: 2024, quality: '4K' }],
    ['Blade.Runner.2049.2017.1080p.BluRay.mkv', { title: 'Blade Runner 2049', year: 2017, quality: '1080p' }],
    ['2001.A.Space.Odyssey.1968.mkv', { title: '2001 A Space Odyssey', year: 1968 }],
    ['1917.2019.MULTI.1080p.mkv', { title: '1917', year: 2019 }],
    ['[YTS] Inception (2010) [1080p].mp4', { title: 'Inception', year: 2010 }],
    ['Les.Visiteurs.1993.FRENCH.DVDRip.avi', { title: 'Les Visiteurs', year: 1993, quality: 'SD' }],
    ['Avatar.mkv', { title: 'Avatar', year: null }],
    ['The.Office.S02E05.720p.WEB-DL.mkv', { title: 'The Office', season: 2, episode: 5, quality: '720p' }],
    ['Andor - S01E06 - The Eye.mkv', { title: 'Andor', season: 1, episode: 6 }],
    ['show.1x03.hdtv.avi', { title: 'show', season: 1, episode: 3 }]
  ];
  for (const [file, expected] of cases) {
    it(file, () => {
      const parsed = parseFilename(file);
      for (const [k, v] of Object.entries(expected)) assert.equal(parsed[k], v, `${k} pour ${file}`);
    });
  }

  it('gère les chemins Windows', () => {
    assert.equal(crossBasename('C:\\Films\\Amélie (2001).avi'), 'Amélie (2001).avi');
    const p = parseFilename('D:\\Vidéos\\Le Fabuleux Destin (2001).avi');
    assert.equal(p.title, 'Le Fabuleux Destin');
    assert.equal(p.year, 2001);
  });

  it('repère les marqueurs techniques', () => {
    const p = parseFilename('Dune.2021.2160p.HDR.x265.TrueHD.Atmos.MULTI.mkv');
    assert.ok(p.tags.includes('HDR'));
    assert.ok(p.tags.includes('HEVC'));
    assert.ok(p.tags.includes('Surround'));
    assert.ok(p.tags.includes('VF'));
  });

  it('détecte la langue des sous-titres', () => {
    assert.equal(detectLang('fr'), 'fr');
    assert.equal(detectLang('French.forced'), 'fr');
    assert.equal(detectLang('eng'), 'en');
    assert.equal(detectLang('xx'), '');
  });
});

describe('Sous-titres', () => {
  it('convertit le SRT en WebVTT', () => {
    const vtt = srtToWebVtt('1\r\n00:01:02,340 --> 00:01:05,780\r\nBonjour TV!\r\n');
    assert.ok(vtt.startsWith('WEBVTT'));
    assert.ok(vtt.includes('00:01:02.340 --> 00:01:05.780'));
    assert.ok(vtt.includes('Bonjour TV!'));
  });

  it('accepte les heures sur un chiffre et retire les balises {\\an8}', () => {
    const vtt = srtToWebVtt('1\n0:00:01,5 --> 0:00:02,25\n{\\an8}<font color="red">Haut</font>\n');
    assert.ok(vtt.includes('00:00:01.500 --> 00:00:02.250'));
    assert.ok(vtt.includes('Haut'));
    assert.ok(!vtt.includes('an8'));
    assert.ok(!vtt.includes('font'));
  });

  it('garde les accents des fichiers Windows-1252 (Latin-1)', () => {
    const latin1 = Buffer.from([0x45, 0x6c, 0x6c, 0x65, 0x20, 0xe9, 0x74, 0xe9, 0x20, 0xe0, 0x20, 0xe7, 0x61]); // "Elle été à ça"
    assert.equal(decodeSubtitleBuffer(latin1), 'Elle été à ça');
    assert.equal(decodeSubtitleBuffer(Buffer.from('Déjà vu', 'utf8')), 'Déjà vu');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Noël', 'utf16le')]);
    assert.equal(decodeSubtitleBuffer(utf16), 'Noël');
  });
});

describe('Transcodage (arguments FFmpeg)', () => {
  it('choisit la piste audio et le point de départ', () => {
    const args = buildTranscodeArgs('/x/film.mkv', { quality: '720p', startSeconds: 90, audioIndex: 1 });
    assert.equal(args[args.indexOf('-ss') + 1], '90.000');
    assert.ok(args.indexOf('-ss') < args.indexOf('-i'), '-ss avant -i pour un déplacement rapide');
    assert.ok(args.includes('0:a:1?'));
    assert.ok(args.join(' ').includes("min(720,ih)"));
    assert.ok(!args.join(' ').includes('faststart'), 'faststart est incompatible avec une sortie en flux');
  });
});

describe('WebDAV', () => {
  it('lit une réponse PROPFIND multistatus', () => {
    const xml = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">
      <d:response><d:href>/video/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>
      <d:response><d:href>/video/Film%20%C3%A9t%C3%A9.mkv</d:href><d:propstat><d:prop><d:getcontentlength>1234</d:getcontentlength><d:resourcetype/></d:prop></d:propstat></d:response>
    </d:multistatus>`;
    const entries = parseMultistatus(xml);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].isDir, true);
    assert.equal(entries[1].isDir, false);
    assert.equal(entries[1].size, 1234);
  });
});
