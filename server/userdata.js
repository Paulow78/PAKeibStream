/* ==========================================================================
   Keibstream Server — Données utilisateur synchronisées entre appareils
   Profils, points de reprise, favoris et fiches modifiées.
   Fusion entrée par entrée : la modification la plus récente (updatedAt) gagne.
   ========================================================================== */

const fs = require('node:fs');
const path = require('node:path');

const MAX_BODY_ENTRIES = 50000;
const EDITABLE_FIELDS = ['title', 'year', 'category', 'synopsis', 'poster', 'backdrop', 'rating', 'tags', 'saga', 'quality'];

function emptyData() {
  return { profiles: {}, progress: {}, favorites: {}, edits: {}, updatedAt: 0 };
}

function isObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function ts(v) {
  const n = Number(v && v.updatedAt);
  return Number.isFinite(n) ? n : 0;
}

/** Fusionne deux maps { clé: { ..., updatedAt } } : la plus récente gagne. */
function mergeMap(target, incoming, sanitize) {
  let changed = false;
  if (!isObj(incoming)) return changed;
  for (const [key, value] of Object.entries(incoming)) {
    if (!isObj(value) || key.length > 200) continue;
    const clean = sanitize(value);
    if (!clean) continue;
    if (!target[key] || ts(clean) > ts(target[key])) {
      target[key] = clean;
      changed = true;
    }
  }
  return changed;
}

function sanitizeProfile(p) {
  const name = String(p.name || '').trim().slice(0, 40);
  if (!name && !p.deleted) return null;
  return {
    id: String(p.id || '').slice(0, 64),
    name,
    initials: String(p.initials || name.slice(0, 2)).slice(0, 3).toUpperCase(),
    color: /^#[0-9a-f]{3,8}$/i.test(p.color || '') ? p.color : '#E0A44B',
    kids: Boolean(p.kids),
    deleted: Boolean(p.deleted),
    updatedAt: ts(p) || Date.now()
  };
}

function sanitizeProgress(p) {
  const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
  return {
    currentTime: Math.floor(num(p.currentTime)),
    duration: Math.floor(num(p.duration)),
    percent: Math.min(100, Math.round(num(p.percent))),
    watched: Boolean(p.watched),
    updatedAt: ts(p) || Date.now()
  };
}

function sanitizeFavorite(f) {
  return { value: Boolean(f.value), updatedAt: ts(f) || Date.now() };
}

function sanitizeEdit(e) {
  const out = { updatedAt: ts(e) || Date.now() };
  for (const k of EDITABLE_FIELDS) {
    if (e[k] === undefined) continue;
    if (k === 'tags') out.tags = Array.isArray(e.tags) ? e.tags.slice(0, 20).map((t) => String(t).slice(0, 40)) : [];
    else if (k === 'year' || k === 'rating') out[k] = e[k] === null || e[k] === '' ? null : Number(e[k]) || null;
    else out[k] = String(e[k] ?? '').slice(0, k === 'synopsis' ? 4000 : 2000);
  }
  return out;
}

class UserDataStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'userdata.json');
    this.data = emptyData();
    this.saveTimer = null;
    this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const base = emptyData();
      for (const k of ['profiles', 'progress', 'favorites', 'edits']) {
        if (isObj(parsed[k])) base[k] = parsed[k];
      }
      base.updatedAt = Number(parsed.updatedAt) || 0;
      this.data = base;
    } catch {
      this.data = emptyData();
    }
  }

  saveSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 400);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file); // écriture atomique
    } catch (err) {
      console.error('[userdata] sauvegarde impossible :', err.message);
    }
  }

  get() {
    return this.data;
  }

  /**
   * Fusionne les données envoyées par un appareil et renvoie l'état complet.
   * Format : { profiles: {id: profile}, progress: {profileId: {mediaId: p}},
   *            favorites: {profileId: {mediaId: {value}}}, edits: {mediaId: {...}} }
   */
  merge(incoming) {
    if (!isObj(incoming)) throw new Error('Données invalides');
    let count = 0;
    const countEntries = (o) => (isObj(o) ? Object.values(o).reduce((n, v) => n + (isObj(v) ? Object.keys(v).length : 1), 0) : 0);
    count = countEntries(incoming.profiles) + countEntries(incoming.progress) + countEntries(incoming.favorites) + countEntries(incoming.edits);
    if (count > MAX_BODY_ENTRIES) throw new Error('Trop de données à synchroniser');

    let changed = mergeMap(this.data.profiles, incoming.profiles, sanitizeProfile);

    for (const bucket of ['progress', 'favorites']) {
      if (!isObj(incoming[bucket])) continue;
      for (const [profileId, entries] of Object.entries(incoming[bucket])) {
        if (profileId.length > 64) continue;
        if (!isObj(this.data[bucket][profileId])) this.data[bucket][profileId] = {};
        if (mergeMap(this.data[bucket][profileId], entries, bucket === 'progress' ? sanitizeProgress : sanitizeFavorite)) changed = true;
      }
    }
    if (mergeMap(this.data.edits, incoming.edits, sanitizeEdit)) changed = true;

    if (changed) {
      this.data.updatedAt = Date.now();
      this.saveSoon();
    }
    return this.data;
  }
}

module.exports = { UserDataStore, EDITABLE_FIELDS };
