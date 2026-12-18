/* ==========================================================================
   Keibstream Server — Scanner de dossiers NAS / locaux
   Synology, QNAP, TrueNAS, Unraid, partages SMB/NFS montés & disques locaux
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VIDEO_EXTS = new Set([
  '.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi',
  '.ts', '.m2ts', '.ogv', '.wmv', '.flv', '.mpg', '.mpeg'
]);

const SUBTITLE_EXTS = new Set(['.srt', '.vtt']);
const POSTER_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];
const IGNORED_DIRS = new Set(['@eaDir', '#recycle', '#snapshot', '$RECYCLE.BIN', 'System Volume Information', 'lost+found']);

// Marqueurs techniques à retirer du titre (le titre s'arrête au premier trouvé)
const TECH_TOKENS = /\b(2160p|1080p|1080i|720p|576p|480p|4k|uhd|bluray|blu-ray|bdrip|brrip|dvdrip|webrip|web-dl|webdl|web|hdtv|hdrip|remux|hdr|hdr10|hdr10plus|dv|dolby\s?vision|x264|x265|hevc|h264|h265|avc|10bit|multi|french|vff|vfq|vf2|vostfr|truefrench|subfrench|ac3|eac3|dts|truehd|atmos|aac|ddp5|proper|repack|extended|unrated|imax)\b/i;

function stableId(input) {
  return 'nas-' + crypto.createHash('sha1').update(String(input)).digest('hex').slice(0, 14);
}

/** basename compatible avec les chemins Windows (C:\Films\x.mkv) et POSIX. */
function crossBasename(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
}

/**
 * Analyse un nom de fichier vidéo.
 * "Dune.Part.Two.2024.2160p.UHD.HDR.x265.mkv" -> { title: "Dune Part Two", year: 2024, quality: "4K", ... }
 * "Blade.Runner.2049.2017.1080p.mkv"          -> { title: "Blade Runner 2049", year: 2017 }
 * "The.Office.S02E05.720p.mkv"                -> { title: "The Office", season: 2, episode: 5 }
 */
function parseFilename(fileName) {
  const name = crossBasename(fileName);
  const base = name.replace(/\.[a-z0-9]{2,4}$/i, '');
  const clean = base
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let season = null;
  let episode = null;
  let cutAt = clean.length;

  const epMatch = clean.match(/\bS(\d{1,2})\s?E(\d{1,3})(?:\s?-?\s?E?\d{1,3})?\b/i) || clean.match(/\b(\d{1,2})x(\d{2,3})\b/i);
  if (epMatch) {
    season = parseInt(epMatch[1], 10);
    episode = parseInt(epMatch[2], 10);
    cutAt = Math.min(cutAt, epMatch.index);
  }

  // Année : la dernière année plausible qui n'est pas en tête du titre ("2001 l'Odyssée…")
  let year = null;
  const yearRe = /(?:^|[\s(\[])((?:19|20)\d{2})(?=$|[\s)\]])/g;
  let m;
  const candidates = [];
  while ((m = yearRe.exec(clean)) !== null) {
    const idx = m.index + m[0].indexOf(m[1]);
    if (idx > 0) candidates.push({ value: parseInt(m[1], 10), index: idx });
  }
  const maxYear = new Date().getFullYear() + 2;
  const plausible = candidates.filter((c) => c.value >= 1900 && c.value <= maxYear && c.index < cutAt + 1);
  if (plausible.length) {
    const chosen = plausible[plausible.length - 1];
    year = chosen.value;
    cutAt = Math.min(cutAt, chosen.index);
  } else if (!epMatch && candidates.length) {
    // ex: "Show 2019 S01E01" déjà traité ; ici année après l'épisode : ignorée
  }

  const tech = clean.match(TECH_TOKENS);
  if (tech && tech.index > 0) cutAt = Math.min(cutAt, tech.index);

  let quality = 'HD';
  const tags = [];
  if (/\b(2160p|4k|uhd)\b/i.test(clean)) { quality = '4K'; tags.push('4K'); }
  else if (/\b1080[pi]\b/i.test(clean)) { quality = '1080p'; tags.push('1080p'); }
  else if (/\b720p\b/i.test(clean)) { quality = '720p'; tags.push('720p'); }
  else if (/\b(480p|576p|dvdrip)\b/i.test(clean)) { quality = 'SD'; tags.push('SD'); }
  if (/\b(hdr|hdr10|hdr10plus|dv|dolby\s?vision)\b/i.test(clean)) tags.push('HDR');
  if (/\b(x265|h265|hevc)\b/i.test(clean)) tags.push('HEVC');
  if (/\b(atmos|dts|truehd|ac3|eac3|ddp5)\b/i.test(clean)) tags.push('Surround');
  if (/\b(multi|vff|vfq|vf2|truefrench|french)\b/i.test(clean)) tags.push('VF');
  if (/\bvostfr\b/i.test(clean)) tags.push('VOSTFR');

  let title = clean.slice(0, cutAt)
    .replace(/^\s*[\[(][^\])]*[\])]\s*/, '') // [Team] en tête
    .replace(/[\[(][^\])]*[\])]/g, ' ')
    .replace(/\s+-\s*$/, '')
    .replace(/[\s\-–:([{]+$/, '')
    .replace(/^[\s\-–:]+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!title) {
    title = clean.replace(/[\[(][^\])]*[\])]/g, ' ').replace(/\s+/g, ' ').trim() || name;
  }

  return { title, year, season, episode, quality, tags };
}

