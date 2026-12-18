/* Tests du code de l'application web (modules ES de js/), exécutés sous Node. */
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

// Environnement minimal de navigateur : pas d'IndexedDB, un localStorage en mémoire
class MemoryStorage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
  key(i) { return [...this.map.keys()][i] ?? null; }
  get length() { return this.map.size; }
}
globalThis.window = globalThis;
globalThis.localStorage = new MemoryStorage();
if (!globalThis.location) globalThis.location = new URL('http://localhost:8096/index.html');

let util;
let parse;
let sources;
let storage;
const scanner = require('../server/scanner');
const transcoder = require('../server/transcoder');

before(async () => {
  util = await import('../js/util.js');
  parse = await import('../js/parse.js');
  sources = await import('../js/sources.js');
  storage = await import('../js/storage.js');
});

describe('Application : liens sûrs et échappement', () => {
  it('refuse les liens javascript:, data:text/html et vbscript:', () => {
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:alert(1)', '\u0001javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox', 'file:///etc/passwd']) {
      assert.equal(util.safeUrl(bad), '', bad);
    }
  });

  it('garde les liens http(s), relatifs et blob', () => {
    assert.equal(util.safeUrl('https://exemple.fr/film.mp4'), 'https://exemple.fr/film.mp4');
    assert.equal(util.safeUrl('assets/demo/keibstream-demo.mp4'), 'assets/demo/keibstream-demo.mp4');
    assert.equal(util.safeUrl('//cdn.exemple.fr/a.jpg'), 'https://cdn.exemple.fr/a.jpg');
    assert.equal(util.safeUrl('blob:http://localhost/abc'), 'blob:http://localhost/abc');
    assert.equal(util.safeUrl('blob:http://localhost/abc', { allowBlob: false }), '');
  });

  it('n’accepte les images intégrées que si on le demande', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    assert.equal(util.safeUrl(png), '');
    assert.equal(util.safeImageUrl(png), png);
    assert.equal(util.safeImageUrl('data:image/svg+xml;utf8,<svg/>'), 'data:image/svg+xml;utf8,<svg/>');
  });

  it('échappe le HTML, y compris les guillemets et l’accent grave', () => {
    assert.equal(util.esc('<img src=x onerror="a(\'b\')">`'), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&#96;');
    assert.equal(util.esc(null), '');
  });

  it('recherche sans tenir compte des accents ni de la casse', () => {
    assert.equal(util.normalizeSearch('Amélie POULAIN'), util.normalizeSearch('amelie poulain'));
  });
});

describe('Application : sous-titres', () => {
  it('convertit le SRT en WebVTT comme le serveur', () => {
    const srt = '1\r\n0:00:01,5 --> 0:00:02,25\r\n{\\an8}<font color="red">Été</font>\r\n';
    const vtt = util.srtToVtt(srt);
    assert.ok(vtt.startsWith('WEBVTT'));
    assert.ok(vtt.includes('00:00:01.500 --> 00:00:02.250'), vtt);
    assert.ok(vtt.includes('Été'));
    assert.ok(!vtt.includes('{\\an8}'));
    assert.ok(!vtt.includes('<font'));
  });

  it('décode un fichier en Windows-1252 sans perdre les accents', () => {
    const bytes = Buffer.from([0x45, 0x74, 0xe9, 0x20, 0xe0, 0x20, 0x50, 0x61, 0x72, 0x69, 0x73]); // « Eté à Paris »
    assert.equal(util.decodeTextBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)), 'Eté à Paris');
    const utf8 = new TextEncoder().encode('Noël');
    assert.equal(util.decodeTextBuffer(utf8.buffer), 'Noël');
  });

  it('donne le même résultat que la conversion du serveur', () => {
    const srt = '1\n00:00:01,000 --> 00:00:02,000\nBonjour\n\n2\n00:00:03,000 --> 00:00:04,000\nÀ bientôt\n';
    const norm = (s) => s.replace(/\r/g, '').trim();
    assert.equal(norm(util.srtToVtt(srt)), norm(transcoder.srtToWebVtt(srt)));
  });
});

describe('Application : analyse des noms de fichiers (identique au serveur)', () => {
  const files = [
    'Dune.Part.Two.2024.2160p.UHD.HDR.x265.mkv',
    'Blade.Runner.2049.2017.1080p.BluRay.mkv',
    '2001.A.Space.Odyssey.1968.mkv',
    '1917.2019.MULTI.1080p.mkv',
    '[YTS] Inception (2010) [1080p].mp4',
    'Les.Visiteurs.1993.FRENCH.DVDRip.avi',
    'Avatar.mkv',
    'The.Office.S02E05.720p.WEB-DL.mkv',
    'Andor - S01E06 - The Eye.mkv',
    'show.1x03.hdtv.avi',
    'C:\\Films\\Amélie (2001).avi',
    'Dune.2021.2160p.HDR.x265.TrueHD.Atmos.MULTI.mkv',
    'Kaamelott.Livre.I.E01.mkv',
    'Le.Bureau.des.Legendes.S05E10.FiNAL.FRENCH.1080p.mkv'
  ];
  for (const f of files) {
    it(f, () => {
      assert.deepEqual(parse.parseFilename(f), scanner.parseFilename(f));
    });
  }

  it('langues des sous-titres', () => {
    for (const s of ['fr', 'French.forced', 'eng', 'vf', 'vostfr', 'de', 'xx', '']) {
      assert.equal(parse.detectLang(s), scanner.detectLang(s), s);
    }
  });
});

