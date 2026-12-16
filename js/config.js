/* ==========================================================================
   Keibstream Cinema OS — Core Configuration, Default Catalog & Presets
   ========================================================================== */

export const APP_VERSION = '3.0.0';

export const CATEGORIES = [
  'Action',
  'Aventure',
  'Science-Fiction',
  'Drame',
  'Romance',
  'Animation',
  'Historique',
  'Thriller',
  'Comédie',
  'Documentaire',
  'IPTV / Direct',
  'Autre'
];

export const DEFAULT_PROFILES = [
  { id: 'paulow', name: 'Paulow', initials: 'P', color: '#E0A44B', kids: false },
  { id: 'salon', name: 'Salon TV', initials: 'TV', color: '#4B9CE0', kids: false },
  { id: 'invites', name: 'Invités', initials: 'IN', color: '#52B788', kids: false }
];

export const DEFAULT_SETTINGS = {
  theme: 'dark',          // dark | oled | light
  tvMode: false,          // 10-foot Leanback interface
  serverUrl: '',          // Auto-detect same origin or e.g. http://192.168.1.50:8096
  tmdbApiKey: '',         // Optional TMDB API v3 key for automatic metadata enrichment
  defaultQuality: 'auto', // auto | original | 1080p | 720p | 480p
  autoPlayNext: true,
  subtitleSize: 'medium', // small | medium | large
  hardwareAccel: 'auto',  // auto | cpu | vaapi | nvenc | qsv | videotoolbox
  activeProfileId: 'paulow'
};

/**
 * Curated initial catalog:
 * - Includes 2 Creative Commons (Blender Foundation) direct HD streams so native HTML5
 *   playback, subtitles, speed, PiP, AirPlay, Chromecast, DLNA & TV remote work out of the box.
 */
export const DEFAULT_CATALOG = [
  {
    id: 'ks-sintel-demo',
    title: 'Sintel (Démo Direct Play HD)',
    year: 2010,
    duration: 888,
    category: 'Animation',
    tags: ['Direct MP4', 'Cast Ready', 'Open Movie'],
    quality: '1080p',
    rating: 7.9,
    sourceType: 'direct',
    url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4',
    poster: 'assets/posters/sintel.jpg',
    backdrop: 'assets/posters/sintel.jpg',
    synopsis: 'Court-métrage libre de la Blender Foundation (CC-BY). Flux MP4 direct idéal pour tester immédiatement le lecteur cinéma, AirPlay, Chromecast, DLNA et le mode TV.',
    featured: true,
    favorite: true,
    addedAt: 1733961600000
  },
  {
    id: 'ks-tears-demo',
    title: 'Tears of Steel (Démo HLS / MP4)',
    year: 2012,
    duration: 734,
    category: 'Science-Fiction',
    tags: ['Direct MP4', 'Cast Ready', 'Open Movie'],
    quality: '1080p',
    rating: 7.4,
    sourceType: 'direct',
    url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4',
    poster: 'assets/posters/tears-of-steel.jpg',
    backdrop: 'assets/posters/tears-of-steel.jpg',
    synopsis: 'Film de science-fiction open-source de la Blender Foundation. Lecture instantanée avec prise en charge complète des sous-titres, du contrôle à distance et de la diffusion TV.',
    featured: false,
    favorite: false,
    addedAt: 1733875200000
  }
];

export const NAS_PRESETS = [
  {
    id: 'synology',
    name: 'Synology DSM',
    pathExample: '/volume1/video',
    webdavExample: 'https://mon-nas.local:5006/video',
    dockerVolume: '/volume1/video:/media/films:ro'
  },
  {
    id: 'qnap',
    name: 'QNAP QTS / QuTS',
    pathExample: '/share/Multimedia/Films',
    webdavExample: 'https://qnap.local:8081/Multimedia',
    dockerVolume: '/share/Multimedia:/media/films:ro'
  },
  {
    id: 'truenas',
    name: 'TrueNAS SCALE / Core',
    pathExample: '/mnt/tank/media/movies',
    webdavExample: 'http://truenas.local:8080/media',
    dockerVolume: '/mnt/tank/media:/media/films:ro'
  },
  {
    id: 'unraid',
    name: 'Unraid',
    pathExample: '/mnt/user/media',
    webdavExample: 'http://unraid.local:8080/media',
    dockerVolume: '/mnt/user/media:/media/films:ro'
  },
  {
    id: 'freebox',
    name: 'Freebox OS / Samba',
    pathExample: '/mnt/freebox/Videos',
    webdavExample: 'http://mafreebox.freebox.fr/share/Videos',
    dockerVolume: '/mnt/freebox/Videos:/media/films:ro'
  },
  {
    id: 'nextcloud',
    name: 'Nextcloud / OwnCloud',
    pathExample: '/var/www/data/files/Videos',
    webdavExample: 'https://cloud.exemple.fr/remote.php/dav/files/USER/Videos',
    dockerVolume: '/srv/nextcloud/Videos:/media/films:ro'
  }
];

export const SHORTCUTS = [
  { key: '/', desc: 'Recherche instantanée' },
  { key: 'Espace / Entrée', desc: 'Lecture / Pause dans le lecteur' },
  { key: '← / →', desc: 'Reculer / Avancer de 10 secondes (ou D-Pad en Mode TV)' },
  { key: '↑ / ↓', desc: 'Volume +/- (ou navigation verticale en Mode TV)' },
  { key: 'F', desc: 'Plein écran' },
  { key: 'M', desc: 'Couper / Rétablir le son' },
  { key: 'P', desc: 'Image dans l’image (PiP)' },
  { key: 'C', desc: 'Ouvrir les options Sous-titres / Qualité' },
  { key: 'T', desc: 'Basculer le Mode TV (10-foot Leanback)' },
  { key: 'Échap', desc: 'Fermer le lecteur, modal ou panneau' }
];
