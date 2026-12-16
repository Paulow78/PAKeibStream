# Keibstream Cinema OS v3 — Vidéothèque Universelle, NAS & Diffusion TV

**Keibstream** est une vidéothèque personnelle complète, installable sur **toutes les plateformes** (Windows, macOS, Linux, iOS, Android, ChromeOS, Smart TV Samsung/LG/Android TV, Apple TV, Freebox, PlayStation, Xbox) et capable de **diffuser tous vos contenus vers n’importe quel écran** depuis votre **NAS**, vos disques locaux, **WebDAV**, **Jellyfin / Emby**, **Plex**, **IPTV / M3U** ou **Google Drive**.

---

## Points forts

### 1. Multiplateforme & PWA installable (zéro build requis)
- **Desktop / Ordinateur** : barre latérale pliable, recherche instantanée (`/` ou `Ctrl+K`), mode Grille / Liste, raccourcis clavier complets.
- **Mobile & Tablette (iOS / Android)** : Progressive Web App installable sur l’écran d’accueil, barre d’onglets inférieure avec `safe-area`, double-tap ±10s dans le lecteur, contrôle sur l’écran verrouillé (Media Session API), cible de partage système (`share_target`).
- **Smart TV & Consoles (Mode TV 10-foot)** : interface agrandie anti-overscan activable en un clic (`?mode=tv` ou touche `T`), détection automatique des navigateurs Smart TV (Tizen, webOS, Android TV, Fire TV, PlayStation, Xbox), navigation spatiale **D-Pad / Flèches / Télécommande** et **manettes Xbox / PlayStation (Gamepad API)**.
- **3 thèmes calibrés** : Obsidian Cinéma (sombre), OLED Noir Pur et Mode Clair.
- **Multi-profils & persistance IndexedDB** : reprise exacte à la seconde par profil, migration automatique des anciennes données `keib_diamond`, export/import JSON.

### 2. Support complet NAS, Cloud & Serveurs Médias
- **Serveur Compagnon Keibstream (`server/index.js`)** : pure Node.js (zéro dépendance externe) ou Docker avec FFmpeg préinstallé :
  - Indexation récursive des dossiers NAS (**Synology DSM**, **QNAP**, **TrueNAS**, **Unraid**, **Freebox**, partages SMB/NFS montés).
  - Extraction intelligente des titres, années, saisons/épisodes (`S01E02`), résolutions (`4K`, `1080p`, `HDR`, `HEVC`), affiches locales (`poster.jpg`, `folder.jpg`) et sous-titres adjacents (`.srt` convertis en WebVTT à la volée).
  - Streaming haute performance **HTTP 206 Partial Content (Range)** pour une recherche instantanée même sur des fichiers 4K de plusieurs gigaoctets.
  - **Transcodage FFmpeg à la volée** automatique si un navigateur ou une TV ne décode pas nativement `.mkv`, `.avi`, HEVC, AC3 ou DTS.
- **WebDAV (direct ou proxy serveur sans CORS)** : compatible Synology WebDAV, QNAP, Nextcloud, OwnCloud, Freebox, Infomaniak kDrive.
- **Jellyfin / Emby** : importation directe du catalogue, des jaquettes, synopsis et flux via clé API.
- **Plex Media Server** : connexion directe avec `X-Plex-Token`.
- **Dossiers locaux / NAS montés (sans serveur)** : File System Access API (`showDirectoryPicker`) avec génération automatique de vignettes vidéo et sauvegarde de l’accès dans IndexedDB.
- **IPTV / Playlists `.m3u` & `.m3u8`** : lecteur adaptatif `hls.js` intégré.
- **Google Drive, YouTube, Vimeo & URLs directes** : détection automatique du format.
- **Enrichissement TMDB (optionnel)** : récupère synopsis, affiches, notes et années en français avec une clé API gratuite.

### 3. Diffusion universelle vers TOUTES les TVs (6 protocoles)
1. **DLNA / UPnP (Smart TVs sur le Wi-Fi)** : découverte SSDP automatique (Samsung, LG, Sony, Philips, Freebox, Kodi, VLC) et pilotage SOAP `AVTransport` (Lecture, Pause, Stop, Seek, Volume) + serveur média UPnP intégré (`/dlna/device.xml`).
2. **Mode Récepteur TV + Télécommande Smartphone par QR Code** : fonctionne sur **100 % des téléviseurs équipés d’un navigateur** sans installer d’application. Ouvrez `http://<IP-NAS>:8096/?mode=tv` sur la TV, scannez le QR Code avec votre téléphone (ou saisissez le code à 6 caractères) et lancez vos films en temps réel via SSE.
3. **Apple AirPlay 2** : sélecteur AirPlay natif sur Safari (iPhone, iPad, Mac) vers Apple TV et TV compatibles AirPlay.
4. **Google Cast / Chromecast** : Remote Playback API / Cast vers Chromecast, Google TV et Android TV.
5. **Second écran sans fil** : Web Presentation API (Miracast / HDMI étendu).
6. **Lecteurs externes & Export `.m3u`** : liens directs 1-clic vers **VLC**, **Infuse** (Apple TV / iOS / macOS), **IINA**, **MX Player** (Android TV) et export de la vidéothèque complète en `.m3u` (`/api/playlist.m3u`).