describe('Application : playlists M3U', () => {
  it('lit une playlist IPTV en ignorant les liens dangereux et les doublons', () => {
    const m3u = [
      '#EXTM3U',
      '#EXTINF:-1 tvg-logo="https://logo.example/a.png" group-title="Infos",France Info, la chaîne',
      'https://tv.example/live/info.m3u8',
      '#EXTINF:-1 tvg-logo="javascript:alert(1)",Piège',
      'javascript:alert(1)',
      '#EXTINF:-1,Doublon',
      'https://tv.example/live/info.m3u8',
      '#EXTINF:5400 group-title="Films",Le.Grand.Bleu.1988.1080p.mkv',
      'http://nas.local/films/grand-bleu.mkv'
    ].join('\n');
    const items = sources.parseM3U(m3u, 'iptv-test', 'Test');
    assert.equal(items.length, 2);
    const [live, film] = items;
    assert.equal(live.title, 'France Info, la chaîne', 'un titre peut contenir des virgules');
    assert.equal(live.sourceType, 'hls');
    assert.equal(live.poster, 'https://logo.example/a.png');
    assert.equal(film.title, 'Le Grand Bleu');
    assert.equal(film.year, 1988);
    assert.equal(film.duration, 5400);
    assert.ok(items.every((i) => /^https?:/.test(i.url)));
  });

  it('ignore les virgules entre guillemets dans les attributs', () => {
    const items = sources.parseM3U('#EXTINF:-1 tvg-name="A, B" group-title="X, Y",Titre, final\nhttps://a.example/s.m3u8', 's', 'S');
    assert.equal(items[0].title, 'Titre, final');
  });

  it('exporte la vidéothèque en M3U sans casser le format', () => {
    const out = sources.buildLibraryM3U([
      { id: 'a', title: 'Film "piégé"\n#EXTINF:0,x', url: 'https://cdn.example/a.mp4', streamUrl: 'https://cdn.example/a.mp4', sourceType: 'direct', duration: 60, category: 'Films' },
      { id: 'b', title: 'Local', url: 'blob:http://localhost/x', sourceType: 'local-file' }
    ]);
    const lines = out.trim().split('\n');
    assert.equal(lines[0], '#EXTM3U');
    assert.equal(lines.length, 3, out);
    assert.ok(!lines[1].includes('\n'));
    assert.equal(lines[2], 'https://cdn.example/a.mp4');
  });

  it('reconnaît YouTube, Google Drive et refuse les liens dangereux', () => {
    for (const yt of ['https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10']) {
      const r = sources.analyzeMediaUrl(yt);
      assert.equal(r.sourceType, 'embed', yt);
      assert.ok(r.playableUrl.startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), yt);
    }
    assert.equal(sources.analyzeMediaUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/view').sourceType, 'drive');
    assert.equal(sources.analyzeMediaUrl('javascript:alert(1)').sourceType, 'invalid');
    assert.equal(sources.analyzeMediaUrl('https://exemple.fr/flux.m3u8').sourceType, 'hls');
  });
});

