# Retner SmartPush backend (Express). Same layout as the Vercel deploy:
# dependencies from the root package.json, code from backend/.
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=9000

WORKDIR /app

# Dependencies first, so this layer is reused until package*.json changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# What ends up here is decided by .dockerignore (no .env, keys or tests).
COPY --chown=node:node backend ./backend

USER node
EXPOSE 9000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD wget -qO- http://127.0.0.1:9000/healthz || exit 1

CMD ["node", "backend/docker-server.js"]
