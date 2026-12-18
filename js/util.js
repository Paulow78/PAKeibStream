/* ==========================================================================
   Keibstream — Utilitaires partagés : échappement, URL sûres, sous-titres
   ========================================================================== */

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

/** Échappe un texte pour l'insérer dans du HTML (contenu ou attribut). */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"'`]/g, (c) => ESC_MAP[c]);
}

/**
 * Renvoie l'URL si son schéma est sûr, sinon une chaîne vide.
 * Autorisés : http(s), blob, chemins relatifs ; data:image/ seulement si allowDataImage.
 * Refusés : javascript:, data:text/html, vbscript:, file:…
 */
export function safeUrl(value, { allowDataImage = false, allowBlob = true } = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  // Caractères de contrôle utilisés pour masquer « javascript: »
  const compact = raw.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '');
  const scheme = compact.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!scheme) {
    // Chemin relatif ou absolu sur le même site
    return /^(\/\/)/.test(compact) ? 'https:' + compact : raw;
  }
  const s = scheme[1].toLowerCase();
  if (s === 'http' || s === 'https') return raw;
  if (s === 'blob' && allowBlob) return raw;
  if (s === 'data' && allowDataImage && /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(compact)) return raw;
  return '';
}

/** URL d'image affichable (http, blob, data:image, relative). */
export function safeImageUrl(value) {
  return safeUrl(value, { allowDataImage: true });
}

/** Hachage court et stable (FNV-1a 32 bits) pour fabriquer des identifiants. */
export function hashString(input) {
  let h = 0x811c9dc5;
  const s = String(input ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Décode un fichier de sous-titres : BOM UTF-16, UTF-8 strict, sinon Windows-1252
 * (fichiers .srt français enregistrés en « ANSI » : accents corrects).
 */
export function decodeTextBuffer(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Convertit un texte SRT (ou VTT déjà valide) en WebVTT. */
export function srtToVtt(text) {
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^WEBVTT/.test(src.trimStart())) return src.trimStart();
  const body = src
    .replace(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/g, (_, h, m, s, ms) => `${h.padStart(2, '0')}:${m}:${s}.${ms.padEnd(3, '0')}`)
    .replace(/\{\\an?\d+\}/g, '')
    .replace(/<\/?font[^>]*>/gi, '');
  return 'WEBVTT\n\n' + body.trim() + '\n';
}

/** Lit un fichier de sous-titres (File/Blob) et renvoie une URL blob WebVTT. */
export async function subtitleFileToVttUrl(file) {
  const text = decodeTextBuffer(await file.arrayBuffer());
  return URL.createObjectURL(new Blob([srtToVtt(text)], { type: 'text/vtt' }));
}

/** Petite temporisation regroupant les appels rapprochés. */
export function debounce(fn, delay = 300) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
  wrapped.flush = (...args) => {
    clearTimeout(timer);
    return fn(...args);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

/** Normalise un texte pour la recherche (sans accents, minuscules). */
export function normalizeSearch(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}
