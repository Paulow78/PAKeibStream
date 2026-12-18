/* ==========================================================================
   Keibstream Server — Appairage TV & télécommande smartphone (SSE)
   Relie les navigateurs des TV et les téléphones sur le réseau local
   ========================================================================== */

const crypto = require('node:crypto');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // une session sans activité expire après 12 h
const MAX_SESSIONS = 200;
const MAX_PAYLOAD_CHARS = 64 * 1024;

const sessions = new Map(); // code -> { code, createdAt, lastActivity, receivers:Set, controllers:Set, state }

function normalizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

function generateCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 6; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  } while (sessions.has(code));
  return code;
}

function purgeExpired() {
  const now = Date.now();
  for (const [code, s] of sessions) {
    const idle = now - s.lastActivity > SESSION_TTL_MS;
    if (idle && !s.receivers.size && !s.controllers.size) sessions.delete(code);
  }
}

function createSession() {
  purgeExpired();
  if (sessions.size >= MAX_SESSIONS) {
    // Supprime la session inactive la plus ancienne
    const oldest = [...sessions.values()].filter((s) => !s.receivers.size).sort((a, b) => a.lastActivity - b.lastActivity)[0];
    if (oldest) sessions.delete(oldest.code);
  }
  const code = generateCode();
  sessions.set(code, {
    code,
    createdAt: Date.now(),
    lastActivity: Date.now(),
    receivers: new Set(),
    controllers: new Set(),
    state: { title: '', paused: true, currentTime: 0, duration: 0, volume: 1 }
  });
  return { code };
}

function getSession(rawCode) {
  const s = sessions.get(normalizeCode(rawCode));
  if (s) s.lastActivity = Date.now();
  return s || null;
}

function sessionExists(rawCode) {
  return sessions.has(normalizeCode(rawCode));
}

function writeEvent(res, payload) {
  try {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function attachSseClient(code, role, req, res, extraHeaders = {}) {
  const session = getSession(code);
  if (!session) {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
    res.end(JSON.stringify({ error: 'Code TV inconnu ou expiré. Affichez un nouveau code sur la TV.' }));
    return;
  }
  const safeRole = role === 'controller' ? 'controller' : 'receiver';
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...extraHeaders
  });
  res.write('retry: 3000\n\n');
  writeEvent(res, { kind: 'connected', code: session.code, role: safeRole });

  const targetSet = safeRole === 'controller' ? session.controllers : session.receivers;
  targetSet.add(res);

  if (safeRole === 'controller') {
    writeEvent(res, { kind: 'state', payload: session.state });
  }
  // Informe chaque côté du nombre d'appareils connectés
  broadcastPresence(session);

  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(heartbeat); }
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    targetSet.delete(res);
    broadcastPresence(session);
  });
}

function broadcastPresence(session) {
  const payload = { kind: 'presence', receivers: session.receivers.size, controllers: session.controllers.size };
  for (const r of [...session.receivers, ...session.controllers]) writeEvent(r, payload);
}

function pushCommand(code, payload) {
  const session = getSession(code);
  if (!session) return { ok: false, status: 404, error: 'Code TV inconnu ou expiré' };
  if (!payload || typeof payload.type !== 'string') return { ok: false, status: 400, error: 'Commande invalide' };
  if (JSON.stringify(payload).length > MAX_PAYLOAD_CHARS) return { ok: false, status: 413, error: 'Commande trop volumineuse' };
  let delivered = 0;
  for (const res of session.receivers) {
    if (writeEvent(res, { kind: 'command', payload })) delivered++;
    else session.receivers.delete(res);
  }
  return { ok: true, delivered };
}

function pushState(code, state) {
  const session = getSession(code);
  if (!session) return { ok: false, status: 404, error: 'Code TV inconnu ou expiré' };
  const allowed = ['title', 'paused', 'currentTime', 'duration', 'volume', 'muted', 'itemId', 'poster'];
  for (const k of allowed) {
    if (state && state[k] !== undefined) session.state[k] = state[k];
  }
  for (const res of session.controllers) {
    if (!writeEvent(res, { kind: 'state', payload: session.state })) session.controllers.delete(res);
  }
  return { ok: true };
}

module.exports = {
  normalizeCode,
  createSession,
  sessionExists,
  attachSseClient,
  pushCommand,
  pushState
};
