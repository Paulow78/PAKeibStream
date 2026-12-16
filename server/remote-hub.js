/* ==========================================================================
   Keibstream Server — Real-Time TV Pairing & Smartphone Remote Hub (SSE)
   Connects Smart TV browsers and phones across LAN / Tailscale with zero deps
   ========================================================================== */

const sessions = new Map(); // code -> { code, createdAt, receivers: Set<res>, controllers: Set<res>, state }

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return sessions.has(code) ? generateCode() : code;
}

function getOrCreateSession(rawCode) {
  const code = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (!sessions.has(code)) {
    sessions.set(code, {
      code,
      createdAt: Date.now(),
      receivers: new Set(),
      controllers: new Set(),
      state: { title: '', paused: true, currentTime: 0, duration: 0, volume: 1 }
    });
  }
  return sessions.get(code);
}

function createSession() {
  const code = generateCode();
  const s = getOrCreateSession(code);
  return { code: s.code };
}

function attachSseClient(code, role, req, res) {
  const session = getOrCreateSession(code);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });
  res.write(`data: ${JSON.stringify({ kind: 'connected', code: session.code, role })}\n\n`);

  const targetSet = role === 'controller' ? session.controllers : session.receivers;
  targetSet.add(res);

  if (role === 'controller') {
    res.write(`data: ${JSON.stringify({ kind: 'state', payload: session.state })}\n\n`);
  }

  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clearInterval(heartbeat); }
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    targetSet.delete(res);
  });
}

function pushCommand(code, payload) {
  const session = getOrCreateSession(code);
  const frame = `data: ${JSON.stringify({ kind: 'command', payload })}\n\n`;
  let delivered = 0;
  for (const res of session.receivers) {
    try { res.write(frame); delivered++; } catch { session.receivers.delete(res); }
  }
  return { ok: true, delivered };
}

function pushState(code, state) {
  const session = getOrCreateSession(code);
  session.state = { ...session.state, ...state };
  const frame = `data: ${JSON.stringify({ kind: 'state', payload: session.state })}\n\n`;
  for (const res of session.controllers) {
    try { res.write(frame); } catch { session.controllers.delete(res); }
  }
  return { ok: true };
}

module.exports = {
  createSession,
  attachSseClient,
  pushCommand,
  pushState
};
