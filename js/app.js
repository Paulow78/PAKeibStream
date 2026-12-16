/* ==========================================================================
   Keibstream Cinema OS — Application Controller & Event Wiring
   ========================================================================== */

import { store } from './storage.js';
import {
  companion,
  analyzeMediaUrl,
  scanWebDavSource,
  connectJellyfinSource,
  connectPlexSource,
  importM3UFromUrl,
  importM3UText,
  pickLocalNasFolder,
  rescanSavedLocalFolder,
  importLocalFileList,
  enrichItemWithTmdb,
  generatePosterDataUri
} from './sources.js';
import { casting } from './casting.js';
import { remoteHub } from './remote.js';
import { CinemaPlayer } from './player.js';
import { TvNavigationController } from './tv-nav.js';
import {
  renderHomeView,
  renderLibraryView,
  renderSourcesView,
  renderCastHubView,
  renderCastDrawerContent,
  renderDetailModal,
  renderAddEditModal,
  renderSettingsModal,
  renderTvReceiverOverlay
} from './ui.js';
import { icon } from './icons.js';

const state = {
  route: 'home',          // home | library | favorites | sources | cast
  category: 'all',
  sourceFilter: 'all',
  sort: 'recent',
  viewMode: 'grid',       // grid | list
  search: '',
  sourceTab: 'nas',
  castDrawerItem: null,
  deferredInstallPrompt: null
};

const els = {};
let player;
let tvNav;

