# Keibstream — serveur compagnon + application web
# Image légère : Node.js 22 (aucune dépendance npm) + FFmpeg pour convertir MKV/HEVC/AC-3
FROM node:22-alpine

RUN apk add --no-cache ffmpeg tzdata

WORKDIR /app

COPY package.json index.html manifest.webmanifest sw.js ./
COPY assets ./assets
COPY css ./css
COPY js ./js
COPY server ./server

RUN mkdir -p /data /media

ENV NODE_ENV=production \
    PORT=8096 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    MEDIA_DIRS=/media \
    MEDIA_ROOTS=/media

EXPOSE 8096

# /api/health répond sans code d'accès (informations minimales)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1

CMD ["node", "server/index.js"]