describe('Application : stockage et synchronisation', () => {
  it('démarre sur un appareil neuf avec la démo et les profils', async () => {
    localStorage.clear();
    const s = new storage.StorageStore();
    await s.init();
    assert.ok(s.items.some((i) => i.id === 'ks-demo'));
    assert.ok(s.visibleProfiles().length >= 1);
    // Aucun film du commerce ni lien Google Drive livré avec l'application
    assert.deepEqual(s.items.map((i) => i.id), ['ks-demo']);
    assert.ok(s.items.every((i) => !/drive\.google|^assets\/posters\//.test(`${i.url} ${i.poster} ${i.backdrop}`)));
  });

  it('un appareil existant garde ses films, sans les affiches retirées du dépôt', async () => {
    localStorage.clear();
    localStorage.setItem('keibstream_v3_items', JSON.stringify([
      { id: 'ks-dune-1', title: 'Film perso', url: '1FauxIdentifiantDriveDeTest000000', sourceType: 'drive', poster: 'assets/posters/dune.jpg', backdrop: 'assets/posters/hero-dune.jpg', favorite: true },
      { id: 'ks-demo', title: 'Démo', url: 'assets/demo/keibstream-demo.mp4', sourceType: 'direct', poster: 'assets/demo/keibstream-demo-poster.jpg' }
    ]));
    const s = new storage.StorageStore();
    await s.init();
    const kept = s.items.find((i) => i.id === 'ks-dune-1');
    assert.ok(kept, 'les données de l’utilisateur ne sont pas effacées');
    assert.equal(kept.favorite, true);
    assert.equal(kept.poster, '');
    assert.equal(kept.backdrop, '');
    assert.equal(s.items.find((i) => i.id === 'ks-demo').poster, 'assets/demo/keibstream-demo-poster.jpg');
  });

  it('reprend les données v3 et remplace les démos disparues', async () => {
    localStorage.clear();
    localStorage.setItem('keibstream_v3_items', JSON.stringify([
      { id: 'ks-sintel-demo', title: 'Sintel', url: 'https://mort.example/sintel.mp4', sourceType: 'direct' },
      { id: 'perso-1', title: 'Mon film', url: 'https://nas.example/film.mp4', sourceType: 'direct', favorite: true }
    ]));
    localStorage.setItem('keibstream_v3_progress', JSON.stringify({ paulow: { 'perso-1': { currentTime: 600, duration: 6000, percent: 10, updatedAt: 5 } } }));
    const s = new storage.StorageStore();
    await s.init();
    assert.ok(!s.items.some((i) => i.id === 'ks-sintel-demo'), 'démo morte retirée');
    assert.ok(s.items.some((i) => i.id === 'ks-demo'), 'nouvelle démo ajoutée');
    assert.equal(s.items.find((i) => i.id === 'perso-1').favorite, true);
    assert.equal(s.getProgress('perso-1', 'paulow').currentTime, 600);
  });

  it('une resynchronisation du NAS garde favoris et modifications manuelles', async () => {
    localStorage.clear();
    const s = new storage.StorageStore();
    await s.init();
    const nasItem = { id: 'nas-1', title: 'Dune Part Two', year: 2024, sourceType: 'nas', sourceId: 'src-1', streamUrl: 'http://nas/api/media/1/stream?k=x' };
    await s.replaceServerItems([nasItem, { id: 'nas-2', title: 'Autre', sourceType: 'nas', sourceId: 'src-1' }]);
    await s.toggleFavorite('nas-1');
    await s.updateItem('nas-1', { title: 'Dune : Deuxième partie' });
    // Nouveau scan : le titre du serveur ne doit pas écraser la modification, nas-2 a disparu du NAS
    await s.replaceServerItems([{ ...nasItem, title: 'Dune Part Two (scan)' }]);
    const it1 = s.items.find((i) => i.id === 'nas-1');
    assert.equal(it1.title, 'Dune : Deuxième partie');
    assert.equal(it1.favorite, true);
    assert.ok(!s.items.some((i) => i.id === 'nas-2'));
  });

  it('n’envoie pas au serveur les images intégrées (data:)', async () => {
    localStorage.clear();
    const s = new storage.StorageStore();
    await s.init();
    await s.replaceServerItems([{ id: 'nas-9', title: 'X', sourceType: 'nas', sourceId: 'src-1' }]);
    await s.updateItem('nas-9', { poster: 'data:image/png;base64,' + 'A'.repeat(5000), synopsis: 'Résumé' });
    const payload = s.buildSyncPayload();
    assert.equal(payload.edits['nas-9'].synopsis, 'Résumé');
    assert.ok(!('poster' in payload.edits['nas-9']));
  });

  it('la modification la plus récente gagne lors de la synchronisation', async () => {
    localStorage.clear();
    const s = new storage.StorageStore();
    await s.init();
    const pid = s.activeProfileId;
    s.progress[pid] = { m1: { currentTime: 100, duration: 1000, percent: 10, updatedAt: 2000 } };
    await s.applySyncData({
      progress: { [pid]: { m1: { currentTime: 50, duration: 1000, percent: 5, updatedAt: 1000 }, m2: { currentTime: 30, duration: 100, percent: 30, updatedAt: 1500 } } }
    });
    assert.equal(s.getProgress('m1').currentTime, 100, 'la valeur locale, plus récente, est gardée');
    assert.equal(s.getProgress('m2').currentTime, 30, 'la nouvelle reprise arrive');
  });

  it('une sauvegarde piégée ne peut pas injecter de lien dangereux', async () => {
    localStorage.clear();
    const s = new storage.StorageStore();
    await s.init();
    await s.importBackup(JSON.stringify({
      items: [{ id: 'x', title: 'Piège', url: 'javascript:alert(1)', poster: 'javascript:alert(2)', subtitles: [{ label: 'a', url: 'javascript:alert(3)' }] }],
      settings: { serverToken: 'volé', theme: 'oled' }
    }));
    const x = s.items.find((i) => i.id === 'x');
    assert.equal(x.url, '');
    assert.equal(x.poster, '');
    assert.equal(x.subtitles.length, 0);
    assert.equal(s.settings.theme, 'oled');
    assert.notEqual(s.settings.serverToken, 'volé');
    assert.ok(!s.exportBackup().includes('"serverToken": "volé"'));
  });
});
