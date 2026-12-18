/* ==========================================================================
   Keibstream — Contrôleur de l'application
   Routes (#/…) avec le bouton Retour, fenêtres, connexion au serveur,
   synchronisation, raccourcis, installation PWA.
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
  renderSeriesView,
  renderSourcesView,
  renderCastHubView,
  renderCastDrawerContent,
  renderDetailModal,
  renderAddEditModal,
  renderSettingsModal,
  renderLoginModal,
  renderTvReceiverOverlay,
  buildSeriesIndex
} from './ui.js';
import { icon } from './icons.js';
import { safeUrl, safeImageUrl, debounce } from './util.js';

const ROUTES = ['home', 'library', 'favorites', 'sources', 'cast', 'series'];

const state = {
  route: 'home',
  routeParam: '',
  season: null,
  category: 'all',
  sourceFilter: 'all',
  sort: 'recent',
  viewMode: localStorage.getItem('keibstream_view') === 'list' ? 'list' : 'grid',
  search: '',
  sourceTab: 'nas',
  castDrawerItem: null,
  settingsState: {},
  deferredInstallPrompt: null,
  needsRender: false,
  loginShown: false,
  afterPop: null,
  lastFocus: null
};

const els = {};
let player;
let tvNav;
let suppressPop = false;

/* ---------------- Notifications ---------------- */

function showToast(message, type = 'info', action = null) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = icon(type === 'success' ? 'check' : type === 'error' ? 'x' : 'info');
  const span = document.createElement('span');
  span.textContent = String(message ?? ''); // jamais d'HTML : les titres viennent des sources
  el.appendChild(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    b.addEventListener('click', () => { action.run(); el.remove(); });
    el.appendChild(b);
  }
  while (stack.children.length >= 4) stack.firstElementChild.remove();
  stack.appendChild(el);
  setTimeout(() => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 220);
  }, action ? 6500 : 3600);
}

async function runTask(promiseFactory, { pending, success, button } = {}) {
  if (button) { button.disabled = true; button.classList.add('is-loading'); }
  if (pending) showToast(pending, 'info');
  try {
    const result = await promiseFactory();
    if (success) showToast(typeof success === 'function' ? success(result) : success, 'success');
    return result;
  } catch (err) {
    if (err && err.name === 'AbortError') return null;
    showToast(err && err.message ? err.message : 'Une erreur est survenue', 'error');
    return null;
  } finally {
    if (button && button.isConnected) { button.disabled = false; button.classList.remove('is-loading'); }
  }
}

/* ---------------- Historique : le bouton Retour ferme lecteur et fenêtres ---------------- */

function overlayIsOpen(kind) {
  if (kind === 'modal') return isModalOpen();
  if (kind === 'drawer') return isDrawerOpen();
  if (kind === 'player') return Boolean(player && player.isOpen);
  return false;
}

/** Ajoute une entrée d'historique pour une fenêtre ; réutilise celle d'une fenêtre déjà fermée. */
function pushOverlay(kind) {
  const cur = history.state && history.state.ks;
  if (cur && cur !== kind && !overlayIsOpen(cur)) history.replaceState({ ks: kind }, '', location.href);
  else if (cur !== kind || !overlayIsOpen(kind)) history.pushState({ ks: kind }, '', location.href);
}

/** Retire l'entrée d'historique d'une fenêtre fermée par l'interface ; « then » s'exécute ensuite. */
function popOverlay(kind, then = null) {
  if (history.state && history.state.ks === kind) {
    suppressPop = true;
    state.afterPop = then;
    history.back();
    return true;
  }
  if (then) then();
  return false;
}

/* ---------------- Fenêtres ---------------- */

function isModalOpen() {
  return els.modalBackdrop.classList.contains('open');
}

function openModal(html, narrow = false) {
  const wasOpen = isModalOpen();
  els.modalPanel.classList.toggle('narrow', narrow);
  els.modalPanel.innerHTML = html;
  els.modalBackdrop.classList.add('open');
  if (!wasOpen) {
    state.lastFocus = document.activeElement;
    pushOverlay('modal');
  }
  wireModalContent();
  attachImageFallbacks(els.modalPanel);
  const first = els.modalPanel.querySelector('[autofocus], .btn-primary, input, button');
  if (first) setTimeout(() => first.focus({ preventScroll: true }), 30);
}

function closeModal({ fromHistory = false, keepHistory = false, then = null } = {}) {
  if (!isModalOpen()) { if (then) then(); return; }
  els.modalBackdrop.classList.remove('open');
  state.settingsState = {};
  if (!fromHistory && !keepHistory) popOverlay('modal', then);
  else if (then) then();
  if (state.lastFocus && state.lastFocus.isConnected) state.lastFocus.focus({ preventScroll: true });
  if (state.needsRender) renderMainView();
}

function isDrawerOpen() {
  return els.drawerPanel.classList.contains('open');
}

function openCastDrawer(item = null) {
  const wasOpen = isDrawerOpen();
  state.castDrawerItem = item;
  els.drawerPanel.innerHTML = renderCastDrawerContent(item);
  els.drawerBackdrop.classList.add('open');
  els.drawerPanel.classList.add('open');
  if (!wasOpen) pushOverlay('drawer');
  wireCastDrawer();
  if (companion.connected && !casting.dlnaDevices.length) {
    casting.loadDlnaDevices().then(() => { if (isDrawerOpen() && state.castDrawerItem === item) refreshDrawer(); });
  }
}

function refreshDrawer() {
  if (!isDrawerOpen()) return;
  els.drawerPanel.innerHTML = renderCastDrawerContent(state.castDrawerItem);
  wireCastDrawer();
}

function closeCastDrawer({ fromHistory = false, keepHistory = false } = {}) {
  if (!isDrawerOpen()) return;
  els.drawerBackdrop.classList.remove('open');
  els.drawerPanel.classList.remove('open');
  if (!fromHistory && !keepHistory) popOverlay('drawer');
}

