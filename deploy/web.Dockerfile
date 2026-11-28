# VEYA web app (Next.js standalone output). Build context = repository root:
#   docker build -f deploy/web.Dockerfile \
#     --build-arg NEXT_PUBLIC_API_URL=https://api.example.com \
#     --build-arg NEXT_PUBLIC_VOICE_ENGINE_URL=https://voice.example.com -t veya-web .
# NEXT_PUBLIC_* values are compiled into the browser bundle, so they are build arguments, not runtime settings.
# They are PUBLIC URLs, never secrets. (Render turns the service's environment variables into build args.)
FROM node:22-bookworm-slim AS build
ENV CI=true NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/design-tokens/package.json packages/design-tokens/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter "@veya/web..."
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_VOICE_ENGINE_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_PUBLIC_VOICE_ENGINE_URL=$NEXT_PUBLIC_VOICE_ENGINE_URL
RUN test -n "$NEXT_PUBLIC_API_URL" && test -n "$NEXT_PUBLIC_VOICE_ENGINE_URL" \
 && pnpm --filter @veya/web build

FROM node:22-bookworm-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=10000
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 10000
CMD ["node", "apps/web/server.js"]
