/* ==========================================================================
   Keibstream Cinema OS — Dual Persistence Engine
   IndexedDB + LocalStorage + Legacy Migration + Multi-Profile + Server Sync
   ========================================================================== */

import { DEFAULT_CATALOG, DEFAULT_PROFILES, DEFAULT_SETTINGS } from './config.js';

const DB_NAME = 'KeibstreamCinemaDB';
const DB_VERSION = 1;
const LS_PREFIX = 'keibstream_v3_';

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
    } catch {
      resolve(null);
    }
  });
}

export class StorageStore {
  constructor() {
    this.db = null;
    this.items = [];
    this.sources = [];
    this.profiles = [...DEFAULT_PROFILES];
    this.progress = {}; // { [profileId]: { [mediaId]: { currentTime, duration, percent, watched, updatedAt } } }
    this.settings = { ...DEFAULT_SETTINGS };
    this.localFileMap = new Map(); // mediaId -> File / ObjectURL (session)
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event = 'change') {
    for (const fn of this.listeners) {
      try { fn(event); } catch (err) { console.error('[Store listener]', err); }
    }
  }

  async init() {
    this.db = await openIDB();

    const savedSettings = await this.readKey('settings');
    if (savedSettings) this.settings = { ...DEFAULT_SETTINGS, ...savedSettings };

    const savedProfiles = await this.readKey('profiles');
    if (Array.isArray(savedProfiles) && savedProfiles.length) {
      this.profiles = savedProfiles;
    }

    const savedProgress = await this.readKey('progress');
    if (savedProgress && typeof savedProgress === 'object') {
      this.progress = savedProgress;
    }

    const savedSources = await this.readKey('sources');
    if (Array.isArray(savedSources)) {
      this.sources = savedSources;
    }

    const savedItems = await this.readKey('items');
    if (Array.isArray(savedItems) && savedItems.length) {
      this.items = savedItems;
    } else {
      // Check legacy v1/v2 `keib_diamond` storage and migrate gracefully
      this.items = this.migrateLegacyCatalog();
      await this.writeKey('items', this.items);
    }

    this.emit('init');
  }

