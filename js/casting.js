/* ==========================================================================
   Keibstream Cinema OS — Universal Multi-Platform TV & Casting Engine
   Supports 6 real protocols:
   1. DLNA / UPnP Smart TVs (via Companion Server SSDP + SOAP AVTransport)
   2. Apple AirPlay (Safari iOS / iPadOS / macOS native playback target)
   3. Google Cast / Chromecast (Remote Playback API + Cast Web Sender)
   4. Keibstream TV Receiver + Smartphone Remote (works on ANY Smart TV browser)
   5. Web Presentation API (wireless second screen / Miracast)
   6. External Players (VLC, Infuse, IINA, MX Player, Kodi, M3U Playlist)
   ========================================================================== */

import { companion, resolveStreamUrl, isNativeVideoItem, buildLibraryM3U } from './sources.js';
import { remoteHub } from './remote.js';
import { store } from './storage.js';

export class CastingEngine {
  constructor() {
    this.dlnaDevices = [];
    this.activeTarget = null; // { kind: 'dlna'|'tv-remote'|'airplay'|'chromecast', id, name, device? }
    this.listeners = new Set();
    this.capabilities = this.detectCapabilities();
  }

  detectCapabilities() {
    const testVideo = document.createElement('video');
    return {
      airplay: typeof window.WebKitPlaybackTargetAvailabilityEvent !== 'undefined' ||
               typeof testVideo.webkitShowPlaybackTargetPicker === 'function',
      remotePlayback: 'remote' in testVideo && typeof testVideo.remote.prompt === 'function',
      presentation: 'PresentationRequest' in window,
      pip: 'pictureInPictureEnabled' in document && document.pictureInPictureEnabled,
      mediaSession: 'mediaSession' in navigator,
      chromecastSdk: Boolean(window.cast && window.cast.framework)
    };
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) {
      try { fn(this.getStatus()); } catch { /* noop */ }
    }
  }

  getStatus() {
    return {
      activeTarget: this.activeTarget,
      dlnaDevices: this.dlnaDevices,
      capabilities: this.detectCapabilities(),
      remoteRole: remoteHub.role,
      remoteCode: remoteHub.code
    };
  }

  /* --- 1. TV DLNA / UPnP (via le serveur compagnon : découverte SSDP + AVTransport) --- */
  async loadDlnaDevices() {
    if (!companion.connected) return this.dlnaDevices;
    try {
      this.dlnaDevices = await companion.dlnaDevices();
      this.emit();
    } catch { /* serveur momentanément indisponible */ }
    return this.dlnaDevices;
  }

  async discoverDlnaDevices() {
    if (!companion.connected) {
      this.dlnaDevices = [];
      this.emit();
      return [];
    }
    this.dlnaDevices = await companion.dlnaDiscover();
    this.emit();
    return this.dlnaDevices;
  }

  /** Ajoute une TV à la main (adresse IP), quand la découverte automatique ne la voit pas. */
  async addDlnaDevice(location) {
    if (!companion.connected) throw new Error('Connectez le serveur Keibstream pour ajouter une TV DLNA.');
    const data = await companion.dlnaAdd(String(location || '').trim());
    this.dlnaDevices = data.devices || this.dlnaDevices;
    this.emit();
    return data.device;
  }

  async castToDlna(deviceId, item, { transcode = false } = {}) {
    if (!companion.connected) {
      throw new Error('Connectez le serveur Keibstream (Docker / NAS) pour diffuser en DLNA vers votre TV.');
    }
    const device = this.dlnaDevices.find((d) => d.id === deviceId);
    if (!device) throw new Error('Téléviseur DLNA introuvable : relancez la recherche');

    const payload = { deviceId: device.id, title: item.title };
    if (['nas', 'webdav'].includes(item.sourceType)) {
      // Le serveur fabrique lui-même une adresse signée joignable par la TV (IP du réseau local)
      payload.itemId = item.id;
      payload.transcode = Boolean(transcode);
    } else {
      const url = resolveStreamUrl(item);
      if (!/^https?:\/\//i.test(url)) {
        throw new Error('Ce média n’a pas d’adresse réseau lisible par une TV (fichier local du navigateur, Google Drive ou YouTube).');
      }
      payload.url = new URL(url, location.href).href;
    }
    const data = await companion.dlnaCast(payload);
    this.activeTarget = { kind: 'dlna', id: device.id, name: device.name, device, item: { id: item.id, title: item.title } };
    this.emit();
    return data;
  }

  async controlDlna(action, value = null) {
    if (!this.activeTarget || this.activeTarget.kind !== 'dlna' || !companion.connected) return false;
    await companion.dlnaControl(this.activeTarget.id, action, value);
    if (action === 'stop') {
      this.activeTarget = null;
      this.emit();
    }
    return true;
  }

  /* --- 2. Apple AirPlay (Safari iOS / macOS / iPadOS) --- */
  triggerAirPlay(videoEl) {
    if (!videoEl || typeof videoEl.webkitShowPlaybackTargetPicker !== 'function') {
      throw new Error('AirPlay natif est disponible sur Safari (iPhone, iPad, Mac). Sur un autre appareil, utilisez DLNA ou le Mode TV.');
    }
    videoEl.webkitShowPlaybackTargetPicker();
    this.activeTarget = { kind: 'airplay', id: 'airplay', name: 'AirPlay' };
    this.emit();
  }

  /* --- 3. Google Cast / Chromecast (Remote Playback API + Cast SDK) --- */
  async triggerChromecast(videoEl, item) {
    // Path A: Native Remote Playback API (Chrome Desktop / Android / Edge)
    if (videoEl && 'remote' in videoEl && typeof videoEl.remote.prompt === 'function') {
      try {
        await videoEl.remote.prompt();
        this.activeTarget = { kind: 'chromecast', id: 'remote-playback', name: 'Chromecast / Google TV' };
        this.emit();
        return true;
      } catch (err) {
        if (err && err.name === 'NotFoundError') {
          throw new Error('Aucun appareil Chromecast / Google TV détecté sur le Wi-Fi. Essayez le Mode TV universel ou DLNA.');
        }
        if (err && err.name === 'NotAllowedError') return false;
      }
    }

    // Path B: Google Cast Web Sender Framework (if loaded)
    if (window.cast && window.cast.framework) {
      const ctx = window.cast.framework.CastContext.getInstance();
      await ctx.requestSession();
      const session = ctx.getCurrentSession();
      if (session && item) {
        const url = new URL(resolveStreamUrl(item), location.href).href;
        if (url.startsWith('blob:')) throw new Error('Un fichier local du navigateur ne peut pas être envoyé au Chromecast.');
        const mediaInfo = new window.chrome.cast.media.MediaInfo(url, url.includes('.m3u8') ? 'application/x-mpegurl' : 'video/mp4');
        mediaInfo.metadata = new window.chrome.cast.media.GenericMediaMetadata();
        mediaInfo.metadata.title = item.title;
        if (item.poster && item.poster.startsWith('http')) {
          mediaInfo.metadata.images = [new window.chrome.cast.Image(item.poster)];
        }
        const request = new window.chrome.cast.media.LoadRequest(mediaInfo);
        await session.loadMedia(request);
        this.activeTarget = { kind: 'chromecast', id: 'cast-sdk', name: session.getCastDevice().friendlyName || 'Chromecast' };
        this.emit();
        return true;
      }
    }

    throw new Error('Chromecast natif requiert Chrome/Edge sur le même réseau Wi-Fi. Astuce : utilisez le Mode TV (QR Code) qui fonctionne sur 100 % des TV et navigateurs.');
  }

  /* --- 4. Keibstream TV Receiver (Paired via QR / 6-char code) --- */
  async castToPairedTv(item, startAt = null) {
    if (remoteHub.role !== 'controller' || !remoteHub.code) {
      throw new Error('Aucun écran TV appairé. Ouvrez Keibstream en Mode TV sur votre téléviseur et saisissez son code.');
    }
    const streamUrl = resolveStreamUrl(item);
    if (!streamUrl || streamUrl.startsWith('blob:')) {
      throw new Error('Un fichier local de ce navigateur ne peut pas être lu par la TV. Utilisez une vidéo du NAS ou un lien réseau.');
    }
    const abs = (u) => {
      if (!u) return '';
      try { return new URL(u, location.href).href; } catch { return ''; }
    };
    const progress = store.getProgress(item.id);
    await remoteHub.sendCommand({
      type: 'playMedia',
      startAt: startAt !== null ? startAt : (progress.watched ? 0 : progress.currentTime || 0),
      item: {
        id: item.id,
        title: item.title,
        year: item.year,
        category: item.category,
        series: item.series || '',
        season: item.season ?? null,
        episode: item.episode ?? null,
        duration: item.duration || 0,
        sourceType: item.sourceType,
        url: item.sourceType === 'drive' ? item.url : abs(streamUrl),
        streamUrl: item.sourceType === 'drive' || item.sourceType === 'embed' ? streamUrl : abs(streamUrl),
        transcodeUrl: abs(item.transcodeUrl),
        poster: /^https?:/.test(item.poster || '') ? item.poster : '',
        subtitles: (item.subtitles || []).filter((s) => s.url && !String(s.url).startsWith('blob:')).map((s) => ({ label: s.label, lang: s.lang, url: abs(s.url) }))
      }
    });
    this.activeTarget = { kind: 'tv-remote', id: remoteHub.code, name: `TV Keibstream (${remoteHub.code})` };
    this.emit();
    return true;
  }

  /* --- 5. Web Presentation API (Secondary Wireless Screen / Miracast) --- */
  async openPresentationScreen() {
    if (!('PresentationRequest' in window)) {
      throw new Error('L’API Second Écran n’est pas disponible sur ce navigateur. Utilisez le Mode TV ou DLNA.');
    }
    const tvUrl = `${window.location.origin}${window.location.pathname}?mode=tv`;
    const req = new window.PresentationRequest([tvUrl]);
    const conn = await req.start();
    this.activeTarget = { kind: 'presentation', id: conn.id, name: 'Écran secondaire sans fil' };
    this.emit();
    return conn;
  }

  /* --- 6. Universal External Players & Smart TV M3U Export --- */
  getExternalPlayerLinks(item) {
    let rawUrl = resolveStreamUrl(item);
    if (!rawUrl || rawUrl.startsWith('blob:') || !isNativeVideoItem(item)) return [];
    try { rawUrl = new URL(rawUrl, location.href).href; } catch { return []; }
    if (!/^https?:\/\//i.test(rawUrl)) return [];
    const encoded = encodeURIComponent(rawUrl);
    const titleEnc = encodeURIComponent(item.title || 'Keibstream');
    return [
      { id: 'vlc', name: 'VLC', hint: 'Ordinateur, mobile, Apple TV', href: `vlc://${rawUrl}` },
      { id: 'infuse', name: 'Infuse', hint: 'iPhone, iPad, Mac, Apple TV', href: `infuse://x-callback-url/play?url=${encoded}` },
      { id: 'iina', name: 'IINA', hint: 'Mac', href: `iina://weblink?url=${encoded}` },
      { id: 'mx', name: 'MX Player', hint: 'Android, Android TV', href: `intent:${rawUrl}#Intent;package=com.mxtech.videoplayer.ad;S.title=${titleEnc};end` },
      { id: 'direct', name: 'Lien direct', hint: 'Nouvel onglet, Kodi', href: rawUrl, external: true }
    ];
  }

  downloadM3UPlaylist(items, filename = 'keibstream-tv.m3u') {
    const content = buildLibraryM3U(items);
    const blob = new Blob([content], { type: 'audio/x-mpegurl;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  clearTarget() {
    this.activeTarget = null;
    this.emit();
  }

  canDirectCast(item) {
    return isNativeVideoItem(item) && !resolveStreamUrl(item).startsWith('blob:');
  }
}

export const casting = new CastingEngine();
