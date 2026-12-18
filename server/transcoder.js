/* ==========================================================================
   Keibstream Server — Transcodage FFmpeg à la volée & conversion de sous-titres
   MKV / AVI / HEVC / AC-3 / DTS -> MP4 fragmenté (H.264 + AAC) lisible partout
   ========================================================================== */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');

const FFMPEG_BIN = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE_BIN = process.env.FFPROBE_PATH || 'ffprobe';

function detectBinary(bin) {
  try {
    const res = spawnSync(bin, ['-version'], { encoding: 'utf8', timeout: 4000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

const CAPABILITIES = {
  ffmpeg: detectBinary(FFMPEG_BIN),
  ffprobe: detectBinary(FFPROBE_BIN)
};

const QUALITY_PROFILES = {
  '1080p': { height: 1080, videoBitrate: '6000k', bufsize: '12000k', audioBitrate: '192k' },
  '720p': { height: 720, videoBitrate: '3000k', bufsize: '6000k', audioBitrate: '160k' },
  '480p': { height: 480, videoBitrate: '1200k', bufsize: '2400k', audioBitrate: '128k' }
};

// Accélération matérielle optionnelle : HWACCEL=vaapi|nvenc|qsv|videotoolbox
const HW_ENCODERS = {
  nvenc: 'h264_nvenc',
  qsv: 'h264_qsv',
  videotoolbox: 'h264_videotoolbox',
  vaapi: 'h264_vaapi'
};

/* ---------- Sous-titres ---------- */

/**
 * Décode un fichier de sous-titres en texte. Beaucoup de .srt français sont
 * enregistrés en Windows-1252 (Latin-1) : on essaie l'UTF-8 strict, puis on
 * retombe sur Windows-1252 pour garder les accents (é, è, à, ç…).
 */
function decodeSubtitleBuffer(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('windows-1252').decode(buf);
    } catch {
      return buf.toString('latin1');
    }
  }
}

function srtToWebVtt(srtText) {
  const clean = String(srtText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
  if (clean.startsWith('WEBVTT')) return clean + '\n';
  const body = clean
    // 00:01:02,340 --> 00:01:05,780 (heures sur 1 ou 2 chiffres, virgule ou point)
    .replace(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/g,
      (_, h1, m1, s1, ms1, h2, m2, s2, ms2) =>
        `${h1.padStart(2, '0')}:${m1}:${s1}.${ms1.padEnd(3, '0')} --> ${h2.padStart(2, '0')}:${m2}:${s2}.${ms2.padEnd(3, '0')}`)
    // Balises de mise en forme SRT non supportées ({\an8}, <font>)
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<\/?font[^>]*>/gi, '');
  return 'WEBVTT\n\n' + body + '\n';
}

function readSubtitleAsVtt(filePath) {
  return srtToWebVtt(decodeSubtitleBuffer(fs.readFileSync(filePath)));
}

/* ---------- ffprobe : pistes audio / sous-titres intégrées ---------- */

const probeCache = new Map(); // filePath:mtime -> result

function probeMedia(filePath) {
  return new Promise((resolve) => {
    if (!CAPABILITIES.ffprobe) return resolve(null);
    let key = filePath;
    try { key += ':' + fs.statSync(filePath).mtimeMs; } catch { return resolve(null); }
    if (probeCache.has(key)) return resolve(probeCache.get(key));

    const proc = spawn(FFPROBE_BIN, [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath
    ], { stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks = [];
    const timer = setTimeout(() => proc.kill('SIGKILL'), 15000);
    proc.stdout.on('data', (c) => chunks.push(c));
    proc.on('error', () => { clearTimeout(timer); resolve(null); });
    proc.on('close', () => {
      clearTimeout(timer);
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const streams = data.streams || [];
        const video = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
        let audioIdx = 0;
        let subIdx = 0;
        const result = {
          duration: Number(data.format && data.format.duration) || 0,
          container: (data.format && data.format.format_name) || '',
          video: video ? {
            codec: video.codec_name,
            width: video.width,
            height: video.height,
            pixFmt: video.pix_fmt,
            profile: video.profile || ''
          } : null,
          audio: streams.filter((s) => s.codec_type === 'audio').map((s) => ({
            index: audioIdx++,
            codec: s.codec_name,
            channels: s.channels,
            lang: (s.tags && s.tags.language) || '',
            title: (s.tags && s.tags.title) || '',
            default: Boolean(s.disposition && s.disposition.default)
          })),
          subtitles: streams.filter((s) => s.codec_type === 'subtitle').map((s) => ({
            index: subIdx++,
            codec: s.codec_name,
            lang: (s.tags && s.tags.language) || '',
            title: (s.tags && s.tags.title) || '',
            forced: Boolean(s.disposition && s.disposition.forced),
            // Seuls les sous-titres texte peuvent être convertis en WebVTT
            text: ['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'].includes(s.codec_name)
          }))
        };
        result.browserSafe = isBrowserSafe(filePath, result);
        probeCache.set(key, result);
        resolve(result);
      } catch {
        resolve(null);
      }
    });
  });
}

/** Le navigateur peut-il lire le fichier tel quel (sans transcodage) ? */
function isBrowserSafe(filePath, info) {
  const ext = filePath.toLowerCase().split('.').pop();
  if (!['mp4', 'm4v', 'webm', 'mov'].includes(ext)) return false;
  if (!info.video) return false;
  const vOk = ['h264', 'vp8', 'vp9', 'av1'].includes(info.video.codec) && info.video.pixFmt !== 'yuv420p10le';
  const aOk = !info.audio.length || ['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(info.audio[0].codec);
  return vOk && aOk;
}

function extractEmbeddedSubtitle(filePath, subIndex, res) {
  if (!CAPABILITIES.ffmpeg) {
    res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'FFmpeg requis pour extraire les sous-titres intégrés' }));
    return;
  }
  const proc = spawn(FFMPEG_BIN, [
    '-hide_banner', '-loglevel', 'error',
    '-i', filePath,
    '-map', `0:s:${Number(subIndex) || 0}`,
    '-f', 'webvtt', 'pipe:1'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  proc.stdout.on('data', (c) => chunks.push(c));
  proc.stderr.resume();
  proc.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
  proc.on('close', (code) => {
    if (res.headersSent) return;
    if (code !== 0 && !chunks.length) {
      res.writeHead(422, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Piste de sous-titres non convertible (image PGS/VobSub ?)' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'private, max-age=3600' });
    res.end(Buffer.concat(chunks));
  });
}

/* ---------- Transcodage ---------- */

function buildTranscodeArgs(filePath, { quality = '1080p', startSeconds = 0, audioIndex = 0, hwaccel = '' } = {}) {
  const profile = QUALITY_PROFILES[quality] || QUALITY_PROFILES['1080p'];
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  const start = Math.max(0, Number(startSeconds) || 0);
  if (start > 0) args.push('-ss', start.toFixed(3));

  const encoder = HW_ENCODERS[hwaccel] || 'libx264';
  if (hwaccel === 'vaapi') {
    args.push('-hwaccel', 'vaapi', '-hwaccel_output_format', 'vaapi', '-vaapi_device', process.env.VAAPI_DEVICE || '/dev/dri/renderD128');
  }

  args.push('-i', filePath);
  args.push('-map', '0:v:0', '-map', `0:a:${Math.max(0, Number(audioIndex) || 0)}?`);

  if (hwaccel === 'vaapi') {
    args.push('-vf', `scale_vaapi=w=-2:h='min(${profile.height},ih)':format=nv12`);
  } else {
    args.push('-vf', `scale=-2:'min(${profile.height},ih)',format=yuv420p`);
  }

  args.push('-c:v', encoder);
  if (encoder === 'libx264') args.push('-preset', 'veryfast', '-profile:v', 'high', '-level', '4.1');
  args.push(
    '-b:v', profile.videoBitrate,
    '-maxrate', profile.videoBitrate,
    '-bufsize', profile.bufsize,
    '-g', '48',
    '-c:a', 'aac',
    '-ac', '2',
    '-b:a', profile.audioBitrate,
    '-sn', '-dn',
    '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-f', 'mp4',
    'pipe:1'
  );
  return args;
}

const activeJobs = new Set();
const MAX_JOBS = Math.max(1, Number(process.env.MAX_TRANSCODES || 3));

function streamTranscodedMp4(filePath, options = {}, req, res, extraHeaders = {}) {
  if (!CAPABILITIES.ffmpeg) {
    res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
    res.end(JSON.stringify({
      error: 'FFmpeg n’est pas installé sur cet hôte. Utilisez l’image Docker Keibstream (FFmpeg préinstallé) ou installez ffmpeg.'
    }));
    return;
  }
  if (activeJobs.size >= MAX_JOBS) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '5', ...extraHeaders });
    res.end(JSON.stringify({ error: 'Trop de conversions en cours sur le serveur. Réessayez dans un instant.' }));
    return;
  }

  const args = buildTranscodeArgs(filePath, { ...options, hwaccel: options.hwaccel || process.env.HWACCEL || '' });
  const proc = spawn(FFMPEG_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  activeJobs.add(proc);

  let stderr = '';
  proc.stderr.on('data', (c) => { if (stderr.length < 4000) stderr += c.toString(); });

  let started = false;
  proc.stdout.once('data', (first) => {
    started = true;
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store',
      'X-Keibstream-Start': String(Math.max(0, Number(options.startSeconds) || 0)),
      ...extraHeaders
    });
    res.write(first);
    proc.stdout.pipe(res);
  });

  const kill = () => {
    if (proc.exitCode === null) {
      try { proc.kill('SIGKILL'); } catch { /* noop */ }
    }
  };
  req.on('close', kill);
  res.on('close', kill);

  proc.on('error', () => {
    activeJobs.delete(proc);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
      res.end(JSON.stringify({ error: 'Impossible de lancer FFmpeg' }));
    }
  });
  proc.on('close', (code) => {
    activeJobs.delete(proc);
    if (!started && !res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders });
      res.end(JSON.stringify({ error: 'Échec du transcodage FFmpeg', detail: stderr.trim().slice(0, 500), code }));
    } else if (!res.writableEnded) {
      res.end();
    }
  });
}

module.exports = {
  CAPABILITIES,
  QUALITY_PROFILES,
  decodeSubtitleBuffer,
  srtToWebVtt,
  readSubtitleAsVtt,
  probeMedia,
  extractEmbeddedSubtitle,
  buildTranscodeArgs,
  streamTranscodedMp4
};
