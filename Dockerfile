FROM node:26-alpine
LABEL org.opencontainers.image.description="Self-populating homepage for Unraid. Written entirely by AI (Claude); do your own security due diligence before exposing it to the internet." \
      org.opencontainers.image.source="https://github.com/rcodehub/unraid-home"

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
# The Unraid Home Bookmarks browser extension, offered as a download on the page
COPY extension ./extension

ENV NODE_ENV=production \
    PORT=8080 \
    CONFIG_DIR=/config

EXPOSE 8080
VOLUME ["/config"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health >/dev/null || exit 1

# Runs as root so it can read /var/run/docker.sock (owned by root on Unraid).
# See README for the read-only socket-proxy option.
CMD ["node", "src/server.js"]