/** Code langue à partir d'un suffixe de sous-titres : "fr", "french", "en.forced"… */
function detectLang(suffix) {
  const s = String(suffix || '').toLowerCase();
  const map = [
    ['fr', /\b(fr|fre|fra|french|francais|français|vf|vff)\b/],
    ['en', /\b(en|eng|english|anglais)\b/],
    ['es', /\b(es|spa|spanish|espanol|español)\b/],
    ['de', /\b(de|ger|deu|german|allemand)\b/],
    ['it', /\b(it|ita|italian|italien)\b/],
    ['pt', /\b(pt|por|portuguese)\b/],
    ['ja', /\b(ja|jpn|japanese)\b/]
  ];
  for (const [code, re] of map) if (re.test(s.replace(/[._-]+/g, ' '))) return code;
  return '';
}

const LANG_LABELS = { fr: 'Français', en: 'English', es: 'Español', de: 'Deutsch', it: 'Italiano', pt: 'Português', ja: '日本語' };

function findAdjacentSubtitles(videoPath, itemId, dirEntries) {
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath));
  const subs = [];
  const entries = dirEntries || safeReaddir(dir);

  for (const entry of entries) {
    const ext = path.extname(entry).toLowerCase();
    if (!SUBTITLE_EXTS.has(ext)) continue;
    if (!entry.toLowerCase().startsWith(base.toLowerCase())) continue;

    const suffix = entry.slice(base.length, -ext.length).replace(/^[._\s-]+/, '');
    const lang = detectLang(suffix) || 'fr';
    const forced = /forced/i.test(suffix);
    const sdh = /\b(sdh|cc|hi)\b/i.test(suffix.replace(/[._-]+/g, ' '));
    const label = [LANG_LABELS[lang] || lang.toUpperCase(), forced ? '(forcés)' : '', sdh ? '(SME)' : '']
      .filter(Boolean).join(' ');
    const index = subs.length;
    subs.push({
      label: label || 'Sous-titres',
      lang,
      forced,
      filePath: path.join(dir, entry),
      path: `/api/subtitles/${itemId}/${index}.vtt`
    });
  }
  // Pistes françaises non forcées d'abord
  subs.sort((a, b) => (a.forced - b.forced) || ((b.lang === 'fr') - (a.lang === 'fr')));
  subs.forEach((s, i) => { s.path = `/api/subtitles/${itemId}/${i}.vtt`; });
  return subs;
}

function findAdjacentPoster(videoPath, dirEntries) {
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath));
  const entries = new Set((dirEntries || safeReaddir(dir)).map((e) => e.toLowerCase()));
  const lookup = (name) => {
    if (entries.has(name.toLowerCase())) {
      const real = (dirEntries || safeReaddir(dir)).find((e) => e.toLowerCase() === name.toLowerCase());
      return path.join(dir, real);
    }
    return null;
  };

  for (const ext of POSTER_EXTS) {
    const found = lookup(base + ext) || lookup(base + '-poster' + ext);
    if (found) return found;
  }
  for (const ext of POSTER_EXTS) {
    const found = lookup('poster' + ext) || lookup('folder' + ext) || lookup('cover' + ext);
    if (found) return found;
  }
  return null;
}

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function walkDirectory(rootDir, maxDepth = 8, currentDepth = 0, out = [], seen = new Set()) {
  if (currentDepth > maxDepth) return out;
  let real;
  try { real = fs.realpathSync(rootDir); } catch { return out; }
  if (seen.has(real)) return out; // évite les boucles de liens symboliques
  seen.add(real);

  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(rootDir, entry.name);
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      try {
        const st = fs.statSync(full);
        isDir = st.isDirectory();
        isFile = st.isFile();
      } catch { continue; }
    }
    if (isDir) {
      walkDirectory(full, maxDepth, currentDepth + 1, out, seen);
    } else if (isFile && VIDEO_EXTS.has(path.extname(entry.name).toLowerCase())) {
      if (/\bsample\b/i.test(entry.name)) continue; // échantillons de release
      out.push(full);
    }
  }
  return out;
}

