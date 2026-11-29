# syntax=docker/dockerfile:1
# Imagem única para a API e o worker. O papel é escolhido por APP_ROLE (api | worker | all).
# Build a partir da raiz do repositório:  docker build -f apps/api/Dockerfile .

FROM node:24-slim AS base
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS manifests
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

FROM manifests AS build
RUN npm ci --workspace=@recado/shared --workspace=@recado/api
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build --workspace=@recado/shared \
  && node node_modules/prisma/build/index.js generate --schema apps/api/prisma/schema.prisma \
  && npm run build --workspace=@recado/api

FROM manifests AS deps
RUN npm ci --omit=dev --workspace=@recado/shared --workspace=@recado/api
COPY apps/api/prisma apps/api/prisma
RUN node node_modules/prisma/build/index.js generate --schema apps/api/prisma/schema.prisma

FROM base AS runtime
ENV NODE_ENV=production \
    TZ=America/Sao_Paulo \
    PORT=3333 \
    APP_ROLE=api
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./package.json
COPY packages/shared/package.json packages/shared/
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY apps/api/package.json apps/api/
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/prisma apps/api/prisma
COPY apps/api/docker-entrypoint.sh apps/api/docker-entrypoint.sh
USER node
EXPOSE 3333
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-3333}/api/health" > /dev/null || exit 1
CMD ["sh", "apps/api/docker-entrypoint.sh"]
