/* ==========================================================================
   Keibstream Cinema OS — Modular UI Renderer
   Renders Home Showcase, Library, NAS Sources Hub, Cast & TV Hub,
   Media Detail Modal, Add/Edit Media Modal, Profiles & Settings, Toasts
   ========================================================================== */

import { CATEGORIES, NAS_PRESETS, SHORTCUTS, APP_VERSION } from './config.js';
import { store } from './storage.js';
import {
  companion,
  formatBytes,
  formatDuration,
  formatTimecode,
  generatePosterDataUri,
  resolveStreamUrl
} from './sources.js';
import { casting } from './casting.js';
import { remoteHub, renderQrSvg } from './remote.js';
import { icon } from './icons.js';

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sourceBadgeInfo(item) {
  switch (item.sourceType) {
    case 'nas': return { label: 'NAS', cls: 'source-nas' };
    case 'webdav': return { label: 'WebDAV', cls: 'source-nas' };
    case 'jellyfin': return { label: 'Jellyfin', cls: 'source-stream' };
    case 'plex': return { label: 'Plex', cls: 'source-stream' };
    case 'hls': return { label: 'HLS', cls: 'source-stream' };
    case 'direct': return { label: 'Direct', cls: 'source-stream' };
    case 'local-file': return { label: 'Local', cls: '' };
    case 'drive':
    case 'drive-folder': return { label: 'Drive', cls: '' };
    default: return { label: 'Flux', cls: '' };
  }
}

export function posterUrlFor(item) {
  return item.poster || generatePosterDataUri(item.title, item.category || 'Keibstream');
}

/* --- Poster Card (Grid & Shelf) --- */
export function renderMediaCard(item) {
  const prog = store.getProgress(item.id);
  const src = sourceBadgeInfo(item);
  const poster = posterUrlFor(item);
  const metaParts = [item.year, item.category, item.duration ? formatDuration(item.duration) : ''].filter(Boolean);

  return `
    <article class="media-card" tabindex="0" data-media-id="${esc(item.id)}" aria-label="${esc(item.title)}">
      <div class="poster-frame">
        <img src="${esc(poster)}" alt="${esc(item.title)}" loading="lazy" decoding="async" data-fallback-title="${esc(item.title)}" data-fallback-sub="${esc(item.category || 'Keibstream')}" />
        <div class="poster-scrim"></div>
        <div class="poster-badges-top">
          <span class="media-badge ${src.cls}">${esc(src.label)}</span>
          ${item.quality ? `<span class="media-badge quality">${esc(item.quality)}</span>` : ''}
        </div>
        <div class="poster-quick-actions">
          <button class="quick-play-btn" type="button" data-action="play" data-id="${esc(item.id)}">
            ${icon('play')} ${prog.percent > 2 && prog.percent < 94 ? 'Reprendre' : 'Lire'}
          </button>
          <div class="quick-icon-group">
            <button class="quick-icon-btn" type="button" title="Diffuser sur TV" data-action="cast" data-id="${esc(item.id)}">
              ${icon('cast')}
            </button>
            <button class="quick-icon-btn ${item.favorite ? 'fav-active' : ''}" type="button" title="Favori" data-action="favorite" data-id="${esc(item.id)}">
              ${icon(item.favorite ? 'heartFill' : 'heart')}
            </button>
          </div>
        </div>
        ${prog.percent > 1 ? `
          <div class="poster-progress">
            <div class="poster-progress-fill" style="width:${prog.percent}%"></div>
          </div>` : ''}
      </div>
      <div class="card-caption">
        <div class="card-title truncate">${esc(item.title)}</div>
        <div class="card-sub truncate">
          <span>${esc(metaParts.join(' • ') || 'Vidéo')}</span>
        </div>
      </div>
      <div class="list-row-actions">
        <button class="btn btn-primary btn-sm" type="button" data-action="play" data-id="${esc(item.id)}">${icon('play')} Lire</button>
        <button class="btn btn-surface btn-sm" type="button" data-action="cast" data-id="${esc(item.id)}">${icon('cast')} TV</button>
        <button class="btn btn-ghost btn-sm" type="button" data-action="details" data-id="${esc(item.id)}">${icon('info')}</button>
      </div>
    </article>
  `;
}

/* --- Continue Watching Landscape Card --- */
export function renderContinueCard(item, prog) {
  const thumb = item.backdrop || posterUrlFor(item);
  const remaining = prog.duration > prog.currentTime ? formatDuration(prog.duration - prog.currentTime) : '';
  return `
    <article class="continue-card" tabindex="0" data-action="play" data-id="${esc(item.id)}">
      <div class="continue-thumb">
        <img src="${esc(thumb)}" alt="${esc(item.title)}" loading="lazy" />
        <div class="continue-play-overlay">
          <div class="continue-play-circle">${icon('play')}</div>
        </div>
        <div class="poster-progress">
          <div class="poster-progress-fill" style="width:${prog.percent}%"></div>
        </div>
      </div>
      <div class="continue-body">
        <div class="continue-title truncate">${esc(item.title)}</div>
        <div class="continue-meta">
          <span>${formatTimecode(prog.currentTime)}</span>
          <span>${remaining ? `${remaining} restantes` : `${prog.percent}%`}</span>
        </div>
      </div>
    </article>
  `;
}