async function openTvReceiverModal() {
  const prevTvMode = Boolean(store.settings.tvMode);
  await store.updateSettings({ tvMode: true });
  applyThemeAndMode();
  const info = await remoteHub.startReceiver();
  els.tvReceiverModal.innerHTML = renderTvReceiverOverlay(info);
  els.tvReceiverModal.classList.add('open');
  document.getElementById('tv-recv-browse')?.addEventListener('click', () => {
    els.tvReceiverModal.classList.remove('open');
    showToast(`Récepteur TV actif (code ${info.code})`, 'success');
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
  setTimeout(() => document.getElementById('tv-recv-browse')?.focus(), 50);
}

/* ---------------- Routes ---------------- */

function parseHash() {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  const [route, ...rest] = raw.split('/');
  const param = rest.length ? decodeURIComponent(rest.join('/')) : '';
  if (ROUTES.includes(route)) return { route, param };
  return { route: 'home', param: '' };
}

function routeHash(route, param = '') {
  return `#/${route}${param ? '/' + encodeURIComponent(param) : ''}`;
}

function navigate(route, param = '') {
  if (route === 'home' && state.search) clearSearch(false);
  const hash = routeHash(route, param);
  if (location.hash === hash) {
    applyRoute();
    return;
  }
  location.hash = hash; // déclenche hashchange → applyRoute
}

function applyRoute() {
  const { route, param } = parseHash();
  const changed = route !== state.route || param !== state.routeParam;
  state.route = route;
  state.routeParam = param;
  if (changed && route === 'series') state.season = null;
  renderMainView();
  updateChrome();
  if (changed) {
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (tvNav && tvNav.enabled) setTimeout(() => tvNav.focusFirstVisible(), 30);
    else els.view.focus({ preventScroll: true });
  }
  const titles = { home: 'Accueil', library: 'Bibliothèque', favorites: 'Favoris', sources: 'NAS & sources', cast: 'Diffusion TV', series: param };
  document.title = `${titles[route] || 'Accueil'} · Keibstream`;
}

function applyThemeAndMode() {
  document.documentElement.dataset.theme = store.settings.theme || 'dark';
  document.documentElement.dataset.subSize = store.settings.subtitleSize || 'medium';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = store.settings.theme === 'light' ? '#f4f2ee' : store.settings.theme === 'oled' ? '#000000' : '#0d0f14';
  tvNav.setTvMode(Boolean(store.settings.tvMode));
}

function updateChrome() {
  const navRoute = state.route === 'series' ? 'library' : state.route;
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    const active = btn.dataset.nav === navRoute;
    btn.classList.toggle('active', active);
    if (btn.closest('nav')) {
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    }
  });

  const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  setText('badge-lib-count', store.items.length);
  setText('badge-fav-count', store.items.filter((i) => i.favorite).length);
  setText('badge-src-count', store.sources.length);

  const prof = store.getActiveProfile();
  const av = document.getElementById('topbar-avatar');
  if (av) {
    av.textContent = prof.initials;
    av.style.background = /^#[0-9a-f]{3,8}$/i.test(prof.color || '') ? prof.color : '#E0A44B';
  }
  setText('topbar-profile-name', prof.name);

  const srvDot = document.getElementById('sidebar-srv-dot');
  if (srvDot) {
    srvDot.classList.toggle('online', companion.connected);
    srvDot.classList.toggle('warning', companion.reachable && !companion.connected);
  }
  setText('sidebar-srv-meta', companion.connected
    ? (companion.info?.name || companion.info?.hostname || 'Connecté')
    : companion.reachable && companion.authRequired ? 'Code d’accès requis' : 'Non connecté');

  const castTopBtn = document.getElementById('topbar-cast-btn');
  const castLabel = document.getElementById('topbar-cast-label');
  if (castTopBtn && castLabel) {
    const active = casting.activeTarget || (remoteHub.role === 'controller' ? { name: `TV ${remoteHub.code}` } : null);
    castTopBtn.classList.toggle('active-cast', Boolean(active));
    castLabel.textContent = active ? active.name : 'Diffuser';
  }

  const tvBtn = document.getElementById('topbar-tv-btn');
  if (tvBtn) {
    tvBtn.classList.toggle('active-cast', Boolean(store.settings.tvMode));
    tvBtn.setAttribute('aria-pressed', String(Boolean(store.settings.tvMode)));
  }
}

/** Re-rend la vue en gardant le focus et le défilement horizontal des rangées. */
function renderMainView() {
  state.needsRender = false;
  const active = document.activeElement;
  let focusKey = null;
  if (active && els.view.contains(active)) {
    focusKey = active.id ? `#${CSS.escape(active.id)}`
      : active.dataset.mediaId ? `[data-media-id="${CSS.escape(active.dataset.mediaId)}"]`
        : active.dataset.series ? `[data-series="${CSS.escape(active.dataset.series)}"]`
          : active.dataset.id && active.dataset.action ? `[data-action="${CSS.escape(active.dataset.action)}"][data-id="${CSS.escape(active.dataset.id)}"]`
            : active.dataset.filterCat ? `[data-filter-cat="${CSS.escape(active.dataset.filterCat)}"]` : null;
  }
  const rowScroll = Array.from(els.view.querySelectorAll('.shelf-row')).map((r) => r.scrollLeft);

  let html = '';
  switch (state.route) {
    case 'library': html = renderLibraryView(state, false); break;
    case 'favorites': html = renderLibraryView(state, true); break;
    case 'series': html = renderSeriesView(state.routeParam, state); break;
    case 'sources': html = renderSourcesView(state); break;
    case 'cast': html = renderCastHubView(); break;
    default: html = renderHomeView(state);
  }
  els.view.innerHTML = html;
  els.view.querySelectorAll('.shelf-row').forEach((r, i) => { if (rowScroll[i]) r.scrollLeft = rowScroll[i]; });
  wireViewHandlers();
  attachImageFallbacks(els.view);
  if (focusKey) {
    const el = els.view.querySelector(focusKey);
    if (el) {
      el.focus({ preventScroll: true });
      if (tvNav && tvNav.enabled) tvNav.focusElement(el);
    }
  }
}

const scheduleRender = debounce(() => renderMainView(), 60);

function attachImageFallbacks(root) {
  root.querySelectorAll('img[data-fallback-title]').forEach((img) => {
    if (img.dataset.fbBound) return;
    img.dataset.fbBound = '1';
    img.addEventListener('error', () => {
      if (img.dataset.fallbackApplied) return;
      img.dataset.fallbackApplied = '1';
      img.src = generatePosterDataUri(img.dataset.fallbackTitle, img.dataset.fallbackSub || 'Keibstream');
    });
  });
}

