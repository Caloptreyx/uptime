FROM node:24-slim AS web-builder
RUN corepack enable
WORKDIR /src/web
COPY web/package.json web/pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY web/ ./
RUN pnpm build

FROM rust:1.87-slim-bookworm AS rust-builder
WORKDIR /src
RUN apt-get update && apt-get install -y pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock* ./
COPY crates ./crates
RUN cargo build --release --bin pulsegrid-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=rust-builder /src/target/release/pulsegrid-server /usr/local/bin/pulsegrid-server
COPY --from=web-builder /src/web/dist /app/web
EXPOSE 4100
CMD ["pulsegrid-server"]
