# Keibstream v4 · vidéothèque personnelle, NAS et diffusion TV

Keibstream rassemble vos vidéos (NAS, disques, WebDAV, Jellyfin, Plex, IPTV, Google Drive) dans une seule application web installable, et les envoie sur vos écrans : ordinateur, téléphone, tablette, Smart TV (DLNA, Chromecast, AirPlay ou simple navigateur), lecteurs externes (VLC, Infuse…).

L'application est une PWA sans étape de compilation. Le **serveur compagnon** (Node.js 22, aucune dépendance) indexe vos dossiers, convertit à la volée les formats que le navigateur ou la TV ne lisent pas (FFmpeg) et synchronise vos appareils.

---

## Nouveautés de la v4

**Lecture**
- Les épisodes sont regroupés par série, avec une page par série (saisons, épisodes vus, reprise).
- Épisode suivant : bouton, carte de fin et lecture automatique avec compte à rebours.
- Reprise à la seconde près, par profil, avec « Reprendre au début ».
- Choix de la langue audio et de la qualité (originale, 1080p, 720p, 480p convertis).
- Décalage des sous-titres (touches G et H) et taille des sous-titres réglable.
- Les fichiers MKV, HEVC, AC-3 et DTS illisibles par le navigateur sont convertis automatiquement par le serveur. On peut avancer dans la vidéo même pendant la conversion.
- En cas d'erreur, le lecteur propose une solution : réessayer, convertir, ouvrir dans VLC ou copier le lien.

**Navigation**
- Le bouton Retour (navigateur, téléphone ou télécommande TV) ferme le lecteur ou la fenêtre ouverte, sans quitter la page.
- Mode TV : le menu reste visible même sur les navigateurs TV étroits. Le menu Sources était inaccessible en v3.
- Sur téléphone, aucune page ne dépasse plus de l'écran.

**Serveur et synchronisation**
- Code d'accès (`ACCESS_CODE`) pour protéger la vidéothèque sur le réseau.
- WebDAV privé : le mot de passe reste sur le serveur, jamais dans les liens.
- Profils, reprises, favoris et fiches modifiées sont synchronisés entre appareils ; la modification la plus récente gagne.
- Une resynchronisation du NAS conserve vos favoris et vos fiches modifiées, et retire les vidéos supprimées du disque.

**Sécurité**
- Liens filtrés (pas de `javascript:` ni de `data:text/html`) et textes échappés.
- Lecteurs intégrés limités à Google Drive, YouTube et Vimeo, avec une politique CSP.
- Le jeton de session n'est jamais exporté dans les sauvegardes.