---

## Démarrage rapide

### Option 1 — En ligne (GitHub Pages / PWA autonome)
Ouvrez simplement `index.html` via GitHub Pages (le workflow `.github/workflows/pages.yml` déploie automatiquement la PWA sur GitHub Pages : dans **Settings → Pages**, sélectionnez **Source : GitHub Actions**).
Vous pouvez déjà lire vos vidéos locales/NAS montées, flux directs MP4/HLS, Google Drive, IPTV, Jellyfin/Plex et installer la PWA sur mobile et ordinateur.

### Option 2 — Serveur Compagnon NAS avec Docker (Recommandé pour NAS + DLNA + FFmpeg)
```bash
# 1. Éditez docker-compose.yml pour pointer vers votre dossier NAS
#    (ex: /volume1/video:/media:ro sur Synology, /share/Multimedia:/media:ro sur QNAP)
# 2. Lancez le conteneur :
docker compose up -d --build
```
Accédez ensuite depuis n’importe quel appareil de votre réseau (PC, smartphone, tablette, Smart TV) à :
- **Interface principale** : `http://<IP-DE-VOTRE-NAS>:8096`
- **Mode TV & QR Code** : `http://<IP-DE-VOTRE-NAS>:8096/?mode=tv`
- **Playlist TV Universelle** : `http://<IP-DE-VOTRE-NAS>:8096/api/playlist.m3u`

### Option 3 — Lancement direct Node.js (PC, Mac, Linux, Raspberry Pi — zéro `npm install`)
```bash
MEDIA_DIRS="/chemin/vers/vos/films" node server/index.js
```

---

## Architecture du projet

```text
.
├── index.html                  # Coquille HTML5 PWA & lecteur cinéma
├── manifest.webmanifest        # Manifeste PWA (installation, raccourcis, share target)
├── sw.js                       # Service Worker hors-ligne
├── assets/
│   ├── icons/                  # Icônes PWA & favicon haute définition
│   └── posters/                # Affiches cinéma et visuel héro
├── css/
│   ├── tokens.css              # Design tokens (Obsidian, OLED, Clair, TV 10-foot)
│   ├── base.css                # Typographie, texture film, focus clavier/D-Pad
│   ├── layout.css              # Shell responsive (Desktop, Mobile, Tablette, TV)
│   ├── components.css          # Cartes, modales, tiroir Cast, télécommande
│   └── player.css              # Lecteur vidéo cinéma & HUD
├── js/
│   ├── app.js                  # Contrôleur principal & routage
│   ├── config.js               # Catalogue, profils, presets NAS, raccourcis
│   ├── icons.js                # Icônes SVG embarquées
│   ├── storage.js              # Persistance IndexedDB + LocalStorage + migration
│   ├── sources.js              # Connecteurs NAS, WebDAV, Jellyfin, Plex, IPTV, TMDB
│   ├── player.js               # Lecteur HTML5 + HLS.js + SRT/VTT + PiP + MediaSession
│   ├── casting.js              # Moteur de diffusion 6 protocoles
│   ├── remote.js               # Hub télécommande SSE/BroadcastChannel + QR SVG natif
│   ├── tv-nav.js               # Navigation spatiale D-Pad Smart TV & Gamepad API
│   └── ui.js                   # Rendu des vues et composants
├── server/
│   ├── index.js                # Serveur HTTP/1.1 Range, API REST & statique
│   ├── scanner.js              # Indexeur récursif NAS + sous-titres + posters
│   ├── transcoder.js           # Transcodage FFmpeg MP4 fragmenté + SRT→VTT
│   ├── webdav.js               # Client PROPFIND & proxy streaming Range
│   ├── dlna.js                 # Découverte SSDP, SOAP AVTransport & UPnP MediaServer
│   └── remote-hub.js           # Hub temps réel SSE TV ↔ Smartphone
├── tests/
│   └── server.test.js          # Suite de tests automatisés Node.js
├── Dockerfile                  # Image Alpine Node 22 + FFmpeg
├── docker-compose.yml          # Configuration prête pour Synology/QNAP/TrueNAS/Unraid
└── .github/workflows/pages.yml # Déploiement automatique GitHub Pages
```

## Tests automatisés

```bash
npm test
```
