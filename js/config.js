/* ==========================================================================
   Keibstream Cinema OS — Core Configuration, Default Catalog & Presets
   ========================================================================== */

export const APP_VERSION = '4.0.0';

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
  'Séries',
  'Films',
  'IPTV / Direct',
  'Autre'
];

export const DEFAULT_PROFILES = [
  { id: 'paulow', name: 'Paulow', initials: 'P', color: '#E0A44B', kids: false },
  { id: 'salon', name: 'Salon TV', initials: 'TV', color: '#4B9CE0', kids: false },
  { id: 'invites', name: 'Invités', initials: 'IN', color: '#52B788', kids: false }
];

export const DEFAULT_SETTINGS = {
  theme: 'dark',            // dark | oled | light
  tvMode: false,            // interface « 10-foot » pour téléviseur
  serverUrl: '',            // vide = même adresse que l'application, sinon ex. http://192.168.1.50:8096
  serverToken: '',          // jeton de session si l'application est ouverte depuis un autre site
  tmdbApiKey: '',           // clé TMDB v3 facultative pour enrichir les fiches
  autoPlayNext: true,
  subtitleSize: 'medium',   // small | medium | large
  subtitleLang: 'fr',       // langue de sous-titres préférée ('' = aucun par défaut)
  audioLang: 'fre',         // langue audio préférée pour les fichiers multipistes
  activeProfileId: 'paulow',
  syncEnabled: true         // synchronise profils et reprises avec le serveur
};

/**
 * Catalogue initial : une vidéo de démonstration libre de droits livrée avec
 * l'application (fonctionne hors ligne : lecteur, sous-titres, reprise, diffusion TV).
 * Vos propres vidéos viennent de vos sources (NAS, Drive, Jellyfin…), jamais du dépôt.
 */
// Anciennes démos dont les liens ne fonctionnent plus (remplacées par « ks-demo »)
export const RETIRED_DEMO_IDS = ['ks-sintel-demo', 'ks-tears-demo'];
// Affiches de l'ancien catalogue d'exemple, retirées du dépôt
export const REMOVED_ASSET_PREFIX = 'assets/posters/';
export const DEFAULT_CATALOG = [
  {
    id: 'ks-demo',
    title: 'Keibstream — vidéo de démonstration',
    year: 2026,
    duration: 40,
    category: 'Documentaire',
    tags: ['Démo', 'Libre de droits', 'Sous-titres'],
    quality: '720p',
    rating: null,
    sourceType: 'direct',
    url: 'assets/demo/keibstream-demo.mp4',
    streamUrl: 'assets/demo/keibstream-demo.mp4',
    subtitles: [
      { label: 'Français', lang: 'fr', url: 'assets/demo/keibstream-demo.fr.vtt' },
      { label: 'English', lang: 'en', url: 'assets/demo/keibstream-demo.en.vtt' }
    ],
    poster: 'assets/demo/keibstream-demo-poster.jpg',
    backdrop: 'assets/demo/keibstream-demo-backdrop.jpg',
    synopsis: 'Courte vidéo libre de droits incluse dans Keibstream : elle fonctionne hors ligne et permet de tester le lecteur, les sous-titres, la reprise de lecture et la diffusion vers une TV.',
    featured: true,
    favorite: true,
    addedAt: 1765843200000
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
  { key: '/', desc: 'Rechercher' },
  { key: 'Espace / K', desc: 'Lecture / pause' },
  { key: '← / →  (J / L)', desc: 'Reculer / avancer de 10 s (flèches : navigation en mode TV)' },
  { key: '↑ / ↓', desc: 'Volume (navigation verticale en mode TV)' },
  { key: '0 … 9', desc: 'Aller à 0 % … 90 % de la vidéo' },
  { key: 'N', desc: 'Épisode suivant' },
  { key: 'C', desc: 'Audio, sous-titres, qualité, vitesse, mise en veille' },
  { key: 'S', desc: 'Changer de sous-titres' },
  { key: 'G / H', desc: 'Décaler les sous-titres de −0,1 s / +0,1 s' },
  { key: 'F', desc: 'Plein écran' },
  { key: 'M', desc: 'Couper / rétablir le son' },
  { key: 'P', desc: 'Image dans l’image' },
  { key: 'T', desc: 'Mode TV (grand écran)' },
  { key: 'Échap / Retour', desc: 'Fermer, revenir à l’écran précédent' }
];
