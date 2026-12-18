/* ==========================================================================
   Keibstream Cinema OS — Real-Time TV Receiver Pairing, Remote Control
   & Pure-JS ISO/IEC 18004 Scannable QR Code SVG Generator (Zero Dependencies)
   ========================================================================== */

import { companion } from './sources.js';
import { store } from './storage.js';

/* ---------- Minimal Standards-Compliant QR Code Encoder (Byte Mode, ECC L) ---------- */
// Reed-Solomon GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = res[i];
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], factor);
      }
    }
  }
  return res.slice(data.length);
}

// Single-block ECC-L tables for Versions 1..6 (up to 134 bytes — ideal for LAN/PWA pairing URLs)
const QR_VERSIONS = [
  null,
  { ver: 1, size: 21, dataBytes: 19, ecBytes: 7, align: [] },
  { ver: 2, size: 25, dataBytes: 34, ecBytes: 10, align: [6, 18] },
  { ver: 3, size: 29, dataBytes: 55, ecBytes: 15, align: [6, 22] },
  { ver: 4, size: 33, dataBytes: 80, ecBytes: 20, align: [6, 26] },
  { ver: 5, size: 37, dataBytes: 108, ecBytes: 26, align: [6, 30] },
  { ver: 6, size: 41, dataBytes: 136, ecBytes: 36, blocks: 2, align: [6, 34] }
];

// Format info bits for ECC-L (01) and mask 0..7 (precomputed BCH + XOR 0x5412)
const FORMAT_BITS_L = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];

function encodeQrMatrix(text) {
  const bytes = Array.from(new TextEncoder().encode(text));
  let spec = null;
  for (let v = 1; v <= 6; v++) {
    const cap = QR_VERSIONS[v].dataBytes - 2; // mode(4) + len(8) + terminator(4) = 16 bits
    if (bytes.length <= cap) { spec = QR_VERSIONS[v]; break; }
  }
  // Trop long pour cet encodeur (version 6 maximum) : mieux vaut pas de QR qu'un QR faux
  if (!spec) return null;
  const payload = bytes;

  // Build bit stream: Mode=0100 (byte), Length (8 bits), Data, Terminator
  const bits = [];
  const pushBits = (val, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);
  pushBits(0, Math.min(4, spec.dataBytes * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(spec.dataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
    dataWords[i] = byte;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataBytes; i++, p++) {
    dataWords[i] = padBytes[p & 1];
  }

  let codewords;
  if (spec.blocks === 2) {
    const halfData = spec.dataBytes / 2;
    const halfEc = spec.ecBytes / 2;
    const d1 = dataWords.slice(0, halfData);
    const d2 = dataWords.slice(halfData);
    const e1 = rsRemainder(d1, halfEc);
    const e2 = rsRemainder(d2, halfEc);
    const interleaved = [];
    for (let i = 0; i < halfData; i++) { interleaved.push(d1[i], d2[i]); }
    for (let i = 0; i < halfEc; i++) { interleaved.push(e1[i], e2[i]); }
    codewords = Uint8Array.from(interleaved);
  } else {
    const ec = rsRemainder(dataWords, spec.ecBytes);
    codewords = new Uint8Array(dataWords.length + ec.length);
    codewords.set(dataWords);
    codewords.set(ec, dataWords.length);
  }

  const n = spec.size;
  const mat = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setMod = (r, c, val, isFunc = true) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    mat[r][c] = val ? 1 : 0;
    if (isFunc) reserved[r][c] = 1;
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr, c = c0 + dc;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const border = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const outer = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setMod(r, c, !border && (outer || inner), true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setMod(6, i, (i & 1) === 0, true);
    setMod(i, 6, (i & 1) === 0, true);
  }

  // Alignment pattern
  if (spec.align.length) {
    for (const ar of spec.align) {
      for (const ac of spec.align) {
        if (reserved[ar][ac]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setMod(ar + dr, ac + dc, dark, true);
          }
        }
      }
    }
  }

  // Reserve format info strips + dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) { reserved[8][i] = 1; reserved[i][8] = 1; }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][n - 1 - i] = 1;
    reserved[n - 1 - i][8] = 1;
  }
  setMod(n - 8, 8, 1, true);

  // Place data bits in zigzag columns
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        // Apply mask 0: (r + c) % 2 === 0
        if (((r + c) & 1) === 0) bit ^= 1;
        mat[r][c] = bit;
      }
    }
    upward = !upward;
  }

  // Write Format Information for ECC-L + Mask 0
  const fmt = FORMAT_BITS_L[0];
  for (let i = 0; i < 6; i++) setMod(8, i, (fmt >> (14 - i)) & 1, true);
  setMod(8, 7, (fmt >> 8) & 1, true);
  setMod(8, 8, (fmt >> 7) & 1, true);
  setMod(7, 8, (fmt >> 6) & 1, true);
  for (let i = 0; i < 6; i++) setMod(5 - i, 8, (fmt >> (5 - i)) & 1, true);

  for (let i = 0; i < 8; i++) setMod(8, n - 1 - i, (fmt >> i) & 1, true);
  for (let i = 0; i < 7; i++) setMod(n - 7 + i, 8, (fmt >> (14 - i)) & 1, true);

  return mat;
}

