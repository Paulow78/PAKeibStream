/* ==========================================================================
   Keibstream — Lecteur vidéo
   Lecture directe, HLS, transcodage FFmpeg du serveur (avec avance rapide),
   pistes audio, sous-titres (décalage, pistes intégrées), épisode suivant,
   reprise, minuterie, Media Session, PiP, AirPlay, télécommande.
   ========================================================================== */

import { store } from './storage.js';
import { companion, resolveStreamUrl, isNativeVideoItem, isLocalFileMissing, formatTimecode, posterFor } from './sources.js';
import { casting } from './casting.js';
import { remoteHub } from './remote.js';
import { icon } from './icons.js';
import { esc, safeUrl, safeImageUrl, subtitleFileToVttUrl } from './util.js';

const EMBED_HOSTS = ['drive.google.com', 'www.youtube-nocookie.com', 'www.youtube.com', 'player.vimeo.com'];
const LANG_NAMES = {
  fr: 'Français', fre: 'Français', fra: 'Français', en: 'Anglais', eng: 'Anglais', es: 'Espagnol', spa: 'Espagnol',
  de: 'Allemand', ger: 'Allemand', deu: 'Allemand', it: 'Italien', ita: 'Italien', pt: 'Portugais', por: 'Portugais',
  ja: 'Japonais', jpn: 'Japonais', und: ''
};
const TRANSCODE_QUALITIES = ['1080p', '720p', '480p'];

let hlsLoader = null;
/** Charge hls.js (copie locale, fonctionne hors ligne) uniquement quand un flux HLS est lu. */
function loadHlsLibrary() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (!hlsLoader) {
    hlsLoader = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'assets/vendor/hls.min.js';
      s.async = true;
      s.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('hls.js indisponible')));
      s.onerror = () => { hlsLoader = null; reject(new Error('hls.js indisponible')); };
      document.head.appendChild(s);
    });
  }
  return hlsLoader;
}

function langLabel(code) {
  const c = String(code || '').toLowerCase();
  return LANG_NAMES[c] ?? c.toUpperCase();
}

function sameLang(a, b) {
  const norm = (x) => {
    const c = String(x || '').toLowerCase();
    return { fre: 'fr', fra: 'fr', eng: 'en', spa: 'es', ger: 'de', deu: 'de', ita: 'it', por: 'pt', jpn: 'ja' }[c] || c.slice(0, 2);
  };
  return Boolean(a && b) && norm(a) === norm(b);
}

function isCrossOrigin(url) {
  try {
    const u = new URL(url, location.href);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== location.origin;
  } catch {
    return false;
  }
}

export class CinemaPlayer {
  constructor(onToast, onOpenCastDrawer) {
    this.onToast = onToast || (() => {});
    this.onOpenCastDrawer = onOpenCastDrawer || (() => {});
    this.onClose = null;
    this.onOpen = null;
    this.currentItem = null;
    this.queue = [];
    this.hls = null;
    this.mode = 'idle'; // idle | direct | hls | transcode | embed
    this.offset = 0; // position de départ du flux transcodé (secondes)
    this.knownDuration = 0;
    this.mediaInfo = null;
    this.audioIndex = null;
    this.transcodeQuality = '1080p';
    this.subtitleDelay = 0;
    this.tried = new Set();
    this.hudTimer = null;
    this.progressTimer = null;
    this.sleep = { mode: 'off', endsAt: 0, timer: null };
    this.fitMode = 'contain';
    this.playbackRate = 1;
    this.isOpen = false;
    this.loadToken = 0;
    this.pendingSeek = null;
    this.nextCountdown = null;
    this.subtitleUrls = [];
    this.els = {};
  }

  mount() {
    const $ = (id) => document.getElementById(id);
    this.els = {
      overlay: $('player-overlay'),
      stage: $('player-stage'),
      video: $('player-video'),
      iframe: $('player-iframe'),
      castStage: $('player-cast-stage'),
      title: $('player-title'),
      subtitle: $('player-subtitle'),
      playBtn: $('player-play-btn'),
      backBtn: $('player-back-btn'),
      rewBtn: $('player-rew-btn'),
      fwdBtn: $('player-fwd-btn'),
      nextBtn: $('player-next-btn'),
      muteBtn: $('player-mute-btn'),
      volume: $('player-volume'),
      time: $('player-time'),
      timeline: $('player-timeline'),
      buffer: $('player-buffer'),
      progress: $('player-progress'),
      thumb: $('player-thumb'),
      tooltip: $('player-tooltip'),
      centerFeedback: $('player-center-feedback'),
      seekLeft: $('seek-toast-left'),
      seekRight: $('seek-toast-right'),
      pipBtn: $('player-pip-btn'),
      fsBtn: $('player-fs-btn'),
      castBtn: $('player-cast-btn'),
      airplayBtn: $('player-airplay-btn'),
      settingsBtn: $('player-settings-btn'),
      popover: $('player-popover'),
      subInput: $('player-sub-input'),
      nativeControlsBar: $('player-bottom'),
      nextCard: $('player-next-card'),
      chip: $('player-chip')
    };
    const savedVolume = Number(localStorage.getItem('keibstream_volume'));
    if (Number.isFinite(savedVolume) && savedVolume >= 0 && savedVolume <= 1 && localStorage.getItem('keibstream_volume') !== null) {
      this.els.video.volume = savedVolume;
      this.els.volume.value = String(savedVolume);
    }
    this.bindEvents();
    this.bindRemoteCommands();
  }

  /* ---------------- Temps (tient compte du décalage des flux transcodés) ---------------- */

  getCurrentTime() {
    const v = this.els.video;
    return (this.mode === 'transcode' ? this.offset : 0) + (v.currentTime || 0);
  }

  getDuration() {
    const v = this.els.video;
    if (this.mode === 'transcode') {
      if (this.knownDuration) return this.knownDuration;
      return Number.isFinite(v.duration) ? this.offset + v.duration : 0;
    }
    if (Number.isFinite(v.duration) && v.duration > 0) return v.duration;
    return this.knownDuration || 0;
  }

  isSeekable() {
    return this.getDuration() > 0 && this.mode !== 'embed';
  }

  /* ---------------- Événements ---------------- */