/* --- View 1: Home Cinema Showcase --- */
export function renderHomeView(state) {
  const items = store.items;
  const featured = items.find((i) => i.featured) || items[0];
  const continueList = store.getContinueWatching();
  const directReady = items.filter((i) => ['nas', 'webdav', 'jellyfin', 'plex', 'direct', 'hls', 'local-file'].includes(i.sourceType));
  const favorites = items.filter((i) => i.favorite);
  const recent = [...items].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, 12);

  const heroHtml = featured ? `
    <section class="hero-showcase" aria-label="Film à la une">
      <img class="hero-backdrop" src="${esc(featured.backdrop || posterUrlFor(featured))}" alt="" />
      <div class="hero-scrim"></div>
      <div class="hero-content">
        <div class="hero-kicker">${icon('spark')} Sélection Cinéma • ${esc(featured.quality || 'HD')}</div>
        <h1 class="hero-title">${esc(featured.title)}</h1>
        <div class="hero-meta">
          ${featured.year ? `<span>${esc(featured.year)}</span><span class="hero-meta-dot">•</span>` : ''}
          ${featured.category ? `<span>${esc(featured.category)}</span><span class="hero-meta-dot">•</span>` : ''}
          ${featured.duration ? `<span>${formatDuration(featured.duration)}</span>` : ''}
          ${featured.rating ? `<span class="hero-meta-dot">•</span><span>★ ${esc(featured.rating)}</span>` : ''}
        </div>
        <p class="hero-synopsis line-clamp-3">${esc(featured.synopsis || 'Prêt pour une lecture immédiate sur cet appareil ou en diffusion vers votre téléviseur.')}</p>
        <div class="hero-actions">
          <button class="btn btn-primary" type="button" data-action="play" data-id="${esc(featured.id)}">
            ${icon('play')} Regarder maintenant
          </button>
          <button class="btn btn-secondary" type="button" data-action="cast" data-id="${esc(featured.id)}">
            ${icon('cast')} Diffuser sur TV
          </button>
          <button class="btn btn-secondary" type="button" data-action="details" data-id="${esc(featured.id)}">
            ${icon('info')} Détails
          </button>
        </div>
      </div>
    </section>
  ` : '';

  return `
    ${heroHtml}
    <div class="content-stack">
      ${continueList.length ? `
        <section>
          <div class="shelf-header">
            <div>
              <h2 class="shelf-title">Reprendre la lecture</h2>
              <p class="shelf-subtitle">Synchronisé pour ${esc(store.getActiveProfile().name)}</p>
            </div>
          </div>
          <div class="shelf-row wide-row">
            ${continueList.map(({ item, prog }) => renderContinueCard(item, prog)).join('')}
          </div>
        </section>
      ` : ''}

      ${directReady.length ? `
        <section>
          <div class="shelf-header">
            <div>
              <h2 class="shelf-title">Lecture directe & Diffusion TV instantanée</h2>
              <p class="shelf-subtitle">Flux NAS, WebDAV, HLS et MP4 compatibles AirPlay, Chromecast, DLNA et Mode TV</p>
            </div>
            <button class="btn btn-ghost btn-sm" type="button" data-nav="sources">Gérer les sources ${icon('chevronRight')}</button>
          </div>
          <div class="shelf-row">
            ${directReady.slice(0, 12).map((item) => renderMediaCard(item)).join('')}
          </div>
        </section>
      ` : ''}

      <section>
        <div class="shelf-header">
          <div>
            <h2 class="shelf-title">Ajouts récents</h2>
            <p class="shelf-subtitle">${items.length} titre${items.length > 1 ? 's' : ''} dans votre vidéothèque</p>
          </div>
          <button class="btn btn-ghost btn-sm" type="button" data-nav="library">Tout explorer ${icon('chevronRight')}</button>
        </div>
        <div class="shelf-row">
          ${recent.map((item) => renderMediaCard(item)).join('')}
        </div>
      </section>

      ${favorites.length ? `
        <section>
          <div class="shelf-header">
            <div>
              <h2 class="shelf-title">Mes Favoris</h2>
              <p class="shelf-subtitle">Vos incontournables prêts à lancer</p>
            </div>
            <button class="btn btn-ghost btn-sm" type="button" data-nav="favorites">Voir tout ${icon('chevronRight')}</button>
          </div>
          <div class="shelf-row">
            ${favorites.slice(0, 12).map((item) => renderMediaCard(item)).join('')}
          </div>
        </section>
      ` : ''}
    </div>
  `;
}

/* --- View 2: Full Filterable Library / Favorites --- */
export function renderLibraryView(state, favoritesOnly = false) {
  let list = [...store.items];

  if (favoritesOnly) list = list.filter((i) => i.favorite);
  if (state.category !== 'all') {
    if (state.category === 'unwatched') list = list.filter((i) => !store.getProgress(i.id).watched);
    else list = list.filter((i) => (i.category || 'Autre') === state.category);
  }
  if (state.sourceFilter !== 'all') {
    if (state.sourceFilter === 'nas') list = list.filter((i) => ['nas', 'webdav', 'jellyfin', 'plex'].includes(i.sourceType));
    else if (state.sourceFilter === 'drive') list = list.filter((i) => ['drive', 'drive-folder'].includes(i.sourceType));
    else if (state.sourceFilter === 'direct') list = list.filter((i) => ['direct', 'hls', 'dash', 'embed'].includes(i.sourceType));
    else if (state.sourceFilter === 'local') list = list.filter((i) => i.sourceType === 'local-file');
  }
  if (state.search) {
    const q = state.search.toLowerCase();
    list = list.filter((i) =>
      (i.title || '').toLowerCase().includes(q) ||
      (i.category || '').toLowerCase().includes(q) ||
      (i.saga || '').toLowerCase().includes(q) ||
      (i.synopsis || '').toLowerCase().includes(q) ||
      (i.tags || []).some((t) => t.toLowerCase().includes(q))
    );
  }

  switch (state.sort) {
    case 'alpha': list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'fr')); break;
    case 'year': list.sort((a, b) => (b.year || 0) - (a.year || 0)); break;
    case 'rating': list.sort((a, b) => (b.rating || 0) - (a.rating || 0)); break;
    default: list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }

  const usedCats = ['all', 'unwatched', ...new Set(store.items.map((i) => i.category).filter(Boolean))];

  return `
    <div class="content-stack">
      <div class="shelf-header" style="margin-bottom:0">
        <div>
          <h1 class="shelf-title" style="font-size:1.65rem">${favoritesOnly ? 'Mes Favoris' : (state.search ? `Résultats pour « ${esc(state.search)} »` : 'Bibliothèque complète')}</h1>
          <p class="shelf-subtitle">${list.length} média${list.length > 1 ? 's' : ''} affiché${list.length > 1 ? 's' : ''}</p>
        </div>
        <div class="shelf-controls">
          <select class="select" id="lib-source-filter" style="height:36px; width:auto" aria-label="Filtrer par source">
            <option value="all" ${state.sourceFilter === 'all' ? 'selected' : ''}>Toutes sources</option>
            <option value="nas" ${state.sourceFilter === 'nas' ? 'selected' : ''}>NAS / WebDAV / Jellyfin / Plex</option>
            <option value="direct" ${state.sourceFilter === 'direct' ? 'selected' : ''}>Direct / HLS / IPTV</option>
            <option value="drive" ${state.sourceFilter === 'drive' ? 'selected' : ''}>Google Drive</option>
            <option value="local" ${state.sourceFilter === 'local' ? 'selected' : ''}>Disque local</option>
          </select>
          <select class="select" id="lib-sort" style="height:36px; width:auto" aria-label="Trier">
            <option value="recent" ${state.sort === 'recent' ? 'selected' : ''}>Plus récents</option>
            <option value="alpha" ${state.sort === 'alpha' ? 'selected' : ''}>A → Z</option>
            <option value="year" ${state.sort === 'year' ? 'selected' : ''}>Année</option>
            <option value="rating" ${state.sort === 'rating' ? 'selected' : ''}>Note</option>
          </select>
          <button class="icon-circle-btn" type="button" id="toggle-view-mode" title="Basculer Grille / Liste">
            ${icon(state.viewMode === 'grid' ? 'list' : 'grid')}
          </button>
        </div>
      </div>

      ${!favoritesOnly ? `
        <div class="chip-strip" role="tablist" aria-label="Filtrer par genre">
          ${usedCats.map((c) => `
            <button class="chip ${state.category === c ? 'active' : ''}" type="button" data-filter-cat="${esc(c)}">
              ${c === 'all' ? 'Tout' : c === 'unwatched' ? 'Non visionnés' : esc(c)}
            </button>
          `).join('')}
        </div>
      ` : ''}

      ${list.length ? `
        <div class="media-grid ${state.viewMode === 'list' ? 'list-view' : ''}">
          ${list.map((item) => renderMediaCard(item)).join('')}
        </div>
      ` : `
        <div class="empty-state">
          ${icon('film')}
          <h3>Aucun média trouvé</h3>
          <p>Ajoutez un film, connectez votre NAS (Synology, QNAP, TrueNAS, WebDAV, Jellyfin, Plex) ou réinitialisez vos filtres.</p>
          <div style="display:flex; gap:10px; flex-wrap:wrap; justify-content:center; margin-top:6px">
            <button class="btn btn-primary btn-sm" type="button" data-open-modal="add-media">${icon('plus')} Ajouter un média</button>
            <button class="btn btn-surface btn-sm" type="button" data-nav="sources">${icon('server')} Connecter un NAS</button>
          </div>
        </div>
      `}
    </div>
  `;
}