/* ---------------- Lecture ---------------- */

function queueFor(item, el) {
  if (el && el.dataset.queue === 'series' && item.series) {
    const idx = buildSeriesIndex();
    return idx.get(item.series)?.episodes || [];
  }
  if (state.route === 'library' || state.route === 'favorites') {
    return Array.from(els.view.querySelectorAll('.media-card[data-media-id]'))
      .map((c) => store.items.find((i) => i.id === c.dataset.mediaId)).filter(Boolean);
  }
  return [];
}

function playItem(item, el = null, opts = {}) {
  player.open(item, queueFor(item, el), opts);
}

async function handleItemAction(action, item, el) {
  switch (action) {
    case 'play': closeModal({ keepHistory: true }); playItem(item, el); break;
    case 'play-start': closeModal({ keepHistory: true }); playItem(item, el, { startAt: 0 }); break;
    case 'cast': closeModal({ keepHistory: true }); openCastDrawer(item); break;
    case 'details': openModal(renderDetailModal(item)); break;
    case 'favorite': {
      const fav = await store.toggleFavorite(item.id);
      showToast(fav ? `« ${item.title} » ajouté aux favoris` : 'Retiré des favoris', 'info');
      if (isModalOpen()) openModal(renderDetailModal(store.items.find((i) => i.id === item.id)));
      break;
    }
    case 'toggle-watched': {
      const prog = store.getProgress(item.id);
      await store.setProgress(item.id, { watched: !prog.watched, currentTime: 0, duration: item.duration || prog.duration || 0 });
      openModal(renderDetailModal(store.items.find((i) => i.id === item.id)));
      break;
    }
    case 'tmdb-enrich': {
      const updated = await runTask(() => enrichItemWithTmdb(item), { pending: 'Recherche sur TMDB…', success: (u) => `Fiche « ${u.title} » complétée`, button: el });
      if (updated) openModal(renderDetailModal(updated));
      break;
    }
    case 'edit': openModal(renderAddEditModal(item), true); break;
    case 'delete':
      if (!confirm(`Retirer « ${item.title} » de la vidéothèque ?`)) return;
      await store.deleteItem(item.id);
      closeModal();
      showToast('Vidéo retirée', 'info', null);
      break;
    default: break;
  }
}

/* ---------------- Vues : événements ---------------- */

function wireViewHandlers() {
  const view = els.view;

  view.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.nav)));
  view.querySelectorAll('[data-open-modal="add-media"]').forEach((b) => b.addEventListener('click', () => openModal(renderAddEditModal(null), true)));

  // Carte : ouvre la fiche (ou la page de la série)
  view.querySelectorAll('.media-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-action]')) return;
      if (card.dataset.series) { navigate('series', card.dataset.series); return; }
      const item = store.items.find((i) => i.id === card.dataset.mediaId);
      if (item) openModal(renderDetailModal(item));
    });
    card.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); card.click(); }
    });
  });

  view.querySelectorAll('[data-action]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const item = store.items.find((i) => i.id === btn.dataset.id);
      if (item) await handleItemAction(btn.dataset.action, item, btn);
    });
    if (btn.matches('article')) {
      btn.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === btn) { e.preventDefault(); btn.click(); }
      });
    }
  });

  // Bibliothèque
  view.querySelectorAll('[data-filter-cat]').forEach((chip) => chip.addEventListener('click', () => { state.category = chip.dataset.filterCat; renderMainView(); }));
  document.getElementById('lib-source-filter')?.addEventListener('change', (e) => { state.sourceFilter = e.target.value; renderMainView(); });
  document.getElementById('lib-sort')?.addEventListener('change', (e) => { state.sort = e.target.value; renderMainView(); });
  document.getElementById('toggle-view-mode')?.addEventListener('click', () => {
    state.viewMode = state.viewMode === 'grid' ? 'list' : 'grid';
    localStorage.setItem('keibstream_view', state.viewMode);
    renderMainView();
  });

  // Série
  view.querySelectorAll('[data-season]').forEach((b) => b.addEventListener('click', () => { state.season = Number(b.dataset.season); renderMainView(); }));
  view.querySelectorAll('[data-series-watched]').forEach((b) => b.addEventListener('click', async () => {
    const season = Number(b.dataset.seriesWatched);
    const series = buildSeriesIndex().get(state.routeParam);
    if (!series) return;
    for (const ep of series.episodes.filter((x) => x.season === season)) {
      await store.setProgress(ep.id, { watched: true, currentTime: 0, duration: ep.duration || 0 });
    }
    showToast(`Saison ${season} marquée comme vue`, 'success');
  }));

  wireSourcesHandlers(view);
  wireCastHubHandlers(view);
  wireRemotePadButtons(view);
}

