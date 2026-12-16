FROM node:22-alpine

# Install FFmpeg for on-the-fly MKV/AVI/HEVC/AC3 transcoding on NAS
RUN apk add --no-cache ffmpeg tzdata

WORKDIR /app

# Copy application & companion server
COPY index.html manifest.webmanifest sw.js package.json ./
COPY assets ./assets
COPY css ./css
COPY js ./js
COPY server ./server

RUN mkdir -p /data /media

ENV NODE_ENV=production \
    PORT=8096 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    MEDIA_DIRS=/media

EXPOSE 8096

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8096/api/health || exit 1

CMD ["node", "server/index.js"]
