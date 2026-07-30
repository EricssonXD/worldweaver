# Copy Docker CLI and its Compose/Buildx plugins from the official Docker image.
# Worldweaver uses the host daemon through docker.sock; it does not run DinD.
FROM docker:cli AS docker-cli

# ── Build stage ───────────────────────────────────────────────────────────────
FROM oven/bun:1.3.14 AS build

WORKDIR /app

COPY bun.lock package.json ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

# ── Runtime stage ─────────────────────────────────────────────────────────────
FROM oven/bun:1.3.14 AS runtime

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins

RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
      ca-certificates \
      tar \
      zstd \
    && rm -rf /var/lib/apt/lists/* \
    && docker --version \
    && docker compose version

WORKDIR /app

COPY bun.lock package.json ./
RUN bun install --frozen-lockfile --production

COPY --from=build /app/build ./build
COPY --from=build /app/migrations ./migrations

ENV NODE_ENV=production
ENV HOME=/tmp
ENV HOST=0.0.0.0
ENV PORT=3000

EXPOSE 3000

CMD ["bun", "./build/index.js"]