function wireSourcesHandlers(view) {
  view.querySelectorAll('[data-source-tab]').forEach((tab) => tab.addEventListener('click', () => { state.sourceTab = tab.dataset.sourceTab; renderMainView(); }));
  view.querySelectorAll('[data-nas-preset]').forEach((btn) => btn.addEventListener('click', () => {
    const pathIn = document.getElementById('nas-path');
    const nameIn = document.getElementById('nas-name');
    if (pathIn) pathIn.value = btn.dataset.nasPreset;
    if (nameIn && !nameIn.value) nameIn.value = btn.dataset.nasName;
  }));

  document.getElementById('form-server-connect')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = document.getElementById('srv-url-input').value.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\//i.test(url)) { showToast('L’adresse doit commencer par http:// ou https://', 'error'); return; }
    await store.updateSettings({ serverUrl: url });
    await connectServer({ announce: true, button: e.submitter });
  });

  document.getElementById('form-server-login')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = document.getElementById('srv-code-input').value;
    const ok = await runTask(() => companion.login(code), { button: e.submitter });
    if (ok) {
      showToast('Serveur déverrouillé', 'success');
      await afterServerConnected();
    }
  });

  document.getElementById('btn-server-logout')?.addEventListener('click', async () => {
    await companion.logout();
    showToast('Serveur verrouillé sur cet appareil', 'info');
    renderMainView();
    updateChrome();
  });

  document.getElementById('btn-sync-server')?.addEventListener('click', (e) => runTask(() => companion.syncFromServer(), { success: (n) => `Bibliothèque synchronisée (${n} vidéos du serveur)`, button: e.currentTarget }));

  document.getElementById('btn-rescan-server')?.addEventListener('click', (e) => runTask(() => companion.rescanServer(), {
    pending: 'Scan des dossiers du NAS en cours…',
    success: (r) => `Scan terminé : ${r.totalItems || 0} vidéos indexées`,
    button: e.currentTarget
  }));

  document.getElementById('form-nas-folder')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const folderPath = document.getElementById('nas-path').value.trim();
    const name = document.getElementById('nas-name').value.trim() || folderPath.split(/[\\/]/).filter(Boolean).pop() || 'Dossier';
    await runTask(() => companion.addNasFolderSource(name, folderPath), {
      pending: 'Indexation du dossier…',
      success: (r) => `« ${name} » indexé : ${r.scanned || 0} vidéos`,
      button: e.submitter
    });
  });

  document.getElementById('btn-pick-local-folder')?.addEventListener('click', async () => {
    try {
      const count = await pickLocalNasFolder();
      showToast(`${count} vidéos importées depuis le dossier`, 'success');
    } catch (err) {
      if (err.message === 'UNSUPPORTED_DIR_PICKER') document.getElementById('hidden-dir-input').click();
      else if (err.name !== 'AbortError') showToast(err.message, 'error');
    }
  });
  document.getElementById('btn-pick-local-files')?.addEventListener('click', () => document.getElementById('hidden-files-input').click());

  document.getElementById('form-webdav')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const passInput = document.getElementById('wd-pass');
    const count = await runTask(() => scanWebDavSource({
      name: document.getElementById('wd-name').value.trim(),
      url: document.getElementById('wd-url').value,
      username: document.getElementById('wd-user').value.trim(),
      password: passInput.value
    }), { pending: 'Lecture du WebDAV…', success: (n) => `WebDAV ajouté : ${n} vidéos`, button: e.submitter });
    if (count !== null && passInput.isConnected) passInput.value = '';
  });

  document.getElementById('form-jellyfin')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runTask(() => connectJellyfinSource({
      name: document.getElementById('jf-name').value.trim(),
      serverUrl: document.getElementById('jf-url').value,
      apiKey: document.getElementById('jf-key').value,
      userId: document.getElementById('jf-user').value
    }), { pending: 'Connexion à Jellyfin / Emby…', success: (n) => `Jellyfin / Emby : ${n} titres importés`, button: e.submitter });
  });

  document.getElementById('form-plex')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runTask(() => connectPlexSource({
      name: document.getElementById('px-name').value.trim(),
      serverUrl: document.getElementById('px-url').value,
      token: document.getElementById('px-token').value
    }), { pending: 'Connexion à Plex…', success: (n) => `Plex : ${n} titres importés`, button: e.submitter });
  });

  document.getElementById('form-iptv')?.addEventListener('submit', (e) => {
    e.preventDefault();
    runTask(() => importM3UFromUrl({
      name: document.getElementById('iptv-name').value.trim(),
      url: document.getElementById('iptv-url').value
    }), { success: (n) => `Playlist importée (${n} flux)`, button: e.submitter });
  });
  document.getElementById('btn-upload-m3u')?.addEventListener('click', () => document.getElementById('hidden-m3u-input').click());

  view.querySelectorAll('[data-rescan-local]').forEach((btn) => btn.addEventListener('click', () => {
    const src = store.sources.find((s) => s.id === btn.dataset.rescanLocal);
    if (src) runTask(() => rescanSavedLocalFolder(src), { success: (n) => `« ${src.name} » actualisé (${n} vidéos)`, button: btn });
  }));

  view.querySelectorAll('[data-refresh-source]').forEach((btn) => btn.addEventListener('click', () => {
    const src = store.sources.find((s) => s.id === btn.dataset.refreshSource);
    if (!src) return;
    const c = src.config || {};
    let task = null;
    if (src.type === 'jellyfin' && c.apiKey) task = () => connectJellyfinSource({ name: src.name, serverUrl: c.serverUrl, apiKey: c.apiKey, userId: c.userId });
    else if (src.type === 'plex' && c.token) task = () => connectPlexSource({ name: src.name, serverUrl: c.serverUrl, token: c.token });
    else if (src.type === 'iptv' && c.url) task = () => importM3UFromUrl({ name: src.name, url: c.url });
    if (!task) { showToast('Cette source doit être réimportée (identifiants non enregistrés)', 'info'); return; }
    runTask(task, { success: (n) => `« ${src.name} » actualisé (${n} vidéos)`, button: btn });
  }));

  view.querySelectorAll('[data-remove-source]').forEach((btn) => btn.addEventListener('click', async () => {
    const src = store.sources.find((s) => s.id === btn.dataset.removeSource);
    if (!src || !confirm(`Supprimer la source « ${src.name} » et ses vidéos de la vidéothèque ?${src.server ? '\n(Les fichiers du NAS ne sont pas effacés.)' : ''}`)) return;
    await runTask(async () => {
      if (src.server) await companion.deleteServerSource(src.id);
      else await store.removeSource(src.id, true);
    }, { success: 'Source supprimée', button: btn });
  }));

  const exportM3u = () => { casting.downloadM3UPlaylist(store.items); showToast('Playlist keibstream-tv.m3u téléchargée', 'success'); };
  document.getElementById('btn-export-m3u')?.addEventListener('click', exportM3u);
  document.getElementById('btn-server-m3u')?.addEventListener('click', (e) => runTask(async () => {
    const text = await companion.downloadPlaylist();
    const url = URL.createObjectURL(new Blob([text], { type: 'audio/x-mpegurl' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'keibstream-nas.m3u';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, { success: 'Playlist du NAS téléchargée', button: e.currentTarget }));
}

function wireCastHubHandlers(view) {
  document.getElementById('btn-start-tv-receiver')?.addEventListener('click', () => openTvReceiverModal());

  document.getElementById('btn-discover-dlna')?.addEventListener('click', (e) => runTask(() => casting.discoverDlnaDevices(), {
    pending: 'Recherche des TV sur le réseau…',
    success: (list) => (list.length ? `${list.length} TV trouvée(s)` : 'Aucune TV trouvée : essayez l’ajout par adresse IP'),
    button: e.currentTarget
  }).then(() => renderMainView()));

  document.getElementById('form-dlna-add')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const dev = await runTask(() => casting.addDlnaDevice(document.getElementById('dlna-ip-input').value), { pending: 'Recherche de la TV…', button: e.submitter });
    if (dev) {
      showToast(`TV ajoutée : ${dev.name}`, 'success');
      renderMainView();
    }
  });

  view.querySelectorAll('[data-select-dlna]').forEach((btn) => btn.addEventListener('click', () => {
    const dev = casting.dlnaDevices.find((d) => d.id === btn.dataset.selectDlna);
    if (!dev) return;
    if (casting.activeTarget?.id === dev.id) {
      casting.clearTarget();
      showToast('TV désélectionnée : lecture sur cet appareil', 'info');
    } else {
      casting.activeTarget = { kind: 'dlna', id: dev.id, name: dev.name, device: dev };
      casting.emit();
      showToast(`TV choisie : ${dev.name}. Lancez une vidéo pour l’y envoyer.`, 'success');
    }
    renderMainView();
  }));

  view.querySelectorAll('[data-dlna-cmd]').forEach((btn) => btn.addEventListener('click', async () => {
    await runTask(() => casting.controlDlna(btn.dataset.dlnaCmd), { button: btn });
    renderMainView();
  }));

  document.getElementById('form-pair-tv')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = await runTask(() => remoteHub.pairController(document.getElementById('pair-code-input').value), { button: e.submitter });
    if (code) {
      casting.activeTarget = { kind: 'tv-remote', id: code, name: `TV Keibstream (${code})` };
      casting.emit();
      showToast(`Appairé à la TV ${code} : choisissez une vidéo pour la lancer`, 'success');
      renderMainView();
    }
  });

  document.getElementById('btn-presentation-cast')?.addEventListener('click', () => runTask(() => casting.openPresentationScreen(), { success: 'Second écran connecté' }));
  document.getElementById('btn-export-m3u-cast')?.addEventListener('click', () => {
    casting.downloadM3UPlaylist(store.items);
    showToast('Playlist keibstream-tv.m3u téléchargée', 'success');
  });
}

