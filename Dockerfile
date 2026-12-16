# Copy Docker CLI and its Compose/Buildx plugins from the official Docker image.
# Worldweaver uses the host daemon through docker.sock; it does not run DinD.
FROM docker:cli@sha256:27a51d5ab1cd38d9eeaba7b415b8c07bc10c31e1cf1ec8d78f6413fcfab3f44f AS docker-cli

# ── Build stage ───────────────────────────────────────────────────────────────
FROM oven/bun:1.3.14@sha256:e10577f0db68676a7024391c6e5cb4b879ebd17188ab750cf10024a6d700e5c4 AS build

WORKDIR /app

COPY bun.lock package.json ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

# ── Runtime stage ─────────────────────────────────────────────────────────────
FROM oven/bun:1.3.14@sha256:e10577f0db68676a7024391c6e5cb4b879ebd17188ab750cf10024a6d700e5c4 AS runtime

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins

RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
      ca-certificates \
      openssl \
      tar \
      unzip \
      zstd \
    && rm -rf /var/lib/apt/lists/* \
    && docker --version \
    && docker compose version

WORKDIR /app

COPY bun.lock package.json ./
RUN bun install --frozen-lockfile --production

COPY --from=build /app/build ./build
COPY --from=build /app/migrations ./migrations

    ARG WORLDWEAVER_VERSION=unknown
ENV WORLDWEAVER_VERSION=${WORLDWEAVER_VERSION}
ENV NODE_ENV=production
ENV HOME=/tmp
ENV HOST=0.0.0.0
ENV PORT=3000
ENV BODY_SIZE_LIMIT=16M

EXPOSE 3000

CMD ["bun", "./build/index.js"]