export function renderQrSvg(text, size = 180) {
  const mat = encodeQrMatrix(text);
  if (!mat) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" role="img" aria-label="QR code indisponible"><rect width="100" height="100" rx="6" fill="#ffffff"/><text x="50" y="46" text-anchor="middle" font-size="8" font-family="sans-serif" fill="#0b0d12">Adresse trop longue</text><text x="50" y="58" text-anchor="middle" font-size="8" font-family="sans-serif" fill="#0b0d12">pour un QR code :</text><text x="50" y="70" text-anchor="middle" font-size="8" font-family="sans-serif" fill="#0b0d12">utilisez le code</text></svg>`;
  }
  const n = mat.length;
  const quiet = 4; // marge blanche recommandée par la norme QR (4 modules)
  const total = n + quiet * 2;
  let rects = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c] === 1) {
        rects += `<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR Code d'appairage TV"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#0b0d12">${rects}</g></svg>`;
}

/* ==========================================================================
   Real-Time TV Receiver & Smartphone Remote Hub
   Supports: Companion Server SSE (LAN / Multi-Device) + BroadcastChannel
   ========================================================================== */

export class RemoteSyncHub {
  constructor() {
    this.role = null;          // 'receiver' | 'controller' | null
    this.code = '';
    this.eventSource = null;
    this.bc = 'BroadcastChannel' in window ? new BroadcastChannel('keibstream_remote_v4') : null;
    this.remoteState = {
      connected: false,
      title: '',
      paused: true,
      currentTime: 0,
      duration: 0,
      volume: 1
    };
    this.commandHandlers = new Set();
    this.stateListeners = new Set();

    if (this.bc) {
      this.bc.onmessage = (ev) => this.handleBusMessage(ev.data);
    }
  }

  onCommand(fn) {
    this.commandHandlers.add(fn);
    return () => this.commandHandlers.delete(fn);
  }

  onStateChange(fn) {
    this.stateListeners.add(fn);
    return () => this.stateListeners.delete(fn);
  }

  notifyState() {
    for (const fn of this.stateListeners) {
      try { fn({ ...this.remoteState, role: this.role, code: this.code }); } catch { /* noop */ }
    }
  }

  handleBusMessage(msg) {
    if (!msg || !this.code || msg.code !== this.code) return;
    if (this.role === 'receiver' && msg.kind === 'command') {
      this.dispatchCommand(msg.payload);
    } else if (this.role === 'controller' && msg.kind === 'state') {
      this.remoteState = { ...this.remoteState, ...msg.payload, connected: true };
      this.notifyState();
    }
  }

  dispatchCommand(cmd) {
    // Une même commande peut arriver deux fois (serveur + canal local du navigateur) : on l'ignore
    if (cmd && cmd.cid) {
      if (!this.seenCommands) this.seenCommands = [];
      if (this.seenCommands.includes(cmd.cid)) return;
      this.seenCommands.push(cmd.cid);
      if (this.seenCommands.length > 50) this.seenCommands.shift();
    }
    for (const fn of this.commandHandlers) {
      try { fn(cmd); } catch (e) { console.error('[Remote command]', e); }
    }
  }

  generateLocalCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => chars[b % chars.length]).join('');
  }

  /** Cet écran devient un récepteur TV piloté depuis un téléphone. */
  async startReceiver() {
    this.disconnect();
    this.role = 'receiver';
    this.code = '';
    if (companion.connected) {
      try {
        const data = await companion.request('/api/remote/session', { method: 'POST', timeout: 8000 });
        this.code = data.code || '';
        if (this.code) this.openSse(this.code, 'receiver');
      } catch { /* repli local ci-dessous */ }
    }
    if (!this.code) this.code = this.generateLocalCode();
    this.remoteState.connected = true;
    this.notifyState();
    return { code: this.code, pairUrl: this.buildPairingUrl(this.code), viaServer: Boolean(this.eventSource) };
  }

  /** Ce téléphone (ou ordinateur) devient la télécommande de la TV qui affiche ce code. */
  async pairController(rawCode) {
    const clean = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (clean.length !== 6) throw new Error('Code TV invalide : 6 caractères attendus');
    if (companion.connected) {
      const data = await companion.request(`/api/remote/exists/${encodeURIComponent(clean)}`, { timeout: 8000 });
      if (!data.exists) throw new Error('Aucune TV n’affiche ce code. Vérifiez-le ou relancez le mode récepteur sur la TV.');
    }
    this.disconnect();
    this.role = 'controller';
    this.code = clean;
    if (companion.connected) this.openSse(clean, 'controller');
    this.remoteState.connected = true;
    this.notifyState();
    await this.sendCommand({ type: 'ping' });
    return clean;
  }

  openSse(code, role) {
    if (!companion.connected || !('EventSource' in window)) return;
    const params = new URLSearchParams({ role });
    if (store.settings.serverToken) params.set('token', store.settings.serverToken);
    const url = companion.apiUrl(`/api/remote/events/${encodeURIComponent(code)}?${params}`);
    this.eventSource = new EventSource(url, { withCredentials: true });
    this.eventSource.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (role === 'receiver' && msg.kind === 'command') {
        this.dispatchCommand(msg.payload);
      } else if (role === 'controller' && msg.kind === 'state') {
        this.remoteState = { ...this.remoteState, ...msg.payload, connected: true };
        this.notifyState();
      } else if (msg.kind === 'presence') {
        this.remoteState = { ...this.remoteState, receivers: msg.receivers || 0, controllers: msg.controllers || 0 };
        this.notifyState();
      }
    };
    this.eventSource.onerror = () => {
      // EventSource se reconnecte seul ; si la session a expiré, on prévient l'interface
      if (this.eventSource && this.eventSource.readyState === EventSource.CLOSED) {
        this.remoteState = { ...this.remoteState, connected: false };
        this.notifyState();
      }
    };
  }

  async sendCommand(command) {
    if (!this.code) return false;
    const payload = { ...command, cid: Date.now().toString(36) + Math.random().toString(36).slice(2, 8) };
    if (this.bc) this.bc.postMessage({ code: this.code, kind: 'command', payload });
    if (companion.connected) {
      try {
        await companion.request(`/api/remote/command/${encodeURIComponent(this.code)}`, { method: 'POST', body: payload, timeout: 8000 });
      } catch (err) {
        if (/inconnu|introuvable|expir/i.test(err.message)) throw new Error('La TV n’est plus connectée (code expiré).');
      }
    }
    return true;
  }

  async broadcastState(statePatch) {
    this.remoteState = { ...this.remoteState, ...statePatch };
    if (this.role !== 'receiver' || !this.code) return;
    if (this.bc) this.bc.postMessage({ code: this.code, kind: 'state', payload: this.remoteState });
    if (companion.connected && this.eventSource) {
      const { title, paused, currentTime, duration, volume } = this.remoteState;
      try {
        await companion.request(`/api/remote/state/${encodeURIComponent(this.code)}`, { method: 'POST', body: { title, paused, currentTime, duration, volume }, timeout: 8000 });
      } catch { /* ignoré */ }
    }
  }

  /**
   * Adresse ouverte par le téléphone en scannant le QR code.
   * Si l'application est servie par le serveur sur « localhost », on donne l'adresse réseau local ;
   * si elle vient d'ailleurs (GitHub Pages), on transmet l'adresse du serveur à utiliser.
   */
  buildPairingUrl(code) {
    const params = new URLSearchParams({ pair: code });
    // « index.html » est inutile dans l'adresse : un QR code plus court se lit mieux
    const path = location.pathname.replace(/index\.html$/, '');
    let base = location.origin + path;
    if (companion.connected && companion.baseUrl === location.origin) {
      if (/^(localhost|127\.|\[::1\])/.test(location.hostname) && companion.info && companion.info.lanUrls && companion.info.lanUrls.length) {
        base = companion.info.lanUrls[0] + path;
      }
    } else if (companion.connected && companion.baseUrl) {
      params.set('server', companion.baseUrl);
    }
    return `${base}?${params}`;
  }

  disconnect() {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    this.role = null;
    this.code = '';
    this.remoteState = { connected: false, title: '', paused: true, currentTime: 0, duration: 0, volume: 1 };
    this.notifyState();
  }
}

export const remoteHub = new RemoteSyncHub();