/** Nom de série déduit du dossier ("Séries/The Office/Saison 2/…") ou du fichier. */
function guessSeriesName(rel, parsedTitle) {
  // Le nom du fichier fait foi ("The.Office.S02E05" -> "The Office") ;
  // le dossier ne sert que si le fichier ne porte pas de titre ("S02E05.mkv").
  if (parsedTitle && parsedTitle.length >= 2 && !/^(s\d+\s*e\d+|episode|épisode|ep)$/i.test(parsedTitle)) {
    return parsedTitle;
  }
  const parts = rel.split(/[\\/]/).slice(0, -1);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    if (/^(saison|season|s)\s*\d+$/i.test(p.trim())) continue;
    if (/^(s[ée]ries?|tv|shows?|tv shows)$/i.test(p.trim())) break;
    const parsed = parseFilename(p + '.mkv');
    if (parsed.title) return parsed.title;
  }
  return parsedTitle;
}

function scanNasSource(source) {
  const folderPath = path.resolve(source.path);
  if (!fs.existsSync(folderPath)) {
    throw new Error(`Dossier introuvable sur le serveur : ${folderPath}`);
  }
  const stat = fs.statSync(folderPath);
  if (!stat.isDirectory()) {
    throw new Error(`Le chemin indiqué n’est pas un dossier : ${folderPath}`);
  }

  const videoFiles = walkDirectory(folderPath);
  const items = [];
  const dirCache = new Map();

  for (const filePath of videoFiles) {
    let fstat;
    try { fstat = fs.statSync(filePath); } catch { continue; }
    const dir = path.dirname(filePath);
    if (!dirCache.has(dir)) dirCache.set(dir, safeReaddir(dir));
    const dirEntries = dirCache.get(dir);

    const id = stableId(filePath);
    const meta = parseFilename(path.basename(filePath));
    const ext = path.extname(filePath).toLowerCase();
    const rel = path.relative(folderPath, filePath);
    const parentFolder = path.dirname(rel);
    const posterFile = findAdjacentPoster(filePath, dirEntries);
    const subtitles = findAdjacentSubtitles(filePath, id, dirEntries);
    const isEpisode = meta.season !== null && meta.episode !== null;
    const series = isEpisode ? guessSeriesName(rel, meta.title) : '';

    // Dossier de premier niveau comme catégorie (ex: "Films", "Animation") sauf pour les séries
    const topFolder = parentFolder && parentFolder !== '.' ? parentFolder.split(path.sep)[0] : '';

    items.push({
      id,
      title: isEpisode ? `${series} — S${String(meta.season).padStart(2, '0')}E${String(meta.episode).padStart(2, '0')}` : meta.title,
      year: meta.year,
      season: meta.season,
      episode: meta.episode,
      series,
      quality: meta.quality,
      tags: [...meta.tags, ext.slice(1).toUpperCase()],
      category: isEpisode ? 'Séries' : (topFolder || 'Films'),
      sourceType: 'nas',
      sourceId: source.id,
      sourceName: source.name,
      filePath,
      fileSize: fstat.size,
      ext,
      streamPath: `/api/stream/${id}`,
      transcodePath: `/api/transcode/${id}/stream.mp4`,
      posterFile,
      posterPath: posterFile ? `/api/poster/${id}` : '',
      subtitles,
      synopsis: '',
      fileName: rel,
      addedAt: Math.floor(fstat.mtimeMs || Date.now())
    });
  }

  return items;
}

module.exports = {
  VIDEO_EXTS,
  stableId,
  crossBasename,
  parseFilename,
  detectLang,
  scanNasSource
};
