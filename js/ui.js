/* ==========================================================================
   Keibstream — Rendu de l'interface
   Accueil, bibliothèque, page série, sources, diffusion TV, fiches,
   réglages et profils, code d'accès, récepteur TV.
   Tout texte venant des données est échappé (esc) ; les liens passent par safeUrl.
   ========================================================================== */

import { CATEGORIES, NAS_PRESETS, SHORTCUTS, APP_VERSION } from './config.js';
import { store } from './storage.js';
import { companion, formatBytes, formatDuration, formatTimecode, resolveStreamUrl, posterFor } from './sources.js';
import { casting } from './casting.js';
import { remoteHub, renderQrSvg } from './remote.js';
import { icon } from './icons.js';
import { esc, safeImageUrl, normalizeSearch } from './util.js';

export { esc };
export const posterUrlFor = posterFor;

const PROFILE_COLORS = ['#E0A44B', '#4B9CE0', '#52B788', '#D97757', '#C89B3C', '#9B7BE0', '#E05C8A'];
const LANG_CHOICES = [
  { id: '', label: 'Aucun par défaut' },
  { id: 'fr', label: 'Français' },
  { id: 'en', label: 'Anglais' },
  { id: 'es', label: 'Espagnol' },
  { id: 'de', label: 'Allemand' },
  { id: 'it', label: 'Italien' }
];
const AUDIO_CHOICES = [
  { id: '', label: 'Piste par défaut du fichier' },
  { id: 'fre', label: 'Français (VF)' },
  { id: 'eng', label: 'Anglais (VO)' },
  { id: 'spa', label: 'Espagnol' },
  { id: 'ger', label: 'Allemand' },
  { id: 'ita', label: 'Italien' },
  { id: 'jpn', label: 'Japonais' }
];

function safeColor(c) {
  return /^#[0-9a-f]{3,8}$/i.test(String(c || '')) ? c : '#E0A44B';
}

function plural(n, one, many) {
  return `${n} ${n > 1 ? many : one}`;
}

function epCode(item) {
  if (item.season == null) return '';
  return `S${String(item.season).padStart(2, '0')}E${String(item.episode ?? 0).padStart(2, '0')}`;
}

function sourceBadgeInfo(item) {
  switch (item.sourceType) {
    case 'nas': return { label: 'NAS', cls: 'source-nas' };
    case 'webdav':
    case 'webdav-direct': return { label: 'WebDAV', cls: 'source-nas' };
    case 'jellyfin': return { label: 'Jellyfin', cls: 'source-stream' };
    case 'plex': return { label: 'Plex', cls: 'source-stream' };
    case 'hls': return { label: item.quality === 'LIVE' ? 'Direct' : 'HLS', cls: 'source-stream' };
    case 'direct': return { label: 'Lien', cls: 'source-stream' };
    case 'local-file': return { label: 'Local', cls: '' };
    case 'embed': return { label: 'Web', cls: '' };
    case 'drive':
    case 'drive-folder': return { label: 'Drive', cls: '' };
    default: return { label: 'Vidéo', cls: '' };
  }
}

function imgTag(src, alt, title, sub, cls = '', extra = '') {
  return `<img ${cls ? `class="${cls}" ` : ''}src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async" data-fallback-title="${esc(title)}" data-fallback-sub="${esc(sub || 'Keibstream')}" ${extra}/>`;
}

/* ---------------- Séries ---------------- */

/** Regroupe les épisodes par série : { name, episodes, poster, watched, next, addedAt }. */
export function buildSeriesIndex(items = store.items) {
  const map = new Map();
  for (const item of items) {
    if (!item.series || item.season == null) continue;
    if (!map.has(item.series)) map.set(item.series, []);
    map.get(item.series).push(item);
  }
  const out = new Map();
  for (const [name, eps] of map) {
    eps.sort((a, b) => (a.season - b.season) || ((a.episode || 0) - (b.episode || 0)));
    let watched = 0;
    let next = null;
    let lastProgress = 0;
    for (const ep of eps) {
      const p = store.getProgress(ep.id);
      if (p.watched) watched++;
      if (p.updatedAt > lastProgress && !p.watched && p.percent > 0) {
        lastProgress = p.updatedAt;
        next = ep;
      }
    }
    if (!next) next = eps.find((e) => !store.getProgress(e.id).watched) || eps[0];
    const withPoster = eps.find((e) => e.poster && !String(e.poster).startsWith('data:image/svg')) || eps[0];
    out.set(name, {
      name,
      episodes: eps,
      seasons: [...new Set(eps.map((e) => e.season))],
      poster: posterFor(withPoster),
      backdrop: safeImageUrl(withPoster.backdrop) || posterFor(withPoster),
      year: eps.find((e) => e.year)?.year || null,
      watched,
      next,
      addedAt: Math.max(...eps.map((e) => e.addedAt || 0)),
      favorite: eps.some((e) => e.favorite)
    });
  }
  return out;
}

export function renderSeriesCard(series) {
  const pct = series.episodes.length ? Math.round((series.watched / series.episodes.length) * 100) : 0;
  return `
    <article class="media-card series-card" tabindex="0" data-series="${esc(series.name)}" aria-label="${esc(series.name)}, série, ${series.episodes.length} épisodes">
      <div class="poster-frame">
        ${imgTag(series.poster, series.name, series.name, 'Série')}
        <div class="poster-scrim"></div>
        <div class="poster-badges-top">
          <span class="media-badge source-nas">${icon('layers')} Série</span>
          <span class="media-badge quality">${plural(series.episodes.length, 'ép.', 'ép.')}</span>
        </div>
        <div class="poster-quick-actions">
          <button class="quick-play-btn" type="button" data-action="play" data-id="${esc(series.next.id)}">
            ${icon('play')} ${epCode(series.next)}
          </button>
        </div>
        ${pct > 0 ? `<div class="poster-progress"><div class="poster-progress-fill" style="width:${pct}%"></div></div>` : ''}
      </div>
      <div class="card-caption">
        <div class="card-title truncate">${esc(series.name)}</div>
        <div class="card-sub truncate"><span>${series.seasons.length > 1 ? `${series.seasons.length} saisons` : 'Saison ' + esc(series.seasons[0])} • ${series.watched}/${series.episodes.length} vus</span></div>
      </div>
    </article>`;
}

/* ---------------- Cartes ---------------- */

export function renderMediaCard(item) {
  const prog = store.getProgress(item.id);
  const src = sourceBadgeInfo(item);
  const poster = posterFor(item);
  const code = epCode(item);
  const metaParts = [code, item.year, item.series ? '' : item.category, item.duration ? formatDuration(item.duration) : ''].filter(Boolean);
  const resume = prog.percent > 2 && prog.percent < 97 && !prog.watched;

  return `
    <article class="media-card" tabindex="0" data-media-id="${esc(item.id)}" aria-label="${esc(item.title)}">
      <div class="poster-frame">
        ${imgTag(poster, item.title, item.series || item.title, item.sourceName || item.category)}
        <div class="poster-scrim"></div>
        <div class="poster-badges-top">
          <span class="media-badge ${src.cls}">${esc(src.label)}</span>
          ${item.quality ? `<span class="media-badge quality">${esc(item.quality)}</span>` : ''}
          ${prog.watched ? `<span class="media-badge watched" title="Déjà vu">${icon('check')}</span>` : ''}
        </div>
        <div class="poster-quick-actions">
          <button class="quick-play-btn" type="button" data-action="play" data-id="${esc(item.id)}">
            ${icon('play')} ${resume ? 'Reprendre' : 'Lire'}
          </button>
          <div class="quick-icon-group">
            <button class="quick-icon-btn" type="button" title="Diffuser sur la TV" aria-label="Diffuser sur la TV" data-action="cast" data-id="${esc(item.id)}">${icon('cast')}</button>
            <button class="quick-icon-btn ${item.favorite ? 'fav-active' : ''}" type="button" title="${item.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}" aria-label="Favori" aria-pressed="${item.favorite ? 'true' : 'false'}" data-action="favorite" data-id="${esc(item.id)}">${icon(item.favorite ? 'heartFill' : 'heart')}</button>
          </div>
        </div>
        ${prog.percent > 1 && !prog.watched ? `<div class="poster-progress"><div class="poster-progress-fill" style="width:${prog.percent}%"></div></div>` : ''}
      </div>
      <div class="card-caption">
        <div class="card-title truncate">${esc(item.series ? item.title.replace(/^.*?—\s*/, '') : item.title)}</div>
        <div class="card-sub truncate"><span>${esc(item.series ? item.series + (metaParts.length ? ' • ' : '') : '')}${esc(metaParts.join(' • ') || 'Vidéo')}</span></div>
      </div>
      <div class="list-row-actions">
        <button class="btn btn-primary btn-sm" type="button" data-action="play" data-id="${esc(item.id)}">${icon('play')} ${resume ? 'Reprendre' : 'Lire'}</button>
        <button class="btn btn-surface btn-sm" type="button" data-action="cast" data-id="${esc(item.id)}">${icon('cast')} TV</button>
        <button class="btn btn-ghost btn-sm" type="button" data-action="details" data-id="${esc(item.id)}" aria-label="Détails">${icon('info')}</button>
      </div>
    </article>`;
}