/* --- View 3: NAS, Cloud & Network Sources Hub --- */
export function renderSourcesView(state) {
  const srv = companion.info;
  const activeTab = state.sourceTab || 'nas';

  return `
    <div class="content-stack">
      <div class="shelf-header" style="margin-bottom:0">
        <div>
          <h1 class="shelf-title" style="font-size:1.65rem">Sources NAS, Cloud & Réseau</h1>
          <p class="shelf-subtitle">Connectez Synology, QNAP, TrueNAS, Unraid, Freebox, WebDAV, Jellyfin, Plex, IPTV ou vos disques locaux</p>
        </div>
        <div class="shelf-controls">
          ${companion.connected ? `
            <button class="btn btn-primary btn-sm" type="button" id="btn-rescan-server">${icon('refresh')} Rescanner le NAS</button>
          ` : ''}
        </div>
      </div>

      <!-- Companion Server Status Card -->
      <div class="surface-card">
        <div class="surface-card-head">
          <div>
            <div style="display:flex; align-items:center; gap:10px">
              <span class="status-dot ${companion.connected ? 'online' : ''}"></span>
              <h2 class="surface-card-title">Serveur Compagnon Keibstream (NAS / Docker / PC)</h2>
            </div>
            <p class="surface-card-desc">
              ${companion.connected
                ? `Connecté à <strong>${esc(companion.baseUrl)}</strong> • Hôte : ${esc(srv.hostname)} • FFmpeg : ${srv.ffmpeg ? 'Actif (Transcodage MKV/HEVC/HLS prêt)' : 'Non détecté (Direct Play actif)'} • IP LAN : ${esc((srv.lanUrls || []).join(', ') || companion.baseUrl)}`
                : 'Mode PWA autonome actif. Pour débloquer le scan automatique de dossiers NAS (SMB/NFS), le transcodage MKV/HEVC via FFmpeg, le proxy WebDAV sans CORS et la diffusion DLNA vers les Smart TV, lancez le serveur compagnon sur votre NAS ou PC.'}
            </p>
          </div>
        </div>

        <form id="form-server-connect" class="form-row" style="align-items:end">
          <div class="field">
            <label for="srv-url-input">Adresse du serveur Keibstream (LAN, NAS ou Tailscale)</label>
            <input class="input" id="srv-url-input" type="url" value="${esc(store.settings.serverUrl || companion.baseUrl || '')}" placeholder="ex: http://192.168.1.50:8096" />
          </div>
          <div style="display:flex; gap:8px">
            <button class="btn btn-primary" type="submit">${icon('server')} Tester & Connecter</button>
            ${companion.connected ? `<button class="btn btn-surface" type="button" id="btn-sync-server">${icon('refresh')} Synchroniser</button>` : ''}
          </div>
        </form>
      </div>

      <!-- Universal Source Connector Wizard -->
      <div class="panel-grid">
        <div class="surface-card">
          <h2 class="surface-card-title">Ajouter une source de médias</h2>
          <div class="tab-bar" role="tablist">
            <button class="tab-btn ${activeTab === 'nas' ? 'active' : ''}" type="button" data-source-tab="nas">NAS / Dossier</button>
            <button class="tab-btn ${activeTab === 'webdav' ? 'active' : ''}" type="button" data-source-tab="webdav">WebDAV</button>
            <button class="tab-btn ${activeTab === 'jellyfin' ? 'active' : ''}" type="button" data-source-tab="jellyfin">Jellyfin / Emby</button>
            <button class="tab-btn ${activeTab === 'plex' ? 'active' : ''}" type="button" data-source-tab="plex">Plex</button>
            <button class="tab-btn ${activeTab === 'iptv' ? 'active' : ''}" type="button" data-source-tab="iptv">IPTV / M3U</button>
          </div>

          ${activeTab === 'nas' ? `
            <div class="form-stack">
              <div style="display:flex; flex-direction:column; gap:10px; padding:14px; border-radius:12px; background:var(--bg-elevated); border:1px solid var(--border-subtle)">
                <strong>Option A — Ouvrir un dossier local ou NAS monté (sans serveur)</strong>
                <p class="field-hint">Fonctionne immédiatement sur tout dossier local ou partage réseau SMB/NFS monté sur votre PC/Mac (ex : <code>Z:\\Films</code>, <code>/Volumes/NAS/Films</code>).</p>
                <div style="display:flex; gap:8px; flex-wrap:wrap">
                  <button class="btn btn-primary btn-sm" type="button" id="btn-pick-local-folder">${icon('folder')} Choisir un dossier (PC / NAS monté)</button>
                  <button class="btn btn-surface btn-sm" type="button" id="btn-pick-local-files">${icon('upload')} Sélectionner des fichiers vidéo</button>
                </div>
              </div>

              <form id="form-nas-folder" class="form-stack">
                <strong>Option B — Dossier indexé par le Serveur Compagnon NAS</strong>
                <div class="chip-strip">
                  ${NAS_PRESETS.map((p) => `<button class="chip" type="button" data-nas-preset="${esc(p.pathExample)}" data-nas-name="${esc(p.name)}">${esc(p.name)}</button>`).join('')}
                </div>
                <div class="form-row">
                  <div class="field">
                    <label for="nas-name">Nom de la bibliothèque</label>
                    <input class="input" id="nas-name" placeholder="ex: Films 4K Synology" required />
                  </div>
                  <div class="field">
                    <label for="nas-path">Chemin du dossier sur le serveur / NAS</label>
                    <input class="input" id="nas-path" placeholder="ex: /volume1/video ou /media/films" required />
                  </div>
                </div>
                <button class="btn btn-surface" type="submit">${icon('server')} Indexer ce dossier NAS</button>
              </form>
            </div>
          ` : ''}

          ${activeTab === 'webdav' ? `
            <form id="form-webdav" class="form-stack">
              <p class="field-hint">Compatible Synology DSM WebDAV, QNAP, Nextcloud, OwnCloud, Freebox, Infomaniak kDrive, Box.</p>
              <div class="field">
                <label for="wd-name">Nom de la source</label>
                <input class="input" id="wd-name" placeholder="ex: Synology Maison" required />
              </div>
              <div class="field">
                <label for="wd-url">URL WebDAV</label>
                <input class="input" id="wd-url" type="url" placeholder="https://mon-nas.local:5006/video" required />
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="wd-user">Identifiant (facultatif)</label>
                  <input class="input" id="wd-user" autocomplete="off" />
                </div>
                <div class="field">
                  <label for="wd-pass">Mot de passe (facultatif)</label>
                  <input class="input" id="wd-pass" type="password" autocomplete="off" />
                </div>
              </div>
              <button class="btn btn-primary" type="submit">${icon('globe')} Scanner le serveur WebDAV</button>
            </form>
          ` : ''}

          ${activeTab === 'jellyfin' ? `
            <form id="form-jellyfin" class="form-stack">
              <p class="field-hint">Importe instantanément vos films, épisodes, jaquettes et flux directs depuis votre serveur Jellyfin ou Emby.</p>
              <div class="field">
                <label for="jf-name">Nom du serveur</label>
                <input class="input" id="jf-name" placeholder="ex: Jellyfin Salon" required />
              </div>
              <div class="field">
                <label for="jf-url">URL Jellyfin / Emby</label>
                <input class="input" id="jf-url" type="url" placeholder="http://192.168.1.50:8096" required />
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="jf-key">Clé API (Tableau de bord → Clés API)</label>
                  <input class="input" id="jf-key" required />
                </div>
                <div class="field">
                  <label for="jf-user">ID Utilisateur (auto si vide)</label>
                  <input class="input" id="jf-user" placeholder="Automatique" />
                </div>
              </div>
              <button class="btn btn-primary" type="submit">${icon('server')} Importer depuis Jellyfin / Emby</button>
            </form>
          ` : ''}

          ${activeTab === 'plex' ? `
            <form id="form-plex" class="form-stack">
              <p class="field-hint">Connectez votre Plex Media Server local ou distant avec votre jeton <code>X-Plex-Token</code>.</p>
              <div class="field">
                <label for="px-name">Nom du serveur</label>
                <input class="input" id="px-name" placeholder="ex: Plex NAS" required />
              </div>
              <div class="field">
                <label for="px-url">URL Plex</label>
                <input class="input" id="px-url" type="url" placeholder="http://192.168.1.50:32400" required />
              </div>
              <div class="field">
                <label for="px-token">X-Plex-Token</label>
                <input class="input" id="px-token" required />
              </div>
              <button class="btn btn-primary" type="submit">${icon('server')} Importer depuis Plex</button>
            </form>
          ` : ''}

          ${activeTab === 'iptv' ? `
            <form id="form-iptv" class="form-stack">
              <p class="field-hint">Importez n’importe quelle playlist <code>.m3u</code> / <code>.m3u8</code> (chaînes TV en direct, TNT, VOD légale ou flux NAS).</p>
              <div class="field">
                <label for="iptv-name">Nom de la playlist</label>
                <input class="input" id="iptv-name" placeholder="ex: Chaînes Direct / VOD" required />
              </div>
              <div class="field">
                <label for="iptv-url">URL du fichier .m3u / .m3u8</label>
                <input class="input" id="iptv-url" type="url" placeholder="https://exemple.fr/playlist.m3u8" />
              </div>
              <div style="display:flex; gap:10px; flex-wrap:wrap">
                <button class="btn btn-primary" type="submit">${icon('radio')} Importer l’URL M3U</button>
                <button class="btn btn-surface" type="button" id="btn-upload-m3u">${icon('upload')} Importer un fichier .m3u local</button>
              </div>
            </form>
          ` : ''}
        </div>

        <!-- Configured Sources + Docker Deployment Guide -->
        <div class="form-stack">
          <div class="surface-card">
            <h2 class="surface-card-title">Sources actives (${store.sources.length})</h2>
            ${store.sources.length ? store.sources.map((s) => `
              <div class="source-item">
                <div class="source-item-main">
                  <div class="source-icon-box">${icon(s.type === 'iptv' ? 'radio' : s.type === 'local-folder' ? 'folder' : 'server')}</div>
                  <div class="truncate">
                    <div class="source-item-title truncate">${esc(s.name)}</div>
                    <div class="source-item-meta">${esc(s.type.toUpperCase())} • ${s.itemCount || 0} vidéos</div>
                  </div>
                </div>
                <div style="display:flex; gap:6px">
                  ${s.type === 'local-folder' ? `<button class="btn btn-surface btn-sm" type="button" data-rescan-local="${esc(s.id)}">${icon('refresh')}</button>` : ''}
                  <button class="btn btn-danger btn-sm" type="button" data-remove-source="${esc(s.id)}">${icon('trash')}</button>
                </div>
              </div>
            `).join('') : `<p class="surface-card-desc">Aucune source externe ajoutée pour l’instant. Utilisez le formulaire à gauche pour connecter un NAS, WebDAV, Jellyfin, Plex, IPTV ou un dossier local.</p>`}
          </div>

          <div class="surface-card">
            <h2 class="surface-card-title">Déploiement 1-clic sur NAS (Docker)</h2>
            <p class="surface-card-desc">Déployez le serveur compagnon sur Synology, QNAP, TrueNAS, Unraid ou Raspberry Pi pour activer DLNA, FFmpeg et le partage multi-écrans sur tout votre foyer :</p>
            <pre class="code-snippet">docker compose up -d
# ou directement avec Node.js (zéro dépendance) :
MEDIA_DIRS="/volume1/video" node server/index.js</pre>
            <div style="display:flex; gap:8px; flex-wrap:wrap">
              <button class="btn btn-surface btn-sm" type="button" id="btn-export-m3u">${icon('download')} Exporter ma vidéothèque en .M3U (TV / VLC / Kodi)</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* --- View 4: Universal TV Casting & Remote Hub --- */
export function renderCastHubView() {
  const status = casting.getStatus();
  const isController = remoteHub.role === 'controller';

  return `
    <div class="content-stack">
      <div class="shelf-header" style="margin-bottom:0">
        <div>
          <h1 class="shelf-title" style="font-size:1.65rem">Diffusion TV & Contrôle Multi-Écrans</h1>
          <p class="shelf-subtitle">Diffusez sur Samsung, LG, Sony, Android TV, Apple TV, Chromecast, Freebox, PS5, Xbox ou tout écran équipé d’un navigateur</p>
        </div>
        <div class="shelf-controls">
          <button class="btn btn-primary btn-sm" type="button" id="btn-start-tv-receiver">${icon('tv')} Transformer cet écran en Récepteur TV</button>
        </div>
      </div>

      <div class="panel-grid">
        <!-- 1. DLNA / UPnP Smart TVs -->
        <div class="surface-card">
          <div class="surface-card-head">
            <div>
              <h2 class="surface-card-title">Smart TVs sur le Wi-Fi (DLNA / UPnP)</h2>
              <p class="surface-card-desc">Samsung Tizen, LG webOS, Sony Bravia, Philips, Freebox, Kodi, VLC — découverte réseau SSDP automatique via le serveur compagnon.</p>
            </div>
            <button class="btn btn-surface btn-sm" type="button" id="btn-discover-dlna">${icon('refresh')} Scanner</button>
          </div>

          ${!companion.connected ? `
            <p class="field-hint">Lancez le serveur compagnon Keibstream sur votre PC ou NAS (avec <code>network_mode: host</code>) pour détecter automatiquement vos téléviseurs DLNA.</p>
          ` : status.dlnaDevices.length ? `
            <div class="form-stack">
              ${status.dlnaDevices.map((d) => `
                <div class="device-row ${status.activeTarget?.id === d.id ? 'connected' : ''}">
                  <div>
                    <div class="source-item-title">${esc(d.name)}</div>
                    <div class="source-item-meta">${esc(d.manufacturer || 'DLNA Renderer')} • ${esc(d.host || '')}</div>
                  </div>
                  <button class="btn ${status.activeTarget?.id === d.id ? 'btn-primary' : 'btn-surface'} btn-sm" type="button" data-select-dlna="${esc(d.id)}">
                    ${status.activeTarget?.id === d.id ? 'Connecté' : 'Sélectionner'}
                  </button>
                </div>
              `).join('')}
            </div>
          ` : `
            <p class="field-hint">Cliquez sur « Scanner » pour rechercher les téléviseurs et lecteurs DLNA allumés sur votre réseau local.</p>
          `}

          ${status.activeTarget && status.activeTarget.kind === 'dlna' ? `
            <div style="display:flex; gap:8px; flex-wrap:wrap; padding-top:8px; border-top:1px solid var(--border-subtle)">
              <button class="btn btn-surface btn-sm" type="button" data-dlna-cmd="play">${icon('play')} Lecture</button>
              <button class="btn btn-surface btn-sm" type="button" data-dlna-cmd="pause">${icon('pause')} Pause</button>
              <button class="btn btn-danger btn-sm" type="button" data-dlna-cmd="stop">${icon('stop')} Stop</button>
            </div>
          ` : ''}
        </div>

        <!-- 2. Universal TV Receiver + Smartphone Remote -->
        <div class="surface-card">
          <div class="surface-card-head">
            <div>
              <h2 class="surface-card-title">Télécommande Universelle (Mode TV + QR Code)</h2>
              <p class="surface-card-desc">Fonctionne sur 100 % des Smart TV, box opérateurs et consoles sans installer d’application : ouvrez Keibstream sur la TV, puis entrez son code ci-dessous.</p>
            </div>
          </div>

          ${!isController ? `
            <form id="form-pair-tv" class="form-row" style="align-items:end">
              <div class="field">
                <label for="pair-code-input">Code affiché sur votre TV (6 caractères)</label>
                <input class="input" id="pair-code-input" maxlength="6" placeholder="ex: K7M4P2" style="text-transform:uppercase; font-family:var(--font-mono); letter-spacing:0.14em; font-weight:700" required />
              </div>
              <button class="btn btn-primary" type="submit">${icon('remote')} Appairer</button>
            </form>
          ` : renderRemotePadHtml()}
        </div>

        <!-- 3. Native Browser Casting (AirPlay / Chromecast / Second Screen / M3U) -->
        <div class="surface-card">
          <h2 class="surface-card-title">AirPlay, Chromecast & Lecteurs TV</h2>
          <p class="surface-card-desc">Protocoles directs natifs et export universel vers vos applications TV préférées.</p>
          <div class="form-stack">
            <div class="device-row">
              <div>
                <div class="source-item-title">Apple AirPlay 2</div>
                <div class="source-item-meta">${status.capabilities.airplay ? 'Disponible nativement sur ce Safari (Apple TV & Smart TV)' : 'Disponible dans le lecteur vidéo sous Safari (iPhone, iPad, Mac)'}</div>
              </div>
              <span class="media-badge ${status.capabilities.airplay ? 'source-nas' : ''}">${status.capabilities.airplay ? 'Prêt' : 'Safari'}</span>
            </div>
            <div class="device-row">
              <div>
                <div class="source-item-title">Chromecast / Google TV</div>
                <div class="source-item-meta">${status.capabilities.remotePlayback ? 'Remote Playback API disponible dans le lecteur' : 'Disponible sous Chrome / Edge / Android'}</div>
              </div>
              <span class="media-badge ${status.capabilities.remotePlayback ? 'source-nas' : ''}">${status.capabilities.remotePlayback ? 'Prêt' : 'Chrome'}</span>
            </div>
            <div class="device-row">
              <div>
                <div class="source-item-title">Second écran sans fil (Miracast / HDMI)</div>
                <div class="source-item-meta">Ouvre l’interface 10-foot sur un écran étendu</div>
              </div>
              <button class="btn btn-surface btn-sm" type="button" id="btn-presentation-cast">${icon('tv')} Lancer</button>
            </div>
            <div class="device-row">
              <div>
                <div class="source-item-title">Playlist Universelle .M3U (VLC / Kodi / Infuse)</div>
                <div class="source-item-meta">Compatible Apple TV, Android TV, Fire TV, Nvidia Shield, Freebox</div>
              </div>
              <button class="btn btn-surface btn-sm" type="button" id="btn-export-m3u-cast">${icon('download')} .M3U</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

export function renderRemotePadHtml() {
  const st = remoteHub.remoteState;
  return `
    <div style="display:flex; flex-direction:column; gap:12px">
      <div class="device-row connected">
        <div>
          <div class="source-item-title">Téléviseur connecté • ${esc(remoteHub.code)}</div>
          <div class="source-item-meta">${st.title ? `En lecture : ${esc(st.title)} (${formatTimecode(st.currentTime)} / ${formatTimecode(st.duration)})` : 'En attente d’un film — cliquez sur n’importe quelle affiche pour lancer !'}</div>
        </div>
        <button class="btn btn-danger btn-sm" type="button" data-remote-action="disconnect">Quitter</button>
      </div>

      <div class="remote-dpad">
        <div></div>
        <button class="remote-btn" type="button" data-remote-cmd="volUp" title="Volume +">${icon('chevronUp')}</button>
        <div></div>
        <button class="remote-btn" type="button" data-remote-cmd="rew" title="-15s">${icon('skipBack')}</button>
        <button class="remote-btn ok" type="button" data-remote-cmd="toggle" title="Lecture / Pause">${icon(st.paused ? 'play' : 'pause')}</button>
        <button class="remote-btn" type="button" data-remote-cmd="fwd" title="+15s">${icon('skipFwd')}</button>
        <div></div>
        <button class="remote-btn" type="button" data-remote-cmd="volDown" title="Volume -">${icon('chevronDown')}</button>
        <div></div>
      </div>

      <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap">
        <button class="btn btn-surface btn-sm" type="button" data-remote-cmd="mute">${icon('volumeMute')} Muet</button>
        <button class="btn btn-danger btn-sm" type="button" data-remote-cmd="stop">${icon('stop')} Arrêter la lecture</button>
      </div>
    </div>
  `;
}

/* --- Cast Slide-Over Drawer (for casting a specific media item from anywhere) --- */
export function renderCastDrawerContent(item) {
  const status = casting.getStatus();
  const extLinks = item ? casting.getExternalPlayerLinks(item) : [];

  return `
    <div class="modal-header">
      <div>
        <h2 class="modal-title">Diffuser vers un écran</h2>
        ${item ? `<p class="field-hint truncate" style="max-width:300px">${esc(item.title)}</p>` : ''}
      </div>
      <button class="icon-circle-btn" type="button" data-close-drawer aria-label="Fermer">${icon('x')}</button>
    </div>
    <div class="modal-body form-stack">
      <!-- Quick Protocols -->
      <div class="form-stack">
        <div class="nav-section-label" style="padding:0">Diffusion directe</div>
        ${item ? `
          <button class="device-row" type="button" data-drawer-cast="chromecast" style="width:100%; text-align:left">
            <div class="source-item-main">
              <div class="source-icon-box">${icon('cast')}</div>
              <div>
                <div class="source-item-title">Chromecast / Google TV</div>
                <div class="source-item-meta">Sélectionner un téléviseur ou Chromecast</div>
              </div>
            </div>
            ${icon('chevronRight')}
          </button>

          <button class="device-row" type="button" data-drawer-cast="airplay" style="width:100%; text-align:left">
            <div class="source-item-main">
              <div class="source-icon-box">${icon('airplay')}</div>
              <div>
                <div class="source-item-title">Apple AirPlay / Apple TV</div>
                <div class="source-item-meta">Safari iOS, iPadOS & macOS</div>
              </div>
            </div>
            ${icon('chevronRight')}
          </button>
        ` : ''}

        ${remoteHub.role === 'controller' ? `
          <button class="device-row connected" type="button" data-drawer-cast="tv-remote" style="width:100%; text-align:left">
            <div class="source-item-main">
              <div class="source-icon-box">${icon('tv')}</div>
              <div>
                <div class="source-item-title">TV Keibstream (${esc(remoteHub.code)})</div>
                <div class="source-item-meta">Lancer instantanément sur l’écran appairé</div>
              </div>
            </div>
            ${icon('play')}
          </button>
        ` : ''}
      </div>

      <!-- DLNA LAN Renderers -->
      <div class="form-stack">
        <div style="display:flex; align-items:center; justify-content:space-between">
          <div class="nav-section-label" style="padding:0">Smart TVs DLNA / UPnP</div>
          <button class="btn btn-ghost btn-sm" type="button" id="drawer-discover-dlna">${icon('refresh')} Scanner</button>
        </div>
        ${status.dlnaDevices.length ? status.dlnaDevices.map((d) => `
          <button class="device-row" type="button" data-drawer-dlna="${esc(d.id)}" style="width:100%; text-align:left">
            <div class="source-item-main">
              <div class="source-icon-box">${icon('tv')}</div>
              <div>
                <div class="source-item-title">${esc(d.name)}</div>
                <div class="source-item-meta">${esc(d.manufacturer || 'DLNA Smart TV')}</div>
              </div>
            </div>
            ${icon('play')}
          </button>
        `).join('') : `
          <p class="field-hint">${companion.connected ? 'Aucune TV détectée — cliquez sur Scanner ou utilisez le Mode TV universel.' : 'Serveur compagnon NAS requis pour la découverte DLNA/UPnP.'}</p>
        `}
      </div>

      <!-- Pair a TV by Code -->
      <div class="form-stack">
        <div class="nav-section-label" style="padding:0">Appairer une TV par code</div>
        ${remoteHub.role === 'controller' ? renderRemotePadHtml() : `
          <form id="drawer-pair-form" class="form-row" style="align-items:end">
            <input class="input" id="drawer-pair-input" maxlength="6" placeholder="Code TV (ex: K7M4P2)" style="text-transform:uppercase; font-family:var(--font-mono); font-weight:700" required />
            <button class="btn btn-primary" type="submit">Connecter</button>
          </form>
          <button class="btn btn-surface btn-sm" type="button" id="drawer-open-receiver">${icon('qr')} Ouvrir le Mode Récepteur TV sur cet appareil</button>
        `}
      </div>

      <!-- External Apps (VLC, Infuse, MX Player) -->
      ${extLinks.length ? `
        <div class="form-stack">
          <div class="nav-section-label" style="padding:0">Ouvrir dans un lecteur externe</div>
          <div style="display:flex; flex-wrap:wrap; gap:8px">
            ${extLinks.map((l) => `
              <a class="btn btn-surface btn-sm" href="${esc(l.href)}" ${l.external ? 'target="_blank" rel="noopener"' : ''}>
                ${icon('external')} ${esc(l.name)}
              </a>
            `).join('')}
            <button class="btn btn-ghost btn-sm" type="button" data-copy-url="${esc(resolveStreamUrl(item))}">Copier l’URL</button>
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

/* --- Modal: Media Details --- */
export function renderDetailModal(item) {
  const prog = store.getProgress(item.id);
  const extLinks = casting.getExternalPlayerLinks(item);
  const src = sourceBadgeInfo(item);

  return `
    <div class="modal-header">
      <h2 class="modal-title truncate">${esc(item.title)}</h2>
      <button class="icon-circle-btn" type="button" data-close-modal aria-label="Fermer">${icon('x')}</button>
    </div>
    <div class="modal-body">
      <div class="detail-hero">
        <img class="detail-poster" src="${esc(posterUrlFor(item))}" alt="${esc(item.title)}" />
        <div class="detail-info">
          <h2>${esc(item.title)}</h2>
          <div class="detail-meta-strip">
            <span class="detail-tag">${esc(src.label)}</span>
            ${item.quality ? `<span class="detail-tag">${esc(item.quality)}</span>` : ''}
            ${item.year ? `<span class="detail-tag">${esc(item.year)}</span>` : ''}
            ${item.category ? `<span class="detail-tag">${esc(item.category)}</span>` : ''}
            ${item.duration ? `<span class="detail-tag">${formatDuration(item.duration)}</span>` : ''}
            ${item.rating ? `<span class="detail-tag">★ ${esc(item.rating)}</span>` : ''}
            ${prog.watched ? `<span class="detail-tag" style="color:var(--status-online)">✓ Visionné</span>` : ''}
          </div>
          <p class="detail-synopsis">${esc(item.synopsis || 'Aucune description enregistrée pour ce titre.')}</p>
          <div class="detail-actions">
            <button class="btn btn-primary" type="button" data-action="play" data-id="${esc(item.id)}">
              ${icon('play')} ${prog.percent > 2 && prog.percent < 94 ? `Reprendre (${formatTimecode(prog.currentTime)})` : 'Regarder'}
            </button>
            <button class="btn btn-surface" type="button" data-action="cast" data-id="${esc(item.id)}">
              ${icon('cast')} Diffuser sur TV
            </button>
            <button class="btn btn-surface" type="button" data-action="favorite" data-id="${esc(item.id)}">
              ${icon(item.favorite ? 'heartFill' : 'heart')} ${item.favorite ? 'Favori' : 'Ajouter'}
            </button>
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:14px">
            <button class="btn btn-ghost btn-sm" type="button" data-action="toggle-watched" data-id="${esc(item.id)}">
              ${icon('eye')} ${prog.watched ? 'Marquer non vu' : 'Marquer visionné'}
            </button>
            <button class="btn btn-ghost btn-sm" type="button" data-action="tmdb-enrich" data-id="${esc(item.id)}">
              ${icon('spark')} Enrichir via TMDB
            </button>
            <button class="btn btn-ghost btn-sm" type="button" data-action="edit" data-id="${esc(item.id)}">
              ${icon('edit')} Modifier
            </button>
            <button class="btn btn-danger btn-sm" type="button" data-action="delete" data-id="${esc(item.id)}">
              ${icon('trash')} Supprimer
            </button>
          </div>
          ${extLinks.length ? `
            <div class="external-players-row">
              <span class="field-hint" style="width:100%">Ouvrir dans un lecteur tiers (TV / Mobile / PC) :</span>
              ${extLinks.map((l) => `
                <a class="btn btn-surface btn-sm" href="${esc(l.href)}" ${l.external ? 'target="_blank" rel="noopener"' : ''}>
                  ${icon('external')} ${esc(l.name)}
                </a>
              `).join('')}
              <button class="btn btn-ghost btn-sm" type="button" data-copy-url="${esc(resolveStreamUrl(item))}">Copier lien</button>
            </div>
          ` : ''}
        </div>
      </div>
    </div>
  `;
}

/* --- Modal: Add or Edit Media --- */
export function renderAddEditModal(existing = null) {
  const isEdit = Boolean(existing);
  return `
    <div class="modal-header">
      <h2 class="modal-title">${isEdit ? 'Modifier le média' : 'Ajouter un film, série ou flux'}</h2>
      <button class="icon-circle-btn" type="button" data-close-modal aria-label="Fermer">${icon('x')}</button>
    </div>
    <form id="form-add-media" data-edit-id="${esc(existing?.id || '')}">
      <div class="modal-body form-stack">
        <div class="field">
          <label for="m-title">Titre *</label>
          <input class="input" id="m-title" value="${esc(existing?.title || '')}" placeholder="ex: Interstellar" required />
        </div>
        <div class="field">
          <label for="m-url">Source vidéo * (URL MP4, MKV, HLS .m3u8, WebDAV, Google Drive, YouTube, Vimeo)</label>
          <input class="input" id="m-url" value="${esc(existing?.url || '')}" placeholder="https://... ou ID Google Drive" required />
          <span class="field-hint">Le format (Direct Play, HLS, Google Drive ou Embed) est détecté automatiquement.</span>
        </div>
        <div class="form-row">
          <div class="field">
            <label for="m-category">Catégorie</label>
            <select class="select" id="m-category">
              ${CATEGORIES.map((c) => `<option value="${esc(c)}" ${(existing?.category || 'Action') === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="m-year">Année</label>
            <input class="input" id="m-year" type="number" min="1900" max="2099" value="${esc(existing?.year || '')}" placeholder="2024" />
          </div>
          <div class="field">
            <label for="m-quality">Qualité</label>
            <select class="select" id="m-quality">
              ${['4K', '1080p', '720p', 'HD', 'LIVE'].map((q) => `<option value="${q}" ${(existing?.quality || '1080p') === q ? 'selected' : ''}>${q}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="m-poster">URL de l’affiche (facultatif)</label>
          <input class="input" id="m-poster" value="${esc(existing?.poster || '')}" placeholder="https://... (une jaquette cinéma est générée si vide)" />
        </div>
        <div class="field">
          <label for="m-synopsis">Synopsis (facultatif)</label>
          <textarea class="textarea" id="m-synopsis" placeholder="Résumé du film ou notes...">${esc(existing?.synopsis || '')}</textarea>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-ghost" type="button" data-close-modal>Annuler</button>
        <button class="btn btn-primary" type="submit">${icon('check')} ${isEdit ? 'Enregistrer' : 'Ajouter à la vidéothèque'}</button>
      </div>
    </form>
  `;
}

/* --- Modal: Settings, Profiles, Backup & Shortcuts --- */
export function renderSettingsModal() {
  const s = store.settings;
  const stats = store.getStorageStats();

  return `
    <div class="modal-header">
      <h2 class="modal-title">Réglages, Profils & Système</h2>
      <button class="icon-circle-btn" type="button" data-close-modal aria-label="Fermer">${icon('x')}</button>
    </div>
    <div class="modal-body form-stack">
      <!-- Profiles -->
      <div>
        <div class="nav-section-label" style="padding:0 0 8px">Profils d’utilisateurs (progression séparée)</div>
        <div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom:10px">
          ${store.profiles.map((p) => `
            <button class="profile-chip ${p.id === s.activeProfileId ? 'active-cast' : ''}" type="button" data-switch-profile="${esc(p.id)}" style="${p.id === s.activeProfileId ? 'border-color:var(--accent)' : ''}">
              <span class="profile-avatar" style="background:${esc(p.color)}">${esc(p.initials)}</span>
              <span>${esc(p.name)}</span>
            </button>
          `).join('')}
        </div>
        <form id="form-add-profile" style="display:flex; gap:8px">
          <input class="input" id="new-profile-name" placeholder="Nouveau profil (ex: Chambre, Enfants)" style="height:36px" />
          <button class="btn btn-surface btn-sm" type="submit">${icon('plus')} Créer</button>
        </form>
      </div>

      <!-- Appearance & Platform Mode -->
      <div>
        <div class="nav-section-label" style="padding:0 0 4px">Apparence & Plateformes</div>
        <div class="setting-row">
          <div>
            <div class="source-item-title">Thème visuel</div>
            <div class="field-hint">Obsidian Cinéma, OLED Noir Pur ou Mode Clair</div>
          </div>
          <select class="select" id="set-theme" style="width:205px; height:36px">
            <option value="dark" ${s.theme === 'dark' ? 'selected' : ''}>Obsidian Cinéma</option>
            <option value="oled" ${s.theme === 'oled' ? 'selected' : ''}>OLED Noir Pur</option>
            <option value="light" ${s.theme === 'light' ? 'selected' : ''}>Clair</option>
          </select>
        </div>

        <div class="setting-row">
          <div>
            <div class="source-item-title">Mode TV (Interface 10-foot & D-Pad)</div>
            <div class="field-hint">Optimisé pour téléviseurs, télécommandes et manettes Xbox/PlayStation</div>
          </div>
          <button class="switch" type="button" id="set-tv-mode" role="switch" aria-checked="${s.tvMode ? 'true' : 'false'}"></button>
        </div>

        <div class="setting-row">
          <div>
            <div class="source-item-title">Enchaînement automatique</div>
            <div class="field-hint">Lance automatiquement l’épisode ou le titre suivant</div>
          </div>
          <button class="switch" type="button" id="set-autoplay" role="switch" aria-checked="${s.autoPlayNext ? 'true' : 'false'}"></button>
        </div>
      </div>

      <!-- Optional TMDB Key -->
      <div class="field">
        <label for="set-tmdb">Clé API TMDB v3 (facultatif — enrichit affiches & synopsis en français)</label>
        <div style="display:flex; gap:8px">
          <input class="input" id="set-tmdb" value="${esc(s.tmdbApiKey || '')}" placeholder="Clé gratuite sur themoviedb.org" style="height:38px" />
          <button class="btn btn-surface btn-sm" type="button" id="btn-save-tmdb">Enregistrer</button>
        </div>
      </div>

      <!-- Stats & Data Portability -->
      <div style="padding:14px; border-radius:12px; background:var(--bg-elevated); border:1px solid var(--border-subtle)">
        <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:10px; margin-bottom:12px; font-size:0.85rem">
          <span><strong>${stats.total}</strong> médias</span>
          <span><strong>${stats.watched}</strong> visionnés</span>
          <span><strong>${stats.favorites}</strong> favoris</span>
          <span><strong>${stats.sources}</strong> sources</span>
          <span>Stockage : <strong>${formatBytes(stats.bytes)}</strong></span>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:8px">
          <button class="btn btn-surface btn-sm" type="button" id="btn-export-json">${icon('download')} Sauvegarde JSON</button>
          <button class="btn btn-surface btn-sm" type="button" id="btn-import-json">${icon('upload')} Restaurer JSON</button>
          <button class="btn btn-surface btn-sm" type="button" id="btn-export-m3u-set">${icon('tv')} Playlist TV .M3U</button>
          <button class="btn btn-danger btn-sm" type="button" id="btn-reset-all">${icon('trash')} Réinitialiser</button>
        </div>
      </div>

      <!-- Shortcuts -->
      <div>
        <div class="nav-section-label" style="padding:0 0 8px">Raccourcis Clavier & Télécommande TV</div>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:6px 14px; font-size:0.82rem">
          ${SHORTCUTS.map((sc) => `
            <div style="display:flex; justify-content:space-between; gap:10px; padding:4px 0; border-bottom:1px solid var(--border-subtle)">
              <span style="color:var(--text-secondary)">${esc(sc.desc)}</span>
              <code style="font-family:var(--font-mono); color:var(--accent); white-space:nowrap">${esc(sc.key)}</code>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="field-hint" style="text-align:center">Keibstream Cinema OS v${APP_VERSION} • PWA Multiplateforme & Serveur NAS</div>
    </div>
  `;
}

/* --- Fullscreen TV Receiver Pairing Overlay --- */
export function renderTvReceiverOverlay({ code, pairUrl }) {
  return `
    <div class="tv-receiver-card">
      <div class="form-stack">
        <div class="hero-kicker">${icon('tv')} Récepteur TV Keibstream Actif</div>
        <h2 style="font-size:clamp(1.45rem, 2.6vw, 2.05rem)">Pilotez cet écran depuis votre téléphone</h2>
        <p style="color:var(--text-secondary); line-height:1.5">
          Scannez le QR Code avec votre smartphone ou tablette — ou ouvrez Keibstream → <strong>Diffusion TV</strong> et saisissez ce code pour lancer n’importe quel film de votre vidéothèque ou de votre NAS directement sur cet écran.
        </p>
        <div style="display:flex; align-items:center; gap:14px; flex-wrap:wrap; margin-top:4px">
          <span class="pairing-code">${esc(code.slice(0, 3))}-${esc(code.slice(3))}</span>
          <span class="media-badge source-nas">${companion.connected ? 'Réseau LAN temps réel' : 'Synchro locale'}</span>
        </div>
        <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:8px">
          <button class="btn btn-primary" type="button" id="tv-recv-browse">${icon('film')} Parcourir à la télécommande</button>
          <button class="btn btn-surface" type="button" id="tv-recv-close">Fermer le mode récepteur</button>
        </div>
      </div>
      <div class="qr-card">
        <div class="qr-frame">${renderQrSvg(pairUrl, 176)}</div>
        <code class="field-hint" style="max-width:230px; overflow-wrap:anywhere; font-family:var(--font-mono); font-size:0.72rem">${esc(pairUrl)}</code>
      </div>
    </div>
  `;
}
