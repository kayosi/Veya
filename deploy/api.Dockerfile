# VEYA API. Build context = repository root (see render.yaml: dockerContext "."):
#   docker build -f deploy/api.Dockerfile -t veya-api .
# Needs ffmpeg at runtime (video transcoding and audio re-encode).
FROM node:22-bookworm-slim AS build
ENV CI=true
RUN corepack enable
WORKDIR /repo
# Manifests first so the dependency layer is cached until a lockfile or manifest changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter "@veya/api..."
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY tsconfig.base.json ./
RUN pnpm --filter @veya/api build \
 && pnpm --filter @veya/api --prod deploy --legacy /out \
 && cp -r apps/api/dist /out/dist

FROM node:22-bookworm-slim
ENV NODE_ENV=production
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/dist ./dist
USER node
# Render sets the real port through API_PORT (render.yaml); 0.0.0.0 so the platform proxy can reach it.
ENV API_HOST=0.0.0.0 API_PORT=10000
EXPOSE 10000
CMD ["node", "dist/server.js"]