export function renderContinueCard(item, prog) {
  const thumb = safeImageUrl(item.backdrop) || posterFor(item);
  const remaining = prog.duration > prog.currentTime ? formatDuration(prog.duration - prog.currentTime) : '';
  return `
    <article class="continue-card" tabindex="0" data-action="play" data-id="${esc(item.id)}" aria-label="Reprendre ${esc(item.title)}">
      <div class="continue-thumb">
        ${imgTag(thumb, item.title, item.series || item.title, item.category)}
        <div class="continue-play-overlay"><div class="continue-play-circle">${icon('play')}</div></div>
        <div class="poster-progress"><div class="poster-progress-fill" style="width:${prog.percent}%"></div></div>
      </div>
      <div class="continue-body">
        <div class="continue-title truncate">${esc(item.title)}</div>
        <div class="continue-meta">
          <span>${formatTimecode(prog.currentTime)}</span>
          <span>${remaining ? `encore ${remaining}` : `${prog.percent} %`}</span>
        </div>
      </div>
    </article>`;
}

function shelf(title, subtitle, content, action = '') {
  return `
    <section>
      <div class="shelf-header">
        <div>
          <h2 class="shelf-title">${esc(title)}</h2>
          ${subtitle ? `<p class="shelf-subtitle">${esc(subtitle)}</p>` : ''}
        </div>
        ${action}
      </div>
      <div class="shelf-row">${content}</div>
    </section>`;
}

/* ---------------- Accueil ---------------- */

export function renderHomeView() {
  const items = store.items;
  if (!items.length) {
    return `
      <div class="empty-state" style="margin-top:8vh">
        ${icon('film')}
        <h3>Votre vidéothèque est vide</h3>
        <p>Connectez votre NAS ou ajoutez un lien vidéo pour commencer.</p>
        <div class="empty-actions">
          <button class="btn btn-primary" type="button" data-nav="sources">${icon('server')} Connecter un NAS</button>
          <button class="btn btn-surface" type="button" data-open-modal="add-media">${icon('plus')} Ajouter un lien</button>
        </div>
      </div>`;
  }

  const seriesIdx = buildSeriesIndex(items);
  const continueList = store.getContinueWatching().slice(0, 16);
  const movies = items.filter((i) => !i.series);
  const withArt = movies.filter((i) => safeImageUrl(i.backdrop) && !String(i.backdrop).startsWith('data:image/svg'));
  const featured = items.find((i) => i.featured) || [...withArt].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))[0] || movies[0] || items[0];
  const favorites = items.filter((i) => i.favorite && !i.series);
  const recentMovies = [...movies].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, 16);
  const seriesList = [...seriesIdx.values()].sort((a, b) => b.addedAt - a.addedAt).slice(0, 16);
  const nasItems = movies.filter((i) => ['nas', 'webdav'].includes(i.sourceType)).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, 16);
  const live = items.filter((i) => i.quality === 'LIVE').slice(0, 16);
  const fProg = store.getProgress(featured.id);
  const fResume = fProg.percent > 2 && fProg.percent < 97 && !fProg.watched;

  const hero = `
    <section class="hero-showcase" aria-label="À la une">
      ${imgTag(safeImageUrl(featured.backdrop) || posterFor(featured), '', featured.title, featured.category, 'hero-backdrop', 'fetchpriority="high"')}
      <div class="hero-scrim"></div>
      <div class="hero-content">
        <div class="hero-kicker">${icon('spark')} À la une${featured.quality ? ` • ${esc(featured.quality)}` : ''}</div>
        <h1 class="hero-title">${esc(featured.title)}</h1>
        <div class="hero-meta">
          ${[featured.year, featured.category, featured.duration ? formatDuration(featured.duration) : '', featured.rating ? `★ ${featured.rating}` : '']
            .filter(Boolean).map((m) => `<span>${esc(m)}</span>`).join('<span class="hero-meta-dot">•</span>')}
        </div>
        ${featured.synopsis ? `<p class="hero-synopsis line-clamp-3">${esc(featured.synopsis)}</p>` : ''}
        <div class="hero-actions">
          <button class="btn btn-primary" type="button" data-action="play" data-id="${esc(featured.id)}">${icon('play')} ${fResume ? `Reprendre (${formatTimecode(fProg.currentTime)})` : 'Regarder'}</button>
          <button class="btn btn-secondary" type="button" data-action="cast" data-id="${esc(featured.id)}">${icon('cast')} Sur la TV</button>
          <button class="btn btn-secondary" type="button" data-action="details" data-id="${esc(featured.id)}">${icon('info')} Détails</button>
        </div>
      </div>
    </section>`;

  const more = (route, label = 'Tout voir') => `<button class="btn btn-ghost btn-sm" type="button" data-nav="${route}">${esc(label)} ${icon('chevronRight')}</button>`;

  return `
    ${hero}
    <div class="content-stack">
      ${continueList.length ? `
        <section>
          <div class="shelf-header"><div>
            <h2 class="shelf-title">Reprendre la lecture</h2>
            <p class="shelf-subtitle">Profil ${esc(store.getActiveProfile().name)}${companion.connected && store.settings.syncEnabled !== false ? ' • synchronisé avec le serveur' : ''}</p>
          </div></div>
          <div class="shelf-row wide-row">${continueList.map(({ item, prog }) => renderContinueCard(item, prog)).join('')}</div>
        </section>` : ''}
      ${seriesList.length ? shelf('Séries', `${plural(seriesIdx.size, 'série', 'séries')}`, seriesList.map(renderSeriesCard).join(''), more('library', 'Bibliothèque')) : ''}
      ${nasItems.length ? shelf('Sur votre NAS', 'Lecture directe ou convertie par le serveur', nasItems.map((i) => renderMediaCard(i)).join(''), more('sources', 'Sources')) : ''}
      ${shelf('Ajouts récents', `${plural(items.length, 'vidéo', 'vidéos')} dans la vidéothèque`, recentMovies.map((i) => renderMediaCard(i)).join(''), more('library', 'Tout explorer'))}
      ${favorites.length ? shelf('Mes favoris', '', favorites.slice(0, 16).map((i) => renderMediaCard(i)).join(''), more('favorites')) : ''}
      ${live.length ? shelf('Chaînes en direct', 'Playlists IPTV', live.map((i) => renderMediaCard(i)).join('')) : ''}
    </div>`;
}

/* ---------------- Bibliothèque / favoris ---------------- */

export function filterLibrary(state, favoritesOnly = false) {
  let list = [...store.items];
  if (favoritesOnly) list = list.filter((i) => i.favorite);
  if (state.category !== 'all') {
    if (state.category === 'unwatched') list = list.filter((i) => !store.getProgress(i.id).watched);
    else if (state.category === 'Séries') list = list.filter((i) => i.series);
    else list = list.filter((i) => (i.category || 'Autre') === state.category);
  }
  if (state.sourceFilter !== 'all') {
    const groups = {
      nas: ['nas', 'webdav', 'webdav-direct', 'jellyfin', 'plex'],
      drive: ['drive', 'drive-folder'],
      direct: ['direct', 'hls', 'dash', 'embed'],
      local: ['local-file']
    };
    const allowed = groups[state.sourceFilter] || [];
    list = list.filter((i) => allowed.includes(i.sourceType));
  }
  if (state.search) {
    const words = normalizeSearch(state.search).split(/\s+/).filter(Boolean);
    list = list.filter((i) => {
      const hay = normalizeSearch([i.title, i.series, i.category, i.saga, i.synopsis, i.year, i.fileName, i.sourceName, ...(i.tags || [])].join(' '));
      return words.every((w) => hay.includes(w));
    });
  }
  switch (state.sort) {
    case 'alpha': list.sort((a, b) => (a.series || a.title || '').localeCompare(b.series || b.title || '', 'fr', { numeric: true }) || ((a.season || 0) - (b.season || 0)) || ((a.episode || 0) - (b.episode || 0))); break;
    case 'year': list.sort((a, b) => (b.year || 0) - (a.year || 0)); break;
    case 'rating': list.sort((a, b) => (b.rating || 0) - (a.rating || 0)); break;
    default: list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }
  return list;
}

