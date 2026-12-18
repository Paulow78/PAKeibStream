/* ==========================================================================
   Keibstream — Stockage local (IndexedDB + localStorage de secours)
   Profils, reprises, favoris, fiches modifiées, migration des versions 1 à 3
   ========================================================================== */

import { DEFAULT_CATALOG, DEFAULT_PROFILES, DEFAULT_SETTINGS, RETIRED_DEMO_IDS, REMOVED_ASSET_PREFIX } from './config.js';
import { safeUrl } from './util.js';

const DB_NAME = 'KeibstreamCinemaDB';
const DB_VERSION = 1;
const LS_PREFIX = 'keibstream_v3_'; // conservé : les données de la v3 sont reprises telles quelles

// Champs qu'un utilisateur peut modifier ; ils ne sont jamais écrasés par une synchronisation
export const EDITABLE_FIELDS = ['title', 'year', 'category', 'synopsis', 'poster', 'backdrop', 'rating', 'tags', 'saga', 'quality'];
// Sources dont les éléments viennent du serveur compagnon
export const SERVER_SOURCE_TYPES = ['nas', 'webdav'];

function openIDB() {
  return new Promise((resolve) => {
    if (!('indexedDB' in window)) return resolve(null);
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function makeInitials(name) {
  return String(name || '').trim().split(/\s+/).map((w) => w[0] || '').join('').slice(0, 2).toUpperCase() || 'U';
}

export class StorageStore {
  constructor() {
    this.db = null;
    this.items = [];
    this.sources = [];
    this.profiles = DEFAULT_PROFILES.map((p) => ({ ...p }));
    this.progress = {}; // { [profileId]: { [mediaId]: { currentTime, duration, percent, watched, updatedAt } } }
    this.favoriteStamps = {}; // { [mediaId]: updatedAt } — pour la synchronisation des favoris
    this.settings = { ...DEFAULT_SETTINGS };
    this.localFileMap = new Map(); // mediaId -> { file, objectUrl } (session en cours uniquement)
    this.listeners = new Set();
    this.dirty = new Set(); // éléments à envoyer au serveur
    this.emitQueued = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Les événements sont regroupés (une seule mise à jour d'écran par tâche). */
  emit(event = 'change') {
    this.emitQueued.add(event);
    if (this.emitQueued.size > 1) return;
    queueMicrotask(() => {
      const events = [...this.emitQueued];
      this.emitQueued.clear();
      for (const fn of this.listeners) {
        try { fn(events); } catch (err) { console.error('[stockage]', err); }
      }
    });
  }

  async init() {
    this.db = await openIDB();

    const savedSettings = await this.readKey('settings');
    if (savedSettings) this.settings = { ...DEFAULT_SETTINGS, ...savedSettings };

    const savedProfiles = await this.readKey('profiles');
    if (Array.isArray(savedProfiles) && savedProfiles.length) this.profiles = savedProfiles;

    const savedProgress = await this.readKey('progress');
    if (savedProgress && typeof savedProgress === 'object') this.progress = savedProgress;

    const savedFav = await this.readKey('favoriteStamps');
    if (savedFav && typeof savedFav === 'object') this.favoriteStamps = savedFav;

    const savedSources = await this.readKey('sources');
    if (Array.isArray(savedSources)) this.sources = savedSources;

    const savedItems = await this.readKey('items');
    if (Array.isArray(savedItems) && savedItems.length) {
      this.items = savedItems;
      if (this.upgradeItems()) await this.writeKey('items', this.items);
    } else {
      this.items = this.migrateLegacyCatalog();
      await this.writeKey('items', this.items);
    }

    if (!this.profiles.some((p) => p.id === this.settings.activeProfileId && !p.deleted)) {
      this.settings.activeProfileId = (this.visibleProfiles()[0] || DEFAULT_PROFILES[0]).id;
    }
    this.emit('init');
  }

  /** Mise à niveau des données v3 : démos mortes remplacées, champs manquants ajoutés. */
  upgradeItems() {
    let changed = false;
    const hadRetired = this.items.some((i) => RETIRED_DEMO_IDS.includes(i.id));
    if (hadRetired) {
      this.items = this.items.filter((i) => !RETIRED_DEMO_IDS.includes(i.id));
      changed = true;
    }
    if (!this.items.some((i) => i.id === 'ks-demo')) {
      const demo = DEFAULT_CATALOG.find((i) => i.id === 'ks-demo');
      if (demo && (hadRetired || !this.settings.demoAdded)) {
        this.items.push({ ...demo });
        changed = true;
      }
    }
    if (!this.settings.demoAdded) {
      this.settings.demoAdded = true;
      this.writeKey('settings', this.settings);
    }
    for (const item of this.items) {
      if (!Array.isArray(item.tags)) { item.tags = []; changed = true; }
      if (!item.userEdited && item.edited) { item.userEdited = item.edited; changed = true; }
      // Affiches de l'ancien catalogue d'exemple retirées du dépôt : une affiche générée les remplace
      for (const field of ['poster', 'backdrop']) {
        if (typeof item[field] === 'string' && item[field].startsWith(REMOVED_ASSET_PREFIX)) { item[field] = ''; changed = true; }
      }
      // Démo : nouveau fond sans texte (l'ancien répétait le titre)
      if (item.id === 'ks-demo' && item.backdrop === 'assets/demo/keibstream-demo.jpg') {
        item.backdrop = DEFAULT_CATALOG.find((i) => i.id === 'ks-demo').backdrop;
        changed = true;
      }
    }
    return changed;
  }

  migrateLegacyCatalog() {
    const base = DEFAULT_CATALOG.map((x) => ({ ...x, tags: [...(x.tags || [])] }));
    this.settings.demoAdded = true;
    try {
      const legacyRaw = localStorage.getItem('keib_diamond');
      if (!legacyRaw) return base;
      const legacy = JSON.parse(legacyRaw);
      if (!Array.isArray(legacy)) return base;

      const existingUrls = new Set(base.map((b) => b.url));
      for (const old of legacy) {
        if (!old || !old.u || old.type === 'local' || existingUrls.has(old.u)) continue;
        const isHttp = /^https?:\/\//i.test(old.u);
        base.unshift({
          id: `legacy-${old.id || Math.random().toString(36).slice(2, 10)}`,
          title: String(old.t || 'Sans titre'),
          year: null,
          duration: 0,
          category: old.category || 'Autre',
          tags: ['Migré'],
          quality: 'HD',
          sourceType: isHttp ? 'direct' : 'drive',
          url: old.u,
          streamUrl: isHttp ? old.u : '',
          poster: old.i && /^https?:\/\//i.test(old.i) ? old.i : '',
          backdrop: '',
          synopsis: 'Importé automatiquement depuis votre ancienne bibliothèque Keibstream.',
          favorite: Boolean(old.favorite),
          addedAt: old.addedDate || Date.now()
        });
      }
    } catch {
      // ancienne bibliothèque illisible : ignorée
    }
    return base;
  }

  async readKey(key) {
    if (this.db) {
      try {
        const val = await new Promise((resolve, reject) => {
          const tx = this.db.transaction('kv', 'readonly');
          const req = tx.objectStore('kv').get(key);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        if (val !== undefined) return val;
      } catch { /* repli sur localStorage */ }
    }
    try {
      const raw = localStorage.getItem(LS_PREFIX + key);
      return raw ? JSON.parse(raw) : undefined;
    } catch {
      return undefined;
    }
  }

  async writeKey(key, value) {
    if (this.db) {
      try {
        await new Promise((resolve, reject) => {
          const tx = this.db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(value, key);
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
        // Copie de secours légère (les gros catalogues restent dans IndexedDB)
        try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); } catch { /* quota */ }
        return;
      } catch { /* repli sur localStorage */ }
    }
    try {
      localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
    } catch (err) {
      console.warn('[stockage] espace insuffisant pour', key, err);
    }
  }

  async saveDirectoryHandle(id, handle) {
    if (!this.db) return false;
    try {
      await new Promise((resolve, reject) => {
        const tx = this.db.transaction('handles', 'readwrite');
        tx.objectStore('handles').put(handle, id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      return true;
    } catch {
      return false;
    }
  }

  async getDirectoryHandle(id) {
    if (!this.db) return null;
    try {
      return await new Promise((resolve, reject) => {
        const tx = this.db.transaction('handles', 'readonly');
        const req = tx.objectStore('handles').get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return null;
    }
  }

  /* ---------------- Profils ---------------- */

  visibleProfiles() {
    return this.profiles.filter((p) => !p.deleted);
  }

  getActiveProfile() {
    return this.visibleProfiles().find((p) => p.id === this.settings.activeProfileId) || this.visibleProfiles()[0] || DEFAULT_PROFILES[0];
  }

  get activeProfileId() {
    return this.getActiveProfile().id;
  }

  async setActiveProfile(profileId) {
    this.settings.activeProfileId = profileId;
    await this.writeKey('settings', this.settings);
    this.emit('profile');
  }

  async addProfile(name, color, kids = false) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return null;
    const profile = {
      id: 'prof-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: clean,
      initials: makeInitials(clean),
      color: color || '#E0A44B',
      kids: Boolean(kids),
      updatedAt: Date.now()
    };
    this.profiles.push(profile);
    await this.writeKey('profiles', this.profiles);
    this.markDirty('profiles');
    this.emit('profile');
    return profile;
  }

  async updateProfile(id, patch) {
    const p = this.profiles.find((x) => x.id === id);
    if (!p) return null;
    if (patch.name !== undefined) {
      p.name = String(patch.name).trim().slice(0, 40) || p.name;
      p.initials = makeInitials(p.name);
    }
    if (patch.color) p.color = patch.color;
    if (patch.kids !== undefined) p.kids = Boolean(patch.kids);
    p.updatedAt = Date.now();
    await this.writeKey('profiles', this.profiles);
    this.markDirty('profiles');
    this.emit('profile');
    return p;
  }

  async deleteProfile(id) {
    if (this.visibleProfiles().length <= 1) throw new Error('Il faut garder au moins un profil');
    const p = this.profiles.find((x) => x.id === id);
    if (!p) return;
    p.deleted = true; // conservé comme « supprimé » pour que la suppression se synchronise
    p.updatedAt = Date.now();
    if (this.settings.activeProfileId === id) this.settings.activeProfileId = this.visibleProfiles()[0].id;
    await Promise.all([this.writeKey('profiles', this.profiles), this.writeKey('settings', this.settings)]);
    this.markDirty('profiles');
    this.emit('profile');
  }

  async updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    await this.writeKey('settings', this.settings);
    this.emit('settings');
  }

  /* ---------------- Reprise de lecture ---------------- */

  getProgress(mediaId, profileId = this.activeProfileId) {
    return (this.progress[profileId] && this.progress[profileId][mediaId]) || {
      currentTime: 0,
      duration: 0,
      percent: 0,
      watched: false,
      updatedAt: 0
    };
  }

  async setProgress(mediaId, { currentTime = 0, duration = 0, watched } = {}) {
    const pid = this.activeProfileId;
    if (!this.progress[pid]) this.progress[pid] = {};
    const prev = this.progress[pid][mediaId] || {};
    const dur = duration || prev.duration || 0;
    const percent = dur > 0 ? Math.min(100, Math.round((currentTime / dur) * 100)) : (watched ? 100 : prev.percent || 0);
    // Vu quand il reste moins de 3 % ou moins de 2 minutes (générique)
    const nearEnd = dur > 0 && (percent >= 97 || (dur > 600 && dur - currentTime < 120));
    const isWatched = watched !== undefined ? watched : (nearEnd || Boolean(prev.watched && percent >= 90));

    this.progress[pid][mediaId] = {
      currentTime: isWatched ? 0 : Math.floor(currentTime),
      duration: Math.floor(dur),
      percent: isWatched ? 100 : percent,
      watched: isWatched,
      updatedAt: Date.now()
    };

    await this.writeKey('progress', this.progress);
    this.markDirty('progress');
    this.emit('progress');
  }

  getContinueWatching() {
    const map = this.progress[this.activeProfileId] || {};
    const byId = new Map(this.items.map((i) => [i.id, i]));
    return Object.entries(map)
      .filter(([id, prog]) => byId.has(id) && prog && !prog.watched && prog.percent >= 1 && prog.percent < 97)
      .map(([id, prog]) => ({ item: byId.get(id), prog }))
      .sort((a, b) => (b.prog.updatedAt || 0) - (a.prog.updatedAt || 0));
  }

  /* ---------------- Catalogue ---------------- */

  normalizeItem(item) {
    return {
      id: item.id || 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      title: String(item.title || 'Sans titre'),
      year: Number(item.year) || null,
      duration: Number(item.duration) || 0,
      category: item.category || 'Autre',
      tags: Array.isArray(item.tags) ? item.tags : [],
      saga: item.saga || '',
      series: item.series || '',
      season: item.season ?? null,
      episode: item.episode ?? null,
      quality: item.quality || 'HD',
      rating: item.rating ?? null,
      sourceType: item.sourceType || 'direct',
      sourceId: item.sourceId || null,
      sourceName: item.sourceName || '',
      // Liens filtrés : une sauvegarde ou une source piégée ne peut pas injecter javascript: ou data:text/html
      url: safeUrl(item.url),
      streamUrl: safeUrl(item.streamUrl),
      transcodeUrl: safeUrl(item.transcodeUrl),
      fallbackUrl: safeUrl(item.fallbackUrl),
      subtitles: Array.isArray(item.subtitles)
        ? item.subtitles
          .filter((t) => t && typeof t === 'object')
          .map((t) => ({ ...t, url: safeUrl(t.url) }))
          .filter((t) => t.url)
        : [],
      poster: safeUrl(item.poster, { allowDataImage: true }),
      backdrop: safeUrl(item.backdrop, { allowDataImage: true }),
      synopsis: item.synopsis || '',
      favorite: Boolean(item.favorite),
      featured: Boolean(item.featured),
      fileSize: item.fileSize || 0,
      fileName: item.fileName || '',
      addedAt: item.addedAt || Date.now(),
      userEdited: item.userEdited || {}
    };
  }

  async addItem(item) {
    const normalized = this.normalizeItem(item);
    const idx = this.items.findIndex((x) => x.id === normalized.id);
    if (idx >= 0) this.items[idx] = { ...this.items[idx], ...normalized };
    else this.items.unshift(normalized);
    await this.writeKey('items', this.items);
    this.emit('items');
    return normalized;
  }

  /**
   * Ajoute ou met à jour des éléments issus d'une source (NAS, IPTV, Jellyfin…).
   * Les favoris et les champs modifiés à la main sont conservés.
   * @param {string|null} replaceSourceId supprime d'abord les éléments de cette source absents de la nouvelle liste
   */
  async upsertMany(newItems, replaceSourceId = null) {
    const incomingIds = new Set(newItems.map((r) => r.id));
    if (replaceSourceId) {
      this.items = this.items.filter((i) => i.sourceId !== replaceSourceId || incomingIds.has(i.id));
    }
    const existing = new Map(this.items.map((i) => [i.id, i]));
    for (const raw of newItems) {
      const id = raw.id || 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const prev = existing.get(id);
      const merged = { ...(prev || {}), ...raw, id };
      if (prev) {
        merged.favorite = prev.favorite;
        merged.addedAt = prev.addedAt || raw.addedAt || Date.now();
        merged.userEdited = prev.userEdited || {};
        for (const field of Object.keys(merged.userEdited)) {
          if (field in prev) merged[field] = prev[field];
        }
        // Une durée connue (lecture précédente) n'est pas effacée par une source qui l'ignore
        if (!raw.duration && prev.duration) merged.duration = prev.duration;
      } else {
        merged.favorite = Boolean(raw.favorite);
        merged.addedAt = raw.addedAt || Date.now();
        merged.userEdited = {};
      }
      existing.set(id, this.normalizeItem(merged));
    }
    this.items = Array.from(existing.values());
    await this.writeKey('items', this.items);
    this.emit('items');
  }

  /**
   * Remplace l'ensemble des éléments du serveur compagnon (les vidéos supprimées
   * du NAS disparaissent), en gardant favoris et modifications.
   */
  async replaceServerItems(serverItems) {
    const ids = new Set(serverItems.map((i) => i.id));
    this.items = this.items.filter((i) => !SERVER_SOURCE_TYPES.includes(i.sourceType) || ids.has(i.id));
    await this.upsertMany(serverItems);
  }

  /** Modification manuelle d'une fiche : les champs touchés sont protégés des synchronisations. */
  async updateItem(id, patch, { userEdit = true } = {}) {
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const item = { ...this.items[idx], ...patch };
    if (userEdit) {
      item.userEdited = { ...(this.items[idx].userEdited || {}) };
      for (const k of Object.keys(patch)) {
        if (EDITABLE_FIELDS.includes(k)) item.userEdited[k] = Date.now();
      }
      this.markDirty('edits');
    }
    this.items[idx] = item;
    await this.writeKey('items', this.items);
    this.emit('items');
    return item;
  }

  async toggleFavorite(id) {
    const item = this.items.find((x) => x.id === id);
    if (!item) return false;
    item.favorite = !item.favorite;
    this.favoriteStamps[id] = Date.now();
    await Promise.all([this.writeKey('items', this.items), this.writeKey('favoriteStamps', this.favoriteStamps)]);
    this.markDirty('favorites');
    this.emit('items');
    return item.favorite;
  }

  async deleteItem(id) {
    const entry = this.localFileMap.get(id);
    if (entry && entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
    this.items = this.items.filter((x) => x.id !== id);
    this.localFileMap.delete(id);
    await this.writeKey('items', this.items);
    this.emit('items');
  }

  async addSource(source) {
    const entry = {
      id: source.id || 'src-' + Date.now().toString(36),
      name: source.name || 'Source média',
      type: source.type, // nas-folder | webdav | jellyfin | plex | iptv | local-folder
      config: source.config || {},
      itemCount: source.itemCount || 0,
      lastScan: source.lastScan || Date.now(),
      server: Boolean(source.server)
    };
    const idx = this.sources.findIndex((s) => s.id === entry.id);
    if (idx >= 0) this.sources[idx] = entry;
    else this.sources.unshift(entry);
    await this.writeKey('sources', this.sources);
    this.emit('sources');
    return entry;
  }

  /** Remplace la liste des sources gérées par le serveur compagnon. */
  async setServerSources(serverSources) {
    const local = this.sources.filter((s) => !s.server);
    const mapped = serverSources.map((s) => ({
      id: s.id,
      name: s.name,
      type: s.type,
      config: { path: s.path || '', url: s.url || '' },
      itemCount: s.itemCount || 0,
      lastScan: s.lastScan || 0,
      error: s.error || '',
      server: true
    }));
    this.sources = [...mapped, ...local];
    await this.writeKey('sources', this.sources);
    this.emit('sources');
  }

  async removeSource(sourceId, deleteItems = true) {
    this.sources = this.sources.filter((s) => s.id !== sourceId);
    await this.writeKey('sources', this.sources);
    if (deleteItems) {
      for (const i of this.items) {
        if (i.sourceId === sourceId) {
          const entry = this.localFileMap.get(i.id);
          if (entry && entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
          this.localFileMap.delete(i.id);
        }
      }
      this.items = this.items.filter((i) => i.sourceId !== sourceId);
      await this.writeKey('items', this.items);
    }
    this.emit('sources');
    this.emit('items');
  }

  /* ---------------- Synchronisation avec le serveur ---------------- */

  markDirty(kind) {
    this.dirty.add(kind);
    this.emit('dirty');
  }

  /** Données à envoyer au serveur (format de /api/userdata). */
  buildSyncPayload() {
    const profiles = {};
    for (const p of this.profiles) profiles[p.id] = { ...p, updatedAt: p.updatedAt || 1 };
    const favorites = { '*': {} };
    for (const item of this.items) {
      if (this.favoriteStamps[item.id] || item.favorite) {
        favorites['*'][item.id] = { value: Boolean(item.favorite), updatedAt: this.favoriteStamps[item.id] || 1 };
      }
    }
    const edits = {};
    for (const item of this.items) {
      const fields = Object.keys(item.userEdited || {});
      if (!fields.length || !SERVER_SOURCE_TYPES.includes(item.sourceType)) continue;
      const e = { updatedAt: Math.max(...fields.map((f) => item.userEdited[f])) };
      for (const f of fields) {
        const v = item[f];
        // Les images intégrées (data:) restent sur l'appareil : le serveur tronque les champs trop longs
        if (typeof v === 'string' && (v.startsWith('data:') || v.length > 1800)) continue;
        e[f] = v;
      }
      edits[item.id] = e;
    }
    return { profiles, progress: this.progress, favorites, edits };
  }

  /** Applique les données fusionnées renvoyées par le serveur. */
  async applySyncData(data) {
    if (!data || typeof data !== 'object') return;
    let changed = false;

    if (data.profiles && typeof data.profiles === 'object') {
      const byId = new Map(this.profiles.map((p) => [p.id, p]));
      for (const [id, remote] of Object.entries(data.profiles)) {
        const local = byId.get(id);
        if (!local || (remote.updatedAt || 0) > (local.updatedAt || 0)) {
          byId.set(id, { ...local, ...remote, id });
          changed = true;
        }
      }
      this.profiles = [...byId.values()];
      if (!this.visibleProfiles().length) this.profiles.push({ ...DEFAULT_PROFILES[0], updatedAt: Date.now() });
    }

    if (data.progress && typeof data.progress === 'object') {
      for (const [pid, entries] of Object.entries(data.progress)) {
        if (!this.progress[pid]) this.progress[pid] = {};
        for (const [mid, remote] of Object.entries(entries || {})) {
          const local = this.progress[pid][mid];
          if (!local || (remote.updatedAt || 0) > (local.updatedAt || 0)) {
            this.progress[pid][mid] = remote;
            changed = true;
          }
        }
      }
    }

    const favs = data.favorites && data.favorites['*'];
    if (favs) {
      for (const item of this.items) {
        const remote = favs[item.id];
        if (remote && (remote.updatedAt || 0) > (this.favoriteStamps[item.id] || 0)) {
          item.favorite = Boolean(remote.value);
          this.favoriteStamps[item.id] = remote.updatedAt;
          changed = true;
        }
      }
    }

    if (data.edits && typeof data.edits === 'object') {
      for (const item of this.items) {
        const remote = data.edits[item.id];
        if (!remote) continue;
        const localStamp = Math.max(0, ...Object.values(item.userEdited || {}));
        if ((remote.updatedAt || 0) > localStamp) {
          item.userEdited = { ...(item.userEdited || {}) };
          for (const f of EDITABLE_FIELDS) {
            if (remote[f] !== undefined) {
              item[f] = remote[f];
              item.userEdited[f] = remote.updatedAt;
            }
          }
          changed = true;
        }
      }
    }

    if (!this.visibleProfiles().some((p) => p.id === this.settings.activeProfileId)) {
      this.settings.activeProfileId = this.visibleProfiles()[0].id;
      changed = true;
    }

    if (changed) {
      await Promise.all([
        this.writeKey('profiles', this.profiles),
        this.writeKey('progress', this.progress),
        this.writeKey('favoriteStamps', this.favoriteStamps),
        this.writeKey('items', this.items),
        this.writeKey('settings', this.settings)
      ]);
      this.emit('items');
      this.emit('profile');
    }
  }

  /* ---------------- Sauvegarde / restauration ---------------- */

  exportBackup() {
    return JSON.stringify({
      app: 'Keibstream',
      version: 4,
      exportedAt: new Date().toISOString(),
      items: this.items.filter((i) => i.sourceType !== 'local-file'),
      sources: this.sources.filter((s) => s.type !== 'local-folder'),
      profiles: this.profiles,
      progress: this.progress,
      favoriteStamps: this.favoriteStamps,
      // Le jeton de session n'est jamais exporté
      settings: { ...this.settings, serverToken: '' }
    }, null, 2);
  }

  async importBackup(jsonText) {
    let data;
    try {
      data = JSON.parse(jsonText);
    } catch {
      throw new Error('Ce fichier n’est pas une sauvegarde Keibstream (JSON illisible)');
    }
    if (!data || !Array.isArray(data.items)) {
      throw new Error('Format de sauvegarde Keibstream invalide');
    }
    // Les éléments sont nettoyés pour éviter qu'une sauvegarde piégée injecte des liens dangereux
    this.items = data.items.filter((i) => i && typeof i === 'object').map((i) => this.normalizeItem(i));
    if (Array.isArray(data.sources)) this.sources = data.sources.filter((s) => s && s.id && s.type);
    if (Array.isArray(data.profiles) && data.profiles.length) this.profiles = data.profiles.filter((p) => p && p.id && p.name);
    if (data.progress && typeof data.progress === 'object') this.progress = data.progress;
    if (data.favoriteStamps && typeof data.favoriteStamps === 'object') this.favoriteStamps = data.favoriteStamps;
    if (data.settings && typeof data.settings === 'object') {
      const { serverToken, ...rest } = data.settings;
      this.settings = { ...DEFAULT_SETTINGS, ...rest, serverToken: this.settings.serverToken };
    }
    if (!this.visibleProfiles().length) this.profiles = DEFAULT_PROFILES.map((p) => ({ ...p }));
    await Promise.all([
      this.writeKey('items', this.items),
      this.writeKey('sources', this.sources),
      this.writeKey('profiles', this.profiles),
      this.writeKey('progress', this.progress),
      this.writeKey('favoriteStamps', this.favoriteStamps),
      this.writeKey('settings', this.settings)
    ]);
    this.markDirty('all');
    this.emit('items');
    this.emit('sources');
    this.emit('settings');
    return this.items.length;
  }

  /** Remet l'application à zéro (le serveur compagnon et ses vidéos restent connectés). */
  async resetAll() {
    for (const entry of this.localFileMap.values()) {
      if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
    }
    const keepServer = { serverUrl: this.settings.serverUrl, serverToken: this.settings.serverToken };
    this.items = DEFAULT_CATALOG.map((x) => ({ ...x, tags: [...(x.tags || [])] }));
    this.sources = [];
    this.profiles = DEFAULT_PROFILES.map((p) => ({ ...p }));
    this.progress = {};
    this.favoriteStamps = {};
    this.settings = { ...DEFAULT_SETTINGS, ...keepServer, demoAdded: true };
    this.localFileMap.clear();
    await Promise.all([
      this.writeKey('items', this.items),
      this.writeKey('sources', this.sources),
      this.writeKey('profiles', this.profiles),
      this.writeKey('progress', this.progress),
      this.writeKey('favoriteStamps', this.favoriteStamps),
      this.writeKey('settings', this.settings)
    ]);
    this.emit('items');
    this.emit('sources');
    this.emit('settings');
  }

  getStorageStats() {
    const serialized = JSON.stringify({ items: this.items, sources: this.sources, progress: this.progress });
    const bytes = new Blob([serialized]).size;
    const progMap = this.progress[this.activeProfileId] || {};
    return {
      bytes,
      total: this.items.length,
      favorites: this.items.filter((i) => i.favorite).length,
      watched: Object.values(progMap).filter((p) => p.watched).length,
      categories: new Set(this.items.map((i) => i.category).filter(Boolean)).size,
      sources: this.sources.length
    };
  }
}

export const store = new StorageStore();