function wireRemotePadButtons(root) {
  root.querySelectorAll('[data-remote-cmd]').forEach((btn) => btn.addEventListener('click', () => {
    const c = btn.dataset.remoteCmd;
    const vol = remoteHub.remoteState.volume ?? 0.8;
    const commands = {
      toggle: { type: 'toggle' },
      rew: { type: 'seekDelta', delta: -15 },
      fwd: { type: 'seekDelta', delta: 15 },
      volUp: { type: 'volume', volume: Math.min(1, vol + 0.1) },
      volDown: { type: 'volume', volume: Math.max(0, vol - 0.1) },
      mute: { type: 'mute' },
      next: { type: 'next' },
      subtitles: { type: 'subtitles' },
      stop: { type: 'stop' }
    };
    if (commands[c]) remoteHub.sendCommand(commands[c]).catch((err) => showToast(err.message, 'error'));
  }));

  root.querySelectorAll('[data-remote-action="disconnect"]').forEach((btn) => btn.addEventListener('click', () => {
    remoteHub.disconnect();
    casting.clearTarget();
    showToast('Télécommande déconnectée', 'info');
    renderMainView();
    closeCastDrawer();
  }));
}

/* ---------------- Fenêtres : événements ---------------- */

function wireModalContent() {
  const root = els.modalPanel;
  root.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => closeModal()));

  root.querySelectorAll('[data-action]').forEach((btn) => btn.addEventListener('click', async () => {
    const item = store.items.find((i) => i.id === btn.dataset.id);
    if (item) await handleItemAction(btn.dataset.action, item, btn);
  }));

  root.querySelectorAll('[data-open-series]').forEach((btn) => btn.addEventListener('click', () => {
    const name = btn.dataset.openSeries;
    // L'historique revient d'abord en arrière, puis on change de page
    closeModal({ then: () => navigate('series', name) });
  }));

  root.querySelectorAll('[data-copy-url]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(btn.dataset.copyUrl);
      showToast('Lien copié', 'success');
    } catch {
      showToast('Copie impossible sur ce navigateur', 'error');
    }
  }));

  // Ajout / modification
  root.querySelector('#form-add-media')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const editId = form.dataset.editId;
    const err = root.querySelector('#m-error');
    const fail = (msg) => { err.textContent = msg; err.classList.remove('hidden'); };
    const title = root.querySelector('#m-title').value.trim();
    if (!title) return fail('Le titre est obligatoire.');
    const urlInput = root.querySelector('#m-url');
    const posterRaw = root.querySelector('#m-poster').value.trim();
    const poster = posterRaw ? safeImageUrl(posterRaw) : '';
    if (posterRaw && !poster) return fail('L’adresse de l’affiche doit commencer par http:// ou https://');
    const patch = {
      title,
      category: root.querySelector('#m-category').value,
      year: Number(root.querySelector('#m-year').value) || null,
      quality: root.querySelector('#m-quality').value,
      synopsis: root.querySelector('#m-synopsis').value.trim()
    };
    if (poster || posterRaw === '') patch.poster = poster;
    if (urlInput) {
      const parsed = analyzeMediaUrl(urlInput.value);
      if (!parsed.url || parsed.sourceType === 'invalid') return fail('Lien invalide : collez une adresse http(s), un lien Google Drive, YouTube ou Vimeo.');
      Object.assign(patch, {
        url: parsed.url,
        streamUrl: ['direct', 'hls', 'dash', 'embed'].includes(parsed.sourceType) ? parsed.playableUrl : '',
        sourceType: parsed.sourceType
      });
    }
    if (editId) {
      await store.updateItem(editId, patch);
      showToast(`« ${title} » enregistré`, 'success');
    } else {
      await store.addItem(patch);
      showToast(`« ${title} » ajouté`, 'success');
    }
    closeModal();
  });

  // Code d'accès
  root.querySelector('#form-login-modal')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = root.querySelector('#login-error');
    try {
      await companion.login(root.querySelector('#login-code').value);
      closeModal();
      showToast('Serveur déverrouillé', 'success');
      await afterServerConnected();
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  });

  wireSettings(root);
}

