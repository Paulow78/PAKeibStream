/* ==========================================================================
   Keibstream — Analyse des noms de fichiers vidéo (navigateur)
   Même logique que server/scanner.js (un test vérifie qu'elles concordent).
   ========================================================================== */

// Marqueurs techniques à retirer du titre (le titre s'arrête au premier trouvé)
const TECH_TOKENS = /\b(2160p|1080p|1080i|720p|576p|480p|4k|uhd|bluray|blu-ray|bdrip|brrip|dvdrip|webrip|web-dl|webdl|web|hdtv|hdrip|remux|hdr|hdr10|hdr10plus|dv|dolby\s?vision|x264|x265|hevc|h264|h265|avc|10bit|multi|french|vff|vfq|vf2|vostfr|truefrench|subfrench|ac3|eac3|dts|truehd|atmos|aac|ddp5|proper|repack|extended|unrated|imax)\b/i;

/** basename compatible avec les chemins Windows (C:\Films\x.mkv) et POSIX. */
export function crossBasename(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
}

/**
 * Analyse un nom de fichier vidéo.
 * "Dune.Part.Two.2024.2160p.UHD.HDR.x265.mkv" -> { title: "Dune Part Two", year: 2024, quality: "4K", ... }
 * "Blade.Runner.2049.2017.1080p.mkv"          -> { title: "Blade Runner 2049", year: 2017 }
 * "The.Office.S02E05.720p.mkv"                -> { title: "The Office", season: 2, episode: 5 }
 */
export function parseFilename(fileName) {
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
export function detectLang(suffix) {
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

export const parseMediaFilename = parseFilename;