/* --- Toast Notifications --- */
function showToast(message, type = 'info') {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(type === 'success' ? 'check' : type === 'error' ? 'x' : 'info')}<span>${message}</span>`;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    el.style.transition = 'opacity 200ms, transform 200ms';
    setTimeout(() => el.remove(), 220);
  }, 3400);
}

/* --- Modals & Drawers --- */
function openModal(html, narrow = false) {
  els.modalPanel.classList.toggle('narrow', narrow);
  els.modalPanel.innerHTML = html;
  els.modalBackdrop.classList.add('open');
  wireModalContent();
}

function closeModal() {
  els.modalBackdrop.classList.remove('open');
}

function openCastDrawer(item = null) {
  state.castDrawerItem = item;
  els.drawerPanel.innerHTML = renderCastDrawerContent(item);
  els.drawerBackdrop.classList.add('open');
  els.drawerPanel.classList.add('open');
  wireCastDrawer();
}

function closeCastDrawer() {
  els.drawerBackdrop.classList.remove('open');
  els.drawerPanel.classList.remove('open');
}

async function openTvReceiverModal() {
  const prevTvMode = Boolean(store.settings.tvMode);
  tvNav.setTvMode(true);
  await store.updateSettings({ tvMode: true });
  const info = await remoteHub.startReceiver();
  els.tvReceiverModal.innerHTML = renderTvReceiverOverlay(info);
  els.tvReceiverModal.classList.add('open');
  document.getElementById('tv-recv-browse')?.addEventListener('click', () => {
    els.tvReceiverModal.classList.remove('open');
    showToast(`Récepteur TV actif en arrière-plan (Code : ${info.code})`, 'success');
    tvNav.focusFirstVisible();
  });
  document.getElementById('tv-recv-close')?.addEventListener('click', async () => {
    els.tvReceiverModal.classList.remove('open');
    remoteHub.disconnect();
    if (!prevTvMode) {
      await store.updateSettings({ tvMode: false });
      applyThemeAndMode();
    }
  });
}

/* --- Navigation & Shell State --- */
function applyThemeAndMode() {
  document.documentElement.dataset.theme = store.settings.theme || 'dark';
  tvNav.setTvMode(Boolean(store.settings.tvMode));
}

function updateChrome() {
  // Active nav buttons (sidebar + mobile nav)
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nav === state.route);
  });

  // Counts
  const libBadge = document.getElementById('badge-lib-count');
  const favBadge = document.getElementById('badge-fav-count');
  const srcBadge = document.getElementById('badge-src-count');
  if (libBadge) libBadge.textContent = store.items.length;
  if (favBadge) favBadge.textContent = store.items.filter((i) => i.favorite).length;
  if (srcBadge) srcBadge.textContent = store.sources.length;

  // Profile chip
  const prof = store.getActiveProfile();
  const av = document.getElementById('topbar-avatar');
  const nm = document.getElementById('topbar-profile-name');
  if (av) { av.textContent = prof.initials; av.style.background = prof.color; }
  if (nm) nm.textContent = prof.name;

  // Companion server indicator
  const srvDot = document.getElementById('sidebar-srv-dot');
  const srvMeta = document.getElementById('sidebar-srv-meta');
  if (srvDot) srvDot.classList.toggle('online', companion.connected);
  if (srvMeta) srvMeta.textContent = companion.connected ? (companion.info?.hostname || 'Connecté') : 'Mode PWA local';

  // Cast indicator button
  const castTopBtn = document.getElementById('topbar-cast-btn');
  const castLabel = document.getElementById('topbar-cast-label');
  if (castTopBtn && castLabel) {
    const active = casting.activeTarget || (remoteHub.role === 'controller' ? { name: `TV ${remoteHub.code}` } : null);
    castTopBtn.classList.toggle('active-cast', Boolean(active));
    castLabel.textContent = active ? active.name : 'Diffuser TV';
  }

  // TV mode toggle pill
  const tvBtn = document.getElementById('topbar-tv-btn');
  if (tvBtn) tvBtn.classList.toggle('active-cast', Boolean(store.settings.tvMode));
}

function navigate(route) {
  state.route = route;
  renderMainView();
  updateChrome();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function renderMainView() {
  let html = '';
  switch (state.route) {
    case 'home': html = renderHomeView(state); break;
    case 'library': html = renderLibraryView(state, false); break;
    case 'favorites': html = renderLibraryView(state, true); break;
    case 'sources': html = renderSourcesView(state); break;
    case 'cast': html = renderCastHubView(); break;
    default: html = renderHomeView(state);
  }
  els.view.innerHTML = html;
  wireViewHandlers();
}

/* --- View Event Wiring --- */
function wireViewHandlers() {
  // Graceful fallback for any unreachable external/offline poster image
  els.view.querySelectorAll('img[data-fallback-title]').forEach((img) => {
    img.addEventListener('error', () => {
      if (img.dataset.fallbackApplied) return;
      img.dataset.fallbackApplied = '1';
      img.src = generatePosterDataUri(img.dataset.fallbackTitle, img.dataset.fallbackSub || 'Keibstream');
    });
  });

  // Navigation shortcuts inside views
  els.view.querySelectorAll('[data-nav]').forEach((b) =>
    b.addEventListener('click', () => navigate(b.dataset.nav))
  );

  // Open modal shortcuts
  els.view.querySelectorAll('[data-open-modal="add-media"]').forEach((b) =>
    b.addEventListener('click', () => openModal(renderAddEditModal(null), true))
  );

  // Media card click -> open details (unless an action button was clicked)
  els.view.querySelectorAll('.media-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-action]')) return;
      const item = store.items.find((i) => i.id === card.dataset.mediaId);
      if (item) openModal(renderDetailModal(item));
    });
  });

  // Action buttons (play, cast, favorite, details)
  els.view.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const action = btn.dataset.action;
      const item = store.items.find((i) => i.id === btn.dataset.id);
      if (!item) return;

      if (action === 'play') {
        player.open(item, store.items);
      } else if (action === 'cast') {
        openCastDrawer(item);
      } else if (action === 'favorite') {
        const fav = await store.toggleFavorite(item.id);
        showToast(fav ? `« ${item.title} » ajouté aux favoris` : 'Retiré des favoris', 'info');
      } else if (action === 'details') {
        openModal(renderDetailModal(item));
      }
    });
  });

  // Library filters
  els.view.querySelectorAll('[data-filter-cat]').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.category = chip.dataset.filterCat;
      renderMainView();
    });
  });
  document.getElementById('lib-source-filter')?.addEventListener('change', (e) => {
    state.sourceFilter = e.target.value;
    renderMainView();
  });
  document.getElementById('lib-sort')?.addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderMainView();
  });
  document.getElementById('toggle-view-mode')?.addEventListener('click', () => {
    state.viewMode = state.viewMode === 'grid' ? 'list' : 'grid';
    renderMainView();
  });

  // Sources Hub handlers
  els.view.querySelectorAll('[data-source-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.sourceTab = tab.dataset.sourceTab;
      renderMainView();
    });
  });

  els.view.querySelectorAll('[data-nas-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pathIn = document.getElementById('nas-path');
      const nameIn = document.getElementById('nas-name');
      if (pathIn) pathIn.value = btn.dataset.nasPreset;
      if (nameIn && !nameIn.value) nameIn.value = btn.dataset.nasName;
    });
  });

  document.getElementById('form-server-connect')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = document.getElementById('srv-url-input').value.trim();
    await store.updateSettings({ serverUrl: url });
    const info = await companion.checkHealth(url);
    if (info) {
      const count = await companion.syncFromServer();
      showToast(`Serveur NAS connecté (${info.hostname}) — ${count} médias synchronisés`, 'success');
    } else {
      showToast('Impossible de joindre le serveur Keibstream à cette adresse', 'error');
    }
    updateChrome();
    renderMainView();
  });

  document.getElementById('btn-sync-server')?.addEventListener('click', async () => {
    try {
      const count = await companion.syncFromServer();
      showToast(`Bibliothèque synchronisée (${count} médias)`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-rescan-server')?.addEventListener('click', async () => {
    try {
      showToast('Scan des dossiers NAS en cours...', 'info');
      const res = await companion.rescanServer();
      showToast(`Scan terminé : ${res.totalItems || 0} vidéos indexées`, 'success');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('form-nas-folder')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('nas-name').value.trim();
    const folderPath = document.getElementById('nas-path').value.trim();
    try {
      const res = await companion.addNasFolderSource(name, folderPath);
      await store.addSource({
        id: res.source?.id,
        name,
        type: 'nas-folder',
        config: { path: folderPath },
        itemCount: res.scanned || 0
      });
      showToast(`Dossier NAS « ${name} » indexé (${res.scanned || 0} vidéos)`, 'success');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-pick-local-folder')?.addEventListener('click', async () => {
    try {
      const count = await pickLocalNasFolder();
      showToast(`${count} vidéos importées depuis le dossier local / NAS monté`, 'success');
      renderMainView();
    } catch (err) {
      if (err.message === 'UNSUPPORTED_DIR_PICKER') {
        document.getElementById('hidden-dir-input').click();
      } else if (err.name !== 'AbortError') {
        showToast(err.message, 'error');
      }
    }
  });

  document.getElementById('btn-pick-local-files')?.addEventListener('click', () => {
    document.getElementById('hidden-files-input').click();
  });

  document.getElementById('form-webdav')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      showToast('Scan WebDAV en cours...', 'info');
      const count = await scanWebDavSource({
        name: document.getElementById('wd-name').value,
        url: document.getElementById('wd-url').value,
        username: document.getElementById('wd-user').value,
        password: document.getElementById('wd-pass').value
      });
      showToast(`WebDAV connecté : ${count} vidéos ajoutées`, 'success');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('form-jellyfin')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      showToast('Connexion à Jellyfin / Emby...', 'info');
      const count = await connectJellyfinSource({
        name: document.getElementById('jf-name').value,
        serverUrl: document.getElementById('jf-url').value,
        apiKey: document.getElementById('jf-key').value,
        userId: document.getElementById('jf-user').value
      });
      showToast(`Jellyfin / Emby synchronisé : ${count} titres importés`, 'success');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('form-plex')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      showToast('Connexion à Plex...', 'info');
      const count = await connectPlexSource({
        name: document.getElementById('px-name').value,
        serverUrl: document.getElementById('px-url').value,
        token: document.getElementById('px-token').value
      });
      showToast(`Plex synchronisé : ${count} titres importés`, 'success');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('form-iptv')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const count = await importM3UFromUrl({
        name: document.getElementById('iptv-name').value,
        url: document.getElementById('iptv-url').value
      });
      showToast(`Playlist IPTV importée (${count} flux)`, 'success');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-upload-m3u')?.addEventListener('click', () => {
    document.getElementById('hidden-m3u-input').click();
  });

  els.view.querySelectorAll('[data-rescan-local]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const src = store.sources.find((s) => s.id === btn.dataset.rescanLocal);
      if (!src) return;
      try {
        const count = await rescanSavedLocalFolder(src);
        showToast(`Dossier « ${src.name} » actualisé (${count} vidéos)`, 'success');
        renderMainView();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  els.view.querySelectorAll('[data-remove-source]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.removeSource;
      if (!confirm('Supprimer cette source et ses vidéos importées ?')) return;
      await companion.deleteServerSource(id);
      await store.removeSource(id, true);
      showToast('Source supprimée', 'info');
      renderMainView();
    });
  });

  document.getElementById('btn-export-m3u')?.addEventListener('click', () => {
    casting.downloadM3UPlaylist(store.items);
    showToast('Playlist keibstream-tv.m3u téléchargée', 'success');
  });

  // Cast Hub View handlers
  document.getElementById('btn-start-tv-receiver')?.addEventListener('click', () => openTvReceiverModal());

  document.getElementById('btn-discover-dlna')?.addEventListener('click', async () => {
    try {
      showToast('Recherche SSDP des Smart TVs sur le réseau...', 'info');
      const list = await casting.discoverDlnaDevices();
      showToast(list.length ? `${list.length} appareil(s) DLNA détecté(s)` : 'Aucun appareil DLNA détecté pour l’instant', list.length ? 'success' : 'info');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  els.view.querySelectorAll('[data-select-dlna]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dev = casting.dlnaDevices.find((d) => d.id === btn.dataset.selectDlna);
      if (!dev) return;
      if (casting.activeTarget?.id === dev.id) {
        casting.clearTarget();
        showToast('TV DLNA déconnectée', 'info');
      } else {
        casting.activeTarget = { kind: 'dlna', id: dev.id, name: dev.name, device: dev };
        casting.emit();
        showToast(`TV sélectionnée : ${dev.name}. Cliquez sur un film pour le diffuser !`, 'success');
      }
      renderMainView();
    });
  });

  els.view.querySelectorAll('[data-dlna-cmd]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await casting.controlDlna(btn.dataset.dlnaCmd);
      renderMainView();
    });
  });

  document.getElementById('form-pair-tv')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('pair-code-input').value;
    try {
      const paired = await remoteHub.pairController(code);
      casting.activeTarget = { kind: 'tv-remote', id: paired, name: `TV Keibstream (${paired})` };
      casting.emit();
      showToast(`Appairé à la TV ${paired} ! Cliquez sur un film pour le lancer sur grand écran.`, 'success');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-presentation-cast')?.addEventListener('click', async () => {
    try {
      await casting.openPresentationScreen();
      showToast('Écran secondaire sans fil connecté', 'success');
    } catch (err) {
      showToast(err.message, 'info');
    }
  });

  document.getElementById('btn-export-m3u-cast')?.addEventListener('click', () => {
    casting.downloadM3UPlaylist(store.items);
    showToast('Playlist keibstream-tv.m3u téléchargée', 'success');
  });

  wireRemotePadButtons(els.view);
}

function wireRemotePadButtons(root) {
  root.querySelectorAll('[data-remote-cmd]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = btn.dataset.remoteCmd;
      if (c === 'toggle') remoteHub.sendCommand({ type: 'toggle' });
      else if (c === 'rew') remoteHub.sendCommand({ type: 'seekDelta', delta: -15 });
      else if (c === 'fwd') remoteHub.sendCommand({ type: 'seekDelta', delta: 15 });
      else if (c === 'volUp') remoteHub.sendCommand({ type: 'volume', volume: Math.min(1, (remoteHub.remoteState.volume ?? 0.8) + 0.1) });
      else if (c === 'volDown') remoteHub.sendCommand({ type: 'volume', volume: Math.max(0, (remoteHub.remoteState.volume ?? 0.8) - 0.1) });
      else if (c === 'mute') remoteHub.sendCommand({ type: 'mute' });
      else if (c === 'stop') remoteHub.sendCommand({ type: 'stop' });
    });
  });

  root.querySelectorAll('[data-remote-action="disconnect"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      remoteHub.disconnect();
      casting.clearTarget();
      showToast('Télécommande déconnectée', 'info');
      renderMainView();
      closeCastDrawer();
    });
  });
}

/* --- Modal Wiring --- */
function wireModalContent() {
  const root = els.modalPanel;
  root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', closeModal));

  // Detail modal actions
  root.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.action;
      const item = store.items.find((i) => i.id === btn.dataset.id);
      if (!item) return;

      if (action === 'play') {
        closeModal();
        player.open(item, store.items);
      } else if (action === 'cast') {
        closeModal();
        openCastDrawer(item);
      } else if (action === 'favorite') {
        await store.toggleFavorite(item.id);
        openModal(renderDetailModal(store.items.find((i) => i.id === item.id)));
      } else if (action === 'toggle-watched') {
        const prog = store.getProgress(item.id);
        await store.setProgress(item.id, { watched: !prog.watched, currentTime: 0, duration: item.duration || 0 });
        openModal(renderDetailModal(store.items.find((i) => i.id === item.id)));
      } else if (action === 'tmdb-enrich') {
        try {
          showToast('Recherche sur TMDB...', 'info');
          const updated = await enrichItemWithTmdb(item);
          showToast(`Fiche « ${updated.title} » enrichie !`, 'success');
          openModal(renderDetailModal(updated));
        } catch (err) {
          showToast(err.message, 'error');
        }
      } else if (action === 'edit') {
        openModal(renderAddEditModal(item), true);
      } else if (action === 'delete') {
        if (!confirm(`Supprimer « ${item.title} » de votre vidéothèque ?`)) return;
        await store.deleteItem(item.id);
        closeModal();
        showToast('Média supprimé', 'info');
      }
    });
  });

  root.querySelectorAll('[data-copy-url]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copyUrl);
        showToast('Lien de flux copié dans le presse-papiers', 'success');
      } catch {
        showToast('Impossible de copier automatiquement', 'error');
      }
    });
  });

  // Add / Edit media form
  root.querySelector('#form-add-media')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = e.target.dataset.editId;
    const title = root.querySelector('#m-title').value.trim();
    const rawUrl = root.querySelector('#m-url').value.trim();
    const category = root.querySelector('#m-category').value;
    const year = Number(root.querySelector('#m-year').value) || null;
    const quality = root.querySelector('#m-quality').value;
    const poster = root.querySelector('#m-poster').value.trim();
    const synopsis = root.querySelector('#m-synopsis').value.trim();

    const parsed = analyzeMediaUrl(rawUrl);

    if (editId) {
      await store.updateItem(editId, {
        title,
        url: parsed.url,
        streamUrl: parsed.sourceType === 'direct' || parsed.sourceType === 'hls' ? parsed.playableUrl : '',
        sourceType: parsed.sourceType,
        category,
        year,
        quality,
        poster,
        synopsis
      });
      showToast(`« ${title} » mis à jour`, 'success');
    } else {
      await store.addItem({
        title,
        url: parsed.url,
        streamUrl: parsed.sourceType === 'direct' || parsed.sourceType === 'hls' ? parsed.playableUrl : '',
        sourceType: parsed.sourceType,
        category,
        year,
        quality,
        poster,
        synopsis
      });
      showToast(`« ${title} » ajouté à votre vidéothèque`, 'success');
    }
    closeModal();
  });

  // Settings Modal Wiring
  root.querySelectorAll('[data-switch-profile]').forEach((b) => {
    b.addEventListener('click', async () => {
      await store.setActiveProfile(b.dataset.switchProfile);
      showToast(`Profil actif : ${store.getActiveProfile().name}`, 'info');
      openModal(renderSettingsModal());
    });
  });

  root.querySelector('#form-add-profile')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = root.querySelector('#new-profile-name');
    const colors = ['#E0A44B', '#4B9CE0', '#52B788', '#D97757', '#C89B3C'];
    const created = await store.addProfile(inp.value, colors[store.profiles.length % colors.length]);
    if (created) {
      await store.setActiveProfile(created.id);
      showToast(`Profil « ${created.name} » créé`, 'success');
      openModal(renderSettingsModal());
    }
  });

  root.querySelector('#set-theme')?.addEventListener('change', async (e) => {
    await store.updateSettings({ theme: e.target.value });
    applyThemeAndMode();
  });

  root.querySelector('#set-tv-mode')?.addEventListener('click', async (e) => {
    const next = !store.settings.tvMode;
    await store.updateSettings({ tvMode: next });
    applyThemeAndMode();
    e.currentTarget.setAttribute('aria-checked', String(next));
    showToast(next ? 'Mode TV 10-foot activé (navigation D-Pad / flèches)' : 'Mode standard rétabli', 'info');
  });

  root.querySelector('#set-autoplay')?.addEventListener('click', async (e) => {
    const next = !store.settings.autoPlayNext;
    await store.updateSettings({ autoPlayNext: next });
    e.currentTarget.setAttribute('aria-checked', String(next));
  });

  root.querySelector('#btn-save-tmdb')?.addEventListener('click', async () => {
    const key = root.querySelector('#set-tmdb').value.trim();
    await store.updateSettings({ tmdbApiKey: key });
    showToast(key ? 'Clé API TMDB enregistrée' : 'Clé TMDB supprimée', 'success');
  });

  root.querySelector('#btn-export-json')?.addEventListener('click', () => {
    const blob = new Blob([store.exportBackup()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `keibstream-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Sauvegarde JSON téléchargée', 'success');
  });

  root.querySelector('#btn-import-json')?.addEventListener('click', () => {
    document.getElementById('hidden-backup-input').click();
  });

  root.querySelector('#btn-export-m3u-set')?.addEventListener('click', () => {
    casting.downloadM3UPlaylist(store.items);
    showToast('Playlist keibstream-tv.m3u téléchargée', 'success');
  });

  root.querySelector('#btn-reset-all')?.addEventListener('click', async () => {
    if (!confirm('Réinitialiser toute votre vidéothèque et vos réglages ?')) return;
    await store.resetAll();
    applyThemeAndMode();
    closeModal();
    showToast('Vidéothèque réinitialisée', 'success');
  });
}