export function renderLibraryView(state, favoritesOnly = false) {
  const list = filterLibrary(state, favoritesOnly);
  // Sans recherche, les épisodes d'une même série sont regroupés en une seule carte
  const grouped = !state.search && state.viewMode !== 'list';
  const cards = [];
  if (grouped) {
    const idx = buildSeriesIndex(list);
    const done = new Set();
    for (const item of list) {
      if (item.series && idx.has(item.series)) {
        if (done.has(item.series)) continue;
        done.add(item.series);
        cards.push(renderSeriesCard(idx.get(item.series)));
      } else {
        cards.push(renderMediaCard(item));
      }
    }
  } else {
    for (const item of list) cards.push(renderMediaCard(item));
  }

  const cats = new Set(store.items.map((i) => (i.series ? 'Séries' : i.category)).filter(Boolean));
  const usedCats = ['all', 'unwatched', ...[...cats].sort((a, b) => a.localeCompare(b, 'fr'))];
  const title = favoritesOnly ? 'Mes favoris' : (state.search ? `Résultats pour « ${state.search} »` : 'Bibliothèque');

  return `
    <div class="content-stack">
      <div class="shelf-header page-header">
        <div>
          <h1 class="shelf-title page-title">${esc(title)}</h1>
          <p class="shelf-subtitle" aria-live="polite">${plural(list.length, 'vidéo', 'vidéos')}</p>
        </div>
        <div class="shelf-controls">
          <select class="select select-compact" id="lib-source-filter" aria-label="Filtrer par source">
            <option value="all" ${state.sourceFilter === 'all' ? 'selected' : ''}>Toutes les sources</option>
            <option value="nas" ${state.sourceFilter === 'nas' ? 'selected' : ''}>NAS, WebDAV, Jellyfin, Plex</option>
            <option value="direct" ${state.sourceFilter === 'direct' ? 'selected' : ''}>Liens, HLS, IPTV</option>
            <option value="drive" ${state.sourceFilter === 'drive' ? 'selected' : ''}>Google Drive</option>
            <option value="local" ${state.sourceFilter === 'local' ? 'selected' : ''}>Fichiers locaux</option>
          </select>
          <select class="select select-compact" id="lib-sort" aria-label="Trier">
            <option value="recent" ${state.sort === 'recent' ? 'selected' : ''}>Plus récents</option>
            <option value="alpha" ${state.sort === 'alpha' ? 'selected' : ''}>A → Z</option>
            <option value="year" ${state.sort === 'year' ? 'selected' : ''}>Année</option>
            <option value="rating" ${state.sort === 'rating' ? 'selected' : ''}>Note</option>
          </select>
          <button class="icon-circle-btn" type="button" id="toggle-view-mode" title="${state.viewMode === 'grid' ? 'Affichage en liste' : 'Affichage en grille'}" aria-label="Changer l’affichage">
            ${icon(state.viewMode === 'grid' ? 'list' : 'grid')}
          </button>
        </div>
      </div>

      ${!favoritesOnly ? `
        <div class="chip-strip" role="toolbar" aria-label="Filtrer par genre">
          ${usedCats.map((c) => `<button class="chip ${state.category === c ? 'active' : ''}" type="button" data-filter-cat="${esc(c)}" aria-pressed="${state.category === c}">${c === 'all' ? 'Tout' : c === 'unwatched' ? 'Pas encore vus' : esc(c)}</button>`).join('')}
        </div>` : ''}

      ${cards.length ? `<div class="media-grid ${state.viewMode === 'list' ? 'list-view' : ''}">${cards.join('')}</div>` : `
        <div class="empty-state">
          ${icon(favoritesOnly ? 'heart' : 'film')}
          <h3>${favoritesOnly ? 'Aucun favori pour l’instant' : 'Aucune vidéo trouvée'}</h3>
          <p>${favoritesOnly ? 'Touchez le cœur d’une affiche pour la retrouver ici.' : 'Modifiez les filtres, ajoutez un lien ou connectez votre NAS.'}</p>
          <div class="empty-actions">
            <button class="btn btn-primary btn-sm" type="button" data-open-modal="add-media">${icon('plus')} Ajouter une vidéo</button>
            <button class="btn btn-surface btn-sm" type="button" data-nav="sources">${icon('server')} Connecter un NAS</button>
          </div>
        </div>`}
    </div>`;
}

/* ---------------- Page d'une série ---------------- */

export function renderSeriesView(name, state) {
  const idx = buildSeriesIndex();
  const series = idx.get(name);
  if (!series) {
    return `<div class="empty-state">${icon('layers')}<h3>Série introuvable</h3><p>Elle a peut-être été retirée du NAS.</p>
      <button class="btn btn-primary btn-sm" type="button" data-nav="library">Retour à la bibliothèque</button></div>`;
  }
  const season = series.seasons.includes(state.season) ? state.season : (series.next ? series.next.season : series.seasons[0]);
  const eps = series.episodes.filter((e) => e.season === season);
  const next = series.next;
  const nextProg = store.getProgress(next.id);
  const synopsis = series.episodes.find((e) => e.synopsis)?.synopsis || '';

  return `
    <section class="hero-showcase series-hero" aria-label="${esc(series.name)}">
      ${imgTag(series.backdrop, '', series.name, 'Série', 'hero-backdrop')}
      <div class="hero-scrim"></div>
      <div class="hero-content">
        <button class="btn btn-ghost btn-sm back-link" type="button" data-nav="library">${icon('chevronLeft')} Bibliothèque</button>
        <div class="hero-kicker">${icon('layers')} Série • ${plural(series.episodes.length, 'épisode', 'épisodes')}</div>
        <h1 class="hero-title">${esc(series.name)}</h1>
        <div class="hero-meta"><span>${series.seasons.length > 1 ? `${series.seasons.length} saisons` : `Saison ${esc(series.seasons[0])}`}</span><span class="hero-meta-dot">•</span><span>${series.watched}/${series.episodes.length} vus</span>${series.year ? `<span class="hero-meta-dot">•</span><span>${esc(series.year)}</span>` : ''}</div>
        ${synopsis ? `<p class="hero-synopsis line-clamp-3">${esc(synopsis)}</p>` : ''}
        <div class="hero-actions">
          <button class="btn btn-primary" type="button" data-action="play" data-id="${esc(next.id)}" data-queue="series">${icon('play')} ${nextProg.percent > 2 && !nextProg.watched ? 'Reprendre' : 'Lire'} ${epCode(next)}</button>
          <button class="btn btn-secondary" type="button" data-action="cast" data-id="${esc(next.id)}">${icon('cast')} Sur la TV</button>
          <button class="btn btn-secondary" type="button" data-series-watched="${esc(season)}">${icon('eye')} Saison ${esc(season)} vue</button>
        </div>
      </div>
    </section>
    <div class="content-stack">
      ${series.seasons.length > 1 ? `<div class="chip-strip" role="tablist" aria-label="Saisons">
        ${series.seasons.map((s) => `<button class="chip ${s === season ? 'active' : ''}" type="button" role="tab" aria-selected="${s === season}" data-season="${esc(s)}">Saison ${esc(s)}</button>`).join('')}
      </div>` : ''}
      <div class="episode-list">
        ${eps.map((ep) => {
          const p = store.getProgress(ep.id);
          const thumb = safeImageUrl(ep.backdrop) || posterFor(ep);
          const epTitle = ep.title.replace(/^.*?—\s*S\d+E\d+\s*(·\s*)?/, '');
          return `
            <article class="episode-row ${p.watched ? 'watched' : ''}" tabindex="0" data-action="play" data-id="${esc(ep.id)}" data-queue="series" aria-label="${esc(series.name)} ${esc(epCode(ep))}${epTitle && epTitle !== series.name ? ` ${esc(epTitle)}` : ''}">
              <div class="episode-thumb">
                ${imgTag(thumb, '', series.name, epCode(ep))}
                <span class="episode-num">${esc(ep.episode ?? '')}</span>
                ${p.percent > 1 && !p.watched ? `<div class="poster-progress"><div class="poster-progress-fill" style="width:${p.percent}%"></div></div>` : ''}
              </div>
              <div class="episode-body">
                <div class="episode-title">${esc(epCode(ep))}${epTitle && epTitle !== series.name ? ` · ${esc(epTitle)}` : ''}</div>
                <div class="episode-meta">${[ep.duration ? formatDuration(ep.duration) : '', ep.quality, p.watched ? '✓ Vu' : (p.percent > 1 ? `${p.percent} %` : '')].filter(Boolean).map(esc).join(' • ')}</div>
                ${ep.synopsis ? `<p class="episode-synopsis line-clamp-2">${esc(ep.synopsis)}</p>` : ''}
              </div>
              <div class="episode-actions">
                <button class="icon-circle-btn" type="button" data-action="details" data-id="${esc(ep.id)}" aria-label="Détails">${icon('info')}</button>
              </div>
            </article>`;
        }).join('')}
      </div>
    </div>`;
}

/* ---------------- Sources ---------------- */

function serverStatusHtml() {
  const srv = companion.info;
  if (companion.connected && srv) {
    const lan = (srv.lanUrls || []).join(', ');
    return `Connecté à <strong>${esc(companion.baseUrl)}</strong>${srv.name ? ` (${esc(srv.name)})` : ''} • version ${esc(srv.version || '?')}
      • conversion vidéo : ${srv.ffmpeg ? '<strong>FFmpeg actif</strong>' : 'FFmpeg absent (lecture directe uniquement)'}
      ${srv.dlnaServer ? '• serveur DLNA actif' : ''}${lan ? ` • réseau local : ${esc(lan)}` : ''}${srv.authRequired ? ' • protégé par code' : ''}`;
  }
  if (companion.reachable && companion.authRequired) {
    return `Serveur trouvé à <strong>${esc(companion.baseUrl)}</strong> : il est protégé par un code d’accès.`;
  }
  return 'Sans serveur, Keibstream lit vos liens, Google Drive, fichiers locaux, Jellyfin et Plex. Le serveur (Docker sur le NAS ou un PC) ajoute l’indexation des dossiers, la conversion MKV/HEVC, le WebDAV privé, la diffusion DLNA et la synchronisation des reprises entre appareils.';
}

