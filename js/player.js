/* ==========================================================================
   Keibstream Cinema OS — Pro Universal Video Player
   HTML5 + HLS.js + Auto NAS Transcode Fallback + SRT/VTT Subtitles +
   Media Session + PiP + AirPlay/Chromecast/DLNA + Mobile Touch + TV Remote
   ========================================================================== */

import { store } from './storage.js';
import { companion, resolveStreamUrl, isNativeVideoItem, formatTimecode } from './sources.js';
import { casting } from './casting.js';
import { remoteHub } from './remote.js';
import { icon } from './icons.js';

/**
 * Convert standard .srt subtitle text into browser-native WebVTT format.
 */
export function srtToWebVtt(srtText) {
  const normalized = String(srtText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  if (normalized.startsWith('WEBVTT')) return normalized;

  const converted = normalized
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2 --> $3.$4');

  return `WEBVTT\n\n${converted}\n`;
}

export class CinemaPlayer {
  constructor(onToast, onOpenCastDrawer) {
    this.onToast = onToast || (() => {});
    this.onOpenCastDrawer = onOpenCastDrawer || (() => {});
    this.currentItem = null;
    this.queue = [];
    this.hls = null;
    this.hudTimer = null;
    this.progressTimer = null;
    this.sleepTimer = null;
    this.sleepMinutes = 0;
    this.fitMode = 'contain'; // contain | cover | stretch
    this.playbackRate = 1;
    this.quality = 'original';
    this.triedTranscode = false;
    this.isOpen = false;
    this.lastTapTime = 0;
    this.subtitleUrls = [];
    this.els = {};
  }

  mount() {
    this.els = {
      overlay: document.getElementById('player-overlay'),
      stage: document.getElementById('player-stage'),
      video: document.getElementById('player-video'),
      iframe: document.getElementById('player-iframe'),
      castStage: document.getElementById('player-cast-stage'),
      title: document.getElementById('player-title'),
      subtitle: document.getElementById('player-subtitle'),
      playBtn: document.getElementById('player-play-btn'),
      backBtn: document.getElementById('player-back-btn'),
      rewBtn: document.getElementById('player-rew-btn'),
      fwdBtn: document.getElementById('player-fwd-btn'),
      muteBtn: document.getElementById('player-mute-btn'),
      volume: document.getElementById('player-volume'),
      time: document.getElementById('player-time'),
      timeline: document.getElementById('player-timeline'),
      buffer: document.getElementById('player-buffer'),
      progress: document.getElementById('player-progress'),
      thumb: document.getElementById('player-thumb'),
      tooltip: document.getElementById('player-tooltip'),
      centerFeedback: document.getElementById('player-center-feedback'),
      seekLeft: document.getElementById('seek-toast-left'),
      seekRight: document.getElementById('seek-toast-right'),
      pipBtn: document.getElementById('player-pip-btn'),
      fsBtn: document.getElementById('player-fs-btn'),
      castBtn: document.getElementById('player-cast-btn'),
      airplayBtn: document.getElementById('player-airplay-btn'),
      settingsBtn: document.getElementById('player-settings-btn'),
      popover: document.getElementById('player-popover'),
      subInput: document.getElementById('player-sub-input'),
      nativeControlsBar: document.getElementById('player-bottom')
    };

    this.bindEvents();
    this.bindRemoteCommands();
  }

  bindEvents() {
    const v = this.els.video;

    this.els.backBtn.addEventListener('click', () => this.close());
    this.els.playBtn.addEventListener('click', () => this.togglePlay());
    this.els.rewBtn.addEventListener('click', () => this.seekDelta(-10));
    this.els.fwdBtn.addEventListener('click', () => this.seekDelta(10));
    this.els.muteBtn.addEventListener('click', () => this.toggleMute());
    this.els.fsBtn.addEventListener('click', () => this.toggleFullscreen());
    this.els.pipBtn.addEventListener('click', () => this.togglePip());
    this.els.castBtn.addEventListener('click', () => this.onOpenCastDrawer(this.currentItem));

    this.els.airplayBtn.addEventListener('click', () => {
      try {
        casting.triggerAirPlay(v);
      } catch (err) {
        this.onToast(err.message, 'info');
      }
    });

    this.els.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.els.popover.classList.toggle('open');
      this.renderPopover();
    });

    this.els.volume.addEventListener('input', (e) => {
      v.volume = Number(e.target.value);
      v.muted = v.volume === 0;
      this.updateMuteIcon();
    });

    // Click & double-tap on video stage
    v.addEventListener('click', (e) => {
      this.els.popover.classList.remove('open');
      const now = Date.now();
      if (now - this.lastTapTime < 280) {
        const rect = v.getBoundingClientRect();
        const isLeft = (e.clientX - rect.left) < rect.width / 2;
        this.seekDelta(isLeft ? -10 : 10);
      } else {
        this.togglePlay();
      }
      this.lastTapTime = now;
    });

    // Timeline scrubbing & hover timecode preview
    const scrubToEvent = (ev) => {
      if (!v.duration || !Number.isFinite(v.duration)) return;
      const rect = this.els.timeline.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
      v.currentTime = ratio * v.duration;
      this.updateTimeline();
    };

    let dragging = false;
    this.els.timeline.addEventListener('pointerdown', (e) => {
      dragging = true;
      this.els.timeline.setPointerCapture(e.pointerId);
      scrubToEvent(e);
    });
    this.els.timeline.addEventListener('pointermove', (e) => {
      if (v.duration && Number.isFinite(v.duration)) {
        const rect = this.els.timeline.getBoundingClientRect();
        const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
        this.els.tooltip.style.left = `${ratio * 100}%`;
        this.els.tooltip.textContent = formatTimecode(ratio * v.duration);
        this.els.tooltip.classList.add('active');
      }
      if (dragging) scrubToEvent(e);
    });
    this.els.timeline.addEventListener('pointerup', () => { dragging = false; });
    this.els.timeline.addEventListener('pointerleave', () => {
      dragging = false;
      this.els.tooltip.classList.remove('active');
    });

    // Video lifecycle events
    v.addEventListener('play', () => {
      this.updatePlayIcon();
      this.hideFeedback();
      this.syncRemoteState();
    });
    v.addEventListener('pause', () => {
      this.updatePlayIcon();
      this.saveCurrentProgress();
      this.syncRemoteState();
    });
    v.addEventListener('waiting', () => this.showSpinner());
    v.addEventListener('playing', () => this.hideFeedback());
    v.addEventListener('timeupdate', () => this.updateTimeline());
    v.addEventListener('progress', () => this.updateBuffer());
    v.addEventListener('loadedmetadata', () => {
      this.updateTimeline();
      if (this.currentItem && Number.isFinite(v.duration) && v.duration > 0) {
        const prog = store.getProgress(this.currentItem.id);
        if (prog.currentTime > 12 && prog.currentTime < v.duration - 20) {
          v.currentTime = prog.currentTime;
          this.onToast(`Reprise à ${formatTimecode(prog.currentTime)}`, 'info');
        }
      }
      this.updateMediaSession();
    });
    v.addEventListener('ended', () => {
      if (this.currentItem) {
        store.setProgress(this.currentItem.id, {
          currentTime: v.duration || 0,
          duration: v.duration || 0,
          watched: true
        });
      }
      if (this.sleepMinutes === -1) {
        this.sleepMinutes = 0;
        this.close();
        return;
      }
      this.playNextInQueue();
    });

    // Automatic Server Transcoding Fallback if browser can't decode MKV/AVI/HEVC
    v.addEventListener('error', () => {
      if (!this.isOpen || !this.currentItem) return;
      if (!this.triedTranscode && this.currentItem.transcodeUrl && companion.connected) {
        this.triedTranscode = true;
        this.onToast('Codec non natif détecté — bascule automatique vers le transcodage NAS FFmpeg...', 'info');
        const url = resolveStreamUrl(this.currentItem, { preferTranscode: true, quality: '1080p' });
        this.loadVideoSource(url, false);
      } else {
        this.hideFeedback();
        this.onToast('Impossible de lire ce flux directement. Essayez un lecteur externe (VLC / Infuse) ou le serveur NAS.', 'error');
      }
    });

    // Local subtitle file upload (.srt or .vtt)
    this.els.subInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const text = await file.text();
      const vtt = srtToWebVtt(text);
      const blobUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt;charset=utf-8' }));
      this.subtitleUrls.push(blobUrl);
      this.attachSubtitleTrack(file.name.replace(/\.[^.]+$/, ''), blobUrl, 'fr', true);
      this.onToast(`Sous-titres chargés : ${file.name}`, 'success');
      this.renderPopover();
      e.target.value = '';
    });

    // Auto-hide HUD on mouse inactivity
    this.els.overlay.addEventListener('mousemove', () => this.bumpHud());
    this.els.overlay.addEventListener('touchstart', () => this.bumpHud(), { passive: true });
  }

  bindRemoteCommands() {
    remoteHub.onCommand((cmd) => {
      if (!cmd || !cmd.type) return;
      switch (cmd.type) {
        case 'ping':
          this.syncRemoteState();
          break;
        case 'playMedia':
          if (cmd.item) this.open(cmd.item);
          break;
        case 'play':
          this.els.video.play().catch(() => {});
          break;
        case 'pause':
          this.els.video.pause();
          break;
        case 'toggle':
          this.togglePlay();
          break;
        case 'seek':
          if (Number.isFinite(cmd.time)) this.els.video.currentTime = Math.max(0, cmd.time);
          break;
        case 'seekDelta':
          this.seekDelta(Number(cmd.delta) || 10);
          break;
        case 'volume':
          this.els.video.volume = Math.min(1, Math.max(0, Number(cmd.volume)));
          this.els.volume.value = this.els.video.volume;
          this.updateMuteIcon();
          break;
        case 'mute':
          this.toggleMute();
          break;
        case 'stop':
          this.close();
          break;
      }
    });
  }

  async open(item, queue = []) {
    if (!item) return;

    // If a paired TV or DLNA device is currently active as remote target, cast directly to it!
    if (casting.activeTarget && casting.activeTarget.kind === 'tv-remote' && remoteHub.role === 'controller') {
      try {
        await casting.castToPairedTv(item);
        this.onToast(`Lancé sur ${casting.activeTarget.name}`, 'success');
        return;
      } catch (err) {
        this.onToast(err.message, 'error');
      }
    }

    if (casting.activeTarget && casting.activeTarget.kind === 'dlna') {
      try {
        await casting.castToDlna(casting.activeTarget.id, item);
        this.onToast(`Diffusé en DLNA sur ${casting.activeTarget.name}`, 'success');
        return;
      } catch (err) {
        this.onToast(err.message, 'error');
      }
    }

    // Drive folder opens in new tab cleanly
    if (item.sourceType === 'drive-folder') {
      window.open(item.url, '_blank', 'noopener');
      this.onToast('Ouverture du dossier Google Drive dans un nouvel onglet', 'info');
      return;
    }

    this.cleanupTracks();
    this.currentItem = item;
    this.queue = queue;
    this.triedTranscode = false;
    this.quality = 'original';
    this.isOpen = true;

    this.els.title.textContent = item.title;
    this.els.subtitle.textContent = [
      item.year,
      item.category,
      item.quality,
      item.sourceType === 'nas' ? 'Serveur NAS' : item.sourceType === 'drive' ? 'Google Drive' : item.sourceType === 'webdav' ? 'WebDAV' : ''
    ].filter(Boolean).join(' • ');

    this.els.overlay.classList.add('open');
    this.els.castStage.classList.remove('visible');
    this.els.popover.classList.remove('open');
    this.bumpHud();

    const native = isNativeVideoItem(item);
    const url = resolveStreamUrl(item);

    if (native) {
      this.els.iframe.classList.add('hidden');
      this.els.iframe.src = '';
      this.els.video.classList.remove('hidden');
      this.els.nativeControlsBar.classList.remove('hidden');
      this.els.airplayBtn.classList.toggle('hidden', !casting.capabilities.airplay);

      // Attach any server-detected subtitles
      if (Array.isArray(item.subtitles)) {
        item.subtitles.forEach((sub, idx) => {
          this.attachSubtitleTrack(sub.label || `Sous-titres ${idx + 1}`, sub.url, sub.lang || 'fr', idx === 0);
        });
      }

      this.showSpinner();
      this.loadVideoSource(url, item.sourceType === 'hls' || /\.m3u8(\?|$)/i.test(url));

      clearInterval(this.progressTimer);
      this.progressTimer = setInterval(() => {
        this.saveCurrentProgress();
        this.syncRemoteState();
      }, 5000);
    } else {
      // Embed mode (Google Drive preview, YouTube, Vimeo)
      this.destroyHls();
      this.els.video.pause();
      this.els.video.src = '';
      this.els.video.classList.add('hidden');
      this.els.nativeControlsBar.classList.add('hidden');
      this.els.iframe.classList.remove('hidden');
      this.els.iframe.src = url;
      this.hideFeedback();

      // Mark progress for embed playback after 6s
      clearInterval(this.progressTimer);
      this.progressTimer = setTimeout(() => {
        if (this.isOpen && this.currentItem && this.currentItem.id === item.id) {
          store.setProgress(item.id, { currentTime: 60, duration: item.duration || 5400 });
        }
      }, 6000);
    }
  }

  loadVideoSource(url, isHls = false) {
    const v = this.els.video;
    this.destroyHls();

    if (isHls && window.Hls && window.Hls.isSupported()) {
      this.hls = new window.Hls({ enableWorker: true, lowLatencyMode: true });
      this.hls.loadSource(url);
      this.hls.attachMedia(v);
      this.hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        v.playbackRate = this.playbackRate;
        v.play().catch(() => {});
      });
      this.hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (data && data.fatal) {
          this.onToast('Erreur de flux HLS — reconnexion...', 'error');
        }
      });
    } else {
      v.src = url;
      v.load();
      v.playbackRate = this.playbackRate;
      v.play().catch(() => {
        // Autoplay may require gesture on some TVs/mobile browsers
        this.hideFeedback();
        this.updatePlayIcon();
      });
    }
  }

  destroyHls() {
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
  }

  attachSubtitleTrack(label, url, lang = 'fr', active = false) {
    const track = document.createElement('track');
    track.kind = 'subtitles';
    track.label = label;
    track.srclang = lang;
    track.src = url;
    track.default = active;
    this.els.video.appendChild(track);
    setTimeout(() => {
      const tracks = this.els.video.textTracks;
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].mode = (active && i === tracks.length - 1) ? 'showing' : 'disabled';
      }
    }, 80);
  }

  cleanupTracks() {
    this.els.video.querySelectorAll('track').forEach((t) => t.remove());
    this.subtitleUrls.forEach((u) => URL.revokeObjectURL(u));
    this.subtitleUrls = [];
  }

  close() {
    if (!this.isOpen) return;
    this.saveCurrentProgress();
    this.isOpen = false;
    clearInterval(this.progressTimer);
    clearTimeout(this.hudTimer);
    clearTimeout(this.sleepTimer);
    this.destroyHls();
    this.els.video.pause();
    this.els.video.removeAttribute('src');
    this.els.video.load();
    this.els.iframe.src = '';
    this.els.overlay.classList.remove('open', 'hud-hidden');
    this.els.popover.classList.remove('open');
    this.cleanupTracks();
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    this.syncRemoteState(true);
  }

  togglePlay() {
    const v = this.els.video;
    if (v.classList.contains('hidden')) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
    this.bumpHud();
  }

  seekDelta(seconds) {
    const v = this.els.video;
    if (v.classList.contains('hidden') || !Number.isFinite(v.duration)) return;
    v.currentTime = Math.min(v.duration, Math.max(0, v.currentTime + seconds));
    this.updateTimeline();
    const toast = seconds < 0 ? this.els.seekLeft : this.els.seekRight;
    toast.textContent = `${seconds > 0 ? '+' : ''}${seconds}s`;
    toast.classList.add('visible');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.remove('visible'), 650);
    this.bumpHud();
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
      this.onToast('PiP indisponible : ' + err.message, 'error');
    }
  }

  toggleFullscreen() {
    if (!document.fullscreenElement) {
      this.els.overlay.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  setPlaybackRate(rate) {
    this.playbackRate = rate;
    this.els.video.playbackRate = rate;
    this.renderPopover();
    this.onToast(`Vitesse : ${rate}x`, 'info');
  }

  setFitMode(mode) {
    this.fitMode = mode;
    this.els.video.classList.remove('fit-cover', 'fit-stretch');
    if (mode === 'cover') this.els.video.classList.add('fit-cover');
    if (mode === 'stretch') this.els.video.classList.add('fit-stretch');
    this.renderPopover();
  }

  setQuality(q) {
    if (!this.currentItem) return;
    this.quality = q;
    const t = this.els.video.currentTime || 0;
    if (q === 'original') {
      this.loadVideoSource(resolveStreamUrl(this.currentItem, { preferTranscode: false }), this.currentItem.sourceType === 'hls');
    } else if (this.currentItem.transcodeUrl && companion.connected) {
      this.loadVideoSource(resolveStreamUrl(this.currentItem, { preferTranscode: true, quality: q }), false);
    } else if (this.hls && this.hls.levels && this.hls.levels.length) {
      const idx = q === 'auto' ? -1 : this.hls.levels.findIndex((l) => `${l.height}p` === q);
      this.hls.currentLevel = idx;
    }
    setTimeout(() => { if (t > 2) this.els.video.currentTime = t; }, 500);
    this.renderPopover();
    this.onToast(`Qualité : ${q}`, 'info');
  }

  setSleepTimer(minutes) {
    clearTimeout(this.sleepTimer);
    this.sleepMinutes = minutes;
    if (minutes > 0) {
      this.sleepTimer = setTimeout(() => {
        this.onToast('Minuterie de veille atteinte — mise en pause', 'info');
        this.els.video.pause();
        this.sleepMinutes = 0;
      }, minutes * 60 * 1000);
      this.onToast(`Minuterie de veille : ${minutes} min`, 'info');
    } else if (minutes === -1) {
      this.onToast('Arrêt automatique en fin de vidéo', 'info');
    } else {
      this.onToast('Minuterie désactivée', 'info');
    }
    this.renderPopover();
  }

  renderPopover() {
    const v = this.els.video;
    const tracks = Array.from(v.textTracks || []);
    const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];
    const fits = [
      { id: 'contain', label: 'Original' },
      { id: 'cover', label: 'Remplir (Cinéma)' },
      { id: 'stretch', label: 'Étirer' }
    ];
    const sleeps = [
      { m: 0, label: 'Off' },
      { m: 15, label: '15m' },
      { m: 30, label: '30m' },
      { m: 60, label: '60m' },
      { m: -1, label: 'Fin' }
    ];
    const hasTranscode = Boolean(this.currentItem && this.currentItem.transcodeUrl && companion.connected);
    const qualities = hasTranscode ? ['original', '1080p', '720p', '480p'] : ['original'];

    this.els.popover.innerHTML = `
      <div>
        <div class="popover-section-title">Vitesse de lecture</div>
        <div class="popover-grid">
          ${speeds.map((s) => `<button class="popover-opt ${this.playbackRate === s ? 'active' : ''}" data-speed="${s}">${s}x</button>`).join('')}
        </div>
      </div>
      <div>
        <div class="popover-section-title">Format d’image</div>
        <div class="popover-grid">
          ${fits.map((f) => `<button class="popover-opt ${this.fitMode === f.id ? 'active' : ''}" data-fit="${f.id}">${f.label}</button>`).join('')}
        </div>
      </div>
      <div>
        <div class="popover-section-title">Qualité / Transcodage NAS</div>
        <div class="popover-grid">
          ${qualities.map((q) => `<button class="popover-opt ${this.quality === q ? 'active' : ''}" data-quality="${q}">${q === 'original' ? 'Direct Play' : q}</button>`).join('')}
        </div>
      </div>
      <div>
        <div class="popover-section-title">Sous-titres (SRT / VTT)</div>
        <div class="popover-grid">
          <button class="popover-opt ${tracks.every((t) => t.mode !== 'showing') ? 'active' : ''}" data-sub="-1">Désactivés</button>
          ${tracks.map((t, i) => `<button class="popover-opt ${t.mode === 'showing' ? 'active' : ''}" data-sub="${i}">${t.label || `Piste ${i + 1}`}</button>`).join('')}
          <button class="popover-opt" data-action="load-sub">+ Charger .srt/.vtt</button>
        </div>
      </div>
      <div>
        <div class="popover-section-title">Minuterie de veille</div>
        <div class="popover-grid">
          ${sleeps.map((s) => `<button class="popover-opt ${this.sleepMinutes === s.m ? 'active' : ''}" data-sleep="${s.m}">${s.label}</button>`).join('')}
        </div>
      </div>
    `;

    this.els.popover.querySelectorAll('[data-speed]').forEach((b) =>
      b.addEventListener('click', () => this.setPlaybackRate(Number(b.dataset.speed)))
    );
    this.els.popover.querySelectorAll('[data-fit]').forEach((b) =>
      b.addEventListener('click', () => this.setFitMode(b.dataset.fit))
    );
    this.els.popover.querySelectorAll('[data-quality]').forEach((b) =>
      b.addEventListener('click', () => this.setQuality(b.dataset.quality))
    );
    this.els.popover.querySelectorAll('[data-sleep]').forEach((b) =>
      b.addEventListener('click', () => this.setSleepTimer(Number(b.dataset.sleep)))
    );
    this.els.popover.querySelectorAll('[data-sub]').forEach((b) =>
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.sub);
        for (let i = 0; i < v.textTracks.length; i++) {
          v.textTracks[i].mode = i === idx ? 'showing' : 'disabled';
        }
        this.renderPopover();
      })
    );
    const loadBtn = this.els.popover.querySelector('[data-action="load-sub"]');
    if (loadBtn) loadBtn.addEventListener('click', () => this.els.subInput.click());
  }

  playNextInQueue() {
    if (!store.settings.autoPlayNext || !this.currentItem || !this.queue.length) return;
    const idx = this.queue.findIndex((i) => i.id === this.currentItem.id);
    if (idx >= 0 && idx + 1 < this.queue.length) {
      this.onToast(`Lecture suivante : ${this.queue[idx + 1].title}`, 'info');
      this.open(this.queue[idx + 1], this.queue);
    }
  }

  saveCurrentProgress() {
    if (!this.currentItem || this.els.video.classList.contains('hidden')) return;
    const v = this.els.video;
    if (Number.isFinite(v.duration) && v.duration > 10 && v.currentTime > 3) {
      store.setProgress(this.currentItem.id, {
        currentTime: v.currentTime,
        duration: v.duration
      });
    }
  }

  syncRemoteState(stopped = false) {
    const v = this.els.video;
    remoteHub.broadcastState({
      title: stopped ? '' : (this.currentItem ? this.currentItem.title : ''),
      paused: stopped ? true : v.paused,
      currentTime: stopped ? 0 : Math.floor(v.currentTime || 0),
      duration: stopped ? 0 : Math.floor(v.duration || 0),
      volume: v.volume
    });
  }

  updateTimeline() {
    const v = this.els.video;
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    const cur = v.currentTime || 0;
    const pct = dur > 0 ? (cur / dur) * 100 : 0;
    this.els.progress.style.width = `${pct}%`;
    this.els.thumb.style.left = `${pct}%`;
    this.els.time.textContent = `${formatTimecode(cur)} / ${formatTimecode(dur)}`;
  }

  updateBuffer() {
    const v = this.els.video;
    if (!v.duration || !v.buffered.length) return;
    const end = v.buffered.end(v.buffered.length - 1);
    this.els.buffer.style.width = `${Math.min(100, (end / v.duration) * 100)}%`;
  }

  updatePlayIcon() {
    this.els.playBtn.innerHTML = icon(this.els.video.paused ? 'play' : 'pause');
  }

  updateMuteIcon() {
    const muted = this.els.video.muted || this.els.video.volume === 0;
    this.els.muteBtn.innerHTML = icon(muted ? 'volumeMute' : 'volume');
  }

  showSpinner() {
    this.els.centerFeedback.innerHTML = '<div class="player-spinner"></div>';
    this.els.centerFeedback.classList.add('visible');
  }

  hideFeedback() {
    this.els.centerFeedback.classList.remove('visible');
  }

  bumpHud() {
    this.els.overlay.classList.remove('hud-hidden');
    clearTimeout(this.hudTimer);
    if (!this.els.video.paused && !this.els.video.classList.contains('hidden')) {
      this.hudTimer = setTimeout(() => {
        if (!this.els.popover.classList.contains('open')) {
          this.els.overlay.classList.add('hud-hidden');
        }
      }, 3200);
    }
  }

  updateMediaSession() {
    if (!('mediaSession' in navigator) || !this.currentItem) return;
    try {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: this.currentItem.title,
        artist: this.currentItem.category || 'Keibstream',
        album: this.currentItem.saga || 'Vidéothèque Keibstream',
        artwork: this.currentItem.poster ? [{ src: this.currentItem.poster, sizes: '512x512', type: 'image/jpeg' }] : []
      });
      navigator.mediaSession.setActionHandler('play', () => this.els.video.play());
      navigator.mediaSession.setActionHandler('pause', () => this.els.video.pause());
      navigator.mediaSession.setActionHandler('seekbackward', () => this.seekDelta(-10));
      navigator.mediaSession.setActionHandler('seekforward', () => this.seekDelta(10));
      navigator.mediaSession.setActionHandler('nexttrack', () => this.playNextInQueue());
    } catch { /* ignore unsupported MediaSession action */ }
  }
}
