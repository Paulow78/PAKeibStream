/* ==========================================================================
   Keibstream Server — Recursive NAS / Local Folder Media Scanner
   Supports Synology, QNAP, TrueNAS, Unraid, SMB/NFS mounts & local disks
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

function stableId(input) {
  return 'nas-' + crypto.createHash('sha1').update(String(input)).digest('hex').slice(0, 14);
}

function parseFilename(fileName) {
  const base = path.basename(fileName, path.extname(fileName));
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
  const tags = ['NAS'];
  if (/\b(2160p|4k|uhd)\b/i.test(clean)) { quality = '4K'; tags.push('4K'); }
  else if (/\b1080p\b/i.test(clean)) { quality = '1080p'; tags.push('1080p'); }
  else if (/\b720p\b/i.test(clean)) { quality = '720p'; tags.push('720p'); }
  if (/\b(hdr|hdr10|dv)\b/i.test(clean)) tags.push('HDR');
  if (/\b(x265|h265|hevc)\b/i.test(clean)) tags.push('HEVC');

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

function findAdjacentSubtitles(videoPath, itemId) {
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath));
  const subs = [];

  try {
    const entries = fs.readdirSync(dir);
    for (const entry of entries) {
      const ext = path.extname(entry).toLowerCase();
      if (!SUBTITLE_EXTS.has(ext)) continue;
      if (!entry.startsWith(base)) continue;

      const suffix = entry.slice(base.length, -ext.length).replace(/^[._-]+/, '');
      const lang = suffix.slice(0, 2).toLowerCase() || 'fr';
      const label = suffix ? suffix.toUpperCase() : 'Sous-titres';
      const index = subs.length;
      subs.push({
        label,
        lang,
        filePath: path.join(dir, entry),
        path: `/api/subtitles/${itemId}/${index}.vtt`
      });
    }
  } catch {
    // ignore read errors
  }
  return subs;
}

function findAdjacentPoster(videoPath) {
  const dir = path.dirname(videoPath);
  const base = path.basename(videoPath, path.extname(videoPath));
  const candidates = [];

  for (const ext of POSTER_EXTS) {
    candidates.push(path.join(dir, base + ext));
    candidates.push(path.join(dir, base + '-poster' + ext));
    candidates.push(path.join(dir, 'poster' + ext));
    candidates.push(path.join(dir, 'folder' + ext));
    candidates.push(path.join(dir, 'cover' + ext));
  }

  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

function walkDirectory(rootDir, maxDepth = 6, currentDepth = 0, out = []) {
  if (currentDepth > maxDepth) return out;
  let entries;
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '@eaDir' || entry.name === '#recycle') continue;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      walkDirectory(full, maxDepth, currentDepth + 1, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (VIDEO_EXTS.has(ext)) {
        out.push(full);
      }
    }
  }
  return out;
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

  for (const filePath of videoFiles) {
    let fstat;
    try { fstat = fs.statSync(filePath); } catch { continue; }
    const id = stableId(filePath);
    const meta = parseFilename(path.basename(filePath));
    const ext = path.extname(filePath).toLowerCase();
    const rel = path.relative(folderPath, filePath);
    const parentFolder = path.dirname(rel);
    const posterFile = findAdjacentPoster(filePath);
    const subtitles = findAdjacentSubtitles(filePath, id);

    items.push({
      id,
      title: meta.title,
      year: meta.year,
      season: meta.season,
      episode: meta.episode,
      quality: meta.quality,
      tags: [...meta.tags, ext.slice(1).toUpperCase()],
      category: meta.season ? 'Séries' : (parentFolder && parentFolder !== '.' ? parentFolder.split(path.sep)[0] : 'Autre'),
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
      synopsis: `Fichier NAS : ${rel} (${(fstat.size / (1024 * 1024)).toFixed(1)} Mo).`,
      addedAt: Math.floor(fstat.mtimeMs || Date.now())
    });
  }

  return items;
}

module.exports = {
  VIDEO_EXTS,
  stableId,
  parseFilename,
  scanNasSource
};
