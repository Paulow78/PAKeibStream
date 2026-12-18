/* Outils partagés par les tests : dossier temporaire, serveur sur un port libre. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function makeTempDirs(prefix = 'keibstream-test-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const media = path.join(root, 'media');
  const data = path.join(root, 'data');
  fs.mkdirSync(media, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  return { root, media, data, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** Démarre le serveur avec l'environnement donné (à appeler avant tout require du serveur). */
async function bootServer(env) {
  Object.assign(process.env, { DLNA_ANNOUNCE: '0', QUIET: '1', SCAN_INTERVAL_MINUTES: '0', MEDIA_DIRS: '' }, env);
  const mod = require('../server/index');
  const server = await mod.startServer(0, '127.0.0.1');
  const { port } = server.address();
  return { mod, server, baseUrl: `http://127.0.0.1:${port}` };
}

module.exports = { makeTempDirs, bootServer };
