# Builds the whole workspace once; api, mcp and migrate run from the same image.
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production COREPACK_HOME=/opt/corepack
COPY --from=build /app /app
RUN corepack enable && corepack install && chmod -R a+rX /opt/corepack && install -m 0755 infra/docker/run.sh /app/run
USER node
