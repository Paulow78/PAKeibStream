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

  /* --- 1. DLNA / UPnP Discovery & Control via Companion Server --- */
  async discoverDlnaDevices() {
    if (!companion.connected) {
      this.dlnaDevices = [];
      this.emit();
      return [];
    }
    const res = await fetch(companion.apiUrl('/api/dlna/discover'), { method: 'POST' });
    if (!res.ok) throw new Error('Échec de la découverte DLNA/UPnP');
    const data = await res.json();
    this.dlnaDevices = data.devices || [];
    this.emit();
    return this.dlnaDevices;
  }

  async castToDlna(deviceId, item) {
    if (!companion.connected) {
      throw new Error('Connectez le serveur compagnon Keibstream (Docker / NAS) pour diffuser en DLNA vers votre TV.');
    }
    const device = this.dlnaDevices.find((d) => d.id === deviceId);
    if (!device) throw new Error('Téléviseur DLNA introuvable');

    let mediaUrl = resolveStreamUrl(item);
    if (!mediaUrl || mediaUrl.startsWith('blob:')) {
      throw new Error('Les fichiers locaux navigateur ne peuvent pas être lus par DLNA. Utilisez un dossier NAS sur le serveur compagnon ou une URL réseau.');
    }

    // Replace localhost with real LAN IP so the Smart TV can reach the stream!
    if (companion.info && companion.info.lanUrls && companion.info.lanUrls.length) {
      const lanBase = companion.info.lanUrls[0];
      mediaUrl = mediaUrl.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i, lanBase);
    }

    const res = await fetch(companion.apiUrl('/api/dlna/cast'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: device.id,
        url: mediaUrl,
        title: item.title,
        poster: item.poster || ''
      })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Échec de l’envoi DLNA vers la TV');

    this.activeTarget = { kind: 'dlna', id: device.id, name: device.name, device };
    this.emit();
    return data;
  }

  async controlDlna(action, value = null) {
    if (!this.activeTarget || this.activeTarget.kind !== 'dlna' || !companion.connected) return;
    const res = await fetch(companion.apiUrl('/api/dlna/control'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: this.activeTarget.id,
        action,
        value
      })
    });
    if (action === 'stop') {
      this.activeTarget = null;
      this.emit();
    }
    return res.ok;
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
        const url = resolveStreamUrl(item);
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
  async castToPairedTv(item) {
    if (remoteHub.role !== 'controller' || !remoteHub.code) {
      throw new Error('Aucun écran TV appairé. Ouvrez Keibstream en Mode TV sur votre téléviseur et saisissez son code.');
    }
    let streamUrl = resolveStreamUrl(item);
    if (companion.connected && companion.info && companion.info.lanUrls && companion.info.lanUrls.length) {
      streamUrl = streamUrl.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i, companion.info.lanUrls[0]);
    }
    await remoteHub.sendCommand({
      type: 'playMedia',
      item: {
        id: item.id,
        title: item.title,
        year: item.year,
        category: item.category,
        sourceType: item.sourceType,
        url: item.url,
        streamUrl,
        transcodeUrl: item.transcodeUrl || '',
        poster: item.poster || '',
        subtitles: item.subtitles || []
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
    const rawUrl = resolveStreamUrl(item);
    if (!rawUrl || rawUrl.startsWith('blob:')) return [];
    const encoded = encodeURIComponent(rawUrl);
    const titleEnc = encodeURIComponent(item.title || 'Keibstream');

    return [
      { id: 'vlc', name: 'VLC', hint: 'Desktop / Mobile / Apple TV', href: `vlc://${rawUrl}` },
      { id: 'infuse', name: 'Infuse', hint: 'iOS / macOS / Apple TV', href: `infuse://x-callback-url/play?url=${encoded}` },
      { id: 'iina', name: 'IINA', hint: 'macOS', href: `iina://weblink?url=${encoded}` },
      { id: 'mx', name: 'MX Player', hint: 'Android / Android TV', href: `intent:${rawUrl}#Intent;package=com.mxtech.videoplayer.ad;S.title=${titleEnc};end` },
      { id: 'direct', name: 'Flux brut', hint: 'Nouvel onglet / Kodi', href: rawUrl, external: true }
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