  bindEvents() {
    const v = this.els.video;
    const e = this.els;

    e.backBtn.addEventListener('click', () => this.close());
    e.playBtn.addEventListener('click', () => this.togglePlay());
    e.rewBtn.addEventListener('click', () => this.seekDelta(-10));
    e.fwdBtn.addEventListener('click', () => this.seekDelta(10));
    e.nextBtn?.addEventListener('click', () => this.playNext());
    e.muteBtn.addEventListener('click', () => this.toggleMute());
    e.fsBtn.addEventListener('click', () => this.toggleFullscreen());
    e.pipBtn.addEventListener('click', () => this.togglePip());
    e.castBtn.addEventListener('click', () => this.onOpenCastDrawer(this.currentItem));
    e.airplayBtn.addEventListener('click', () => {
      try { casting.triggerAirPlay(v); } catch (err) { this.onToast(err.message, 'info'); }
    });
    e.settingsBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.togglePopover();
    });
    e.popover.addEventListener('click', (ev) => ev.stopPropagation());
    e.stage.addEventListener('click', () => this.togglePopover(false));

    e.volume.addEventListener('input', (ev) => this.setVolume(Number(ev.target.value)));

    // Souris : clic = lecture/pause, double-clic = plein écran.
    // Tactile : appui = afficher/masquer les commandes, double appui à gauche/droite = ±10 s.
    let lastTap = 0;
    let tapTimer = null;
    v.addEventListener('pointerup', (ev) => {
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      if (e.popover.classList.contains('open')) { this.togglePopover(false); return; }
      const now = Date.now();
      if (ev.pointerType === 'mouse') {
        if (now - lastTap < 300) {
          clearTimeout(tapTimer);
          this.toggleFullscreen();
          lastTap = 0;
          return;
        }
        lastTap = now;
        clearTimeout(tapTimer);
        tapTimer = setTimeout(() => this.togglePlay(), 220);
        return;
      }
      if (now - lastTap < 300) {
        clearTimeout(tapTimer);
        const rect = v.getBoundingClientRect();
        this.seekDelta(ev.clientX - rect.left < rect.width / 2 ? -10 : 10);
        lastTap = 0;
      } else {
        lastTap = now;
        tapTimer = setTimeout(() => {
          if (e.overlay.classList.contains('hud-hidden')) this.bumpHud();
          else if (!v.paused) e.overlay.classList.add('hud-hidden');
        }, 260);
      }
    });

    // Barre de progression : glisser, survol, clavier
    const ratioAt = (ev) => {
      const rect = e.timeline.getBoundingClientRect();
      return Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
    };
    let dragging = false;
    let dragRatio = 0;
    e.timeline.addEventListener('pointerdown', (ev) => {
      if (!this.isSeekable()) return;
      dragging = true;
      e.timeline.setPointerCapture(ev.pointerId);
      dragRatio = ratioAt(ev);
      this.renderTimeline(dragRatio * this.getDuration());
    });
    e.timeline.addEventListener('pointermove', (ev) => {
      if (!this.isSeekable()) return;
      const r = ratioAt(ev);
      e.tooltip.style.left = `${r * 100}%`;
      e.tooltip.textContent = formatTimecode(r * this.getDuration());
      e.tooltip.classList.add('active');
      if (dragging) {
        dragRatio = r;
        this.renderTimeline(r * this.getDuration());
      }
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      this.seekTo(dragRatio * this.getDuration());
    };
    e.timeline.addEventListener('pointerup', endDrag);
    e.timeline.addEventListener('pointercancel', endDrag);
    e.timeline.addEventListener('pointerleave', () => e.tooltip.classList.remove('active'));
    e.timeline.setAttribute('tabindex', '0');
    e.timeline.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        ev.stopPropagation();
        this.seekDelta(ev.key === 'ArrowLeft' ? -10 : 10);
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        this.seekTo(0);
      }
    });

    // Cycle de vie de la vidéo
    v.addEventListener('play', () => { this.updatePlayIcon(); this.syncRemoteState(); this.bumpHud(); });
    v.addEventListener('pause', () => {
      this.updatePlayIcon();
      this.saveCurrentProgress();
      this.syncRemoteState();
      this.bumpHud();
    });
    v.addEventListener('waiting', () => { if (this.mode !== 'embed') this.showSpinner(); });
    v.addEventListener('playing', () => this.hideFeedback());
    v.addEventListener('canplay', () => this.hideFeedback());
    v.addEventListener('timeupdate', () => {
      this.renderTimeline();
      this.checkNextEpisodeCard();
    });
    v.addEventListener('progress', () => this.updateBuffer());
    v.addEventListener('volumechange', () => {
      this.updateMuteIcon();
      if (!v.muted) localStorage.setItem('keibstream_volume', String(v.volume));
    });
    v.addEventListener('loadedmetadata', () => {
      if (this.pendingSeek !== null && this.mode !== 'transcode') {
        const t = this.pendingSeek;
        this.pendingSeek = null;
        if (Number.isFinite(v.duration) && t < v.duration - 5) v.currentTime = t;
      }
      this.renderTimeline();
      this.updateMediaSession();
    });
    v.addEventListener('ended', () => this.handleEnded());
    v.addEventListener('error', () => this.handleVideoError());

    // Sous-titres choisis sur l'appareil (.srt ANSI ou UTF-8, .vtt)
    e.subInput.addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const url = await subtitleFileToVttUrl(file);
        this.subtitleUrls.push(url);
        this.attachSubtitleTrack(file.name.replace(/\.[^.]+$/, ''), url, store.settings.subtitleLang || 'fr', true);
        this.onToast(`Sous-titres chargés : ${file.name}`, 'success');
        this.renderPopover();
      } catch {
        this.onToast('Fichier de sous-titres illisible', 'error');
      }
    });

    e.overlay.addEventListener('mousemove', () => this.bumpHud());
    e.overlay.addEventListener('keydown', () => this.bumpHud());

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.saveCurrentProgress(true);
    });
    window.addEventListener('pagehide', () => this.saveCurrentProgress(true));
  }

  bindRemoteCommands() {
    remoteHub.onCommand((cmd) => {
      if (!cmd || !cmd.type) return;
      switch (cmd.type) {
        case 'ping': this.syncRemoteState(); break;
        case 'playMedia': {
          const item = this.sanitizeRemoteItem(cmd.item);
          if (item) this.open(item, [], { fromRemote: true, startAt: Number(cmd.startAt) || 0 });
          break;
        }
        case 'play': this.els.video.play().catch(() => {}); break;
        case 'pause': this.els.video.pause(); break;
        case 'toggle': this.togglePlay(); break;
        case 'seek': if (Number.isFinite(Number(cmd.time))) this.seekTo(Number(cmd.time)); break;
        case 'seekDelta': this.seekDelta(Number(cmd.delta) || 10); break;
        case 'volume': this.setVolume(Number(cmd.volume)); break;
        case 'mute': this.toggleMute(); break;
        case 'next': this.playNext(); break;
        case 'subtitles': this.cycleSubtitles(); break;
        case 'stop': this.close(); break;
        default: break;
      }
    });
  }

  /** Un élément envoyé par la télécommande est revérifié avant lecture (liens sûrs uniquement). */
  sanitizeRemoteItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const known = store.items.find((i) => i.id === raw.id);
    if (known && known.sourceType !== 'local-file') return known;
    const allowed = ['direct', 'hls', 'dash', 'nas', 'webdav', 'webdav-direct', 'jellyfin', 'plex', 'drive', 'embed'];
    if (!allowed.includes(raw.sourceType)) return null;
    const item = store.normalizeItem({
      id: String(raw.id || 'remote').slice(0, 80),
      title: String(raw.title || 'Vidéo').slice(0, 200),
      year: raw.year,
      category: String(raw.category || '').slice(0, 60),
      sourceType: raw.sourceType,
      url: safeUrl(raw.url, { allowBlob: false }),
      streamUrl: safeUrl(raw.streamUrl, { allowBlob: false }),
      transcodeUrl: safeUrl(raw.transcodeUrl, { allowBlob: false }),
      poster: safeImageUrl(raw.poster),
      duration: Number(raw.duration) || 0,
      series: String(raw.series || '').slice(0, 200),
      season: raw.season,
      episode: raw.episode,
      subtitles: (Array.isArray(raw.subtitles) ? raw.subtitles : []).slice(0, 20)
        .map((s) => ({ label: String(s.label || '').slice(0, 60), lang: String(s.lang || '').slice(0, 8), url: safeUrl(s.url, { allowBlob: false }) }))
        .filter((s) => s.url)
    });
    if (!item.streamUrl && !item.url) return null;
    return item;
  }

  /* ---------------- Ouverture / fermeture ---------------- */

  async open(item, queue = [], { startAt = null, fromRemote = false } = {}) {
    if (!item) return;

    // Diffusion vers la TV choisie (Mode TV appairé ou DLNA)
    if (!fromRemote && casting.activeTarget && casting.activeTarget.kind === 'tv-remote' && remoteHub.role === 'controller') {
      try {
        await casting.castToPairedTv(item);
        this.onToast(`Lancé sur ${casting.activeTarget.name}`, 'success');
        return;
      } catch (err) {
        this.onToast(err.message, 'error');
      }
    }
    if (!fromRemote && casting.activeTarget && casting.activeTarget.kind === 'dlna') {
      try {
        await casting.castToDlna(casting.activeTarget.id, item);
        this.onToast(`Diffusé sur ${casting.activeTarget.name}`, 'success');
        return;
      } catch (err) {
        this.onToast(err.message, 'error');
      }
    }

    if (item.sourceType === 'drive-folder') {
      const url = safeUrl(item.url, { allowBlob: false });
      if (url) window.open(url, '_blank', 'noopener');
      this.onToast('Dossier Google Drive ouvert dans un nouvel onglet', 'info');
      return;
    }

    if (isLocalFileMissing(item)) {
      this.onToast('Ce fichier local n’est plus accessible après le rechargement : réimportez le dossier depuis « NAS & Sources ».', 'error');
      return;
    }

    const wasOpen = this.isOpen;
    if (wasOpen) this.saveCurrentProgress(true);
    const token = ++this.loadToken;
    this.resetPlaybackState();
    this.currentItem = item;
    this.queue = Array.isArray(queue) ? queue : [];
    this.isOpen = true;
    this.knownDuration = Number(item.duration) || 0;

    this.els.title.textContent = item.title;
    const origin = { nas: 'Serveur NAS', webdav: 'WebDAV', 'webdav-direct': 'WebDAV', drive: 'Google Drive', jellyfin: 'Jellyfin', plex: 'Plex', 'local-file': 'Fichier local', hls: 'Flux HLS' }[item.sourceType] || '';
    this.els.subtitle.textContent = [item.year, item.series ? '' : item.category, item.quality, origin].filter(Boolean).join(' • ');

    this.els.overlay.classList.add('open');
    this.els.overlay.classList.remove('hud-hidden');
    if (!wasOpen && this.onOpen) this.onOpen(item);
    this.els.castStage.classList.remove('visible');
    this.togglePopover(false);
    this.updateNextButton();
    this.bumpHud();

    if (!isNativeVideoItem(item)) {
      this.openEmbed(item);
      return;
    }

    this.mode = 'direct';
    this.els.iframe.classList.add('hidden');
    this.els.iframe.removeAttribute('src');
    this.els.video.classList.remove('hidden');
    this.els.nativeControlsBar.classList.remove('hidden');
    this.els.airplayBtn.classList.toggle('hidden', !casting.capabilities.airplay);
    this.showSpinner();

    // Position de reprise
    const prog = store.getProgress(item.id);
    let resumeAt = 0;
    if (startAt !== null && startAt >= 0) resumeAt = startAt;
    else if (prog.currentTime > 12 && (!prog.duration || prog.currentTime < prog.duration - 20)) resumeAt = prog.currentTime;

    // Infos du serveur (durée, pistes audio, sous-titres intégrés, compatibilité navigateur)
    let startTranscoded = false;
    let preferredAudioOffer = null;
    if (item.transcodeUrl && companion.connected) {
      const info = await Promise.race([companion.getMediaInfo(item.id), new Promise((r) => setTimeout(() => r(null), 2500))]);
      if (token !== this.loadToken) return;
      if (info && info.info) {
        this.mediaInfo = info;
        if (info.info.duration) this.knownDuration = info.info.duration;
        const preferred = this.pickPreferredAudio(info.info.audio);
        if (info.info.browserSafe === false) {
          startTranscoded = true;
          this.audioIndex = preferred;
        } else if (preferred !== null && preferred !== this.defaultAudioIndex()) {
          // Piste dans la langue préférée, mais pas celle par défaut : proposée sans forcer la conversion
          preferredAudioOffer = info.info.audio.find((a) => a.index === preferred);
        }
      }
    }

    this.attachItemSubtitles(item);

    if (startTranscoded) {
      this.startTranscode(resumeAt);
    } else {
      this.pendingSeek = resumeAt > 0 ? resumeAt : null;
      const url = resolveStreamUrl(item);
      const isHls = item.sourceType === 'hls' || /\.m3u8(\?|#|$)/i.test(url);
      this.loadSource(url, isHls ? 'hls' : 'direct');
    }
    if (preferredAudioOffer) {
      this.showChip(`Piste ${langLabel(preferredAudioOffer.lang) || 'préférée'} disponible`, 'Écouter', () => this.selectAudio(`srv:${preferredAudioOffer.index}`));
    } else if (resumeAt > 0) {
      this.showChip(`Reprise à ${formatTimecode(resumeAt)}`, 'Reprendre au début', () => this.seekTo(0));
    }

    clearInterval(this.progressTimer);
    this.progressTimer = setInterval(() => {
      this.saveCurrentProgress();
      this.syncRemoteState();
    }, 5000);
  }

  openEmbed(item) {
    this.mode = 'embed';
    this.destroyHls();
    const v = this.els.video;
    v.pause();
    // Pas de « src = '' » : cela déclencherait une fausse erreur de lecture
    v.removeAttribute('src');
    v.load();
    v.classList.add('hidden');
    this.els.nativeControlsBar.classList.add('hidden');
    this.hideFeedback();

    const url = resolveStreamUrl(item);
    let allowed = false;
    try { allowed = EMBED_HOSTS.includes(new URL(url).hostname); } catch { allowed = false; }
    if (!allowed) {
      this.showError('Ce lien ne peut pas être lu dans Keibstream.', []);
      return;
    }
    this.els.iframe.classList.remove('hidden');
    this.els.iframe.src = url;

    // Reprise approximative : la vidéo est notée « commencée » après un moment
    clearInterval(this.progressTimer);
    const id = item.id;
    this.progressTimer = setTimeout(() => {
      if (this.isOpen && this.currentItem && this.currentItem.id === id) {
        const p = store.getProgress(id);
        if (!p.watched && p.percent < 5) store.setProgress(id, { currentTime: 60, duration: item.duration || 5400 });
      }
    }, 8000);
  }

  resetPlaybackState() {
    clearInterval(this.progressTimer);
    clearTimeout(this.progressTimer);
    this.destroyHls();
    this.cleanupTracks();
    this.hideNextCard();
    this.hideChip();
    this.mode = 'idle';
    this.offset = 0;
    this.knownDuration = 0;
    this.mediaInfo = null;
    this.audioIndex = null;
    this.subtitleDelay = 0;
    this.pendingSeek = null;
    this.tried = new Set();
    this.clearError();
    this.els.video.classList.remove('fit-cover', 'fit-stretch');
    this.setFitMode(this.fitMode, true);
  }

  /** Libère l'instance hls.js en cours (flux précédent). */
  destroyHls() {
    if (!this.hls) return;
    try { this.hls.destroy(); } catch { /* déjà détruite */ }
    this.hls = null;
  }

  /** Charge une adresse dans la balise vidéo (ou via hls.js). */
  async loadSource(url, kind = 'direct') {
    const v = this.els.video;
    const token = this.loadToken;
    this.destroyHls();
    if (!url) {
      this.showError('Aucune adresse de lecture pour ce média.', this.errorActions());
      return;
    }

    // crossorigin seulement si des sous-titres d'un autre site doivent être lus
    const subs = this.currentItem && Array.isArray(this.currentItem.subtitles) ? this.currentItem.subtitles : [];
    const needCors = !this.tried.has('no-cors') && (subs.some((s) => isCrossOrigin(s.url)) || (this.mediaInfo && this.mediaInfo.embeddedSubtitles && this.mediaInfo.embeddedSubtitles.length && isCrossOrigin(url)));
    if (needCors) v.crossOrigin = 'anonymous';
    else v.removeAttribute('crossorigin');

    if (kind === 'hls') {
      this.mode = 'hls';
      const nativeHls = v.canPlayType('application/vnd.apple.mpegurl');
      let Hls = null;
      try { Hls = await loadHlsLibrary(); } catch { Hls = null; }
      if (token !== this.loadToken) return;
      if (Hls && Hls.isSupported()) {
        this.hls = new Hls({ enableWorker: true, startPosition: this.pendingSeek ?? -1 });
        this.pendingSeek = null;
        this.hls.on(Hls.Events.MANIFEST_PARSED, () => {
          v.playbackRate = this.playbackRate;
          v.play().catch(() => this.afterAutoplayBlocked());
        });
        this.hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data || !data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !this.tried.has('hls-retry')) {
            this.tried.add('hls-retry');
            this.hls.startLoad();
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !this.tried.has('hls-recover')) {
            this.tried.add('hls-recover');
            this.hls.recoverMediaError();
          } else {
            this.handleVideoError(true);
          }
        });
        this.hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => this.renderPopoverIfOpen());
        this.hls.loadSource(url);
        this.hls.attachMedia(v);
        return;
      }
      if (!nativeHls) {
        this.showError('Ce navigateur ne sait pas lire les flux HLS (.m3u8) et hls.js n’a pas pu être chargé.', this.errorActions());
        return;
      }
    } else if (kind !== 'transcode') {
      this.mode = 'direct';
    }

    v.src = url;
    v.load();
    v.playbackRate = this.playbackRate;
    v.play().catch((err) => {
      if (err && err.name === 'NotAllowedError') this.afterAutoplayBlocked();
    });
  }

  afterAutoplayBlocked() {
    this.hideFeedback();
    this.updatePlayIcon();
    this.bumpHud();
  }

  /** Lecture via le transcodage FFmpeg du serveur, à partir de « start » secondes. */
  startTranscode(start = 0) {
    if (!this.currentItem || !this.currentItem.transcodeUrl) return false;
    this.mode = 'transcode';
    this.offset = Math.max(0, Math.floor(start));
    this.pendingSeek = null;
    const url = resolveStreamUrl(this.currentItem, {
      preferTranscode: true,
      quality: this.transcodeQuality,
      start: this.offset,
      audio: this.audioIndex
    });
    this.showSpinner();
    this.loadSource(url, 'transcode');
    this.applyCueShift();
    this.renderTimeline();
    return true;
  }

  close({ fromHistory = false } = {}) {
    if (!this.isOpen) return;
    this.saveCurrentProgress(true);
    this.isOpen = false;
    this.loadToken++;
    clearInterval(this.progressTimer);
    clearTimeout(this.progressTimer);
    clearTimeout(this.hudTimer);
    this.cancelSleepTimer(true);
    this.destroyHls();
    const v = this.els.video;
    v.pause();
    v.removeAttribute('src');
    v.load();
    this.els.iframe.removeAttribute('src');
    this.els.overlay.classList.remove('open', 'hud-hidden');
    this.togglePopover(false);
    this.cleanupTracks();
    this.hideNextCard();
    this.hideChip();
    this.hideFeedback();
    this.mode = 'idle';
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    this.syncRemoteState(true);
    const closed = this.currentItem;
    this.currentItem = null;
    if (this.onClose) this.onClose(closed, { fromHistory });
  }

  /* ---------------- Erreurs et solutions de repli ---------------- */

  handleVideoError(fromHls = false) {
    if (!this.isOpen || !this.currentItem || this.mode === 'embed' || this.mode === 'idle') return;
    const v = this.els.video;
    if (!fromHls && !v.getAttribute('src') && !this.hls) return;
    const item = this.currentItem;
    const at = this.getCurrentTime();

    // 1. Le site vidéo refuse CORS : on relit sans « crossorigin » (sous-titres externes perdus)
    if (v.crossOrigin && !this.tried.has('no-cors')) {
      this.tried.add('no-cors');
      this.pendingSeek = at > 1 ? at : this.pendingSeek;
      if (this.mode === 'transcode') this.startTranscode(at);
      else this.loadSource(resolveStreamUrl(item), this.mode === 'hls' ? 'hls' : 'direct');
      return;
    }
    // 2. Format non pris en charge : transcodage par le serveur
    if (this.mode !== 'transcode' && item.transcodeUrl && companion.connected && !this.tried.has('transcode')) {
      this.tried.add('transcode');
      this.onToast('Format non lu par ce navigateur : conversion en direct par le serveur…', 'info');
      this.startTranscode(at > 1 ? at : (this.pendingSeek || 0));
      return;
    }
    // 3. Jellyfin : flux HLS converti par Jellyfin
    if (item.fallbackUrl && !this.tried.has('fallback')) {
      this.tried.add('fallback');
      this.pendingSeek = at > 1 ? at : null;
      this.loadSource(item.fallbackUrl, 'hls');
      return;
    }
    const msg = this.mode === 'transcode'
      ? 'La conversion par le serveur a échoué (FFmpeg). Vérifiez que le fichier n’est pas endommagé.'
      : 'Ce navigateur ne peut pas lire cette vidéo.';
    this.showError(msg, this.errorActions());
  }

  errorActions() {
    const item = this.currentItem;
    const actions = [{ label: 'Réessayer', run: () => { this.tried.clear(); this.open(item, this.queue, { startAt: this.getCurrentTime() }); } }];
    const url = resolveStreamUrl(item);
    if (/^https?:\/\//.test(url)) {
      actions.push({ label: 'Ouvrir dans VLC', run: () => { location.href = `vlc://${url}`; } });
      actions.push({
        label: 'Copier le lien',
        run: async () => {
          try { await navigator.clipboard.writeText(url); this.onToast('Lien copié', 'success'); } catch { this.onToast(url, 'info'); }
        }
      });
    }
    return actions;
  }

  showError(message, actions = []) {
    const box = this.els.centerFeedback;
    box.replaceChildren();
    const panel = document.createElement('div');
    panel.className = 'player-error-panel';
    const p = document.createElement('p');
    p.textContent = message;
    panel.appendChild(p);
    const row = document.createElement('div');
    row.className = 'player-error-actions';
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-surface';
      b.textContent = a.label;
      b.addEventListener('click', (ev) => { ev.stopPropagation(); a.run(); });
      row.appendChild(b);
    }
    panel.appendChild(row);
    box.appendChild(panel);
    box.classList.add('visible', 'interactive');
    this.els.overlay.classList.remove('hud-hidden');
    const first = row.querySelector('button');
    if (first) setTimeout(() => first.focus({ preventScroll: true }), 50);
  }

  /* ---------------- Sous-titres ---------------- */

  attachItemSubtitles(item) {
    let subs = Array.isArray(item.subtitles) ? item.subtitles : [];
    if (item.sourceType === 'local-file') {
      const entry = store.localFileMap.get(item.id);
      subs = (entry && entry.subtitles) || [];
    }
    const embedded = (this.mediaInfo && this.mediaInfo.embeddedSubtitles) || [];
    const all = [
      ...subs.filter((s) => safeUrl(s.url)).map((s, i) => ({ label: s.label || `Sous-titres ${i + 1}`, lang: s.lang || '', url: s.url, forced: s.forced })),
      ...embedded.map((s) => ({
        label: `${s.title || langLabel(s.lang) || 'Piste'} (intégré)${s.forced ? ' · forcés' : ''}`,
        lang: s.lang || '',
        url: s.url,
        forced: s.forced
      }))
    ];
    const pref = store.settings.subtitleLang || '';
    let active = -1;
    if (pref) {
      active = all.findIndex((s) => sameLang(s.lang, pref) && !s.forced);
      if (active < 0) active = all.findIndex((s) => sameLang(s.lang, pref));
      if (active < 0 && all.length && all.every((s) => !s.lang)) active = 0;
    }
    all.forEach((s, i) => this.attachSubtitleTrack(s.label, s.url, (s.lang || 'und').slice(0, 3), i === active));
  }

  attachSubtitleTrack(label, url, lang = 'fr', active = false) {
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = label;
    track.srclang = lang;
    track.src = url;
    track.addEventListener('load', () => this.applyCueShift());
    track.addEventListener('error', () => {
      if (track.track.mode === 'showing') this.onToast(`Sous-titres « ${label} » indisponibles`, 'error');
    });
    this.els.video.appendChild(track);
    const tt = track.track;
    if (active) {
      for (const t of Array.from(this.els.video.textTracks)) if (t !== tt) t.mode = 'disabled';
      tt.mode = 'showing';
    } else {
      tt.mode = 'disabled';
    }
    return tt;
  }

  /** Applique le décalage des sous-titres (réglage G/H et position du flux transcodé). */
  applyCueShift() {
    const shift = this.subtitleDelay - (this.mode === 'transcode' ? this.offset : 0);
    for (const t of Array.from(this.els.video.textTracks || [])) {
      if (!t.cues) continue;
      for (const cue of Array.from(t.cues)) {
        if (cue.ksStart === undefined) {
          cue.ksStart = cue.startTime;
          cue.ksEnd = cue.endTime;
        }
        cue.startTime = Math.max(0, cue.ksStart + shift);
        cue.endTime = Math.max(0, cue.ksEnd + shift);
      }
    }
  }

  adjustSubtitleDelay(delta) {
    this.subtitleDelay = Math.round((this.subtitleDelay + delta) * 10) / 10;
    this.applyCueShift();
    const s = this.subtitleDelay;
    this.onToast(`Décalage des sous-titres : ${s > 0 ? '+' : ''}${s.toFixed(1).replace('.', ',')} s`, 'info');
    this.renderPopoverIfOpen();
  }

  selectSubtitle(index) {
    const tracks = Array.from(this.els.video.textTracks || []);
    tracks.forEach((t, i) => { t.mode = i === index ? 'showing' : 'disabled'; });
    setTimeout(() => this.applyCueShift(), 50);
    this.renderPopoverIfOpen();
  }

  cycleSubtitles() {
    const tracks = Array.from(this.els.video.textTracks || []);
    if (!tracks.length) { this.onToast('Aucun sous-titre pour cette vidéo', 'info'); return; }
    const cur = tracks.findIndex((t) => t.mode === 'showing');
    const next = cur + 1 >= tracks.length ? -1 : cur + 1;
    this.selectSubtitle(next);
    this.onToast(next < 0 ? 'Sous-titres désactivés' : `Sous-titres : ${tracks[next].label}`, 'info');
  }

  cleanupTracks() {
    this.els.video.querySelectorAll('track').forEach((t) => t.remove());
    this.subtitleUrls.forEach((u) => URL.revokeObjectURL(u));
    this.subtitleUrls = [];
  }

  /* ---------------- Pistes audio ---------------- */

  defaultAudioIndex() {
    const audio = this.mediaInfo && this.mediaInfo.info && this.mediaInfo.info.audio;
    if (!audio || !audio.length) return null;
    const d = audio.find((a) => a.default);
    return d ? d.index : 0;
  }

  pickPreferredAudio(audio) {
    if (!Array.isArray(audio) || audio.length < 2) return null;
    const pref = store.settings.audioLang || '';
    const match = pref ? audio.find((a) => sameLang(a.lang, pref)) : null;
    return match ? match.index : this.defaultAudioIndexFrom(audio);
  }

  defaultAudioIndexFrom(audio) {
    const d = audio.find((a) => a.default);
    return d ? d.index : 0;
  }

  audioOptions() {
    const v = this.els.video;
    if (this.hls && this.hls.audioTracks && this.hls.audioTracks.length > 1) {
      return this.hls.audioTracks.map((t, i) => ({ id: `hls:${i}`, label: t.name || langLabel(t.lang) || `Piste ${i + 1}`, active: this.hls.audioTrack === i }));
    }
    const info = this.mediaInfo && this.mediaInfo.info;
    if (info && info.audio && info.audio.length > 1 && this.currentItem && this.currentItem.transcodeUrl) {
      const current = this.audioIndex ?? this.defaultAudioIndex();
      return info.audio.map((a) => ({
        id: `srv:${a.index}`,
        label: [a.title || langLabel(a.lang) || `Piste ${a.index + 1}`, (a.codec || '').toUpperCase(), a.channels > 2 ? `${a.channels > 6 ? '7.1' : '5.1'}` : (a.channels === 1 ? 'mono' : 'stéréo')].filter(Boolean).join(' · '),
        active: current === a.index
      }));
    }
    if (v.audioTracks && v.audioTracks.length > 1) {
      return Array.from(v.audioTracks).map((t, i) => ({ id: `native:${i}`, label: t.label || langLabel(t.language) || `Piste ${i + 1}`, active: t.enabled }));
    }
    return [];
  }

  selectAudio(id) {
    const [kind, n] = String(id).split(':');
    const idx = Number(n);
    if (kind === 'hls' && this.hls) this.hls.audioTrack = idx;
    else if (kind === 'native') Array.from(this.els.video.audioTracks).forEach((t, i) => { t.enabled = i === idx; });
    else if (kind === 'srv') {
      this.audioIndex = idx;
      // Le navigateur ne sait pas changer de piste audio : le serveur convertit avec la piste choisie
      this.startTranscode(this.getCurrentTime());
      this.onToast('Changement de piste audio…', 'info');
    }
    this.renderPopoverIfOpen();
  }

  /* ---------------- Commandes ---------------- */

  togglePlay() {
    const v = this.els.video;
    if (this.mode === 'embed' || v.classList.contains('hidden')) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
    this.flashCenter(v.paused ? 'pause' : 'play');
    this.bumpHud();
  }

  seekTo(seconds) {
    if (!this.isSeekable()) return;
    const v = this.els.video;
    const dur = this.getDuration();
    const target = Math.min(Math.max(0, seconds), Math.max(0, dur - 1));
    this.hideNextCard();
    if (this.mode === 'transcode') {
      const rel = target - this.offset;
      // Déjà chargé : déplacement immédiat, sinon le serveur reprend la conversion à cet endroit
      let inBuffer = false;
      for (let i = 0; i < v.buffered.length; i++) {
        if (rel >= v.buffered.start(i) && rel <= v.buffered.end(i) - 0.5) inBuffer = true;
      }
      if (rel >= 0 && inBuffer) v.currentTime = rel;
      else this.startTranscode(target);
    } else {
      v.currentTime = target;
    }
    this.renderTimeline(target);
    this.syncRemoteState();
  }

  seekDelta(seconds) {
    if (!this.isSeekable()) return;
    this.seekTo(this.getCurrentTime() + seconds);
    const toast = seconds < 0 ? this.els.seekLeft : this.els.seekRight;
    toast.textContent = `${seconds > 0 ? '+' : ''}${seconds} s`;
    toast.classList.add('visible');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.remove('visible'), 650);
    this.bumpHud();
  }

  setVolume(value) {
    const v = this.els.video;
    const vol = Math.min(1, Math.max(0, Number.isFinite(value) ? value : v.volume));
    v.volume = vol;
    v.muted = vol === 0;
    this.els.volume.value = String(vol);
    this.updateMuteIcon();
  }

  changeVolume(delta) {
    this.setVolume(this.els.video.volume + delta);
    this.onToast(`Volume : ${Math.round(this.els.video.volume * 100)} %`, 'info');
  }

  toggleMute() {
    const v = this.els.video;
    v.muted = !v.muted;
    this.updateMuteIcon();
  }

  async togglePip() {
    const v = this.els.video;
    if (!document.pictureInPictureEnabled || v.classList.contains('hidden')) {
      this.onToast('Image dans l’image indisponible pour ce lecteur', 'info');
      return;
    }
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch (err) {
      this.onToast('Image dans l’image indisponible : ' + err.message, 'error');
    }
  }

  toggleFullscreen() {
    const el = this.els.overlay;
    if (!document.fullscreenElement) {
      if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
      else if (this.els.video.webkitEnterFullscreen) this.els.video.webkitEnterFullscreen(); // iPhone
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  setPlaybackRate(rate) {
    this.playbackRate = rate;
    this.els.video.playbackRate = rate;
    this.renderPopoverIfOpen();
  }

  setFitMode(mode, silent = false) {
    this.fitMode = mode;
    this.els.video.classList.remove('fit-cover', 'fit-stretch');
    if (mode === 'cover') this.els.video.classList.add('fit-cover');
    if (mode === 'stretch') this.els.video.classList.add('fit-stretch');
    if (!silent) this.renderPopoverIfOpen();
  }

  setQuality(q) {
    if (!this.currentItem) return;
    const at = this.getCurrentTime();
    if (q === 'direct') {
      this.tried.add('transcode');
      this.offset = 0;
      this.pendingSeek = at;
      const url = resolveStreamUrl(this.currentItem);
      this.loadSource(url, this.currentItem.sourceType === 'hls' || /\.m3u8/i.test(url) ? 'hls' : 'direct');
      this.applyCueShift();
    } else if (q.startsWith('hls:') && this.hls) {
      this.hls.currentLevel = Number(q.slice(4));
    } else if (TRANSCODE_QUALITIES.includes(q)) {
      this.transcodeQuality = q;
      this.startTranscode(at);
    }
    this.renderPopoverIfOpen();
  }

  /* ---------------- Minuterie de mise en veille ---------------- */

  setSleepTimer(minutes) {
    this.cancelSleepTimer(true);
    if (minutes > 0) {
      this.sleep = { mode: 'minutes', endsAt: Date.now() + minutes * 60000, timer: setTimeout(() => this.fireSleep(), minutes * 60000) };
      this.onToast(`Mise en veille dans ${minutes} min`, 'info');
    } else if (minutes === -1) {
      this.sleep = { mode: 'end', endsAt: 0, timer: null };
      this.onToast('Arrêt à la fin de cette vidéo', 'info');
    } else {
      this.onToast('Minuterie désactivée', 'info');
    }
    this.renderPopoverIfOpen();
  }

  cancelSleepTimer(silent = false) {
    clearTimeout(this.sleep.timer);
    clearInterval(this.sleep.fade);
    this.sleep = { mode: 'off', endsAt: 0, timer: null };
    if (!silent) this.renderPopoverIfOpen();
  }

  /** Baisse progressivement le son pendant 8 s puis met en pause. */
  fireSleep() {
    const v = this.els.video;
    const startVol = v.volume;
    let step = 0;
    clearInterval(this.sleep.fade);
    this.sleep.fade = setInterval(() => {
      step++;
      v.volume = Math.max(0, startVol * (1 - step / 16));
      if (step >= 16) {
        clearInterval(this.sleep.fade);
        v.pause();
        v.volume = startVol;
        this.sleep = { mode: 'off', endsAt: 0, timer: null };
        this.onToast('Minuterie atteinte : lecture en pause. Bonne nuit !', 'info');
      }
    }, 500);
  }

  /* ---------------- Fin de vidéo et épisode suivant ---------------- */

  findNext() {
    const item = this.currentItem;
    if (!item) return null;
    if (item.series) {
      const eps = store.items
        .filter((i) => i.series === item.series && i.season != null)
        .sort((a, b) => (a.season - b.season) || ((a.episode || 0) - (b.episode || 0)));
      const idx = eps.findIndex((i) => i.id === item.id);
      if (idx >= 0 && idx + 1 < eps.length) return eps[idx + 1];
    }
    const qi = this.queue.findIndex((i) => i.id === item.id);
    if (qi >= 0 && qi + 1 < this.queue.length) return this.queue[qi + 1];
    return null;
  }

  updateNextButton() {
    if (!this.els.nextBtn) return;
    const next = this.findNext();
    this.els.nextBtn.classList.toggle('hidden', !next);
    if (next) this.els.nextBtn.title = `Suivant : ${next.title} (N)`;
  }

  playNext() {
    const next = this.findNext();
    if (!next) { this.onToast('Pas d’épisode suivant', 'info'); return; }
    if (this.currentItem) {
      const d = this.getDuration();
      if (d && this.getCurrentTime() > d * 0.9) store.setProgress(this.currentItem.id, { currentTime: d, duration: d, watched: true });
    }
    this.open(next, this.queue);
  }

  checkNextEpisodeCard() {
    if (!this.currentItem || !this.currentItem.series || this.nextCountdown) return;
    const d = this.getDuration();
    const remaining = d - this.getCurrentTime();
    if (d > 300 && remaining > 0 && remaining < 35) this.showNextCard(false);
  }

  showNextCard(autoplay) {
    const next = this.findNext();
    const card = this.els.nextCard;
    if (!next || !card) return;
    clearInterval(this.nextCountdown);
    let left = 10;
    const render = () => {
      card.replaceChildren();
      const label = document.createElement('span');
      label.className = 'next-label';
      label.textContent = 'Épisode suivant';
      const title = document.createElement('strong');
      title.textContent = next.title;
      const hint = document.createElement('span');
      hint.className = 'next-hint';
      hint.textContent = autoplay ? `Lecture dans ${left} s · Échap pour annuler` : 'Appuyez sur N ou cliquez';
      card.append(label, title, hint);
    };
    render();
    card.classList.add('visible');
    card.onclick = (ev) => { ev.stopPropagation(); this.playNext(); };
    this.nextCountdown = setInterval(() => {
      if (!autoplay) return;
      left--;
      if (left <= 0) {
        this.hideNextCard();
        this.playNext();
      } else {
        render();
      }
    }, 1000);
  }

  hideNextCard() {
    clearInterval(this.nextCountdown);
    this.nextCountdown = null;
    if (this.els.nextCard) this.els.nextCard.classList.remove('visible');
  }

  handleEnded() {
    if (!this.currentItem) return;
    const d = this.getDuration();
    // Un flux transcodé « se termine » aussi quand la connexion se coupe : on vérifie la position
    if (this.mode === 'transcode' && d && this.getCurrentTime() < d - 30) {
      this.startTranscode(this.getCurrentTime());
      return;
    }
    store.setProgress(this.currentItem.id, { currentTime: d, duration: d, watched: true });
    if (this.sleep.mode === 'end') {
      this.cancelSleepTimer(true);
      this.close();
      return;
    }
    const next = this.findNext();
    if (next && store.settings.autoPlayNext) this.showNextCard(true);
    else if (!next) this.bumpHud();
  }

  /* ---------------- Reprise et synchronisation ---------------- */

  saveCurrentProgress(force = false) {
    if (!this.currentItem || this.mode === 'embed' || this.mode === 'idle') return;
    const dur = this.getDuration();
    const cur = this.getCurrentTime();
    if (dur > 10 && cur > 3) {
      if (!force && this.els.video.paused && this._lastSaved === Math.floor(cur)) return;
      this._lastSaved = Math.floor(cur);
      store.setProgress(this.currentItem.id, { currentTime: cur, duration: dur });
      if (!this.currentItem.duration && dur && Number.isFinite(dur)) {
        store.updateItem(this.currentItem.id, { duration: Math.floor(dur) }, { userEdit: false });
      }
    }
  }

  syncRemoteState(stopped = false) {
    const v = this.els.video;
    remoteHub.broadcastState({
      title: stopped || !this.currentItem ? '' : this.currentItem.title,
      paused: stopped ? true : v.paused,
      currentTime: stopped ? 0 : Math.floor(this.getCurrentTime()),
      duration: stopped ? 0 : Math.floor(this.getDuration() || 0),
      volume: v.volume
    });
  }

  /* ---------------- Affichage ---------------- */

  renderTimeline(previewTime = null) {
    const dur = this.getDuration();
    const cur = previewTime !== null ? previewTime : this.getCurrentTime();
    const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
    this.els.progress.style.width = `${pct}%`;
    this.els.thumb.style.left = `${pct}%`;
    this.els.time.textContent = dur > 0 ? `${formatTimecode(cur)} / ${formatTimecode(dur)}` : (this.mode === 'idle' ? '' : `${formatTimecode(cur)} · Direct`);
    this.els.timeline.classList.toggle('disabled', !(dur > 0));
    this.els.timeline.setAttribute('aria-valuemin', '0');
    this.els.timeline.setAttribute('aria-valuemax', String(Math.floor(dur)));
    this.els.timeline.setAttribute('aria-valuenow', String(Math.floor(cur)));
    this.els.timeline.setAttribute('aria-valuetext', `${formatTimecode(cur)} sur ${formatTimecode(dur)}`);
    if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && dur > 0 && Number.isFinite(dur)) {
      try { navigator.mediaSession.setPositionState({ duration: dur, position: Math.min(cur, dur), playbackRate: this.playbackRate }); } catch { /* ignoré */ }
    }
  }

  updateBuffer() {
    const v = this.els.video;
    const dur = this.getDuration();
    if (!dur || !v.buffered.length) return;
    const end = (this.mode === 'transcode' ? this.offset : 0) + v.buffered.end(v.buffered.length - 1);
    this.els.buffer.style.width = `${Math.min(100, (end / dur) * 100)}%`;
  }

  updatePlayIcon() {
    this.els.playBtn.innerHTML = icon(this.els.video.paused ? 'play' : 'pause');
    this.els.playBtn.setAttribute('aria-label', this.els.video.paused ? 'Lecture' : 'Pause');
  }

  updateMuteIcon() {
    const muted = this.els.video.muted || this.els.video.volume === 0;
    this.els.muteBtn.innerHTML = icon(muted ? 'volumeMute' : 'volume');
  }

  showSpinner() {
    const box = this.els.centerFeedback;
    box.classList.remove('interactive');
    box.innerHTML = '<div class="player-spinner" role="status" aria-label="Chargement"></div>';
    box.classList.add('visible');
  }

  hideFeedback() {
    if (this.els.centerFeedback.classList.contains('interactive')) return;
    this.els.centerFeedback.classList.remove('visible');
  }

  clearError() {
    this.els.centerFeedback.classList.remove('visible', 'interactive');
  }

  flashCenter(kind) {
    const box = this.els.centerFeedback;
    if (box.classList.contains('interactive')) return;
    box.innerHTML = `<div class="player-flash">${icon(kind)}</div>`;
    box.classList.add('visible');
    clearTimeout(this._flashT);
    this._flashT = setTimeout(() => box.classList.remove('visible'), 450);
  }

  showChip(text, actionLabel, action) {
    const chip = this.els.chip;
    if (!chip) return;
    chip.replaceChildren();
    const span = document.createElement('span');
    span.textContent = text;
    chip.appendChild(span);
    if (actionLabel) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = actionLabel;
      b.addEventListener('click', (ev) => { ev.stopPropagation(); action(); this.hideChip(); });
      chip.appendChild(b);
    }
    chip.classList.add('visible');
    clearTimeout(this._chipT);
    this._chipT = setTimeout(() => this.hideChip(), 8000);
  }

  hideChip() {
    clearTimeout(this._chipT);
    if (this.els.chip) this.els.chip.classList.remove('visible');
  }

  bumpHud() {
    if (!this.els.overlay) return;
    this.els.overlay.classList.remove('hud-hidden');
    clearTimeout(this.hudTimer);
    if (!this.els.video.paused && this.mode !== 'embed') {
      this.hudTimer = setTimeout(() => {
        if (!this.els.popover.classList.contains('open')) {
          this.els.overlay.classList.add('hud-hidden');
        }
      }, 3200);
    }
  }

  togglePopover(force) {
    const open = force !== undefined ? force : !this.els.popover.classList.contains('open');
    this.els.popover.classList.toggle('open', open);
    if (open) {
      this.renderPopover();
      const first = this.els.popover.querySelector('.popover-opt.active') || this.els.popover.querySelector('.popover-opt');
      if (first) first.focus({ preventScroll: true });
    }
    this.bumpHud();
  }

  renderPopoverIfOpen() {
    if (this.els.popover && this.els.popover.classList.contains('open')) this.renderPopover();
  }

  renderPopover() {
    const v = this.els.video;
    const tracks = Array.from(v.textTracks || []);
    const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
    const fits = [{ id: 'contain', label: 'Original' }, { id: 'cover', label: 'Remplir' }, { id: 'stretch', label: 'Étirer' }];
    const sleepLeft = this.sleep.mode === 'minutes' ? Math.max(1, Math.round((this.sleep.endsAt - Date.now()) / 60000)) : 0;
    const sleeps = [
      { m: 0, label: 'Non', active: this.sleep.mode === 'off' },
      { m: 15, label: '15 min' },
      { m: 30, label: '30 min' },
      { m: 60, label: '1 h' },
      { m: -1, label: 'Fin de la vidéo', active: this.sleep.mode === 'end' }
    ];

    const qualities = [];
    if (this.hls && this.hls.levels && this.hls.levels.length > 1) {
      qualities.push({ id: 'hls:-1', label: 'Auto', active: this.hls.autoLevelEnabled });
      this.hls.levels.forEach((l, i) => qualities.push({ id: `hls:${i}`, label: l.height ? `${l.height}p` : `Niveau ${i + 1}`, active: !this.hls.autoLevelEnabled && this.hls.currentLevel === i }));
    } else if (this.currentItem && this.currentItem.transcodeUrl && companion.connected) {
      qualities.push({ id: 'direct', label: 'Original', active: this.mode !== 'transcode' });
      TRANSCODE_QUALITIES.forEach((q) => qualities.push({ id: q, label: `${q} (converti)`, active: this.mode === 'transcode' && this.transcodeQuality === q }));
    }
    const audio = this.audioOptions();
    const opt = (attrs, label, active) => `<button type="button" class="popover-opt${active ? ' active' : ''}" ${attrs} aria-pressed="${active ? 'true' : 'false'}">${esc(label)}</button>`;
    const delay = this.subtitleDelay;

    this.els.popover.innerHTML = `
      ${audio.length ? `<div><div class="popover-section-title">Langue audio</div><div class="popover-grid">
        ${audio.map((a) => opt(`data-audio="${esc(a.id)}"`, a.label, a.active)).join('')}</div></div>` : ''}
      <div>
        <div class="popover-section-title">Sous-titres</div>
        <div class="popover-grid">
          ${opt('data-sub="-1"', 'Désactivés', tracks.every((t) => t.mode !== 'showing'))}
          ${tracks.map((t, i) => opt(`data-sub="${i}"`, t.label || `Piste ${i + 1}`, t.mode === 'showing')).join('')}
          ${opt('data-action="load-sub"', '+ Fichier .srt / .vtt', false)}
        </div>
        ${tracks.length ? `<div class="popover-delay">
          <button type="button" class="popover-opt" data-delay="-0.1" title="Touche G">− 0,1 s</button>
          <span>Décalage : <strong>${delay > 0 ? '+' : ''}${delay.toFixed(1).replace('.', ',')} s</strong></span>
          <button type="button" class="popover-opt" data-delay="0.1" title="Touche H">+ 0,1 s</button>
          ${delay ? '<button type="button" class="popover-opt" data-delay="reset">Réinitialiser</button>' : ''}
        </div>` : ''}
      </div>
      ${qualities.length ? `<div><div class="popover-section-title">Qualité</div><div class="popover-grid">
        ${qualities.map((q) => opt(`data-quality="${esc(q.id)}"`, q.label, q.active)).join('')}</div></div>` : ''}
      <div>
        <div class="popover-section-title">Vitesse</div>
        <div class="popover-grid">${speeds.map((s) => opt(`data-speed="${s}"`, `${String(s).replace('.', ',')}×`, this.playbackRate === s)).join('')}</div>
      </div>
      <div>
        <div class="popover-section-title">Image</div>
        <div class="popover-grid">${fits.map((f) => opt(`data-fit="${f.id}"`, f.label, this.fitMode === f.id)).join('')}</div>
      </div>
      <div>
        <div class="popover-section-title">Mise en veille${sleepLeft ? ` · dans ${sleepLeft} min` : ''}</div>
        <div class="popover-grid">${sleeps.map((s) => opt(`data-sleep="${s.m}"`, s.label, s.active)).join('')}</div>
      </div>`;

    const p = this.els.popover;
    p.querySelectorAll('[data-audio]').forEach((b) => b.addEventListener('click', () => this.selectAudio(b.dataset.audio)));
    p.querySelectorAll('[data-sub]').forEach((b) => b.addEventListener('click', () => this.selectSubtitle(Number(b.dataset.sub))));
    p.querySelectorAll('[data-delay]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.delay === 'reset') { this.subtitleDelay = 0; this.applyCueShift(); this.renderPopover(); } else this.adjustSubtitleDelay(Number(b.dataset.delay));
    }));
    p.querySelectorAll('[data-quality]').forEach((b) => b.addEventListener('click', () => this.setQuality(b.dataset.quality)));
    p.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => this.setPlaybackRate(Number(b.dataset.speed))));
    p.querySelectorAll('[data-fit]').forEach((b) => b.addEventListener('click', () => this.setFitMode(b.dataset.fit)));
    p.querySelectorAll('[data-sleep]').forEach((b) => b.addEventListener('click', () => this.setSleepTimer(Number(b.dataset.sleep))));
    const loadBtn = p.querySelector('[data-action="load-sub"]');
    if (loadBtn) loadBtn.addEventListener('click', () => this.els.subInput.click());
  }

  updateMediaSession() {
    if (!('mediaSession' in navigator) || !this.currentItem) return;
    try {
      const art = posterFor(this.currentItem);
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: this.currentItem.title,
        artist: this.currentItem.series || this.currentItem.category || 'Keibstream',
        album: this.currentItem.saga || 'Keibstream',
        artwork: art && !art.startsWith('data:image/svg') ? [{ src: art, sizes: '512x512' }] : []
      });
      const ms = navigator.mediaSession;
      ms.setActionHandler('play', () => this.els.video.play());
      ms.setActionHandler('pause', () => this.els.video.pause());
      ms.setActionHandler('seekbackward', () => this.seekDelta(-10));
      ms.setActionHandler('seekforward', () => this.seekDelta(10));
      ms.setActionHandler('seekto', (d) => { if (d && Number.isFinite(d.seekTime)) this.seekTo(d.seekTime); });
      ms.setActionHandler('nexttrack', this.findNext() ? () => this.playNext() : null);
    } catch { /* action non prise en charge */ }
  }

  /* ---------------- Clavier et télécommande TV ---------------- */

  /** Gère une touche quand le lecteur est ouvert ; renvoie true si elle a été utilisée. */
  handleKey(e) {
    if (!this.isOpen) return false;
    const key = e.key;
    const lower = key.length === 1 ? key.toLowerCase() : key;
    const onButton = e.target && e.target.closest && e.target.closest('button, [role="slider"], input');

    // Menu d'options ouvert : flèches pour se déplacer, Entrée pour choisir
    if (this.els.popover.classList.contains('open')) {
      if (key === 'Escape' || key === 'Backspace') { this.togglePopover(false); this.els.settingsBtn.focus(); return true; }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) {
        const opts = Array.from(this.els.popover.querySelectorAll('button'));
        const idx = opts.indexOf(document.activeElement);
        const nextIdx = key === 'ArrowUp' || key === 'ArrowLeft' ? Math.max(0, idx - 1) : Math.min(opts.length - 1, idx + 1);
        opts[nextIdx < 0 ? 0 : nextIdx]?.focus();
        return true;
      }
      return false;
    }

    if (this.nextCountdown && key === 'Escape') { this.hideNextCard(); return true; }
    if (this.els.centerFeedback.classList.contains('interactive') && (key === 'Enter' || key === ' ')) return false;

    switch (lower) {
      case ' ':
      case 'k':
        if (onButton && key === ' ' && e.target !== this.els.playBtn) return false;
        this.togglePlay();
        return true;
      case 'Enter':
        if (onButton) return false;
        this.togglePlay();
        return true;
      case 'ArrowRight':
      case 'l':
        if (onButton && e.target.closest('.player-top')) return false;
        this.seekDelta(e.shiftKey ? 30 : 10);
        return true;
      case 'ArrowLeft':
      case 'j':
        if (onButton && e.target.closest('.player-top')) return false;
        this.seekDelta(e.shiftKey ? -30 : -10);
        return true;
      case 'ArrowUp':
        if (document.documentElement.dataset.mode === 'tv') {
          // En mode TV, Haut fait apparaître les commandes et donne le focus au bouton lecture
          this.bumpHud();
          if (!onButton) { this.els.playBtn.focus(); return true; }
          return false;
        }
        this.changeVolume(0.1);
        return true;
      case 'ArrowDown':
        if (document.documentElement.dataset.mode === 'tv') { this.bumpHud(); return false; }
        this.changeVolume(-0.1);
        return true;
      case 'f': this.toggleFullscreen(); return true;
      case 'm': this.toggleMute(); return true;
      case 'p': this.togglePip(); return true;
      case 'c': this.togglePopover(); return true;
      case 's': this.cycleSubtitles(); return true;
      case 'n': this.playNext(); return true;
      case 'g': this.adjustSubtitleDelay(-0.1); return true;
      case 'h': this.adjustSubtitleDelay(0.1); return true;
      case 'Home': this.seekTo(0); return true;
      default:
        if (/^[0-9]$/.test(key) && this.isSeekable()) {
          this.seekTo(this.getDuration() * Number(key) / 10);
          return true;
        }
        return false;
    }
  }
}
