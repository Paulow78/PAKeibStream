/* ==========================================================================
   Keibstream Server — FFmpeg On-the-Fly Transcoder & Subtitle Converter
   Converts MKV/AVI/HEVC/AC3/DTS into browser & TV-compatible fragmented MP4
   ========================================================================== */

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');

function detectBinary(bin) {
  try {
    const res = spawnSync(bin, ['-version'], { encoding: 'utf8', timeout: 2500 });
    return res.status === 0;
  } catch {
    return false;
  }
}

const CAPABILITIES = {
  ffmpeg: detectBinary('ffmpeg'),
  ffprobe: detectBinary('ffprobe')
};

const QUALITY_PROFILES = {
  '1080p': { scale: 'scale=-2:min(1080\\,ih)', videoBitrate: '6000k', audioBitrate: '192k' },
  '720p':  { scale: 'scale=-2:min(720\\,ih)',  videoBitrate: '3000k', audioBitrate: '160k' },
  '480p':  { scale: 'scale=-2:min(480\\,ih)',  videoBitrate: '1200k', audioBitrate: '128k' }
};

function srtToWebVtt(srtText) {
  const clean = String(srtText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
  if (clean.startsWith('WEBVTT')) return clean + '\n';
  return 'WEBVTT\n\n' + clean.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2 --> $3.$4') + '\n';
}

function readSubtitleAsVtt(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return srtToWebVtt(raw);
}

function streamTranscodedMp4(filePath, { quality = '1080p', startSeconds = 0 } = {}, req, res) {
  if (!CAPABILITIES.ffmpeg) {
    res.writeHead(501, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: 'FFmpeg n’est pas installé sur cet hôte. Utilisez l’image Docker Keibstream (FFmpeg préinstallé) ou installez ffmpeg.'
    }));
    return;
  }

  const profile = QUALITY_PROFILES[quality] || QUALITY_PROFILES['1080p'];
  const args = ['-hide_banner', '-loglevel', 'error'];

  if (Number(startSeconds) > 0) {
    args.push('-ss', String(Number(startSeconds)));
  }

  args.push(
    '-i', filePath,
    '-vf', profile.scale,
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-b:v', profile.videoBitrate,
    '-maxrate', profile.videoBitrate,
    '-bufsize', '12000k',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-ac', '2',
    '-b:a', profile.audioBitrate,
    '-movflags', 'frag_keyframe+empty_moov+faststart',
    '-f', 'mp4',
    'pipe:1'
  );

  res.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*'
  });

  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.pipe(res);

  const killProc = () => {
    if (!proc.killed) {
      try { proc.kill('SIGKILL'); } catch { /* noop */ }
    }
  };

  req.on('close', killProc);
  proc.on('error', () => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
}

module.exports = {
  CAPABILITIES,
  srtToWebVtt,
  readSubtitleAsVtt,
  streamTranscodedMp4
};
