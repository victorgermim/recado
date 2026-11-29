# syntax=docker/dockerfile:1
# Painel Next.js em modo standalone.
# Build a partir da raiz do repositório:
#   docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.exemplo/api .

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace=@recado/shared --workspace=@recado/web
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
# NEXT_PUBLIC_* é gravado no bundle no momento do build (na plataforma de deploy: "build variable").
ARG NEXT_PUBLIC_API_URL
# White label (vazio = Recado): nome, cor principal (#rrggbb) e logo (/caminho ou https).
ARG NEXT_PUBLIC_BRAND_NAME=""
ARG NEXT_PUBLIC_BRAND_COLOR=""
ARG NEXT_PUBLIC_BRAND_LOGO_URL=""
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_BRAND_NAME=$NEXT_PUBLIC_BRAND_NAME \
    NEXT_PUBLIC_BRAND_COLOR=$NEXT_PUBLIC_BRAND_COLOR \
    NEXT_PUBLIC_BRAND_LOGO_URL=$NEXT_PUBLIC_BRAND_LOGO_URL \
    NEXT_TELEMETRY_DISABLED=1
RUN test -n "$NEXT_PUBLIC_API_URL" || (echo "Defina o build arg NEXT_PUBLIC_API_URL" && exit 1)
RUN npm run build --workspace=@recado/shared && npm run build --workspace=@recado/web

FROM node:24-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-3000}/login" > /dev/null || exit 1
CMD ["node", "apps/web/server.js"]