function wireSettings(root) {
  const rerender = () => openModal(renderSettingsModal(state.settingsState));

  root.querySelectorAll('[data-switch-profile]').forEach((b) => b.addEventListener('click', async () => {
    await store.setActiveProfile(b.dataset.switchProfile);
    showToast(`Profil : ${store.getActiveProfile().name}`, 'info');
    rerender();
  }));
  root.querySelectorAll('[data-edit-profile]').forEach((b) => b.addEventListener('click', () => {
    state.settingsState = { editProfileId: b.dataset.editProfile };
    rerender();
  }));
  root.querySelector('[data-cancel-profile]')?.addEventListener('click', () => { state.settingsState = {}; rerender(); });
  root.querySelectorAll('[data-profile-color]').forEach((b) => b.addEventListener('click', () => {
    root.querySelectorAll('[data-profile-color]').forEach((x) => x.classList.toggle('active', x === b));
  }));
  root.querySelector('#form-edit-profile')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const color = root.querySelector('[data-profile-color].active')?.dataset.profileColor;
    await store.updateProfile(e.target.dataset.profileId, { name: root.querySelector('#edit-profile-name').value, color });
    state.settingsState = {};
    showToast('Profil enregistré', 'success');
    rerender();
  });
  root.querySelector('[data-delete-profile]')?.addEventListener('click', async (e) => {
    const p = store.profiles.find((x) => x.id === e.currentTarget.dataset.deleteProfile);
    if (!p || !confirm(`Supprimer le profil « ${p.name} » ? Ses reprises de lecture seront perdues.`)) return;
    try {
      await store.deleteProfile(p.id);
      state.settingsState = {};
      showToast('Profil supprimé', 'info');
      rerender();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  root.querySelector('#form-add-profile')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const colors = ['#E0A44B', '#4B9CE0', '#52B788', '#D97757', '#C89B3C', '#9B7BE0'];
    const created = await store.addProfile(root.querySelector('#new-profile-name').value, colors[store.profiles.length % colors.length]);
    if (created) {
      await store.setActiveProfile(created.id);
      showToast(`Profil « ${created.name} » créé`, 'success');
      rerender();
    }
  });

  const onSelect = (id, key, after) => root.querySelector(id)?.addEventListener('change', async (e) => {
    await store.updateSettings({ [key]: e.target.value });
    if (after) after();
  });
  onSelect('#set-theme', 'theme', applyThemeAndMode);
  onSelect('#set-sub-lang', 'subtitleLang');
  onSelect('#set-audio-lang', 'audioLang');
  onSelect('#set-sub-size', 'subtitleSize', applyThemeAndMode);

  const onSwitch = (id, key, after) => root.querySelector(id)?.addEventListener('click', async (e) => {
    const next = !(key === 'syncEnabled' ? store.settings.syncEnabled !== false : store.settings[key]);
    await store.updateSettings({ [key]: next });
    e.currentTarget.setAttribute('aria-checked', String(next));
    if (after) after(next);
  });
  onSwitch('#set-tv-mode', 'tvMode', (on) => { applyThemeAndMode(); showToast(on ? 'Mode TV activé (flèches / télécommande)' : 'Mode standard', 'info'); });
  onSwitch('#set-autoplay', 'autoPlayNext');
  onSwitch('#set-sync', 'syncEnabled', (on) => { if (on && companion.connected) companion.pullUserData().catch(() => {}); });

  root.querySelector('#btn-save-tmdb')?.addEventListener('click', async () => {
    const key = root.querySelector('#set-tmdb').value.trim();
    await store.updateSettings({ tmdbApiKey: key });
    showToast(key ? 'Clé TMDB enregistrée' : 'Clé TMDB supprimée', 'success');
  });

  root.querySelector('#btn-export-json')?.addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([store.exportBackup()], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `keibstream-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Sauvegarde téléchargée', 'success');
  });
  root.querySelector('#btn-import-json')?.addEventListener('click', () => document.getElementById('hidden-backup-input').click());
  root.querySelector('#btn-export-m3u-set')?.addEventListener('click', () => {
    casting.downloadM3UPlaylist(store.items);
    showToast('Playlist keibstream-tv.m3u téléchargée', 'success');
  });
  root.querySelector('#btn-reset-all')?.addEventListener('click', async () => {
    if (!confirm('Effacer la vidéothèque, les profils et les réglages de cet appareil ?\nLe serveur et ses vidéos ne sont pas touchés.')) return;
    await store.resetAll();
    applyThemeAndMode();
    closeModal();
    showToast('Vidéothèque réinitialisée', 'success');
    // Les vidéos du serveur reviennent aussitôt
    if (companion.connected) companion.syncFromServer().catch(() => {});
  });
}

/* ---------------- Fenêtre de diffusion : événements ---------------- */

function wireCastDrawer() {
  const root = els.drawerPanel;
  const item = state.castDrawerItem;

  root.querySelectorAll('[data-close-drawer]').forEach((b) => b.addEventListener('click', () => closeCastDrawer()));

  root.querySelectorAll('[data-drawer-cast]').forEach((btn) => btn.addEventListener('click', async () => {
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
        showToast(`Lancé sur la TV ${remoteHub.code}`, 'success');
        closeCastDrawer();
      }
    } catch (err) {
      showToast(err.message, 'info');
    }
  }));

  root.querySelector('#drawer-discover-dlna')?.addEventListener('click', async (e) => {
    const list = await runTask(() => casting.discoverDlnaDevices(), { button: e.currentTarget });
    if (list) {
      showToast(list.length ? `${list.length} TV trouvée(s)` : 'Aucune TV DLNA trouvée', 'info');
      refreshDrawer();
    }
  });

  root.querySelectorAll('[data-drawer-dlna]').forEach((btn) => btn.addEventListener('click', async () => {
    const transcode = Boolean(root.querySelector('#drawer-dlna-transcode')?.checked);
    if (item) {
      const ok = await runTask(() => casting.castToDlna(btn.dataset.drawerDlna, item, { transcode }), { pending: 'Envoi à la TV…', button: btn });
      if (ok) {
        showToast(`Lecture sur ${casting.activeTarget.name}`, 'success');
        if (player.isOpen) player.close();
        refreshDrawer();
      }
    } else {
      const dev = casting.dlnaDevices.find((d) => d.id === btn.dataset.drawerDlna);
      if (dev) {
        casting.activeTarget = { kind: 'dlna', id: dev.id, name: dev.name, device: dev };
        casting.emit();
        showToast(`TV ${dev.name} choisie`, 'success');
        closeCastDrawer();
      }
    }
  }));

  root.querySelectorAll('[data-dlna-cmd]').forEach((btn) => btn.addEventListener('click', async () => {
    await runTask(() => casting.controlDlna(btn.dataset.dlnaCmd), { button: btn });
    refreshDrawer();
  }));

  root.querySelector('#drawer-pair-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = await runTask(() => remoteHub.pairController(root.querySelector('#drawer-pair-input').value), { button: e.submitter });
    if (!code) return;
    casting.activeTarget = { kind: 'tv-remote', id: code, name: `TV Keibstream (${code})` };
    casting.emit();
    if (item) {
      await runTask(() => casting.castToPairedTv(item), { success: `Appairé et lancé sur la TV ${code}` });
      closeCastDrawer();
    } else {
      showToast(`Appairé à la TV ${code}`, 'success');
      refreshDrawer();
    }
  });

  root.querySelector('#drawer-open-receiver')?.addEventListener('click', () => {
    closeCastDrawer();
    openTvReceiverModal();
  });

  root.querySelectorAll('[data-copy-url]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(btn.dataset.copyUrl);
      showToast('Lien copié', 'success');
    } catch {
      showToast('Copie impossible sur ce navigateur', 'error');
    }
  }));

  wireRemotePadButtons(root);
}

/* ---------------- Serveur compagnon ---------------- */

async function afterServerConnected() {
  updateChrome();
  if (companion.connected) {
    await companion.syncFromServer().catch((err) => showToast(err.message, 'error'));
    casting.loadDlnaDevices();
  }
  renderMainView();
}

async function connectServer({ announce = false, button = null } = {}) {
  if (button) button.disabled = true;
  const info = await companion.checkHealth();
  if (button && button.isConnected) button.disabled = false;
  if (!info) {
    if (announce) showToast(store.settings.serverUrl ? `Serveur injoignable (${companion.lastError || 'aucune réponse'})` : 'Aucun serveur Keibstream à cette adresse', 'error');
    renderMainView();
    updateChrome();
    return false;
  }
  if (companion.authRequired && !companion.connected) {
    if (announce || !state.loginShown) {
      state.loginShown = true;
      openModal(renderLoginModal(), true);
    }
    renderMainView();
    updateChrome();
    return false;
  }
  await afterServerConnected();
  if (announce) showToast(`Serveur connecté : ${info.name || info.hostname || companion.baseUrl}`, 'success');
  return true;
}

/* ---------------- Recherche ---------------- */

function clearSearch(render = true) {
  els.searchInput.value = '';
  state.search = '';
  els.searchClear.classList.add('hidden');
  if (render) renderMainView();
}

/* ---------------- Démarrage ---------------- */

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
  player.onOpen = () => {
    closeCastDrawer({ keepHistory: true });
    pushOverlay('player');
  };
  player.onClose = (_item, { fromHistory }) => {
    if (!fromHistory) popOverlay('player');
    if (state.needsRender) renderMainView();
  };

  tvNav = new TvNavigationController(player, () => {
    if (player.isOpen) { player.close(); return; }
    if (els.tvReceiverModal.classList.contains('open')) { els.tvReceiverModal.classList.remove('open'); return; }
    if (isDrawerOpen()) { closeCastDrawer(); return; }
    if (isModalOpen()) { closeModal(); return; }
    if (state.search) { clearSearch(); return; }
    if (state.route === 'series') navigate('library');
    else if (state.route !== 'home') navigate('home');
  });
  tvNav.init();

  await store.init();
  applyThemeAndMode();

  store.subscribe((events) => {
    updateChrome();
    if (events.every((e) => e === 'dirty')) return;
    // Pendant la lecture, la vue derrière le lecteur est mise à jour à la fermeture
    if (player.isOpen) { state.needsRender = true; return; }
    if (state.route === 'sources' && els.view.contains(document.activeElement) && document.activeElement.matches('input, textarea')) {
      state.needsRender = true;
      return;
    }
    scheduleRender();
  });
  casting.subscribe(() => updateChrome());
  companion.onChange(() => updateChrome());
  remoteHub.onStateChange(() => {
    updateChrome();
    if (state.route === 'cast' && !player.isOpen) scheduleRender();
    if (isDrawerOpen() && remoteHub.role === 'controller') refreshDrawer();
  });

  // Navigation
  document.querySelectorAll('[data-nav]').forEach((btn) => btn.addEventListener('click', () => navigate(btn.dataset.nav)));
  window.addEventListener('hashchange', applyRoute);
  window.addEventListener('popstate', () => {
    if (suppressPop) {
      suppressPop = false;
      const then = state.afterPop;
      state.afterPop = null;
      if (then) then();
      return;
    }
    // Ordre : la fenêtre du dessus d'abord
    if (isDrawerOpen()) { closeCastDrawer({ fromHistory: true }); return; }
    if (isModalOpen()) { closeModal({ fromHistory: true }); return; }
    if (player.isOpen) player.close({ fromHistory: true });
  });

  document.getElementById('sidebar-collapse-btn')?.addEventListener('click', () => {
    const shell = document.getElementById('app-shell');
    shell.classList.toggle('sidebar-collapsed');
    localStorage.setItem('keibstream_sidebar', shell.classList.contains('sidebar-collapsed') ? 'collapsed' : 'open');
  });
  if (localStorage.getItem('keibstream_sidebar') === 'collapsed') document.getElementById('app-shell').classList.add('sidebar-collapsed');

  document.getElementById('topbar-add-btn')?.addEventListener('click', () => openModal(renderAddEditModal(null), true));
  document.getElementById('topbar-cast-btn')?.addEventListener('click', () => openCastDrawer(player.isOpen ? player.currentItem : null));
  document.getElementById('topbar-tv-btn')?.addEventListener('click', async () => {
    const next = !store.settings.tvMode;
    await store.updateSettings({ tvMode: next });
    applyThemeAndMode();
    showToast(next ? 'Mode TV activé (flèches / télécommande)' : 'Mode standard', 'info');
  });
  const openSettings = () => openModal(renderSettingsModal());
  document.getElementById('topbar-profile-btn')?.addEventListener('click', openSettings);
  document.getElementById('sidebar-settings-btn')?.addEventListener('click', openSettings);
  document.getElementById('mobile-settings-btn')?.addEventListener('click', openSettings);
  document.getElementById('sidebar-server-btn')?.addEventListener('click', () => {
    if (companion.reachable && companion.authRequired && !companion.connected) openModal(renderLoginModal(), true);
    else navigate('sources');
  });

  // Recherche (avec un léger délai pour les grandes bibliothèques)
  const runSearch = debounce(() => {
    if (state.search && !['library', 'favorites'].includes(state.route)) {
      navigate('library');
      return;
    }
    renderMainView();
  }, 120);
  els.searchInput.addEventListener('input', (e) => {
    state.search = e.target.value.trim();
    els.searchClear.classList.toggle('hidden', !state.search);
    runSearch();
  });
  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { clearSearch(); els.searchInput.blur(); e.stopPropagation(); }
    if (e.key === 'Enter') { els.searchInput.blur(); const first = els.view.querySelector('.media-card'); if (first) first.focus(); }
  });
  els.searchClear.addEventListener('click', () => { clearSearch(); els.searchInput.focus(); });

  els.modalBackdrop.addEventListener('click', (e) => { if (e.target === els.modalBackdrop) closeModal(); });
  els.drawerBackdrop.addEventListener('click', () => closeCastDrawer());

  // Champs de fichiers cachés
  const onFiles = (id, handler) => document.getElementById(id).addEventListener('change', async (e) => {
    const files = e.target.files;
    if (files && files.length) await handler(files);
    e.target.value = '';
  });
  onFiles('hidden-files-input', (files) => runTask(() => importLocalFileList(files, 'Fichiers locaux'), { success: (n) => `${n} vidéo(s) ajoutée(s)` }).then((n) => n && navigate('library')));
  onFiles('hidden-dir-input', (files) => runTask(() => importLocalFileList(files, files[0].webkitRelativePath.split('/')[0] || 'Dossier importé'), { success: (n) => `${n} vidéo(s) importée(s)` }).then((n) => n && navigate('library')));
  onFiles('hidden-m3u-input', (files) => runTask(async () => importM3UText(files[0].name.replace(/\.[^.]+$/, ''), await files[0].text()), { success: (n) => `${n} flux importés` }));
  onFiles('hidden-backup-input', async (files) => {
    const n = await runTask(async () => store.importBackup(await files[0].text()), { success: (c) => `Sauvegarde restaurée (${c} vidéos)` });
    if (n !== null) {
      applyThemeAndMode();
      closeModal();
    }
  });

  // Raccourcis globaux (« / » recherche, « T » mode TV)
  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || player.isOpen || e.altKey) return;
    if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
      e.preventDefault();
      els.searchInput.focus();
    } else if (e.key.toLowerCase() === 't' && !e.metaKey && !e.ctrlKey && !isModalOpen()) {
      store.updateSettings({ tvMode: !store.settings.tvMode }).then(applyThemeAndMode);
    }
  });

  // Installation PWA
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    document.getElementById('pwa-install-btn')?.classList.remove('hidden');
  });
  document.getElementById('pwa-install-btn')?.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    document.getElementById('pwa-install-btn').classList.add('hidden');
  });

  // Service worker (HTTPS ou localhost) avec proposition de mise à jour
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing;
        if (!sw) return;
        sw.addEventListener('statechange', () => {
          if (sw.state === 'installed' && navigator.serviceWorker.controller) {
            showToast('Nouvelle version de Keibstream disponible', 'info', { label: 'Mettre à jour', run: () => sw.postMessage('skipWaiting') });
          }
        });
      });
    }).catch(() => {});
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading || player.isOpen) return;
      reloading = true;
      location.reload();
    });
  }

  window.addEventListener('online', () => { if (!companion.connected) connectServer(); });
  // La reprise est enregistrée quand on quitte l'onglet ; la synchro reprend au retour
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && companion.connected) companion.pushUserDataSoon.flush();
    if (document.visibilityState === 'visible' && companion.connected && !player.isOpen) companion.pullUserData().catch(() => {});
  });

  // Paramètres d'URL : ?mode=tv, ?pair=CODE&server=…, partage (Web Share Target), anciens liens #sources
  const params = new URLSearchParams(location.search);
  const legacy = (location.hash || '').replace(/^#/, '');
  if (['home', 'library', 'favorites', 'sources', 'cast'].includes(legacy)) history.replaceState(null, '', routeHash(legacy));
  const serverParam = params.get('server');
  if (serverParam && !store.settings.serverUrl && /^https?:\/\/[^\s]+$/i.test(serverParam) && safeUrl(serverParam)) {
    await store.updateSettings({ serverUrl: serverParam.replace(/\/+$/, '') });
  }

  applyRoute();

  // Recherche du serveur compagnon en arrière-plan
  connectServer();

  if (params.get('mode') === 'tv') {
    await openTvReceiverModal();
  } else if (params.get('pair')) {
    const code = params.get('pair');
    if (serverParam) await companion.checkHealth();
    const paired = await runTask(() => remoteHub.pairController(code));
    if (paired) {
      casting.activeTarget = { kind: 'tv-remote', id: paired, name: `TV Keibstream (${paired})` };
      casting.emit();
      navigate('cast');
      showToast(`Téléphone appairé à la TV ${paired}`, 'success');
    }
  } else if (params.get('share_url') || params.get('share_text')) {
    const shared = params.get('share_url') || (params.get('share_text') || '').match(/https?:\/\/\S+/)?.[0] || '';
    openModal(renderAddEditModal({ title: params.get('share_title') || '', url: shared }), true);
  }
  if (params.toString()) history.replaceState(history.state, '', location.pathname + location.hash);
}

document.addEventListener('DOMContentLoaded', bootstrap);