/* --- Cast Slide-Over Drawer Wiring --- */
function wireCastDrawer() {
  const root = els.drawerPanel;
  const item = state.castDrawerItem;

  root.querySelectorAll('[data-close-drawer]').forEach((b) => b.addEventListener('click', closeCastDrawer));

  root.querySelectorAll('[data-drawer-cast]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mode = btn.dataset.drawerCast;
      try {
        if (mode === 'airplay') {
          if (!player.isOpen && item) await player.open(item);
          casting.triggerAirPlay(player.els.video);
        } else if (mode === 'chromecast') {
          if (!player.isOpen && item) await player.open(item);
          await casting.triggerChromecast(player.els.video, item);
          closeCastDrawer();
        } else if (mode === 'tv-remote' && item) {
          await casting.castToPairedTv(item);
          showToast(`Diffusé sur la TV ${remoteHub.code}`, 'success');
          closeCastDrawer();
        }
      } catch (err) {
        showToast(err.message, 'info');
      }
    });
  });

  root.querySelector('#drawer-discover-dlna')?.addEventListener('click', async () => {
    try {
      const list = await casting.discoverDlnaDevices();
      showToast(list.length ? `${list.length} TV(s) DLNA trouvée(s)` : 'Aucune TV DLNA détectée', 'info');
      openCastDrawer(item);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  root.querySelectorAll('[data-drawer-dlna]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        if (item) {
          await casting.castToDlna(btn.dataset.drawerDlna, item);
          showToast(`Diffusé en DLNA sur ${casting.activeTarget.name}`, 'success');
        } else {
          const dev = casting.dlnaDevices.find((d) => d.id === btn.dataset.drawerDlna);
          if (dev) {
            casting.activeTarget = { kind: 'dlna', id: dev.id, name: dev.name, device: dev };
            casting.emit();
            showToast(`TV ${dev.name} prête`, 'success');
          }
        }
        closeCastDrawer();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  root.querySelector('#drawer-pair-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const code = await remoteHub.pairController(root.querySelector('#drawer-pair-input').value);
      casting.activeTarget = { kind: 'tv-remote', id: code, name: `TV Keibstream (${code})` };
      casting.emit();
      if (item) {
        await casting.castToPairedTv(item);
        showToast(`Appairé & lancé sur la TV ${code}`, 'success');
        closeCastDrawer();
      } else {
        showToast(`Appairé à la TV ${code}`, 'success');
        openCastDrawer(null);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  root.querySelector('#drawer-open-receiver')?.addEventListener('click', () => {
    closeCastDrawer();
    openTvReceiverModal();
  });

  root.querySelectorAll('[data-copy-url]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copyUrl);
        showToast('URL copiée', 'success');
      } catch {
        showToast('Copie impossible', 'error');
      }
    });
  });

  wireRemotePadButtons(root);
}

