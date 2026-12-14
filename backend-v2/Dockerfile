# ─── Stage 1: Build ────────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /workspace

# Build shared @medcare/care-engine package
COPY packages/care-engine/package*.json ./packages/care-engine/
COPY packages/care-engine/tsconfig.json ./packages/care-engine/
COPY packages/care-engine/src            ./packages/care-engine/src/
RUN cd packages/care-engine && npm ci && npm run build

# Install and build backend-v2
COPY backend-v2/package*.json  ./backend-v2/
COPY backend-v2/tsconfig.json  ./backend-v2/
RUN cd backend-v2 && npm ci --include=dev

COPY backend-v2/src            ./backend-v2/src/
COPY backend-v2/drizzle.config.ts ./backend-v2/
RUN cd backend-v2 && npx tsc --project tsconfig.json

# ─── Stage 2: Production ───────────────────────────────────────────────────────
FROM node:20-alpine AS runner

WORKDIR /workspace/backend-v2

ENV NODE_ENV=production

# Provide compiled @medcare/care-engine for file:../packages/care-engine dependency
COPY --from=builder /workspace/packages/care-engine/package.json /workspace/packages/care-engine/package.json
COPY --from=builder /workspace/packages/care-engine/dist         /workspace/packages/care-engine/dist

COPY --from=builder /workspace/backend-v2/package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /workspace/backend-v2/dist ./dist
COPY backend-v2/push-schema.js ./push-schema.js
COPY backend-v2/sql ./sql

RUN chown -R node:node /workspace
USER node

EXPOSE 5001

HEALTHCHECK --interval=30s --timeout=10s --start-period=25s --retries=3 \
  CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-5001}/health" || exit 1'

CMD ["sh", "-c", "node push-schema.js && exec node dist/server.js"]
