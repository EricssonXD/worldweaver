# ── Dev stage ──────────────────────────────────────────────────────────
FROM oven/bun:1.3 AS dev

# Install Docker CLI and Compose plugin (same as runtime)
RUN apt-get update -qq && \
    apt-get install -y -qq \
      docker.io \
      docker-compose-v2 \
      tar \
      zstd \
      ca-certificates \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install all deps (dev + prod) on first build; compose mounts source for hot-reload
COPY bun.lock package.json ./
RUN bun install --frozen-lockfile

ENV NODE_ENV=development
EXPOSE 3000
CMD ["bun", "run", "dev", "--host"]

# ── Build stage ────────────────────────────────────────────────────────
FROM oven/bun:1.3 AS build

WORKDIR /app

# Cache deps
COPY bun.lock package.json ./
RUN bun install --frozen-lockfile

# Build
COPY . .
RUN bun run build

# ── Runtime stage (production) ─────────────────────────────────────────
FROM oven/bun:1.3

# Install Docker CLI and Compose plugin
RUN apt-get update -qq && \
    apt-get install -y -qq \
      docker.io \
      docker-compose-v2 \
      tar \
      zstd \
      ca-certificates \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Production dependencies only
COPY bun.lock package.json ./
RUN bun install --frozen-lockfile --production

# Built application
COPY --from=build /app/build ./build

# Migrations (for reference)
COPY --from=build /app/migrations ./migrations

EXPOSE 3000

ENV NODE_ENV=production
CMD ["bun", "./build/index.js"]