/* --- Global Shell & URL Bootstrap --- */
async function bootstrap() {
  els.view = document.getElementById('view-container');
  els.modalBackdrop = document.getElementById('modal-backdrop');
  els.modalPanel = document.getElementById('modal-panel');
  els.drawerBackdrop = document.getElementById('drawer-backdrop');
  els.drawerPanel = document.getElementById('drawer-panel');
  els.tvReceiverModal = document.getElementById('tv-receiver-modal');
  els.searchInput = document.getElementById('global-search');
  els.searchClear = document.getElementById('search-clear-btn');

  player = new CinemaPlayer(showToast, (item) => openCastDrawer(item));
  player.mount();

  tvNav = new TvNavigationController(player, () => {
    if (player.isOpen) { player.close(); return; }
    if (els.tvReceiverModal.classList.contains('open')) { els.tvReceiverModal.classList.remove('open'); return; }
    if (els.drawerPanel.classList.contains('open')) { closeCastDrawer(); return; }
    if (els.modalBackdrop.classList.contains('open')) { closeModal(); return; }
    if (state.route !== 'home') navigate('home');
  });
  tvNav.init();

  await store.init();
  applyThemeAndMode();

  store.subscribe(() => {
    updateChrome();
    renderMainView();
  });
  casting.subscribe(() => updateChrome());
  remoteHub.onStateChange(() => {
    updateChrome();
    if (state.route === 'cast') renderMainView();
  });

  // Wire persistent shell navigation
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
  });

  document.getElementById('sidebar-collapse-btn')?.addEventListener('click', () => {
    document.getElementById('app-shell').classList.toggle('sidebar-collapsed');
  });

  document.getElementById('topbar-add-btn')?.addEventListener('click', () => {
    openModal(renderAddEditModal(null), true);
  });

  document.getElementById('topbar-cast-btn')?.addEventListener('click', () => {
    openCastDrawer(player.isOpen ? player.currentItem : null);
  });

  document.getElementById('topbar-tv-btn')?.addEventListener('click', async () => {
    const next = !store.settings.tvMode;
    await store.updateSettings({ tvMode: next });
    applyThemeAndMode();
    showToast(next ? 'Mode TV 10-foot activé (flèches / télécommande)' : 'Mode standard activé', 'info');
  });

  document.getElementById('topbar-profile-btn')?.addEventListener('click', () => {
    openModal(renderSettingsModal());
  });
  document.getElementById('sidebar-settings-btn')?.addEventListener('click', () => {
    openModal(renderSettingsModal());
  });
  document.getElementById('mobile-settings-btn')?.addEventListener('click', () => {
    openModal(renderSettingsModal());
  });
  document.getElementById('sidebar-server-btn')?.addEventListener('click', () => navigate('sources'));

  // Search bar
  els.searchInput.addEventListener('input', (e) => {
    state.search = e.target.value.trim();
    els.searchClear.classList.toggle('hidden', !state.search);
    if (state.search && state.route !== 'library') {
      state.route = 'library';
      updateChrome();
    }
    renderMainView();
  });

  els.searchClear.addEventListener('click', () => {
    els.searchInput.value = '';
    state.search = '';
    els.searchClear.classList.add('hidden');
    renderMainView();
  });

  // Backdrop click closes modal/drawer
  els.modalBackdrop.addEventListener('click', (e) => { if (e.target === els.modalBackdrop) closeModal(); });
  els.drawerBackdrop.addEventListener('click', closeCastDrawer);

  // Hidden file inputs (Local videos, Directory fallback, M3U, JSON Backup)
  document.getElementById('hidden-files-input').addEventListener('change', async (e) => {
    if (!e.target.files?.length) return;
    try {
      const count = await importLocalFileList(e.target.files, 'Fichiers locaux');
      showToast(`${count} vidéo(s) locale(s) ajoutée(s)`, 'success');
      navigate('library');
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  document.getElementById('hidden-dir-input').addEventListener('change', async (e) => {
    if (!e.target.files?.length) return;
    try {
      const count = await importLocalFileList(e.target.files, 'Dossier importé');
      showToast(`${count} vidéo(s) importée(s) depuis le dossier`, 'success');
      navigate('library');
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  document.getElementById('hidden-m3u-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const count = await importM3UText(file.name.replace(/\.[^.]+$/, ''), text);
      showToast(`${count} flux importés depuis ${file.name}`, 'success');
      renderMainView();
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  document.getElementById('hidden-backup-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const count = await store.importBackup(await file.text());
      applyThemeAndMode();
      closeModal();
      showToast(`Sauvegarde restaurée (${count} médias)`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
    e.target.value = '';
  });

  // Global keyboard shortcuts ('/' search, 't' TV mode)
  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || player.isOpen) return;
    if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      els.searchInput.focus();
    } else if (e.key.toLowerCase() === 't' && !e.metaKey && !e.ctrlKey) {
      store.updateSettings({ tvMode: !store.settings.tvMode }).then(applyThemeAndMode);
    }
  });

  // PWA Install Prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    const btn = document.getElementById('pwa-install-btn');
    if (btn) btn.classList.remove('hidden');
  });

  document.getElementById('pwa-install-btn')?.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    document.getElementById('pwa-install-btn').classList.add('hidden');
  });

  // Register Service Worker (HTTPS or localhost)
  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Probe Companion NAS Server silently in background
  companion.checkHealth().then(async (info) => {
    if (info) {
      await companion.syncFromServer().catch(() => {});
      updateChrome();
      renderMainView();
    }
  });

  // Handle URL Parameters (?mode=tv, ?pair=CODE, #sources, #cast, Web Share Target)
  const params = new URLSearchParams(window.location.search);
  const hash = (window.location.hash || '').replace(/^#/, '');
  if (['home', 'library', 'favorites', 'sources', 'cast'].includes(hash)) {
    state.route = hash;
  }

  renderMainView();
  updateChrome();

  if (params.get('mode') === 'tv') {
    await openTvReceiverModal();
  } else if (params.get('pair')) {
    const code = params.get('pair');
    try {
      await remoteHub.pairController(code);
      casting.activeTarget = { kind: 'tv-remote', id: remoteHub.code, name: `TV Keibstream (${remoteHub.code})` };
      casting.emit();
      navigate('cast');
      showToast(`Smartphone appairé à la TV ${remoteHub.code}`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  } else if (params.get('share_url')) {
    openModal(renderAddEditModal({
      title: params.get('share_title') || 'Vidéo partagée',
      url: params.get('share_url')
    }), true);
  }
}

document.addEventListener('DOMContentLoaded', bootstrap);