export function renderSourcesView(state) {
  const activeTab = state.sourceTab || 'nas';
  const needLogin = companion.reachable && companion.authRequired && !companion.connected;
  const tab = (id, label) => `<button class="tab-btn ${activeTab === id ? 'active' : ''}" type="button" role="tab" aria-selected="${activeTab === id}" data-source-tab="${id}">${label}</button>`;
  const typeLabel = { 'nas-folder': 'Dossier du serveur', webdav: 'WebDAV', jellyfin: 'Jellyfin', plex: 'Plex', iptv: 'IPTV', 'local-folder': 'Dossier local' };

  return `
    <div class="content-stack">
      <div class="shelf-header page-header">
        <div>
          <h1 class="shelf-title page-title">NAS & sources</h1>
          <p class="shelf-subtitle">Synology, QNAP, TrueNAS, Unraid, Freebox, WebDAV, Jellyfin, Plex, IPTV ou dossiers locaux</p>
        </div>
        <div class="shelf-controls">
          ${companion.connected ? `<button class="btn btn-primary btn-sm" type="button" id="btn-rescan-server">${icon('refresh')} Rescanner le NAS</button>` : ''}
        </div>
      </div>

      <div class="surface-card">
        <div class="surface-card-head">
          <div>
            <div class="row-center">
              <span class="status-dot ${companion.connected ? 'online' : (needLogin ? 'warning' : '')}"></span>
              <h2 class="surface-card-title">Serveur Keibstream</h2>
            </div>
            <p class="surface-card-desc">${serverStatusHtml()}</p>
          </div>
        </div>

        ${needLogin ? `
          <form id="form-server-login" class="form-row form-row-end" autocomplete="off">
            <div class="field">
              <label for="srv-code-input">Code d’accès du serveur</label>
              <input class="input input-code" id="srv-code-input" type="password" inputmode="numeric" autocomplete="current-password" required />
            </div>
            <button class="btn btn-primary" type="submit">${icon('lock')} Déverrouiller</button>
          </form>` : ''}

        <form id="form-server-connect" class="form-row form-row-end">
          <div class="field">
            <label for="srv-url-input">Adresse du serveur (réseau local, NAS ou Tailscale)</label>
            <input class="input" id="srv-url-input" type="url" inputmode="url" value="${esc(store.settings.serverUrl || companion.baseUrl || '')}" placeholder="http://192.168.1.50:8096" />
            <span class="field-hint">Laissez vide si cette page est ouverte depuis le serveur lui-même.</span>
          </div>
          <div class="btn-row">
            <button class="btn btn-primary" type="submit">${icon('server')} Connecter</button>
            ${companion.connected ? `<button class="btn btn-surface" type="button" id="btn-sync-server">${icon('refresh')} Synchroniser</button>` : ''}
            ${companion.connected && companion.authRequired ? `<button class="btn btn-ghost" type="button" id="btn-server-logout">${icon('logout')} Verrouiller</button>` : ''}
          </div>
        </form>
        ${companion.lastError && !companion.reachable && (store.settings.serverUrl || '') ? `<p class="field-hint error-text">Dernière tentative : ${esc(companion.lastError)}. Vérifiez l’adresse, que le serveur tourne et, depuis un autre site (GitHub Pages), que son adresse figure dans ALLOWED_ORIGINS.</p>` : ''}
      </div>

      <div class="panel-grid">
        <div class="surface-card">
          <h2 class="surface-card-title">Ajouter une source</h2>
          <div class="tab-bar" role="tablist">
            ${tab('nas', 'NAS / dossier')}${tab('webdav', 'WebDAV')}${tab('jellyfin', 'Jellyfin / Emby')}${tab('plex', 'Plex')}${tab('iptv', 'IPTV / M3U')}
          </div>

          ${activeTab === 'nas' ? `
            <div class="form-stack">
              <form id="form-nas-folder" class="form-stack ${companion.connected ? '' : 'is-disabled'}">
                <strong>Dossier indexé par le serveur (recommandé)</strong>
                <p class="field-hint">Le serveur parcourt le dossier, reconnaît films, séries, sous-titres et jaquettes, puis relance un scan régulièrement.${companion.connected ? '' : ' <em>Connectez d’abord le serveur.</em>'}</p>
                <div class="chip-strip">
                  ${NAS_PRESETS.map((p) => `<button class="chip" type="button" data-nas-preset="${esc(p.pathExample)}" data-nas-name="${esc(p.name)}">${esc(p.name)}</button>`).join('')}
                </div>
                <div class="form-row">
                  <div class="field">
                    <label for="nas-name">Nom</label>
                    <input class="input" id="nas-name" placeholder="Films 4K" />
                  </div>
                  <div class="field">
                    <label for="nas-path">Chemin du dossier sur le serveur</label>
                    <input class="input" id="nas-path" placeholder="/media/films" required ${companion.connected ? '' : 'disabled'} />
                  </div>
                </div>
                <button class="btn btn-primary" type="submit" ${companion.connected ? '' : 'disabled'}>${icon('server')} Indexer ce dossier</button>
              </form>
              <div class="sub-panel">
                <strong>Sans serveur : dossier de cet appareil ou partage monté</strong>
                <p class="field-hint">Disque local ou partage SMB monté (<code>Z:\\Films</code>, <code>/Volumes/NAS/Films</code>). Les fichiers restent sur l’appareil ; il faudra les rouvrir après un redémarrage du navigateur.</p>
                <div class="btn-row">
                  <button class="btn btn-surface btn-sm" type="button" id="btn-pick-local-folder">${icon('folder')} Choisir un dossier</button>
                  <button class="btn btn-surface btn-sm" type="button" id="btn-pick-local-files">${icon('upload')} Choisir des fichiers</button>
                </div>
              </div>
            </div>` : ''}

          ${activeTab === 'webdav' ? `
            <form id="form-webdav" class="form-stack">
              <p class="field-hint">Synology (WebDAV Server), QNAP, Nextcloud, ownCloud, Freebox, kDrive…
              ${companion.connected ? 'Le mot de passe reste sur le serveur Keibstream : il n’apparaît jamais dans les liens de lecture.' : 'Sans serveur, seuls les WebDAV publics (sans mot de passe, avec CORS) sont lisibles.'}</p>
              <div class="field">
                <label for="wd-name">Nom</label>
                <input class="input" id="wd-name" placeholder="Synology maison" />
              </div>
              <div class="field">
                <label for="wd-url">Adresse WebDAV</label>
                <input class="input" id="wd-url" type="url" placeholder="https://mon-nas.local:5006/video" required />
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="wd-user">Identifiant</label>
                  <input class="input" id="wd-user" autocomplete="username" />
                </div>
                <div class="field">
                  <label for="wd-pass">Mot de passe</label>
                  <input class="input" id="wd-pass" type="password" autocomplete="current-password" />
                </div>
              </div>
              <button class="btn btn-primary" type="submit">${icon('globe')} Parcourir le WebDAV</button>
            </form>` : ''}

          ${activeTab === 'jellyfin' ? `
            <form id="form-jellyfin" class="form-stack">
              <p class="field-hint">Importe films, épisodes, jaquettes et sous-titres. Si un fichier n’est pas lisible par le navigateur, Jellyfin le convertit.</p>
              <div class="field">
                <label for="jf-name">Nom</label>
                <input class="input" id="jf-name" placeholder="Jellyfin salon" />
              </div>
              <div class="field">
                <label for="jf-url">Adresse Jellyfin / Emby</label>
                <input class="input" id="jf-url" type="url" placeholder="http://192.168.1.50:8096" required />
              </div>
              <div class="form-row">
                <div class="field">
                  <label for="jf-key">Clé API (Tableau de bord → Clés API)</label>
                  <input class="input" id="jf-key" required autocomplete="off" />
                </div>
                <div class="field">
                  <label for="jf-user">Identifiant utilisateur (facultatif)</label>
                  <input class="input" id="jf-user" placeholder="Automatique" />
                </div>
              </div>
              <button class="btn btn-primary" type="submit">${icon('server')} Importer</button>
            </form>` : ''}

          ${activeTab === 'plex' ? `
            <form id="form-plex" class="form-stack">
              <p class="field-hint">Plex Media Server local ou distant, avec votre jeton <code>X-Plex-Token</code>.</p>
              <div class="field">
                <label for="px-name">Nom</label>
                <input class="input" id="px-name" placeholder="Plex NAS" />
              </div>
              <div class="field">
                <label for="px-url">Adresse Plex</label>
                <input class="input" id="px-url" type="url" placeholder="http://192.168.1.50:32400" required />
              </div>
              <div class="field">
                <label for="px-token">X-Plex-Token</label>
                <input class="input" id="px-token" required autocomplete="off" />
              </div>
              <button class="btn btn-primary" type="submit">${icon('server')} Importer</button>
            </form>` : ''}

          ${activeTab === 'iptv' ? `
            <form id="form-iptv" class="form-stack">
              <p class="field-hint">Playlist <code>.m3u</code> / <code>.m3u8</code> : chaînes en direct ou vidéos à la demande légales.</p>
              <div class="field">
                <label for="iptv-name">Nom</label>
                <input class="input" id="iptv-name" placeholder="Chaînes TNT" />
              </div>
              <div class="field">
                <label for="iptv-url">Adresse de la playlist</label>
                <input class="input" id="iptv-url" type="url" placeholder="https://exemple.fr/playlist.m3u8" />
              </div>
              <div class="btn-row">
                <button class="btn btn-primary" type="submit">${icon('radio')} Importer l’adresse</button>
                <button class="btn btn-surface" type="button" id="btn-upload-m3u">${icon('upload')} Importer un fichier .m3u</button>
              </div>
            </form>` : ''}
        </div>

        <div class="form-stack">
          <div class="surface-card">
            <h2 class="surface-card-title">Sources (${store.sources.length})</h2>
            ${store.sources.length ? store.sources.map((s) => `
              <div class="source-item">
                <div class="source-item-main">
                  <div class="source-icon-box">${icon(s.type === 'iptv' ? 'radio' : s.type === 'local-folder' ? 'folder' : s.type === 'webdav' ? 'globe' : 'server')}</div>
                  <div class="truncate">
                    <div class="source-item-title truncate">${esc(s.name)}</div>
                    <div class="source-item-meta truncate">${esc(typeLabel[s.type] || s.type)}${s.server ? ' • serveur' : ''} • ${plural(s.itemCount || 0, 'vidéo', 'vidéos')}${s.config && s.config.path ? ` • ${esc(s.config.path)}` : ''}</div>
                    ${s.error ? `<div class="source-item-meta error-text">${esc(s.error)}</div>` : ''}
                  </div>
                </div>
                <div class="btn-row">
                  ${s.type === 'local-folder' ? `<button class="btn btn-surface btn-sm" type="button" data-rescan-local="${esc(s.id)}" title="Rouvrir / actualiser" aria-label="Actualiser">${icon('refresh')}</button>` : ''}
                  ${['jellyfin', 'plex', 'iptv'].includes(s.type) ? `<button class="btn btn-surface btn-sm" type="button" data-refresh-source="${esc(s.id)}" title="Actualiser" aria-label="Actualiser">${icon('refresh')}</button>` : ''}
                  <button class="btn btn-danger btn-sm" type="button" data-remove-source="${esc(s.id)}" aria-label="Supprimer la source">${icon('trash')}</button>
                </div>
              </div>`).join('') : '<p class="surface-card-desc">Aucune source pour l’instant.</p>'}
          </div>

          <div class="surface-card">
            <h2 class="surface-card-title">Installer le serveur sur le NAS (Docker)</h2>
            <p class="surface-card-desc">Synology (Container Manager), QNAP (Container Station), TrueNAS, Unraid, Raspberry Pi ou PC. Modifiez le chemin de vos vidéos et choisissez un code dans <code>docker-compose.yml</code> :</p>
            <pre class="code-snippet">docker compose up -d
# ou sans Docker (Node.js 22+, aucune dépendance) :
MEDIA_DIRS="/volume1/video" ACCESS_CODE="1234" node server/index.js</pre>
            <div class="btn-row">
              <button class="btn btn-surface btn-sm" type="button" id="btn-export-m3u">${icon('download')} Playlist .m3u de la vidéothèque</button>
              ${companion.connected ? `<button class="btn btn-ghost btn-sm" type="button" id="btn-server-m3u">${icon('download')} Playlist du NAS (liens réseau)</button>` : ''}
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

/* ---------------- Diffusion TV ---------------- */

function dlnaControlsHtml(status) {
  if (!(status.activeTarget && status.activeTarget.kind === 'dlna')) return '';
  return `
    <div class="dlna-controls">
      <div class="field-hint">Sur ${esc(status.activeTarget.name)}${status.activeTarget.item ? ` : ${esc(status.activeTarget.item.title)}` : ''}</div>
      <div class="btn-row">
        <button class="btn btn-surface btn-sm" type="button" data-dlna-cmd="play">${icon('play')} Lecture</button>
        <button class="btn btn-surface btn-sm" type="button" data-dlna-cmd="pause">${icon('pause')} Pause</button>
        <button class="btn btn-danger btn-sm" type="button" data-dlna-cmd="stop">${icon('stop')} Arrêter</button>
      </div>
    </div>`;
}

export function renderCastHubView() {
  const status = casting.getStatus();
  const isController = remoteHub.role === 'controller';

  return `
    <div class="content-stack">
      <div class="shelf-header page-header">
        <div>
          <h1 class="shelf-title page-title">Diffusion TV</h1>
          <p class="shelf-subtitle">Samsung, LG, Sony, Philips, Android TV, Apple TV, Chromecast, Freebox, consoles… ou tout écran avec un navigateur</p>
        </div>
        <div class="shelf-controls">
          <button class="btn btn-primary btn-sm" type="button" id="btn-start-tv-receiver">${icon('tv')} Utiliser cet écran comme TV</button>
        </div>
      </div>

      <div class="panel-grid">
        <div class="surface-card">
          <div class="surface-card-head">
            <div>
              <h2 class="surface-card-title">TV du réseau (DLNA / UPnP)</h2>
              <p class="surface-card-desc">Le serveur Keibstream envoie la vidéo directement à la TV, qui la lit elle-même.</p>
            </div>
            <button class="btn btn-surface btn-sm" type="button" id="btn-discover-dlna" ${companion.connected ? '' : 'disabled'}>${icon('refresh')} Rechercher</button>
          </div>

          ${!companion.connected ? `<p class="field-hint">Connectez le serveur Keibstream (installé avec <code>network_mode: host</code> sous Docker) pour trouver les TV.</p>` : `
            ${status.dlnaDevices.length ? `<div class="form-stack">
              ${status.dlnaDevices.map((d) => `
                <div class="device-row ${status.activeTarget?.id === d.id ? 'connected' : ''}">
                  <div>
                    <div class="source-item-title">${esc(d.name)}</div>
                    <div class="source-item-meta">${esc(d.manufacturer || 'Lecteur DLNA')}${d.model ? ` ${esc(d.model)}` : ''} • ${esc(d.host || '')}</div>
                  </div>
                  <button class="btn ${status.activeTarget?.id === d.id ? 'btn-primary' : 'btn-surface'} btn-sm" type="button" data-select-dlna="${esc(d.id)}">
                    ${status.activeTarget?.id === d.id ? 'Sélectionnée' : 'Choisir'}
                  </button>
                </div>`).join('')}
            </div>` : '<p class="field-hint">Allumez la TV puis lancez la recherche. Si elle n’apparaît pas, ajoutez-la par son adresse IP.</p>'}
            <form id="form-dlna-add" class="form-row form-row-end">
              <div class="field">
                <label for="dlna-ip-input">Ajouter une TV par son adresse IP</label>
                <input class="input" id="dlna-ip-input" placeholder="192.168.1.42" inputmode="decimal" required />
              </div>
              <button class="btn btn-surface" type="submit">${icon('plus')} Ajouter</button>
            </form>
            ${dlnaControlsHtml(status)}
            ${companion.info && companion.info.dlnaServer ? '<p class="field-hint">Astuce : le serveur est aussi visible dans le menu « Sources / Média » de la TV sous le nom « Keibstream ».</p>' : ''}
          `}
        </div>

        <div class="surface-card">
          <div class="surface-card-head">
            <div>
              <h2 class="surface-card-title">Télécommande (mode TV + QR code)</h2>
              <p class="surface-card-desc">Ouvrez Keibstream dans le navigateur de la TV, choisissez « Utiliser cet écran comme TV », puis scannez le QR code ou tapez le code ici.</p>
            </div>
          </div>
          ${!isController ? `
            <form id="form-pair-tv" class="form-row form-row-end">
              <div class="field">
                <label for="pair-code-input">Code affiché sur la TV</label>
                <input class="input input-code" id="pair-code-input" maxlength="7" placeholder="K7M-4P2" autocomplete="off" autocapitalize="characters" required />
              </div>
              <button class="btn btn-primary" type="submit">${icon('remote')} Appairer</button>
            </form>
            ${companion.connected ? '' : '<p class="field-hint">Sans serveur, la télécommande ne fonctionne qu’entre deux onglets du même navigateur.</p>'}` : renderRemotePadHtml()}
        </div>

        <div class="surface-card">
          <h2 class="surface-card-title">AirPlay, Chromecast et applications</h2>
          <div class="form-stack">
            <div class="device-row">
              <div>
                <div class="source-item-title">AirPlay (Apple TV, TV compatibles)</div>
                <div class="source-item-meta">${status.capabilities.airplay ? 'Disponible dans le lecteur' : 'Avec Safari sur iPhone, iPad ou Mac'}</div>
              </div>
              <span class="media-badge ${status.capabilities.airplay ? 'source-nas' : ''}">${status.capabilities.airplay ? 'Prêt' : 'Safari'}</span>
            </div>
            <div class="device-row">
              <div>
                <div class="source-item-title">Chromecast / Google TV</div>
                <div class="source-item-meta">${status.capabilities.remotePlayback ? 'Disponible dans le lecteur (bouton Diffuser)' : 'Avec Chrome ou Edge'}</div>
              </div>
              <span class="media-badge ${status.capabilities.remotePlayback ? 'source-nas' : ''}">${status.capabilities.remotePlayback ? 'Prêt' : 'Chrome'}</span>
            </div>
            <div class="device-row">
              <div>
                <div class="source-item-title">Second écran (Miracast, écran étendu)</div>
                <div class="source-item-meta">Ouvre l’interface TV sur l’autre écran</div>
              </div>
              <button class="btn btn-surface btn-sm" type="button" id="btn-presentation-cast">${icon('tv')} Ouvrir</button>
            </div>
            <div class="device-row">
              <div>
                <div class="source-item-title">Playlist .m3u (VLC, Kodi, Infuse…)</div>
                <div class="source-item-meta">Toute la vidéothèque, à ouvrir sur la TV ou la box</div>
              </div>
              <button class="btn btn-surface btn-sm" type="button" id="btn-export-m3u-cast">${icon('download')} .m3u</button>
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

export function renderRemotePadHtml() {
  const st = remoteHub.remoteState;
  const pct = st.duration ? Math.min(100, (st.currentTime / st.duration) * 100) : 0;
  return `
    <div class="remote-pad">
      <div class="device-row connected">
        <div class="truncate">
          <div class="source-item-title">TV ${esc(remoteHub.code.slice(0, 3))}-${esc(remoteHub.code.slice(3))}</div>
          <div class="source-item-meta truncate">${st.title ? `${esc(st.title)} • ${formatTimecode(st.currentTime)} / ${formatTimecode(st.duration)}` : 'En attente : choisissez une vidéo, elle se lancera sur la TV.'}</div>
        </div>
        <button class="btn btn-danger btn-sm" type="button" data-remote-action="disconnect">Quitter</button>
      </div>
      ${st.title ? `<div class="remote-progress" aria-hidden="true"><div style="width:${pct}%"></div></div>` : ''}
      <div class="remote-dpad">
        <div></div>
        <button class="remote-btn" type="button" data-remote-cmd="volUp" title="Volume +" aria-label="Volume plus">${icon('chevronUp')}</button>
        <div></div>
        <button class="remote-btn" type="button" data-remote-cmd="rew" title="−15 s" aria-label="Reculer de 15 secondes">${icon('skipBack')}</button>
        <button class="remote-btn ok" type="button" data-remote-cmd="toggle" title="Lecture / pause" aria-label="Lecture ou pause">${icon(st.paused ? 'play' : 'pause')}</button>
        <button class="remote-btn" type="button" data-remote-cmd="fwd" title="+15 s" aria-label="Avancer de 15 secondes">${icon('skipFwd')}</button>
        <div></div>
        <button class="remote-btn" type="button" data-remote-cmd="volDown" title="Volume −" aria-label="Volume moins">${icon('chevronDown')}</button>
        <div></div>
      </div>
      <div class="btn-row center">
        <button class="btn btn-surface btn-sm" type="button" data-remote-cmd="mute">${icon('volumeMute')} Muet</button>
        <button class="btn btn-surface btn-sm" type="button" data-remote-cmd="subtitles">${icon('subtitles')} Sous-titres</button>
        <button class="btn btn-surface btn-sm" type="button" data-remote-cmd="next">${icon('next')} Suivant</button>
        <button class="btn btn-danger btn-sm" type="button" data-remote-cmd="stop">${icon('stop')} Arrêter</button>
      </div>
    </div>`;
}

export function renderCastDrawerContent(item) {
  const status = casting.getStatus();
  const extLinks = item ? casting.getExternalPlayerLinks(item) : [];
  const serverItem = item && ['nas', 'webdav'].includes(item.sourceType);
  const canTranscode = serverItem && companion.info && companion.info.ffmpeg && item.transcodeUrl;
  const rawUrl = item ? resolveStreamUrl(item) : '';
  let absUrl = '';
  try { absUrl = rawUrl && !rawUrl.startsWith('blob:') ? new URL(rawUrl, location.href).href : ''; } catch { absUrl = ''; }

  return `
    <div class="modal-header">
      <div class="truncate">
        <h2 class="modal-title">Diffuser sur un écran</h2>
        ${item ? `<p class="field-hint truncate">${esc(item.title)}</p>` : ''}
      </div>
      <button class="icon-circle-btn" type="button" data-close-drawer aria-label="Fermer">${icon('x')}</button>
    </div>
    <div class="modal-body form-stack">
      ${item ? `
        <div class="form-stack">
          <div class="nav-section-label">Depuis cet appareil</div>
          <button class="device-row device-btn" type="button" data-drawer-cast="chromecast">
            <div class="source-item-main"><div class="source-icon-box">${icon('cast')}</div>
              <div><div class="source-item-title">Chromecast / Google TV</div><div class="source-item-meta">Chrome, Edge ou Android</div></div></div>
            ${icon('chevronRight')}
          </button>
          <button class="device-row device-btn" type="button" data-drawer-cast="airplay">
            <div class="source-item-main"><div class="source-icon-box">${icon('airplay')}</div>
              <div><div class="source-item-title">AirPlay / Apple TV</div><div class="source-item-meta">Safari sur iPhone, iPad, Mac</div></div></div>
            ${icon('chevronRight')}
          </button>
        </div>` : ''}

      ${remoteHub.role === 'controller' && item ? `
        <button class="device-row device-btn connected" type="button" data-drawer-cast="tv-remote">
          <div class="source-item-main"><div class="source-icon-box">${icon('tv')}</div>
            <div><div class="source-item-title">TV Keibstream ${esc(remoteHub.code)}</div><div class="source-item-meta">Lancer sur l’écran appairé</div></div></div>
          ${icon('play')}
        </button>` : ''}

      <div class="form-stack">
        <div class="row-between">
          <div class="nav-section-label">TV DLNA</div>
          <button class="btn btn-ghost btn-sm" type="button" id="drawer-discover-dlna" ${companion.connected ? '' : 'disabled'}>${icon('refresh')} Rechercher</button>
        </div>
        ${canTranscode ? `<label class="check-row"><input type="checkbox" id="drawer-dlna-transcode" /> Convertir pour la TV (si elle ne lit pas ce fichier MKV/HEVC)</label>` : ''}
        ${status.dlnaDevices.length ? status.dlnaDevices.map((d) => `
          <button class="device-row device-btn" type="button" data-drawer-dlna="${esc(d.id)}">
            <div class="source-item-main"><div class="source-icon-box">${icon('tv')}</div>
              <div><div class="source-item-title">${esc(d.name)}</div><div class="source-item-meta">${esc(d.manufacturer || 'TV DLNA')} • ${esc(d.host || '')}</div></div></div>
            ${icon('play')}
          </button>`).join('') : `<p class="field-hint">${companion.connected ? 'Aucune TV trouvée pour l’instant : lancez la recherche, ou ajoutez-la par IP dans « Diffusion TV ».' : 'Le serveur Keibstream est nécessaire pour la diffusion DLNA.'}</p>`}
        ${dlnaControlsHtml(status)}
      </div>

      <div class="form-stack">
        <div class="nav-section-label">TV avec navigateur (code)</div>
        ${remoteHub.role === 'controller' ? renderRemotePadHtml() : `
          <form id="drawer-pair-form" class="form-row form-row-end">
            <input class="input input-code" id="drawer-pair-input" maxlength="7" placeholder="Code TV" aria-label="Code affiché sur la TV" autocomplete="off" required />
            <button class="btn btn-primary" type="submit">Connecter</button>
          </form>
          <button class="btn btn-surface btn-sm" type="button" id="drawer-open-receiver">${icon('qr')} Utiliser cet appareil comme TV</button>`}
      </div>

      ${extLinks.length ? `
        <div class="form-stack">
          <div class="nav-section-label">Ouvrir dans une application</div>
          <div class="btn-row">
            ${extLinks.map((l) => `<a class="btn btn-surface btn-sm" href="${esc(l.href)}" ${l.external ? 'target="_blank" rel="noopener noreferrer"' : ''}>${icon('external')} ${esc(l.name)}</a>`).join('')}
            ${absUrl ? `<button class="btn btn-ghost btn-sm" type="button" data-copy-url="${esc(absUrl)}">Copier le lien</button>` : ''}
          </div>
          ${item.transcodeUrl ? '<p class="field-hint">Ces liens fonctionnent sur le réseau local et expirent si le code d’accès du serveur change.</p>' : ''}
        </div>` : ''}
    </div>`;
}

/* ---------------- Fiche détaillée ---------------- */

export function renderDetailModal(item) {
  const prog = store.getProgress(item.id);
  const extLinks = casting.getExternalPlayerLinks(item);
  const src = sourceBadgeInfo(item);
  const resume = prog.percent > 2 && prog.percent < 97 && !prog.watched;
  const edited = Object.keys(item.userEdited || {});
  const rawUrl = resolveStreamUrl(item);
  let absUrl = '';
  try { absUrl = rawUrl && !rawUrl.startsWith('blob:') ? new URL(rawUrl, location.href).href : ''; } catch { absUrl = ''; }
  const subs = (item.subtitles || []).map((s) => s.label || s.lang).filter(Boolean);

  return `
    <div class="modal-header">
      <h2 class="modal-title truncate">${esc(item.title)}</h2>
      <button class="icon-circle-btn" type="button" data-close-modal aria-label="Fermer">${icon('x')}</button>
    </div>
    <div class="modal-body">
      <div class="detail-hero">
        ${imgTag(posterFor(item), item.title, item.series || item.title, item.category, 'detail-poster')}
        <div class="detail-info">
          <h2>${esc(item.title)}</h2>
          ${item.series ? `<button class="btn btn-ghost btn-sm series-link" type="button" data-open-series="${esc(item.series)}">${icon('layers')} ${esc(item.series)} • tous les épisodes</button>` : ''}
          <div class="detail-meta-strip">
            <span class="detail-tag">${esc(src.label)}</span>
            ${[item.quality, item.year, item.series ? '' : item.category, item.duration ? formatDuration(item.duration) : '', item.rating ? `★ ${item.rating}` : '']
              .filter(Boolean).map((t) => `<span class="detail-tag">${esc(t)}</span>`).join('')}
            ${prog.watched ? '<span class="detail-tag tag-ok">✓ Vu</span>' : ''}
            ${(item.tags || []).filter((t) => !['NAS', 'Local', 'WebDAV', 'Jellyfin', 'Plex', 'IPTV'].includes(t) && String(t).toLowerCase() !== String(item.quality || '').toLowerCase() && t !== item.category).slice(0, 5).map((t) => `<span class="detail-tag subtle">${esc(t)}</span>`).join('')}
          </div>
          <p class="detail-synopsis">${esc(item.synopsis || 'Pas encore de résumé. « Compléter avec TMDB » ou « Modifier » pour en ajouter un.')}</p>
          <div class="detail-actions">
            <button class="btn btn-primary" type="button" data-action="play" data-id="${esc(item.id)}">${icon('play')} ${resume ? `Reprendre à ${formatTimecode(prog.currentTime)}` : 'Regarder'}</button>
            ${resume ? `<button class="btn btn-surface" type="button" data-action="play-start" data-id="${esc(item.id)}">${icon('skipBack')} Depuis le début</button>` : ''}
            <button class="btn btn-surface" type="button" data-action="cast" data-id="${esc(item.id)}">${icon('cast')} Sur la TV</button>
            <button class="btn btn-surface" type="button" data-action="favorite" data-id="${esc(item.id)}" aria-pressed="${item.favorite ? 'true' : 'false'}">${icon(item.favorite ? 'heartFill' : 'heart')} ${item.favorite ? 'Favori' : 'Favoris'}</button>
          </div>
          <div class="btn-row detail-secondary">
            <button class="btn btn-ghost btn-sm" type="button" data-action="toggle-watched" data-id="${esc(item.id)}">${icon('eye')} ${prog.watched ? 'Marquer comme non vu' : 'Marquer comme vu'}</button>
            <button class="btn btn-ghost btn-sm" type="button" data-action="tmdb-enrich" data-id="${esc(item.id)}">${icon('spark')} Compléter avec TMDB</button>
            <button class="btn btn-ghost btn-sm" type="button" data-action="edit" data-id="${esc(item.id)}">${icon('edit')} Modifier</button>
            ${['nas', 'webdav'].includes(item.sourceType) ? '' : `<button class="btn btn-danger btn-sm" type="button" data-action="delete" data-id="${esc(item.id)}">${icon('trash')} Retirer</button>`}
          </div>
          <dl class="detail-facts">
            ${item.sourceName ? `<div><dt>Source</dt><dd>${esc(item.sourceName)}</dd></div>` : ''}
            ${item.fileName ? `<div><dt>Fichier</dt><dd class="mono">${esc(item.fileName)}</dd></div>` : ''}
            ${item.fileSize ? `<div><dt>Taille</dt><dd>${formatBytes(item.fileSize)}</dd></div>` : ''}
            ${subs.length ? `<div><dt>Sous-titres</dt><dd>${esc(subs.join(', '))}</dd></div>` : ''}
            ${edited.length ? `<div><dt>Modifié à la main</dt><dd>${esc(edited.join(', '))} (conservé lors des synchronisations)</dd></div>` : ''}
          </dl>
          ${extLinks.length ? `
            <div class="external-players-row">
              <span class="field-hint full">Ouvrir dans une application :</span>
              ${extLinks.map((l) => `<a class="btn btn-surface btn-sm" href="${esc(l.href)}" ${l.external ? 'target="_blank" rel="noopener noreferrer"' : ''}>${icon('external')} ${esc(l.name)}</a>`).join('')}
              ${absUrl ? `<button class="btn btn-ghost btn-sm" type="button" data-copy-url="${esc(absUrl)}">Copier le lien</button>` : ''}
            </div>` : ''}
        </div>
      </div>
    </div>`;
}

/* ---------------- Ajout / modification ---------------- */

export function renderAddEditModal(existing = null) {
  const isEdit = Boolean(existing && existing.id);
  const serverManaged = isEdit && ['nas', 'webdav', 'jellyfin', 'plex', 'local-file', 'webdav-direct'].includes(existing.sourceType);
  const v = existing || {};
  const qualities = ['4K', '1080p', '720p', 'HD', 'SD', 'LIVE'];
  return `
    <div class="modal-header">
      <h2 class="modal-title">${isEdit ? 'Modifier la fiche' : 'Ajouter une vidéo'}</h2>
      <button class="icon-circle-btn" type="button" data-close-modal aria-label="Fermer">${icon('x')}</button>
    </div>
    <form id="form-add-media" data-edit-id="${esc(isEdit ? v.id : '')}" novalidate>
      <div class="modal-body form-stack">
        <div class="field">
          <label for="m-title">Titre *</label>
          <input class="input" id="m-title" value="${esc(v.title || '')}" placeholder="Interstellar" required maxlength="200" />
        </div>
        ${serverManaged ? `<p class="field-hint">La vidéo vient de « ${esc(v.sourceName || v.sourceType)} » : son adresse ne se modifie pas ici. Vos changements sont conservés lors des prochains scans.</p>` : `
        <div class="field">
          <label for="m-url">Lien de la vidéo *</label>
          <input class="input" id="m-url" value="${esc(v.url || '')}" placeholder="https://…/film.mp4, .m3u8, lien Google Drive, YouTube, Vimeo" required inputmode="url" />
          <span class="field-hint">Le type (vidéo directe, HLS, Google Drive, YouTube…) est reconnu automatiquement.</span>
        </div>`}
        <div class="form-row">
          <div class="field">
            <label for="m-category">Catégorie</label>
            <select class="select" id="m-category">
              ${[...new Set([...CATEGORIES, v.category].filter(Boolean))].map((c) => `<option value="${esc(c)}" ${(v.category || 'Films') === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="m-year">Année</label>
            <input class="input" id="m-year" type="number" min="1900" max="2100" value="${esc(v.year || '')}" placeholder="2024" />
          </div>
          <div class="field">
            <label for="m-quality">Qualité</label>
            <select class="select" id="m-quality">
              ${qualities.map((q) => `<option value="${q}" ${(v.quality || 'HD') === q ? 'selected' : ''}>${q}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field">
          <label for="m-poster">Affiche (adresse d’une image, facultatif)</label>
          <input class="input" id="m-poster" value="${esc(String(v.poster || '').startsWith('data:') ? '' : (v.poster || ''))}" placeholder="https://…/affiche.jpg" inputmode="url" />
        </div>
        <div class="field">
          <label for="m-synopsis">Résumé (facultatif)</label>
          <textarea class="textarea" id="m-synopsis" maxlength="4000">${esc(v.synopsis || '')}</textarea>
        </div>
        <p class="form-error hidden" id="m-error" role="alert"></p>
      </div>
      <div class="modal-footer">
        <button class="btn btn-ghost" type="button" data-close-modal>Annuler</button>
        <button class="btn btn-primary" type="submit">${icon('check')} ${isEdit ? 'Enregistrer' : 'Ajouter'}</button>
      </div>
    </form>`;
}

/* ---------------- Code d'accès du serveur ---------------- */

export function renderLoginModal() {
  return `
    <div class="modal-header">
      <h2 class="modal-title">${icon('lock')} Serveur protégé</h2>
      <button class="icon-circle-btn" type="button" data-close-modal aria-label="Fermer">${icon('x')}</button>
    </div>
    <form id="form-login-modal" autocomplete="off">
      <div class="modal-body form-stack">
        <p class="surface-card-desc">Le serveur Keibstream <strong>${esc(companion.baseUrl)}</strong> demande son code d’accès (variable <code>ACCESS_CODE</code>).</p>
        <div class="field">
          <label for="login-code">Code d’accès</label>
          <input class="input input-code" id="login-code" type="password" inputmode="numeric" autocomplete="current-password" required autofocus />
        </div>
        <p class="form-error hidden" id="login-error" role="alert"></p>
      </div>
      <div class="modal-footer">
        <button class="btn btn-ghost" type="button" data-close-modal>Plus tard</button>
        <button class="btn btn-primary" type="submit">${icon('lock')} Déverrouiller</button>
      </div>
    </form>`;
}

/* ---------------- Réglages ---------------- */

export function renderSettingsModal(state = {}) {
  const s = store.settings;
  const stats = store.getStorageStats();
  const profiles = store.visibleProfiles();
  const editing = state.editProfileId ? profiles.find((p) => p.id === state.editProfileId) : null;
  const sw = (id, on, label, hint) => `
    <div class="setting-row">
      <div><div class="source-item-title">${esc(label)}</div>${hint ? `<div class="field-hint">${esc(hint)}</div>` : ''}</div>
      <button class="switch" type="button" id="${id}" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(label)}"></button>
    </div>`;
  const select = (id, value, options, label, hint) => `
    <div class="setting-row">
      <div><label class="source-item-title" for="${id}">${esc(label)}</label>${hint ? `<div class="field-hint">${esc(hint)}</div>` : ''}</div>
      <select class="select select-compact" id="${id}">${options.map((o) => `<option value="${esc(o.id)}" ${value === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
    </div>`;

  return `
    <div class="modal-header">
      <h2 class="modal-title">Réglages</h2>
      <button class="icon-circle-btn" type="button" data-close-modal aria-label="Fermer">${icon('x')}</button>
    </div>
    <div class="modal-body form-stack">
      <section>
        <div class="nav-section-label">Profils (reprises séparées)</div>
        <div class="profile-grid">
          ${profiles.map((p) => `
            <div class="profile-tile ${p.id === store.activeProfileId ? 'active' : ''}">
              <button class="profile-chip" type="button" data-switch-profile="${esc(p.id)}" aria-pressed="${p.id === store.activeProfileId}">
                <span class="profile-avatar" style="background:${safeColor(p.color)}">${esc(p.initials)}</span>
                <span>${esc(p.name)}</span>
              </button>
              <button class="icon-circle-btn sm" type="button" data-edit-profile="${esc(p.id)}" aria-label="Modifier le profil ${esc(p.name)}">${icon('edit')}</button>
            </div>`).join('')}
        </div>
        ${editing ? `
          <form id="form-edit-profile" class="sub-panel form-stack" data-profile-id="${esc(editing.id)}">
            <div class="form-row form-row-end">
              <div class="field">
                <label for="edit-profile-name">Nom du profil</label>
                <input class="input" id="edit-profile-name" value="${esc(editing.name)}" maxlength="40" required />
              </div>
              <div class="field">
                <span class="field-label">Couleur</span>
                <div class="color-row">
                  ${PROFILE_COLORS.map((c) => `<button type="button" class="color-dot ${safeColor(editing.color) === c ? 'active' : ''}" data-profile-color="${c}" style="background:${c}" aria-label="Couleur ${c}"></button>`).join('')}
                </div>
              </div>
            </div>
            <div class="btn-row">
              <button class="btn btn-primary btn-sm" type="submit">${icon('check')} Enregistrer</button>
              <button class="btn btn-ghost btn-sm" type="button" data-cancel-profile>Annuler</button>
              ${profiles.length > 1 ? `<button class="btn btn-danger btn-sm" type="button" data-delete-profile="${esc(editing.id)}">${icon('trash')} Supprimer ce profil</button>` : ''}
            </div>
          </form>` : `
          <form id="form-add-profile" class="form-row form-row-end">
            <input class="input" id="new-profile-name" placeholder="Nouveau profil (Chambre, Enfants…)" maxlength="40" aria-label="Nom du nouveau profil" />
            <button class="btn btn-surface btn-sm" type="submit">${icon('plus')} Créer</button>
          </form>`}
      </section>

      <section>
        <div class="nav-section-label">Lecture</div>
        ${select('set-sub-lang', s.subtitleLang || '', LANG_CHOICES, 'Sous-titres par défaut', 'Activés automatiquement quand cette langue est disponible')}
        ${select('set-audio-lang', s.audioLang || '', AUDIO_CHOICES, 'Langue audio préférée', 'Proposée quand un fichier contient plusieurs pistes')}
        ${select('set-sub-size', s.subtitleSize || 'medium', [{ id: 'small', label: 'Petits' }, { id: 'medium', label: 'Moyens' }, { id: 'large', label: 'Grands' }, { id: 'xlarge', label: 'Très grands (TV)' }], 'Taille des sous-titres')}
        ${sw('set-autoplay', s.autoPlayNext, 'Épisode suivant automatique', 'Compte à rebours de 10 secondes à la fin d’un épisode')}
      </section>

      <section>
        <div class="nav-section-label">Apparence</div>
        ${select('set-theme', s.theme || 'dark', [{ id: 'dark', label: 'Sombre' }, { id: 'oled', label: 'Noir OLED' }, { id: 'light', label: 'Clair' }], 'Thème')}
        ${sw('set-tv-mode', s.tvMode, 'Mode TV', 'Grands éléments, navigation aux flèches, télécommande et manette')}
      </section>

      <section>
        <div class="nav-section-label">Serveur et synchronisation</div>
        ${sw('set-sync', s.syncEnabled !== false, 'Synchroniser profils, reprises et favoris', companion.connected ? 'Avec le serveur Keibstream : reprenez sur la TV ce que vous avez commencé sur le téléphone' : 'Nécessite le serveur Keibstream')}
        <div class="field">
          <label for="set-tmdb">Clé API TMDB (facultatif : affiches et résumés en français)</label>
          <div class="form-row form-row-end">
            <input class="input" id="set-tmdb" value="${esc(s.tmdbApiKey || '')}" placeholder="Clé gratuite sur themoviedb.org" autocomplete="off" />
            <button class="btn btn-surface btn-sm" type="button" id="btn-save-tmdb">Enregistrer</button>
          </div>
        </div>
      </section>

      <section class="sub-panel">
        <div class="stats-row">
          <span><strong>${stats.total}</strong> vidéos</span>
          <span><strong>${stats.watched}</strong> vues</span>
          <span><strong>${stats.favorites}</strong> favoris</span>
          <span><strong>${stats.sources}</strong> sources</span>
          <span><strong>${formatBytes(stats.bytes)}</strong> stockés</span>
        </div>
        <div class="btn-row">
          <button class="btn btn-surface btn-sm" type="button" id="btn-export-json">${icon('download')} Sauvegarder (JSON)</button>
          <button class="btn btn-surface btn-sm" type="button" id="btn-import-json">${icon('upload')} Restaurer</button>
          <button class="btn btn-surface btn-sm" type="button" id="btn-export-m3u-set">${icon('tv')} Playlist .m3u</button>
          <button class="btn btn-danger btn-sm" type="button" id="btn-reset-all">${icon('trash')} Tout effacer</button>
        </div>
      </section>

      <section>
        <div class="nav-section-label">Raccourcis clavier et télécommande</div>
        <div class="shortcut-grid">
          ${SHORTCUTS.map((sc) => `<div class="shortcut-row"><span>${esc(sc.desc)}</span><code>${esc(sc.key)}</code></div>`).join('')}
        </div>
      </section>

      <div class="field-hint center">Keibstream ${esc(APP_VERSION)}${companion.info && companion.info.version ? ` • serveur ${esc(companion.info.version)}` : ''}</div>
    </div>`;
}

/* ---------------- Récepteur TV ---------------- */

export function renderTvReceiverOverlay({ code, pairUrl, viaServer }) {
  return `
    <div class="tv-receiver-card">
      <div class="form-stack">
        <div class="hero-kicker">${icon('tv')} Mode récepteur TV</div>
        <h2 class="receiver-title">Pilotez cet écran depuis votre téléphone</h2>
        <p class="receiver-text">Scannez le QR code, ou ouvrez Keibstream sur le téléphone → <strong>Diffusion TV</strong> et tapez ce code. Les vidéos choisies sur le téléphone se lancent ici.</p>
        <div class="row-center wrap">
          <span class="pairing-code" aria-label="Code ${esc(code.split('').join(' '))}">${esc(code.slice(0, 3))}-${esc(code.slice(3))}</span>
          <span class="media-badge ${viaServer ? 'source-nas' : ''}">${viaServer ? 'Via le serveur (réseau local)' : 'Même navigateur uniquement'}</span>
        </div>
        <div class="btn-row">
          <button class="btn btn-primary" type="button" id="tv-recv-browse">${icon('film')} Parcourir la vidéothèque</button>
          <button class="btn btn-surface" type="button" id="tv-recv-close">Quitter le mode récepteur</button>
        </div>
      </div>
      <div class="qr-card">
        <div class="qr-frame">${renderQrSvg(pairUrl, 196)}</div>
        <code class="field-hint qr-url">${esc(pairUrl)}</code>
      </div>
    </div>`;
}
