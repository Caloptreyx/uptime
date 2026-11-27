FROM node:24-slim AS web-builder
RUN corepack enable && corepack prepare pnpm@10 --activate
WORKDIR /src/web
COPY web/package.json web/pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY web/ ./
RUN pnpm build

FROM rust:1-slim-bookworm AS rust-builder
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock* ./
COPY crates ./crates
RUN cargo build --release --bin pulsegrid-server

FROM debian:bookworm-slim
LABEL org.opencontainers.image.title="Uptime Server" \
      org.opencontainers.image.description="Self-hosted distributed uptime monitoring server & web dashboard" \
      org.opencontainers.image.source="https://github.com/Caloptreyx/uptime" \
      org.opencontainers.image.licenses="MIT"

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=rust-builder /src/target/release/pulsegrid-server /usr/local/bin/uptime-server
COPY --from=web-builder /src/web/dist /app/web

ENV SERVER_BIND=0.0.0.0:4100 \
    WEB_DIST_DIR=/app/web \
    RUST_LOG=pulsegrid_server=info,tower_http=info

EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-4100}/health" || exit 1

CMD ["uptime-server"]