**Hors ligne**
- hls.js est copié dans le dépôt : l'interface démarre sans réseau.
- La vidéo de démonstration est libre de droits et incluse dans le dépôt (l'ancienne démo pointait vers des liens morts).

**Qualité**
- 74 tests automatiques : serveur, conversion FFmpeg réelle, analyse des noms de fichiers, sécurité, synchronisation.
- `npm run check` vérifie l'application web.

---

## Installation

### 1. Sur un NAS ou un PC, avec Docker (recommandé)

1. Dans `docker-compose.yml`, indiquez le dossier de vos vidéos (exemples pour Synology, QNAP, TrueNAS et Unraid dans le fichier) et choisissez un code dans `ACCESS_CODE`.
2. Lancez :

   ```bash
   docker compose up -d --build
   ```

3. Ouvrez l'application depuis n'importe quel appareil du réseau :

   | Usage | Adresse |
   |---|---|
   | Application | `http://<IP-du-NAS>:8096` |
   | Sur une TV (mode TV et récepteur) | `http://<IP-du-NAS>:8096/?mode=tv` |

L'image contient FFmpeg. `network_mode: host` permet de trouver automatiquement les TV DLNA ; sur Docker Desktop (Windows, macOS), utilisez plutôt `ports:`.

### 2. Sans Docker (Node.js 22 ou plus récent, aucun `npm install`)

```bash
MEDIA_DIRS="/chemin/films:/chemin/series" ACCESS_CODE="mon-code" node server/index.js
```

Installez FFmpeg sur la machine pour la conversion des MKV, HEVC et AC-3 (`apt install ffmpeg`, `brew install ffmpeg`…).

### 3. Sans serveur (GitHub Pages ou fichiers locaux)

L'application fonctionne seule pour les vidéos accessibles en HTTPS : Google Drive, YouTube, flux HLS, IPTV, Jellyfin ou Plex en HTTPS. Elle lit aussi les dossiers de l'appareil (Chrome et Edge).

Pour la publier : dans **Settings → Pages**, choisissez **GitHub Actions** comme source ; le workflow `pages.yml` la déploie à chaque envoi sur `main`.

> **Important :** une page en HTTPS (GitHub Pages) ne peut pas appeler un serveur en `http://` sur le réseau local : le navigateur bloque ce « contenu mixte ». Pour le NAS, ouvrez l'application **depuis le serveur lui-même** (`http://<IP-du-NAS>:8096`). Sinon, placez le serveur derrière HTTPS (proxy inverse, `tailscale serve`…) et ajoutez l'adresse de la page dans `ALLOWED_ORIGINS`.

---

## Configuration du serveur

| Variable | Rôle | Défaut |
|---|---|---|
| `ACCESS_CODE` | Code demandé à chaque nouvel appareil (session de 30 jours) | aucun (accès libre) |
| `MEDIA_DIRS` | Dossiers indexés au démarrage, séparés par `:` | aucun |
| `MEDIA_ROOTS` | Seuls dossiers que l'on peut ajouter depuis l'application | tous (`/media` dans Docker) |
| `PORT`, `HOST` | Port et interface d'écoute | `8096`, `0.0.0.0` |
| `DATA_DIR` | Configuration et données synchronisées | `server/data` |
| `ALLOWED_ORIGINS` | Sites autorisés à appeler le serveur (application hébergée ailleurs) | aucun |
| `PUBLIC_URL` | Adresse annoncée aux TV si la détection se trompe d'interface | automatique |
| `SERVER_NAME` | Nom affiché dans l'application et sur les TV | `Keibstream (<machine>)` |
| `SCAN_INTERVAL_MINUTES` | Rescan automatique des dossiers (`0` = jamais) | `60` |
| `MAX_TRANSCODES` | Conversions simultanées | `3` |
| `HWACCEL` | Conversion matérielle : `vaapi`, `qsv`, `nvenc`, `videotoolbox` | logicielle |
| `DLNA_SERVER` | Serveur multimédia DLNA (les TV parcourent vos vidéos) | actif sans code d'accès, inactif avec |
| `FFMPEG_PATH`, `FFPROBE_PATH` | Chemins de FFmpeg si non standards | `ffmpeg`, `ffprobe` |

Lorsqu'un code d'accès est défini, les vidéos sont servies par des liens signés : le lecteur du navigateur, VLC et les TV DLNA les lisent sans cookie.

---

## Nommer ses fichiers

Le serveur reconnaît automatiquement :

- **Films :** `Dune.Part.Two.2024.2160p.HDR.mkv`, `Inception (2010).mp4` → titre, année, qualité (4K, HDR, HEVC…).
- **Séries :** `Andor.S01E06.mkv`, `Andor - 1x06 - The Eye.mkv` → série, saison, épisode, regroupés automatiquement.
- **Sous-titres** à côté de la vidéo : `Film.fr.srt`, `Film.en.forced.vtt`. Les `.srt` sont convertis en WebVTT, y compris les fichiers en Windows-1252.
- **Affiches :** `poster.jpg`, `folder.jpg` ou `<nom-de-la-vidéo>.jpg`.

---

## Regarder sur la TV

| Méthode | Fonctionnement |
|---|---|
| **Mode récepteur** (toute TV avec un navigateur) | Ouvrez `http://<IP-du-NAS>:8096/?mode=tv` sur la TV. Scannez le QR code avec le téléphone, ou tapez le code à 6 caractères dans **Diffusion TV**. Le téléphone devient la télécommande. |
| **DLNA / UPnP** (Samsung, LG, Sony, Philips, Freebox, Kodi…) | Les TV du réseau sont trouvées automatiquement ; sinon, ajoutez-en une par son adresse IP. Cochez « Convertir pour la TV » si elle refuse un MKV ou HEVC. |
| **Chromecast / Google TV** | Depuis Chrome (bouton Diffuser du lecteur). |
| **AirPlay** | Depuis Safari sur iPhone, iPad ou Mac. |
| **Lecteurs externes** | VLC, Infuse, IINA, MX Player, ou la playlist `.m3u` de la vidéothèque. |

En mode TV, tout se pilote aux flèches de la télécommande (OK pour valider, Retour pour revenir), au clavier ou à la manette.

---

## Raccourcis

| Touche | Action |
|---|---|
| `/` | Rechercher |
| `Espace` / `K` | Lecture / pause |
| `←` `→` (ou `J` `L`) | Reculer / avancer de 10 s |
| `↑` `↓` | Volume |
| `0`…`9` | Aller à 0 %…90 % |
| `N` | Épisode suivant |
| `C` | Audio, sous-titres, qualité, vitesse, mise en veille |
| `S` | Changer de sous-titres |
| `G` / `H` | Décaler les sous-titres de −0,1 s / +0,1 s |
| `F`, `M`, `P` | Plein écran, muet, image dans l'image |
| `T` | Mode TV |
| `Échap` / Retour | Fermer, revenir à l'écran précédent |

---

## Développement

```bash
npm test          # 74 tests : serveur, conversion FFmpeg réelle, application web
npm run check     # syntaxe, imports, éléments de la page, service worker
npm start         # lance le serveur sur http://localhost:8096
```

```text
index.html, sw.js, manifest.webmanifest   application (PWA)
css/                                      thèmes sombre, OLED et clair ; téléphone, ordinateur, TV
js/app.js                                 routes, fenêtres, bouton Retour, connexion au serveur
js/player.js                              lecteur (direct, HLS, conversion, sous-titres, audio, épisodes)
js/ui.js                                  écrans (accueil, bibliothèque, série, sources, diffusion, réglages)
js/storage.js                             stockage local, profils, reprises, synchronisation, sauvegardes
js/sources.js                             serveur compagnon, WebDAV, Jellyfin, Plex, IPTV, TMDB, dossiers locaux
js/remote.js, js/casting.js, js/tv-nav.js télécommande, QR code, DLNA, Chromecast, navigation TV
js/parse.js, js/util.js                   analyse des noms de fichiers, liens sûrs, sous-titres
server/                                   serveur compagnon (HTTP Range, FFmpeg, WebDAV, DLNA, synchro)
tests/                                    tests node:test
assets/vendor/hls.min.js                  hls.js 1.5.17 (Apache-2.0, voir hls.LICENSE.txt)
```

L'intégration continue (`.github/workflows/ci.yml`) lance les tests avec FFmpeg, puis construit et démarre l'image Docker.

---

## Vie privée

Tout reste chez vous : vidéos, reprises et profils sont stockés sur vos appareils et sur votre serveur. Seuls services externes, uniquement si vous les utilisez : TMDB (fiches de films, avec votre clé), Google Drive, YouTube, et les polices Google Fonts, remplacées par les polices du système hors ligne.

N'ajoutez que des contenus que vous avez le droit de lire et de partager.

## Licence

MIT pour Keibstream. hls.js est distribué sous licence Apache-2.0 (`assets/vendor/hls.LICENSE.txt`).