  migrateLegacyCatalog() {
    const base = DEFAULT_CATALOG.map((x) => ({ ...x }));
    try {
      const legacyRaw = localStorage.getItem('keib_diamond');
      if (!legacyRaw) return base;
      const legacy = JSON.parse(legacyRaw);
      if (!Array.isArray(legacy)) return base;

      const existingUrls = new Set(base.map((b) => b.url));
      for (const old of legacy) {
        if (!old || !old.u || old.type === 'local' || existingUrls.has(old.u)) continue;
        base.unshift({
          id: `legacy-${old.id || Date.now()}`,
          title: old.t || 'Sans titre',
          year: null,
          duration: 0,
          category: old.category || 'Autre',
          tags: ['Migré'],
          quality: 'HD',
          sourceType: old.u.startsWith('http') ? 'direct' : 'drive',
          url: old.u,
          poster: old.i && old.i.startsWith('http') ? old.i : '',
          backdrop: '',
          synopsis: 'Importé automatiquement depuis votre ancienne bibliothèque Keibstream.',
          favorite: Boolean(old.favorite),
          addedAt: old.addedDate || Date.now()
        });
      }
    } catch {
      // ignore corrupted legacy data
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
      } catch { /* fallback to localStorage */ }
    }
    try {
      const raw = localStorage.getItem(LS_PREFIX + key);
      return raw ? JSON.parse(raw) : undefined;
    } catch {
      return undefined;
    }
  }

  async writeKey(key, value) {
    try {
      localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
    } catch { /* quota exceeded on large catalog: rely on IndexedDB */ }

    if (this.db) {
      try {
        await new Promise((resolve, reject) => {
          const tx = this.db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(value, key);
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
        });
      } catch { /* ignore IDB error */ }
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

  getActiveProfile() {
    return this.profiles.find((p) => p.id === this.settings.activeProfileId) || this.profiles[0];
  }

  async setActiveProfile(profileId) {
    this.settings.activeProfileId = profileId;
    await this.writeKey('settings', this.settings);
    this.emit('profile');
  }

  async addProfile(name, color) {
    const clean = name.trim();
    if (!clean) return null;
    const initials = clean.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    const profile = {
      id: 'prof-' + Date.now().toString(36),
      name: clean,
      initials: initials || 'U',
      color: color || '#E0A44B',
      kids: false
    };
    this.profiles.push(profile);
    await this.writeKey('profiles', this.profiles);
    this.emit('profile');
    return profile;
  }

  async updateSettings(patch) {
    this.settings = { ...this.settings, ...patch };
    await this.writeKey('settings', this.settings);
    this.emit('settings');
  }

  getProgress(mediaId) {
    const pid = this.settings.activeProfileId || 'paulow';
    return (this.progress[pid] && this.progress[pid][mediaId]) || {
      currentTime: 0,
      duration: 0,
      percent: 0,
      watched: false,
      updatedAt: 0
    };
  }

  async setProgress(mediaId, { currentTime = 0, duration = 0, watched } = {}) {
    const pid = this.settings.activeProfileId || 'paulow';
    if (!this.progress[pid]) this.progress[pid] = {};
    const prev = this.progress[pid][mediaId] || {};
    const dur = duration || prev.duration || 0;
    const percent = dur > 0 ? Math.min(100, Math.round((currentTime / dur) * 100)) : (watched ? 100 : prev.percent || 0);
    const isWatched = watched !== undefined ? watched : percent >= 92;

    this.progress[pid][mediaId] = {
      currentTime: isWatched && percent >= 95 ? 0 : Math.floor(currentTime),
      duration: Math.floor(dur),
      percent: isWatched ? 100 : percent,
      watched: isWatched,
      updatedAt: Date.now()
    };

    await this.writeKey('progress', this.progress);
    this.emit('progress');
  }

  getContinueWatching() {
    const pid = this.settings.activeProfileId || 'paulow';
    const map = this.progress[pid] || {};
    return this.items
      .map((item) => ({ item, prog: map[item.id] }))
      .filter(({ prog }) => prog && prog.percent > 1 && prog.percent < 94)
      .sort((a, b) => (b.prog.updatedAt || 0) - (a.prog.updatedAt || 0));
  }

  async addItem(item) {
    const normalized = {
      id: item.id || 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      title: item.title || 'Sans titre',
      year: item.year || null,
      duration: item.duration || 0,
      category: item.category || 'Autre',
      tags: Array.isArray(item.tags) ? item.tags : [],
      saga: item.saga || '',
      season: item.season || null,
      episode: item.episode || null,
      quality: item.quality || 'HD',
      rating: item.rating || null,
      sourceType: item.sourceType || 'direct',
      sourceId: item.sourceId || null,
      url: item.url || '',
      streamUrl: item.streamUrl || '',
      transcodeUrl: item.transcodeUrl || '',
      subtitles: Array.isArray(item.subtitles) ? item.subtitles : [],
      poster: item.poster || '',
      backdrop: item.backdrop || '',
      synopsis: item.synopsis || '',
      favorite: Boolean(item.favorite),
      addedAt: item.addedAt || Date.now()
    };
    const idx = this.items.findIndex((x) => x.id === normalized.id);
    if (idx >= 0) this.items[idx] = { ...this.items[idx], ...normalized };
    else this.items.unshift(normalized);

    await this.writeKey('items', this.items);
    this.emit('items');
    return normalized;
  }

  async upsertMany(newItems, replaceSourceId = null) {
    if (replaceSourceId) {
      this.items = this.items.filter((i) => i.sourceId !== replaceSourceId);
    }
    const existingByKey = new Map(this.items.map((i) => [i.id, i]));
    for (const raw of newItems) {
      const id = raw.id || 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const prev = existingByKey.get(id);
      existingByKey.set(id, {
        ...prev,
        ...raw,
        id,
        favorite: prev ? prev.favorite : Boolean(raw.favorite),
        addedAt: (prev && prev.addedAt) || raw.addedAt || Date.now()
      });
    }
    this.items = Array.from(existingByKey.values());
    await this.writeKey('items', this.items);
    this.emit('items');
  }

  async updateItem(id, patch) {
    const idx = this.items.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    this.items[idx] = { ...this.items[idx], ...patch };
    await this.writeKey('items', this.items);
    this.emit('items');
    return this.items[idx];
  }

  async toggleFavorite(id) {
    const item = this.items.find((x) => x.id === id);
    if (!item) return false;
    item.favorite = !item.favorite;
    await this.writeKey('items', this.items);
    this.emit('items');
    return item.favorite;
  }

  async deleteItem(id) {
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
      lastScan: source.lastScan || Date.now()
    };
    const idx = this.sources.findIndex((s) => s.id === entry.id);
    if (idx >= 0) this.sources[idx] = entry;
    else this.sources.unshift(entry);
    await this.writeKey('sources', this.sources);
    this.emit('sources');
    return entry;
  }

  async removeSource(sourceId, deleteItems = true) {
    this.sources = this.sources.filter((s) => s.id !== sourceId);
    await this.writeKey('sources', this.sources);
    if (deleteItems) {
      this.items = this.items.filter((i) => i.sourceId !== sourceId);
      await this.writeKey('items', this.items);
    }
    this.emit('sources');
    this.emit('items');
  }

  exportBackup() {
    return JSON.stringify({
      app: 'Keibstream',
      version: '3.0.0',
      exportedAt: new Date().toISOString(),
      items: this.items.filter((i) => i.sourceType !== 'local-file'),
      sources: this.sources,
      profiles: this.profiles,
      progress: this.progress,
      settings: this.settings
    }, null, 2);
  }

  async importBackup(jsonText) {
    const data = JSON.parse(jsonText);
    if (!data || !Array.isArray(data.items)) {
      throw new Error('Format de sauvegarde Keibstream invalide');
    }
    this.items = data.items;
    if (Array.isArray(data.sources)) this.sources = data.sources;
    if (Array.isArray(data.profiles) && data.profiles.length) this.profiles = data.profiles;
    if (data.progress && typeof data.progress === 'object') this.progress = data.progress;
    if (data.settings && typeof data.settings === 'object') {
      this.settings = { ...DEFAULT_SETTINGS, ...data.settings };
    }
    await Promise.all([
      this.writeKey('items', this.items),
      this.writeKey('sources', this.sources),
      this.writeKey('profiles', this.profiles),
      this.writeKey('progress', this.progress),
      this.writeKey('settings', this.settings)
    ]);
    this.emit('items');
    this.emit('sources');
    this.emit('settings');
    return this.items.length;
  }

  async resetAll() {
    this.items = DEFAULT_CATALOG.map((x) => ({ ...x }));
    this.sources = [];
    this.profiles = [...DEFAULT_PROFILES];
    this.progress = {};
    this.settings = { ...DEFAULT_SETTINGS };
    this.localFileMap.clear();
    await Promise.all([
      this.writeKey('items', this.items),
      this.writeKey('sources', this.sources),
      this.writeKey('profiles', this.profiles),
      this.writeKey('progress', this.progress),
      this.writeKey('settings', this.settings)
    ]);
    this.emit('items');
    this.emit('sources');
    this.emit('settings');
  }

  getStorageStats() {
    const serialized = JSON.stringify({
      items: this.items,
      sources: this.sources,
      progress: this.progress
    });
    const bytes = new Blob([serialized]).size;
    const pid = this.settings.activeProfileId || 'paulow';
    const progMap = this.progress[pid] || {};
    const watchedCount = Object.values(progMap).filter((p) => p.watched).length;
    const favoritesCount = this.items.filter((i) => i.favorite).length;
    const categoriesCount = new Set(this.items.map((i) => i.category).filter(Boolean)).size;
    return {
      bytes,
      total: this.items.length,
      favorites: favoritesCount,
      watched: watchedCount,
      categories: categoriesCount,
      sources: this.sources.length
    };
  }
}

export const store = new StorageStore();
