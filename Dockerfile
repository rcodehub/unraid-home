FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY *.js ./
COPY public ./public

ENV NODE_ENV=production \
    PORT=8080 \
    CONFIG_DIR=/config

EXPOSE 8080
VOLUME ["/config"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health >/dev/null || exit 1

# Runs as root so it can read /var/run/docker.sock (owned by root on Unraid).
# See README for the read-only socket-proxy option.
CMD ["node", "server.js"]
